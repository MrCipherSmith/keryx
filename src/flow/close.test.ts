// Flow 565, AC3 and AC5: `flow close` and `flow reopen` at the service level, plus how the CLI shows a closed flow.
//
// The service takes the operator's confirmation as an injected async callback (`confirm`), the same way
// `complete` takes `confirmExceptions`. The callback receives the question the operator is shown as its first
// argument and returns `{ operatorWords, confirmedVia, hostQuestion? }`, or `undefined` for "no".
import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { flowCommand } from "../commands/flow";
import { createFlowService } from "./service";
import { writeCleanReviewPackage } from "./review-fixtures";
import type { FlowService, FlowServiceDeps, FlowState, TrackerAdapter } from "./types";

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

async function inProgress(service: FlowService): Promise<{ id: string; dir: string }> {
  const { flow, dir: created } = await service.init({ cwd: ROOT, title: "Operator closure", owner: "Aleks" });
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

async function implemented(service: FlowService) {
  const made = await inProgress(service);
  await service.implemented({ cwd: ROOT, id: made.id, prUrl: PR });
  return made;
}

/** A flow every gate passes: frozen, confirmed, tasks done, a clean review round. */
async function passingImplemented(service: FlowService) {
  const made = await implemented(service);
  await service.acConfirm({ cwd: ROOT, id: made.id, criterion: "AC1" });
  await service.acConfirm({ cwd: ROOT, id: made.id, criterion: "AC2" });
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: made.dir, head: HEAD, prUrl: PR });
  for (const taskId of ["T1", "T2", "T3", "T4"]) await service.taskDone({ cwd: ROOT, id: made.id, taskId });
  return made;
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
    await service.close({
      cwd: ROOT, id, kind: "superseded", reason: "replaced by the rewrite", supersededBy: "566",
      confirm: async () => ({ operatorWords: "yes", confirmedVia: "host-question" as const, hostQuestion }),
    });
    const flow = await onDisk(dir);
    expect(flow.closure).toMatchObject({ kind: "superseded", supersededBy: "566", confirmedVia: "host-question", hostQuestion });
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

describe("AC5: what the CLI shows for a closed flow", () => {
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
    expect(out).toContain(LONG.slice(0, 57));
    expect(out).not.toContain(LONG.slice(0, 80));
    expect(out).not.toContain("[done]");
  });

  test("status shows the closure block: kind, reason, author, channel, failing gates and the transition", async () => {
    const service = await fresh();
    const { id } = await blocked(service);
    await service.close({ cwd: ROOT, id, kind: "superseded", reason: "folded into 566", supersededBy: "566", confirm: YES });
    const { out } = await capture(["status", id]);
    expect(out).toContain("closed");
    expect(out).toContain("superseded");
    expect(out).toContain("folded into 566");
    expect(out).toContain("terminal");
    expect(out).toMatch(/tasks/);
    expect(out).toMatch(/transition/i);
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

  test("the CLI refuses close and reopen with bad arguments and writes nothing", async () => {
    const service = await fresh();
    const { id, dir } = await inProgress(service);
    const before = await bytesOf(dir);
    for (const args of [
      ["close", id],
      ["close", id, "--kind", "abandoned"],
      ["close", id, "--kind", "finished", "--reason", "why"],
      ["close", id, "--kind", "abandoned", "--reason", "why", "--superseded-by", "566"],
      ["close", id, "--kind", "superseded", "--reason", "why"],
      ["reopen", id],
      ["reopen", id, "--reason", "why"],
    ]) {
      process.exitCode = 0;
      await capture(args);
      expect(process.exitCode).toBe(1);
    }
    expect(await bytesOf(dir)).toEqual(before);
  });
});
