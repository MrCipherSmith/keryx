// The process side of session sync (hub-session-sync specification 4, 5.2, 6, 7).
//
// Two things live here, and both the background sender and `keryx sessions sync`
// are built on the first:
//
//   `syncSession`             uploads ONE session and writes what the outcome means
//                             into the outbox: removed, kept as blocked, kept for a
//                             retry with a backoff, or marked failing.
//   `startSessionSyncSender`  subscribes to the turn signal, records each turn of an
//                             interactive session in the outbox and, where the
//                             checkout's mode is `auto`, drains the outbox in the
//                             background.
//
// A listener of the turn signal must return at once and never throw. Reading the
// binding is asynchronous, so the listener only starts a task and returns; `flush`
// waits for those tasks first, so a turn signalled just before the process exits
// still reaches the outbox.
//
// Nothing here formats a token, a request body or a history line: an outbox entry
// gets identifiers and the uploader's own outcome message, and the token is handed
// to the uploader as a function over the environment.

import { hostname } from "node:os";
import path from "node:path";
import { HubConnector, readSessionSyncMode, type SessionSyncMode } from "../../hub/connector";
import { readConfigFile } from "../../lib/config-dir";
import { collectCheckoutGitState, type CheckoutGitState } from "./git-state";
import type { HubSyncFetch } from "./hub-client";
import {
  OUTBOX_MAX_ATTEMPTS,
  enqueueOutboxEntry,
  listOutboxEntries,
  outboxBackoffDelayMs,
  readOutboxEntry,
  recordOutboxBlocked,
  recordOutboxFailure,
  removeOutboxEntry,
  removeOutboxEntryIfUnchanged,
  type OutboxEntry,
} from "./outbox";
import { resolveSessionRunKind, subscribeSessionSync, type SessionRunKind, type SessionSyncSignal } from "./signal";
import { InstallationIdUnreadableError, ensureInstallationId, readSessionSyncState } from "./state";
import { uploadSession, type UploadMode, type UploadOutcome } from "./uploader";

// ── The binding of a checkout ───────────────────────────────────────────────

/** What session sync needs from a checkout's Hub binding. */
export interface SessionSyncBinding {
  url: string;
  projectId: string;
  /** Name of the environment variable that holds the personal token. Never the token. */
  tokenEnv: string;
  mode: SessionSyncMode;
}

/**
 * The binding of the checkout at `projectPath`. Nothing when the checkout is not
 * connected. A binding that exists and cannot be read or used is NOT the same as
 * none: the resolver throws {@link SessionSyncBindingUnreadableError} (anything it
 * throws is read that way), and the caller sends nothing and deletes nothing.
 */
export type SessionSyncBindingResolver = (projectPath: string) => Promise<SessionSyncBinding | undefined>;

/** The checkout has a Hub binding and it cannot be read or used. The message is fixed: it names no path and no content. */
export class SessionSyncBindingUnreadableError extends Error {
  constructor() {
    super("The Hub binding of this checkout cannot be read.");
    this.name = "SessionSyncBindingUnreadableError";
  }
}

/** The variable `keryx hub connect` names when it is given none. */
const DEFAULT_TOKEN_ENV = "KERYX_HUB_TOKEN";
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Reads the trusted copy of the binding `keryx hub connect` wrote for exactly
 * this directory. The binding is keyed by the directory the connect ran in, so
 * `projectPath` must be that directory: the checkout root.
 *
 * Fail closed: a missing binding is no binding, an unreadable or invalid one
 * throws {@link SessionSyncBindingUnreadableError}, and a mode value that is not
 * `manual` or `auto` is `off`.
 */
export function hubBindingResolver(options: { cacheRoot?: string } = {}): SessionSyncBindingResolver {
  return async (projectPath) => {
    try {
      const connector = new HubConnector({ cwd: projectPath, ...(options.cacheRoot !== undefined ? { cacheRoot: options.cacheRoot } : {}) });
      const status = await connector.status();
      if (!status.ok) throw new SessionSyncBindingUnreadableError();
      if (status.connection === null) return undefined;
      // `binding()` parses without validating; the two fields read here are checked below.
      const stored: { tokenEnv?: unknown; sessionSync?: unknown } = await connector.binding();
      const tokenEnv = stored.tokenEnv === undefined ? DEFAULT_TOKEN_ENV : stored.tokenEnv;
      if (typeof tokenEnv !== "string" || !ENV_NAME.test(tokenEnv)) throw new SessionSyncBindingUnreadableError();
      return { url: status.connection.url, projectId: status.connection.projectId, tokenEnv, mode: readSessionSyncMode(stored.sessionSync) };
    } catch {
      // Whatever went wrong, its text may hold a path or file content: one fixed error stands for all of it.
      throw new SessionSyncBindingUnreadableError();
    }
  };
}

// ── What a session on disk is ───────────────────────────────────────────────

/** A session's run kind as its summary on disk states it; `unreadable` when the summary cannot be used. */
export type StoredSessionRunKind = SessionRunKind | "unreadable";

/**
 * The run kind from `summary.json`, read again at send time: an outbox entry is
 * only an identifier, and what it names may be an unattended or external-agent
 * session. Anything but an absent or `interactive` run mode reads as unattended.
 */
export function storedSessionRunKind(sessionDir: string): StoredSessionRunKind {
  let value: unknown;
  try {
    const read = readConfigFile(path.join(sessionDir, "summary.json"));
    if (!read.ok) return "unreadable";
    value = JSON.parse(read.text);
  } catch {
    return "unreadable";
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "unreadable";
  const { provider, runMode } = value as { provider?: unknown; runMode?: unknown };
  if (provider !== undefined && typeof provider !== "string") return "unreadable";
  const stated = runMode === undefined || runMode === "interactive" ? runMode : "unattended";
  return resolveSessionRunKind({ ...(provider !== undefined ? { provider } : {}), ...(stated !== undefined ? { runMode: stated } : {}) }, true);
}

// ── One session ─────────────────────────────────────────────────────────────

export interface SessionSyncRef {
  sessionId: string;
  sessionDir: string;
  projectPath: string;
}

/** Everything an upload takes from outside the process; each has a production default in `sessionSyncUploadDeps`. */
export interface SessionSyncUploadDeps {
  /** The data directory override, as `keryxDataDir` takes it: the outbox, the locks and the installation id live under it. */
  dataDir?: string;
  env: Readonly<Record<string, string | undefined>>;
  fetch?: HubSyncFetch;
  now: () => Date;
  /** 0..1, the jitter of a backoff delay. */
  random: () => number;
  collectGitState: (projectPath: string) => Promise<CheckoutGitState | undefined>;
  machineLabel: string;
  timeoutSignal?: (milliseconds: number) => AbortSignal;
}

export type SessionSyncUploadOverrides = Partial<SessionSyncUploadDeps>;

/** The upload dependencies with a production default for each one not given. */
export function sessionSyncUploadDeps(overrides: SessionSyncUploadOverrides = {}): SessionSyncUploadDeps {
  return {
    ...(overrides.dataDir !== undefined ? { dataDir: overrides.dataDir } : {}),
    env: overrides.env ?? process.env,
    ...(overrides.fetch !== undefined ? { fetch: overrides.fetch } : {}),
    now: overrides.now ?? (() => new Date()),
    random: overrides.random ?? Math.random,
    collectGitState: overrides.collectGitState ?? collectCheckoutGitState,
    // D-d: the machine label sent to the Hub is the host name.
    machineLabel: overrides.machineLabel ?? hostname(),
    ...(overrides.timeoutSignal !== undefined ? { timeoutSignal: overrides.timeoutSignal } : {}),
  };
}

/** A session that is never synced, in any mode: its summary marks an unattended run or an external agent's run. */
export interface SessionSyncRefusal {
  kind: "refused";
  runKind: "unattended" | "external-agent";
  message: string;
}

export type SessionSyncOutcome = UploadOutcome | SessionSyncRefusal;

export interface SessionSyncAttempt {
  outcome: SessionSyncOutcome;
  /** The session was queued again while it was uploaded and still has history to send. */
  requeued: boolean;
}

export interface SyncSessionOptions {
  /** Retry a session stopped by a size limit once (D-b); only an explicit command asks for it. */
  retryStopped?: boolean;
  /** Asked when an upload failed: true leaves the outbox entry as it was (the sender abandoned the request itself). */
  discardFailure?: () => boolean;
}

/** Uploads of one session in one call when it keeps being queued again; the entry stays for the next drain after that. */
const MAX_UPLOAD_ROUNDS = 3;
/** Any attempt count this large has reached the cap of the backoff. */
const CAPPED_ATTEMPT = 1_000;

const REFUSAL_MESSAGES: Record<SessionSyncRefusal["runKind"], string> = {
  unattended: "This session belongs to an unattended run. Only interactive sessions are synced.",
  "external-agent": "This session is the record of an external agent's run. Only interactive sessions are synced.",
};

const UNREADABLE_SUMMARY: UploadOutcome = { kind: "unreadable", message: "The session's summary could not be read, so nothing was sent." };
const UNEXPECTED_FAILURE: UploadOutcome = {
  kind: "failed",
  code: "unknown",
  message: "The upload stopped on an unexpected error; nothing more was sent.",
  retryable: false,
};

const MODE_RANK: Record<UploadMode, number> = { none: 0, append: 1, replace: 2 };

/** What several rounds of one call sent together; a round that did not sync replaces what came before. */
function combined(earlier: UploadOutcome | undefined, later: UploadOutcome): UploadOutcome {
  if (earlier?.kind !== "synced" || later.kind !== "synced") return later;
  return {
    ...later,
    mode: MODE_RANK[earlier.mode] > MODE_RANK[later.mode] ? earlier.mode : later.mode,
    linesSent: earlier.linesSent + later.linesSent,
    contextSent: earlier.contextSent || later.contextSent,
  };
}

async function uploadOnce(deps: SessionSyncUploadDeps, binding: SessionSyncBinding, ref: SessionSyncRef, retryStopped: boolean): Promise<UploadOutcome> {
  let installationId: string;
  try {
    installationId = ensureInstallationId(deps.dataDir);
  } catch (error) {
    if (!(error instanceof InstallationIdUnreadableError)) throw error;
    return { kind: "failed", code: "unknown", message: error.message, retryable: false };
  }
  const git = await deps.collectGitState(ref.projectPath);
  return uploadSession({
    sessionDir: ref.sessionDir,
    ...(deps.dataDir !== undefined ? { dataDir: deps.dataDir } : {}),
    binding: { url: binding.url, projectId: binding.projectId },
    // Read at send time, from the variable the binding names, and nowhere else.
    token: () => deps.env[binding.tokenEnv],
    installationId,
    machineLabel: deps.machineLabel,
    ...(git !== undefined ? { git } : {}),
    ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
    now: deps.now,
    retryStopped,
    ...(deps.timeoutSignal !== undefined ? { timeoutSignal: deps.timeoutSignal } : {}),
  });
}

/**
 * Writes what an outcome means into the outbox (plan.md, state × event matrix).
 * Returns whether the session still has an entry that was queued during the upload.
 */
function recordOutcome(deps: SessionSyncUploadDeps, sessionDir: string, before: OutboxEntry | undefined, outcome: UploadOutcome): boolean {
  const { dataDir } = deps;
  const nowIso = (): string => deps.now().toISOString();
  const after = (delayMs: number): string => new Date(deps.now().getTime() + delayMs).toISOString();
  const cappedDelayMs = (): number => outboxBackoffDelayMs(CAPPED_ATTEMPT, deps.random());
  switch (outcome.kind) {
    case "synced":
      // Removed only when no turn was queued meanwhile; a moved revision resets the entry to a clean `pending`.
      if (before !== undefined && removeOutboxEntryIfUnchanged(sessionDir, before.revision, dataDir)) return false;
      return readOutboxEntry(sessionDir, dataDir) !== undefined;
    case "stopped":
      // The uploader wrote the stop record into the sync state; the session is not sent again.
      removeOutboxEntry(sessionDir, dataDir);
      return false;
    case "blocked":
      // D-c: not a permanent stop. The entry stays and is tried again at the capped interval and by the command.
      recordOutboxBlocked(sessionDir, { code: outcome.reason, message: outcome.message, nextAttemptAt: after(cappedDelayMs()) }, dataDir, nowIso);
      return false;
    case "failed": {
      if (!outcome.retryable) {
        recordOutboxFailure(sessionDir, "failing", { code: outcome.code, message: outcome.message, nextAttemptAt: after(cappedDelayMs()) }, dataDir, nowIso);
        return false;
      }
      const attempts = (readOutboxEntry(sessionDir, dataDir)?.attempts ?? 0) + 1;
      const failing = attempts >= OUTBOX_MAX_ATTEMPTS;
      const delayMs = failing ? cappedDelayMs() : outboxBackoffDelayMs(attempts, deps.random());
      recordOutboxFailure(sessionDir, failing ? "failing" : "retrying", { code: outcome.code, message: outcome.message, nextAttemptAt: after(delayMs) }, dataDir, nowIso);
      return false;
    }
    case "unreadable":
      recordOutboxFailure(sessionDir, "failing", { code: "unreadable", message: outcome.message, nextAttemptAt: after(cappedDelayMs()) }, dataDir, nowIso);
      return false;
  }
}

/**
 * Upload one session to the Hub its checkout is bound to and keep the outbox in
 * step with the outcome. Works with and without an outbox entry: the command
 * sends a session by id whether or not a turn queued it.
 *
 * Never throws: an unexpected error of the upload is a `failed` outcome with a
 * fixed message, so no text of the error can reach an outbox file.
 */
export async function syncSession(
  deps: SessionSyncUploadDeps,
  binding: SessionSyncBinding,
  ref: SessionSyncRef,
  options: SyncSessionOptions = {},
): Promise<SessionSyncAttempt> {
  const runKind = storedSessionRunKind(ref.sessionDir);
  if (runKind === "unattended" || runKind === "external-agent") {
    // Fail closed: such a session is never sent, and an entry naming it is dropped.
    removeOutboxEntry(ref.sessionDir, deps.dataDir);
    return { outcome: { kind: "refused", runKind, message: REFUSAL_MESSAGES[runKind] }, requeued: false };
  }
  let total: UploadOutcome | undefined;
  for (let round = 0; round < MAX_UPLOAD_ROUNDS; round += 1) {
    const before = readOutboxEntry(ref.sessionDir, deps.dataDir);
    let outcome: UploadOutcome;
    try {
      // A summary that cannot be read proves nothing about the run kind, so the session is not sent.
      outcome = runKind === "unreadable" ? UNREADABLE_SUMMARY : await uploadOnce(deps, binding, ref, options.retryStopped === true);
    } catch {
      // A defect, not an expected condition. Its text may hold anything, so the outbox gets a fixed message.
      outcome = UNEXPECTED_FAILURE;
    }
    total = combined(total, outcome);
    if (outcome.kind === "failed" && options.discardFailure?.() === true) return { outcome: total, requeued: false };
    if (!recordOutcome(deps, ref.sessionDir, before, outcome)) return { outcome: total, requeued: false };
  }
  return { outcome: total ?? UNEXPECTED_FAILURE, requeued: true };
}

// ── The sender ──────────────────────────────────────────────────────────────

export interface SessionSyncTimer {
  /** The timer no longer keeps the process alive. */
  unref(): void;
  cancel(): void;
}

export interface SessionSyncTimers {
  schedule(callback: () => void, delayMs: number): SessionSyncTimer;
}

const REAL_TIMERS: SessionSyncTimers = {
  schedule: (callback, delayMs) => {
    const timer = setTimeout(callback, delayMs);
    return { unref: () => { timer.unref(); }, cancel: () => { clearTimeout(timer); } };
  },
};

export interface SessionSyncSenderOptions extends SessionSyncUploadOverrides {
  timers?: SessionSyncTimers;
  /** Maps a project path to its binding; by default the trusted binding of that directory. */
  resolveBinding?: SessionSyncBindingResolver;
  /** Told the outcome of every upload the sender made. What it throws is dropped. */
  onOutcome?: (session: SessionSyncRef, outcome: UploadOutcome) => void;
  /** How long after a queued turn the drain starts, so a turn and the finalizer after it are one upload. */
  drainDelayMs?: number;
  /** How long after start the entries of an earlier process are drained. */
  startDelayMs?: number;
}

export interface SessionSyncSender {
  /**
   * Wait for the turns signalled so far to be recorded, then for one drain, at
   * most `deadlineMs`. Never rejects. When the deadline passes first it stops
   * waiting and returns; the sender keeps working, so call `stop` before the
   * process exits.
   */
  flush(deadlineMs: number): Promise<void>;
  /** Unsubscribe, clear the timers and abandon requests in flight. */
  stop(): void;
}

const DEFAULT_DRAIN_DELAY_MS = 500;
const DEFAULT_START_DELAY_MS = 1_500;

const isDue = (entry: OutboxEntry, nowMs: number): boolean => {
  if (entry.nextAttemptAt === undefined) return true;
  const at = Date.parse(entry.nextAttemptAt);
  return Number.isNaN(at) || at <= nowMs;
};

class Sender implements SessionSyncSender {
  private readonly deps: SessionSyncUploadDeps;
  private readonly timers: SessionSyncTimers;
  private readonly resolveBinding: SessionSyncBindingResolver;
  private readonly onOutcome: SessionSyncSenderOptions["onOutcome"];
  private readonly drainDelayMs: number;
  private readonly startDelayMs: number;
  /** Aborted when the sender gives up: every request in flight ends, so none keeps the process alive. */
  private readonly abandoned = new AbortController();
  /** Listener tasks that have not finished writing their entry. */
  private readonly recording = new Set<Promise<void>>();
  private unsubscribe: (() => void) | undefined;
  private timer: SessionSyncTimer | undefined;
  private timerAtMs = 0;
  private draining: Promise<void> | undefined;
  private drainAgain = false;
  private requeued = false;
  private halted = false;

  constructor(options: SessionSyncSenderOptions) {
    const base: HubSyncFetch = options.fetch ?? ((input, init) => fetch(input, init));
    const { signal: abandoned } = this.abandoned;
    this.deps = {
      ...sessionSyncUploadDeps(options),
      fetch: (input, init) => base(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, abandoned]) : abandoned }),
    };
    this.timers = options.timers ?? REAL_TIMERS;
    this.resolveBinding = options.resolveBinding ?? hubBindingResolver();
    this.onOutcome = options.onOutcome;
    this.drainDelayMs = options.drainDelayMs ?? DEFAULT_DRAIN_DELAY_MS;
    this.startDelayMs = options.startDelayMs ?? DEFAULT_START_DELAY_MS;
  }

  start(): void {
    this.unsubscribe = subscribeSessionSync(this.onSignal);
    // Entries an earlier process left behind.
    this.scheduleDrain(this.startDelayMs);
  }

  async flush(deadlineMs: number): Promise<void> {
    if (this.halted) return;
    let deadline: SessionSyncTimer | undefined;
    try {
      const expired = new Promise<"expired">((resolve) => {
        deadline = this.timers.schedule(() => { resolve("expired"); }, deadlineMs);
        deadline.unref();
      });
      // Past the deadline the drain goes on in the background; only `stop` halts the sender.
      await Promise.race([this.settle(), expired]);
    } catch {
      // A flush runs while the process exits: nothing it meets may become the exit's error.
    } finally {
      deadline?.cancel();
    }
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.abandon();
  }

  /** Returns at once and never throws (the signal's subscriber contract); the work is a task `flush` waits for. */
  private readonly onSignal = (signal: SessionSyncSignal): void => {
    // Unattended runs and external agents' runs are never synced, in any mode.
    if (signal.runKind !== "interactive") return;
    const task: Promise<void> = this.record(signal)
      // A turn that could not be recorded is not the turn's failure; the next turn of the session records it again.
      .catch(() => {})
      .then(() => { this.recording.delete(task); });
    this.recording.add(task);
  };

  private async record(signal: SessionSyncSignal): Promise<void> {
    const binding = await this.bindingOf(signal.projectPath);
    // Mode `off`, no binding and an unreadable binding: no entry, no request.
    if (binding === "none" || binding === "unreadable" || binding.mode === "off") return;
    // A stopped session (deleted on the Hub, or over a limit) writes no entry and sends nothing.
    if (readSessionSyncState(signal.sessionDir)?.stopped !== undefined) return;
    enqueueOutboxEntry(
      { sessionId: signal.sessionId, sessionDir: signal.sessionDir, projectPath: signal.projectPath },
      this.deps.dataDir,
      () => this.deps.now().toISOString(),
    );
    // D-a: `manual` records the turn and sends nothing; the command sends it.
    if (binding.mode === "auto") this.scheduleDrain(this.drainDelayMs);
  }

  private async bindingOf(projectPath: string): Promise<SessionSyncBinding | "none" | "unreadable"> {
    try {
      return (await this.resolveBinding(projectPath)) ?? "none";
    } catch {
      // Fail closed, and not the same as "not connected": nothing is sent and nothing is deleted.
      return "unreadable";
    }
  }

  private async settle(): Promise<void> {
    while (this.recording.size > 0) await Promise.all([...this.recording]);
    await this.requestDrain();
  }

  /** One drain at a time; a request made while one runs is one more drain after it. */
  private requestDrain(): Promise<void> {
    if (this.halted) return Promise.resolve();
    if (this.draining !== undefined) {
      this.drainAgain = true;
      return this.draining;
    }
    this.draining = this.drainUntilQuiet();
    return this.draining;
  }

  private async drainUntilQuiet(): Promise<void> {
    try {
      do {
        this.drainAgain = false;
        await this.drainOnce();
      } while (this.drainAgain && !this.halted);
    } catch {
      // The outbox could not be listed or written. Its entries are untouched and the next drain reads them again.
    } finally {
      // Cleared before this promise settles, so a request arriving now starts a drain instead of joining a finished one.
      this.draining = undefined;
      this.scheduleNext();
    }
  }

  /** Sessions are uploaded one after another. */
  private async drainOnce(): Promise<void> {
    this.requeued = false;
    const bindings = new Map<string, SessionSyncBinding | "none" | "unreadable">();
    for (const entry of listOutboxEntries(this.deps.dataDir).entries) {
      if (this.halted) return;
      if (!isDue(entry, this.deps.now().getTime())) continue;
      let binding = bindings.get(entry.projectPath);
      if (binding === undefined) {
        binding = await this.bindingOf(entry.projectPath);
        bindings.set(entry.projectPath, binding);
      }
      // A binding that cannot be read proves nothing about the mode: the entry is left as it is.
      if (binding === "unreadable") continue;
      if (binding === "none" || binding.mode === "off") {
        // Off, or not connected any more: nothing is pending for this checkout, so nothing is shown as pending.
        removeOutboxEntry(entry.sessionDir, this.deps.dataDir);
        continue;
      }
      // Entries of a `manual` project wait for the command.
      if (binding.mode !== "auto") continue;
      const session: SessionSyncRef = { sessionId: entry.sessionId, sessionDir: entry.sessionDir, projectPath: entry.projectPath };
      const attempt = await syncSession(this.deps, binding, session, { discardFailure: () => this.halted });
      if (attempt.requeued) this.requeued = true;
      this.report(session, attempt.outcome);
    }
  }

  private report(session: SessionSyncRef, outcome: SessionSyncOutcome): void {
    // A refusal sent nothing, and a failure of a request the sender abandoned itself is not the Hub's answer.
    if (outcome.kind === "refused" || (this.halted && outcome.kind === "failed")) return;
    try {
      this.onOutcome?.(session, outcome);
    } catch {
      // An observer's failure is its own; the drain goes on.
    }
  }

  /** After a drain: again soon when a session was queued meanwhile, else at the earliest retry time still ahead. */
  private scheduleNext(): void {
    if (this.halted) return;
    if (this.requeued) {
      this.scheduleDrain(this.drainDelayMs);
      return;
    }
    const nowMs = this.deps.now().getTime();
    let earliest: number | undefined;
    try {
      for (const entry of listOutboxEntries(this.deps.dataDir).entries) {
        const at = entry.nextAttemptAt === undefined ? Number.NaN : Date.parse(entry.nextAttemptAt);
        if (at > nowMs && (earliest === undefined || at < earliest)) earliest = at;
      }
    } catch {
      return; // nothing to wait for can be read; the next queued turn schedules a drain
    }
    if (earliest !== undefined) this.scheduleDrain(earliest - nowMs);
  }

  /** Keeps the earlier of the pending drain and the one asked for. Every timer is unreferenced. */
  private scheduleDrain(delayMs: number): void {
    if (this.halted) return;
    const atMs = this.deps.now().getTime() + delayMs;
    if (this.timer !== undefined && this.timerAtMs <= atMs) return;
    this.timer?.cancel();
    const timer = this.timers.schedule(() => {
      if (this.timer === timer) this.timer = undefined;
      void this.requestDrain();
    }, Math.max(0, delayMs));
    timer.unref();
    this.timer = timer;
    this.timerAtMs = atMs;
  }

  private abandon(): void {
    this.halted = true;
    this.timer?.cancel();
    this.timer = undefined;
    this.abandoned.abort();
  }
}

/**
 * `KERYX_SESSION_SYNC=off` turns the background client off for one process: no
 * subscription, no timer, no file is read or written, whatever the checkout's
 * mode. The test preload sets it, so a test run never drains a real outbox.
 * `keryx sessions sync` is a command a person runs and is not affected.
 */
export const SESSION_SYNC_SWITCH_ENV = "KERYX_SESSION_SYNC";

const INERT_SENDER: SessionSyncSender = { flush: () => Promise.resolve(), stop: () => {} };

/**
 * Start the process's session sync sender: it records the turns of interactive
 * sessions in the outbox and, for checkouts in `auto` mode, uploads them in the
 * background. Start it once per process and call `flush` before the process exits.
 */
export function startSessionSyncSender(options: SessionSyncSenderOptions = {}): SessionSyncSender {
  // The switch is read from the same environment the token is read from, so a test that injects its own is not affected by the process's.
  if ((options.env ?? process.env)[SESSION_SYNC_SWITCH_ENV] === "off") return INERT_SENDER;
  const sender = new Sender(options);
  sender.start();
  return sender;
}
