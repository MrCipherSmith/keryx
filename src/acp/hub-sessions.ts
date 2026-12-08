// `_keryx/hub_sessions` and `_keryx/hub_session_pull` (shell profile; hub-session-sync specification 5.4.2):
// the sessions stored on the Team Hub that the caller may read, and the restore of one of them as a new local
// session of the project the client names.
//
// Both requests are thin: the listing is `session/sync/hub-library.ts`, the restore is `session/sync/restore.ts`,
// and the connection of a checkout is the one both already use. This module checks the parameters, puts the rows
// and the outcomes into the wire shapes, and turns a question to a person into an answer the client can ask:
// a restore into another repository is not made until the client sends the same request again with
// `confirmRepositoryMismatch: true`, and until then nothing is created on this machine.
//
// A parameter of the wrong shape is an invalid-params error. Everything the Hub, the transport or the checkout's
// connection can refuse is an answer (`unavailable`, `refused`) with a reason from a closed set and a message for
// a person, never a thrown error. No answer holds a token: the library reads it from the environment variable the
// binding names, at request time, and its messages name that variable only.
//
// A request talks to the Hub for a bounded time: one deadline covers everything it asks the Hub, and it stops at
// once when the client cancels it or the connection ends (`cancel` and `close` of the handlers, the host's
// `signal`). Each of these is answered in the same refusal shape as any other failure. The listing reads a
// fixed number of pages; the answer has no mark for a list cut there.

import path from "node:path";
import { resolveProjectRoot } from "../session/paths";
import { collectCheckoutGitState, type CheckoutGitState } from "../session/sync/git-state";
import type { HubSyncFetch } from "../session/sync/hub-client";
import { connectHubLibrary, describeHubFailure, listHubSessions, type HubSessionRow } from "../session/sync/hub-library";
import { restoreHubSession, type RepositoryMismatchQuestion } from "../session/sync/restore";
import { hubBindingResolver, type SessionSyncBindingResolver } from "../session/sync/sender";
import { readInstallationId } from "../session/sync/state";
import { AcpError, invalidParams, type JsonRpcId } from "./jsonrpc";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { requireObjectParams, requireStringField } from "./protocol";

/** Longest `cwd` taken: the longest path the platforms keryx runs on accept. */
export const HUB_SESSION_CWD_MAX_LENGTH = 4096;
/** Longest Hub session identifier taken. The Hub's are 36 characters. */
export const HUB_SESSION_ID_MAX_LENGTH = 128;
/** What a Hub session identifier may hold: it becomes one segment of a request path. */
const HUB_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The longest one `_keryx/hub_sessions` request talks to the Hub, all its pages together. Shorter than a client
 * waits for the answer, so the client is told why instead of giving up on its own.
 */
export const HUB_SESSIONS_LIST_DEADLINE_MS = 20_000;
/** The longest one `_keryx/hub_session_pull` request downloads: the session, its context and every archive page together. */
export const HUB_SESSION_PULL_DEADLINE_MS = 120_000;
/** Pages of the listing one request reads: with the library's page size, 200 sessions. */
export const HUB_SESSIONS_LIST_MAX_PAGES = 2;

/** What the server gives the two requests. Everything but the first two members is the real thing when absent. */
export interface AcpHubSessionsHost {
  readonly requireInitialized: (method: string) => void;
  /** The data directory the connection's sessions are stored under. */
  readonly dataDir?: string | undefined;
  /** The environment the token variable is read from, at request time. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly resolveBinding?: SessionSyncBindingResolver;
  readonly fetch?: HubSyncFetch;
  readonly timeoutSignal?: (milliseconds: number) => AbortSignal;
  readonly now?: () => Date;
  /** Aborted when the connection ends: every request still talking to the Hub stops, as `close` stops it. */
  readonly signal?: AbortSignal;
  /** Builds the signal that ends a request after its deadline; tests pass their own. */
  readonly deadlineSignal?: (milliseconds: number) => AbortSignal;
  readonly collectGitState?: (projectPath: string) => Promise<CheckoutGitState | undefined>;
}

/** One stored session as `_keryx/hub_sessions` lists it. */
export interface AcpHubSession {
  /** The Hub session id: what `_keryx/hub_session_pull` takes. */
  id: string;
  title: string;
  ownerLabel: string;
  visibility: HubSessionRow["visibility"];
  /** The machine the session was written on. */
  machineLabel: string;
  /** The project path on that machine. */
  projectPath: string;
  syncedAt: string;
  git: { remote: string; branch: string; head: string; dirty: boolean };
  /** Archive lines the Hub holds. */
  lineCount: number;
  /** The session was uploaded by the installation this server runs in. */
  fromThisInstallation: boolean;
  /** The local session it was uploaded from; only with `fromThisInstallation`. */
  localSessionId?: string;
}

/** Why a list or a restore did not happen: `reason` is stable, `message` is one line for a person. */
export interface AcpHubRefusal {
  reason: string;
  message: string;
}

export type AcpHubSessionsResponse = { sessions: AcpHubSession[] } | { unavailable: AcpHubRefusal };

export type AcpHubSessionPullResponse =
  | { sessionId: string }
  /** The session was recorded in another repository; `current` is null for a checkout of no known repository. */
  | { confirm: { recorded: string; current: string | null } }
  | { refused: AcpHubRefusal };

/** `context.id` is the identifier of the request, by which it can be cancelled while it runs. */
export type AcpHubSessionsHandler = (params: unknown, context?: { readonly id?: JsonRpcId }) => Promise<unknown>;

export interface AcpHubSessionsHandlers {
  readonly requests: Readonly<Record<string, AcpHubSessionsHandler>>;
  /** Stops the request with this identifier if it is still running; whether one was. It answers as cancelled. */
  cancel(requestId: JsonRpcId): boolean;
  /** The connection ended: stops every request still running, and any that arrives later asks the Hub nothing. */
  close(): void;
}

/** Why a request stopped before the Hub had answered everything it asked. */
type EarlyEnd = "deadline" | "cancelled";

/** One request's bound on the time it talks to the Hub. */
interface RequestScope {
  /** Aborted at the deadline, when the request is cancelled and when the connection ends. */
  readonly signal: AbortSignal;
  /** The transport as the library takes it, every Hub request it makes bound to this scope. */
  readonly transport: { fetch?: HubSyncFetch; timeoutSignal: (milliseconds: number) => AbortSignal };
  ended(): EarlyEnd | undefined;
  /** The request has answered: it can no longer be cancelled. */
  finish(): void;
}

const ENDED = Symbol("ended");

function endOf(signal: AbortSignal): Promise<typeof ENDED> {
  return new Promise((resolve) => {
    if (signal.aborted) resolve(ENDED);
    else signal.addEventListener("abort", () => { resolve(ENDED); }, { once: true });
  });
}

function earlyEndRefusal(end: EarlyEnd, deadlineMs: number, what: { cancelled: string; late: string }): AcpHubRefusal {
  if (end === "cancelled") return { reason: "cancelled", message: `${what.cancelled} was cancelled before the Hub answered.` };
  return { reason: "hub-unreachable", message: `The Hub did not answer within ${deadlineMs / 1000} seconds, so ${what.late}. Check the connection and try again.` };
}

const LIST_WORDS = { cancelled: "Reading the sessions on the Hub", late: "the list was not read" };
const PULL_WORDS = { cancelled: "The restore", late: "nothing was restored" };

function refuseParams(message: string, data: Record<string, unknown>): never {
  const error = invalidParams(message, data);
  throw new AcpError(error.code, error.message, error.data);
}

/** `cwd` as the client sent it: an absolute path of a sane length with no control character. */
function requireCwd(obj: Record<string, unknown>, method: string): string {
  const cwd = requireStringField(obj, "cwd", method);
  // The value is not repeated in the error: it may be arbitrarily long.
  if (cwd.length > HUB_SESSION_CWD_MAX_LENGTH) refuseParams(`${method}: cwd is longer than ${HUB_SESSION_CWD_MAX_LENGTH} characters`, { field: "cwd" });
  if (!path.isAbsolute(cwd) || /\p{Cc}/u.test(cwd)) refuseParams(`${method}: cwd must be an absolute path`, { field: "cwd" });
  return cwd;
}

function requireHubSessionId(obj: Record<string, unknown>, method: string): string {
  const id = requireStringField(obj, "hubSessionId", method);
  if (id.length > HUB_SESSION_ID_MAX_LENGTH || !HUB_SESSION_ID.test(id)) {
    refuseParams(`${method}: hubSessionId must be a Hub session identifier of at most ${HUB_SESSION_ID_MAX_LENGTH} characters`, { field: "hubSessionId" });
  }
  return id;
}

function wireRow(row: HubSessionRow): AcpHubSession {
  return {
    id: row.id,
    title: row.title,
    ownerLabel: row.ownerLabel,
    visibility: row.visibility,
    machineLabel: row.machineLabel,
    projectPath: row.projectPath,
    syncedAt: row.syncedAt,
    git: { remote: row.git.remote, branch: row.git.branch, head: row.git.head, dirty: row.git.dirty },
    lineCount: row.lineCount,
    fromThisInstallation: row.fromThisInstallation,
    // Another installation's local identifier names nothing on this machine.
    ...(row.fromThisInstallation ? { localSessionId: row.localSessionId } : {}),
  };
}

/** The two requests, for the server's dispatch table. Built once per connection; it knows only which requests are still running. */
export function createHubSessionsHandlers(host: AcpHubSessionsHost): AcpHubSessionsHandlers {
  const env = (): Readonly<Record<string, string | undefined>> => host.env ?? process.env;
  // One resolver per connection: the real one reads the trusted copy of the binding for each call.
  const resolveBinding = host.resolveBinding ?? hubBindingResolver();
  const perRequestSignal = host.timeoutSignal ?? ((milliseconds: number) => AbortSignal.timeout(milliseconds));
  const deadlineSignal = host.deadlineSignal ?? ((milliseconds: number) => AbortSignal.timeout(milliseconds));
  const running = new Set<AbortController>();
  const byRequestId = new Map<string, AbortController>();
  let closed = false;
  const keyOf = (id: JsonRpcId | undefined): string | undefined => (id === undefined || id === null ? undefined : `${typeof id}:${id}`);

  function begin(id: JsonRpcId | undefined, deadlineMs: number): RequestScope {
    const cancelled = new AbortController();
    if (closed) cancelled.abort();
    running.add(cancelled);
    const key = keyOf(id);
    if (key !== undefined) byRequestId.set(key, cancelled);
    const deadline = deadlineSignal(deadlineMs);
    const signal = AbortSignal.any([deadline, cancelled.signal, ...(host.signal !== undefined ? [host.signal] : [])]);
    return {
      signal,
      transport: {
        ...(host.fetch !== undefined ? { fetch: host.fetch } : {}),
        timeoutSignal: (milliseconds) => {
          // A next page or a resend is not started once the scope ended, whatever the transport does with a signal.
          if (signal.aborted) throw new DOMException("The request ended before this was sent.", "AbortError");
          return AbortSignal.any([perRequestSignal(milliseconds), signal]);
        },
      },
      ended: () => (cancelled.signal.aborted || host.signal?.aborted === true ? "cancelled" : deadline.aborted ? "deadline" : undefined),
      finish: () => {
        running.delete(cancelled);
        if (key !== undefined && byRequestId.get(key) === cancelled) byRequestId.delete(key);
      },
    };
  }

  async function list(cwd: string, scope: RequestScope): Promise<AcpHubSessionsResponse> {
    const connection = await connectHubLibrary({ project: resolveProjectRoot(cwd), env: env(), resolveBinding, ...scope.transport });
    if ("reason" in connection) return { unavailable: { reason: connection.reason, message: connection.message } };
    const installationId = readInstallationId(host.dataDir);
    try {
      const listing = await listHubSessions(connection.target, { maxPages: HUB_SESSIONS_LIST_MAX_PAGES, ...(installationId !== undefined ? { installationId } : {}) });
      return { sessions: listing.rows.map(wireRow) };
    } catch (error) {
      const failure = describeHubFailure(error, { tokenEnv: connection.binding.tokenEnv });
      // Not a failure of the Hub: a defect, answered as an internal error by the dispatcher.
      if (failure === undefined) throw error;
      return { unavailable: { reason: failure.reason, message: failure.message } };
    }
  }

  async function handleList(params: unknown, context?: { readonly id?: JsonRpcId }): Promise<AcpHubSessionsResponse> {
    const method = KERYX_ACP_EXTENSION_METHODS.hubSessions;
    host.requireInitialized(method);
    const cwd = requireCwd(requireObjectParams(params, method), method);
    const scope = begin(context?.id, HUB_SESSIONS_LIST_DEADLINE_MS);
    const stopped = (): AcpHubSessionsResponse => ({ unavailable: earlyEndRefusal(scope.ended() ?? "cancelled", HUB_SESSIONS_LIST_DEADLINE_MS, LIST_WORDS) });
    try {
      if (scope.signal.aborted) return stopped();
      const listing = list(cwd, scope);
      // The listing only reads, so the answer does not wait for it once the scope ended; what it does afterwards
      // nobody takes, and its failure must not surface as an unhandled rejection.
      listing.catch(() => {});
      const first = await Promise.race([listing, endOf(scope.signal)]);
      return first === ENDED || scope.signal.aborted ? stopped() : first;
    } finally {
      scope.finish();
    }
  }

  async function handlePull(params: unknown, context?: { readonly id?: JsonRpcId }): Promise<AcpHubSessionPullResponse> {
    const method = KERYX_ACP_EXTENSION_METHODS.hubSessionPull;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const cwd = requireCwd(obj, method);
    const hubSessionId = requireHubSessionId(obj, method);
    const confirmed = obj["confirmRepositoryMismatch"];
    if (confirmed !== undefined && typeof confirmed !== "boolean") {
      refuseParams(`${method}: confirmRepositoryMismatch must be a boolean or omitted`, { field: "confirmRepositoryMismatch" });
    }
    const scope = begin(context?.id, HUB_SESSION_PULL_DEADLINE_MS);
    try {
      if (scope.signal.aborted) return { refused: earlyEndRefusal(scope.ended() ?? "cancelled", HUB_SESSION_PULL_DEADLINE_MS, PULL_WORDS) };
      // The restore asks at most once, and only after everything was downloaded and checked and before anything is written.
      let asked: RepositoryMismatchQuestion | undefined;
      // Waited for to its end, unlike the listing: an answer given while it still runs could be followed by a
      // session the client was told was not restored. Its Hub requests stop with the scope.
      const result = await restoreHubSession({
        hubSessionId,
        sourceCwd: cwd,
        ...(host.dataDir !== undefined ? { dataDir: host.dataDir } : {}),
        resolveBinding,
        env: env(),
        ...scope.transport,
        now: host.now ?? (() => new Date()),
        collectGitState: host.collectGitState ?? collectCheckoutGitState,
        confirmRepositoryMismatch: async (question) => {
          if (confirmed === true) return true;
          asked = question;
          return false;
        },
      });
      // A session that was written is reported, even when the scope ended while it was.
      if (result.kind === "restored") return { sessionId: result.session.id };
      if (result.reason === "repository-mismatch-declined" && asked !== undefined) {
        return { confirm: { recorded: asked.recorded, current: asked.current ?? null } };
      }
      const end = scope.ended();
      // The stopped request reads as a Hub that did not answer; the answer says what stopped it.
      if (end !== undefined && result.reason === "hub-unreachable") return { refused: earlyEndRefusal(end, HUB_SESSION_PULL_DEADLINE_MS, PULL_WORDS) };
      return { refused: { reason: result.reason, message: result.message } };
    } finally {
      scope.finish();
    }
  }

  return {
    cancel: (requestId) => {
      const key = keyOf(requestId);
      const controller = key === undefined ? undefined : byRequestId.get(key);
      if (controller === undefined) return false;
      controller.abort();
      return true;
    },
    close: () => {
      closed = true;
      for (const controller of running) controller.abort();
    },
    requests: {
      [KERYX_ACP_EXTENSION_METHODS.hubSessions]: handleList,
      [KERYX_ACP_EXTENSION_METHODS.hubSessionPull]: handlePull,
    },
  };
}
