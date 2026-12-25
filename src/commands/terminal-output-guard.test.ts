import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { sha256Hex } from "../gdskills/project-rules";
import { createFlowService } from "../flow/service";
import { git } from "../review/layers.test-helpers";
import { formatReviewDepthLines, loadReviewDepth, renderReviewDepthText, renderReviewLayersText, renderReviewParityText, renderReviewReadinessText } from "../tui/review-panel";
import { flowCommand } from "./flow";
import { reviewCommand } from "./review";
import { skillsCommand } from "./skills";

// One project in which every name somebody else chooses is hostile: a skill, a
// reviewer, a rule, a glob, a path, a version, an overlap group, a target, an
// origin. Whatever a command prints of it as text must not act on the terminal
// and must not start a line of its own. A new command that prints such a value
// belongs in COMMANDS.
const EVIL = "\u001b[2K\u202e";
const SHOWN = "\\x1b[2K\\u202e";
/** For a value that can hold a line break: a JSON string or a file name. */
const BREAK = `${EVIL}\nFORGED`;
const RUN = ";touch x";

const SKILLS = ".metaproject/project-skills/review";
const RULE = `.metaproject/rules/project/r${BREAK}.mdc`;
const PACKAGE = ".metaproject/reviews/pr-7";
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
];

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
  await (area === "skills" ? skillsCommand(args) : reviewCommand(args));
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
  const rows = await loadReviewDepth(project);
  const evil = { reviewer: `review-x${BREAK}`, reason: `overlap group group${BREAK}` };
  const row = { ...rows[0]!, excluded: [evil], missing: [evil.reviewer], rolesOff: [evil.reviewer], timing: `timing${BREAK}` };
  const lines = formatReviewDepthLines([row]);
  expect(lines.filter((line) => line.includes("\n"))).toEqual([]);
  expectSafe(lines.join("\n"));
  for (const render of [renderReviewDepthText, renderReviewLayersText, renderReviewParityText, renderReviewReadinessText]) {
    expect(render([row])).toContain("Review ");
    // Without a parity record that text names no review, so the absence is what counts.
    expectSafe(`${SHOWN}${render([row])}`);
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
  const run = Bun.spawnSync([process.execPath, cli, "skills", "verify", "--all"], { cwd: project });
  expect(run.exitCode).toBe(1);
  expectSafe(run.stderr.toString());
});

test("a hash the fixture pins is not the rule's, so the misses above are real", async () => {
  expect(sha256Hex(await readFile(path.join(project, RULE), "utf8"))).not.toBe("0".repeat(64));
});
