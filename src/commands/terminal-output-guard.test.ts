import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { sha256Hex } from "../gdskills/project-rules";
import { createFlowService } from "../flow/service";
import { git } from "../review/layers.test-helpers";
import { finalizeProgressCommentForReview, type ProgressGitHubPort } from "../review/pr-progress-comment";
import { appendEditGuardLog } from "../review/jev-edit-guard-log";
import type { AutonomousRunResult } from "../review/autonomous-run";
import { registerSessionPackage } from "../review/session-attempt";
import { computeBotMetrics } from "../review/bot/metrics";
import { postSummaryLines } from "../review/bot/post";
import { runSummaryLines } from "../review/bot/run";
import { RoundRefusal } from "../review/round-continuation";
import { printErrorText, printLines } from "../lib/terminal-print";
import { renderReviewsText } from "../tui/reviews-inspector-text";
import { formatReviewDepthLines, loadReviewDepth, renderReviewDegradationText, renderReviewDepthText, renderReviewLayersText, renderReviewParityText, renderReviewReadinessText } from "../tui/review-panel";
import { flowCommand } from "./flow";
import { learnCommand } from "./learn";
import { reviewCommand } from "./review";
import { printRoundResult } from "./review-advance";
import { runReviewAgentsCommand } from "./review-agents";
import { runReviewAgentsServeCommand } from "./review-agents-serve";
import { catchUpLines } from "./review-catch-up";
import { runReviewCheckouts } from "./review-checkouts";
import { runReviewRunCommand } from "./review-run";
import { skillsCommand } from "./skills";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";

// One project in which every name somebody else chooses is hostile: a skill, a
// reviewer, a rule, a glob, a path, a version, an overlap group, a target, an
// origin. Whatever a command prints of it as text must not act on the terminal
// and must not start a line of its own. There is one case per output style, not
// one per command: terminal-output-source-guard.test.ts reads the sources for the
// rest. A command that prints in a new style belongs in COMMANDS.
const EVIL = "\u001b[2K\u202e";
const SHOWN = "\\x1b[2K\\u202e";
/** For a value that can hold a line break: a JSON string or a file name. */
const BREAK = `${EVIL}\nFORGED`;
const RUN = ";touch x";

const SKILLS = ".metaproject/project-skills/review";
const RULE = `.metaproject/rules/project/r${BREAK}.mdc`;
const PACKAGE = ".metaproject/reviews/pr-7";
const REPLY = `${PACKAGE}/raw/review-x-w1.txt`;
const SHA = "a".repeat(64);
const PROPOSAL = ".metaproject/data/gdskills/proposals/p.json";
const start = process.cwd();
const startExitCode = process.exitCode;

let base: string;
let project: string;
let printed: string[];
let spies: { mockRestore(): void }[];

async function put(relative: string, content: string | object, root = project): Promise<void> {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, typeof content === "string" ? content : JSON.stringify(content));
}

const header = (name: string, metadata: string): string =>
  `---\nname: ${name}\ndescription: house${EVIL}\nmetadata:\n  category: review\n${metadata}---\n` +
  `Version: 1.0.0${EVIL}\nTarget: house${EVIL}\nOrigin: s3cret-value@example.invalid:a.git${EVIL}\nOrigin Hash: sha256:x\nStatus: active${EVIL}\n\n# House\n`;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "keryx-guard-"));
  project = path.join(base, "project");
  await mkdir(project, { recursive: true });
  git(project, ["init", "-q", "-b", "main"]);
  const entry = (name: string, dir: string): object => ({ kind: "skill", module: "review", name, target: `house${BREAK}`, path: `${SKILLS}/${dir}`, version: `1${BREAK}`, status: `active${BREAK}` });
  const evil = `house${RUN}${BREAK}`;
  await put(".metaproject/metaproject.json", { modules: { gdskills: { projectSkillRegistry: [entry(evil, evil), entry("review-one", "review-one"), entry("review-two", "review-two")] } } });
  await put(`${SKILLS}/${evil}/SKILL.md`, header(`house${EVIL}`, `  paths: src/${EVIL}/**\n`));
  await put(`${SKILLS}/${evil}/skill-changelog.md`, "# Changelog\n");
  await put(`${SKILLS}/${evil}/templates/t${BREAK}.md`, "x\n");
  for (const name of ["review-one", "review-two"]) {
    await put(`${SKILLS}/${name}/SKILL.md`, header(name, `  overlap_group: group${EVIL}\n${name === "review-two" ? `  triggers: ${EVIL}\n` : ""}`));
  }
  await put(RULE, `---\ndescription: d${EVIL}\nalwaysApply: true\n---\n# r, see \`docs/house.md\`\n`);
  await put("docs/house.md", "# House\n");
  await put(PROPOSAL, {
    schemaVersion: 1, proposalId: `p${EVIL}`, sourceType: "review", sourcePath: `s${BREAK}`,
    skill: { module: "review", name: evil, path: `${SKILLS}/${evil}`, target: "house" },
    confidence: "high", lessons: [`lesson${BREAK}`], suggestedSections: [`section${BREAK}`], proposalPath: PROPOSAL, createdAt: "2026-01-01T00:00:00Z", dryRun: false,
  });
  await put(`lesson${EVIL}.md`, `# Review\n\n- Lesson: always check the house${EVIL} before merging\n`);
  await put("scope.json", { files: ["src/a.ts"], counts: { changedLinesRetained: 10 }, drops: [] });
  await put("resolved.json", {
    schema: 1,
    entries: [
      { kind: "rule", source: "project", path: RULE, sha256: "0".repeat(64), reason: `glob:${BREAK}`, tier: "must_read" },
      { kind: "rule", source: "project", path: `gone${BREAK}`, sha256: "0".repeat(64), reason: "glob", tier: "on_demand" },
    ],
  });
  await put("result.json", {
    task_id: "task-1", task_name: "x", task_type: "fix", status: "success", lint_result: "pass", type_check_result: "pass", acceptance_criteria_met: "all",
    project_context_applied: [{ path: RULE, sha256: "f".repeat(64), how: "read" }],
  });
  await put(`${PACKAGE}/manifest.json`, { reviewId: "pr-7", createdAt: "2026-10-12T10:00:00Z", target: { kind: "pr", ref: `acme/app#7${BREAK}` } });
  await put(`${PACKAGE}/research.json`, {
    dispatch: {
      version: 1, mode: "all", selected: [`review-x${BREAK}`],
      superseded: [{ reviewer: `review-x${BREAK}`, reason: `overlap group group${BREAK}: review-one reads the same lines` }],
      skipped: [{ reviewer: `review-y${BREAK}`, reason: `why${BREAK}` }],
    },
  });
  await put(`${PACKAGE}/slices/manifest.json`, { maxBytes: 1000, waveBytes: 1000, slices: [{ id: "s1", path: "s1.diff", files: ["src/a.ts"], bytes: 5, roles: [`review-x${BREAK}`, "review-logic"] }] });
  await put(`${PACKAGE}/slices/s1.diff`, "+ a\n");
  // A reviewer whose name breaks the line, and who asks a question that does.
  await put(REPLY, `\`\`\`REVIEW_RESULT\n${JSON.stringify({ status: "NEEDS_CONTEXT", reviewer: `review-x${BREAK}`, slices: [], findings: [], needs_context: [`which${BREAK}?`] })}\n\`\`\`\n`);
  await put(`.metaproject/data/gdskills/reports/r${BREAK}-verification.json`, { skillPath: `${SKILLS}/review-one` });
  await put(`.claude/skills/f${BREAK}.md`, "x\n");
  await put(".metaproject/data/skills/install-state/keryx-shell.json", {
    schemaVersion: "1.0.0", target: "keryx-shell", recordedAt: "2026-01-01T00:00:00.000Z",
    installedModules: [{ moduleId: "review", writtenPaths: [`../x${BREAK}`], sha256: { [`../x${BREAK}`]: SHA }, managedSentinel: true }],
  });
  const pattern = {
    schemaVersion: 1, id: "testing.house-ab12cd34", trigger: `trigger${BREAK}`, action: `action${BREAK}`, domain: "testing", scope: "project",
    project: { identity: SHA, identityKind: "path-hash" }, confidence: 0.4, confidenceLevel: "low", status: "candidate", supersededBy: null,
    evidence: [{ kind: "reinforcement", sourceType: "observation", sourceRef: `ref${BREAK}`, observedAt: "2026-01-01T00:00:00.000Z", weight: 1 }],
    reviewerProfile: null, redaction: { scanned: true, findings: [] }, graduation: null, provenance: { extractor: "house", extractorKind: "deterministic" },
    ttl: { expiresAt: "2099-01-01T00:00:00.000Z" }, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  };
  await put(".metaproject/data/learning/candidates/testing.house-ab12cd34.json", pattern);
  process.chdir(project);
  printed = [];
  const keep = (...parts: unknown[]): void => void printed.push(parts.join(" "));
  spies = [spyOn(console, "log").mockImplementation(keep), spyOn(console, "error").mockImplementation(keep)];
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  process.chdir(start);
  process.exitCode = startExitCode ?? 0;
  await rm(base, { recursive: true, force: true });
});

/** `text` holds a value of the project, and holds it escaped. */
function expectSafe(text: string): void {
  expect(text).toContain(SHOWN);
  // eslint-disable-next-line no-control-regex -- control characters are what must be absent.
  expect(text).not.toMatch(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202e]/);
  expect(text).not.toMatch(/^FORGED/m);
  expect(text).not.toContain("s3cret-value");
}

const SKILL = `review/house${RUN}${BREAK}`;
const COMMANDS: [string, string[]][] = [
  ["skills", ["list"]],
  ["skills", ["inspect", SKILL]],
  ["skills", ["inspect", `no${BREAK}`]],
  ["skills", ["route", "house"]],
  ["skills", ["route", `house${BREAK}`]],
  ["skills", ["route", `zzz${BREAK}`]],
  ["skills", ["verify", SKILL, "--dry-run"]],
  ["skills", ["verify", "--all", "--dry-run"]],
  ["skills", ["learn", "--from-review", `lesson${EVIL}.md`, "--skill", SKILL, "--dry-run"]],
  ["skills", ["learn", "apply", PROPOSAL, "--dry-run"]],
  ["skills", ["export", SKILL, "--runtime", "codex"]],
  ["skills", ["resolve-context", "--files", "src/a.ts", "--for", "implement"]],
  ["skills", ["contracts", "validate", "result.json", "--schema", "task-implementer-output", "--resolved", "resolved.json"]],
  ["skills", ["references", "check"]],
  ["review", ["reviewers"]],
  ["review", ["required", "--scope", "scope.json", "--depth", "full"]],
  ["review", ["verdict", "pr-7"]],
  ["skills", ["doctor"]],
  ["skills", ["doctor", "--target", "keryx-shell"]],
  ["skills", ["uninstall", "--target", "keryx-shell"]],
  ["skills", ["uninstall", "--module", `m${BREAK}`]],
  ["skills", ["create", `house${EVIL}`]],
  ["skills", ["scout", "house", "--scope", "all"]],
  ["skills", ["eval", `no${BREAK}`]],
  ["skills", ["remove", "review/review-one", "--dry-run"]],
  ["skills", ["remove", "nope"]],
  ["review", ["consolidate", "--package", PACKAGE, "--out", `${PACKAGE}/f${BREAK}.json`]],
  ["review", ["next", "--package", PACKAGE]],
  ["review", ["ledger", "build", "--package", PACKAGE, "--dry-run"]],
  ["review", ["retry-plan", "--manifest", `${PACKAGE}/slices/manifest.json`, "--result", REPLY, "--dry-run"]],
  ["learn", ["list", "--domain", `d${BREAK}`]],
  ["learn", ["review", "testing.house-ab12cd34"]],
];

// eslint-disable-next-line no-control-regex -- keryx's own colour codes are taken off first.
const uncoloured = (text: string): string => text.replace(/\u001b\[\d+m/g, "");

const run = (area: string, args: string[]): Promise<void> =>
  area === "skills" ? skillsCommand(args) : area === "learn" ? learnCommand(args, { cwd: project, env: { KERYX_HOME: base } }) : reviewCommand(args);

test.each([
  ["verify", ["verify", SKILL, "--dry-run"]],
  ["learn apply", ["learn", "apply", PROPOSAL, "--dry-run"]],
  ["export", ["export", SKILL, "--runtime", "codex"]],
])("a failure of keryx skills %s names a skill without its files with control characters made visible", async (_name, args) => {
  await rm(path.join(project, SKILLS, `house${RUN}${BREAK}`, "SKILL.md"));
  await skillsCommand(args);
  expectSafe(printed.join("\n"));
});

test.each(COMMANDS)("keryx %s %p prints a hostile project with control characters made visible", async (area, args) => {
  await run(area, args);
  expectSafe(uncoloured(printed.join("\n")));
});

test("keryx skills stocktake, eval and references suggest show a value of a broken file with control characters made visible", async () => {
  await mkdir(path.join(project, SKILLS, `unread${BREAK}`));
  await symlink("gone.md", path.join(project, SKILLS, `unread${BREAK}`, "SKILL.md"));
  await put(`${SKILLS}/review-two/evals.json`, { scenarios: [{ id: `s${BREAK}` }] });
  await put(".metaproject/rules/project/references.json", { schemaVersion: 1, references: [{ path: `docs/${BREAK}.md`, [`k${BREAK}`]: 1 }] });
  for (const args of [["stocktake", "--scope", "all"], ["eval", "review/review-two"], ["references", "suggest"]]) {
    printed.length = 0;
    await skillsCommand(args);
    expectSafe(uncoloured(printed.join("\n")));
  }
}, 60_000);

test("skills remove --rule names a rule it cannot remove with control characters made visible", async () => {
  for (const ref of [`no${BREAK}`, `../no${BREAK}`]) {
    printed.length = 0;
    await skillsCommand(["remove", "--rule", ref]);
    expectSafe(printed.join("\n"));
  }
});

/** Runs `step` as if at a terminal whose operator answers `answer`, and returns what the terminal showed. */
async function atTerminal(step: () => Promise<void>, answer = ""): Promise<string> {
  const saved = (["stdin", "stdout"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(process, name)!] as const);
  const input = Object.assign(new PassThrough(), { isTTY: true });
  const output = Object.assign(new PassThrough(), { isTTY: true, columns: 4000 });
  let shown = "";
  let answered = false;
  output.on("data", (chunk: Buffer) => {
    shown += chunk.toString("utf8");
    // What is typed is echoed here too, so the answer is given once.
    if (answered || !/(decline:|\[y\/N\]) /.test(shown)) return;
    answered = true;
    input.write(`${answer}\r`);
  });
  Object.defineProperty(process, "stdin", { value: input, configurable: true });
  Object.defineProperty(process, "stdout", { value: output, configurable: true });
  try {
    await step();
  } finally {
    for (const [name, descriptor] of saved) Object.defineProperty(process, name, descriptor);
  }
  // eslint-disable-next-line no-control-regex -- readline's own cursor moves (column, erase to the end) are taken off first.
  return shown.replace(/\u001b\[(\d+G|0J)/g, "");
}

test.each([
  ["waive-mutation", ["waive-mutation", "--package", PACKAGE, "--reason", `r${BREAK}`]],
  ["override-reviewers", ["override-reviewers", "--package", PACKAGE, "--reason", "r", "--selected", "review-logic"]],
  ["decide-premise", ["decide-premise", "--package", PACKAGE, "--finding", "LY-1", "--answer", "dismiss", "--reason", `r${BREAK}`]],
])("the terminal question of keryx review %s is one line with control characters made visible", async (_name, args) => {
  await put(`${PACKAGE}/manifest.json`, { reviewId: "pr-7", createdAt: "2026-10-12T10:00:00Z", target: { kind: "pr", ref: "acme/app#7", head: `abc${BREAK}` } });
  await put(`${PACKAGE}/findings.json`, [{ id: "LY-1", reviewer: "review-logic", severity: "major", problem: `p${EVIL}`, file: "src/a.ts", line: 1, premise: { verdict: "challenged", judge: "review-premise", question: `q${BREAK}` } }]);
  const question = await atTerminal(() => reviewCommand(args));
  expect(question).toContain("Type your own words to confirm");
  // eslint-disable-next-line no-control-regex -- control characters are what must be absent.
  expect(question.trimEnd()).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/);
  if (args[0] !== "decide-premise") expect(question).toContain(SHOWN);
  expect(printed.join("\n")).toContain("not confirmed; nothing was recorded");
});

test("keryx review publish asks about a hostile pull request in one line, and says when the body it shows is not the posted one", async () => {
  const manifest = {
    schemaVersion: 1, reviewId: "pr-7", mode: "review-flow", status: "draft", createdAt: "2026-10-12T10:00:00Z", coverage: [],
    artifacts: { scope: "scope.md", coverage: "coverage.md", report: "report.md", findings: "findings.json", learning: "learning.md", decisions: "decisions.md" },
  };
  const target = (ref: string): Promise<void> => put(`${PACKAGE}/manifest.json`, { ...manifest, target: { kind: "pr", ref } });
  const publish = (body: string): Promise<string> => {
    printed.length = 0;
    return put(`${PACKAGE}/report.md`, body).then(() =>
      atTerminal(() => reviewCommand(["publish", "pr-7", "--partial"], { postReview: async () => ({ ok: true, detail: "ok" }), prLookup: async () => null, prFiles: async () => null }), "n"),
    );
  };
  await target(`acme/app#7${BREAK}`);
  const question = await publish(`# Review\r\n\r\nBad${EVIL}\r\n`);
  expect(printed.join("\n")).toContain("--- review body");
  expect(question).toContain("Post this COMMENT review to ");
  expectSafe(question.trimEnd());
  const text = printed.join("\n");
  expectSafe(text);
  expect(text).toContain("control and invisible characters are shown above as escapes");
  expect(text).toContain("review not published");

  await target("acme/app#7");
  await publish("# Review\r\n\r\nFine\r\n");
  expect(printed.join("\n")).toContain("# Review\n\nFine\n");
  expect(printed.join("\n")).not.toContain("escapes");
});

test("review publish and review complete show a line break in the pull request of a package as an escape in their warnings", async () => {
  await put(`${PACKAGE}/manifest.json`, { reviewId: "pr-7", target: { kind: "pr", ref: `acme/app#7${BREAK}` } });
  const registered = await registerSessionPackage({ cwd: project, packageDir: path.join(project, PACKAGE), resolveKey: async () => { throw new Error("not reached"); } });
  const progress = await finalizeProgressCommentForReview({ cwd: project, targetRef: `acme/app#7x${BREAK}`, reviewId: "pr-7", status: "completed", stageLabel: "review complete", port: {} as ProgressGitHubPort });
  for (const reason of ["skipped" in registered ? registered.skipped : "", progress.ok ? "" : progress.reason]) {
    expect(reason).toContain(SHOWN);
    printed.length = 0;
    printErrorText(`warning: ${reason}`);
    expectSafe(printed.join("\n"));
  }
});

test("keryx review bot and metrics print a hostile pull request with control characters made visible, and as it is in --json", async () => {
  const side = (repo: string): object => ({ sha: "a".repeat(40), ref: "main", repo: { full_name: repo, id: 7 } });
  const pull = (over: object): Promise<void> => put("gh/pull.json", { state: "open", merged_at: null, head: side("acme/app"), base: side("acme/app"), ...over });
  const bot = (sub: string, ...more: string[]): Promise<void> => {
    printed.length = 0;
    return reviewCommand(["bot", sub, "--pr", "7", "--repo", "acme/app", "--fixtures", "gh", ...more]);
  };
  const fork = `fork${BREAK}/app`;
  await pull({ head: side(fork) });
  for (const sub of ["run", "post"]) {
    await bot(sub);
    expect(printed.join("\n")).toStartWith(`review bot ${sub} stopped at fork-guard: `);
    expectSafe(printed.join("\n"));
  }
  await bot("run", "--json");
  expect((JSON.parse(printed.join("\n")) as { reason: string }).reason).toContain(`head ${fork}`);
  await pull({ merged_at: `2026${BREAK}` });
  await bot("run");
  expect(printed.join("\n")).toContain("stopped at pull-state");
  expectSafe(printed.join("\n"));

  // The repository of a package is quoted twice: by keryx and by the refusal of the request.
  await put(`${PACKAGE}/manifest.json`, { reviewId: "pr-7", target: { kind: "pr", ref: "#7", repository: `acme/x/app${BREAK}` } });
  printed.length = 0;
  await reviewCommand(["metrics", "--refresh", "--fixtures", "gh"]);
  expect(printed[0]).toStartWith("could not refresh acme/x/app");
  expect(printed[1]).toMatch(/^Review metrics: [^]*[^\n]$/);
  expectSafe(printed.join("\n"));
});

test("the summaries of keryx review bot show a model's and GitHub's text with control characters made visible", () => {
  printLines(runSummaryLines({
    ok: true, reviewId: "r", packagePath: "p", headSha: SHA, provider: "x", model: "m", raised: 1, kept: 0, unverifiable: 0, turns: 2,
    refuted: [{ id: `F${BREAK}`, problem: "p", evidence: `seen${BREAK}` }],
    diff: { truncated: false, bytes: 1, totalBytes: 1, capBytes: 1 }, usage: { inputTokens: 1, outputTokens: 1 },
  }));
  expectSafe(printed.join("\n"));
  printed.length = 0;
  const payload = { commit_id: SHA, event: "COMMENT" as const, body: `body${BREAK}`, comments: [] };
  printLines(postSummaryLines({ ok: true, mode: "dry-run", reviewId: `r${BREAK}`, inline: 0, inBody: 1, withheld: [], reviewUrl: `u${BREAK}`, notes: [`n${BREAK}`], payload }));
  expectSafe(printed.join("\n"));
  // The payload keeps its own lines.
  expect(printed.join("\n")).toContain('\n{\n  "commit_id": ');
});

test("keryx review catch-up shows a session of review.json with control characters made visible, and a refusal too", async () => {
  const range = { baseSha: SHA, headSha: SHA };
  const turn = { version: 1, ok: true, action: "session-turn", round: 1, pass: 2, from: range, to: range, sessionId: `s${BREAK}`, commands: { state: "a", plan: "b" }, prompt: "" };
  await printRoundResult(false, async () => turn, catchUpLines);
  expect(printed.join("\n").split("\n")).toHaveLength(4);
  expectSafe(printed.join("\n"));
  printed.length = 0;
  await printRoundResult(false, async () => { throw new RoundRefusal("no-review", `none${EVIL}`); }, catchUpLines);
  expect(printed.join("\n")).toStartWith("error: no-review: none");
  expectSafe(printed.join("\n"));
});

test("the keryx review jev commands print a hostile pull request, report and log with control characters made visible, and as they are in --json", async () => {
  const key = process.env.OPENROUTER_API_KEY;
  process.env.OPENROUTER_API_KEY = "sk-or-test";
  try {
    await put(".metaproject/tasks.config.json", { review: { jev: { contract: true, docs: true, risk: true, scenarios: true, triage: true } } });
    const title = `title${BREAK}`;
    await put("jev/pr.json", { number: 7, title, body: `- Adds a house${EVIL} to the street.\n`, diff: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n" });
    await put("jev/jev-responses.json", "[]");
    for (const mode of ["jev-contract", "jev-docs", "jev-risk", "jev-scenarios"]) {
      printed.length = 0;
      const args = [mode, "--pr", "7", "--fixtures", "jev", "--max-calls", "0"];
      await reviewCommand(args);
      expect(printed.join("\n")).toStartWith(`# review-${mode}\n`);
      expectSafe(printed.join("\n"));
      printed.length = 0;
      await reviewCommand([...args, "--json"]);
      expect((JSON.parse(printed.join("\n")) as { summary: string }).summary).toContain(title);
    }

    await put("report.json", [{ id: `F${BREAK}`, severity: "major", file: "src/a.ts", line: 1, problem: "p", evidence: "e", confidence: "high", reviewer: "r" }]);
    printed.length = 0;
    await reviewCommand(["jev-triage", "--report", "report.json", "--fixtures", "jev", "--max-calls", "0"]);
    expectSafe(printed.join("\n"));

    const flag = { ruleId: `rule${BREAK}`, clauseId: "1", file: `src/a${BREAK}.ts`, line: 1, probability: 0.9 };
    await appendEditGuardLog(project, { at: new Date().toISOString(), file: "src/a.ts", tool: "Edit", status: "flagged", latencyMs: 1, jevCalls: 1, threshold: 0.5, flags: [flag] });
    printed.length = 0;
    await reviewCommand(["jev-edit-guard", "status"]);
    expectSafe(printed.join("\n"));
  } finally {
    if (key === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = key;
  }
});

test("keryx review state, doctor, layers and checkouts print what the project's stores hold with control characters made visible", async () => {
  const data = process.env.KERYX_DATA_DIR;
  process.env.KERYX_DATA_DIR = path.join(base, "data");
  try {
    await put(`.metaproject/reviews/pr/x${BREAK}/review.json`, "{");
    const layer = { status: "failed", commit: null, error: `e${BREAK}`, divergence: { state: "none", changedPaths: [`p${BREAK}`] } };
    await put(`${PACKAGE}/layers.json`, { version: 1, prHead: SHA, graph: { ...layer, nodes: 0, edges: 0 }, wiki: { ...layer, pagesRefreshed: 0, written: false, pagesStaleProse: null }, memory: { ...layer, entries: 0 } });
    for (const args of [["state", "list"], ["state", `verb${BREAK}`], ["doctor"], ["layers", "status", "--package", PACKAGE]]) {
      printed.length = 0;
      await reviewCommand(args);
      expectSafe(printed.join("\n"));
    }

    git(project, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "x"]);
    git(project, ["worktree", "add", "-q", "--detach", path.join(project, PACKAGE, `head${EVIL}`), "HEAD"]);
    printed.length = 0;
    await runReviewCheckouts([], { cwd: project, attemptsRoot: path.join(base, "attempts") });
    expect(printed[0]).toBe("review checkouts: 1 left");
    expectSafe(printed.join("\n"));
  } finally {
    if (data === undefined) delete process.env.KERYX_DATA_DIR;
    else process.env.KERYX_DATA_DIR = data;
  }
});

test("keryx review run, agents and agents serve print a reason or a failure with control characters made visible", async () => {
  const summary = {
    reason: `why${BREAK}`, status: "complete", exitCode: 0, target: { kind: "range", base: "main", head: SHA }, findings: { blocker: 0, major: 0, minor: 0 },
  } as unknown as AutonomousRunResult["summary"];
  const run = async (): Promise<AutonomousRunResult> => ({ summary, runDir: `out${BREAK}`, reused: true, status: "complete", exitCode: 0 }) as AutonomousRunResult;
  const args = ["--autonomous", "--target", "branch", "--ref", "main", "--no-notify"];
  await runReviewRunCommand(args, { cwd: project, run });
  expect(printed).toHaveLength(2);
  expectSafe(printed.join("\n"));
  printed.length = 0;
  await runReviewRunCommand([...args, "--json"], { cwd: project, run });
  expect(JSON.parse(printed.join("\n"))).toEqual(summary);

  const open = async (): Promise<never> => { throw new Error(`gone${EVIL}`); };
  for (const step of [
    () => runReviewAgentsCommand(["status", "--run-dir", "x"], { factory: { open } }),
    () => runReviewAgentsServeCommand([`x${EVIL}`]),
    () => runReviewRunCommand([`--x${EVIL}`]),
  ]) {
    printed.length = 0;
    expect(await step()).toBe(1);
    expectSafe(printed.join("\n"));
  }
});

test("skills update --rules refuses a registered path outside the project in one line", async () => {
  await put(".metaproject/metaproject.json", { modules: { gdskills: { projectRuleRegistry: [{ kind: "rule", ref: "r.mdc", mode: "copy", sha256: SHA, path: `../r${BREAK}.mdc`, origin: "x" }] } } });
  await skillsCommand(["update", "--rules"]);
  expect(printed.join("\n")).toContain("path segment");
  expectSafe(printed.join("\n"));
});

test("skills sync lists the files it copies with control characters made visible", async () => {
  await skillsCommand(["export", SKILL, "--runtime", "codex"]);
  printed.length = 0;
  await skillsCommand(["sync", "--runtime", "codex", "--target", "out"]);
  expectSafe(printed.join("\n"));
  expect(printed.join("\n")).toContain("Synced runtime skills: codex");
});

test("skills import --rules names the files it copies with control characters made visible", async () => {
  await put(`b${BREAK}.mdc`, "# b, see `docs/gone.md`\n", path.join(base, "rules"));
  await skillsCommand(["import", "--rules", path.join(base, "rules")]);
  expectSafe(printed.join("\n"));
});

test("a command printed for copying never carries a registry name a shell would run, as text or in --json", async () => {
  await skillsCommand(["route", "house"]);
  expect(printed.at(-1)).toBe("Next: keryx skills inspect <module>/<name>");
  printed.length = 0;
  await skillsCommand(["route", "house", "--json"]);
  const { matches } = JSON.parse(printed.join("\n")) as { matches: { name: string; next: string }[] };
  const next = Object.fromEntries(matches.map((match) => [match.name, match.next]));
  expect(next[`house${RUN}${BREAK}`]).toBe("keryx skills inspect <module>/<name>");
  expect(next["review-one"]).toBe("keryx skills inspect review/review-one");
});

test("the review panel and the /review texts show a package with control characters made visible", async () => {
  const manifest = JSON.parse(await readFile(path.join(project, PACKAGE, "manifest.json"), "utf8")) as object;
  await put(`${PACKAGE}/manifest.json`, { ...manifest, target: { kind: "pr", ref: `https://github.com/a${EVIL}/b/pull/1`, head: "\u001b[2J\nFORGED" } });
  const metrics = await computeBotMetrics(project);
  expect(metrics.rows).toHaveLength(1);
  const rows = await loadReviewDepth(project);
  const reviews = renderReviewsText(metrics, rows);
  expect(reviews).toContain(`a${SHOWN}/b#1  round 1  head \\x1b[2J\\x0a`);
  expectSafe(reviews);
  const evil = { reviewer: `review-x${BREAK}`, reason: `overlap group group${BREAK}` };
  const row = { ...rows[0]!, excluded: [evil], missing: [evil.reviewer], rolesOff: [evil.reviewer], timing: `timing${BREAK}`,
    parity: { notRun: 1, cap: undefined, notRunIds: [`m${BREAK}`], held: [], followUps: [{ id: "review-x:fu1", text: `do${BREAK}`, state: "open" as const }] },
    degradation: [{ id: `F${BREAK}`, severity: "major", degradationClass: undefined, evidenceKind: undefined, unproven: false, originalSeverity: undefined, file: undefined }] };
  const lines = formatReviewDepthLines([row]);
  expect(lines.filter((line) => line.includes("\n"))).toEqual([]);
  expectSafe(lines.join("\n"));
  for (const render of [renderReviewDepthText, renderReviewLayersText, renderReviewParityText, renderReviewDegradationText, renderReviewReadinessText]) {
    expectSafe(render([row]));
  }
});

test("flow task done prints a refusal, and writes a miss to the journal, with control characters made visible", async () => {
  const service = createFlowService({ tracker: null, healthGate: async () => ({ status: "pass", reasons: [] }), now: () => new Date("2026-10-17T10:00:00Z") });
  const { flow, dir } = await service.init({ cwd: project, title: "Task context" });
  await put(`${dir}/acceptance-criteria.md`, "# Acceptance Criteria\n\n## Criteria\n\n- AC1: it works [verify: judged]\n");
  await service.freeze({ cwd: project, id: flow.id });
  await service.start({ cwd: project, id: flow.id });
  const done = ["task", "done", flow.id, "T2", "--result", "result.json", "--resolved", "resolved.json"];
  const enforce = (enforcement: string): Promise<void> => put(".metaproject/tasks.config.json", { gdskills: { projectContext: { enforcement } } });

  await enforce("block");
  await flowCommand(done);
  // The mark in front is coloured by keryx; the rest is the message.
  // eslint-disable-next-line no-control-regex -- keryx's own colour codes are taken off first.
  const refusal = printed.join("\n").replace(/\u001b\[\d+m/g, "");
  expect(refusal).toContain("project context: 1 miss(es), 2 drifted (enforcement block)\n- project context miss: ");
  expectSafe(refusal);

  printed.length = 0;
  await flowCommand(["task", "done", flow.id, "T2", "--result", `no${EVIL}.json`, "--resolved", "resolved.json"]);
  // eslint-disable-next-line no-control-regex -- keryx's own colour codes are taken off first.
  expectSafe(printed.join("\n").replace(/\u001b\[\d+m/g, ""));

  await enforce("warn");
  await flowCommand(done);
  const journal = await readFile(path.join(project, dir, "journal.md"), "utf8");
  expect(journal).toContain("1 miss(es), 2 drifted (enforcement warn)");
  expectSafe(journal);
});

test("an error no command catches names its skill with control characters made visible", async () => {
  // A directory where the report goes: writing it fails in a way the command does not foresee.
  await mkdir(path.join(project, SKILLS, `house${RUN}${BREAK}`, "verification.md"));
  const cli = path.join(import.meta.dir, "..", "cli.ts");
  const run = Bun.spawnSync([process.execPath, ...SAFE_BUN_SPAWN_ARGS, cli, "skills", "verify", "--all"], { cwd: project });
  expect(run.exitCode).toBe(1);
  expectSafe(run.stderr.toString());
});

test("a hash the fixture pins is not the rule's, so the misses above are real", async () => {
  expect(sha256Hex(await readFile(path.join(project, RULE), "utf8"))).not.toBe("0".repeat(64));
});
