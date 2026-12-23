import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createCallDiagnostics, MAX_TURN_STALL_REPORTS, TURN_PHASES, type TurnPhase } from "./call-diagnostics";

function fakeClock(): { now: () => number; advance: (ms: number) => void } {
  let t = 1_000_000;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}

const MIN = 60_000;

function setup(): { diag: ReturnType<typeof createCallDiagnostics>; clock: ReturnType<typeof fakeClock>; lines: string[] } {
  const clock = fakeClock();
  const lines: string[] = [];
  const diag = createCallDiagnostics({ now: clock.now, sink: (l) => lines.push(l) });
  diag.start({ sessionId: "s", intervalMs: 30_000, stallMs: 10 * MIN, repeatMs: 15 * MIN });
  return { diag, clock, lines };
}

describe("call registry and metrics", () => {
  test("tracks stages, durations and outcomes", () => {
    const { diag, clock } = setup();
    diag.begin("c1", "spawn_subagent");
    clock.advance(1_000);
    diag.stage("c1", "invoke");
    clock.advance(4_000);
    expect(diag.inFlight().map((c) => `${c.id}:${c.stage}`)).toEqual(["c1:invoke"]);
    diag.end("c1", "ok");
    const snap = diag.snapshot("t");
    expect(snap.calls).toEqual([]);
    expect(snap.metrics.callsStarted).toBe(1);
    expect(snap.metrics.callsSettled).toBe(1);
    expect(snap.metrics.callsByOutcome).toEqual({ ok: 1 });
    expect(snap.metrics.stages.start).toEqual({ count: 1, totalMs: 1_000, maxMs: 1_000 });
    expect(snap.metrics.stages.invoke?.maxMs).toBe(4_000);
  });

  test("unknown ids are ignored, events are counted and land in the ring", () => {
    const { diag } = setup();
    diag.stage("nope", "x");
    diag.end("nope", "ok");
    diag.event("approval.rearm", "spawn_subagent#c1");
    diag.event("approval.rearm");
    const snap = diag.snapshot("t");
    expect(snap.metrics.events["approval.rearm"]).toBe(2);
    expect(snap.recent.some((l) => l.endsWith("event approval.rearm spawn_subagent#c1"))).toBe(true);
  });

  test("two in-flight calls with one id keep separate entries", () => {
    const { diag } = setup();
    const a = diag.begin("dup", "spawn_subagent");
    const b = diag.begin("dup", "spawn_subagent");
    expect(a).toBe("dup");
    expect(b).not.toBe(a);
    diag.end(a, "ok");
    expect(diag.inFlight().map((c) => c.id)).toEqual([b]);
    diag.end(b, "ok");
    expect(diag.inFlight()).toEqual([]);
  });

  test("ring buffer is bounded", () => {
    const diag = createCallDiagnostics({ ringSize: 5 });
    for (let i = 0; i < 20; i++) diag.record(`label ${i}`);
    const recent = diag.snapshot("t").recent;
    expect(recent).toHaveLength(5);
    expect(recent[4]?.endsWith("label 19")).toBe(true);
  });
});

describe("probes", () => {
  test("are read at snapshot time; a throwing probe is reported, not thrown", () => {
    const { diag } = setup();
    let depth = 0;
    const off = diag.probe("dock", () => ({ queueDepth: depth }));
    diag.probe("bad", () => {
      throw new Error("boom");
    });
    depth = 3;
    const snap = diag.snapshot("t");
    expect(snap.probes.dock).toEqual({ queueDepth: 3 });
    expect(snap.probes.bad).toEqual({ probeError: "boom" });
    off();
    expect(diag.snapshot("t").probes.dock).toBeUndefined();
  });
});

describe("stall watcher", () => {
  test("a healthy session writes nothing", () => {
    const { diag, clock, lines } = setup();
    diag.begin("c1", "spawn_subagent");
    for (let i = 0; i < 5; i++) {
      clock.advance(30_000);
      diag.tick();
    }
    diag.end("c1", "ok");
    expect(lines).toHaveLength(0);
  });

  test("dumps once when a call sits in one stage past the limit, again only after the repeat window", () => {
    const { diag, clock, lines } = setup();
    diag.begin("c1", "spawn_subagent");
    diag.stage("c1", "invoke");
    diag.probe("dock", () => ({ queueDepth: 9, holderAgeMs: 123 }));
    clock.advance(10 * MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
    const first = JSON.parse(lines[0] as string);
    expect(first.reason).toBe("stall");
    expect(first.calls[0]).toMatchObject({ id: "c1", stage: "invoke" });
    expect(first.probes.dock).toEqual({ queueDepth: 9, holderAgeMs: 123 });
    clock.advance(5 * MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
    diag.begin("c2", "spawn_subagent");
    clock.advance(10 * MIN);
    diag.tick();
    expect(lines).toHaveLength(2);
    clock.advance(15 * MIN);
    diag.tick();
    expect(lines).toHaveLength(3);
  });

  test("a stage change resets the clock, so a slow but moving call is not a stall", () => {
    const { diag, clock, lines } = setup();
    diag.begin("c1", "spawn_subagent");
    for (const s of ["a", "b", "c"]) {
      clock.advance(9 * MIN);
      diag.stage("c1", s);
      diag.tick();
    }
    expect(lines).toHaveLength(0);
  });

  test("a call waiting on the operator is a stall only after three windows", () => {
    const { diag, clock, lines } = setup();
    diag.begin("c1", "spawn_subagent");
    diag.stage("c1", "approval");
    clock.advance(29 * MIN);
    diag.tick();
    expect(lines).toHaveLength(0);
    clock.advance(1 * MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
  });

  test("a call that does not report stages is never judged by its stay in one", () => {
    const { diag, clock, lines } = setup();
    diag.begin("c1", "shell_exec", { watched: false });
    clock.advance(60 * MIN);
    diag.tick();
    expect(lines).toHaveLength(0);
    expect(diag.inFlight()).toHaveLength(1);
  });

  test("records event-loop lag when a tick arrives far later than asked", () => {
    const { diag, clock } = setup();
    clock.advance(30_000 + 7_000);
    diag.tick();
    const snap = diag.snapshot("t");
    expect(snap.loop.lastLagMs).toBe(7_000);
    expect(snap.metrics.maxLoopLagMs).toBe(7_000);
  });
});

describe("file sink", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  test("creates the file only on the first dump and appends one JSON line per dump", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-diag-"));
    dirs.push(dir);
    const diag = createCallDiagnostics();
    const stop = diag.start({ sessionId: "sess/1", configDir: dir, intervalMs: 3_600_000 });
    expect(diag.dumpPath()).toBeUndefined();
    diag.dump("manual");
    diag.dump("manual");
    stop();
    const file = diag.dumpPath() as string;
    expect(path.dirname(file)).toBe(path.join(dir, "diagnostics"));
    expect(path.basename(file)).toBe("sess_1.ndjson");
    const rows = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    expect(rows.map((r) => r.reason)).toEqual(["manual", "manual"]);
    expect(rows[1].metrics.dumps).toBe(2);
  });

  test("stops writing past the size cap", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-diag-"));
    dirs.push(dir);
    const diag = createCallDiagnostics();
    const stop = diag.start({ sessionId: "cap", configDir: dir, intervalMs: 3_600_000, maxFileBytes: 200 });
    for (let i = 0; i < 10; i++) diag.dump("manual");
    stop();
    const lines = readFileSync(diag.dumpPath() as string, "utf8").trim().split("\n");
    expect(lines.length).toBeLessThan(10);
    // a dump the sink refused is reported as not written
    expect(diag.dump("manual")).toBeUndefined();
  });
});

describe("turn tracking", () => {
  test("journals turn begin, phases with batch/call ids, and end", () => {
    const { diag } = setup();
    const key = diag.turnBegin("t1");
    diag.turnPhase(key, "batch.start", { batchId: "r1" });
    diag.turnPhase(key, "call.persist", { batchId: "r1", callId: "c1" });
    expect(diag.openTurns().map((t) => `${t.id}:${t.phase}:${t.batchId}:${t.callId}`)).toEqual(["t1:call.persist:r1:c1"]);
    const snap = diag.snapshot("t");
    expect(snap.turns).toEqual([
      expect.objectContaining({ id: "t1", phase: "call.persist", batchId: "r1", callId: "c1", phaseChanges: 2 }),
    ]);
    expect(snap.recent.some((l) => l.endsWith("turn t1 call.persist batch=r1 call=c1"))).toBe(true);
    diag.turnEnd(key, "completed");
    expect(diag.openTurns()).toEqual([]);
    // Unknown keys are ignored, never thrown.
    diag.turnPhase("nope", "batch.end");
    diag.turnEnd("nope", "error");
  });

  test("a turn parked in a bookkeeping phase with nothing in flight is dumped as a turn stall", () => {
    const { diag, clock, lines } = setup();
    const key = diag.turnBegin("t1");
    diag.turnPhase(key, "call.persist", { batchId: "r1", callId: "c1" });
    clock.advance(9 * MIN);
    diag.tick();
    expect(lines).toHaveLength(0);
    clock.advance(MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
    const dumped = JSON.parse(lines[0] ?? "{}") as { reason: string; turns: { id: string; phase: string }[]; recent: string[] };
    expect(dumped.reason).toBe("turn-stall");
    expect(dumped.turns[0]).toMatchObject({ id: "t1", phase: "call.persist" });
    expect(dumped.recent.some((l) => l.includes("diag stall suspected: turn#t1@call.persist"))).toBe(true);
  });

  test("waiting on tool calls is a stall only once none of the turn's own calls is in flight", () => {
    const { diag, clock, lines } = setup();
    const key = diag.turnBegin("t1");
    diag.turnPhase(key, "batch.spawn.wait", { batchId: "r1", callIds: ["c1", "c2"] });
    // Plain (unwatched) calls in flight: their own registry owns the wait.
    diag.begin("c1", "spawn_subagent", { watched: false, turnId: key });
    diag.begin("c2", "spawn_subagent", { watched: false, turnId: key });
    clock.advance(11 * MIN);
    diag.tick();
    expect(lines).toHaveLength(0);
    diag.end("c1", "ok");
    diag.tick();
    expect(lines).toHaveLength(0);
    // The wait ended just now, however long the call took: only what follows counts.
    diag.end("c2", "ok");
    clock.advance(10 * MIN - 1);
    diag.tick();
    expect(lines).toHaveLength(0);
    clock.advance(1);
    diag.tick();
    expect(lines).toHaveLength(1);
    expect((JSON.parse(lines[0] ?? "{}") as { reason: string }).reason).toBe("turn-stall");
  });

  test("another turn's call in flight does not hide a turn's stall", () => {
    const { diag, clock, lines } = setup();
    const key = diag.turnBegin("parent");
    diag.turnPhase(key, "call.exec", { batchId: "r1", callId: "c1" });
    // A subagent's (or side worker's) call: not the parent's.
    diag.begin("child-call", "bash", { watched: false });
    clock.advance(11 * MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
    expect((JSON.parse(lines[0] ?? "{}") as { turns: { id: string; phase: string }[] }).turns[0])
      .toMatchObject({ id: "parent", phase: "call.exec" });
  });

  test("a call registered under a collision key (id~n) still counts as the turn's own", () => {
    const { diag, clock, lines } = setup();
    diag.begin("c1", "bash", { watched: false }); // an older call holding the provider id
    const key = diag.turnBegin("t1");
    diag.turnPhase(key, "call.exec", { batchId: "r1", callId: "c1" });
    const second = diag.begin("c1", "bash", { watched: false, turnId: key });
    expect(second).toBe("c1~2");
    diag.end("c1", "ok");
    clock.advance(11 * MIN);
    diag.tick();
    expect(lines).toHaveLength(0);
    diag.end(second, "ok");
    clock.advance(10 * MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
  });

  test("an operator wait gets the longer human limit", () => {
    const { diag, clock, lines } = setup();
    const key = diag.turnBegin("t1");
    diag.turnPhase(key, "operator.wait", { batchId: "r4" });
    clock.advance(29 * MIN);
    diag.tick();
    expect(lines).toHaveLength(0);
    clock.advance(MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
    expect((JSON.parse(lines[0] ?? "{}") as { turns: { phase: string }[] }).turns[0]?.phase).toBe("operator.wait");
  });

  test("a turn nobody ends stops reporting after the cap, and a new phase starts the count over", () => {
    const { diag, clock, lines } = setup();
    const key = diag.turnBegin("abandoned");
    diag.turnPhase(key, "batch.end", { batchId: "r1" });
    clock.advance(10 * MIN);
    for (let i = 0; i < MAX_TURN_STALL_REPORTS + 3; i += 1) {
      diag.tick();
      clock.advance(15 * MIN);
    }
    expect(lines).toHaveLength(MAX_TURN_STALL_REPORTS);
    diag.turnPhase(key, "model.done", { batchId: "r2" });
    clock.advance(10 * MIN);
    diag.tick();
    expect(lines).toHaveLength(MAX_TURN_STALL_REPORTS + 1);
  });

  test("a turn parked after the model stream ended is a stall", () => {
    const { diag, clock, lines } = setup();
    const key = diag.turnBegin("t1");
    diag.turnPhase(key, "model.done", { batchId: "r2" });
    clock.advance(10 * MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
  });

  // Spelled out rather than read from TURN_PHASES: a phase whose limit changes has to change here too.
  const limits: Record<TurnPhase, number | undefined> = {
    start: 10, "model.request": undefined, "model.done": 10, "batch.start": 10, "batch.spawn.wait": 10, "batch.spawn.settled": 10,
    "batch.aborted": 10, "batch.end": 10, "call.exec": 10, "call.result": 10, "call.persist": 10, "call.accepted": 10,
    "operator.wait": 30, "tasks.wait": undefined, "stop-hook": 10,
  };
  test.each(Object.keys(TURN_PHASES) as TurnPhase[])("a turn parked in %s is a stall at that phase's limit", (phase) => {
    const { diag, clock, lines } = setup();
    const key = diag.turnBegin("t1");
    if (phase !== "start") diag.turnPhase(key, phase, { batchId: "r2" });
    const limit = limits[phase];
    clock.advance((limit ?? 600) * MIN - 1);
    diag.tick();
    expect(lines).toHaveLength(0);
    clock.advance(1);
    diag.tick();
    expect(lines).toHaveLength(limit === undefined ? 0 : 1);
  });

  test("a call's reviewer question gets the operator's limit, like an approval", () => {
    const { diag, clock, lines } = setup();
    diag.stage(diag.begin("s1", "spawn_subagent"), "reviewer-question");
    clock.advance(30 * MIN - 1);
    diag.tick();
    expect(lines).toHaveLength(0);
    clock.advance(1);
    diag.tick();
    expect(lines).toHaveLength(1);
  });

  test("only a call the phase waits on keeps a tool wait from being a stall", () => {
    const { diag, clock, lines } = setup();
    const key = diag.turnBegin("t1");
    diag.turnPhase(key, "call.exec", { batchId: "r1", callId: "c1" });
    diag.begin("side-call", "bash", { watched: false, turnId: key });
    clock.advance(10 * MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
  });

  test("each turn that stalls is reported, also soon after another one", () => {
    const { diag, clock, lines } = setup();
    diag.turnPhase(diag.turnBegin("t"), "call.persist", { batchId: "r1" });
    clock.advance(5 * MIN);
    const second = diag.turnBegin("t"); // the same id: kept apart, not overwritten
    expect(second).toBe("t~2");
    diag.turnPhase(second, "call.persist", { batchId: "r1" });
    clock.advance(5 * MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
    clock.advance(5 * MIN);
    diag.tick();
    expect(lines).toHaveLength(2);
    expect((JSON.parse(lines[1] ?? "{}") as { recent: string[] }).recent.at(-1)).toContain("turn#t~2@call.persist");
  });

  test("another turn's call with the same provider id does not hide a turn's stall", () => {
    const { diag, clock, lines } = setup();
    // Providers that send no call ids get the same made-up one in every turn.
    const parent = diag.turnBegin("parent");
    const other = diag.turnBegin("other");
    diag.turnPhase(parent, "call.exec", { batchId: "r1", callId: "bash#0" });
    diag.turnPhase(other, "call.exec", { batchId: "r1", callId: "bash#0" });
    diag.inTurn(other, () => diag.begin("bash#0", "bash", { watched: false }));
    clock.advance(11 * MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
    expect((JSON.parse(lines[0] ?? "{}") as { recent: string[] }).recent.at(-1))
      .toEndWith("diag stall suspected: turn#parent@call.exec");
  });

  test("a call begun anywhere inside a turn, across awaits, belongs to it; a nested turn owns its own", async () => {
    const { diag } = setup();
    const parent = diag.turnBegin("parent", { sessionId: "s1" });
    await diag.inTurn(parent, async () => {
      await Promise.resolve();
      diag.begin("p", "spawn_subagent");
      const child = diag.turnBegin("child");
      await diag.inTurn(child, async () => {
        await Promise.resolve();
        diag.begin("c", "bash");
      });
    });
    diag.begin("outside", "bash");
    expect(diag.inFlight().map((c) => [c.id, c.turnId])).toEqual([["p", "parent"], ["c", "child"], ["outside", undefined]]);
    expect(diag.openTurns().map((t) => [t.id, t.sessionId])).toEqual([["parent", "s1"], ["child", "s1"]]);
  });

  test("a new phase restarts the stall clock", () => {
    const { diag, clock, lines } = setup();
    const key = diag.turnBegin("t1");
    diag.turnPhase(key, "batch.start", { batchId: "r1" });
    clock.advance(9 * MIN);
    diag.turnPhase(key, "batch.end", { batchId: "r1" });
    clock.advance(9 * MIN);
    diag.tick();
    expect(lines).toHaveLength(0);
    clock.advance(MIN);
    diag.tick();
    expect(lines).toHaveLength(1);
  });

  test("a dump keeps a stalled turn's own last steps when other turns have filled the ring", () => {
    const { diag, clock, lines } = setup();
    const parked = diag.turnBegin("parked");
    diag.turnPhase(parked, "call.result", { batchId: "r1", callId: "c1" });
    diag.turnPhase(parked, "call.persist", { batchId: "r1", callId: "c1" });
    const busy = diag.turnBegin("busy");
    for (let i = 0; i < 1_000; i += 1) diag.turnPhase(busy, "model.request", { batchId: `r${i}` });
    clock.advance(10 * MIN);
    diag.tick();
    const dumped = JSON.parse(lines[0] ?? "{}") as { recent: string[]; turns: { id: string; recent: string[] }[] };
    expect(dumped.recent.some((l) => l.includes("turn parked "))).toBe(false);
    const own = dumped.turns.find((t) => t.id === "parked")?.recent ?? [];
    expect(own.map((l) => l.slice(l.indexOf(" ") + 1))).toEqual(["call.result batch=r1 call=c1", "call.persist batch=r1 call=c1"]);
    expect(dumped.turns.find((t) => t.id === "busy")?.recent).toHaveLength(20);
  });

  test("the journal's rows say which turn and session they are about, and repeat what rotation would lose", () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "turn-journal-"));
    const clock = fakeClock();
    const diag = createCallDiagnostics({ now: clock.now, sink: () => {} });
    const stop = diag.start({ sessionId: "s", configDir, continuous: true, intervalMs: 3_600_000 });
    try {
      const key = diag.turnBegin("t1", { sessionId: "chat-1" });
      diag.turnPhase(key, "batch.end", { batchId: "r1", callId: "old" });
      diag.inTurn(key, () => diag.begin("c1", "bash", { watched: false }));
      diag.turnPhase(key, "call.persist", { callId: "c1" });
      diag.event("session.lease_lost", undefined, { sessionId: "chat-1" });
      clock.advance(10 * MIN);
      diag.tick();
      diag.turnPhase(key, "model.done");
      diag.tick();
      clock.advance(10 * MIN);
      diag.tick();
      diag.turnEnd(key, "completed");
      const rows = readFileSync(diag.journalPath() as string, "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>);
      const of = (kind: string): Record<string, unknown>[] => rows.filter((row) => row.kind === kind).map(({ ts: _ts, ...row }) => row);
      expect(of("turn.phase")).toEqual([{ kind: "turn.phase", turnId: "t1", sessionId: "chat-1", phase: "batch.end", batchId: "r1", callId: "old" }]);
      expect(of("call.begin")).toEqual([{ kind: "call.begin", id: "c1", name: "bash", turnId: "t1" }]);
      expect(of("snapshot")[0]).toMatchObject({
        pid: process.pid, lostSessions: ["chat-1"], calls: [{ id: "c1", turnId: "t1" }], turns: [{ id: "t1", sessionId: "chat-1" }],
      });
      expect(of("turn.stall")).toEqual([
        { kind: "turn.stall", turnId: "t1", sessionId: "chat-1", phase: "call.persist", phaseAgeMs: 10 * MIN, callId: "c1" },
        { kind: "turn.stall", turnId: "t1", sessionId: "chat-1", phase: "model.done", phaseAgeMs: 10 * MIN },
      ]);
      expect(of("turn.end")).toEqual([
        { kind: "turn.end", turnId: "t1", sessionId: "chat-1", outcome: "completed", ageMs: 20 * MIN, lastPhase: "model.done" },
      ]);
      expect(diag.snapshot("t").calls[0]).toMatchObject({ id: "c1", turnId: "t1" });
    } finally {
      stop();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("the lost sessions a snapshot repeats are the latest twenty", () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "turn-journal-"));
    const diag = createCallDiagnostics();
    const stop = diag.start({ sessionId: "s", configDir, continuous: true, intervalMs: 3_600_000 });
    try {
      for (let i = 0; i < 25; i += 1) diag.event("session.lease_lost", undefined, { sessionId: `chat-${i}` });
      diag.tick();
      const last = JSON.parse(readFileSync(diag.journalPath() as string, "utf8").trim().split("\n").at(-1) as string) as { lostSessions: string[] };
      expect(last.lostSessions).toEqual(Array.from({ length: 20 }, (_, i) => `chat-${i + 5}`));
    } finally {
      stop();
      rmSync(configDir, { recursive: true, force: true });
    }
  });

  test("the journal gets the coarse path, the session and how the turn ended", () => {
    const configDir = mkdtempSync(path.join(tmpdir(), "turn-journal-"));
    const diag = createCallDiagnostics();
    const stop = diag.start({ sessionId: "s", configDir, continuous: true, intervalMs: 3_600_000 });
    try {
      const key = diag.turnBegin("t1", { sessionId: "chat-1" });
      for (const phase of ["model.request", "model.done", "batch.start", "batch.spawn.wait", "batch.spawn.settled", "call.exec", "call.persist", "batch.end", "model.request", "stop-hook"] as const) {
        diag.turnPhase(key, phase, { batchId: "r1" });
      }
      diag.event("session.save_refused", "ring only", { sessionId: "chat-1", turnId: key });
      diag.turnEnd(key, "interrupted");
      const text = readFileSync(diag.journalPath() as string, "utf8");
      const rows = text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Record<string, unknown>).slice(1);
      expect(rows.map((row) => row.phase ?? row.kind)).toEqual([
        "turn.begin", "batch.spawn.wait", "batch.spawn.settled", "batch.end", "session.save_refused", "turn.end",
      ]);
      expect(rows[0]).toMatchObject({ turnId: "t1", sessionId: "chat-1" });
      expect(rows[4]).toMatchObject({ turnId: "t1", sessionId: "chat-1" });
      expect(text).not.toContain("ring only");
      // The phase the turn's work ended in, not the closing hook every turn passes through.
      expect(rows.at(-1)).toMatchObject({ outcome: "interrupted", lastPhase: "model.request" });
    } finally {
      stop();
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});
