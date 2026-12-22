// What `keryx sessions list` shows about the sync of one session, derived from
// the two records session sync keeps: the outbox entry and the sync state file.
// Reads only; no network.
//
// The second half is the process-local change feed the shells, the agent server
// and through it the desktop application show a sync indicator from: the places
// that start the sender report each upload outcome here, the status is derived
// again from the same two records, and listeners hear about it only when what a
// person would be shown changed.

import { terminalSafe } from "../../lib/terminal-safe";
import { readOutboxEntry } from "./outbox";
import { readSessionSyncState } from "./state";
import type { UploadBlockedReason } from "./uploader";

export type SessionSyncStatusState = "none" | "pending" | "synced" | "retrying" | "failing" | "blocked" | "stopped";

export interface SessionSyncStatus {
  state: SessionSyncStatusState;
  /** A short code: why syncing stopped, what blocks it, or the code of the last error. */
  reason?: string;
  /** The message that goes with `reason`. */
  detail?: string;
  /** Failed attempts so far; present whenever the session is queued. */
  attempts?: number;
  /** When the state was reached: the stop, the last error, the last queued turn or the last acknowledged upload. */
  at?: string;
}

const NONE: SessionSyncStatus = { state: "none" };

/**
 * The sync state of the session in `sessionDir`:
 *
 *   a stop record in the sync state     → `stopped`, whatever the outbox holds
 *   an outbox entry                     → its status (`pending`, `retrying`, `failing`, `blocked`)
 *   a sync state and no entry           → `synced`
 *   neither                             → `none`
 *
 * `synced` means that nothing is queued and nothing has stopped: every turn that asked for an upload
 * was acknowledged by the Hub. It does not say that the Hub holds the latest local line. Lines written
 * by something that queues no upload (an unattended run, a session that was never opened by a person)
 * are not on the Hub and leave this state as it is, and the two cannot be told apart here: the upload
 * form withholds and skips lines, so the local line count and the acknowledged sequence number are not
 * comparable. `at` is the time of the last acknowledged upload, and a caller that shows `synced`
 * should show that time beside it.
 *
 * Never throws: a record that cannot be read counts as absent, so one damaged
 * file cannot fail a listing.
 */
export function sessionSyncStatus(sessionDir: string, options: { dataDir?: string } = {}): SessionSyncStatus {
  try {
    const state = readSessionSyncState(sessionDir);
    if (state?.stopped !== undefined) {
      return { state: "stopped", reason: state.stopped.code, detail: state.stopped.message, at: state.stopped.at };
    }
    const entry = readOutboxEntry(sessionDir, options.dataDir);
    if (entry !== undefined) {
      return {
        state: entry.status,
        ...(entry.lastError !== undefined ? { reason: entry.lastError.code, detail: entry.lastError.message } : {}),
        attempts: entry.attempts,
        at: entry.lastError?.at ?? entry.enqueuedAt,
      };
    }
    return state !== undefined ? { state: "synced", at: state.updatedAt } : NONE;
  } catch {
    // Both readers already answer "absent" for an unusable file; this covers what they did not foresee.
    return NONE;
  }
}

// ── The change feed ─────────────────────────────────────────────────────────

/** A state in which the session's history is not reaching the Hub. */
export type SessionSyncProblemState = "retrying" | "failing" | "blocked" | "stopped";

const PROBLEM_STATES: ReadonlySet<SessionSyncStatusState> = new Set<SessionSyncStatusState>(["retrying", "failing", "blocked", "stopped"]);

export const isSessionSyncProblem = (state: SessionSyncStatusState): state is SessionSyncProblemState => PROBLEM_STATES.has(state);

/** One change of what is shown about the sync of the session in `sessionDir`. */
export interface SessionSyncStatusChange {
  sessionDir: string;
  status: SessionSyncStatus;
  /** What this process had been told about the session before this change. */
  before: {
    /** The state last notified; `none` when nothing was. */
    state: SessionSyncStatusState;
    /**
     * The problem notified since the session was last `synced` that it has not recovered from: what a change to
     * `synced` recovers from. `retrying` never replaces `failing`, `blocked` or `stopped` here.
     */
    problem?: SessionSyncProblemState;
    /** `synced` was notified for this session before, in this process. */
    synced: boolean;
  };
}

export type SessionSyncStatusListener = (change: SessionSyncStatusChange) => void;

interface Shown {
  state: SessionSyncStatusState;
  reason: string | undefined;
  problem: SessionSyncProblemState | undefined;
  synced: boolean;
}

const listeners = new Set<SessionSyncStatusListener>();
/** What was last notified, per session directory. One small record per session this process uploaded. */
const shown = new Map<string, Shown>();

/**
 * The problem a session has not recovered from after it turned `state`. `synced` spends it; `pending` between a
 * failure and the upload that follows keeps it; a retry after a block is still the block until an upload succeeds.
 */
function unrecovered(state: SessionSyncStatusState, earlier: SessionSyncProblemState | undefined): SessionSyncProblemState | undefined {
  if (state === "synced") return undefined;
  if (!isSessionSyncProblem(state)) return earlier;
  return state === "retrying" ? (earlier ?? state) : state;
}

/** Hear every change of a session's sync status in this process. Returns the function that ends the subscription. */
export function subscribeSessionSyncStatus(listener: SessionSyncStatusListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/**
 * Called where the sender is started, after every upload outcome: derives the
 * status of the session again and tells the listeners, synchronously, when its
 * state or reason differs from the last one they were told. A session retried
 * ten times for one reason is one notification. Never throws; what a listener
 * throws is dropped, so one observer cannot silence the others or the sender.
 */
export function noteSessionSyncOutcome(sessionDir: string, options: { dataDir?: string } = {}): void {
  const status = sessionSyncStatus(sessionDir, options);
  const last = shown.get(sessionDir);
  if (status.state === (last?.state ?? "none") && status.reason === last?.reason) return;
  const change: SessionSyncStatusChange = {
    sessionDir,
    status,
    before: { state: last?.state ?? "none", ...(last?.problem !== undefined ? { problem: last.problem } : {}), synced: last?.synced ?? false },
  };
  shown.set(sessionDir, {
    state: status.state,
    reason: status.reason,
    problem: unrecovered(status.state, last?.problem),
    synced: (last?.synced ?? false) || status.state === "synced",
  });
  for (const listener of [...listeners]) {
    try {
      listener(change);
    } catch {
      // An observer's failure is its own.
    }
  }
}

/** The sender's `onOutcome` for a process whose sessions live under `dataDir`. */
export function sessionSyncOutcomeObserver(dataDir?: string): (session: { sessionDir: string }) => void {
  return (session) => { noteSessionSyncOutcome(session.sessionDir, dataDir !== undefined ? { dataDir } : {}); };
}

/** How many listeners the feed has. For tests that prove a subscription was ended. */
export function sessionSyncStatusListenerCount(): number {
  return listeners.size;
}

/** Forget what was notified. For tests: the feed is one per process. */
export function resetSessionSyncStatusFeed(): void {
  shown.clear();
  listeners.clear();
}

// ── One line for a person ───────────────────────────────────────────────────

export interface SessionSyncLineOptions {
  /** Name of the environment variable the checkout's binding reads the token from, when the caller knows it. Never the token. */
  tokenEnv?: string;
}

/** Stands for the variable's name where the caller cannot say which one the binding names. */
const UNNAMED_TOKEN_ENV = "KERYX_HUB_TOKEN (or the variable this checkout's Hub binding names)";
const SYNC_NOW = "`keryx sessions sync` tries again now.";

/** What the person does about a block, beyond the uploader's own sentence: the wording of `keryx sessions sync` and of the shells' sync notices. */
export function blockedAction(reason: UploadBlockedReason, tokenEnv: string): string {
  switch (reason) {
    case "token-missing":
      return `Set the environment variable ${tokenEnv} to your personal Hub token.`;
    case "token-rejected":
      return `Set ${tokenEnv} to a personal token the Hub still accepts.`;
    case "personal-identity-required":
      return `A personal token created in the Hub web application under your own sign-in is needed; set ${tokenEnv} to it.`;
    case "project-scope-denied":
      return `Set ${tokenEnv} to a personal token that covers this project.`;
    case "sync-disabled-hub":
      return "Ask the Hub administrator to enable session sync for the Hub.";
    case "sync-disabled-project":
      return "Ask the Hub administrator to enable session sync for this project.";
    case "sync-disabled":
      return "Ask the Hub administrator whether session sync is disabled for the Hub or for this project.";
    case "session-quota-reached":
      return "The limit counts deleted sessions too, so `keryx sessions forget <id>` does not free room. Ask the Hub operator, or sync to another Hub.";
    case "access-denied":
    case "not-origin-installation":
    case "not-owner":
    case "binding-changed":
      return "";
  }
}

/** What the person does about a problem state, after the recorded message. */
function problemAction(status: SessionSyncStatus, tokenEnv: string): string {
  switch (status.state) {
    case "retrying":
      return "It is tried again later.";
    case "failing":
      return `It is tried again at a longer interval; ${SYNC_NOW}`;
    case "blocked": {
      // The outbox holds the uploader's block reason; a record written by anything else has no action of its own.
      const action: string | undefined = status.reason === undefined ? undefined : blockedAction(status.reason as UploadBlockedReason, tokenEnv);
      return [action, `Then ${SYNC_NOW}`].filter((part) => part !== undefined && part.length > 0).join(" ");
    }
    default:
      return "";
  }
}

/**
 * The line for a problem state: the state, the reason's code and the recorded
 * message, then what to do, in the wording of `keryx sessions sync`. Nothing
 * for `none`, `pending` and `synced`. Built only from the status: a code, the
 * uploader's own message and the NAME of a variable, so no token and no line
 * of history can be in it; whatever a damaged record holds is made safe to print.
 */
export function sessionSyncStatusText(status: SessionSyncStatus, options: SessionSyncLineOptions = {}): string | undefined {
  if (!isSessionSyncProblem(status.state)) return undefined;
  const reason = status.reason !== undefined ? ` (${status.reason})` : "";
  const detail = status.detail !== undefined && status.detail.length > 0 ? `: ${status.detail}` : "";
  const action = problemAction(status, options.tokenEnv ?? UNNAMED_TOKEN_ENV);
  return terminalSafe(`Session sync: ${status.state}${reason}${detail}${action.length > 0 ? ` ${action}` : ""}`).text;
}

export const SESSION_SYNC_SENT_LINE = "Session sync: sent to the Hub";

/**
 * The one line a change is worth, if any: the problem line for a problem state;
 * {@link SESSION_SYNC_SENT_LINE} for `synced` the first time in this process and
 * when it comes back from a problem state; nothing for `none`, `pending` and a
 * `synced` that follows an earlier one.
 */
export function sessionSyncStatusLine(change: SessionSyncStatusChange, options: SessionSyncLineOptions = {}): string | undefined {
  if (change.status.state === "synced") return !change.before.synced || change.before.problem !== undefined ? SESSION_SYNC_SENT_LINE : undefined;
  return sessionSyncStatusText(change.status, options);
}

/** The states a shell interrupts a person for; `retrying` and `pending` pass in silence. */
const NOTICE_STATES: ReadonlySet<SessionSyncStatusState> = new Set<SessionSyncStatusState>(["failing", "blocked", "stopped"]);

/** A shell's subscription to the sync notices of the session it has open. */
export interface SessionSyncNotices {
  /** Ends the subscription: nothing more is printed. */
  stop(): void;
  /**
   * Reads the sync status of the session the shell has open and prints its
   * problem line when the session is `failing`, `blocked` or `stopped` and this
   * subscription has not printed that state and reason for it. A shell calls it
   * after it switched to another session. Does nothing once stopped.
   */
  refresh(): void;
}

/**
 * A shell's notices about the session it has open: one line when that session
 * turns `failing`, `blocked` or `stopped`, and one when it is `synced` again
 * after one of those. `sessionDir` is asked each time, so a shell that switched
 * sessions hears about the one it shows now.
 *
 * The feed tells a change once per process, whoever listened. A problem that
 * was told before this subscription existed, or while another session was open,
 * is therefore read from the session's records instead: once here, and on each
 * `refresh()`. What a subscription printed for a session is remembered, so the
 * feed repeating that state and reason prints nothing.
 */
export function subscribeSessionSyncNotices(
  sessionDir: () => string | undefined,
  print: (line: string) => void,
  options: { dataDir?: string } = {},
): SessionSyncNotices {
  /** Per session directory: the problem this subscription printed and the session has not left. */
  const printed = new Map<string, string>();
  /** Session directories this subscription printed a problem for and has not said the recovery of. */
  const owed = new Set<string>();
  const keyOf = (status: SessionSyncStatus): string => `${status.state}\u0000${status.reason ?? ""}`;
  const printProblem = (dir: string, status: SessionSyncStatus): void => {
    const key = keyOf(status);
    if (printed.get(dir) === key) return;
    const line = sessionSyncStatusText(status);
    if (line === undefined) return;
    printed.set(dir, key);
    owed.add(dir);
    print(line);
  };
  let stopped = false;
  const refresh = (): void => {
    const dir = stopped ? undefined : sessionDir();
    if (dir === undefined) return;
    const status = sessionSyncStatus(dir, options);
    if (NOTICE_STATES.has(status.state)) printProblem(dir, status);
  };
  const unsubscribe = subscribeSessionSyncStatus((change) => {
    const { state } = change.status;
    // A problem this subscription printed from the records was never a change of the feed in this process, and a
    // silent state (`retrying`, `pending`) can lie between the problem and the upload that ends it.
    const printedProblem = owed.has(change.sessionDir);
    if (state === "synced") owed.delete(change.sessionDir);
    // A session that left its problem state can be told about the same problem again, open or not.
    if (!NOTICE_STATES.has(state)) printed.delete(change.sessionDir);
    if (change.sessionDir !== sessionDir()) return;
    if (NOTICE_STATES.has(state)) {
      printProblem(change.sessionDir, change.status);
      return;
    }
    const recovered = state === "synced"
      && (printedProblem || (change.before.problem !== undefined && NOTICE_STATES.has(change.before.problem)));
    if (recovered) print(SESSION_SYNC_SENT_LINE);
  });
  refresh();
  return {
    stop: () => {
      stopped = true;
      unsubscribe();
    },
    refresh,
  };
}

/**
 * Where a shell keeps the notices of its open session, from before it takes
 * input until it ends. The shell tells it two things: that the notices exist
 * (`attach`) and that another session became the open one (`sessionChanged`,
 * which prints the problem that session already has). A switch before the
 * notices exist, or after the shell ended, does nothing; `detach` stops them.
 */
export interface SessionSyncNoticesSlot {
  attach(notices: SessionSyncNotices): void;
  sessionChanged(): void;
  detach(): void;
}

export function sessionSyncNoticesSlot(): SessionSyncNoticesSlot {
  let current: SessionSyncNotices | undefined;
  return {
    attach: (notices) => {
      current?.stop();
      current = notices;
    },
    sessionChanged: () => { current?.refresh(); },
    detach: () => {
      current?.stop();
      current = undefined;
    },
  };
}
