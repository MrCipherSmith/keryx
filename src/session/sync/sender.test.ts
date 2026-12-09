import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { clearSessionTurnOpen, markSessionTurnOpen } from "../../lib/session-turn-mark";
import { readSessionRunFacts } from "../store";
import { projectSessionSyncSettingsPath, syncedSessionPath } from "../../hub/session-sync/contract";
import { bearer, origin } from "../../hub/session-sync/hub-harness.test-support";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../../security/entropy-gate";
import { OUTBOX_BACKOFF_CAP_MS, OUTBOX_MAX_ATTEMPTS, enqueueOutboxEntry, listOutboxEntries, outboxBackoffDelayMs, outboxLockPath, readOutboxEntry, recordOutboxBlocked, recordOutboxFailure } from "./outbox";
import {
  SESSION_SYNC_EXIT_FLUSH_MS,
  SESSION_SYNC_SWITCH_ENV,
  SessionSyncBindingUnreadableError,
  hubBindingResolver,
  hubSignal,
  sessionSyncExitFlush,
  sessionSyncUploadDeps,
  startSessionSyncSender,
  storedSessionRunKind,
  syncSession,
  type SessionSyncBinding,
  type SessionSyncRef,
  type SessionSyncSender,
  type SessionSyncSenderOptions,
} from "./sender";
import {
  FIXTURE_TOKEN_ENV,
  FakeTimers,
  expectHubEqualsLocal,
  hubLines,
  hubSessionIds,
  patchSummary,
  syncWire,
  writeSummaryText,
  syncWorld,
  turns,
  until,
  workspace,
  type LocalSession,
  type SyncWorld,
  type Wire,
  type Workspace,
} from "./sender.test-support";
import { emitSessionSyncSignal, type SessionSyncSignalType } from "./signal";
import { readSessionSyncState, writeSessionSyncState, writeSessionSyncStop } from "./state";
import { sessionSyncStatus } from "./status";
import { sessionSyncLockPath, type UploadOutcome } from "./uploader";

/**
 * The sender against the real Hub application in this process. Signals go
 * through the real `emitSessionSyncSignal`; faults are put around the transport
 * only; the clock and the timers are the test's.
 */

const FLUSH_MS = 60_000;
const DRAIN_DELAY_MS = 500;
const START_DELAY_MS = 1_500;

type Rig = {
  sender: SessionSyncSender;
  timers: FakeTimers;
  wire: Wire;
  /** The address of every request, in order. */
  urls: string[];
  outcomes: { session: SessionSyncRef; outcome: UploadOutcome }[];
  /** The binding of each project path; a project that is absent is not connected. */
  bindings: Map<string, SessionSyncBinding>;
  env: Record<string, string | undefined>;
};

const rigs: Rig[] = [];
const workspaces: Workspace[] = [];

function space(): Workspace {
  const ws = workspace("keryx-sender-");
  workspaces.push(ws);
  return ws;
}

/** A sender of a process that works in `ws.cwd`, with that checkout bound in `mode`. */
function rig(w: SyncWorld, ws: Workspace, mode: SessionSyncBinding["mode"] | undefined, overrides: SessionSyncSenderOptions = {}): Rig {
  const timers = new FakeTimers();
  const wire = syncWire(w.h);
  const outcomes: Rig["outcomes"] = [];
  const urls: string[] = [];
  const bindings = new Map<string, SessionSyncBinding>();
  if (mode !== undefined) bindings.set(ws.cwd, w.binding(mode));
  const env = w.env();
  const sender = startSessionSyncSender({
    dataDir: ws.dataDir,
    env,
    fetch: (input, init) => {
      urls.push(input);
      return wire.fetch(input, init);
    },
    now: () => new Date(w.h.now()),
    random: () => 0,
    resendWait: async () => {},
    timers,
    projectPaths: [ws.cwd],
    resolveBinding: async (projectPath) => bindings.get(projectPath),
    collectGitState: async () => undefined,
    machineLabel: "fixture-laptop",
    onOutcome: (session, outcome) => { outcomes.push({ session, outcome }); },
    ...overrides,
  });
  const made: Rig = { sender, timers, wire, urls, outcomes, bindings, env };
  rigs.push(made);
  return made;
}

function emit(local: LocalSession, type: SessionSyncSignalType = "turn-completed", interactive = true): void {
  const returned: unknown = emitSessionSyncSignal({ type, handle: local.handle(), surface: "shell-readline", interactive });
  expect(returned).toBeUndefined();
}

/** Fires the drain timers that are pending (never a flush deadline), then waits for the sender to be idle. */
async function drain(r: Rig): Promise<void> {
  await r.sender.flush(FLUSH_MS);
  r.timers.fire((timer) => timer.delayMs !== FLUSH_MS);
  await r.sender.flush(FLUSH_MS);
}

/** Lets everything that is ready to run, run: several turns of the event loop. */
async function idle(turnCount = 50): Promise<void> {
  for (let turn = 0; turn < turnCount; turn += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });
}

const entryOf = (ws: Workspace, local: LocalSession) => readOutboxEntry(local.dir, ws.dataDir);
const queued = (ws: Workspace): string[] => listOutboxEntries(ws.dataDir).entries.map((entry) => entry.sessionId);
const isoAfter = (w: SyncWorld, delayMs: number): string => new Date(w.h.now() + delayMs).toISOString();
const refOf = (local: LocalSession): SessionSyncRef => ({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath });
/** The file of a session's outbox entry: beside its lock, under the same name. */
const entryFileOf = (ws: Workspace, local: LocalSession): string => outboxLockPath(local.dir, ws.dataDir).replace(/\.lock$/, ".json");
/** What `keryx sessions sync` passes to `syncSession`. */
const commandDeps = (w: SyncWorld, ws: Workspace, r: Rig) =>
  sessionSyncUploadDeps({ dataDir: ws.dataDir, env: r.env, fetch: r.wire.fetch, now: () => new Date(w.h.now()), random: () => 0, resendWait: async () => {}, collectGitState: async () => undefined });

/** The trusted binding copies, where `keryx hub connect` writes them: one file per connected directory. */
function bindingStore(ws: Workspace, w: SyncWorld): { cacheRoot: string; bind(cwd: string, sessionSync: unknown): void; write(cwd: string, text: string): void } {
  const cacheRoot = path.join(ws.root, "hub-cache");
  mkdirSync(path.join(cacheRoot, "bindings"), { recursive: true });
  const write = (cwd: string, text: string): void => {
    writeFileSync(path.join(cacheRoot, "bindings", `${createHash("sha256").update(path.resolve(cwd)).digest("hex")}.json`), text);
  };
  return {
    cacheRoot, write,
    bind: (cwd, sessionSync) => {
      write(cwd, JSON.stringify({ url: origin, projectId: w.projectId, checkoutId: "checkout-1", tokenEnv: FIXTURE_TOKEN_ENV, ...(sessionSync !== undefined ? { sessionSync } : {}) }));
    },
  };
}

beforeAll(() => setEntropyBackendEnabledForTests(true));
afterAll(() => resetEntropyGateForTests());
afterEach(() => {
  for (const made of rigs.splice(0)) {
    made.sender.stop();
    // Every timer the sender made, drain or deadline, was unreferenced exactly once: none keeps a process alive.
    expect(made.timers.created.length).toBeGreaterThan(0);
    expect(made.timers.created.filter((timer) => timer.unrefs !== 1)).toEqual([]);
    // A stopped sender holds no timer.
    expect(made.timers.pending()).toEqual([]);
  }
  for (const ws of workspaces.splice(0)) ws.cleanup();
});

describe("which signals are recorded and sent", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sender-modes-"); });
  afterAll(() => w?.h.close());

  test("off, an unrecognised mode value and a checkout with no binding: no entry and no request for either signal (AC1)", async () => {
    const ws = space();
    const cacheRoot = path.join(ws.root, "hub-cache");
    mkdirSync(path.join(cacheRoot, "bindings"), { recursive: true });
    /** The trusted binding copy, where `keryx hub connect` writes it for this directory. */
    const bind = (cwd: string, sessionSync: unknown): void => {
      const name = `${createHash("sha256").update(path.resolve(cwd)).digest("hex")}.json`;
      writeFileSync(path.join(cacheRoot, "bindings", name), JSON.stringify({
        url: origin, projectId: w.projectId, checkoutId: "checkout-1", tokenEnv: FIXTURE_TOKEN_ENV, ...(sessionSync !== undefined ? { sessionSync } : {}),
      }));
    };
    const checkouts = { unbound: ws.checkout("unbound"), absent: ws.checkout("absent"), off: ws.checkout("off"), bad: ws.checkout("bad"), auto: ws.checkout("auto") };
    bind(checkouts.absent, undefined);
    bind(checkouts.off, "off");
    bind(checkouts.bad, "always");
    bind(checkouts.auto, "auto");
    const r = rig(w, ws, undefined, { resolveBinding: hubBindingResolver({ cacheRoot }) });

    for (const cwd of [checkouts.unbound, checkouts.absent, checkouts.off, checkouts.bad]) {
      const local = ws.session({ cwd });
      local.write(turns(2));
      emit(local, "turn-completed");
      emit(local, "session-finalized");
      await drain(r);
      expect(queued(ws)).toEqual([]);
      expect(r.wire.log).toEqual([]);
      expect(readSessionSyncState(local.dir)).toBeUndefined();
    }

    // The same fixture with the mode `auto` is recorded and sent, so the silence above is the mode's doing.
    const local = ws.session({ cwd: checkouts.auto });
    local.write(turns(2));
    emit(local, "turn-completed");
    emit(local, "session-finalized");
    await r.sender.flush(FLUSH_MS);
    expect(queued(ws)).toEqual([]);
    await expectHubEqualsLocal(w, local);
  });

  test("auto: the turn is recorded without a request, the drain timer sends it, and the Hub holds the history (AC3)", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const local = ws.session();
    local.write(turns(4));

    emit(local);
    await until(() => entryOf(ws, local) !== undefined, "the turn to be recorded");
    expect(entryOf(ws, local)).toMatchObject({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath, status: "pending", attempts: 0 });
    expect(r.wire.log).toEqual([]);
    expect(r.timers.pending().map((timer) => timer.delayMs)).toContain(DRAIN_DELAY_MS);

    r.timers.fire((timer) => timer.delayMs === DRAIN_DELAY_MS);
    await until(() => entryOf(ws, local) === undefined, "the drain to send the session");
    await expectHubEqualsLocal(w, local);
    await r.sender.flush(FLUSH_MS);
    expect(r.outcomes).toHaveLength(1);
    expect(r.outcomes[0]).toMatchObject({ session: { sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, outcome: { kind: "synced", mode: "append", linesSent: 4 } });

    // A later turn and the finalizer after it: one upload of the tail.
    local.write(turns(7));
    emit(local);
    emit(local, "session-finalized");
    await drain(r);
    expect(queued(ws)).toEqual([]);
    expect(r.wire.sent("append")).toHaveLength(2);
    expect((await hubLines(w, readSessionSyncState(local.dir)!.hubSessionId)).lines).toHaveLength(7);
    await expectHubEqualsLocal(w, local);
  });

  test("manual: the turn is recorded and nothing is sent until the command path runs (AC9)", async () => {
    const ws = space();
    const r = rig(w, ws, "manual");
    const local = ws.session();
    local.write(turns(3));

    emit(local);
    emit(local, "session-finalized");
    await drain(r);
    await drain(r);
    expect(entryOf(ws, local)).toMatchObject({ status: "pending", attempts: 0 });
    expect(r.wire.log).toEqual([]);
    expect(readSessionSyncState(local.dir)).toBeUndefined();

    // What `keryx sessions sync` calls.
    const attempt = await syncSession(commandDeps(w, ws, r), w.binding("manual"), refOf(local));
    expect(attempt).toMatchObject({ outcome: { kind: "synced", linesSent: 3 }, requeued: false });
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);
  });

  test("unattended and external-agent signals write no entry, and an entry that names such a session is dropped unsent (AC10)", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const unattended = ws.session();
    unattended.write(turns(2));
    const external = ws.session({ provider: "acp:fixture-agent" });
    external.write(turns(2));

    emit(unattended, "turn-completed", false);
    emit(unattended, "session-finalized", false);
    emit(external, "turn-completed", true);
    emit(external, "session-finalized", true);
    await drain(r);
    expect(queued(ws)).toEqual([]);
    expect(r.wire.log).toEqual([]);

    // The run kind is read again from the summary at send time: an entry is only an identifier.
    const marked = ws.session();
    marked.write(turns(2));
    patchSummary(marked.dir, { runMode: "unattended" });
    for (const local of [marked, external]) enqueueOutboxEntry({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, ws.dataDir);
    expect(queued(ws)).toHaveLength(2);
    await drain(r);
    expect(queued(ws)).toEqual([]);
    expect(r.wire.log).toEqual([]);
    expect(r.outcomes).toEqual([]);
  });

  test("a session nothing shows to be interactive is refused by id and nothing is requested; after an interactive turn it is sent (AC10)", async () => {
    const ws = space();
    const r = rig(w, ws, "manual");
    const deps = commandDeps(w, ws, r);
    // A one-shot or piped run leaves exactly this: a summary that states no run mode, no entry, no sync state.
    const local = ws.session();
    local.write(turns(3));
    expect(storedSessionRunKind(local.dir)).toBe("interactive");
    emit(local, "turn-completed", false);
    emit(local, "session-finalized", false);
    await drain(r);

    for (const mode of ["manual", "auto"] as const) {
      const attempt = await syncSession(deps, w.binding(mode), refOf(local), { retryStopped: true });
      expect(attempt).toEqual({
        outcome: {
          kind: "refused",
          runKind: "unconfirmed",
          message:
            "This session has no interactive turn on record. Only a session with an interactive turn recorded while this checkout's sync mode " +
            "was `manual` or `auto` is sent; completing a turn in it in `keryx shell` records one.",
        },
        requeued: false,
      });
    }
    expect(r.wire.log).toEqual([]);
    expect(queued(ws)).toEqual([]);
    expect(readSessionSyncState(local.dir)).toBeUndefined();
    expect(await hubSessionIds(w)).not.toContain(local.id);

    // A person completes a turn in it: the signal's entry is the evidence, and the same call sends it.
    emit(local);
    await drain(r);
    expect(entryOf(ws, local)).toMatchObject({ status: "pending" });
    expect(r.wire.log).toEqual([]);
    expect(await syncSession(deps, w.binding("manual"), refOf(local))).toMatchObject({ outcome: { kind: "synced", linesSent: 3 }, requeued: false });
    await expectHubEqualsLocal(w, local);

    // Sent once, it has a sync state: a later call by id needs no new entry.
    expect(entryOf(ws, local)).toBeUndefined();
    local.write(turns(5));
    expect(await syncSession(deps, w.binding("manual"), refOf(local))).toMatchObject({ outcome: { kind: "synced", linesSent: 2 } });
    await expectHubEqualsLocal(w, local);

    // A summary that states the run mode is evidence by itself.
    const stated = ws.session();
    stated.write(turns(2));
    patchSummary(stated.dir, { runMode: "interactive" });
    expect(await syncSession(deps, w.binding("manual"), refOf(stated))).toMatchObject({ outcome: { kind: "synced", linesSent: 2 } });
  });

  test("a queued turn and a dropped entry are told to the record observer, in manual mode too, before any upload", async () => {
    const ws = space();
    const recorded: { id: string; state: string; requests: number }[] = [];
    const r: Rig = rig(w, ws, "manual", {
      onRecorded: (session) => {
        recorded.push({ id: session.sessionId, state: sessionSyncStatus(session.sessionDir, { dataDir: ws.dataDir }).state, requests: r.wire.log.length });
        throw new Error("an observer that fails");
      },
    });
    const local = ws.session();
    local.write(turns(2));

    // Manual: nothing is sent, and the observer still hears that the session is pending.
    emit(local);
    await drain(r);
    expect(recorded).toEqual([{ id: local.id, state: "pending", requests: 0 }]);
    expect(r.wire.log).toEqual([]);
    expect(r.outcomes).toEqual([]);

    // Auto: told when the turn is queued, before the upload; the upload's own outcome follows on the other observer.
    r.bindings.set(ws.cwd, w.binding("auto"));
    emit(local);
    await drain(r);
    expect(recorded.slice(1)).toEqual([{ id: local.id, state: "pending", requests: 0 }]);
    expect(r.outcomes.map(({ outcome }) => outcome.kind)).toEqual(["synced"]);

    // Off records nothing, so there is nothing to tell.
    r.bindings.set(ws.cwd, w.binding("off"));
    local.write(turns(4));
    emit(local);
    await drain(r);
    expect(recorded).toHaveLength(2);

    // An entry left from before the checkout was turned off, and one of a checkout that is not connected any more:
    // the drain drops each and says so, and the session no longer shows as pending.
    enqueueOutboxEntry(refOf(local), ws.dataDir);
    await drain(r);
    expect(recorded.slice(2)).toEqual([{ id: local.id, state: "synced", requests: r.wire.log.length }]);
    r.bindings.delete(ws.cwd);
    const never = ws.session();
    never.write(turns(2));
    enqueueOutboxEntry(refOf(never), ws.dataDir);
    await drain(r);
    expect(recorded.slice(3)).toEqual([{ id: never.id, state: "none", requests: r.wire.log.length }]);
    expect(queued(ws)).toEqual([]);
  });

  test("an emit returns at once while a request never answers, and a failing listener task does not escape", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    r.wire.faults.push({ when: () => true, kind: "hold", times: 100 });
    const local = ws.session();
    local.write(turns(2));
    emit(local);
    await until(() => entryOf(ws, local) !== undefined, "the turn to be recorded");
    r.timers.fire();
    await until(() => r.wire.log.length === 1, "the upload to be waiting for the Hub");

    // The Hub has not answered and never will; the next turn's emit returns and is recorded all the same.
    const before = entryOf(ws, local)!.revision;
    local.write(turns(4));
    emit(local);
    expect(r.wire.log).toHaveLength(1);
    await until(() => entryOf(ws, local)?.revision !== before, "the second turn to be recorded");
    expect(r.wire.log).toHaveLength(1);
    expect(r.wire.log[0]!.signal?.aborted).toBe(false);
    r.sender.stop();
    expect(r.wire.log[0]!.signal?.aborted).toBe(true);
    await until(() => !existsSync(sessionSyncLockPath(local.dir, ws.dataDir)), "the abandoned upload to end");
    // A request the sender abandoned itself is not counted as a failed attempt and is not reported.
    expect(entryOf(ws, local)).toMatchObject({ status: "pending", attempts: 0 });
    expect(r.outcomes).toEqual([]);
    // A stopped sender has unsubscribed: a later turn is not recorded by it and a flush returns at once.
    // The uploader's own retries of the abandoned request were refused before they left: none reached the Hub.
    expect(r.wire.log.every((exchange) => exchange.signal?.aborted === true && exchange.status === undefined)).toBe(true);
    const stoppedAt = entryOf(ws, local)!.revision;
    const requests = r.wire.log.length;
    emit(local);
    await idle();
    await r.sender.flush(FLUSH_MS);
    expect(entryOf(ws, local)!.revision).toBe(stoppedAt);
    expect(r.wire.log).toHaveLength(requests);

    // A data directory that cannot be written, and a resolver that throws: the emit still returns and the flush still resolves.
    const blocker = path.join(ws.root, "not-a-directory");
    writeFileSync(blocker, "");
    const asked = { broken: 0, throwing: 0 };
    const queuedBy: string[] = [];
    const broken = rig(w, ws, "auto", {
      dataDir: blocker,
      resolveBinding: async () => { asked.broken += 1; return w.binding("auto"); },
      onRecorded: () => { queuedBy.push("broken"); },
    });
    const throwing = rig(w, ws, "auto", {
      resolveBinding: () => { asked.throwing += 1; throw new Error("the binding store is on fire"); },
      onRecorded: () => { queuedBy.push("throwing"); },
    });
    const escaped: unknown[] = [];
    const onRejection = (reason: unknown): void => { escaped.push(reason); };
    process.on("unhandledRejection", onRejection);
    try {
      emit(local);
      emit(local, "session-finalized");
      // Nobody awaits the listener's work here: a rejection of it would be unhandled.
      await idle();
      expect(escaped).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
    await broken.sender.flush(FLUSH_MS);
    await throwing.sender.flush(FLUSH_MS);
    // Both senders heard both signals and got as far as the step that fails: the binding was asked for each,
    // and neither reached the point after a written entry.
    expect(asked.broken).toBeGreaterThanOrEqual(2);
    expect(asked.throwing).toBeGreaterThanOrEqual(2);
    expect(queuedBy).toEqual([]);
    expect(readFileSync(blocker, "utf8")).toBe("");
    expect(broken.wire.log).toEqual([]);
    expect(throwing.wire.log).toEqual([]);
  });
});

describe("failures, backoff and recovery", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sender-failures-"); });
  afterAll(() => w?.h.close());

  test("Hub unreachable: the entry stays, attempts and the next attempt time grow by the backoff, retrying becomes failing at the bound, and once the Hub answers the history arrives without a duplicate (AC3, AC14)", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const local = ws.session();
    local.write(turns(4));
    // Four drains never reach the Hub (three sends each). The fifth reaches it, and every reply to its append is lost.
    r.wire.faults.push({ when: () => true, kind: "before", times: 12, message: `could not send Authorization: Bearer ${w.token.value}` });
    r.wire.faults.push({ when: (exchange) => exchange.route === "append", kind: "after", times: 3 });

    emit(local);
    await drain(r);
    expect(entryOf(ws, local)).toMatchObject({ status: "retrying", attempts: 1, nextAttemptAt: isoAfter(w, 5_000), lastError: { code: "transport" } });
    expect(r.wire.log).toHaveLength(3);
    expect(r.timers.pending().map((timer) => timer.delayMs)).toEqual([5_000]);

    // A turn during the backoff refreshes the entry and does not bring the next attempt forward.
    const waiting = entryOf(ws, local)!;
    emit(local);
    await drain(r);
    expect(r.wire.log).toHaveLength(3);
    expect(entryOf(ws, local)).toMatchObject({ status: "retrying", attempts: 1, nextAttemptAt: waiting.nextAttemptAt! });
    expect(entryOf(ws, local)!.revision).not.toBe(waiting.revision);

    let delayMs = 5_000;
    for (let attempts = 2; attempts < OUTBOX_MAX_ATTEMPTS; attempts += 1) {
      w.h.advance(delayMs);
      delayMs *= 2;
      await drain(r);
      expect(entryOf(ws, local)).toMatchObject({ status: "retrying", attempts, nextAttemptAt: isoAfter(w, delayMs) });
      expect(r.wire.log).toHaveLength(3 * attempts);
    }

    // The bound: failing, with the last error, still queued, retried at the capped interval.
    w.h.advance(delayMs);
    await drain(r);
    const failing = entryOf(ws, local)!;
    expect(failing).toMatchObject({ status: "failing", attempts: OUTBOX_MAX_ATTEMPTS, nextAttemptAt: isoAfter(w, OUTBOX_BACKOFF_CAP_MS), lastError: { code: "transport" } });
    expect(r.wire.sent("append").map((exchange) => exchange.status)).toEqual([200, 200, 200]);
    expect(r.timers.pending().map((timer) => timer.delayMs)).toEqual([OUTBOX_BACKOFF_CAP_MS]);
    expect(r.outcomes.map(({ outcome }) => outcome.kind)).toEqual(["failed", "failed", "failed", "failed", "failed"]);

    // AC13/AC14: the outbox holds identifiers, counters and the last error; no token and no history text.
    const stored = ws.syncFilesText();
    expect(stored).toContain(local.id);
    expect(stored).not.toContain(w.token.value);
    expect(stored).not.toContain("turn 0");
    expect(JSON.stringify(r.outcomes)).not.toContain(w.token.value);

    // Not before the capped interval has passed.
    const requests = r.wire.log.length;
    w.h.advance(OUTBOX_BACKOFF_CAP_MS - 1);
    await drain(r);
    expect(r.wire.log).toHaveLength(requests);

    // The Hub answers again. It already holds the four lines whose receipts were lost; none is added twice.
    w.h.advance(1);
    await drain(r);
    expect(entryOf(ws, local)).toBeUndefined();
    expect(r.outcomes.at(-1)!.outcome).toMatchObject({ kind: "synced", seq: 4 });
    expect((await hubLines(w, readSessionSyncState(local.dir)!.hubSessionId)).lines).toHaveLength(4);
    await expectHubEqualsLocal(w, local);
  });

  test("a refusal a retry repeats and a session that cannot be read are failing at once, and stay queued", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const unknown = ws.session();
    unknown.write(turns(2));
    // The sync state names a Hub session the Hub does not know.
    writeSessionSyncState(unknown.dir, { hubUrl: origin, hubProjectId: w.projectId, hubSessionId: randomUUID(), generation: 0, seq: 0, contextVersion: 0, prefixDigest: "e".repeat(64) });
    const damaged = ws.session();
    damaged.write(turns(2));
    writeSummaryText(damaged.dir, "{ not json");

    emit(unknown);
    enqueueOutboxEntry({ sessionId: damaged.id, sessionDir: damaged.dir, projectPath: damaged.projectPath }, ws.dataDir);
    await drain(r);
    expect(entryOf(ws, unknown)).toMatchObject({ status: "failing", attempts: 1, nextAttemptAt: isoAfter(w, OUTBOX_BACKOFF_CAP_MS), lastError: { code: "not-found" } });
    expect(entryOf(ws, damaged)).toMatchObject({ status: "failing", attempts: 1, nextAttemptAt: isoAfter(w, OUTBOX_BACKOFF_CAP_MS), lastError: { code: "unreadable" } });
    // Nothing of the session whose summary could not be read was sent: every request belongs to the other one.
    expect(r.wire.mutations().map((exchange) => exchange.route)).toEqual(["replace"]);
    expect(r.wire.log.filter((exchange) => exchange.route === "settings")).toHaveLength(1);
  });

  test("blocked reasons keep the entry, name the reason, and clear once the cause is gone (AC9, AC13)", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const local = ws.session();
    local.write(turns(3));
    const setProject = async (enabled: boolean): Promise<void> => {
      expect((await w.h.call(projectSessionSyncSettingsPath(w.projectId), "POST", w.operator, { enabled })).status).toBe(200);
    };
    const blockedBy = async (reason: string): Promise<void> => {
      await drain(r);
      expect(entryOf(ws, local)).toMatchObject({ status: "blocked", attempts: 0, nextAttemptAt: isoAfter(w, OUTBOX_BACKOFF_CAP_MS), lastError: { code: reason } });
      expect(r.outcomes.at(-1)!.outcome).toMatchObject({ kind: "blocked", reason });
      // A stop record would read as "stopped" here, whether or not the session has a sync state yet.
      expect(sessionSyncStatus(local.dir, { dataDir: ws.dataDir }).state).toBe("blocked");
      w.h.advance(OUTBOX_BACKOFF_CAP_MS);
    };

    // The variable the binding names is not set: nothing is requested.
    delete r.env[FIXTURE_TOKEN_ENV];
    emit(local);
    await blockedBy("token-missing");
    expect(r.wire.log).toEqual([]);

    // A shared credential cannot own a session: no session data leaves the machine.
    r.env[FIXTURE_TOKEN_ENV] = w.h.config.operatorToken;
    await blockedBy("personal-identity-required");
    expect(r.wire.mutations()).toEqual([]);

    // Disabled by the administrator for the project: the reason says which side.
    r.env[FIXTURE_TOKEN_ENV] = w.token.value;
    await setProject(false);
    try {
      await blockedBy("sync-disabled-project");
      expect(r.wire.mutations()).toEqual([]);
    } finally {
      await setProject(true);
    }

    await drain(r);
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);
    expect(ws.syncFilesText()).not.toContain(w.token.value);
    expect(ws.syncFilesText()).not.toContain(w.h.config.operatorToken);
  });

  test("deleted on the Hub: the upload is refused, the entry is removed, later signals write none and nothing is created again (AC7)", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const local = ws.session();
    local.write(turns(3));
    emit(local);
    await drain(r);
    await expectHubEqualsLocal(w, local);
    const hubSessionId = readSessionSyncState(local.dir)!.hubSessionId;
    expect((await w.h.call(syncedSessionPath(w.projectId, hubSessionId), "DELETE", bearer(w.token.value))).status).toBe(200);
    const listedAfterDelete = await hubSessionIds(w);
    expect(listedAfterDelete).not.toContain(hubSessionId);

    local.write(turns(5));
    emit(local);
    await drain(r);
    expect(r.outcomes.at(-1)!.outcome).toMatchObject({ kind: "stopped", code: "session-deleted" });
    expect(readSessionSyncState(local.dir)).toMatchObject({ hubSessionId, stopped: { code: "session-deleted" } });
    expect(entryOf(ws, local)).toBeUndefined();
    expect(r.wire.log.at(-1)).toMatchObject({ route: "append", status: 410 });

    // Later turns and the finalizer: no entry, no request.
    const requests = r.wire.log.length;
    local.write(turns(7));
    emit(local);
    emit(local, "session-finalized");
    await drain(r);
    await drain(r);
    expect(queued(ws)).toEqual([]);
    expect(r.wire.log).toHaveLength(requests);
    expect(await hubSessionIds(w)).toEqual(listedAfterDelete);

    // In manual mode no drain would clear an entry, so its absence is the signal's doing: a stopped session is not queued.
    r.bindings.set(ws.cwd, w.binding("manual"));
    emit(local);
    emit(local, "session-finalized");
    await drain(r);
    expect(queued(ws)).toEqual([]);
    // The same signal for a session that is not stopped is queued, so the fixture can tell the difference.
    const other = ws.session();
    other.write(turns(2));
    emit(other);
    await drain(r);
    expect(queued(ws)).toEqual([other.id]);
    expect(r.wire.log).toHaveLength(requests);
  });
});

describe("the drain", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sender-drain-"); });
  afterAll(() => w?.h.close());

  test("a new sender on the same data directory sends the entry an earlier process left (AC14)", async () => {
    const ws = space();
    const first = rig(w, ws, "auto");
    const local = ws.session();
    local.write(turns(3));
    emit(local);
    await until(() => entryOf(ws, local) !== undefined, "the turn to be recorded");
    // The process ends before its drain ran.
    first.sender.stop();
    expect(first.wire.log).toEqual([]);

    const second = rig(w, ws, "auto");
    expect(second.timers.pending().map((timer) => timer.delayMs)).toEqual([START_DELAY_MS]);
    second.timers.fire();
    await until(() => entryOf(ws, local) === undefined, "the restarted sender to send the session");
    await expectHubEqualsLocal(w, local);
  });

  test("an entry refreshed during its upload is uploaded again in the same drain, not removed", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const local = ws.session();
    local.write(turns(3));
    let refreshed = false;
    r.wire.hooks.push(async (exchange) => {
      if (exchange.route !== "append" || refreshed) return;
      refreshed = true;
      // A turn completes while the first upload is on the wire.
      const before = entryOf(ws, local)!.revision;
      local.write(turns(5));
      emit(local);
      await until(() => entryOf(ws, local)?.revision !== before, "the turn during the upload to be recorded");
    });

    emit(local);
    await until(() => entryOf(ws, local) !== undefined, "the turn to be recorded");
    r.timers.fire();
    await until(() => entryOf(ws, local) === undefined, "both uploads to finish");
    expect(r.wire.sent("append").map((exchange) => (exchange.body!.lines as unknown[]).length)).toEqual([3, 2]);
    await expectHubEqualsLocal(w, local);
    await r.sender.flush(FLUSH_MS);
    // One outcome for the session: what the two rounds sent together.
    expect(r.outcomes.map(({ outcome }) => outcome)).toMatchObject([{ kind: "synced", mode: "append", linesSent: 5, seq: 5 }]);
  });

  test("one drain at a time, sessions one after another, and a drain asked for meanwhile runs once after it", async () => {
    const ws = space();
    const r = rig(w, ws, "auto", { onOutcome: () => { throw new Error("an observer that fails"); } });
    const first = ws.session();
    const second = ws.session();
    const late = ws.session();
    for (const local of [first, second, late]) local.write(turns(2));
    let asked = false;
    r.wire.hooks.push(async (exchange) => {
      if (exchange.route !== "append" || asked) return;
      asked = true;
      // While the first drain is uploading: a third session is queued and a drain timer fires. Its entry is
      // older than the one in flight, so a second drain, if one could start, would reach it first and send it.
      emit(late);
      await until(() => r.timers.pending().length === 1, "the late turn to ask for a drain");
      enqueueOutboxEntry({ sessionId: late.id, sessionDir: late.dir, projectPath: late.projectPath }, ws.dataDir, () => isoAfter(w, -60_000));
      expect(listOutboxEntries(ws.dataDir).entries[0]!.sessionId).toBe(late.id);
      expect(r.timers.fire()).toBe(1);
      // The upload in flight stays on the wire while everything else that is ready runs.
      const requests = r.wire.log.length;
      await idle();
      expect(r.wire.log).toHaveLength(requests);
    });

    emit(first);
    emit(second);
    await until(() => queued(ws).length === 2, "both turns to be recorded");
    r.timers.fire();
    // No timer is fired from here on: the third session is sent by the drain that was asked for meanwhile.
    await until(() => queued(ws).length === 0, "all three sessions to be sent");
    expect(r.wire.maxInFlight()).toBe(1);
    expect(r.wire.mutations().map((exchange) => exchange.route)).toEqual(["synced-sessions", "append", "synced-sessions", "append", "synced-sessions", "append"]);
    for (const local of [first, second, late]) await expectHubEqualsLocal(w, local);
  });

  test("flush returns at its deadline while a request never answers and does not halt the sender: the upload ends once the Hub answers and a later turn is still sent", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    // The Hub does not answer until the test lets it.
    let release: () => void = () => {};
    const answered = new Promise<void>((resolve) => { release = resolve; });
    r.wire.hooks.push(() => answered);
    const local = ws.session();
    local.write(turns(2));

    // The signals come just before the exit: nothing awaited them, and the flush still finds them.
    emit(local);
    emit(local, "session-finalized");
    let settled = false;
    const flushed = r.sender.flush(3_000).then(() => { settled = true; });
    await until(() => r.wire.log.length === 1, "the flush to start the upload");
    expect(entryOf(ws, local)).toMatchObject({ status: "pending" });
    await idle();
    expect(settled).toBe(false);
    const deadline = r.timers.pending().filter((timer) => timer.delayMs === 3_000);
    expect(deadline).toHaveLength(1);
    expect(deadline[0]!.unrefs).toBe(1);

    // The deadline: the flush returns. The request is not abandoned; the silence is counted as one failed attempt.
    r.timers.fire((timer) => timer.delayMs === 3_000);
    await flushed;
    expect(r.wire.log).toHaveLength(1);
    expect(r.wire.log[0]!.signal?.aborted).toBe(false);
    const counted = entryOf(ws, local)!;
    expect(counted).toMatchObject({ status: "retrying", attempts: 1, nextAttemptAt: isoAfter(w, 5_000), lastError: { code: "transport" } });
    expect(r.outcomes).toEqual([]);

    // A second flush while the Hub is still silent returns at its own deadline too.
    const again = r.sender.flush(3_000);
    await until(() => r.timers.pending().some((timer) => timer.delayMs === 3_000), "the second flush to wait");
    r.timers.fire((timer) => timer.delayMs === 3_000);
    await again;
    expect(r.wire.log).toHaveLength(1);
    // The same unanswered upload is one attempt, however many flushes waited for it.
    expect(entryOf(ws, local)).toEqual(counted);

    // The Hub answers: the upload that was in flight ends, and the sender goes on working.
    release();
    await drain(r);
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);
    expect(r.outcomes.map(({ outcome }) => outcome.kind)).toEqual(["synced"]);

    // A signal after the missed deadline is recorded and uploaded like any other.
    const later = ws.session();
    later.write(turns(3));
    emit(later);
    await until(() => entryOf(ws, later) !== undefined, "the later turn to be recorded");
    r.timers.fire((timer) => timer.delayMs === DRAIN_DELAY_MS);
    await until(() => entryOf(ws, later) === undefined, "the later turn to be sent");
    await expectHubEqualsLocal(w, later);
  });

  test("at drain time entries of a checkout that is off or not connected any more are removed; a binding that cannot be read and a manual checkout keep theirs", async () => {
    const ws = space();
    const store = bindingStore(ws, w);
    const checkouts = { off: ws.checkout("off"), gone: ws.checkout("gone"), broken: ws.checkout("broken"), manual: ws.checkout("manual"), auto: ws.checkout("auto") };
    // Every checkout was syncing when its turn was queued.
    const sessions = Object.fromEntries(Object.entries(checkouts).map(([name, cwd]) => {
      const local = ws.session({ cwd });
      local.write(turns(2));
      enqueueOutboxEntry({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, ws.dataDir);
      return [name, local];
    })) as Record<keyof typeof checkouts, LocalSession>;
    expect(queued(ws)).toHaveLength(5);
    // Since then: one was turned off, one was never connected (or disconnected), one binding file is damaged.
    store.bind(checkouts.off, "off");
    store.write(checkouts.broken, "{ not json");
    store.bind(checkouts.manual, "manual");
    store.bind(checkouts.auto, "auto");

    // The process works in all five.
    const r = rig(w, ws, undefined, { projectPaths: Object.values(checkouts), resolveBinding: hubBindingResolver({ cacheRoot: store.cacheRoot }) });
    await drain(r);

    expect(queued(ws).sort()).toEqual([sessions.broken.id, sessions.manual.id].sort());
    // Off means nothing is pending and nothing is shown as pending.
    expect(sessionSyncStatus(sessions.off.dir, { dataDir: ws.dataDir })).toEqual({ state: "none" });
    expect(sessionSyncStatus(sessions.gone.dir, { dataDir: ws.dataDir })).toEqual({ state: "none" });
    expect(entryOf(ws, sessions.broken)).toMatchObject({ status: "pending", attempts: 0 });
    expect(entryOf(ws, sessions.manual)).toMatchObject({ status: "pending", attempts: 0 });
    // Only the auto checkout's session went to the Hub.
    await expectHubEqualsLocal(w, sessions.auto);
    expect(r.wire.sent("synced-sessions")).toHaveLength(1);
    for (const name of ["off", "gone", "broken", "manual"] as const) expect(readSessionSyncState(sessions[name].dir)).toBeUndefined();

    // The damaged binding is repaired: the entry that was kept is sent.
    store.bind(checkouts.broken, "auto");
    await drain(r);
    expect(queued(ws)).toEqual([sessions.manual.id]);
    await expectHubEqualsLocal(w, sessions.broken);
  });

  test("KERYX_SESSION_SYNC=off: the sender is inert, with no subscription, no timer and no file read or written", async () => {
    const ws = space();
    const timers = new FakeTimers();
    const wire = syncWire(w.h);
    let resolved = 0;
    const local = ws.session();
    local.write(turns(2));
    enqueueOutboxEntry({ sessionId: local.id, sessionDir: local.dir, projectPath: local.projectPath }, ws.dataDir);
    const before = entryOf(ws, local);
    const options: SessionSyncSenderOptions = {
      dataDir: ws.dataDir, fetch: wire.fetch, timers, now: () => new Date(w.h.now()), projectPaths: [ws.cwd],
      resolveBinding: async () => { resolved += 1; return w.binding("auto"); },
    };

    const off = startSessionSyncSender({ ...options, env: { ...w.env(), [SESSION_SYNC_SWITCH_ENV]: "off" } });
    emit(local);
    emit(local, "session-finalized");
    await idle();
    await off.flush(FLUSH_MS);
    off.stop();
    expect(timers.created).toEqual([]);
    expect(resolved).toBe(0);
    expect(wire.log).toEqual([]);
    expect(entryOf(ws, local)).toEqual(before);

    // Any other value leaves the client on: the same options without the switch send the entry.
    const on = startSessionSyncSender({ ...options, env: { ...w.env(), [SESSION_SYNC_SWITCH_ENV]: "on" } });
    try {
      await on.flush(FLUSH_MS);
      expect(entryOf(ws, local)).toBeUndefined();
      await expectHubEqualsLocal(w, local);
    } finally {
      on.stop();
    }
  });

  test("the exit flush counts an upload the Hub did not answer as one attempt, stop does not count it again, and the next process finds the entry not due", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    r.wire.faults.push({ when: () => true, kind: "hold", times: 100 });
    const local = ws.session();
    local.write(turns(2));

    emit(local);
    emit(local, "session-finalized");
    const flushed = r.sender.flush(SESSION_SYNC_EXIT_FLUSH_MS);
    await until(() => r.wire.log.length === 1, "the flush to start the upload");
    expect(entryOf(ws, local)).toMatchObject({ status: "pending", attempts: 0 });
    r.timers.fire((timer) => timer.delayMs === SESSION_SYNC_EXIT_FLUSH_MS);
    await flushed;
    const counted = entryOf(ws, local)!;
    expect(counted).toMatchObject({
      status: "retrying", attempts: 1, nextAttemptAt: isoAfter(w, 5_000),
      lastError: { code: "transport", message: "The process ended before the Hub answered." },
    });

    // The process exits: the request it abandons is the one already counted.
    r.sender.stop();
    await until(() => !existsSync(sessionSyncLockPath(local.dir, ws.dataDir)), "the abandoned upload to end");
    await idle();
    expect(entryOf(ws, local)).toEqual(counted);
    expect(r.outcomes).toEqual([]);

    // The next process: the entry is not due, so its start drain makes no request and waits for the backoff.
    const next = rig(w, ws, "auto");
    await drain(next);
    expect(next.wire.log).toEqual([]);
    expect(next.timers.pending().map((timer) => timer.delayMs)).toEqual([5_000]);
    w.h.advance(5_000);
    await drain(next);
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);
  });

  test("a session another process is uploading is not a failed attempt: the entry is untouched and looked at again soon", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const local = ws.session();
    local.write(turns(2));
    emit(local);
    await until(() => entryOf(ws, local) !== undefined, "the turn to be recorded");
    const before = readFileSync(entryFileOf(ws, local), "utf8");
    // Another process holds the session's upload lock.
    const lock = sessionSyncLockPath(local.dir, ws.dataDir);
    mkdirSync(path.dirname(lock), { recursive: true });
    writeFileSync(lock, "another-process");

    for (let pass = 0; pass < OUTBOX_MAX_ATTEMPTS + 1; pass += 1) await drain(r);
    expect(readFileSync(entryFileOf(ws, local), "utf8")).toBe(before);
    expect(r.wire.log).toEqual([]);
    expect(r.outcomes.at(-1)!.outcome).toMatchObject({ kind: "failed", code: "busy" });
    expect(r.timers.pending().map((timer) => timer.delayMs)).toEqual([15_000]);

    // The other process is done: the next look sends what is left.
    rmSync(lock);
    await drain(r);
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);
  });

  test("a session with an open turn is not uploaded: the entry is untouched, nothing is sent, and it is looked at again soon", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const local = ws.session();
    local.write(turns(2));
    emit(local);
    await until(() => entryOf(ws, local) !== undefined, "the turn to be recorded");
    const before = readFileSync(entryFileOf(ws, local), "utf8");
    // A shell (this process stands for it) has a turn of the session running.
    markSessionTurnOpen(local.dir);
    try {
      for (let pass = 0; pass < OUTBOX_MAX_ATTEMPTS + 1; pass += 1) await drain(r);
      expect(readFileSync(entryFileOf(ws, local), "utf8")).toBe(before);
      expect(r.wire.log).toEqual([]);
      expect(r.outcomes.at(-1)!.outcome).toMatchObject({ kind: "failed", code: "busy" });
      expect(r.timers.pending().map((timer) => timer.delayMs)).toEqual([15_000]);
    } finally {
      clearSessionTurnOpen(local.dir);
    }

    // The turn has settled: the next look sends the session.
    await drain(r);
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);
  });

  test("a session a turn wrote while the sender read it is not uploaded: no later request is sent and the entry is not counted", async () => {
    const ws = space();
    let wrote = false;
    const local = ws.session();
    const r = rig(w, ws, "auto", {
      fetch: (input, init) => {
        r.urls.push(input);
        // A turn of a shell in another process writes the session right after the upload's first request.
        if (!wrote) {
          wrote = true;
          local.write(turns(3));
        }
        return r.wire.fetch(input, init);
      },
    });
    local.write(turns(2));
    emit(local);
    await until(() => entryOf(ws, local) !== undefined, "the turn to be recorded");
    const before = readFileSync(entryFileOf(ws, local), "utf8");

    await r.sender.flush(FLUSH_MS);
    expect(wrote).toBe(true);
    // Only the request made before the write went out.
    expect(r.urls).toHaveLength(1);
    expect(readFileSync(entryFileOf(ws, local), "utf8")).toBe(before);
    expect(r.outcomes.at(-1)!.outcome).toMatchObject({ kind: "failed", code: "busy" });

    // The next look reads the settled files and sends them.
    await drain(r);
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);
  });

  test("a Hub that gives no answer is tried for two sessions in a pass, not once per queued session", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const sessions = [ws.session(), ws.session(), ws.session()];
    for (const local of sessions) {
      local.write(turns(2));
      emit(local);
    }
    await until(() => queued(ws).length === 3, "the turns to be recorded");
    r.wire.faults.push({ when: () => true, kind: "before", times: 6 });

    // One pass over the outbox.
    await r.sender.flush(FLUSH_MS);
    // Two sessions' three sends each: one failure can be the session's own, the second in a row is the Hub's. The
    // third session was not tried and is not counted as failed.
    expect(r.wire.log).toHaveLength(6);
    const entries = sessions.map((local) => entryOf(ws, local)!);
    expect(entries.map((entry) => entry.status).sort()).toEqual(["pending", "retrying", "retrying"]);
    expect(entries.map((entry) => entry.attempts).sort()).toEqual([0, 1, 1]);
    expect(r.outcomes.map(({ outcome }) => outcome.kind)).toEqual(["failed", "failed"]);

    // The Hub answers at the next pass: everything is sent.
    w.h.advance(5_000);
    await drain(r);
    expect(queued(ws)).toEqual([]);
    for (const local of sessions) await expectHubEqualsLocal(w, local);
  });

  test("a next attempt time further ahead than the longest backoff was written by a wrong clock: the entry is due", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const skewed = ws.session();
    const waiting = ws.session();
    for (const local of [skewed, waiting]) {
      local.write(turns(2));
      enqueueOutboxEntry(refOf(local), ws.dataDir);
    }
    recordOutboxFailure(skewed.dir, "retrying", { code: "transport", message: "down", nextAttemptAt: isoAfter(w, 40 * 24 * 60 * 60_000) }, ws.dataDir);
    // The longest backoff itself is honoured.
    recordOutboxFailure(waiting.dir, "failing", { code: "transport", message: "down", nextAttemptAt: isoAfter(w, OUTBOX_BACKOFF_CAP_MS) }, ws.dataDir);

    await drain(r);
    expect(queued(ws)).toEqual([waiting.id]);
    await expectHubEqualsLocal(w, skewed);
    expect(r.timers.pending().map((timer) => timer.delayMs)).toEqual([OUTBOX_BACKOFF_CAP_MS]);
  });
});

describe("one outbox, several checkouts and Hubs", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sender-checkouts-"); });
  afterAll(() => w?.h.close());

  const OTHER_HUB = "https://other-hub.example";

  test("a token is sent only to the Hub it was set for: entries of a checkout on another Hub are left untouched, those of a checkout on the same Hub are drained", async () => {
    const ws = space();
    const checkouts = {
      a: ws.cwd,
      otherHub: ws.checkout("other-hub"),
      otherHubWaiting: ws.checkout("other-hub-waiting"),
      otherVariable: ws.checkout("other-variable"),
      unbound: ws.checkout("unbound"),
      sameHub: ws.checkout("same-hub"),
    };
    const r = rig(w, ws, "auto");
    // Two Hubs whose bindings name the same token variable, as `keryx hub connect` writes it by default.
    r.bindings.set(checkouts.otherHub, { ...w.binding("auto"), url: OTHER_HUB });
    r.bindings.set(checkouts.otherHubWaiting, { ...w.binding("auto"), url: OTHER_HUB });
    // The same Hub under another variable: the token of this environment is not the one that binding names.
    r.bindings.set(checkouts.otherVariable, { ...w.binding("auto"), tokenEnv: "KERYX_FIXTURE_OTHER_TOKEN" });
    r.env.KERYX_FIXTURE_OTHER_TOKEN = w.token.value;
    r.bindings.set(checkouts.sameHub, { ...w.binding("auto"), url: `${w.binding("auto").url}/` });
    const sessions = Object.fromEntries(Object.entries(checkouts).map(([name, cwd]) => {
      const local = ws.session({ cwd });
      local.write(turns(2));
      enqueueOutboxEntry(refOf(local), ws.dataDir);
      return [name, local];
    })) as Record<keyof typeof checkouts, LocalSession>;
    // One foreign entry is in a backoff: its time must not wake this sender either.
    recordOutboxFailure(sessions.otherHubWaiting.dir, "retrying", { code: "transport", message: "down", nextAttemptAt: isoAfter(w, 7_000) }, ws.dataDir);
    const foreign = ["otherHub", "otherHubWaiting", "otherVariable", "unbound"] as const;
    const before = foreign.map((name) => readFileSync(entryFileOf(ws, sessions[name]), "utf8"));

    await drain(r);
    w.h.advance(7_000);
    await drain(r);

    // No request went anywhere but to this process's Hub, and the foreign entries are byte for byte what they were.
    expect(r.urls.length).toBeGreaterThan(0);
    expect(r.urls.filter((url) => !url.startsWith(`${w.binding("auto").url}/`))).toEqual([]);
    expect(foreign.map((name) => readFileSync(entryFileOf(ws, sessions[name]), "utf8"))).toEqual(before);
    expect(r.timers.pending()).toEqual([]);
    for (const name of foreign) expect(readSessionSyncState(sessions[name].dir)).toBeUndefined();
    // Its own checkout and the other checkout of the same Hub and variable were drained.
    expect(queued(ws).sort()).toEqual(foreign.map((name) => sessions[name].id).sort());
    await expectHubEqualsLocal(w, sessions.a);
    await expectHubEqualsLocal(w, sessions.sameHub);
    expect(r.wire.sent("synced-sessions").map((exchange) => exchange.body!.localSessionId).sort()).toEqual([sessions.a.id, sessions.sameHub.id].sort());

    // An interactive turn in one of those checkouts makes it this process's own: its entry is handled like any own entry.
    r.bindings.delete(checkouts.unbound);
    emit(sessions.unbound);
    await drain(r);
    expect(entryOf(ws, sessions.unbound)).toBeUndefined();
    expect(sessionSyncStatus(sessions.unbound.dir, { dataDir: ws.dataDir })).toEqual({ state: "none" });
    expect(r.urls.filter((url) => url.startsWith(OTHER_HUB))).toEqual([]);
  });

  test("a sender that knows no checkout of its own sends nothing until an interactive turn names one", async () => {
    const ws = space();
    const r = rig(w, ws, "auto", { projectPaths: [] });
    const left = ws.session();
    left.write(turns(2));
    enqueueOutboxEntry(refOf(left), ws.dataDir);
    const before = readFileSync(entryFileOf(ws, left), "utf8");

    await drain(r);
    await r.sender.flush(SESSION_SYNC_EXIT_FLUSH_MS);
    expect(r.wire.log).toEqual([]);
    expect(readFileSync(entryFileOf(ws, left), "utf8")).toBe(before);

    // A turn of a session a person drives in that checkout: the checkout is the process's own from then on.
    const local = ws.session();
    local.write(turns(3));
    emit(local);
    await drain(r);
    expect(queued(ws)).toEqual([]);
    await expectHubEqualsLocal(w, local);
    await expectHubEqualsLocal(w, left);
  });
});

describe("syncSession never throws", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sender-never-throws-"); });
  afterAll(() => w?.h.close());

  test("an outbox entry that cannot be removed leaves the refusal and the upload's own outcome as the answer", async () => {
    const ws = space();
    const r = rig(w, ws, "manual");
    const deps = commandDeps(w, ws, r);
    /** Puts a directory with a file in it where the session's entry file belongs: it reads as absent and cannot be unlinked. */
    const obstruct = (local: LocalSession): void => {
      mkdirSync(entryFileOf(ws, local), { recursive: true });
      writeFileSync(path.join(entryFileOf(ws, local), "in-the-way"), "");
    };

    const unattended = ws.session();
    unattended.write(turns(2));
    patchSummary(unattended.dir, { runMode: "unattended" });
    obstruct(unattended);
    expect(await syncSession(deps, w.binding("manual"), refOf(unattended))).toMatchObject({ outcome: { kind: "refused", runKind: "unattended" }, requeued: false });

    const stopped = ws.session();
    stopped.write(turns(2));
    writeSessionSyncState(stopped.dir, { hubUrl: origin, hubProjectId: w.projectId, hubSessionId: randomUUID(), generation: 0, seq: 0, contextVersion: 0, prefixDigest: "e".repeat(64) });
    writeSessionSyncStop(stopped.dir, { code: "session-deleted", message: "deleted on the Hub" });
    obstruct(stopped);
    expect(await syncSession(deps, w.binding("manual"), refOf(stopped))).toMatchObject({ outcome: { kind: "stopped", code: "session-deleted" }, requeued: false });
    expect(r.wire.log).toEqual([]);
    expect(existsSync(path.join(entryFileOf(ws, stopped), "in-the-way"))).toBe(true);
  });
});

describe("what a session and a binding on disk are read as", () => {
  test("the run kind comes from the summary and fails closed", () => {
    const ws = space();
    const local = ws.session();
    expect(storedSessionRunKind(local.dir)).toBe("interactive");
    patchSummary(local.dir, { runMode: "interactive" });
    expect(storedSessionRunKind(local.dir)).toBe("interactive");
    patchSummary(local.dir, { runMode: "unattended" });
    expect(storedSessionRunKind(local.dir)).toBe("unattended");
    patchSummary(local.dir, { runMode: "something-new" });
    expect(storedSessionRunKind(local.dir)).toBe("unattended");
    expect(storedSessionRunKind(ws.session({ provider: "acp:fixture-agent" }).dir)).toBe("external-agent");
    patchSummary(local.dir, { runMode: "interactive", provider: 7 });
    expect(storedSessionRunKind(local.dir)).toBe("unreadable");
    writeSummaryText(local.dir, "[]");
    expect(storedSessionRunKind(local.dir)).toBe("unreadable");
    expect(storedSessionRunKind(path.join(ws.root, "no-such-session"))).toBe("unreadable");
  });

  test("the binding resolver reads the trusted copy of exactly that directory and refuses what it cannot use", async () => {
    const ws = space();
    const cacheRoot = path.join(ws.root, "hub-cache");
    mkdirSync(path.join(cacheRoot, "bindings"), { recursive: true });
    const file = (cwd: string): string => path.join(cacheRoot, "bindings", `${createHash("sha256").update(path.resolve(cwd)).digest("hex")}.json`);
    const base = { url: "https://hub.example", projectId: "project-1", checkoutId: "checkout-1" };
    const resolve = hubBindingResolver({ cacheRoot });

    writeFileSync(file(ws.cwd), JSON.stringify({ ...base, tokenEnv: "FIXTURE_HUB_TOKEN", sessionSync: "manual" }));
    expect(await resolve(ws.cwd)).toEqual({ url: "https://hub.example", projectId: "project-1", tokenEnv: "FIXTURE_HUB_TOKEN", mode: "manual" });
    // Keyed by the directory itself: a directory below the bound one has no binding.
    expect(await resolve(ws.checkout(path.join("checkout", "packages", "inner")))).toBeUndefined();

    writeFileSync(file(ws.cwd), JSON.stringify({ ...base, sessionSync: "auto" }));
    expect(await resolve(ws.cwd)).toMatchObject({ tokenEnv: "KERYX_HUB_TOKEN", mode: "auto" });
    // A binding that is there and cannot be used is not "not connected": the resolver throws one fixed error.
    const unusable = [
      JSON.stringify({ ...base, tokenEnv: "not a variable name", sessionSync: "auto" }),
      JSON.stringify({ ...base, url: "ftp://hub.example", tokenEnv: "FIXTURE_HUB_TOKEN", sessionSync: "auto" }),
      "{ not json",
    ];
    for (const text of unusable) {
      writeFileSync(file(ws.cwd), text);
      const refused: unknown = await resolve(ws.cwd).then(() => undefined, (error: unknown) => error);
      expect(refused).toBeInstanceOf(SessionSyncBindingUnreadableError);
      expect((refused as Error).message).toBe("The Hub binding of this checkout cannot be read.");
    }
    // No file at all is "not connected".
    expect(await resolve(ws.checkout("never-connected"))).toBeUndefined();
  });
});


describe("the exit flush", () => {
  test("flushes the sender the process holds when the exit runs, with the exit deadline, on every call", async () => {
    const calls: string[] = [];
    const senderNamed = (name: string) => ({ flush: async (deadlineMs: number) => { calls.push(`${name}:${deadlineMs}`); } });
    let held = senderNamed("first");
    const flushAtExit = sessionSyncExitFlush(() => held);
    await flushAtExit();
    // The shell swapped its sender (a fall back to a run nobody drives): the signal handler made earlier flushes the new one.
    held = senderNamed("inert");
    await flushAtExit();
    expect(calls).toEqual([`first:${SESSION_SYNC_EXIT_FLUSH_MS}`, `inert:${SESSION_SYNC_EXIT_FLUSH_MS}`]);
    expect(SESSION_SYNC_EXIT_FLUSH_MS).toBe(3_000);
  });
});

describe("what an outcome says about the Hub", () => {
  test("a transport failure counts, an answer ends the row, and an outcome decided on this machine does neither", () => {
    const failed = (code: string): UploadOutcome => ({ kind: "failed", code, message: "m", retryable: true } as UploadOutcome);
    expect(hubSignal(failed("transport"))).toBe("unanswered");
    expect(hubSignal(failed("busy"))).toBe("nothing");
    expect(hubSignal(failed("server-error"))).toBe("answered");
    expect(hubSignal(failed("unknown"))).toBe("answered");
    expect(hubSignal({ kind: "blocked", reason: "binding-changed", message: "m" } as UploadOutcome)).toBe("nothing");
    expect(hubSignal({ kind: "blocked", reason: "token-missing", message: "m" } as UploadOutcome)).toBe("nothing");
    expect(hubSignal({ kind: "refused", runKind: "unconfirmed", message: "m" })).toBe("nothing");
    expect(hubSignal({ kind: "unreadable", message: "m" })).toBe("nothing");
    expect(hubSignal({ kind: "blocked", reason: "token-rejected", message: "m" } as UploadOutcome)).toBe("answered");
    expect(hubSignal({ kind: "stopped", code: "session-deleted", message: "m" } as UploadOutcome)).toBe("answered");
  });
});

describe("an entry that keeps failing does not hold back the entries behind it", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sender-order-"); });
  afterAll(() => w?.h.close());

  test("the older session's requests get no usable answer: the newer one is sent in the same pass", async () => {
    const ws = space();
    const older = ws.session();
    const newer = ws.session();
    older.write(turns(2));
    newer.write(turns(2));
    enqueueOutboxEntry(refOf(older), ws.dataDir, () => new Date(w.h.now() - 2000).toISOString());
    enqueueOutboxEntry(refOf(newer), ws.dataDir, () => new Date(w.h.now() - 1000).toISOString());
    const r = rig(w, ws, "auto");
    // Only the older session's own create request fails; the Hub is up for everything else.
    r.wire.faults.push({ when: (x) => x.route === "synced-sessions" && x.body?.localSessionId === older.id, kind: "before", times: 10_000 });
    const pending = r.timers.pending();
    expect(pending.length).toBe(1);
    w.h.advance(pending[0]!.delayMs);
    r.timers.fire(() => true);
    await until(() => r.outcomes.length >= 2, "the start drain to end");
    await idle();
    // One failure is not taken as the Hub's: the session behind it is still tried, and sent.
    expect(readOutboxEntry(newer.dir, ws.dataDir)).toBeUndefined();
    await expectHubEqualsLocal(w, newer);
    expect(readOutboxEntry(older.dir, ws.dataDir)?.attempts).toBeGreaterThan(0);
    r.sender.stop();
  });

  test("a session with many failed attempts from an outage that is over is sent in the pass where a newer one fails", async () => {
    const ws = space();
    const healthy = ws.session();
    const failing = ws.session();
    healthy.write(turns(2));
    failing.write(turns(2));
    enqueueOutboxEntry(refOf(healthy), ws.dataDir, () => new Date(w.h.now() - 2000).toISOString());
    for (let attempt = 0; attempt < 8; attempt += 1) {
      recordOutboxFailure(healthy.dir, "failing", { code: "transport", message: "the Hub did not answer", nextAttemptAt: new Date(w.h.now() - 1000).toISOString() }, ws.dataDir);
    }
    enqueueOutboxEntry(refOf(failing), ws.dataDir, () => new Date(w.h.now() - 1000).toISOString());
    const r = rig(w, ws, "auto");
    r.wire.faults.push({ when: (x) => x.route === "synced-sessions" && x.body?.localSessionId === failing.id, kind: "before", times: 10_000 });
    const pending = r.timers.pending();
    w.h.advance(pending[0]!.delayMs);
    r.timers.fire(() => true);
    await until(() => r.outcomes.length >= 2, "the start drain to end");
    await idle();
    expect(readOutboxEntry(healthy.dir, ws.dataDir)).toBeUndefined();
    await expectHubEqualsLocal(w, healthy);
    r.sender.stop();
  });
});

describe("what first queues a session", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sender-first-record-"); });
  afterAll(() => w?.h.close());

  test.each(["auto", "manual"] as const)("%s: the end of a session nobody completed a turn in queues nothing and sends nothing", async (mode) => {
    const ws = space();
    const r = rig(w, ws, mode);
    // A shell that was started and left, and `/new` twice: sessions with a summary and no line.
    const empty = ws.session();
    // A session from before sync was turned on, opened and closed with no new turn.
    const older = ws.session();
    older.write(turns(6));
    const known = await hubSessionIds(w);

    for (const local of [empty, older]) {
      emit(local, "session-finalized");
      emit(local, "session-finalized");
    }
    await drain(r);
    await drain(r);
    expect(queued(ws)).toEqual([]);
    expect(r.wire.log).toEqual([]);
    expect(r.outcomes).toEqual([]);
    for (const local of [empty, older]) {
      expect(readSessionSyncState(local.dir)).toBeUndefined();
      expect(sessionSyncStatus(local.dir, { dataDir: ws.dataDir }).state).toBe("none");
    }
    expect(await hubSessionIds(w)).toEqual(known);

    // The refusal by id says the same thing the sender did.
    expect((await syncSession(commandDeps(w, ws, r), w.binding(mode), refOf(older))).outcome).toMatchObject({ kind: "refused", runKind: "unconfirmed" });
  });

  test("the end of a session refreshes one that is queued, and one that was sent before", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const local = ws.session();
    local.write(turns(2));

    // Queued by its turn: the finalizer refreshes that entry.
    emit(local);
    await until(() => entryOf(ws, local) !== undefined, "the turn to be recorded");
    const first = entryOf(ws, local)!;
    emit(local, "session-finalized");
    await until(() => entryOf(ws, local)?.revision !== first.revision, "the finalizer to refresh the entry");
    await drain(r);
    expect(entryOf(ws, local)).toBeUndefined();
    await expectHubEqualsLocal(w, local);

    // Sent before, no entry now: lines written since (a turn that was interrupted) go out when the session ends.
    local.write(turns(5));
    emit(local, "session-finalized");
    await drain(r);
    expect(entryOf(ws, local)).toBeUndefined();
    expect((await hubLines(w, readSessionSyncState(local.dir)!.hubSessionId)).lines).toHaveLength(5);
    await expectHubEqualsLocal(w, local);
  });
});

describe("the timer after a pass", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sender-timer-"); });
  afterAll(() => w?.h.close());

  test("a retry time that passes while the pass uploads another session gets a drain of its own", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const waiting = ws.session();
    waiting.write(turns(2));
    const other = ws.session();
    other.write(turns(2));
    // Queued first, and waiting for a time five seconds ahead, with no failed attempt: the pass looks at it before the other one.
    enqueueOutboxEntry(refOf(waiting), ws.dataDir, () => new Date(w.h.now() - 1_000).toISOString());
    recordOutboxBlocked(waiting.dir, { code: "transport", message: "down", nextAttemptAt: new Date(w.h.now() + 5_000).toISOString() }, ws.dataDir);

    emit(other);
    await until(() => entryOf(ws, other) !== undefined, "the other turn to be recorded");
    expect(r.timers.pending().map((timer) => timer.delayMs)).toEqual([DRAIN_DELAY_MS]);
    // The other session's upload outlasts the wait of the first one.
    let slow = true;
    r.wire.hooks.push(async (exchange) => {
      if (slow && exchange.body?.["localSessionId"] === other.id) {
        slow = false;
        w.h.advance(6_000);
      }
    });
    r.timers.fire((timer) => timer.delayMs === DRAIN_DELAY_MS);
    await until(() => entryOf(ws, other) === undefined, "the other session to be sent");
    await idle();

    // The pass looked at the first session before its time and is over after it: a drain is set, not left to the next turn.
    expect(entryOf(ws, waiting)).toMatchObject({ status: "blocked", attempts: 0 });
    expect(r.timers.pending().map((timer) => timer.delayMs)).toEqual([DRAIN_DELAY_MS]);
    r.timers.fire((timer) => timer.delayMs === DRAIN_DELAY_MS);
    await until(() => entryOf(ws, waiting) === undefined, "the waiting session to be sent");
    await expectHubEqualsLocal(w, waiting);
    await idle();
    expect(r.timers.pending()).toEqual([]);
  });

  test("an entry that is due and that no pass will send sets no timer: manual mode, and a binding that cannot be read", async () => {
    const ws = space();
    const unreadable = ws.checkout("unreadable");
    const manual = ws.session();
    manual.write(turns(2));
    const blind = ws.session({ cwd: unreadable });
    blind.write(turns(2));
    for (const local of [manual, blind]) {
      enqueueOutboxEntry(refOf(local), ws.dataDir, () => new Date(w.h.now() - 60_000).toISOString());
      recordOutboxFailure(local.dir, "retrying", { code: "transport", message: "down", nextAttemptAt: new Date(w.h.now() - 30_000).toISOString() }, ws.dataDir);
    }
    const r = rig(w, ws, "manual", {
      projectPaths: [ws.cwd, unreadable],
      resolveBinding: async (projectPath) => {
        if (projectPath === unreadable) throw new SessionSyncBindingUnreadableError();
        return r.bindings.get(projectPath);
      },
    });
    r.timers.fire(() => true);
    await idle();
    await r.sender.flush(FLUSH_MS);
    await idle();
    expect(r.wire.log).toEqual([]);
    expect(queued(ws).sort()).toEqual([manual.id, blind.id].sort());
    // Every timer left would be a pass that changes nothing, again and again.
    expect(r.timers.pending().filter((timer) => timer.delayMs !== FLUSH_MS)).toEqual([]);
  });

  test("a pass that broke off is not repeated every moment: the wait grows by the retry schedule and ends when the pass completes", async () => {
    const ws = space();
    const checkouts = { defect: ws.checkout("defect"), auto: ws.checkout("auto") };
    const stuck = ws.session({ cwd: checkouts.defect });
    stuck.write(turns(2));
    const sent = ws.session({ cwd: checkouts.auto });
    sent.write(turns(2));
    // The entry the pass breaks on comes first; the one it uploads is behind it, due and never reached.
    enqueueOutboxEntry(refOf(stuck), ws.dataDir, () => new Date(w.h.now() - 2_000).toISOString());
    enqueueOutboxEntry(refOf(sent), ws.dataDir, () => new Date(w.h.now() - 1_000).toISOString());
    // A defect in the pass itself, not an expected condition: the first look at this checkout's mode throws.
    let broken = true;
    const defect = (): SessionSyncBinding => {
      let looks = 0;
      return Object.defineProperty({ ...w.binding("manual") }, "mode", {
        get: (): SessionSyncBinding["mode"] => {
          looks += 1;
          if (broken && looks === 1) throw new Error("a defect");
          return "manual";
        },
      });
    };
    const r = rig(w, ws, undefined, {
      projectPaths: Object.values(checkouts),
      resolveBinding: async (projectPath) => (projectPath === checkouts.defect ? defect() : w.binding("auto")),
    });

    // The first pass breaks off; the timer the sender set when it started is still the earliest one.
    await r.sender.flush(FLUSH_MS);
    const waits: number[] = [];
    for (let pass = 2; pass <= 5; pass += 1) {
      r.timers.fire((timer) => timer.delayMs !== FLUSH_MS);
      await r.sender.flush(FLUSH_MS);
      await idle();
      const pending = r.timers.pending().filter((timer) => timer.delayMs !== FLUSH_MS);
      expect(pending).toHaveLength(1);
      waits.push(pending[0]!.delayMs);
    }
    // Not the drain delay after each broken pass: the retry schedule's wait for that many in a row.
    expect(waits).toEqual([2, 3, 4, 5].map((brokenPasses) => outboxBackoffDelayMs(brokenPasses, 0)));
    expect(Math.min(...waits)).toBeGreaterThan(DRAIN_DELAY_MS);
    expect(queued(ws)).toHaveLength(2);
    expect(r.wire.log).toEqual([]);

    // The defect is gone: the next pass completes, and the wait is the ordinary one from then on.
    broken = false;
    await drain(r);
    expect(queued(ws)).toEqual([stuck.id]);
    await expectHubEqualsLocal(w, sent);
    await idle();
    expect(r.timers.pending()).toEqual([]);
    emit(sent);
    await until(() => entryOf(ws, sent) !== undefined, "the next turn to be recorded");
    expect(r.timers.pending().map((timer) => timer.delayMs)).toEqual([DRAIN_DELAY_MS]);
  });
});

describe("a session that is no longer on this machine", () => {
  let w: SyncWorld;
  beforeAll(async () => { w = await syncWorld("sender-gone-"); });
  afterAll(() => w?.h.close());

  test("its entry is dropped at the next pass instead of failing for ever, and nothing is requested", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    const gone = ws.session();
    gone.write(turns(2));
    const kept = ws.session();
    kept.write(turns(2));
    emit(gone);
    emit(kept);
    await until(() => queued(ws).length === 2, "both turns to be recorded");
    // Deleted, or moved to the trash, while it was queued.
    rmSync(gone.dir, { recursive: true, force: true });

    await drain(r);
    expect(queued(ws)).toEqual([]);
    expect(r.wire.log.filter((exchange) => exchange.body?.["localSessionId"] === gone.id)).toEqual([]);
    expect(r.outcomes.find(({ session }) => session.sessionId === gone.id)?.outcome).toEqual({
      kind: "unreadable",
      message: "The session is no longer on this machine, so nothing was sent and it is no longer queued.",
    });
    await expectHubEqualsLocal(w, kept);
    await idle();
    expect(r.timers.pending()).toEqual([]);

    // A summary that is there and cannot be used is another matter: that entry stays, as `failing`.
    const damaged = ws.session();
    damaged.write(turns(2));
    emit(damaged);
    await until(() => entryOf(ws, damaged) !== undefined, "the turn to be recorded");
    writeSummaryText(damaged.dir, "{ not json");
    await drain(r);
    expect(entryOf(ws, damaged)).toMatchObject({ status: "failing", lastError: { code: "unreadable" } });
  });

  test("a session that could not be read is not a session that is gone: its entry stays queued and failing", async () => {
    const ws = space();
    const r = rig(w, ws, "auto");
    // The directory is there without a summary; and a path that cannot be entered (the file reader says "absent" for both).
    const noSummary = ws.session();
    noSummary.write(turns(2));
    const notADirectory = ws.session();
    notADirectory.write(turns(2));
    emit(noSummary);
    emit(notADirectory);
    await until(() => queued(ws).length === 2, "both turns to be recorded");
    rmSync(path.join(noSummary.dir, "summary.json"), { force: true });
    rmSync(path.join(noSummary.dir, "preservation"), { recursive: true, force: true });
    rmSync(notADirectory.dir, { recursive: true, force: true });
    writeFileSync(notADirectory.dir, "not a directory");

    expect(readSessionRunFacts(noSummary.dir)).toEqual({ status: "unreadable" });
    expect(readSessionRunFacts(notADirectory.dir)).toEqual({ status: "unreadable" });
    expect(readSessionRunFacts(path.join(ws.dataDir, "sessions", "no-such-session"))).toEqual({ status: "missing" });

    await drain(r);
    for (const local of [noSummary, notADirectory]) {
      expect(entryOf(ws, local)).toMatchObject({ status: "failing", lastError: { code: "unreadable" } });
      expect(r.outcomes.find(({ session }) => session.sessionId === local.id)?.outcome.kind).toBe("unreadable");
      expect(sessionSyncStatus(local.dir, { dataDir: ws.dataDir }).state).not.toBe("synced");
    }
    expect(r.outcomes.map(({ outcome }) => ("message" in outcome ? outcome.message : ""))).not.toContain(
      "The session is no longer on this machine, so nothing was sent and it is no longer queued.",
    );
  });
});
