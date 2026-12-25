// Flow 565, AC3 and AC5: `flow close` and `flow reopen` at the service level, plus how the CLI shows a closed flow.
//
// The service takes the operator's confirmation as an injected async callback (`confirm`), the same way
// `complete` takes `confirmExceptions`. The callback receives the question the operator is shown as its first
// argument and returns `{ operatorWords, confirmedVia, hostQuestion? }`, or `undefined` for "no".
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { flowCommand, flowServiceDeps } from "../commands/flow";
import { validateAgainstSchemaObject } from "../contracts/validator";
import { withGithubEnv } from "../lib/github-env-scope";
import { closeDetails, reopenQuestion } from "./closure";
import { flowStateSchema } from "./schema";
import { closeQuestion, createFlowService, workingTreeHead } from "./service";
import { writeCleanReviewPackage } from "./review-fixtures";
import type { FlowService, FlowServiceDeps, FlowState, GateOutcome, OperatorConfirm, TrackerAdapter } from "./types";

let ROOT = "";
const HEAD = "1234abcd1234abcd1234abcd1234abcd1234abcd";
const PR = "https://github.com/acme/app/pull/1";
const ORIGINAL_CWD = process.cwd();
const realLog = console.log;
const realError = console.error;

function fakeTracker(over: Partial<TrackerAdapter> = {}): TrackerAdapter {
  return {
    id: "fake",
    detect: async () => true,
    parseRef: () => null,
    fetchIssue: async () => ({ title: "Issue title", body: "body" }),
    prStatus: async () => ({ exists: true, isDraft: true, checksGreen: true, headSha: HEAD }),
    comment: async () => true,
    ...over,
  };
}

async function fresh(deps: Partial<FlowServiceDeps> = {}): Promise<FlowService> {
  if (ROOT) await rm(ROOT, { recursive: true, force: true });
  ROOT = await mkdtemp(path.join(tmpdir(), "keryx-close-"));
  await mkdir(path.join(ROOT, ".metaproject"), { recursive: true });
  return createFlowService({
    tracker: fakeTracker(),
    healthGate: async () => ({ status: "pass", reasons: [] }),
    now: () => new Date("2026-12-22T10:00:00Z"),
    ...deps,
  });
}

afterEach(async () => {
  console.log = realLog;
  console.error = realError;
  process.chdir(ORIGINAL_CWD);
  process.exitCode = 0;
  if (ROOT) {
    await rm(ROOT, { recursive: true, force: true });
    ROOT = "";
  }
});

const flowDir = (dir: string, file: string) => path.join(ROOT, ".metaproject", "flows", dir, file);

async function writeAc(dir: string, criteria: string[]): Promise<void> {
  await writeFile(
    flowDir(dir, "acceptance-criteria.md"),
    `# Acceptance Criteria\n\n## Criteria\n\n${criteria.map((c, i) => `- AC${i + 1}: ${c}`).join("\n")}\n`,
    "utf8",
  );
}

async function onDisk(dir: string): Promise<FlowState> {
  return JSON.parse(await readFile(flowDir(dir, "flow.json"), "utf8")) as FlowState;
}

/** Every byte a refused close or reopen must leave alone. */
async function bytesOf(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const name of (await readdir(path.join(ROOT, ".metaproject", "flows", dir))).sort()) {
    try {
      out[name] = await readFile(flowDir(dir, name), "utf8");
    } catch {
      out[name] = "<directory>";
    }
  }
  return out;
}

const YES = async () => ({ operatorWords: "yes", confirmedVia: "terminal" as const });
const NO = async () => undefined;
/** A yes given to a host question, as `source:ref` names it. */
const HOST = (ref: string, source = "codex") => async (questionText: string) => ({
  operatorWords: "yes", confirmedVia: "host-question" as const,
  hostQuestion: { source, ref, questionText, answerText: "yes", time: "2026-12-22T10:00:00.000Z" },
});

async function inProgress(service: FlowService, opts: { requireConfirmation?: boolean } = {}): Promise<{ id: string; dir: string }> {
  const { flow, dir: created } = await service.init({ cwd: ROOT, title: "Operator closure", owner: "Aleks", ...opts });
  const dir = path.basename(created);
  await writeAc(dir, ["First criterion", "Second criterion"]);
  await service.freeze({ cwd: ROOT, id: flow.id });
  await service.start({ cwd: ROOT, id: flow.id });
  return { id: flow.id, dir };
}

async function blocked(service: FlowService) {
  const made = await inProgress(service);
  await service.block({ cwd: ROOT, id: made.id, reason: "waiting on the vendor" });
  return made;
}

async function implemented(service: FlowService, opts: { requireConfirmation?: boolean } = {}) {
  const made = await inProgress(service, opts);
  await service.implemented({ cwd: ROOT, id: made.id, prUrl: PR });
  return made;
}

/** A flow every gate passes: frozen, confirmed, tasks done, a clean review round. */
async function passingImplemented(service: FlowService, opts: { requireConfirmation?: boolean } = {}) {
  const made = await implemented(service, opts);
  await service.acConfirm({ cwd: ROOT, id: made.id, criterion: "AC1" });
  await service.acConfirm({ cwd: ROOT, id: made.id, criterion: "AC2" });
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: made.dir, head: HEAD, prUrl: PR });
  for (const taskId of ["T1", "T2", "T3", "T4"]) await service.taskDone({ cwd: ROOT, id: made.id, taskId });
  return made;
}

/** The stored package passes the published schema and `flow check`, so a closed flow never turns `flow check` red. */
async function expectSchemaValid(service: FlowService, dir: string): Promise<void> {
  expect(validateAgainstSchemaObject(flowStateSchema(), await onDisk(dir))).toMatchObject({ valid: true });
  expect((await service.check({ cwd: ROOT })).issues.filter((issue) => issue.kind === "schema")).toEqual([]);
}

async function expectNothingWritten(dir: string, run: () => Promise<unknown>): Promise<void> {
  const before = await bytesOf(dir);
  await expect(run()).rejects.toThrow();
  expect(await bytesOf(dir)).toEqual(before);
}

describe("AC3: a confirmed close from blocked, implemented and in-progress", () => {
  test("blocked with failing tasks and criteria: status closed, the full closure, previousStatus moved", async () => {
    const service = await fresh();
    const { id, dir } = await blocked(service);
    const before = await onDisk(dir);
    const criteria = await readFile(flowDir(dir, "acceptance-criteria.md"));
    const check = await service.checkComplete({ cwd: ROOT, id });
    expect(check.gates.filter((g) => g.status === "fail").map((g) => g.name)).toEqual(expect.arrayContaining(["tasks", "acceptance-criteria"]));
    expect(before.previousStatus).toBe("in-progress");

    let question = "";
    const closed = await service.close({
      cwd: ROOT, id, kind: "abandoned", reason: "vendor dropped the API", pr: PR,
      confirm: async (q: string) => { question = q; return { operatorWords: "да", confirmedVia: "terminal" as const }; },
    });

    expect(question).toContain(id);
    expect(question).toContain("abandoned");
    expect(question).toContain("vendor dropped the API");
    const flow = await onDisk(dir);
    expect(closed.status).toBe("closed");
    expect(flow.status).toBe("closed");
    expect(flow.closure).toMatchObject({
      kind: "abandoned",
      reason: "vendor dropped the API",
      confirmedVia: "terminal",
      operatorWords: "да",
      fromStatus: "blocked",
      fromPreviousStatus: "in-progress",
      pr: { url: PR, state: "unverified" },
    });
    expect(flow.closure?.closedAt).toMatch(/^2026-12-22T/);
    expect(flow.closure?.closedBy).toBeTruthy();
    expect(flow.closure?.head === null || typeof flow.closure?.head === "string").toBe(true);
    expect(flow.closure?.gates.map((g) => [g.name, g.status, g.detail])).toEqual(check.gates.map((g) => [g.name, g.status, g.detail]));
    expect(flow.closure?.transition).toEqual({ allowed: check.transition.allowed, detail: check.transition.detail });
    expect(flow.closure?.transition.allowed).toBe(false);
    // The top-level previousStatus moves into the closure; Desktop reads the top level.
    expect(flow.previousStatus).toBeUndefined();
    expect("previousStatus" in flow).toBe(false);
    await expectSchemaValid(service, dir);
    // Nothing else about the package changes.
    expect(await readFile(flowDir(dir, "acceptance-criteria.md"))).toEqual(criteria);
    expect(flow.tasks).toEqual(before.tasks);
    expect(flow.signatures ?? []).toEqual(before.signatures ?? []);
    expect((flow.signatures ?? []).some((s) => s.kind === "complete")).toBe(false);
    expect(flow.history.at(-1)?.event).toBe("closed");
    expect(await readFile(flowDir(dir, "journal.md"), "utf8")).toMatch(/abandoned[\s\S]*vendor dropped the API|vendor dropped the API[\s\S]*abandoned/);
  });

  test("implemented with failing acceptance criteria and review: closes, naming the failing gates", async () => {
    const service = await fresh();
    const { id, dir } = await implemented(service);
    const criteria = await readFile(flowDir(dir, "acceptance-criteria.md"));
    const check = await service.checkComplete({ cwd: ROOT, id });
    expect(check.transition.allowed).toBe(true);
    expect(check.gates.filter((g) => g.status === "fail").map((g) => g.name)).toEqual(expect.arrayContaining(["acceptance-criteria", "review"]));

    await service.close({ cwd: ROOT, id, kind: "landed", reason: "shipped from another branch", confirm: YES });

    const flow = await onDisk(dir);
    expect(flow.status).toBe("closed");
    expect(flow.closure).toMatchObject({ kind: "landed", fromStatus: "implemented", confirmedVia: "terminal" });
    expect(flow.closure?.fromPreviousStatus).toBeUndefined();
    expect(flow.closure?.transition.allowed).toBe(true);
    expect(flow.closure?.gates.filter((g) => g.status === "fail").map((g) => g.name)).toEqual(expect.arrayContaining(["acceptance-criteria", "review"]));
    expect(await readFile(flowDir(dir, "acceptance-criteria.md"))).toEqual(criteria);
    expect((flow.signatures ?? []).some((s) => s.kind === "complete")).toBe(false);
  });

  test("in-progress: closes with fromStatus in-progress", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "no longer needed", confirm: YES });
    const flow = await onDisk(dir);
    expect(flow.status).toBe("closed");
    expect(flow.closure).toMatchObject({ kind: "abandoned", fromStatus: "in-progress" });
    expect(flow.closure?.pr).toBeUndefined();
  });

  test("superseded records what replaced it; the host-question channel keeps the question", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    const hostQuestion = { source: "codex", ref: "q1", questionText: "q", answerText: "yes", time: "2026-12-22T10:00:00.000Z" };
    let question = "";
    await service.close({
      cwd: ROOT, id, kind: "superseded", reason: "replaced by the rewrite", supersededBy: "https://example.com/flows/566",
      confirm: async (q: string) => { question = q; return { operatorWords: "yes", confirmedVia: "host-question" as const, hostQuestion }; },
    });
    // The operator says yes to the pointer too: it is in the question, not only in the record.
    expect(question).toContain("Reason: replaced by the rewrite. Superseded by: https://example.com/flows/566. Context: {");
    const flow = await onDisk(dir);
    expect(flow.closure).toMatchObject({ kind: "superseded", supersededBy: "https://example.com/flows/566", confirmedVia: "host-question", hostQuestion });
    await expectSchemaValid(service, dir);
  });

  test("the question names no superseding flow when there is none", async () => {
    const service = await fresh();
    const { id } = await inProgress(service);
    let question = "";
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: async (q: string) => { question = q; return YES(); } });
    expect(question).toContain("Reason: why. Context: {");
    expect(question).not.toContain("Superseded by");
  });

  test("the PR state is what the tracker says; anything it does not say is unverified", async () => {
    const status = (over: object) => ({ prStatus: async () => ({ exists: true, isDraft: false, checksGreen: true, headSha: HEAD, ...over }) });
    const cases: Array<[Partial<FlowServiceDeps>, string]> = [
      [{ tracker: fakeTracker(status({ state: "MERGED" })) }, "merged"],
      [{ tracker: fakeTracker(status({ state: "OPEN" })) }, "open"],
      [{ tracker: fakeTracker(status({ state: "CLOSED" })) }, "closed"],
      [{ tracker: fakeTracker(status({ state: "MERGED", exists: false })) }, "unverified"],
      [{ tracker: fakeTracker({ ...status({ state: "MERGED" }), detect: async () => false }) }, "unverified"],
      [{ tracker: null }, "unverified"],
    ];
    for (const [deps, state] of cases) {
      const service = await fresh(deps);
      const { id, dir } = await inProgress(service);
      await service.close({ cwd: ROOT, id, kind: "landed", reason: "why", pr: PR, confirm: YES });
      expect((await onDisk(dir)).closure?.pr).toEqual({ url: PR, state } as never);
    }
  });

  test("confirm receives the very check and HEAD the closure records", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    let seen: unknown;
    await service.close({
      cwd: ROOT, id, kind: "abandoned", reason: "why",
      confirm: async (_q, snapshot) => { seen = { gates: snapshot.check.gates, detail: snapshot.check.transition.detail, head: snapshot.head }; return YES(); },
    });
    const { closure } = await onDisk(dir);
    expect(seen).toEqual({ gates: closure!.gates, detail: closure!.transition.detail, head: closure!.head });
  });

  test("confirm receives the PR state the closure records and the tasks as they are", async () => {
    const service = await fresh({ tracker: fakeTracker({ prStatus: async () => ({ exists: true, isDraft: false, checksGreen: true, headSha: HEAD, state: "OPEN" }) }) });
    const { id, dir } = await inProgress(service);
    await service.taskAttempt({ cwd: ROOT, id, taskId: "T1", outcome: "started" });
    let lines: string[] = [];
    let question = "";
    await service.close({
      cwd: ROOT, id, kind: "landed", reason: "why", pr: PR,
      confirm: async (q, snapshot) => { question = q; lines = closeDetails(snapshot.check, snapshot); return YES(); },
    });
    expect(lines).toContain(`PR: ${PR} (open)`);
    expect(lines).toContain("- T1: started 2026-12-22T10:00:00.000Z, no end recorded");
    expect((await onDisk(dir)).closure?.pr).toEqual({ url: PR, state: "open" });
    // Beside the question, not in it.
    expect(question).not.toContain("(open)");
    expect(question).not.toContain("no end recorded");
  });

  test("a tracker that cannot answer leaves the PR unverified and does not refuse the close", async () => {
    const service = await fresh({ tracker: fakeTracker({ prStatus: async () => { throw new Error("offline"); } }) });
    const { id, dir } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "landed", reason: "merged by hand", pr: PR, confirm: YES });
    expect((await onDisk(dir)).closure?.pr).toEqual({ url: PR, state: "unverified" });
  });

  test("a blocked flow whose gates all pass still closes; the refusal for passing gates does not apply", async () => {
    const service = await fresh();
    const { id, dir } = await passingImplemented(service);
    await service.block({ cwd: ROOT, id, reason: "paused before completion" });
    const check = await service.checkComplete({ cwd: ROOT, id });
    expect(check.transition.allowed).toBe(false);
    expect(check.gates.every((g) => g.status === "pass" || g.status === "skipped")).toBe(true);

    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "paused for good", confirm: YES });
    const flow = await onDisk(dir);
    expect(flow.status).toBe("closed");
    expect(flow.closure?.fromStatus).toBe("blocked");
    expect(flow.closure?.fromPreviousStatus).toBe("implemented");
  });
});

describe("the close question is short; the details stand beside it", () => {
  const NAMES: GateOutcome["name"][] = [
    "acceptance-criteria", "pull-request", "base-branch", "tasks", "owner", "folder-committed", "review", "health", "security", "confirmation",
  ];
  const gates: GateOutcome[] = [
    ...NAMES.map((name) => ({ name, status: "fail" as const, detail: `${name} ${"is not in order ".repeat(15)}` })),
    { name: "main-merge", status: "pass", detail: "contained" },
  ];
  const base = {
    id: "565", kind: "abandoned" as const, reason: "vendor left", gates, transition: { detail: "blocked" }, head: "a".repeat(40), pr: PR,
  };
  const digest = (question: string) => (JSON.parse(question.slice(question.indexOf("{"))) as { gates: string }).gates;

  test("ten failing gates: names only, under 400 characters", () => {
    const question = closeQuestion(base);
    expect(question).toBe(
      `Close flow 565 as abandoned without completing it? Failing gates: ${NAMES.join(", ")}. Reason: vendor left. ` +
        `Context: {"head":"${"a".repeat(40)}","pr":"${PR}","gates":"${digest(question)}"}`,
    );
    expect(question.length).toBeLessThan(400);
    expect(digest(question)).toMatch(/^[0-9a-f]{12}$/);
    expect(closeQuestion(base)).toBe(question);
  });

  test("the digest changes with one gate's detail and with the transition, and with nothing that is not failing", () => {
    const question = closeQuestion(base);
    const detail = closeQuestion({ ...base, gates: gates.map((g) => (g.name === "tasks" ? { ...g, detail: "not done: T1" } : g)) });
    const transition = closeQuestion({ ...base, transition: { detail: "implemented → completing" } });
    expect(new Set([question, detail, transition].map(digest)).size).toBe(3);
    // Only the digest differs, so it alone makes an old answer stale.
    for (const changed of [detail, transition]) expect(changed.replace(digest(changed), digest(question))).toBe(question);
    expect(closeQuestion({ ...base, gates: gates.map((g) => (g.status === "pass" ? { ...g, detail: "other" } : g)) })).toBe(question);
  });

  test("with no failing gate both say so in words", () => {
    const passing = gates.filter((g) => g.status === "pass");
    expect(closeQuestion({ ...base, gates: passing })).toContain("without completing it? No gate is failing. Reason:");
    expect(closeDetails({ gates: passing, transition: base.transition })).toEqual(["No gate is failing.", "Transition: blocked"]);
  });

  test("the details name each failing gate of a real flow on its own line, without the fix command", async () => {
    const service = await fresh();
    const { id } = await inProgress(service);
    await service.taskDone({ cwd: ROOT, id, taskId: "T1", disposition: "blocked", reason: "vendor" });
    const check = await service.checkComplete({ cwd: ROOT, id });
    const failing = check.gates.filter((g) => g.status === "fail");
    const lines = closeDetails(check);
    expect(lines).toHaveLength(failing.length + 2);
    expect(lines[0]).toBe("Failing gates:");
    const tasks = lines.find((line) => line.startsWith("- tasks: "));
    expect(tasks).toContain("not done: T2, T3, T4");
    expect(tasks).toContain("blocked: T1");
    expect(tasks).not.toMatch(/keryx flow|nothing closes|resolve it/);
  });

  test("a task skipped without a reason is named without the command that would record one", async () => {
    const service = await fresh();
    const { id } = await inProgress(service);
    await service.taskDone({ cwd: ROOT, id, taskId: "T1", disposition: "skipped" });
    const check = await service.checkComplete({ cwd: ROOT, id });
    // The gate does print the command: what is asserted below is that the details cut it.
    expect(check.gates.find((g) => g.name === "tasks")?.detail).toContain("(use: keryx flow task done");
    const tasks = closeDetails(check).find((line) => line.startsWith("- tasks: "));
    expect(tasks).toContain("skipped without a recorded reason: T1");
    expect(tasks).not.toContain("keryx flow");
  });

  test("the details show the PR with its state and name every open attempt, and neither when there is none", () => {
    const passing = gates.filter((g) => g.status === "pass");
    const check = { gates: passing, transition: base.transition };
    const task = (id: string, log: object[], over: object = {}) =>
      ({ id, title: id, kind: "implement", status: "todo", attempts: { count: log.length, log }, ...over }) as never;
    const started = { at: "2026-12-22T09:00:00.000Z", outcome: "started", detail: "line one\nline two" };
    const failed = { at: "2026-12-22T09:30:00.000Z", outcome: "failed" };
    const tasks = [
      task("T1", [started]),
      task("T2", [started, failed]),
      task("T3", []),
      task("T4", [started], { status: "done" }),
      task("T5", [], { attempts: { count: 2, log: [] } }),
    ];
    for (const state of ["merged", "open", "closed", "unverified"] as const) {
      expect(closeDetails(check, { pr: { url: PR, state }, tasks })).toEqual([
        "No gate is failing.",
        "Transition: blocked",
        `PR: ${PR} (${state})`,
        "Open attempts (closing leaves them open):",
        "- T1: started 2026-12-22T09:00:00.000Z, no end recorded",
        "- T5: no end recorded",
      ]);
    }
    expect(closeDetails(check, { tasks: [task("T2", [started, failed])] })).toEqual(["No gate is failing.", "Transition: blocked"]);
  });

  test("a stated signer is in both questions, and without one the texts are unchanged", () => {
    expect(closeQuestion({ ...base, supersededBy: "566", signedBy: "Dana" })).toContain("Reason: vendor left. Superseded by: 566. Signed by: Dana. Context: {");
    expect(closeQuestion(base)).not.toContain("Signed by");
    const closure = { kind: "abandoned", reason: "paused", fromStatus: "blocked" } as never;
    const reopen = { id: "565", closure, reason: "back", head: null };
    expect(reopenQuestion({ ...reopen, signedBy: "Dana" })).toBe(
      'Reopen flow 565 as blocked? Closed as abandoned: paused. Reason: back. Signed by: Dana. Context: {"head":null}',
    );
    expect(reopenQuestion(reopen)).toBe('Reopen flow 565 as blocked? Closed as abandoned: paused. Reason: back. Context: {"head":null}');
  });

  test("the fix is cut from the owner, folder and confirmation gates as the service words them", async () => {
    const service = await fresh();
    const root = ROOT;
    await Bun.spawn(["git", "init", "-q"], { cwd: root }).exited;
    const { flow } = await service.init({ cwd: root, title: "No owner", requireConfirmation: true });
    const lines = closeDetails(await service.checkComplete({ cwd: root, id: flow.id }));
    const line = (name: string) => lines.find((text) => text.startsWith(`- ${name}: `));
    expect(line("owner")).toBe("- owner: no owner set");
    expect(line("folder-committed")).toMatch(/is not committed$/);
    expect(line("confirmation")).toMatch(/^- confirmation: token_required: this flow requires a confirmation token[^;]*$/);

    await writeFile(path.join(root, ".gitignore"), ".metaproject/\n");
    const ignored = closeDetails(await service.checkComplete({ cwd: root, id: flow.id }));
    expect(ignored.find((text) => text.startsWith("- folder-committed"))).toMatch(/is ignored by git, so it cannot be committed$/);
  });
});

describe("AC3: refusals leave flow.json and the package byte-identical", () => {
  test("argument refusals: missing or unknown kind, empty or multi-line reason, mismatched --superseded-by", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    const base = { cwd: ROOT, id, confirm: YES };
    let asked = 0;
    const counting = async () => { asked++; return { operatorWords: "yes", confirmedVia: "terminal" as const }; };
    for (const bad of [
      { kind: undefined, reason: "why" },
      { kind: "finished", reason: "why" },
      { kind: "abandoned", reason: undefined },
      { kind: "abandoned", reason: "   " },
      { kind: "abandoned", reason: "line one\nline two" },
      { kind: "abandoned", reason: "why", supersededBy: "566" },
      { kind: "landed", reason: "why", supersededBy: "566" },
      { kind: "superseded", reason: "why" },
      // `gh pr view <pr>` would read a leading dash as an option of its own.
      { kind: "landed", reason: "why", pr: "-Rother/repo" },
      { kind: "landed", reason: "why", pr: " --web" },
      { kind: "abandoned", reason: "why", signedBy: "Dana\u202e" },
      { kind: "abandoned", reason: "why", signedBy: "Dana\nQ" },
      { kind: "abandoned", reason: "why", signedBy: "  " },
    ]) {
      await expectNothingWritten(dir, () => service.close({ ...base, confirm: counting, ...(bad as object) } as never));
    }
    // An argument refusal comes before the question: the operator is never asked about a malformed request.
    expect(asked).toBe(0);
  });

  test("a flow that passes its gates is refused with a pointer to `flow complete`", async () => {
    const service = await fresh();
    const { id, dir } = await passingImplemented(service);
    const check = await service.checkComplete({ cwd: ROOT, id });
    expect(check.transition.allowed).toBe(true);
    expect(check.gates.every((g) => g.status === "pass" || g.status === "skipped")).toBe(true);
    const before = await bytesOf(dir);
    await expect(service.close({ cwd: ROOT, id, kind: "landed", reason: "done anyway", confirm: YES })).rejects.toThrow(
      new RegExp(`passes its gates; run keryx flow complete ${id}`),
    );
    expect(await bytesOf(dir)).toEqual(before);
  });

  test("a flow that lacks only its confirmation token is refused, pointing at confirm then complete", async () => {
    const service = await fresh();
    const { id, dir } = await passingImplemented(service, { requireConfirmation: true });
    const check = await service.checkComplete({ cwd: ROOT, id });
    expect(check.gates.filter((g) => g.status === "fail").map((g) => g.name)).toEqual(["confirmation"]);
    const before = await bytesOf(dir);
    await expect(service.close({ cwd: ROOT, id, kind: "landed", reason: "done anyway", confirm: YES })).rejects.toThrow(
      `keryx flow confirm ${id}, then keryx flow complete ${id} --confirm-token <token>`,
    );
    expect(await bytesOf(dir)).toEqual(before);

    // Control: another failing gate means it cannot complete, so it closes.
    const other = await fresh();
    const open = await implemented(other, { requireConfirmation: true });
    await other.close({ cwd: ROOT, id: open.id, kind: "abandoned", reason: "why", confirm: YES });
    expect((await onDisk(open.dir)).status).toBe("closed");
  });

  test("done and closed flows are refused", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    // Put the fixture in `done` the way a finished completion leaves it.
    const raw = await onDisk(dir);
    await writeFile(flowDir(dir, "flow.json"), `${JSON.stringify({ ...raw, status: "done" }, null, 2)}\n`, "utf8");
    await expectNothingWritten(dir, () => service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: YES }));

    const second = await fresh();
    const made = await inProgress(second);
    await second.close({ cwd: ROOT, id: made.id, kind: "abandoned", reason: "first", confirm: YES });
    await expectNothingWritten(made.dir, () => second.close({ cwd: ROOT, id: made.id, kind: "landed", reason: "second", confirm: YES }));
  });

  test("the operator declining, or the confirmation refusing, writes nothing", async () => {
    const service = await fresh();
    const { id, dir } = await blocked(service);
    await expectNothingWritten(dir, () => service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: NO }));
    await expectNothingWritten(dir, () =>
      service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: async () => { throw new Error("no operator terminal"); } }),
    );
    expect((await onDisk(dir)).status).toBe("blocked");
  });

  test("an unknown flow id is refused", async () => {
    const service = await fresh();
    await inProgress(service);
    await expect(service.close({ cwd: ROOT, id: "999", kind: "abandoned", reason: "why", confirm: YES })).rejects.toThrow();
  });
});

describe("AC3: closed is terminal for the other verbs", () => {
  test("`flow block` on a closed flow is refused and writes nothing", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: YES });
    await expectNothingWritten(dir, () => service.block({ cwd: ROOT, id, reason: "again" }));
  });

  test("unblock and recover leave a closed flow alone", async () => {
    const service = await fresh();
    const { id, dir } = await blocked(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: YES });
    await expectNothingWritten(dir, () => service.unblock({ cwd: ROOT, id }));
    await expectNothingWritten(dir, () => service.recover({ cwd: ROOT, id, reason: "no" }));
  });
});

describe("task verbs on a closed flow", () => {
  const VERBS: Array<[string, (service: FlowService, id: string) => Promise<FlowState>]> = [
    ["task add", (service, id) => service.taskAdd({ cwd: ROOT, id, title: "More work" })],
    ["task done", (service, id) => service.taskDone({ cwd: ROOT, id, taskId: "T1" })],
    ["task attempt", (service, id) => service.taskAttempt({ cwd: ROOT, id, taskId: "T1", outcome: "started" })],
    ["task depends", (service, id) => service.taskDepends({ cwd: ROOT, id, taskId: "T2", dependsOn: ["T1"], reason: "order" })],
  ];

  test("each is refused, writes nothing and points to `flow reopen`", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: YES });
    for (const [verb, run] of VERBS) {
      const before = await bytesOf(dir);
      await expect(run(service, id)).rejects.toThrow(new RegExp(`flow ${verb}: flow ${id} is closed.*keryx flow reopen ${id}`));
      expect(await bytesOf(dir)).toEqual(before);
    }
    await service.reopen({ cwd: ROOT, id, reason: "back", confirm: YES });
    for (const [, run] of VERBS) await run(service, id);
  });

  test("a done flow still accepts them", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await writeFile(flowDir(dir, "flow.json"), `${JSON.stringify({ ...(await onDisk(dir)), status: "done" }, null, 2)}\n`, "utf8");
    for (const [, run] of VERBS) expect((await run(service, id)).status).toBe("done");
  });
});

describe("criteria and base verbs on a closed flow", () => {
  const VERBS: Array<[string, (service: FlowService, id: string) => Promise<FlowState>, string[]]> = [
    ["flow ac confirm", (service, id) => service.acConfirm({ cwd: ROOT, id, criterion: "AC1" }), ["ac", "confirm", "ID", "AC1"]],
    ["flow ac update", (service, id) => service.acUpdate({ cwd: ROOT, id, reason: "reworded", criterion: "AC2", text: "Another text" }),
      ["ac", "update", "ID", "--criterion", "AC2", "--text", "Another text", "--reason", "reworded"]],
    ["flow base set", (service, id) => service.baseSet({ cwd: ROOT, id, base: "release", reason: "retargeted" }),
      ["base", "set", "ID", "--base", "release", "--reason", "retargeted"]],
  ];

  for (const [verb, run, args] of VERBS) {
    test(`\`${verb}\` is refused, writes nothing, says how to reopen, and works again after a reopen`, async () => {
      const service = await fresh();
      const { id, dir } = await inProgress(service);
      await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: YES });
      // flow.json, acceptance-criteria.md and journal.md are among these.
      const before = await bytesOf(dir);
      const refusal = `${verb}: flow ${id} is closed; nothing was written. Reopen it first: keryx flow reopen ${id} --reason "<why>"`;
      expect(await run(service, id).catch((error: Error) => error.message)).toBe(refusal);

      const errors: string[] = [];
      process.chdir(ROOT);
      console.log = () => {};
      console.error = (...a: unknown[]) => errors.push(a.map(String).join(" "));
      await flowCommand(args.map((arg) => (arg === "ID" ? id : arg)));
      expect(Bun.stripANSI(errors.join("\n"))).toContain(refusal);
      expect(process.exitCode).toBe(1);
      expect(await bytesOf(dir)).toEqual(before);

      await service.reopen({ cwd: ROOT, id, reason: "back", confirm: YES });
      expect((await run(service, id)).status).toBe("in-progress");
    });
  }

  test("a done flow still accepts them", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await writeFile(flowDir(dir, "flow.json"), `${JSON.stringify({ ...(await onDisk(dir)), status: "done" }, null, 2)}\n`, "utf8");
    for (const [, run] of VERBS) expect((await run(service, id)).status).toBe("done");
  });
});

describe("AC5: reopen", () => {
  test("restores in-progress, moves the closure into closureHistory", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "paused", confirm: YES });
    const closedFlow = await onDisk(dir);

    const reopened = await service.reopen({
      cwd: ROOT, id, reason: "the vendor is back",
      confirm: async (q: string) => { expect(q).toContain(id); expect(q).toContain("the vendor is back"); return { operatorWords: "yes", confirmedVia: "terminal" as const }; },
    });

    const flow = await onDisk(dir);
    expect(reopened.status).toBe("in-progress");
    expect(flow.status).toBe("in-progress");
    expect(flow.closure).toBeUndefined();
    expect(flow.closureHistory).toEqual([closedFlow.closure!]);
    expect(flow.tasks).toEqual(closedFlow.tasks);
    expect(flow.history.at(-1)?.event).toBe("reopened");
    expect(await readFile(flowDir(dir, "journal.md"), "utf8")).toContain("the vendor is back");
  });

  test("the record keeps the operator's words and the host question that reopened it", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "paused", confirm: YES });
    const hostQuestion = { source: "codex", ref: "q7", questionText: "Reopen it now?", answerText: "да", time: "2026-12-22T10:00:00.000Z" };
    await service.reopen({ cwd: ROOT, id, reason: "back", confirm: async () => ({ operatorWords: "да", confirmedVia: "host-question" as const, hostQuestion }) });
    const event = (await onDisk(dir)).history.at(-1);
    expect(event?.event).toBe("reopened");
    for (const part of ["host-question", "back", "operator: да", "codex:q7", "Reopen it now?"]) {
      expect(event?.detail).toContain(part);
      expect(await readFile(flowDir(dir, "journal.md"), "utf8")).toContain(part);
    }
  });

  test("the record names who reopened, resolved like closedBy, and says so when nobody is known", async () => {
    const cases: Array<[Record<string, string>, string]> = [
      [{ signedBy: "Dana", signedByEnv: "Env", gitIdentity: "git@example.com" }, "Dana [stated]"],
      [{ signedByEnv: "Env\nQ" }, "Env Q [stated]"],
      [{ signedByEnv: "Env", gitIdentity: "git@example.com" }, "Env [stated]"],
      [{ gitIdentity: "git@example.com" }, "git@example.com [derived]"],
      [{}, "unknown [unknown]"],
    ];
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    for (const [signer, by] of cases) {
      await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "paused", confirm: YES });
      await service.reopen({ cwd: ROOT, id, reason: "back", confirm: YES, ...signer });
      const line = `as in-progress via terminal: back (by: ${by}; operator: yes)`;
      expect((await onDisk(dir)).history.at(-1)?.detail).toBe(line);
      expect(await readFile(flowDir(dir, "journal.md"), "utf8")).toContain(`reopened: ${line}`);
    }
  });

  test("a blocked flow comes back blocked with its previousStatus", async () => {
    const service = await fresh();
    const { id, dir } = await blocked(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "paused", confirm: YES });
    await service.reopen({ cwd: ROOT, id, reason: "resume", confirm: YES });
    const flow = await onDisk(dir);
    expect(flow.status).toBe("blocked");
    expect(flow.previousStatus).toBe("in-progress");
    expect(flow.closureHistory?.[0]?.fromPreviousStatus).toBe("in-progress");
    // The restored flow behaves like any blocked flow.
    const unblocked = await service.unblock({ cwd: ROOT, id });
    expect(unblocked.status).toBe("in-progress");
  });

  test("an implemented flow comes back implemented", async () => {
    const service = await fresh();
    const { id, dir } = await implemented(service);
    await service.close({ cwd: ROOT, id, kind: "landed", reason: "shipped elsewhere", confirm: YES });
    await service.reopen({ cwd: ROOT, id, reason: "it was not shipped", confirm: YES });
    expect((await onDisk(dir)).status).toBe("implemented");
  });

  test("a second close after a reopen works, and a second reopen grows the history", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "first", confirm: YES });
    await service.reopen({ cwd: ROOT, id, reason: "back", confirm: YES });
    await service.close({ cwd: ROOT, id, kind: "superseded", reason: "second", supersededBy: "https://example.com/new", confirm: YES });
    let flow = await onDisk(dir);
    expect(flow.status).toBe("closed");
    expect(flow.closure).toMatchObject({ kind: "superseded", reason: "second" });
    expect(flow.closureHistory?.map((c) => c.reason)).toEqual(["first"]);
    await expectSchemaValid(service, dir);

    await service.reopen({ cwd: ROOT, id, reason: "back again", confirm: YES });
    flow = await onDisk(dir);
    expect(flow.closureHistory?.map((c) => c.reason)).toEqual(["first", "second"]);
  });

  test("refusals write nothing: not closed, empty or multi-line reason, declined", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await expectNothingWritten(dir, () => service.reopen({ cwd: ROOT, id, reason: "why", confirm: YES }));

    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "paused", confirm: YES });
    for (const reason of ["", "  ", "one\ntwo"]) {
      await expectNothingWritten(dir, () => service.reopen({ cwd: ROOT, id, reason, confirm: YES }));
    }
    await expectNothingWritten(dir, () => service.reopen({ cwd: ROOT, id, reason: "why", confirm: NO }));
    expect((await onDisk(dir)).status).toBe("closed");
  });
});

describe("a host answer is used once per flow", () => {
  const close = (service: FlowService, id: string, confirm: OperatorConfirm) =>
    service.close({ cwd: ROOT, id, kind: "abandoned", reason: "paused", confirm });
  const reopen = (service: FlowService, id: string, confirm: OperatorConfirm) =>
    service.reopen({ cwd: ROOT, id, reason: "back", confirm });

  test("the answer that closed the flow does not close it again after a reopen, nor reopen it", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await close(service, id, HOST("q1"));
    let before = await bytesOf(dir);
    await expect(reopen(service, id, HOST("q1"))).rejects.toThrow(/^flow reopen: host question codex:q1 was already used.*nothing was written.*fresh question/);
    expect(await bytesOf(dir)).toEqual(before);
    await reopen(service, id, YES);
    before = await bytesOf(dir);
    await expect(close(service, id, HOST("q1"))).rejects.toThrow(/^flow close: host question codex:q1 was already used.*nothing was written.*fresh question/);
    expect(await bytesOf(dir)).toEqual(before);
    // Another reference, or the same reference on another host, is another question.
    await close(service, id, HOST("q1", "claude-code"));
    expect((await onDisk(dir)).status).toBe("closed");
  });

  test("the answer that reopened the flow is recorded in the closure history and is refused for a later reopen and close", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await close(service, id, YES);
    await reopen(service, id, HOST("q2"));
    const record = (await onDisk(dir)).closureHistory?.[0];
    expect(record?.reopenHostQuestion).toMatchObject({ source: "codex", ref: "q2" });
    expect(record?.hostQuestion).toBeUndefined();
    await expectSchemaValid(service, dir);
    let before = await bytesOf(dir);
    await expect(close(service, id, HOST("q2"))).rejects.toThrow(/already used/);
    expect(await bytesOf(dir)).toEqual(before);
    await close(service, id, YES);
    before = await bytesOf(dir);
    await expect(reopen(service, id, HOST("q2"))).rejects.toThrow(/already used/);
    expect(await bytesOf(dir)).toEqual(before);
    await reopen(service, id, HOST("q3"));
    expect((await onDisk(dir)).closureHistory?.map((c) => c.reopenHostQuestion?.ref)).toEqual(["q2", "q3"]);
  });

  test("a flow whose earlier reopen kept no host question still loads, closes and reopens", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    await close(service, id, HOST("q1"));
    await reopen(service, id, HOST("q2"));
    const raw = await onDisk(dir);
    for (const closure of raw.closureHistory ?? []) delete closure.reopenHostQuestion;
    await writeFile(flowDir(dir, "flow.json"), `${JSON.stringify(raw, null, 2)}\n`, "utf8");
    await expectSchemaValid(service, dir);
    await close(service, id, HOST("q4"));
    await reopen(service, id, HOST("q5"));
    expect((await onDisk(dir)).status).toBe("in-progress");
  });
});

describe("a closed flow is its own `next` answer", () => {
  test("with open tasks it is `closed`, never `none`; a finished flow is still `none`", async () => {
    const service = await fresh();
    const { id } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: YES });
    expect(await service.next({ cwd: ROOT, id })).toEqual({ kind: "closed", unresolved: [] });
    await service.reopen({ cwd: ROOT, id, reason: "back", confirm: YES });
    expect((await service.next({ cwd: ROOT, id })).kind).toBe("ready");
    for (const taskId of ["T1", "T2", "T3", "T4"]) await service.taskDone({ cwd: ROOT, id, taskId });
    expect((await service.next({ cwd: ROOT, id })).kind).toBe("none");
  });
});

test("a closed flow without a closure record is refused by reopen in its own words, and nothing is written", async () => {
  const service = await fresh();
  const { id, dir } = await inProgress(service);
  await writeFile(flowDir(dir, "flow.json"), `${JSON.stringify({ ...(await onDisk(dir)), status: "closed" }, null, 2)}\n`, "utf8");
  const before = await bytesOf(dir);
  await expect(service.reopen({ cwd: ROOT, id, reason: "why", confirm: YES })).rejects.toThrow(/^flow reopen: flow \d+ is closed but has no closure record/);
  expect(await bytesOf(dir)).toEqual(before);
});

describe("AC5: what the CLI shows for a closed flow", () => {
  const plain = (text: string): string => Bun.stripANSI(text);

  async function capture(args: string[]): Promise<{ out: string; err: string }> {
    process.chdir(ROOT);
    const logs: string[] = [];
    const errors: string[] = [];
    console.log = (...a: unknown[]) => logs.push(a.map(String).join(" "));
    console.error = (...a: unknown[]) => errors.push(a.map(String).join(" "));
    await flowCommand(args);
    return { out: logs.join("\n"), err: errors.join("\n") };
  }

  const LONG = `${"abandoned because the upstream project was archived and nobody maintains it any more ".repeat(2)}END`;

  test("list shows [closed:<kind>] with the reason cut at 60 characters; the service lists the status closed", async () => {
    const service = await fresh();
    const { id } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: LONG, confirm: YES });

    expect((await service.list({ cwd: ROOT })).find((f) => f.id === id)?.status).toBe("closed");
    const { out } = await capture(["list"]);
    expect(out).toContain("[closed:abandoned]");
    expect(out).toContain(`${LONG.slice(0, 59)}…`);
    expect(out).not.toContain(LONG.slice(0, 60));
    expect(out).not.toContain("[done]");
  });

  test("list shows a reason of exactly 60 characters whole", async () => {
    const service = await fresh();
    const { id } = await inProgress(service);
    const reason = "x".repeat(60);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason, confirm: YES });
    const { out } = await capture(["list"]);
    expect(out).toContain(reason);
    expect(out).not.toContain("…");
  });

  test("status shows the closure block: kind, reason, author, channel, failing gates and the transition", async () => {
    const service = await fresh();
    const { id } = await blocked(service);
    await service.close({ cwd: ROOT, id, kind: "superseded", reason: "folded into the rewrite", supersededBy: "https://example.com/flows/566", confirm: YES });
    const { out } = await capture(["status", id]);
    // Only the block above the task list: the history line below repeats most of these words.
    const block = plain(out).split("Tasks (")[0]!;
    for (const line of [
      "closed:  superseded (from blocked, before that in-progress)",
      "reason:     folded into the rewrite",
      "confirmed:  terminal; operator: yes",
      "superseded by: https://example.com/flows/566",
      "transition: not allowed",
      "Undo with: keryx flow reopen",
    ]) expect(block).toContain(line);
    expect(block).toMatch(/failing gates:\s*\n(.*\n)*\s+tasks: /);
    expect(out).not.toMatch(/status:\s*done/);
  });

  test("--json carries the closure on list and on status", async () => {
    const service = await fresh();
    const { id } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "landed", reason: "shipped", confirm: YES });

    const list = JSON.parse((await capture(["list", "--json"])).out) as Array<{ id: string; status: string; closure?: { kind: string; reason: string } }>;
    const entry = list.find((f) => f.id === id);
    expect(entry?.status).toBe("closed");
    expect(entry?.closure).toMatchObject({ kind: "landed", reason: "shipped" });

    const status = JSON.parse((await capture(["status", id, "--json"])).out) as { closure?: unknown; flow?: { closure?: unknown } };
    expect(status.closure ?? status.flow?.closure).toMatchObject({ kind: "landed", reason: "shipped" });
  });

  test("next says the flow is closed and names flow reopen, never that every task is done", async () => {
    const service = await fresh();
    const { id } = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "abandoned", reason: "why", confirm: YES });
    const { out } = await capture(["next", id]);
    expect(plain(out)).toContain(`Flow ${id} is closed; it hands out no task. Reopen it with: keryx flow reopen ${id} --reason "<why>"`);
    expect(out).not.toContain("Every task is done");
    expect(JSON.parse((await capture(["next", id, "--json"])).out)).toEqual({ kind: "closed", unresolved: [] });
    expect(process.exitCode ?? 0).toBe(0);
  });

  /** A `gh` that is never logged in, so no CLI test reaches the network. */
  async function offline<T>(work: () => Promise<T>): Promise<T> {
    const bin = path.join(ROOT, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(path.join(bin, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    return withGithubEnv({ ...process.env, PATH: `${bin}${path.delimiter}${process.env["PATH"] ?? ""}` }, work);
  }

  test("close and reopen succeed through the CLI with a host answer, and every flag reaches the record", async () => {
    const saved = Object.fromEntries(["KERYX_TOOL_CALL", "KERYX_UNATTENDED", "KERYX_ACTOR"].map((name) => [name, process.env[name]]));
    try {
      for (const name of ["KERYX_TOOL_CALL", "KERYX_UNATTENDED", "KERYX_ACTOR"]) delete process.env[name];
      const { id, dir } = await inProgress(await fresh());
      for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "seed"]]) {
        expect(await Bun.spawn(["git", ...args], { cwd: ROOT, stdout: "ignore", stderr: "ignore" }).exited).toBe(0);
      }
      const head = await workingTreeHead(ROOT);
      expect(head).not.toBeNull();
      const check = await createFlowService(flowServiceDeps()).checkComplete({ cwd: ROOT, id });
      const question = closeQuestion({
        id, kind: "superseded", reason: "folded", supersededBy: "https://example.com/flows/566", gates: check.gates, transition: check.transition, head, pr: PR, signedBy: "Dana",
      });
      const host = (text: string, ref = "q1") => ["--answered-by", `codex:${ref}`, "--question-text", text, "--answer-text", "yes"];
      const closed = await offline(() => capture(["close", id, "--kind", "superseded", "--reason", "folded", "--superseded-by", "https://example.com/flows/566", "--pr", PR, "--signed-by", "Dana", ...host(question)]));
      expect(closed.err).toBe("");
      const flow = await onDisk(dir);
      expect(flow.closure).toMatchObject({
        kind: "superseded", reason: "folded", supersededBy: "https://example.com/flows/566", pr: { url: PR, state: "unverified" },
        closedBy: { value: "Dana", basis: "stated" }, confirmedVia: "host-question", hostQuestion: { source: "codex", ref: "q1", questionText: question }, head,
      });
      expect(plain(closed.out)).toMatch(/failing gates at closing: .*tasks/);
      expect(plain(closed.out)).toContain(`Undo with: keryx flow reopen ${id}`);
      // The tracked package now differs from HEAD, as after a completion.
      expect(plain(closed.out)).toContain(`flow ${id} has uncommitted changes`);

      const back = reopenQuestion({ id, closure: flow.closure!, reason: "needed", head, signedBy: "Robin" });
      const reopened = await capture(["reopen", id, "--reason", "needed", "--signed-by", "Robin", ...host(back, "q2")]);
      expect(reopened.err).toBe("");
      expect((await onDisk(dir)).status).toBe("in-progress");
      expect(plain(reopened.out)).toContain("in-progress");
      expect((await onDisk(dir)).history.at(-1)?.detail).toBe(
        `as in-progress via host-question: needed (by: Robin [stated]; operator: yes; host question codex:q2: ${back})`,
      );
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("a refused close or reopen prints the question to ask, and that question is then accepted; an older one is not", async () => {
    const names = ["KERYX_TOOL_CALL", "KERYX_UNATTENDED"];
    const saved = names.map((name) => [name, process.env[name]] as const);
    const asked = (err: string, start: string) => plain(err).split("\n").find((line) => line.startsWith(start)) ?? "";
    const host = (question: string, ref = "q1") => ["--answered-by", `codex:${ref}`, "--question-text", question, "--answer-text", "да"];
    /** What the agent's own shell gets: no operator can be asked there. */
    const refused = async (args: string[]) => {
      process.env["KERYX_TOOL_CALL"] = "1";
      const { err } = await capture(args);
      delete process.env["KERYX_TOOL_CALL"];
      expect(process.exitCode).toBe(1);
      process.exitCode = 0;
      return err;
    };
    try {
      for (const name of names) delete process.env[name];
      const service = await fresh();
      const { id, dir } = await inProgress(service);
      const close = ["close", id, "--kind", "abandoned", "--reason", "it's \"over\""];
      let before = await bytesOf(dir);
      const first = await refused(close);
      expect(await bytesOf(dir)).toEqual(before);
      expect(plain(first)).toMatch(/^- tasks: not done: T1, T2, T3, T4/m);
      const old = asked(first, "Close flow");
      expect(old).toContain("Failing gates: ");

      // The same gates fail, one of them for another reason.
      await service.taskDone({ cwd: ROOT, id, taskId: "T1" });
      before = await bytesOf(dir);
      const stale = await capture([...close, ...host(old)]);
      expect(process.exitCode).toBe(1);
      expect(await bytesOf(dir)).toEqual(before);
      const current = asked(stale.err, "Close flow");
      expect(current).not.toBe(old);
      process.exitCode = 0;
      expect((await capture([...close, ...host(current)])).err).toBe("");
      expect((await onDisk(dir)).closure).toMatchObject({ reason: "it's \"over\"", hostQuestion: { questionText: current } });
      // The record keeps every gate in full; only the question is short.
      expect((await onDisk(dir)).closure?.gates.find((g) => g.name === "tasks")?.detail).toContain("nothing closes these on a timer");

      before = await bytesOf(dir);
      const back = await refused(["reopen", id, "--reason", "needed"]);
      expect(await bytesOf(dir)).toEqual(before);
      for (const flag of ["--answered-by", "--question-text", "--answer-text"]) expect(back).toContain(flag);
      expect((await capture(["reopen", id, "--reason", "needed", ...host(asked(back, "Reopen flow"), "q2")])).err).toBe("");
      expect((await onDisk(dir)).status).toBe("in-progress");

      // A name the operator was not shown does not reach the record.
      const unsigned = asked(await refused(close), "Close flow");
      before = await bytesOf(dir);
      expect((await capture([...close, "--signed-by", "Dana", ...host(unsigned, "q3")])).err).toContain("verbatim");
      expect(await bytesOf(dir)).toEqual(before);
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  });

  test("the CLI refuses close and reopen with bad arguments and writes nothing", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    const before = await bytesOf(dir);
    const cases: Array<[string[], RegExp]> = [
      [["close", id], /requires --kind/],
      [["close", id, "--kind", "abandoned"], /requires --reason/],
      [["close", id, "--kind", "finished", "--reason", "why"], /unknown --kind "finished"/],
      [["close", id, "--kind", "abandoned", "--reason", "why", "--superseded-by", "566"], /only valid with --kind superseded/],
      [["close", id, "--kind", "superseded", "--reason", "why"], /requires --superseded-by/],
      [["reopen", id], /requires --reason/],
      [["reopen", id, "--reason", "why"], /not "closed"/],
    ];
    for (const [args, refusal] of cases) {
      process.exitCode = 0;
      const { err } = await capture(args);
      expect(process.exitCode).toBe(1);
      expect(plain(err)).toMatch(refusal);
    }
    expect(await bytesOf(dir)).toEqual(before);
  });
});

describe("what a flow may be superseded by, and whether an old answer closes it again", () => {
  test("refuses the flow itself and a flow that does not exist, before the operator is asked", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    const before = await bytesOf(dir);
    let asked = 0;
    const confirm = async () => {
      asked += 1;
      return { operatorWords: "yes", confirmedVia: "terminal" as const };
    };
    for (const [supersededBy, why] of [
      [id, "cannot be superseded by itself"],
      [dir, "cannot be superseded by itself"],
      ["999", "names no one flow"],
    ] as const) {
      await expect(service.close({ cwd: ROOT, id, kind: "superseded", reason: "r", supersededBy, confirm })).rejects.toThrow(why);
    }
    expect(asked).toBe(0);
    expect(await bytesOf(dir)).toEqual(before);

    const other = await inProgress(service);
    await service.close({ cwd: ROOT, id, kind: "superseded", reason: "r", supersededBy: other.id, confirm });
    expect((await onDisk(dir)).closure?.supersededBy).toBe(other.id);
  });

  test("the question of a second close differs from the one already answered", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    let first = "";
    await service.close({
      cwd: ROOT, id, kind: "abandoned", reason: "r",
      confirm: async (question) => {
        first = question;
        return HOST("m1")(question);
      },
    });
    await service.reopen({ cwd: ROOT, id, reason: "needed", confirm: YES });
    // A host answer is bound to the question's exact text, so the first one no longer fits.
    let second = "";
    await expect(
      service.close({
        cwd: ROOT, id, kind: "abandoned", reason: "r",
        confirm: async (question) => {
          second = question;
          return undefined;
        },
      }),
    ).rejects.toThrow("did not confirm");
    expect(second).not.toBe(first);
    expect(second).toContain("closed and reopened 1 time(s) before");
    expect((await onDisk(dir)).status).toBe("in-progress");
  });
});
