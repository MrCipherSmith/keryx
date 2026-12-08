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

import path from "node:path";
import { resolveProjectRoot } from "../session/paths";
import { collectCheckoutGitState, type CheckoutGitState } from "../session/sync/git-state";
import type { HubSyncFetch } from "../session/sync/hub-client";
import { connectHubLibrary, describeHubFailure, listHubSessions, type HubSessionRow } from "../session/sync/hub-library";
import { restoreHubSession, type RepositoryMismatchQuestion } from "../session/sync/restore";
import { hubBindingResolver, type SessionSyncBindingResolver } from "../session/sync/sender";
import { readInstallationId } from "../session/sync/state";
import { AcpError, invalidParams } from "./jsonrpc";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { requireObjectParams, requireStringField } from "./protocol";

/** Longest `cwd` taken: the longest path the platforms keryx runs on accept. */
export const HUB_SESSION_CWD_MAX_LENGTH = 4096;
/** Longest Hub session identifier taken. The Hub's are 36 characters. */
export const HUB_SESSION_ID_MAX_LENGTH = 128;
/** What a Hub session identifier may hold: it becomes one segment of a request path. */
const HUB_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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

export type AcpHubSessionsHandler = (params: unknown) => Promise<unknown>;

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

/** The two requests, for the server's dispatch table. Built once per connection; it holds no state. */
export function createHubSessionsHandlers(host: AcpHubSessionsHost): { readonly requests: Readonly<Record<string, AcpHubSessionsHandler>> } {
  const env = (): Readonly<Record<string, string | undefined>> => host.env ?? process.env;
  // One resolver per connection: the real one reads the trusted copy of the binding for each call.
  const resolveBinding = host.resolveBinding ?? hubBindingResolver();
  const transport = {
    ...(host.fetch !== undefined ? { fetch: host.fetch } : {}),
    ...(host.timeoutSignal !== undefined ? { timeoutSignal: host.timeoutSignal } : {}),
  };

  async function handleList(params: unknown): Promise<AcpHubSessionsResponse> {
    const method = KERYX_ACP_EXTENSION_METHODS.hubSessions;
    host.requireInitialized(method);
    const cwd = requireCwd(requireObjectParams(params, method), method);
    const connection = await connectHubLibrary({ project: resolveProjectRoot(cwd), env: env(), resolveBinding, ...transport });
    if ("reason" in connection) return { unavailable: { reason: connection.reason, message: connection.message } };
    const installationId = readInstallationId(host.dataDir);
    try {
      const listing = await listHubSessions(connection.target, installationId !== undefined ? { installationId } : {});
      return { sessions: listing.rows.map(wireRow) };
    } catch (error) {
      const failure = describeHubFailure(error, { tokenEnv: connection.binding.tokenEnv });
      // Not a failure of the Hub: a defect, answered as an internal error by the dispatcher.
      if (failure === undefined) throw error;
      return { unavailable: { reason: failure.reason, message: failure.message } };
    }
  }

  async function handlePull(params: unknown): Promise<AcpHubSessionPullResponse> {
    const method = KERYX_ACP_EXTENSION_METHODS.hubSessionPull;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const cwd = requireCwd(obj, method);
    const hubSessionId = requireHubSessionId(obj, method);
    const confirmed = obj["confirmRepositoryMismatch"];
    if (confirmed !== undefined && typeof confirmed !== "boolean") {
      refuseParams(`${method}: confirmRepositoryMismatch must be a boolean or omitted`, { field: "confirmRepositoryMismatch" });
    }
    // The restore asks at most once, and only after everything was downloaded and checked and before anything is written.
    let asked: RepositoryMismatchQuestion | undefined;
    const result = await restoreHubSession({
      hubSessionId,
      sourceCwd: cwd,
      ...(host.dataDir !== undefined ? { dataDir: host.dataDir } : {}),
      resolveBinding,
      env: env(),
      ...transport,
      now: host.now ?? (() => new Date()),
      collectGitState: host.collectGitState ?? collectCheckoutGitState,
      confirmRepositoryMismatch: async (question) => {
        if (confirmed === true) return true;
        asked = question;
        return false;
      },
    });
    if (result.kind === "restored") return { sessionId: result.session.id };
    if (result.reason === "repository-mismatch-declined" && asked !== undefined) {
      return { confirm: { recorded: asked.recorded, current: asked.current ?? null } };
    }
    return { refused: { reason: result.reason, message: result.message } };
  }

  return {
    requests: {
      [KERYX_ACP_EXTENSION_METHODS.hubSessions]: handleList,
      [KERYX_ACP_EXTENSION_METHODS.hubSessionPull]: handlePull,
    },
  };
}
