// The "From Hub" group of a session picker, for both shells
// (docs/requirements/hub-session-sync/specification.md, section 5.4.2).
//
// A picker shows the local sessions of the checkout and, after them, the
// sessions stored on the Team Hub that the caller may read. This module loads
// that group and restores the row a person chose. It prints nothing and reads
// no key: the full-screen shell and the readline shell do, each in its own way.
//
// Nothing here throws to a shell. A checkout that is not connected, a missing
// or refused token, a Hub that does not answer and any other failure become a
// group that is `unavailable`, with a reason from a closed set and one line a
// person can act on; the local sessions stay usable beside it. A restore that
// cannot complete is `refused` the same way.
//
// A picker asks for what it shows: one page of the listing, in one request. A
// Hub that holds more says so under the rows, and `keryx sessions list --hub`
// is the full list.
//
// The wait for the Hub is bounded. When it ends the request is cancelled and
// the group is `no-answer`; an answer that still arrives is dropped, and nothing
// is written for it. The caller's own signal ends the wait, and a restore, the
// same way: a shell that is closing waits for neither.
//
// A session this installation uploaded, whose local session is still in the
// checkout, is not a row: the picker already offers it as the local session.
//
// Every text of a row was written by another machine and stored on the Hub.
// Here it is data: stripped of control and format characters, put on one line
// and cut to a fixed length before a shell shows it.
//
// Everything from outside is passed in: the checkout, the data directory, the
// binding resolver, the environment, the transport, the wait, the clock, the
// git state collector and the question to the person.

import { resolveProjectRoot } from "../paths";
import { createSession, listSessions, persistHistory, type SessionRecordedModel } from "../store";
import { collectCheckoutGitState, type CheckoutGitState } from "./git-state";
import type { HubSyncFetch } from "./hub-client";
import { connectHubLibrary, describeHubFailure, listHubSessions, type HubConnection, type HubConnectionRefusal, type HubFailureReason, type HubSessionRow } from "./hub-library";
import { oneLineText } from "./hub-text";
import { restoreHubSession, type RepositoryMismatchQuestion, type RestoreHubSessionInput, type RestoreRefusalReason } from "./restore";
import { hubBindingResolver, type SessionSyncBindingResolver } from "./sender";
import { readInstallationId } from "./state";

/** The heading both shells put over the group. */
export const HUB_PICKER_HEADING = "From Hub";
/** How long a picker waits for the Hub's list before it shows the reason line instead. */
export const HUB_PICKER_WAIT_MS = 4_000;
/** Rows a picker asks the Hub for: one page, and no more. The full list is `keryx sessions list --hub`. */
export const HUB_PICKER_PAGE_ROWS = 50;
/** The line under the rows when the Hub holds more sessions than the page. Short: a row of the switcher is cut at its width, and the command is the part to keep. */
export const HUB_PICKER_TRUNCATED_LINE = "the Hub holds more: keryx sessions list --hub";

const MAX_TITLE_CHARS = 56;
const MAX_NAME_CHARS = 32;
const MAX_MESSAGE_CHARS = 240;
const MAX_REPOSITORY_CHARS = 120;

// ── What a shell passes in ──────────────────────────────────────────────────

/** The checkout a picker is opened in, and the way from it to its Hub. */
export interface HubPickerCheckout {
  /** The checkout the shell runs in. */
  cwd: string;
  /** The data directory override, as `keryxDataDir` takes it. */
  dataDir?: string;
  resolveBinding: SessionSyncBindingResolver;
  /** The environment the token variable is read from, at request time. */
  env: Readonly<Record<string, string | undefined>>;
  fetch?: HubSyncFetch;
  timeoutSignal?: (milliseconds: number) => AbortSignal;
}

/** The checkout at `cwd` as a shell of this process sees it: the stored Hub binding and the process environment. */
export function hubPickerCheckout(cwd: string): HubPickerCheckout {
  return { cwd, resolveBinding: hubBindingResolver(), env: process.env };
}

export interface LoadHubPickerGroupInput extends HubPickerCheckout {
  /** The longest the list is waited for; {@link HUB_PICKER_WAIT_MS} when not given. */
  waitMs?: number;
  /** The signal that ends the wait; `AbortSignal.timeout` when not given. A test passes one it aborts itself. */
  waitSignal?: (milliseconds: number) => AbortSignal;
  /** Rows asked for, in one request; {@link HUB_PICKER_PAGE_ROWS} when not given. */
  pageRows?: number;
  /** The caller's own end of the wait (the picker was closed, the shell is exiting): the group is then `cancelled`. */
  signal?: AbortSignal;
  /**
   * The ids of the checkout's local sessions, from a caller that has already listed them for its own rows.
   * When not given they are listed here, once the Hub answered.
   */
  localSessionIds?: Iterable<string>;
}

// ── The group ───────────────────────────────────────────────────────────────

/** One stored session as a picker shows it. Every text is clean, on one line and bounded. */
export interface HubPickerRow {
  /** The Hub's identifier of the session, as the Hub wrote it: what a restore takes. Not for display. */
  hubSessionId: string;
  title: string;
  /** Owner, origin machine, synced time and visibility. */
  detail: string;
  /** Title and detail on one line. */
  label: string;
}

export type HubPickerUnavailableReason = HubConnectionRefusal["reason"] | HubFailureReason | "no-answer" | "cancelled" | "failed";

export type HubPickerGroup =
  /** `truncated`: the Hub holds more than the page. With no row, the page held only sessions listed as local. */
  | { kind: "rows"; rows: HubPickerRow[]; truncated: boolean }
  /** The Hub holds no session to offer; `shownAsLocal` of its sessions are local sessions of this checkout. */
  | { kind: "empty"; shownAsLocal: number }
  | { kind: "unavailable"; reason: HubPickerUnavailableReason; message: string };

/** The row a picker shows for one session of the Hub's list. Pure. */
export function hubPickerRowOf(row: HubSessionRow): HubPickerRow {
  const title = oneLineText(row.title, MAX_TITLE_CHARS) || "Untitled session";
  const owner = oneLineText(row.ownerLabel, MAX_NAME_CHARS) || "unknown owner";
  const machine = oneLineText(row.machineLabel, MAX_NAME_CHARS) || "unknown machine";
  const synced = oneLineText(row.syncedAt, 32).slice(0, 16).replace("T", " ") || "unknown time";
  // Anything but the one known value is shown as private: a row never claims more sharing than the Hub stated.
  const visibility = row.visibility === "project" ? "shared with the project" : "private";
  const detail = `${owner} · ${machine} · synced ${synced} · ${visibility}`;
  return { hubSessionId: row.id, title, detail, label: `${title}  ·  ${detail}` };
}

/** The one line a picker shows in place of rows; nothing when the group has rows. */
export function hubPickerGroupLine(group: HubPickerGroup): string | undefined {
  if (group.kind === "rows") return undefined;
  if (group.kind === "unavailable") return `not available: ${group.message}`;
  if (group.shownAsLocal === 0) return "no sessions on the Hub";
  return `no other sessions on the Hub (${group.shownAsLocal} of this installation ${group.shownAsLocal === 1 ? "is" : "are"} listed above as local)`;
}

const unavailable = (reason: HubPickerUnavailableReason, message: string): HubPickerGroup => ({
  kind: "unavailable",
  reason,
  message: oneLineText(message, MAX_MESSAGE_CHARS),
});

const NO_ANSWER = (milliseconds: number): string =>
  `The Hub did not answer within ${Math.max(1, Math.round(milliseconds / 1000))} seconds. Check the connection and open the list again.`;
const LIST_FAILED = "The sessions on the Hub could not be listed. Run `keryx sessions list --hub` to see why.";
const LIST_CANCELLED = "The list was closed before the Hub answered.";

/** `check`, ended by `signal` (a throw: the restore keeps the recorded model). */
function stoppable(check: NonNullable<RestoreHubSessionInput["isModelConfigured"]>, signal: AbortSignal | undefined): NonNullable<RestoreHubSessionInput["isModelConfigured"]> {
  if (signal === undefined) return check;
  return (recorded) => unlessStopped(Promise.resolve().then(() => check(recorded)), signal);
}

/**
 * The answer of `work`, or a throw of the signal's reason as soon as `signal` is aborted, whichever comes first.
 * Work that lost is left to end by itself, and what it then answers or throws is dropped.
 */
async function unlessStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let stop = (): void => {};
  const stoppedFirst = new Promise<never>((_resolve, reject) => {
    stop = () => { reject(signal.reason); };
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  try {
    return await Promise.race([work, stoppedFirst]);
  } finally {
    // The caller's signal outlives one restore: it keeps no listener of a restore that ended.
    signal.removeEventListener("abort", stop);
  }
}

/** Resolves when `signal` is aborted; at once when it already is. */
function aborted(signal: AbortSignal): Promise<"aborted"> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve("aborted");
    else signal.addEventListener("abort", () => { resolve("aborted"); }, { once: true });
  });
}

/** The Hub's rows as a group, without the sessions this installation uploaded that are still local sessions of the checkout. */
function groupOf(rows: readonly HubSessionRow[], truncated: boolean, localSessionIds: ReadonlySet<string>): HubPickerGroup {
  const offered = rows.filter((row) => !(row.fromThisInstallation && localSessionIds.has(row.localSessionId)));
  // A cut page with nothing to offer says nothing about the rest of the Hub: it is not `empty`.
  if (offered.length === 0 && !truncated) return { kind: "empty", shownAsLocal: rows.length };
  return { kind: "rows", rows: offered.map(hubPickerRowOf), truncated };
}

/** The group when the wait ended before the Hub answered: the caller ended it, or the bound did. */
function waitEnded(input: LoadHubPickerGroupInput, waitMs: number): HubPickerGroup {
  return input.signal?.aborted === true ? unavailable("cancelled", LIST_CANCELLED) : unavailable("no-answer", NO_ANSWER(waitMs));
}

async function listWithin(connection: HubConnection, input: LoadHubPickerGroupInput, deadline: AbortSignal, waitMs: number): Promise<HubPickerGroup> {
  const requestSignal = connection.target.timeoutSignal ?? ((milliseconds: number) => AbortSignal.timeout(milliseconds));
  const installationId = readInstallationId(input.dataDir);
  const listing = listHubSessions(
    // The request ends at its own timeout or at the end of the wait, whichever comes first.
    { ...connection.target, timeoutSignal: (milliseconds) => AbortSignal.any([requestSignal(milliseconds), deadline]) },
    // One page: a wait spent reading pages nobody sees is how a Hub that answers became `no-answer`.
    { pageSize: input.pageRows ?? HUB_PICKER_PAGE_ROWS, maxPages: 1, ...(installationId !== undefined ? { installationId } : {}) },
  );
  // After the wait nobody takes the listing's answer. The race has taken its failure too, so a request that
  // fails late surfaces nowhere.
  const first = await Promise.race([listing, aborted(deadline)]);
  if (first === "aborted") return waitEnded(input, waitMs);
  const localSessionIds = new Set(input.localSessionIds ?? listSessions(input.cwd, input.dataDir).map((summary) => summary.id));
  return groupOf(first.rows, first.truncated, localSessionIds);
}

/**
 * The "From Hub" group for the checkout at `input.cwd`: the stored sessions the
 * caller may read, `empty`, or `unavailable` with the reason. Waits at most
 * `waitMs`. Never throws.
 */
export async function loadHubPickerGroup(input: LoadHubPickerGroupInput): Promise<HubPickerGroup> {
  let tokenEnv: string | undefined;
  let deadline: AbortSignal | undefined;
  const waitMs = input.waitMs ?? HUB_PICKER_WAIT_MS;
  if (input.signal?.aborted === true) return waitEnded(input, waitMs);
  try {
    const connection = await connectHubLibrary({
      project: resolveProjectRoot(input.cwd),
      env: input.env,
      resolveBinding: input.resolveBinding,
      ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
      ...(input.timeoutSignal !== undefined ? { timeoutSignal: input.timeoutSignal } : {}),
    });
    if ("reason" in connection) return unavailable(connection.reason, connection.message);
    tokenEnv = connection.binding.tokenEnv;
    const bound = (input.waitSignal ?? ((milliseconds: number) => AbortSignal.timeout(milliseconds)))(waitMs);
    deadline = input.signal !== undefined ? AbortSignal.any([bound, input.signal]) : bound;
    return await listWithin(connection, input, deadline, waitMs);
  } catch (error) {
    // A request cut off by the end of the wait fails as a transport error; it is the wait that ended.
    if (deadline?.aborted === true) return waitEnded(input, waitMs);
    const failure = describeHubFailure(error, tokenEnv !== undefined ? { tokenEnv } : {});
    // Not a failure of the Hub: a defect. A picker still opens; the error's text may hold a path and is not repeated.
    return failure === undefined ? unavailable("failed", LIST_FAILED) : unavailable(failure.reason, failure.message);
  }
}

// ── Restoring the chosen row ────────────────────────────────────────────────

export interface RestoreFromPickerInput extends HubPickerCheckout {
  /** The Hub session of the chosen row. */
  hubSessionId: string;
  /** Asked once, and only when the session was recorded in another repository. `false` creates nothing. */
  confirmRepositoryMismatch: (question: RepositoryMismatchQuestion) => Promise<boolean>;
  /** The system clock when not given. */
  now?: () => Date;
  /** The real collector when not given. It is handed the caller's `signal`, to end what it runs. */
  collectGitState?: (projectPath: string, signal?: AbortSignal) => Promise<CheckoutGitState | undefined>;
  /** The caller's stop (the shell is exiting): requests end at once, and no session is written after it. */
  signal?: AbortSignal;
  /**
   * Whether this machine can run the provider and model the session was recorded with
   * (`RestoreHubSessionInput.isModelConfigured`). Without it the recorded pair is adopted as it is.
   */
  isModelConfigured?: RestoreHubSessionInput["isModelConfigured"];
  /** The store's write path; the real one when not given. A test passes one that stops the caller mid-write. */
  store?: NonNullable<RestoreHubSessionInput["store"]>;
}

export type RestoreFromPickerRefusalReason = Exclude<RestoreRefusalReason, "repository-mismatch-declined"> | "cancelled" | "failed";

export type RestoreFromPickerResult =
  /** A new local session of the checkout; `title` is clean and bounded. */
  | {
      kind: "opened"; sessionId: string; sessionDir: string; title: string;
      /** Set when the session starts on this machine's default model: the pair it was recorded with (`modelUnavailableLine`). */
      modelUnavailable?: SessionRecordedModel;
    }
  /** The person answered no to the question about the repository. Nothing was created. */
  | { kind: "declined" }
  | { kind: "refused"; reason: RestoreFromPickerRefusalReason; message: string };

const RESTORE_FAILED = "The session could not be restored, and nothing was kept. Run `keryx sessions pull <id>` to see why.";
const RESTORE_CANCELLED: RestoreFromPickerResult = { kind: "refused", reason: "cancelled", message: "The restore was stopped before it completed, and nothing was kept." };

/** What a person is asked before a session recorded in another repository is restored here. One clean line. */
export function describeRepositoryMismatch(question: RepositoryMismatchQuestion): string {
  const recorded = oneLineText(question.recorded, MAX_REPOSITORY_CHARS);
  const here = question.current === undefined ? "is not a checkout of a known repository" : `is a checkout of ${oneLineText(question.current, MAX_REPOSITORY_CHARS)}`;
  return `This session was recorded in the repository ${recorded}, and this checkout ${here}. Restore it here anyway?`;
}

/**
 * Restore the Hub session of a chosen row as a new local session of the
 * checkout at `input.cwd`. The question about another repository is asked
 * before anything is created. Never throws: what cannot complete is `refused`
 * with a reason and one line for the person, and nothing is left behind.
 */
export async function restoreFromPicker(input: RestoreFromPickerInput): Promise<RestoreFromPickerResult> {
  const { signal } = input;
  // Read through a function each time: the signal changes while the restore is awaited.
  const stopped = (): boolean => signal?.aborted === true;
  if (stopped()) return RESTORE_CANCELLED;
  const requestSignal = input.timeoutSignal ?? ((milliseconds: number) => AbortSignal.timeout(milliseconds));
  const collectGitState = input.collectGitState ?? collectCheckoutGitState;
  const store = input.store ?? { createSession, persistHistory };
  try {
    const result = await restoreHubSession({
      hubSessionId: input.hubSessionId,
      sourceCwd: input.cwd,
      ...(input.dataDir !== undefined ? { dataDir: input.dataDir } : {}),
      resolveBinding: input.resolveBinding,
      env: input.env,
      ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
      // Each request ends at its own timeout or at the caller's stop, whichever comes first.
      ...(signal !== undefined
        ? { timeoutSignal: (milliseconds: number) => AbortSignal.any([requestSignal(milliseconds), signal]) }
        : input.timeoutSignal !== undefined ? { timeoutSignal: input.timeoutSignal } : {}),
      now: input.now ?? (() => new Date()),
      // A stop does not wait for git: the collector is handed the signal to end its processes, and the
      // restore goes on without its answer.
      collectGitState: async (projectPath) => {
        if (signal === undefined) return collectGitState(projectPath);
        signal.throwIfAborted();
        const state = await unlessStopped(collectGitState(projectPath, signal), signal);
        signal.throwIfAborted();
        return state;
      },
      // Checked last, right before the first byte is written: a stop that lands while the history is read or
      // converted still keeps the session from being created. The restore answers the throw as `write-failed`
      // with nothing kept, which reads as cancelled below.
      ...(signal !== undefined
        ? { store: { createSession: (options: Parameters<typeof createSession>[0]) => { signal.throwIfAborted(); return store.createSession(options); }, persistHistory: store.persistHistory } }
        : input.store !== undefined ? { store } : {}),
      confirmRepositoryMismatch: input.confirmRepositoryMismatch,
      // The check does not hold the restore past the caller's stop: a stopped check is "cannot tell", and the
      // stop is then answered at the write.
      ...(input.isModelConfigured !== undefined ? { isModelConfigured: stoppable(input.isModelConfigured, signal) } : {}),
    });
    // A session written before the stop exists, and is answered as what it is.
    if (stopped() && result.kind !== "restored") return RESTORE_CANCELLED;
    if (result.kind === "restored") {
      return {
        kind: "opened", sessionId: result.session.id, sessionDir: result.sessionDir, title: oneLineText(result.session.title, MAX_TITLE_CHARS) || "Untitled session",
        ...(result.modelUnavailable !== undefined ? { modelUnavailable: result.modelUnavailable } : {}),
      };
    }
    if (result.reason === "repository-mismatch-declined") return { kind: "declined" };
    return { kind: "refused", reason: result.reason, message: oneLineText(result.message, MAX_MESSAGE_CHARS) };
  } catch {
    if (stopped()) return RESTORE_CANCELLED;
    // `restoreHubSession` throws only for a defect, before the session is written or after its directory was removed.
    // The shell keeps its current session; the error's text may hold a path and is not repeated.
    return { kind: "refused", reason: "failed", message: RESTORE_FAILED };
  }
}
