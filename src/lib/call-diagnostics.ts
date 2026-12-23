/**
 * Always-on, in-memory diagnostics for tool calls that never come back (flow 487).
 *
 * The failure this exists for: a parent `spawn_subagent` call that stays `running` for hours
 * after every child finished, with both bounded layers (the spawn backstop and the call
 * watchdog) silent. The existing traces (`KERYX_PHASE_TRACE`, `keryx shell --debug`) are opt-in,
 * so the one time it happened nothing had been recorded.
 *
 * So this keeps a small amount of state in memory at all times (a registry of in-flight calls
 * with the stage each is in, a ring buffer of the last phase labels, counters, and named
 * probes onto other subsystems such as the approval dock) and writes emergency dumps when
 * something looks stuck or the operator asks (`/diag`). Interactive hosts additionally enable a
 * continuous bounded lifecycle journal, excluding free-form ring labels and probe output.
 *
 * Everything here is best-effort: no function may throw into the turn it observes, and probe
 * output must be free of secrets and file contents (names, counts, ages and flags only).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { statSync } from "node:fs";
import path from "node:path";
import { createDiagnosticsJournal, diagnosticMeasurements, type DiagnosticsJournal } from "./diagnostics-journal";
import { appendOwnerOnlyLine, ensureKeryxSubdir } from "./config-dir";

export type DiagOutcome = "ok" | "error" | "watchdog" | "aborted";

export interface DiagCall {
  readonly id: string;
  readonly name: string;
  readonly startedAt: number;
  /** Reports its stage changes, so a long stay in one stage means something. False for plain tool calls. */
  readonly watched: boolean;
  /** The agent turn that made the call. Provider call ids repeat across turns, so only this says whose it is. */
  readonly turnId: string | undefined;
  stage: string;
  stageSince: number;
  stageChanges: number;
}

export interface StageStat {
  count: number;
  totalMs: number;
  maxMs: number;
}

export interface DiagMetrics {
  callsStarted: number;
  callsSettled: number;
  callsByOutcome: Record<string, number>;
  /** Time spent per stage, over every call that left that stage. */
  stages: Record<string, StageStat>;
  /** Counters for `event()` kinds, e.g. `watchdog.fired`, `backstop.fired`, `approval.rearm`. */
  events: Record<string, number>;
  dumps: number;
  /** Largest event-loop delay seen by the stall watcher: how long the process itself was blocked. */
  maxLoopLagMs: number;
}

export type DiagProbe = () => unknown;

/**
 * One agent turn the process is running. A turn can stall with no tool call in flight (between a
 * batch settling and the next model request), which the call registry cannot see; this can.
 */
export interface DiagTurn {
  readonly id: string;
  readonly startedAt: number;
  /** The saved session the turn belongs to, when the host knows it: one journal can serve many. */
  readonly sessionId: string | undefined;
  phase: TurnPhase;
  /** The phase the turn's own work ended in, kept once the closing `stop-hook` phase replaces it. */
  endedIn: TurnPhase | undefined;
  phaseSince: number;
  phaseChanges: number;
  /** The model-round batch the phase belongs to, when it belongs to one. */
  batchId: string | undefined;
  /** The tool call the phase belongs to, when it belongs to one. */
  callId: string | undefined;
  /** When the last of those calls to settle did: the wait is over since then, however long the call took. */
  ownCallEndedAt: number | undefined;
  /** Tool calls this phase waits on (its own, not the process's): a tool wait with none of them in flight is a stall. */
  waitingOn: readonly string[];
  /** `turn.stall` reports for the current phase; capped so a turn nobody ends cannot dump forever. */
  stallReports: number;
  /** This turn's last phase labels: the shared ring is soon filled by other turns. Dumps only. */
  recent: string[];
}

/** Correlation ids carried by one turn phase. Ids only: never inputs, outputs or paths. */
export interface TurnPhaseIds {
  batchId?: string;
  callId?: string;
  /** The tool calls a batch-wide wait covers. Kept in memory only: never journaled. */
  callIds?: readonly string[];
}

export interface DiagSnapshot {
  readonly ts: string;
  readonly reason: string;
  readonly pid: number;
  readonly sessionId: string | undefined;
  readonly uptimeMs: number;
  readonly calls: ReadonlyArray<{ id: string; name: string; turnId?: string; ageMs: number; stage: string; stageAgeMs: number; stageChanges: number }>;
  readonly turns: ReadonlyArray<TurnSnapshot>;
  readonly metrics: DiagMetrics;
  readonly probes: Record<string, unknown>;
  readonly loop: { lastLagMs: number; maxLagMs: number };
  readonly process: { rssBytes: number | undefined; activeResources: Record<string, number> | undefined };
  readonly recent: readonly string[];
}

export interface CallDiagnosticsOptions {
  now?: () => number;
  /** Phase labels kept for a dump. */
  ringSize?: number;
  /** Where a dump goes. Absent: nothing is written (the snapshot is still returned). */
  sink?: (line: string) => void;
}

export interface WatcherOptions {
  sessionId: string;
  /** Config dir override (tests); defaults to the resolved keryx config dir. */
  configDir?: string;
  intervalMs?: number;
  /** A call that stays in one stage this long is suspected of being stuck. */
  stallMs?: number;
  /** While something stays suspect, dump again after this long. */
  repeatMs?: number;
  /** Dump file size cap; past it dumps are dropped (a stuck loop must not fill the disk). */
  maxFileBytes?: number;
  continuous?: boolean;
  /** Once per watcher session; code only, not raw filesystem errors. */
  onJournalError?: (code: string) => void;
}

export interface TurnSnapshot {
  id: string;
  sessionId?: string;
  ageMs: number;
  phase: string;
  phaseAgeMs: number;
  phaseChanges: number;
  batchId?: string;
  callId?: string;
  /** Dumps only. */
  recent?: readonly string[];
}

/** Ids an `event()` row may carry in the journal. Ids only: never inputs, outputs or paths. */
export interface EventIds {
  sessionId?: string;
  turnId?: string;
}

interface TurnPhaseRule {
  /**
   * How long the phase may last before it is a stall:
   * - `short`: bookkeeping between two waits, milliseconds in practice; judged by the stall limit;
   * - `long`: bounded elsewhere (a model stream, the hold on background tasks); never judged here;
   * - `tools`: waits only on tool calls, which the call registry covers while they are in flight; once
   *   none of the turn's own calls is, waiting in it is a stall;
   * - `operator`: a person has to answer; judged like a call's `approval` or `reviewer-question` stage, by a far longer limit.
   */
  readonly wait: "short" | "long" | "tools" | "operator";
  /**
   * Written to the journal. Per-call phases would multiply its size by every tool call (they overran the
   * 1 MB cap within hours), so they stay in memory and in stall dumps; the journal keeps the coarse path.
   */
  readonly journaled?: true;
}

/** Every phase an agent turn reports, in one place for the turn loop that reports them and the watcher that judges them. */
export const TURN_PHASES = {
  start: { wait: "short" },
  "model.request": { wait: "long" },
  "model.done": { wait: "short" },
  "batch.start": { wait: "short" },
  "batch.spawn.wait": { wait: "tools", journaled: true },
  "batch.spawn.settled": { wait: "short", journaled: true },
  "batch.aborted": { wait: "short" },
  "batch.end": { wait: "short", journaled: true },
  "call.exec": { wait: "tools" },
  "call.result": { wait: "short" },
  "call.persist": { wait: "short" },
  "call.accepted": { wait: "short" },
  "operator.wait": { wait: "operator" },
  "tasks.wait": { wait: "long" },
  "stop-hook": { wait: "short" },
} as const satisfies Record<string, TurnPhaseRule>;
export type TurnPhase = keyof typeof TURN_PHASES;
const phaseRule = (phase: TurnPhase): TurnPhaseRule => TURN_PHASES[phase];

/** How a turn ended. `error` is a turn that threw; `provider-error` one that ended on a failed model call. */
export type TurnOutcome = "completed" | "interrupted" | "provider-error" | "error";

/** `turn.stall` reports per turn phase. A turn whose owner was abandoned never ends; past this it stays quiet. */
export const MAX_TURN_STALL_REPORTS = 3;

export const DEFAULT_WATCH_INTERVAL_MS = 30_000;
/** Above the 8 min spawn backstop, below the 12 min call watchdog. */
export const DEFAULT_STALL_MS = 10 * 60_000;
export const DEFAULT_REPEAT_MS = 15 * 60_000;
export const DEFAULT_MAX_FILE_BYTES = 1_000_000;
/** Labels kept in memory, and how many of them a dump carries. A turn reports about a dozen per tool round. */
const RING_SIZE = 800;
const SNAPSHOT_RECENT = 320;
/** Sessions whose lost lease every snapshot repeats, so the fact outlives the journal's rotation. */
const LOST_SESSIONS = 20;
const TURN_RECENT = 20;
/** An operator may legitimately take a while to answer a dialog; wait this many stall windows. */
const HUMAN_STAGE_FACTOR = 3;
const HUMAN_STAGES: ReadonlySet<string> = new Set(["approval", "reviewer-question"]);

export interface CallDiagnostics {
  /**
   * Register a call. Returns the key to pass to `stage`/`end`: the id itself, or `id~n` when
   * another in-flight call already holds it (provider call ids are not unique across turns).
   * The call belongs to the turn it is made in (`inTurn`), or to `opts.turnId`.
   */
  begin(id: string, name: string, opts?: { watched?: boolean; turnId?: string }): string;
  stage(id: string, stage: string): void;
  end(id: string, outcome: DiagOutcome): void;
  /**
   * Register an agent turn. Returns the key to pass to `turnPhase`/`turnEnd` (the id, or `id~n`
   * when a turn with that id is already open). A turn started inside another one (a subagent's)
   * belongs to that turn's session unless told otherwise.
   */
  turnBegin(id: string, opts?: { sessionId?: string }): string;
  /** Run `fn` as part of the turn: every call begun inside it, however deep, is the turn's own. */
  inTurn<T>(id: string, fn: () => T): T;
  /**
   * The turn moved to `phase`; journaled with the batch/call ids it belongs to. `resumed` marks the return
   * to a phase an operator wait interrupted: its clock starts over, but the journal has the phase already.
   */
  turnPhase(id: string, phase: TurnPhase, ids?: TurnPhaseIds, opts?: { resumed?: boolean }): void;
  turnEnd(id: string, outcome: TurnOutcome): void;
  openTurns(): readonly DiagTurn[];
  /** A countable moment. `detail` lands in the ring buffer only; `ids` also reach the journal. */
  event(kind: string, detail?: string, ids?: EventIds): void;
  /** One phase label for the ring buffer (what `tracePhase` feeds). */
  record(label: string): void;
  /** Register a named read-only view of another subsystem. Returns an unregister function. */
  probe(name: string, fn: DiagProbe): () => void;
  snapshot(reason: string): DiagSnapshot;
  /** Write a snapshot to the sink. Returns it, or undefined when the sink refused. */
  dump(reason: string): DiagSnapshot | undefined;
  /** Start the periodic stall check; the returned function stops it. */
  start(opts: WatcherOptions): () => void;
  /** Where dumps for the running watcher go, if started. */
  dumpPath(): string | undefined;
  journalPath(): string | undefined;
  journalError(): string | undefined;
  observe(kind: string, measurements: Record<string, number | boolean>): void;
  /** One watcher tick, exposed so tests need no real timers. */
  tick(): void;
  inFlight(): readonly DiagCall[];
}

/** A registry key without its `~n` collision suffix: the provider's own call id. */
function baseCallId(key: string): string {
  return key.replace(/~\d+$/, "");
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function emptyMetrics(): DiagMetrics {
  return { callsStarted: 0, callsSettled: 0, callsByOutcome: {}, stages: {}, events: {}, dumps: 0, maxLoopLagMs: 0 };
}

export function createCallDiagnostics(options: CallDiagnosticsOptions = {}): CallDiagnostics {
  const now = options.now ?? ((): number => Date.now());
  const ringSize = options.ringSize ?? RING_SIZE;
  let sink = options.sink;
  const bornAt = now();
  const calls = new Map<string, DiagCall>();
  const turns = new Map<string, DiagTurn>();
  const currentTurn = new AsyncLocalStorage<string>();
  const lostSessions = new Set<string>();
  const probes = new Map<string, DiagProbe>();
  let ring: string[] = [];
  const metrics = emptyMetrics();
  let sessionId: string | undefined;
  let file: string | undefined;
  let lastLagMs = 0;
  let lastTickAt: number | undefined;
  let intervalMs = DEFAULT_WATCH_INTERVAL_MS;
  let stallMs = DEFAULT_STALL_MS;
  let repeatMs = DEFAULT_REPEAT_MS;
  let lastDumpAt: number | undefined;
  let lastDumpIds = new Set<string>();
  let journal: DiagnosticsJournal | undefined;
  let journalFailure: string | undefined;
  let warnJournal: ((code: string) => void) | undefined;
  let warningDelivered = false;
  const persist = (kind: string, fields: Record<string, unknown> = {}): void => {
    if (journal === undefined) return;
    const result = journal.write({ ts: new Date(now()).toISOString(), kind, ...fields });
    if (result.ok) return;
    journalFailure = result.error;
    if (!warningDelivered) {
      warningDelivered = true;
      try { warnJournal?.(result.error); }
      catch { journalFailure = "JOURNAL_WARNING_FAILED"; }
    }
  };
  const turnSnapshots = (at: number): TurnSnapshot[] =>
    [...turns.values()].map((t) => ({
      id: t.id,
      ...(t.sessionId !== undefined ? { sessionId: t.sessionId } : {}),
      ageMs: at - t.startedAt,
      phase: t.phase,
      phaseAgeMs: at - t.phaseSince,
      phaseChanges: t.phaseChanges,
      ...(t.batchId !== undefined ? { batchId: t.batchId } : {}),
      ...(t.callId !== undefined ? { callId: t.callId } : {}),
    }));
  // Every snapshot repeats what a reader needs after the journal rotated its first rows away.
  const persistSnapshot = (): void => persist("snapshot", {
    pid: process.pid,
    ...(lostSessions.size > 0 ? { lostSessions: [...lostSessions] } : {}),
    calls: [...calls.values()].map((c) => ({ id: c.id, name: c.name, ...(c.turnId !== undefined ? { turnId: c.turnId } : {}), stage: c.stage,
      ageMs: now() - c.startedAt, stageAgeMs: now() - c.stageSince, stageChanges: c.stageChanges })),
    turns: turnSnapshots(now()),
    callsStarted: metrics.callsStarted, callsSettled: metrics.callsSettled, lastLagMs,
  });

  const record = (label: string): void => {
    ring.push(`${new Date(now()).toISOString()} ${label}`);
    if (ring.length > ringSize) ring = ring.slice(ring.length - ringSize);
  };

  const leaveStage = (call: DiagCall, at: number): void => {
    const ms = Math.max(0, at - call.stageSince);
    const stat = (metrics.stages[call.stage] ??= { count: 0, totalMs: 0, maxMs: 0 });
    stat.count += 1;
    stat.totalMs += ms;
    if (ms > stat.maxMs) stat.maxMs = ms;
  };

  const snapshot = (reason: string): DiagSnapshot => {
    const at = now();
    const probed: Record<string, unknown> = {};
    for (const [name, fn] of probes) {
      try {
        probed[name] = fn();
      } catch (e) {
        probed[name] = { probeError: errText(e) };
      }
    }
    let rssBytes: number | undefined;
    try {
      rssBytes = process.memoryUsage().rss;
    } catch {
      rssBytes = undefined;
    }
    let activeResources: Record<string, number> | undefined;
    try {
      const list = (process as { getActiveResourcesInfo?: () => string[] }).getActiveResourcesInfo?.();
      if (list !== undefined) {
        activeResources = {};
        for (const kind of list) activeResources[kind] = (activeResources[kind] ?? 0) + 1;
      }
    } catch {
      activeResources = undefined;
    }
    return {
      ts: new Date(at).toISOString(),
      reason,
      pid: process.pid,
      sessionId,
      uptimeMs: at - bornAt,
      calls: [...calls.values()].map((c) => ({
        id: c.id,
        name: c.name,
        ...(c.turnId !== undefined ? { turnId: c.turnId } : {}),
        ageMs: at - c.startedAt,
        stage: c.stage,
        stageAgeMs: at - c.stageSince,
        stageChanges: c.stageChanges,
      })),
      turns: turnSnapshots(at).map((t) => ({ ...t, recent: [...(turns.get(t.id)?.recent ?? [])] })),
      metrics: structuredClone(metrics),
      probes: probed,
      loop: { lastLagMs: lastLagMs, maxLagMs: metrics.maxLoopLagMs },
      process: { rssBytes, activeResources },
      recent: ring.slice(-SNAPSHOT_RECENT),
    };
  };

  const dump = (reason: string): DiagSnapshot | undefined => {
    let snap: DiagSnapshot;
    try {
      snap = snapshot(reason);
    } catch {
      return undefined;
    }
    if (sink === undefined) return snap;
    try {
      sink(JSON.stringify({ ...snap, metrics: { ...snap.metrics, dumps: metrics.dumps + 1 } }));
    } catch {
      return undefined;
    }
    metrics.dumps += 1;
    return snap;
  };

  const tick = (): void => {
    const at = now();
    if (lastTickAt !== undefined) {
      // A timer that fires much later than asked means the process itself was blocked or starved.
      const lag = Math.max(0, at - lastTickAt - intervalMs);
      lastLagMs = lag;
      if (lag > metrics.maxLoopLagMs) metrics.maxLoopLagMs = lag;
    }
    lastTickAt = at;
    persistSnapshot();
    // Only calls that report stages can be judged by how long they sit in one; a plain tool
    // call (a long build) stays in "start" for its whole legitimate run.
    const suspects = [...calls.values()].filter(
      (c) => c.watched && at - c.stageSince >= (HUMAN_STAGES.has(c.stage) ? stallMs * HUMAN_STAGE_FACTOR : stallMs),
    );
    // A turn can park with nothing in flight: the incident this exists for had every tool call
    // settled while the parent turn never wrote a result or asked the model again. Each turn is
    // judged by its own calls: another turn's (a subagent's, a side worker's) never hide its stall.
    // Ownership is the turn's, not the call id's: providers without call ids get the same made-up one in every turn.
    const ownCallInFlight = (t: DiagTurn): boolean =>
      [...calls.values()].some((c) => c.turnId === t.id && t.waitingOn.includes(baseCallId(c.id)));
    const isStuck = (t: DiagTurn): boolean => {
      const wait = phaseRule(t.phase).wait;
      if (wait === "long" || (wait === "tools" && ownCallInFlight(t))) return false;
      const since = Math.max(t.phaseSince, t.ownCallEndedAt ?? t.phaseSince);
      return at - since >= (wait === "operator" ? stallMs * HUMAN_STAGE_FACTOR : stallMs);
    };
    const stuckTurns = [...turns.values()].filter((t) => t.stallReports < MAX_TURN_STALL_REPORTS && isStuck(t));
    if (suspects.length === 0 && stuckTurns.length === 0) {
      lastDumpIds = new Set();
      return;
    }
    const ids = new Set([...suspects.map((c) => c.id), ...stuckTurns.map((t) => `turn:${t.id}`)]);
    const fresh = [...ids].some((id) => !lastDumpIds.has(id));
    const due = lastDumpAt === undefined || at - lastDumpAt >= repeatMs;
    if (!fresh && !due) return;
    lastDumpAt = at;
    lastDumpIds = ids;
    const labels = [
      ...suspects.map((c) => `${c.name}#${c.id}@${c.stage}`),
      ...stuckTurns.map((t) => `turn#${t.id}@${t.phase}`),
    ];
    record(`diag stall suspected: ${labels.join(", ")}`);
    for (const t of stuckTurns) {
      t.stallReports += 1;
      persist("turn.stall", {
        turnId: t.id,
        ...(t.sessionId !== undefined ? { sessionId: t.sessionId } : {}),
        phase: t.phase,
        phaseAgeMs: at - t.phaseSince,
        ...(t.batchId !== undefined ? { batchId: t.batchId } : {}),
        ...(t.callId !== undefined ? { callId: t.callId } : {}),
      });
    }
    dump(suspects.length === 0 ? "turn-stall" : "stall");
  };

  return {
    begin(id, name, opts) {
      const at = now();
      let key = id;
      for (let n = 2; calls.has(key); n += 1) key = `${id}~${n}`;
      const turnId = opts?.turnId ?? currentTurn.getStore();
      calls.set(key, { id: key, name, startedAt: at, watched: opts?.watched !== false, turnId, stage: "start", stageSince: at, stageChanges: 0 });
      metrics.callsStarted += 1;
      persist("call.begin", { id: key, name, ...(turnId !== undefined ? { turnId } : {}) });
      return key;
    },
    stage(id, next) {
      const call = calls.get(id);
      if (call === undefined) return;
      const at = now();
      leaveStage(call, at);
      call.stage = next;
      call.stageSince = at;
      call.stageChanges += 1;
      persist("call.stage", { id, stage: next });
    },
    end(id, outcome) {
      const call = calls.get(id);
      if (call === undefined) return;
      leaveStage(call, now());
      calls.delete(id);
      const turn = call.turnId === undefined ? undefined : turns.get(call.turnId);
      if (turn?.waitingOn.includes(baseCallId(id)) === true) turn.ownCallEndedAt = now();
      metrics.callsSettled += 1;
      metrics.callsByOutcome[outcome] = (metrics.callsByOutcome[outcome] ?? 0) + 1;
      persist("call.end", { id, outcome, ageMs: now() - call.startedAt });
    },
    turnBegin(id, opts) {
      const at = now();
      const parent = currentTurn.getStore();
      const session = opts?.sessionId ?? (parent === undefined ? undefined : turns.get(parent)?.sessionId);
      let key = id;
      for (let n = 2; turns.has(key); n += 1) key = `${id}~${n}`;
      turns.set(key, {
        id: key,
        startedAt: at,
        sessionId: session,
        phase: "start",
        endedIn: undefined,
        phaseSince: at,
        phaseChanges: 0,
        batchId: undefined,
        callId: undefined,
        ownCallEndedAt: undefined,
        waitingOn: [],
        stallReports: 0,
        recent: [],
      });
      persist("turn.begin", { turnId: key, ...(session !== undefined ? { sessionId: session } : {}) });
      return key;
    },
    inTurn: (id, fn) => currentTurn.run(id, fn),
    turnPhase(id, phase, ids, opts) {
      const turn = turns.get(id);
      if (turn === undefined) return;
      if (phase === "stop-hook") turn.endedIn = turn.phase;
      turn.phase = phase;
      turn.phaseSince = now();
      turn.phaseChanges += 1;
      turn.batchId = ids?.batchId;
      turn.callId = ids?.callId;
      turn.waitingOn = [...(ids?.callIds ?? []), ...(ids?.callId !== undefined ? [ids.callId] : [])];
      turn.ownCallEndedAt = undefined;
      turn.stallReports = 0;
      const label = `${phase}${ids?.batchId !== undefined ? ` batch=${ids.batchId}` : ""}${ids?.callId !== undefined ? ` call=${ids.callId}` : ""}`;
      record(`turn ${id} ${label}`);
      turn.recent.push(`${new Date(turn.phaseSince).toISOString()} ${label}`);
      if (turn.recent.length > TURN_RECENT) turn.recent.shift();
      if (phaseRule(phase).journaled !== true || opts?.resumed === true) return;
      persist("turn.phase", {
        turnId: id,
        ...(turn.sessionId !== undefined ? { sessionId: turn.sessionId } : {}),
        phase,
        ...(ids?.batchId !== undefined ? { batchId: ids.batchId } : {}),
        ...(ids?.callId !== undefined ? { callId: ids.callId } : {}),
      });
    },
    turnEnd(id, outcome) {
      const turn = turns.get(id);
      if (turn === undefined) return;
      turns.delete(id);
      persist("turn.end", { turnId: id, ...(turn.sessionId !== undefined ? { sessionId: turn.sessionId } : {}), outcome, ageMs: now() - turn.startedAt, lastPhase: turn.endedIn ?? turn.phase });
    },
    openTurns: () => [...turns.values()],
    event(kind, detail, ids) {
      metrics.events[kind] = (metrics.events[kind] ?? 0) + 1;
      record(detail === undefined ? `event ${kind}` : `event ${kind} ${detail}`);
      if (kind === "session.lease_lost" && ids?.sessionId !== undefined) {
        lostSessions.delete(ids.sessionId);
        lostSessions.add(ids.sessionId);
        if (lostSessions.size > LOST_SESSIONS) lostSessions.delete([...lostSessions][0] as string);
      }
      persist(kind, {
        ...(ids?.sessionId !== undefined ? { sessionId: ids.sessionId } : {}),
        ...(ids?.turnId !== undefined ? { turnId: ids.turnId } : {}),
      });
    },
    record,
    probe(name, fn) {
      probes.set(name, fn);
      return () => {
        if (probes.get(name) === fn) probes.delete(name);
      };
    },
    snapshot,
    dump,
    inFlight: () => [...calls.values()],
    dumpPath: () => file,
    journalPath: () => journal?.path(),
    journalError: () => journalFailure,
    observe: (kind, measurements) => persist(kind, diagnosticMeasurements(measurements)),
    tick,
    start(opts) {
      sessionId = opts.sessionId;
      intervalMs = opts.intervalMs ?? DEFAULT_WATCH_INTERVAL_MS;
      stallMs = opts.stallMs ?? DEFAULT_STALL_MS;
      repeatMs = opts.repeatMs ?? DEFAULT_REPEAT_MS;
      const cap = opts.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
      journal = opts.continuous ? createDiagnosticsJournal(opts) : undefined;
      journalFailure = undefined;
      warningDelivered = false;
      warnJournal = opts.onJournalError ?? ((code) => {
        process.stderr.write(`keryx: diagnostics journal unavailable (${code}).\n`);
      });
      persist("session.start", { pid: process.pid, sessionId });
      if (sink === undefined) {
        // Resolved lazily: a healthy session never creates the directory or the file.
        sink = (line: string): void => {
          if (file === undefined) {
            const dir = ensureKeryxSubdir(["diagnostics"], opts.configDir);
            file = path.join(dir, `${opts.sessionId.replace(/[^A-Za-z0-9._-]/g, "_")}.ndjson`);
          }
          let size = 0;
          try {
            size = statSync(file).size;
          } catch {
            // not created yet
          }
          // Throwing (not returning) so dump() reports "not written" instead of claiming a save.
          if (size >= cap) throw new Error("diagnostics file is at its size cap");
          appendOwnerOnlyLine(file, line);
        };
      }
      lastTickAt = now();
      const timer = setInterval(() => {
        try {
          tick();
        } catch {
          // the watcher must never disturb the session it watches
        }
      }, intervalMs);
      timer.unref?.();
      let stopped = false;
      return () => {
        if (stopped) return;
        stopped = true;
        clearInterval(timer);
        persistSnapshot();
        persist("session.stop");
        journal = undefined;
      };
    },
  };
}

/** The process-wide instance every call site feeds. */
export const callDiagnostics: CallDiagnostics = createCallDiagnostics();
