import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";
import { otherConfirmSpecs } from "../commands/operator-confirm-other";
import type { OperatorConfirmSpec } from "../commands/operator-confirm-tools";
import type { CommandResult, ScheduleHost } from "../trigger/install";
import { confirmSchedule, draftSchedule } from "../trigger/schedules";
import type { AssistantProject } from "./assistant-project-refresh";
import {
  assistantKeryxCardSpecs,
  assistantKeryxEnv,
  keryxQueryTool,
  pathStaysInProject,
  projectRoot,
  renderKeryxRun,
  spawnKeryxRunner,
  type KeryxRunFn,
  type KeryxRunRequest,
} from "./assistant-keryx";
import { projectScopedTool, scopeAssistantTools } from "./assistant-project-scope";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const alphaDir = tempDir("keryx-q-alpha-");
const betaDir = tempDir("keryx-q-beta-");
const workspace = tempDir("keryx-q-workspace-");
const project = (dir: string, name: string, extra: Partial<AssistantProject> = {}): AssistantProject => ({ path: dir, displayName: name, registered: true, desktop: true, ...extra });
const projects: AssistantProject[] = [project(alphaDir, "alpha"), project(betaDir, "beta")];
const listProjects = () => projects;

/** A fake keryx: a script run by this bun, so the runner's spawn, env, cwd, timeout and cap are real. */
const fakeKeryx = path.join(tempDir("keryx-q-fake-"), "fake-keryx.ts");
writeFileSync(
  fakeKeryx,
  [
    "const [verb] = process.argv.slice(2);",
    'if (verb === "env") console.log(JSON.stringify({ cwd: process.cwd(), env: process.env }));',
    'else if (verb === "sleep") await Bun.sleep(5_000);',
    'else if (verb === "big") process.stdout.write("x".repeat(40_000));',
    'else if (verb === "fail") { console.error("boom"); process.exit(3); }',
    // A grandchild that keeps stdout open, then the child waits: only a group kill frees the pipes.
    'else if (verb === "grandchild") { const g = Bun.spawn(["sleep", "30"], { stdout: "inherit", stderr: "inherit" }); console.log(String(g.pid)); await Bun.sleep(30_000); }',
    "else console.log(JSON.stringify(process.argv.slice(2)));",
  ].join("\n"),
);
const fakeRunner = spawnKeryxRunner([process.execPath, fakeKeryx]);

function recordingRunner(): { run: KeryxRunFn; calls: KeryxRunRequest[] } {
  const calls: KeryxRunRequest[] = [];
  return {
    calls,
    run: async (request) => {
      calls.push(request);
      return { exitCode: 0, output: "ok", truncated: false, droppedBytes: 0, timedOut: false };
    },
  };
}

describe("assistantKeryxEnv", () => {
  const source = {
    PATH: "/usr/bin",
    HOME: "/home/x",
    GH_TOKEN: "t",
    GITHUB_TOKEN: "t",
    ANTHROPIC_API_KEY: "k",
    OPENAI_APIKEY: "k",
    AWS_SECRET_ACCESS_KEY: "k",
    DB_PASSWORD: "p",
    NPM_AUTH: "a",
    SSH_KEY: "k",
    KERYX_ASSISTANT_ANSWER_FROM: "telegram",
    KERYX_TOOL_CALL: "1",
    KERYX_DATA_DIR: "/data",
  };

  test("a read drops every credential and the answer seam, and is marked nested, lock-free and unrecorded", () => {
    const env = assistantKeryxEnv("read", source);
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_APIKEY", "AWS_SECRET_ACCESS_KEY", "DB_PASSWORD", "NPM_AUTH", "SSH_KEY", "KERYX_ASSISTANT_ANSWER_FROM"]) {
      expect({ name, kept: name in env }).toEqual({ name, kept: false });
    }
    expect(env).toMatchObject({ PATH: "/usr/bin", HOME: "/home/x", KERYX_DATA_DIR: "/data", KERYX_TOOL_CALL: "1", GIT_OPTIONAL_LOCKS: "0", KERYX_REVIEW_RECORDED: "1" });
  });

  test("only allowlisted names pass: PATH, HOME, locale, XDG and KERYX settings; anything else stays behind", () => {
    const env = assistantKeryxEnv("read", {
      PATH: "/usr/bin",
      LC_ALL: "C",
      XDG_CONFIG_HOME: "/cfg",
      TMPDIR: "/tmp",
      KERYX_HOME: "/k",
      KERYX_HUB_TOKEN: "t",
      HTTPS_PROXY: "http://user:pw@proxy",
      NODE_OPTIONS: "--require /evil.js",
      GIT_SSH_COMMAND: "ssh -i x",
      BUN_INSTALL: "/b",
      SOMETHING_ELSE: "x",
    });
    expect(env).toMatchObject({ PATH: "/usr/bin", LC_ALL: "C", XDG_CONFIG_HOME: "/cfg", TMPDIR: "/tmp", KERYX_HOME: "/k" });
    for (const name of ["KERYX_HUB_TOKEN", "HTTPS_PROXY", "NODE_OPTIONS", "GIT_SSH_COMMAND", "BUN_INSTALL", "SOMETHING_ELSE"]) {
      expect({ name, kept: name in env }).toEqual({ name, kept: false });
    }
  });

  test("a card's command is not marked nested", () => {
    const env = assistantKeryxEnv("card", source);
    expect("KERYX_TOOL_CALL" in env).toBe(false);
    expect("GH_TOKEN" in env).toBe(false);
  });
});

describe("spawnKeryxRunner (a real child)", () => {
  test("runs in the given folder with exactly the given environment, no shell", async () => {
    const result = await fakeRunner({ argv: ["env"], cwd: alphaDir, env: assistantKeryxEnv("read", { PATH: process.env["PATH"] ?? "", GH_TOKEN: "secret", KERYX_ASSISTANT_ANSWER_FROM: "x" }) });
    const seen = JSON.parse(result.output) as { cwd: string; env: Record<string, string> };
    expect(seen.cwd).toBe(realpathSync(alphaDir));
    expect(seen.env["GH_TOKEN"]).toBeUndefined();
    expect(seen.env["KERYX_ASSISTANT_ANSWER_FROM"]).toBeUndefined();
    expect(seen.env["KERYX_TOOL_CALL"]).toBe("1");
    // An argv word with shell syntax reaches the child as one literal word.
    const literal = await fakeRunner({ argv: ["echo", "$(id); rm -rf x"], cwd: alphaDir, env: {} });
    expect(JSON.parse(literal.output)).toEqual(["echo", "$(id); rm -rf x"]);
  });

  test("a run past its time is stopped and says so", async () => {
    const started = Date.now();
    const result = await fakeRunner({ argv: ["sleep"], cwd: alphaDir, env: { PATH: process.env["PATH"] ?? "" }, timeoutMs: 300 });
    expect(Date.now() - started).toBeLessThan(4_000);
    expect(result.timedOut).toBe(true);
    expect(renderKeryxRun(["sleep"], alphaDir, result)).toMatchObject({ isError: true, output: expect.stringContaining("stopped after 60 s without finishing") });
  });

  test("a stop kills the whole process group, so a grandchild holding the pipe neither outlives the run nor holds it", async () => {
    const started = Date.now();
    const result = await fakeRunner({ argv: ["grandchild"], cwd: alphaDir, env: { PATH: process.env["PATH"] ?? "" }, timeoutMs: 500 });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.timedOut).toBe(true);
    const grandchild = Number.parseInt(result.output.trim(), 10);
    expect(Number.isInteger(grandchild)).toBe(true);
    await Bun.sleep(100);
    let alive = true;
    try {
      process.kill(grandchild, 0);
    } catch {
      alive = false;
    }
    if (alive) process.kill(grandchild, "SIGKILL");
    expect(alive).toBe(false);
  });

  test("an abort stops the run the same way", async () => {
    const controller = new AbortController();
    const started = Date.now();
    const running = fakeRunner({ argv: ["grandchild"], cwd: alphaDir, env: { PATH: process.env["PATH"] ?? "" }, signal: controller.signal });
    await Bun.sleep(300);
    controller.abort();
    await running;
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  test("output over the cap is cut with a visible note", async () => {
    const result = await fakeRunner({ argv: ["big"], cwd: alphaDir, env: { PATH: process.env["PATH"] ?? "" }, maxBytes: 1_000 });
    expect(result.truncated).toBe(true);
    expect(result.output.length).toBe(1_000);
    expect(result.droppedBytes).toBe(39_000);
    const shown = renderKeryxRun(["big"], alphaDir, result).output;
    expect(shown).toContain("…[output cut: 39000 more bytes not shown and not retrievable.");
    // The cut must not invite re-running variants of the command to see the rest (A-F04).
    expect(shown).toContain("Do not re-run this command or variants of it");
    expect(shown).toContain("narrow the query");
  });

  test("a failing command reports its exit code and stderr", async () => {
    const result = await fakeRunner({ argv: ["fail"], cwd: alphaDir, env: { PATH: process.env["PATH"] ?? "" } });
    expect(renderKeryxRun(["fail"], alphaDir, result)).toMatchObject({ isError: true, output: expect.stringContaining("exit 3\nboom") });
  });
});

describe("projectRoot", () => {
  test("resolves a project by name or path to its real folder; refuses unknown, empty and gone projects", () => {
    const link = path.join(tempDir("keryx-q-link-"), "alpha-link");
    symlinkSync(alphaDir, link);
    const viaLink = projectRoot([project(link, "linked")], "linked", "keryx_query");
    expect(viaLink).toEqual({ ok: true, value: { entry: expect.anything(), root: realpathSync(alphaDir) } });
    expect(projectRoot(projects, "alpha", "keryx_query")).toMatchObject({ ok: true, value: { root: realpathSync(alphaDir) } });
    expect(projectRoot(projects, "nope", "keryx_query")).toMatchObject({ ok: false, error: expect.stringContaining("keryx_query refused") });
    expect(projectRoot(projects, "", "keryx_query")).toMatchObject({ ok: false, error: expect.stringContaining("`project` is empty") });
    expect(projectRoot([project(alphaDir, "gone", { gone: true })], "gone", "x")).toMatchObject({ ok: false, error: expect.stringContaining("no longer exists") });
    expect(projectRoot([project(path.join(alphaDir, "missing"), "missing")], "missing", "x")).toMatchObject({ ok: false, error: expect.stringContaining("cannot be opened") });
  });
});

describe("keryx_query", () => {
  test("is a read that runs an allowed command in the project's root, its result untrusted", async () => {
    const { run, calls } = recordingRunner();
    const tool = keryxQueryTool({ listProjects, runKeryx: run });
    expect(tool.definition.risk).toBe("read");
    const result = await tool.invoke({ project: "beta", argv: ["flow", "list", "--json"] });
    expect(result).toMatchObject({ isError: false, untrusted: true, output: expect.stringContaining("$ keryx flow list --json") });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ argv: ["flow", "list", "--json"], cwd: realpathSync(betaDir), timeoutMs: 60_000, maxBytes: 16 * 1024 });
    expect(calls[0]?.env["KERYX_TOOL_CALL"]).toBe("1");
  });

  test("reads what was spent today from the ledger of this machine, and its description says how", async () => {
    const home = tempDir("keryx-q-spend-");
    const { run, calls } = recordingRunner();
    const tool = keryxQueryTool({ listProjects, runKeryx: run });
    expect(tool.definition.description).toContain("`assistant spend` says what was spent today");
    await tool.invoke({ project: "alpha", argv: ["assistant", "spend", "--json"] });
    const [call] = calls;
    const result = await spawnKeryxRunner([process.execPath, ...SAFE_BUN_SPAWN_ARGS, path.join(import.meta.dir, "../cli.ts")])({
      ...call!,
      env: { PATH: process.env["PATH"] ?? "", HOME: home, XDG_DATA_HOME: home, XDG_CONFIG_HOME: home, KERYX_SPEND_LEDGER: "1", KERYX_TOOL_CALL: "1" },
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.output)).toMatchObject({ recording: true });
  });

  test("refuses before running: a write verb, an extra flag, shell syntax, a path escape, an unknown project", async () => {
    const { run, calls } = recordingRunner();
    const tool = keryxQueryTool({ listProjects, runKeryx: run });
    for (const input of [
      { project: "alpha", argv: ["update"] },
      { project: "alpha", argv: ["gdgraph", "build"] },
      { project: "alpha", argv: ["memory", "search", "x", "--save-report"] },
      { project: "alpha", argv: ["wiki", "ask", "x; rm -rf ."] },
      { project: "alpha", argv: ["gdgraph", "affected", "../../etc/passwd"] },
      { project: "nope", argv: ["flow", "list"] },
      { project: "alpha", argv: "flow list" },
    ]) {
      const result = await tool.invoke(input as Record<string, unknown>);
      expect({ input, isError: result.isError, refused: result.output.includes("refused") }).toEqual({ input, isError: true, refused: true });
    }
    expect(calls).toHaveLength(0);
  });

  test("a path operand that leaves the project through a link is refused before running", async () => {
    const root = realpathSync(alphaDir);
    const outside = tempDir("keryx-q-outside-");
    symlinkSync(outside, path.join(root, "escape-link"));
    mkdirSync(path.join(root, "src"), { recursive: true });
    expect(pathStaysInProject(root, "escape-link/secret.ts")).toBe(false);
    expect(pathStaysInProject(root, "src/a.ts")).toBe(true);
    expect(pathStaysInProject(root, "not/yet/there.ts")).toBe(true);
    const { run, calls } = recordingRunner();
    const tool = keryxQueryTool({ listProjects, runKeryx: run });
    const refused = await tool.invoke({ project: "alpha", argv: ["gdgraph", "affected", "escape-link/secret.ts"] });
    expect(refused).toMatchObject({ isError: true, output: expect.stringContaining("leads out of the project") });
    expect(calls).toHaveLength(0);
    await tool.invoke({ project: "alpha", argv: ["gdgraph", "affected", "src/a.ts"] });
    expect(calls).toHaveLength(1);
  });

  test("wiki ask with its options first runs with the question first", async () => {
    const { run, calls } = recordingRunner();
    const tool = keryxQueryTool({ listProjects, runKeryx: run });
    await tool.invoke({ project: "alpha", argv: ["wiki", "ask", "--k", "5", "how are retries done?"] });
    expect(calls[0]?.argv).toEqual(["wiki", "ask", "how are retries done?", "--k", "5"]);
  });

  test("with the real runner over a fake keryx: the env reaching the child has no tokens", async () => {
    const saved = process.env["GH_TOKEN"];
    process.env["GH_TOKEN"] = "must-not-leak";
    try {
      const tool = keryxQueryTool({ listProjects, runKeryx: spawnKeryxRunner([process.execPath, fakeKeryx]) });
      const result = await tool.invoke({ project: "alpha", argv: ["flow", "list", "--json"] });
      expect(result.output).toContain('["flow","list","--json"]');
      expect(result.output).not.toContain("must-not-leak");
    } finally {
      if (saved === undefined) delete process.env["GH_TOKEN"];
      else process.env["GH_TOKEN"] = saved;
    }
  });
});

describe("keryx_query's turn output budget and reported timeout (A-F04, A-F13)", () => {
  const bigRunner: KeryxRunFn = async () => ({ exitCode: 0, output: "y".repeat(10_000), truncated: false, droppedBytes: 0, timedOut: false });

  test("one turn's runs share the budget; past it the next run is not started and says to answer with what is shown", async () => {
    let runs = 0;
    const counting: KeryxRunFn = async (request) => {
      runs += 1;
      return bigRunner(request);
    };
    const tool = keryxQueryTool({ listProjects, runKeryx: counting, turnOutputBudgetBytes: 16 * 1024 });
    const turn = new AbortController();
    expect((await tool.invoke({ project: "alpha", argv: ["flow", "list"] }, { signal: turn.signal })).output).not.toContain("budget");
    const cut = await tool.invoke({ project: "alpha", argv: ["flow", "list"] }, { signal: turn.signal });
    expect(cut.untrusted).toBe(true);
    expect(cut.output).toContain("not retrievable in this turn");
    const spent = await tool.invoke({ project: "alpha", argv: ["flow", "list"] }, { signal: turn.signal });
    expect(spent).toMatchObject({ isError: true, output: expect.stringContaining("is spent; nothing was read") });
    expect(runs).toBe(2);
  });

  test("a stopped run names the timeout it was given, not the query's", () => {
    const stopped = { exitCode: null, output: "", truncated: false, droppedBytes: 0, timedOut: true };
    expect(renderKeryxRun(["gdgraph", "build"], alphaDir, stopped, 600_000).output).toContain("stopped after 600 s without finishing");
    expect(renderKeryxRun(["flow", "list"], alphaDir, stopped).output).toContain("stopped after 60 s without finishing");
  });
});

describe("keryx card tools", () => {
  const specsWith = (run: KeryxRunFn) => new Map(assistantKeryxCardSpecs(run).map((spec) => [spec.name, spec] as const));

  test("each card names the exact command and project; yes runs it there, without the nested mark", async () => {
    const { run, calls } = recordingRunner();
    const specs = specsWith(run);
    const ctx = { projectRoot: alphaDir, now: () => new Date(), env: {} };
    const cases: Array<[string, Record<string, unknown>, string[]]> = [
      ["project_flow_start", { title: "Fix the lease" }, ["flow", "init", "--title", "Fix the lease"]],
      ["project_flow_block", { id: "541", reason: "waiting on review" }, ["flow", "block", "541", "--reason", "waiting on review"]],
      ["project_gdgraph_build", {}, ["gdgraph", "build"]],
    ];
    const graphCard = await (specs.get("project_gdgraph_build") as OperatorConfirmSpec<readonly string[]>).buildCard({}, ctx);
    if ("refusal" in graphCard) throw new Error(graphCard.refusal);
    expect(graphCard.lines).toContain("It may run the project's own graph runner (.metaproject/core/gdgraph/cli.ts): the project's code, run with your yes.");
    for (const [name, input, argv] of cases) {
      const spec = specs.get(name) as OperatorConfirmSpec<readonly string[]>;
      const card = await spec.buildCard(input, ctx);
      if ("refusal" in card) throw new Error(card.refusal);
      expect(card.lines).toContain(`Project: ${alphaDir}`);
      expect(card.lines.some((line) => line.startsWith("Command: keryx " + argv[0]))).toBe(true);
      expect(card.prepared).toEqual(argv);
      await spec.apply(input, ctx, { quote: "", answer: "yes", at: "", confirmedVia: "desktop-card", subject: card.subject, card: [] }, card.prepared);
    }
    expect(calls.map((call) => call.argv)).toEqual(cases.map(([, , argv]) => argv));
    expect(calls.every((call) => call.cwd === alphaDir && call.env["KERYX_TOOL_CALL"] === undefined)).toBe(true);
  });

  test("bad inputs are refused before a card", async () => {
    const specs = specsWith(recordingRunner().run);
    const ctx = { projectRoot: alphaDir, now: () => new Date(), env: {} };
    expect(await specs.get("project_flow_start")?.buildCard({ title: "" }, ctx)).toMatchObject({ refusal: expect.stringContaining("empty") });
    expect(await specs.get("project_flow_start")?.buildCard({ title: "--help" }, ctx)).toMatchObject({ refusal: expect.stringContaining("starts with -") });
    expect(await specs.get("project_flow_start")?.buildCard({ title: "a\nb" }, ctx)).toMatchObject({ refusal: expect.stringContaining("line breaks") });
    expect(await specs.get("project_flow_block")?.buildCard({ id: "1; rm", reason: "x" }, ctx)).toMatchObject({ refusal: expect.stringContaining("flow id") });
  });
});

/** A stand-in for a roster tool bound to a folder: records the root it was built for. */
function boundTool(name: string, root: string, log: string[], confirm = false): InteractiveTool {
  return {
    definition: { name, description: `${name} tool`, inputSchema: { type: "object", properties: { x: { type: "string" } }, required: ["x"] }, risk: confirm ? "write" : "read" },
    ...(confirm
      ? {
          confirmation: async (input: Record<string, unknown>) => {
            log.push(`card ${root} ${JSON.stringify(input)}`);
            return { card: [`Do ${String(input["x"])}?`, "line"], title: `Do ${String(input["x"])}?`, token: `tok-${root}` };
          },
          confirmationDeclined: (token: string) => log.push(`declined ${root} ${token}`),
        }
      : {}),
    invoke: async (input) => {
      log.push(`invoke ${root} ${JSON.stringify(input)}`);
      return { output: root, isError: false };
    },
  };
}

describe("project-scoped tools (the workspace-bound ones)", () => {
  test("take a required project and run the tool bound to that project's root, never the workspace", async () => {
    const log: string[] = [];
    const sample = boundTool("schedule_list", workspace, log);
    const scoped = projectScopedTool(sample, (root) => boundTool("schedule_list", root, log), { listProjects });
    expect(scoped.definition.inputSchema).toMatchObject({ required: ["project", "x"], properties: { project: expect.anything(), x: expect.anything() } });
    expect(await scoped.invoke({ project: "alpha", x: "1" })).toEqual({ output: realpathSync(alphaDir), isError: false });
    expect(log).toEqual([`invoke ${realpathSync(alphaDir)} {"x":"1"}`]);
    const missing = await scoped.invoke({ x: "1" });
    expect(missing).toMatchObject({ isError: true, output: expect.stringContaining("schedule_list refused: `project` is empty") });
    expect(scoped.refuseBeforeApproval?.({ project: "nope", x: "1" })).toMatchObject({ isError: true });
    expect(log.some((line) => line.includes(workspace))).toBe(false);
  });

  test("a run that would land in another root than the approval prompt named is refused", async () => {
    const log: string[] = [];
    let current: AssistantProject[] = projects;
    const deps = { listProjects, refreshProjects: async () => current };
    const scoped = projectScopedTool(boundTool("schedule_list", workspace, log), (root) => boundTool("schedule_list", root, log), deps);
    expect(scoped.refuseBeforeApproval?.({ project: "alpha", x: "1" })).toBeUndefined();
    expect(scoped.approvalSummary?.({ project: "alpha", x: "1" })).toContain(realpathSync(alphaDir));
    // Between the prompt and the run, the name "alpha" now names beta's folder.
    current = [project(betaDir, "alpha")];
    const result = await scoped.invoke({ project: "alpha", x: "1" });
    expect(result).toMatchObject({ isError: true, output: expect.stringContaining("the approval named") });
    expect(log).toEqual([]);
    // Asked again, the prompt resolves the same way the run does.
    current = projects;
    scoped.approvalSummary?.({ project: "alpha", x: "1" });
    expect(await scoped.invoke({ project: "alpha", x: "1" })).toEqual({ output: realpathSync(alphaDir), isError: false });
  });

  test("a card carries the project, and its yes reaches the instance that issued it", async () => {
    const log: string[] = [];
    const scoped = projectScopedTool(boundTool("schedule_run", workspace, log, true), (root) => boundTool("schedule_run", root, log, true), { listProjects });
    const card = await scoped.confirmation?.({ project: "beta", x: "nightly" });
    if (card === undefined || "error" in card) throw new Error("no card");
    expect(card.card).toEqual(["Do nightly?", `Project: ${realpathSync(betaDir)}`, "line"]);
    expect(card.title).toContain(`(project ${path.basename(betaDir)})`);
    scoped.confirmationDeclined?.(card.token as string);
    expect(log).toContain(`declined ${realpathSync(betaDir)} tok-${realpathSync(betaDir)}`);
    expect(await scoped.confirmation?.({ project: "nope", x: "nightly" })).toMatchObject({ error: expect.stringContaining("refused") });
  });

  test("scopeAssistantTools drops search_code, rebinds operator cards and schedules, adds keryx_query, and the keryx cards only with operator cards", () => {
    const tools = ["read_file", "search_code", "schedule_create", "schedule_list", "schedule_run", "flow_confirm"].map((name) => boundTool(name, workspace, []));
    const withCards = scopeAssistantTools(tools, { listProjects }, true);
    const names = withCards.map((tool) => tool.definition.name);
    // search_code runs `keryx ctx rg`, which writes gdctx logs where it searches: neither into a project nor the chat folder.
    expect(names).toEqual(["read_file", "schedule_create", "schedule_list", "schedule_run", "flow_confirm", "keryx_query", "project_flow_start", "project_flow_block", "project_gdgraph_build"]);
    for (const tool of withCards) {
      const takesProject = (tool.definition.inputSchema as { required?: string[] }).required?.includes("project") === true;
      expect({ name: tool.definition.name, takesProject }).toEqual({ name: tool.definition.name, takesProject: tool.definition.name !== "read_file" });
    }
    const keryxCards = withCards.filter((tool) => tool.definition.name.startsWith("project_"));
    expect(keryxCards.every((tool) => tool.definition.risk === "write" && tool.confirmation !== undefined && tool.autoModeGrant !== true)).toBe(true);
    const runCard = withCards.find((tool) => tool.definition.name === "schedule_run");
    expect(runCard?.confirmation).toBeDefined();
    expect(runCard?.autoModeGrant).not.toBe(true);
    expect(scopeAssistantTools(tools, { listProjects }, false).map((tool) => tool.definition.name)).not.toContain("project_flow_start");
  });

  test("the real schedule_run card, scoped: bound to the project's root and asked in every mode", async () => {
    const root = realpathSync(alphaDir);
    mkdirSync(path.join(root, ".metaproject"), { recursive: true });
    const tools = scopeAssistantTools([boundTool("schedule_run", workspace, [])], { listProjects }, true);
    const runCard = tools.find((tool) => tool.definition.name === "schedule_run") as InteractiveTool;
    expect(runCard.confirmationApplies).toBeUndefined();
    const card = await runCard.confirmation?.({ project: "alpha", name: "nightly" });
    // No such schedule in alpha: the card is refused from alpha's own store, which shows it looked there.
    expect(card).toMatchObject({ error: expect.any(String) });
    const invoked = await runCard.invoke({ project: "alpha", name: "nightly" });
    expect(invoked).toMatchObject({ isError: true, output: expect.stringContaining("no operator-confirmed card") });
  });
});

describe("the real schedule_run card, scoped over a seeded schedule", () => {
  let keyHome = "";
  const saved = { HOME: process.env["HOME"], XDG_DATA_HOME: process.env["XDG_DATA_HOME"] };
  const NOW = new Date("2026-10-15T18:30:00.000Z");
  const host = (): ScheduleHost => ({
    backend: "systemd",
    unitDir: path.join(keyHome, "units"),
    user: "someone",
    invocation: { execPath: "/bin/true", scriptPath: "/bin/true" },
    run: async (command): Promise<CommandResult> => (command === "loginctl" ? { code: 0, stdout: "Linger=yes\n", stderr: "" } : { code: 0, stdout: "", stderr: "" }),
  });
  let alpha = "";
  let beta = "";
  let scheduleProjects: AssistantProject[] = [];

  beforeEach(async () => {
    keyHome = tempDir("keryx-q-schedule-key-");
    alpha = realpathSync(tempDir("keryx-q-schedule-alpha-"));
    beta = realpathSync(tempDir("keryx-q-schedule-beta-"));
    for (const root of [alpha, beta]) mkdirSync(path.join(root, ".metaproject"), { recursive: true });
    scheduleProjects = [project(alpha, "alpha"), project(beta, "beta")];
    process.env["HOME"] = keyHome;
    process.env["XDG_DATA_HOME"] = path.join(keyHome, ".local", "share");
    const drafted = await draftSchedule(
      { name: "nightly", cadence: "every 4 hours", prompt: "Summarise open work", provider: "anthropic", model: "claude-x", rates: { inputUsdPerMTok: 3, outputUsdPerMTok: 15 }, ceilingUsd: 0.5, tools: [], repos: [] },
      { projectRoot: alpha, host: host(), now: () => NOW, accountOf: async () => "someone", checkCredential: async () => ({ ok: true }) },
    );
    if (!drafted.ok) throw new Error(drafted.problems.join("; "));
    await confirmSchedule(alpha, drafted.draft, host());
  });
  afterEach(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  function scopedRun(ran: string[]): InteractiveTool {
    const specs = otherConfirmSpecs({ host: host(), runSchedule: async (root, name) => void ran.push(`${root} ${name}`) });
    const tools = scopeAssistantTools([boundTool("schedule_run", workspace, [])], { listProjects: () => scheduleProjects, specs }, true);
    return tools.find((tool) => tool.definition.name === "schedule_run") as InteractiveTool;
  }

  test("the card is built from alpha's own store and its yes runs the schedule there", async () => {
    const ran: string[] = [];
    const runCard = scopedRun(ran);
    const card = await runCard.confirmation?.({ project: "alpha", name: "nightly" });
    if (card === undefined || "error" in card) throw new Error(`expected a card, got ${JSON.stringify(card)}`);
    expect(card.card).toContain(`Project: ${alpha}`);
    expect(card.card.join("\n")).toContain("schedule: nightly");
    const result = await runCard.invoke({ project: "alpha", name: "nightly" }, { confirmationToken: card.token as string, confirmationVia: "local" });
    expect(result.isError).not.toBe(true);
    expect(ran).toEqual([`${alpha} nightly`]);
  });

  test("beta has no such schedule, and alpha's card token used for beta is refused and runs nothing", async () => {
    const ran: string[] = [];
    const runCard = scopedRun(ran);
    expect(await runCard.confirmation?.({ project: "beta", name: "nightly" })).toMatchObject({ error: expect.stringContaining("no schedule named") });
    const card = await runCard.confirmation?.({ project: "alpha", name: "nightly" });
    if (card === undefined || "error" in card) throw new Error("expected a card");
    const crossed = await runCard.invoke({ project: "beta", name: "nightly" }, { confirmationToken: card.token as string, confirmationVia: "local" });
    expect(crossed.isError).toBe(true);
    expect(ran).toEqual([]);
  });
});
