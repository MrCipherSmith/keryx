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
// The outbox is one per installation and holds the entries of every checkout,
// while the token is read from the environment of THIS process. A sender
// therefore acts only on entries of its own checkouts (the ones it was started
// for and the ones whose interactive turns it was signalled) and of checkouts
// bound to the same Hub under the same token variable. Any other entry is left
// untouched for a process of its own checkout: a token is never sent to a Hub
// it was not set for.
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
import { DEFAULT_HUB_TOKEN_ENV, HubConnector, isEnvName, readSessionSyncMode, type SessionSyncMode } from "../../hub/connector";
import { readConfigFile } from "../../lib/config-dir";
import { collectCheckoutGitState, type CheckoutGitState } from "./git-state";
import type { HubSyncFetch } from "./hub-client";
import {
  OUTBOX_BACKOFF_BASE_MS,
  OUTBOX_BACKOFF_CAP_MS,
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
import { MODE_RANK, uploadSession, type UploadOutcome } from "./uploader";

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
      const tokenEnv = stored.tokenEnv ?? DEFAULT_HUB_TOKEN_ENV;
      if (!isEnvName(tokenEnv)) throw new SessionSyncBindingUnreadableError();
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

interface StoredRun {
  kind: StoredSessionRunKind;
  /** The summary itself says `runMode: "interactive"`. */
  statedInteractive: boolean;
}

function readStoredRun(sessionDir: string): StoredRun {
  const unreadable: StoredRun = { kind: "unreadable", statedInteractive: false };
  let value: unknown;
  try {
    const read = readConfigFile(path.join(sessionDir, "summary.json"));
    if (!read.ok) return unreadable;
    value = JSON.parse(read.text);
  } catch {
    return unreadable;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return unreadable;
  const { provider, runMode } = value as { provider?: unknown; runMode?: unknown };
  if (provider !== undefined && typeof provider !== "string") return unreadable;
  const stated = runMode === undefined || runMode === "interactive" ? runMode : "unattended";
  const kind = resolveSessionRunKind({ ...(provider !== undefined ? { provider } : {}), ...(stated !== undefined ? { runMode: stated } : {}) }, true);
  return { kind, statedInteractive: kind === "interactive" && runMode === "interactive" };
}

/**
 * The run kind from `summary.json`, read again at send time: an outbox entry is
 * only an identifier, and what it names may be an unattended or external-agent
 * session. Anything but an absent or `interactive` run mode reads as unattended.
 *
 * `interactive` here means only that the summary does not say otherwise: a
 * summary need not state its run mode. {@link syncSession} asks for more before
 * it sends such a session.
 */
export function storedSessionRunKind(sessionDir: string): StoredSessionRunKind {
  return readStoredRun(sessionDir).kind;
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

/**
 * A session that is not sent, in any mode. `unattended` and `external-agent`:
 * its summary marks an unattended run or an external agent's run. `unconfirmed`:
 * nothing on record shows that a person drove it.
 */
export interface SessionSyncRefusal {
  kind: "refused";
  runKind: "unattended" | "external-agent" | "unconfirmed";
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
  unconfirmed:
    "This session has no interactive turn on record. Only a session with an interactive turn recorded while this checkout's sync mode " +
    "was `manual` or `auto` is sent; completing a turn in it in `keryx shell` records one.",
};

/** What the outbox keeps of an upload the process stopped waiting for. */
const UNANSWERED_MESSAGE = "The process ended before the Hub answered.";

const UNREADABLE_SUMMARY: UploadOutcome = { kind: "unreadable", message: "The session's summary could not be read, so nothing was sent." };
const UNEXPECTED_FAILURE: UploadOutcome = {
  kind: "failed",
  code: "unknown",
  message: "The upload stopped on an unexpected error; nothing more was sent.",
  retryable: false,
};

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
 * Counts one failed attempt that is worth repeating: the entry is `retrying`
 * with the next attempt after the backoff, and `failing` at the capped interval
 * once the attempts reach the bound.
 */
function recordRetryableFailure(deps: SessionSyncUploadDeps, sessionDir: string, code: string, message: string): void {
  const { dataDir } = deps;
  const attempts = (readOutboxEntry(sessionDir, dataDir)?.attempts ?? 0) + 1;
  const failing = attempts >= OUTBOX_MAX_ATTEMPTS;
  const delayMs = outboxBackoffDelayMs(failing ? CAPPED_ATTEMPT : attempts, deps.random());
  const nextAttemptAt = new Date(deps.now().getTime() + delayMs).toISOString();
  recordOutboxFailure(sessionDir, failing ? "failing" : "retrying", { code, message, nextAttemptAt }, dataDir, () => deps.now().toISOString());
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
    case "failed":
      // Another process is uploading this session: that is not a failed attempt. The entry stays as it is.
      if (outcome.code === "busy") return false;
      if (outcome.retryable) recordRetryableFailure(deps, sessionDir, outcome.code, outcome.message);
      else recordOutboxFailure(sessionDir, "failing", { code: outcome.code, message: outcome.message, nextAttemptAt: after(cappedDelayMs()) }, dataDir, nowIso);
      return false;
    case "unreadable":
      recordOutboxFailure(sessionDir, "failing", { code: "unreadable", message: outcome.message, nextAttemptAt: after(cappedDelayMs()) }, dataDir, nowIso);
      return false;
  }
}

/**
 * Whether something on record shows that a person drove this session: an outbox
 * entry (only the turn signal of an interactive session writes one) or a sync
 * state (it was uploaded before, under this same rule). A record that cannot be
 * read shows nothing.
 */
function hasInteractiveRecord(deps: SessionSyncUploadDeps, sessionDir: string): boolean {
  try {
    return readOutboxEntry(sessionDir, deps.dataDir) !== undefined || readSessionSyncState(sessionDir) !== undefined;
  } catch {
    return false;
  }
}

/**
 * Upload one session to the Hub its checkout is bound to and keep the outbox in
 * step with the outcome.
 *
 * Fail closed on what the session is. A summary that marks an unattended run or
 * an external agent's run is refused. So is a session nothing shows to be
 * interactive: it is sent only when its summary says `runMode: "interactive"`,
 * or an outbox entry names it, or it has a sync state. A summary need not state
 * its run mode, so without one of the three a one-shot or piped run would pass
 * for a session a person drove.
 *
 * Never throws: an unexpected error of the upload is a `failed` outcome with a
 * fixed message, so no text of the error can reach an outbox file, and an
 * outbox that cannot be written leaves the upload's own outcome as the answer.
 */
export async function syncSession(
  deps: SessionSyncUploadDeps,
  binding: SessionSyncBinding,
  ref: SessionSyncRef,
  options: SyncSessionOptions = {},
): Promise<SessionSyncAttempt> {
  const refused = (runKind: SessionSyncRefusal["runKind"]): SessionSyncAttempt => ({
    outcome: { kind: "refused", runKind, message: REFUSAL_MESSAGES[runKind] },
    requeued: false,
  });
  const run = readStoredRun(ref.sessionDir);
  if (run.kind === "unattended" || run.kind === "external-agent") {
    // Fail closed: such a session is never sent, and an entry naming it is dropped.
    try {
      removeOutboxEntry(ref.sessionDir, deps.dataDir);
    } catch {
      // The entry could not be removed; it names a session that is refused again each time.
    }
    return refused(run.kind);
  }
  if (run.kind === "interactive" && !run.statedInteractive && !hasInteractiveRecord(deps, ref.sessionDir)) return refused("unconfirmed");
  let total: UploadOutcome | undefined;
  for (let round = 0; round < MAX_UPLOAD_ROUNDS; round += 1) {
    const before = readOutboxEntry(ref.sessionDir, deps.dataDir);
    let outcome: UploadOutcome;
    try {
      // A summary that cannot be read proves nothing about the run kind, so the session is not sent.
      outcome = run.kind === "unreadable" ? UNREADABLE_SUMMARY : await uploadOnce(deps, binding, ref, options.retryStopped === true);
    } catch {
      // A defect, not an expected condition. Its text may hold anything, so the outbox gets a fixed message.
      outcome = UNEXPECTED_FAILURE;
    }
    total = combined(total, outcome);
    if (outcome.kind === "failed" && options.discardFailure?.() === true) return { outcome: total, requeued: false };
    let queuedMeanwhile: boolean;
    try {
      queuedMeanwhile = recordOutcome(deps, ref.sessionDir, before, outcome);
    } catch {
      // The outbox could not be written. What the upload did stands; the entry is as it was and is tried again.
      return { outcome: total, requeued: false };
    }
    if (!queuedMeanwhile) return { outcome: total, requeued: false };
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
  /**
   * The checkout roots this process works in, as a session's summary names its
   * project path. The turn signal of an interactive session adds its own.
   */
  projectPaths?: readonly string[];
  /** Told the outcome of every upload the sender made. What it throws is dropped. */
  onOutcome?: (session: SessionSyncRef, outcome: UploadOutcome) => void;
  /**
   * Told when a session's outbox record changed without an upload: a turn was
   * queued (in every mode that records one), or its entry was dropped because
   * the checkout's mode is `off` or it is no longer connected. What it throws
   * is dropped.
   */
  onRecorded?: (session: SessionSyncRef) => void;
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
   * process exits. An upload the Hub has not answered by then is counted as a
   * failed attempt first, with the backoff that goes with it, so the next
   * process does not start by waiting for the same silence.
   */
  flush(deadlineMs: number): Promise<void>;
  /** Unsubscribe, clear the timers and abandon requests in flight. */
  stop(): void;
}

/** How long a process that is about to exit waits for its sender's flush. The one home of that deadline. */
export const SESSION_SYNC_EXIT_FLUSH_MS = 3_000;

const DEFAULT_DRAIN_DELAY_MS = 500;
const DEFAULT_START_DELAY_MS = 1_500;
/** How long after a session was found being uploaded by another process it is looked at again. */
const BUSY_RETRY_MS = 3 * OUTBOX_BACKOFF_BASE_MS;

/**
 * The stored time of the next attempt, never further ahead than the longest
 * backoff: a time beyond that was written by a clock that has since moved back,
 * and waiting for it would park the entry for as long as the clock was wrong.
 */
function nextAttemptMs(entry: OutboxEntry, nowMs: number): number | undefined {
  if (entry.nextAttemptAt === undefined) return undefined;
  const at = Date.parse(entry.nextAttemptAt);
  if (Number.isNaN(at)) return undefined;
  return at > nowMs + OUTBOX_BACKOFF_CAP_MS ? nowMs : at;
}

/**
 * Transport failures in a row after which a pass, or a run of `keryx sessions sync`, takes the Hub as not answering
 * and leaves its other sessions for later. One failure can be the session's own (an answer it cannot read, a request
 * that timed out), so the next session is still tried.
 */
export const HUB_UNREACHABLE_AFTER = 2;

/**
 * What one outcome says about the Hub, for the count of transport failures in a row: `unanswered` adds one, `answered`
 * ends the row, and `nothing` leaves it as it is. A refusal, a summary that cannot be read, a session another process
 * is uploading, a changed binding and a missing token are decided on this machine, so they say nothing about the Hub.
 * A stop and a failure with no code count as answers, although a stop repeated from the sync state and a failure
 * raised on this machine made no request: neither can be told from the Hub's own, and the cost is one more attempt.
 */
export function hubSignal(outcome: SessionSyncOutcome): "unanswered" | "answered" | "nothing" {
  if (outcome.kind === "refused" || outcome.kind === "unreadable") return "nothing";
  if (outcome.kind === "blocked") return outcome.reason === "binding-changed" || outcome.reason === "token-missing" ? "nothing" : "answered";
  if (outcome.kind !== "failed") return "answered";
  if (outcome.code === "transport") return "unanswered";
  return outcome.code === "busy" ? "nothing" : "answered";
}

const isDue = (entry: OutboxEntry, nowMs: number): boolean => (nextAttemptMs(entry, nowMs) ?? nowMs) <= nowMs;

type ResolvedBinding = SessionSyncBinding | "none" | "unreadable";

const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/, "");

/** The token one binding names was set for the Hub of the other: the same Hub address and the same variable. */
const sameHubAndToken = (a: SessionSyncBinding, b: SessionSyncBinding): boolean =>
  withoutTrailingSlash(a.url) === withoutTrailingSlash(b.url) && a.tokenEnv === b.tokenEnv;

/** The checkouts as one drain sees them: each binding is read once. */
class Checkouts {
  private readonly bindings = new Map<string, Promise<ResolvedBinding>>();

  constructor(
    /** The sender's own checkouts: resolved path to the path as it was given. */
    private readonly own: ReadonlyMap<string, string>,
    private readonly resolve: (projectPath: string) => Promise<ResolvedBinding>,
  ) {}

  bindingOf(projectPath: string): Promise<ResolvedBinding> {
    let binding = this.bindings.get(projectPath);
    if (binding === undefined) {
      binding = this.resolve(projectPath);
      this.bindings.set(projectPath, binding);
    }
    return binding;
  }

  /**
   * Whether this process acts on the entries of the checkout at `projectPath`:
   * one of its own, or one bound to the Hub and the token variable of one of
   * its own. For any other checkout the token in this environment was not set,
   * so its entries are neither sent nor removed nor waited for.
   */
  async handles(projectPath: string): Promise<boolean> {
    if (this.own.has(path.resolve(projectPath))) return true;
    const binding = await this.bindingOf(projectPath);
    if (typeof binding === "string") return false;
    for (const ownPath of this.own.values()) {
      const mine = await this.bindingOf(ownPath);
      if (typeof mine !== "string" && sameHubAndToken(mine, binding)) return true;
    }
    return false;
  }
}

class Sender implements SessionSyncSender {
  private readonly deps: SessionSyncUploadDeps;
  private readonly timers: SessionSyncTimers;
  private readonly resolveBinding: SessionSyncBindingResolver;
  private readonly onOutcome: SessionSyncSenderOptions["onOutcome"];
  private readonly onRecorded: SessionSyncSenderOptions["onRecorded"];
  /** The checkouts this process works in: resolved path to the path as it was given. */
  private readonly ownPaths = new Map<string, string>();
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
  /** The last drain met a session another process was uploading. */
  private busy = false;
  /** The upload on the wire, and whether a flush already counted it as unanswered. */
  private uploading: { session: SessionSyncRef; unanswered: boolean } | undefined;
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
    this.onRecorded = options.onRecorded;
    for (const projectPath of options.projectPaths ?? []) this.ownPaths.set(path.resolve(projectPath), projectPath);
    this.drainDelayMs = options.drainDelayMs ?? DEFAULT_DRAIN_DELAY_MS;
    this.startDelayMs = options.startDelayMs ?? DEFAULT_START_DELAY_MS;
  }

  start(): void {
    this.unsubscribe = subscribeSessionSync(this.onSignal);
    // Entries an earlier process left behind for this process's checkouts.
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
      const first = await Promise.race([this.settle().then(() => "settled" as const), expired]);
      if (first === "expired") this.countUnanswered();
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

  /**
   * The upload on the wire got no answer within a flush: one failed attempt,
   * written while the process can still write. Counted once per upload: the
   * failure of that same request, abandoned by `stop` or ended by its own
   * timeout, is not recorded again.
   */
  private countUnanswered(): void {
    const upload = this.uploading;
    if (upload === undefined || upload.unanswered) return;
    upload.unanswered = true;
    recordRetryableFailure(this.deps, upload.session.sessionDir, "transport", UNANSWERED_MESSAGE);
  }

  /** Returns at once and never throws (the signal's subscriber contract); the work is a task `flush` waits for. */
  private readonly onSignal = (signal: SessionSyncSignal): void => {
    // Unattended runs and external agents' runs are never synced, in any mode.
    if (signal.runKind !== "interactive") return;
    // A person drives a session of this checkout in this process: the checkout is one of its own.
    this.ownPaths.set(path.resolve(signal.projectPath), signal.projectPath);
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
    const session: SessionSyncRef = { sessionId: signal.sessionId, sessionDir: signal.sessionDir, projectPath: signal.projectPath };
    enqueueOutboxEntry(session, this.deps.dataDir, () => this.deps.now().toISOString());
    this.recorded(session);
    // D-a: `manual` records the turn and sends nothing; the command sends it.
    if (binding.mode === "auto") this.scheduleDrain(this.drainDelayMs);
  }

  private recorded(session: SessionSyncRef): void {
    try {
      this.onRecorded?.(session);
    } catch {
      // An observer's failure is its own.
    }
  }

  private async bindingOf(projectPath: string): Promise<ResolvedBinding> {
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
    let checkouts = this.checkouts();
    try {
      do {
        this.drainAgain = false;
        checkouts = this.checkouts();
        await this.drainOnce(checkouts);
      } while (this.drainAgain && !this.halted);
    } catch {
      // The outbox could not be listed or written. Its entries are untouched and the next drain reads them again.
    } finally {
      // Cleared before this promise settles, so a request arriving now starts a drain instead of joining a finished one.
      this.draining = undefined;
      await this.scheduleNext(checkouts).catch(() => {
        // Nothing to wait for can be read; the next queued turn schedules a drain.
      });
    }
  }

  private checkouts(): Checkouts {
    return new Checkouts(this.ownPaths, (projectPath) => this.bindingOf(projectPath));
  }

  /** Sessions are uploaded one after another. */
  private async drainOnce(checkouts: Checkouts): Promise<void> {
    this.requeued = false;
    this.busy = false;
    /** Hubs that gave no usable answer twice in a row in this pass: their other entries wait for the next one. */
    const unreachable = new Set<string>();
    /** Per Hub: transport failures since its last answer. One may be the session's own; a second one in a row is the Hub's. */
    const unanswered = new Map<string, number>();
    // Fewest failed attempts first, oldest first among those: an entry that keeps failing as `transport` cannot make
    // every pass skip the entries queued behind it for the same Hub.
    const entries = listOutboxEntries(this.deps.dataDir).entries
      .map((entry, index) => ({ entry, index }))
      .sort((a, b) => a.entry.attempts - b.entry.attempts || a.index - b.index)
      .map(({ entry }) => entry);
    for (const entry of entries) {
      if (this.halted) return;
      if (!isDue(entry, this.deps.now().getTime())) continue;
      // Another checkout's entry, for a Hub or a token variable that is not this process's: left exactly as it is.
      if (!(await checkouts.handles(entry.projectPath))) continue;
      const binding = await checkouts.bindingOf(entry.projectPath);
      // A binding that cannot be read proves nothing about the mode: the entry is left as it is.
      if (binding === "unreadable") continue;
      const session: SessionSyncRef = { sessionId: entry.sessionId, sessionDir: entry.sessionDir, projectPath: entry.projectPath };
      if (binding === "none" || binding.mode === "off") {
        // Off, or not connected any more: nothing is pending for this checkout, so nothing is shown as pending.
        if (removeOutboxEntry(entry.sessionDir, this.deps.dataDir)) this.recorded(session);
        continue;
      }
      // Entries of a `manual` project wait for the command.
      if (binding.mode !== "auto") continue;
      const hub = withoutTrailingSlash(binding.url);
      if (unreachable.has(hub)) continue;
      const upload = { session, unanswered: false };
      this.uploading = upload;
      let attempt: SessionSyncAttempt;
      try {
        // A failure is left out of the outbox when the sender abandoned the request itself, or a flush already counted it.
        attempt = await syncSession(this.deps, binding, session, { discardFailure: () => this.halted || upload.unanswered });
      } finally {
        this.uploading = undefined;
      }
      if (attempt.requeued) this.requeued = true;
      if (attempt.outcome.kind === "failed" && attempt.outcome.code === "busy") this.busy = true;
      const signal = hubSignal(attempt.outcome);
      if (signal === "unanswered") {
        const count = (unanswered.get(hub) ?? 0) + 1;
        unanswered.set(hub, count);
        if (count >= HUB_UNREACHABLE_AFTER) unreachable.add(hub);
      } else if (signal === "answered") {
        unanswered.delete(hub);
      }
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

  /**
   * After a drain: again soon when a session was queued meanwhile, else at the
   * earliest retry time still ahead among the entries this process acts on, and
   * no later than a look at a session another process was uploading.
   */
  private async scheduleNext(checkouts: Checkouts): Promise<void> {
    if (this.halted) return;
    if (this.requeued) {
      this.scheduleDrain(this.drainDelayMs);
      return;
    }
    if (this.busy) this.scheduleDrain(BUSY_RETRY_MS);
    const nowMs = this.deps.now().getTime();
    let earliest: number | undefined;
    for (const entry of listOutboxEntries(this.deps.dataDir).entries) {
      const at = nextAttemptMs(entry, nowMs);
      if (at === undefined || at <= nowMs || (earliest !== undefined && at >= earliest)) continue;
      if (await checkouts.handles(entry.projectPath)) earliest = at;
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
    }, Math.min(Math.max(0, delayMs), OUTBOX_BACKOFF_CAP_MS));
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
 * background. Start it once per process, with the checkout the process works in
 * as `projectPaths`, and call `flush` before the process exits. A sender that
 * knows no checkout of its own sends nothing until an interactive turn names one.
 */
export function startSessionSyncSender(options: SessionSyncSenderOptions = {}): SessionSyncSender {
  // The switch is read from the same environment the token is read from, so a test that injects its own is not affected by the process's.
  if ((options.env ?? process.env)[SESSION_SYNC_SWITCH_ENV] === "off") return INERT_SENDER;
  const sender = new Sender(options);
  sender.start();
  return sender;
}

/**
 * What a shell or the agent server runs when it exits, on a normal end and on
 * a signal alike: one flush of the sender the process holds at that moment,
 * bounded by `SESSION_SYNC_EXIT_FLUSH_MS`. The sender is read when the flush
 * runs, because a shell that fell back to a run nobody drives swapped its
 * sender for an inert one. A flush never rejects.
 */
export function sessionSyncExitFlush(sender: () => Pick<SessionSyncSender, "flush">): () => Promise<void> {
  return () => sender().flush(SESSION_SYNC_EXIT_FLUSH_MS);
}
