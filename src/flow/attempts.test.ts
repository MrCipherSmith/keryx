// Flow 201 — the attempt counter (AC8, AC9).
//
// `attempts: {count, log}` has existed in the FlowTask type since TM-01 and was
// written exactly once, as `{count: 0, log: []}`, by `taskAdd`. Nothing ever
// incremented it: it is non-zero in 3 of 196 packages, and only because the
// v1 -> v2 migration back-fills a single inferred attempt.
//
// The bug the counter exists to fix is a session restart resetting an
// orchestrator's in-memory retry budget to zero. A test that only observes the
// counter inside the process that wrote it would therefore pass while the bug
// is fully present, so every assertion here re-reads the package from disk.
import { afterEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { flowCommand } from "../commands/flow";
import { taskAttemptCount, taskResumeState } from "./machine";
import { createFlowService } from "./service";
import { migrateFlow } from "./store";
import { nextAttempt } from "./task-plan";
import type { AttemptOutcome, FlowService, FlowServiceDeps, FlowState, FlowTask, TrackerAdapter } from "./types";

let ROOT = "";

function fakeTracker(): TrackerAdapter {
  return {
    id: "fake",
    detect: async () => true,
    parseRef: () => null,
    fetchIssue: async () => ({ title: "Issue title", body: "body" }),
    prStatus: async () => ({ exists: true, isDraft: true, checksGreen: true }),
    comment: async () => true,
  };
}

let clock = 0;
function makeDeps(over: Partial<FlowServiceDeps> = {}): FlowServiceDeps {
  return {
    tracker: fakeTracker(),
    healthGate: async () => ({ status: "pass", reasons: [] }),
    // Distinct timestamps so the append-only log is ordered and comparable.
    now: () => new Date(Date.UTC(2026, 7, 29, 10, 0, clock++)),
    ...over,
  };
}

/**
 * A brand-new service instance over the same directory. This is the "session
 * restart": it shares no closure, no cache and no in-memory state with the
 * service that recorded the attempts — only the files on disk.
 */
function restartedSession(): FlowService {
  return createFlowService(makeDeps());
}

async function fresh(): Promise<void> {
  if (ROOT) {
    await rm(ROOT, { recursive: true, force: true });
  }
  clock = 0;
  ROOT = await mkdtemp(path.join(tmpdir(), "keryx-attempts-"));
  await mkdir(path.join(ROOT, ".metaproject"), { recursive: true });
}

afterEach(async () => {
  if (ROOT) {
    await rm(ROOT, { recursive: true, force: true });
    ROOT = "";
  }
});

async function startedFlow(service: FlowService): Promise<{ id: string; dir: string }> {
  const { flow, dir: created } = await service.init({ cwd: ROOT, title: "Attempt counter" });
  const dir = path.basename(created);
  await writeFile(
    path.join(ROOT, ".metaproject", "flows", dir, "acceptance-criteria.md"),
    "# Acceptance Criteria\n\n## Criteria\n\n- AC1: Only criterion\n",
    "utf8",
  );
  await service.freeze({ cwd: ROOT, id: flow.id });
  await service.start({ cwd: ROOT, id: flow.id });
  return { id: flow.id, dir };
}

async function readRawFlow(dir: string): Promise<FlowState> {
  return JSON.parse(
    await readFile(path.join(ROOT, ".metaproject", "flows", dir, "flow.json"), "utf8"),
  ) as FlowState;
}

test("AC8 — `task attempt` increments attempts.count and appends to attempts.log", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id } = await startedFlow(service);

  const first = await service.taskAttempt({ cwd: ROOT, id, taskId: "T2", outcome: "started" });
  expect(first.tasks.find((task) => task.id === "T2")?.attempts?.count).toBe(1);

  const second = await service.taskAttempt({
    cwd: ROOT,
    id,
    taskId: "T2",
    outcome: "failed",
    detail: "verifier reported 3 type errors",
  });
  const t2 = second.tasks.find((task) => task.id === "T2");
  expect(t2?.attempts?.count).toBe(2);
  expect(t2?.attempts?.log.map((entry) => entry.outcome)).toEqual(["started", "failed"]);
  expect(t2?.attempts?.log[1]?.detail).toBe("verifier reported 3 type errors");
});

test("AC9 — the count survives a session restart: a fresh service reads the persisted value, not zero", async () => {
  await fresh();
  const writing = createFlowService(makeDeps());
  const { id, dir } = await startedFlow(writing);

  await writing.taskAttempt({ cwd: ROOT, id, taskId: "T2", outcome: "started" });
  await writing.taskAttempt({ cwd: ROOT, id, taskId: "T2", outcome: "failed", detail: "round 1" });
  await writing.taskAttempt({ cwd: ROOT, id, taskId: "T2", outcome: "blocked", detail: "round 2" });

  // Session restart: nothing is carried over but the directory path.
  const resumed = restartedSession();
  const reloaded = await resumed.get({ cwd: ROOT, id });
  const t2 = reloaded.tasks.find((task) => task.id === "T2");

  expect(t2?.attempts?.count).toBe(3);
  expect(t2?.attempts?.log.map((entry) => entry.outcome)).toEqual(["started", "failed", "blocked"]);

  // And it is genuinely on disk, not reconstructed by the read-time migration
  // (which would have inferred count 0 for a `todo` task).
  const raw = await readRawFlow(dir);
  expect(raw.tasks.find((task) => task.id === "T2")?.attempts?.count).toBe(3);

  // A restarted session continues the counter rather than restarting it.
  const continued = await resumed.taskAttempt({ cwd: ROOT, id, taskId: "T2", outcome: "started" });
  expect(continued.tasks.find((task) => task.id === "T2")?.attempts?.count).toBe(4);
  expect((await readRawFlow(dir)).tasks.find((task) => task.id === "T2")?.attempts?.count).toBe(4);
});

test("AC9 — prior log entries are never rewritten across a restart (append-only)", async () => {
  await fresh();
  const writing = createFlowService(makeDeps());
  const { id, dir } = await startedFlow(writing);

  await writing.taskAttempt({ cwd: ROOT, id, taskId: "T3", outcome: "started", detail: "first" });
  const afterFirst = (await readRawFlow(dir)).tasks.find((task) => task.id === "T3")?.attempts?.log[0];

  await restartedSession().taskAttempt({ cwd: ROOT, id, taskId: "T3", outcome: "failed" });

  const log = (await readRawFlow(dir)).tasks.find((task) => task.id === "T3")?.attempts?.log;
  expect(log).toHaveLength(2);
  expect(log?.[0]).toEqual(afterFirst as never);
});

test("attempts are per-task; recording one does not touch its siblings", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await startedFlow(service);

  await service.taskAttempt({ cwd: ROOT, id, taskId: "T1", outcome: "started" });
  await service.taskAttempt({ cwd: ROOT, id, taskId: "T1", outcome: "failed" });

  const raw = await readRawFlow(dir);
  expect(raw.tasks.find((task) => task.id === "T1")?.attempts?.count).toBe(2);
  for (const taskId of ["T2", "T3", "T4"]) {
    expect(raw.tasks.find((task) => task.id === taskId)?.attempts?.count ?? 0).toBe(0);
  }
});

test("a lowercase task id resolves, and an unknown one names the known ids", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id } = await startedFlow(service);

  const flow = await service.taskAttempt({ cwd: ROOT, id, taskId: "t4", outcome: "started" });
  expect(flow.tasks.find((task) => task.id === "T4")?.attempts?.count).toBe(1);

  await expect(
    service.taskAttempt({ cwd: ROOT, id, taskId: "T99", outcome: "started" }),
  ).rejects.toThrow(/Task not found: T99\. Known: T1, T2, T3, T4/);
});

test("the attempt is recorded in flow history and journal, so a resume can read it back", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await startedFlow(service);

  await service.taskAttempt({
    cwd: ROOT,
    id,
    taskId: "T2",
    outcome: "blocked",
    detail: "worker returned BLOCKED: missing API credentials",
  });

  const raw = await readRawFlow(dir);
  const event = raw.history.find((entry) => entry.event === "task-attempt");
  expect(event?.detail).toContain("T2: blocked (attempt 1)");
  expect(event?.detail).toContain("missing API credentials");

  const journal = await readFile(path.join(ROOT, ".metaproject", "flows", dir, "journal.md"), "utf8");
  expect(journal).toContain("task-attempt: T2: blocked (attempt 1)");
});

// ---------------------------------------------------------------------------
// Flow 574 AC4 — what is shown is the number of tries. One try writes two log
// entries (`started`, then the one that ends it), so the stored count, which is
// the length of the log, is about twice the number an operator is asking for.
// ---------------------------------------------------------------------------

function logged(...outcomes: AttemptOutcome[]): Pick<FlowTask, "attempts"> {
  return {
    attempts: { count: outcomes.length, log: outcomes.map((outcome) => ({ at: "2026-12-23T00:00:00.000Z", outcome })) },
  };
}

test("574 AC4 — an attempt is a start with its end, or an end recorded on its own", () => {
  expect(taskAttemptCount(logged("started"))).toBe(1);
  expect(taskAttemptCount(logged("started", "failed"))).toBe(1);
  expect(taskAttemptCount(logged("started", "failed", "started"))).toBe(2);
  expect(taskAttemptCount(logged("started", "failed", "started", "failed"))).toBe(2);
  expect(taskAttemptCount(logged("started", "started"))).toBe(2);
  expect(taskAttemptCount(logged("failed", "blocked"))).toBe(2);
});

test("574 AC4 — a count with an empty log is still reported, and no record is zero", () => {
  expect(taskAttemptCount({ attempts: { count: 5, log: [] } })).toBe(5);
  expect(taskAttemptCount(logged())).toBe(0);
  expect(taskAttemptCount({})).toBe(0);
});

test("574 AC4 — overlapping sessions count high: the log cannot tell an overlap from an abandoned start", () => {
  expect(taskAttemptCount(logged("started", "started", "failed", "failed"))).toBe(3);
});

test("574 AC4 — a damaged record reports the larger of the stored count and the log, the same everywhere", () => {
  const at = "2026-12-23T00:00:00.000Z";
  const short: FlowTask = {
    id: "T1", title: "a", kind: "implement", status: "todo",
    attempts: { count: 5, log: [{ at, outcome: "failed" }] },
  };
  expect(taskAttemptCount(short)).toBe(5);
  expect(taskResumeState(short)).toMatchObject({ kind: "unresolved", reason: "log-incomplete", attempts: 5 });

  const long: FlowTask = { ...short, attempts: { count: 1, log: logged("started", "failed", "started").attempts?.log ?? [] } };
  expect(taskAttemptCount(long)).toBe(3);
  expect(taskResumeState(long)).toMatchObject({ kind: "unresolved", reason: "log-incomplete", attempts: 3 });
});

test("574 AC4 — the resume state counts tries and still checks the stored count against the log", () => {
  const task: FlowTask = {
    id: "T1", title: "a", kind: "implement", status: "todo",
    ...logged("started", "failed", "started", "failed"),
  };
  expect(taskResumeState(task)).toMatchObject({ kind: "ended", attempts: 2 });
  expect(taskResumeState({ ...task, attempts: { count: 2, log: task.attempts?.log ?? [] } })).toMatchObject({
    kind: "unresolved",
    reason: "log-incomplete",
  });
  expect(taskResumeState({ ...task, ...logged("started", "failed", "started") })).toMatchObject({
    kind: "unresolved",
    reason: "attempt-not-closed",
    attempts: 2,
  });
});

/** Run `keryx flow …` against ROOT and return what it printed. */
async function printed(args: string[]): Promise<string> {
  const cwd = process.cwd();
  const log = console.log;
  const lines: string[] = [];
  console.log = (...parts: unknown[]) => {
    lines.push(parts.map(String).join(" "));
  };
  process.chdir(ROOT);
  try {
    await flowCommand(args);
  } finally {
    process.chdir(cwd);
    console.log = log;
  }
  return lines.join("\n");
}

test("574 AC4 — two failed tries are shown as two by `flow task attempt`, `flow status`, `flow next` and the journal", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await startedFlow(service);

  await service.taskAttempt({ cwd: ROOT, id, taskId: "T1", outcome: "started" });
  await service.taskAttempt({ cwd: ROOT, id, taskId: "T1", outcome: "failed" });
  await service.taskAttempt({ cwd: ROOT, id, taskId: "T1", outcome: "started" });

  expect(await printed(["task", "attempt", id, "T1", "--outcome", "failed"])).toContain("(count 2)");
  expect(await printed(["status", id])).toContain("2 attempt(s)");
  const next = await printed(["next", id]);
  expect(next).toContain("T1 has 2 recorded attempt(s)");
  expect(next).toContain("This would be attempt 3.");

  const raw = await readRawFlow(dir);
  const details = raw.history.filter((entry) => entry.event === "task-attempt").map((entry) => entry.detail);
  expect(details).toEqual([
    "T1: started (attempt 1)",
    "T1: failed (attempt 1)",
    "T1: started (attempt 2)",
    "T1: failed (attempt 2)",
  ]);

  // What is stored did not change: the count is the length of the log.
  const stored = raw.tasks.find((task) => task.id === "T1")?.attempts;
  expect(stored?.log).toHaveLength(4);
  expect(stored?.count).toBe(4);
});

test("Keryx Desktop's shared cases give the number flow status shows, also for a version 1 package", async () => {
  // Desktop's Rust reader and its dev bridge are tested on this same file.
  const file = path.join(import.meta.dir, "../../apps/desktop/src-tauri/tests/fixtures/flows/attempt-counts.json");
  const cases = JSON.parse(await readFile(file, "utf8")) as {
    name: string; schemaVersion: 1 | 2; task: Partial<FlowTask>; attempts: number;
  }[];
  expect(cases.length).toBeGreaterThan(0);
  for (const { name, schemaVersion, task, attempts } of cases) {
    const flow = migrateFlow({
      schemaVersion, createdAt: "2026-12-23T00:00:00.000Z", history: [],
      tasks: [{ id: "T1", title: "a", kind: "implement", ...task }],
    } as unknown as FlowState);
    expect({ name, attempts: taskAttemptCount(flow.tasks[0]!) }).toEqual({ name, attempts });
  }
});

test("a damaged entry in an attempt log is skipped by the resume state and the next attempt number", () => {
  const at = "2026-01-02T08:00:00.000Z";
  const task = {
    status: "in-progress",
    attempts: { count: 2, log: [{ at, outcome: "started" }, null] },
  } as unknown as FlowTask;
  expect(taskResumeState(task)).toMatchObject({ kind: "unresolved", reason: "log-incomplete", attempts: 2 });
  expect(nextAttempt(task)).toBe(2);
  const unreadable = { status: "todo", attempts: { count: 1, log: [null] } } as unknown as FlowTask;
  expect(taskResumeState(unreadable)).toMatchObject({ kind: "unresolved", reason: "count-without-log", attempts: 1 });
});

test.each([[[null]], ["oops"], [5], [true]])("an attempt recorded on a task whose record is %j is stored", async (damaged) => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await startedFlow(service);
  const raw = await readRawFlow(dir);
  (raw.tasks.find((task) => task.id === "T1") as { attempts?: unknown }).attempts = damaged;
  await writeFile(path.join(ROOT, ".metaproject", "flows", dir, "flow.json"), JSON.stringify(raw), "utf8");
  await service.taskAttempt({ cwd: ROOT, id, taskId: "T1", outcome: "started" });
  expect((await readRawFlow(dir)).tasks.find((task) => task.id === "T1")?.attempts).toMatchObject({
    count: 1,
    log: [{ outcome: "started" }],
  });
});
