// Reading and owning the sessions stored on the Team Hub, from the client side
// (docs/requirements/hub-session-sync/protocol.md): list what the caller may see,
// share or hide one, delete one, turn what a person typed into a Hub session id,
// and say in words a person can act on why a call failed.
//
// This module prints nothing and reads no argument vector; the commands do.
// The transport is injected (`fetch`, `timeoutSignal`) and the token is read from
// `target.env[binding.tokenEnv]` for each request by the Hub client; it is never
// returned, logged or put into a message here.
//
// The caller's own principal id is not known to the client, so ownership is
// never guessed: a row carries the owner's id and label as the Hub wrote them,
// and `fromThisInstallation`, which is true only when the row's origin
// installation is the one passed in. Whether the caller may change a session is
// decided by the Hub, and the Hub's refusal is `not-owner`.

import {
  SESSION_LIST_DEFAULT_LIMIT,
  SESSION_LIST_MAX_LIMIT,
  type SessionTombstone,
  type SessionVisibility,
  type SessionSyncErrorCode,
  type SyncedSession,
  type SyncedSessionGit,
} from "../../hub/session-sync/contract";
import { sessionDir } from "../paths";
import { listSessions, shortSessionId } from "../store";
import { HubSyncClient, HubSyncRequestError, HubSyncTokenMissingError, HubSyncTransportError, type HubSyncFetch } from "./hub-client";
import { removeOutboxEntry } from "./outbox";
import { terminalSafe } from "../../lib/terminal-safe";
import type { SessionSyncBinding, SessionSyncBindingResolver } from "./sender";
import { readSessionSyncState, writeSessionSyncStop } from "./state";
import { withSessionUploadLock } from "./uploader";

/** Rows asked for in one page of the listing. */
export const HUB_LIBRARY_PAGE_SIZE = SESSION_LIST_DEFAULT_LIMIT;
/** Pages read before the listing stops and says it was cut: with the page size, 5000 sessions of one project. */
export const HUB_LIBRARY_MAX_PAGES = 50;

/** Longest part of the Hub's own message repeated to a person. */
const MAX_HUB_MESSAGE_CHARS = 200;

/** What the library needs from a checkout's Hub binding and the process around it. */
export interface HubLibraryTarget {
  binding: { url: string; projectId: string; tokenEnv: string };
  /** The environment the token variable is read from, at request time. */
  env: Readonly<Record<string, string | undefined>>;
  fetch?: HubSyncFetch;
  timeoutSignal?: (milliseconds: number) => AbortSignal;
}

function clientOf(target: HubLibraryTarget): HubSyncClient {
  return new HubSyncClient({
    hubUrl: target.binding.url,
    projectId: target.binding.projectId,
    token: () => target.env[target.binding.tokenEnv],
    ...(target.fetch !== undefined ? { fetch: target.fetch } : {}),
    ...(target.timeoutSignal !== undefined ? { timeoutSignal: target.timeoutSignal } : {}),
  });
}

// ── Listing ─────────────────────────────────────────────────────────────────

/** One stored session as a list shows it. */
/** The checkout is connected and its token is present: what the library calls take. */
export interface HubConnection {
  binding: SessionSyncBinding;
  target: HubLibraryTarget;
}

/** Why a checkout cannot reach its Hub before any request is made. */
export interface HubConnectionRefusal {
  reason: "binding-unreadable" | "not-connected" | "token-missing";
  message: string;
}

export interface ConnectHubLibraryInput {
  /** The checkout root the binding is looked up for. */
  project: string;
  env: Readonly<Record<string, string | undefined>>;
  resolveBinding: SessionSyncBindingResolver;
  fetch?: HubSyncFetch;
  timeoutSignal?: (milliseconds: number) => AbortSignal;
}

/**
 * The Hub, the project and the token of a checkout, or the reason one of them is missing. Makes no request. The
 * message names the token variable and never its value.
 */
export async function connectHubLibrary(input: ConnectHubLibraryInput): Promise<HubConnection | HubConnectionRefusal> {
  const project = terminalSafe(input.project).text;
  let binding: SessionSyncBinding | undefined;
  try {
    binding = await input.resolveBinding(input.project);
  } catch {
    // A binding that exists and cannot be used; whatever was thrown may hold a path or file content.
    return { reason: "binding-unreadable", message: `The Hub connection of this checkout (${project}) cannot be read. Connect it again with \`keryx hub connect\`.` };
  }
  if (binding === undefined) {
    return { reason: "not-connected", message: `This checkout (${project}) is not connected to a Team Hub. Connect it with \`keryx hub connect\`.` };
  }
  const token = input.env[binding.tokenEnv];
  if (token === undefined || token.length === 0) {
    return { reason: "token-missing", message: `No Hub token found in the environment variable ${binding.tokenEnv}. Set it to your personal Hub token and try again.` };
  }
  return {
    binding,
    target: {
      binding: { url: binding.url, projectId: binding.projectId, tokenEnv: binding.tokenEnv },
      env: input.env,
      ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
      ...(input.timeoutSignal !== undefined ? { timeoutSignal: input.timeoutSignal } : {}),
    },
  };
}

export interface HubSessionRow {
  /** The Hub session id: what `pull`, `share` and `forget` take. */
  id: string;
  title: string;
  ownerLabel: string;
  ownerId: string;
  visibility: SessionVisibility;
  /** The machine the session was written on. */
  machineLabel: string;
  /** The project path on that machine. */
  projectPath: string;
  /** The installation that uploaded it. */
  installationId: string;
  localSessionId: string;
  syncedAt: string;
  git: SyncedSessionGit;
  generation: number;
  /** Archive lines the Hub holds. */
  lineCount: number;
  /** The row's origin installation is the one given to `listHubSessions`; false when none was given. */
  fromThisInstallation: boolean;
}

export interface HubSessionListing {
  rows: HubSessionRow[];
  /** The page bound was reached while the Hub still had more: the list is not complete. */
  truncated: boolean;
  /** Pages read. */
  pages: number;
}

export interface ListHubSessionsOptions {
  /** Rows asked for per page; clamped to what the Hub accepts. */
  pageSize?: number;
  /** Most pages read; default {@link HUB_LIBRARY_MAX_PAGES}. */
  maxPages?: number;
  /** This installation's identifier, for `fromThisInstallation`. */
  installationId?: string;
}

function toRow(session: SyncedSession, installationId: string | undefined): HubSessionRow {
  return {
    id: session.id,
    title: session.title,
    ownerLabel: session.ownerLabel,
    ownerId: session.ownerId,
    // Anything but the one known value is private: a row never claims more sharing than the Hub stated, and
    // never holds text of the Hub's choosing where a shell prints one of two words.
    visibility: session.visibility === "project" ? "project" : "private",
    machineLabel: session.origin.machineLabel,
    projectPath: session.origin.projectPath,
    installationId: session.origin.installationId,
    localSessionId: session.origin.localSessionId,
    syncedAt: session.syncedAt,
    git: session.git,
    generation: session.generation,
    lineCount: session.nextSeq,
    fromThisInstallation: installationId !== undefined && session.origin.installationId === installationId,
  };
}

/** Every session the caller may see in the project, one page after another, up to the page bound. */
export async function listHubSessions(target: HubLibraryTarget, options: ListHubSessionsOptions = {}): Promise<HubSessionListing> {
  const client = clientOf(target);
  const limit = Math.min(Math.max(Math.trunc(options.pageSize ?? HUB_LIBRARY_PAGE_SIZE), 1), SESSION_LIST_MAX_LIMIT);
  const maxPages = Math.max(Math.trunc(options.maxPages ?? HUB_LIBRARY_MAX_PAGES), 1);
  const rows: HubSessionRow[] = [];
  let cursor: string | undefined;
  let pages = 0;
  while (pages < maxPages) {
    const page = await client.listSessions({ limit, ...(cursor !== undefined ? { cursor } : {}) });
    pages += 1;
    if (!Array.isArray(page.sessions)) throw new HubSyncTransportError("GET synced-sessions", "invalid-response", "the answer holds no list of sessions");
    for (const session of page.sessions) rows.push(toRow(session, options.installationId));
    const next = typeof page.nextCursor === "string" && page.nextCursor.length > 0 ? page.nextCursor : undefined;
    if (next === undefined) return { rows, truncated: false, pages };
    // A Hub that answers the cursor it was just given would be read until the bound; stop at once.
    if (next === cursor) return { rows, truncated: true, pages };
    cursor = next;
  }
  return { rows, truncated: true, pages };
}

// ── Owner operations ────────────────────────────────────────────────────────

/** Owner only: the session, now with the given visibility. */
export async function shareHubSession(target: HubLibraryTarget, hubSessionId: string, visibility: SessionVisibility): Promise<HubSessionRow> {
  return toRow(await clientOf(target).setVisibility(hubSessionId, visibility), undefined);
}

/**
 * Owner only: deletes the Hub copy for good and touches nothing on this machine. A command that also has local
 * sessions of it uses {@link forgetHubSessionAndStopSync}, which stops their sync as well.
 */
export function forgetHubSession(target: HubLibraryTarget, hubSessionId: string): Promise<SessionTombstone> {
  return clientOf(target).deleteSession(hubSessionId);
}

/**
 * After the Hub copy of a session is gone: record in the local session's sync
 * state that it was deleted, and drop its outbox entry, so that no later turn
 * sends it. Only the sync state of the session is written. `false`, with
 * nothing changed, when the directory has no usable sync state.
 *
 * Reads the state and writes it back, so the caller holds the upload lock of
 * the directory: an upload that read the state earlier would otherwise write
 * its own copy over the stop.
 */
function recordHubSessionForgotten(sessionDirectory: string, dataDir?: string): boolean {
  if (readSessionSyncState(sessionDirectory) === undefined) return false;
  writeSessionSyncStop(sessionDirectory, { code: "session-deleted", message: "Deleted from the Hub by its owner with `keryx sessions forget`." });
  // Dropped after the stop is on disk: a turn queued in between finds the stop and is not sent.
  removeOutboxEntry(sessionDirectory, dataDir);
  return true;
}

export type HubSessionForgetOutcome =
  | {
      kind: "forgotten";
      /** The Hub, or every local session of it, already said it was deleted. */
      alreadyDeleted: boolean;
      /** Per directory given: whether a stop was recorded; false for one that has no usable sync state. */
      localSessions: { sessionDir: string; stopped: boolean }[];
    }
  /** An upload of one of the local sessions holds its lock: nothing was deleted and nothing was written. */
  | { kind: "upload-running" };

/** `work` while this process holds the upload lock of every directory; not run when one of them is held elsewhere. */
async function whileNoUploadRuns<T>(directories: readonly string[], dataDir: string | undefined, work: () => Promise<T>): Promise<{ held: true; value: T } | { held: false }> {
  const [first, ...rest] = directories;
  if (first === undefined) return { held: true, value: await work() };
  const locked = await withSessionUploadLock(first, dataDir, () => whileNoUploadRuns(rest, dataDir, work));
  return locked.held ? locked.value : { held: false };
}

/**
 * Owner only: deletes the Hub copy of a session and stops the sync of the local sessions in `sessionDirectories`
 * (see {@link localSessionDirsOfHubSession}). The delete and every stop record are made while the upload locks of
 * those sessions are held, so no upload can be between reading its state and writing it back: one that runs is not
 * waited for, and the answer is `upload-running` with the Hub not asked. A Hub that answers the session is already
 * deleted is the state that was asked for; any other refusal is thrown as the Hub client throws it, before a stop
 * is written.
 */
export async function forgetHubSessionAndStopSync(
  target: HubLibraryTarget,
  hubSessionId: string,
  sessionDirectories: readonly string[],
  dataDir?: string,
): Promise<HubSessionForgetOutcome> {
  // One order for every caller, so two of them cannot each hold a lock the other waits for.
  const directories = [...new Set(sessionDirectories)].sort();
  const locked = await whileNoUploadRuns(directories, dataDir, async (): Promise<HubSessionForgetOutcome> => {
    // The Hub answers a second delete with the same tombstone, so it cannot tell the two apart: a local session
    // that already records the deletion does.
    const recordedBefore = directories.length > 0 && directories.every((directory) => readSessionSyncState(directory)?.stopped?.code === "session-deleted");
    let refusedAsDeleted = false;
    try {
      await forgetHubSession(target, hubSessionId);
    } catch (error) {
      if (!(error instanceof HubSyncRequestError) || error.code !== "session-deleted") throw error;
      refusedAsDeleted = true;
    }
    return {
      kind: "forgotten",
      alreadyDeleted: refusedAsDeleted || recordedBefore,
      localSessions: sessionDirectories.map((directory) => ({ sessionDir: directory, stopped: recordHubSessionForgotten(directory, dataDir) })),
    };
  });
  return locked.held ? locked.value : { kind: "upload-running" };
}

/** The directories of this checkout's local sessions whose sync state names the Hub session. */
export function localSessionDirsOfHubSession(cwd: string, dataDir: string | undefined, hubSessionId: string): string[] {
  return listSessions(cwd, dataDir)
    .map((summary) => sessionDir(cwd, summary.id, dataDir))
    .filter((directory) => readSessionSyncState(directory)?.hubSessionId === hubSessionId);
}

// ── Identifiers ─────────────────────────────────────────────────────────────

export type HubLibraryErrorReason = "ambiguous-session-id" | "session-not-synced" | "empty-session-id";

/** A person's identifier cannot be turned into a Hub session id. The message says what to do. */
export class HubLibraryError extends Error {
  readonly reason: HubLibraryErrorReason;

  constructor(reason: HubLibraryErrorReason, message: string) {
    super(message);
    this.name = "HubLibraryError";
    this.reason = reason;
  }
}

export type ResolvedHubSessionId =
  | { kind: "local"; hubSessionId: string; localSessionId: string; sessionDir: string }
  | { kind: "hub"; hubSessionId: string };

/** Local sessions named in the message of an ambiguous identifier; the rest are counted. */
const MAX_AMBIGUOUS_NAMED = 8;

/**
 * `idOrPrefix` as a Hub session id. A local session id, its short form as the
 * local listing prints it, or a prefix, when it picks exactly one local session
 * of the checkout, maps to the Hub session id in that session's sync state;
 * anything else is taken to be a Hub session id and is returned as it is. An
 * identifier of several local sessions, and a local session that was never
 * synced, are errors.
 */
export function resolveHubSessionId(cwd: string, dataDir: string | undefined, idOrPrefix: string): ResolvedHubSessionId {
  const needle = idOrPrefix.trim();
  if (needle.length === 0) throw new HubLibraryError("empty-session-id", "Give a session identifier.");
  const all = listSessions(cwd, dataDir);
  const exact = all.filter((summary) => summary.id === needle);
  const matches = exact.length > 0 ? exact : all.filter((summary) => summary.id.startsWith(needle) || shortSessionId(summary.id) === needle);
  if (matches.length === 0) return { kind: "hub", hubSessionId: needle };
  if (matches.length > 1) {
    const named = matches.slice(0, MAX_AMBIGUOUS_NAMED).map((summary) => summary.id).join(", ");
    const more = matches.length > MAX_AMBIGUOUS_NAMED ? `, and ${matches.length - MAX_AMBIGUOUS_NAMED} more` : "";
    throw new HubLibraryError("ambiguous-session-id", `"${needle}" names ${matches.length} local sessions of this checkout: ${named}${more}. Give the full identifier of one.`);
  }
  const summary = matches[0]!;
  const directory = sessionDir(cwd, summary.id, dataDir);
  const state = readSessionSyncState(directory);
  if (state === undefined) {
    throw new HubLibraryError("session-not-synced", `The local session ${summary.id} has not been copied to the Hub, so it has no Hub session. Run \`keryx sessions sync\` first, or give a Hub session id.`);
  }
  return { kind: "local", hubSessionId: state.hubSessionId, localSessionId: summary.id, sessionDir: directory };
}

// ── Failures ────────────────────────────────────────────────────────────────

export type HubFailureReason =
  | "token-missing"
  | "token-rejected"
  | "access-denied"
  | "project-scope-denied"
  | "not-found"
  | "not-owner"
  | "session-deleted"
  | "sync-disabled"
  | "hub-unreachable"
  | "hub-busy"
  | "invalid-response"
  | "hub-refused"
  | HubLibraryErrorReason;

export interface HubFailure {
  reason: HubFailureReason;
  /** For a person; holds no token, no request address and at most a clipped part of the Hub's own text. */
  message: string;
  /** The Hub's error code, for `hub-refused`. */
  hubCode?: SessionSyncErrorCode;
}

const REFUSALS: Partial<Record<SessionSyncErrorCode, { reason: HubFailureReason; message: string }>> = {
  unauthorized: { reason: "token-rejected", message: "The Hub did not accept the token. It may be revoked or mistyped: create a new personal token and set it again." },
  "access-denied": { reason: "access-denied", message: "The Hub refused access for this account." },
  "project-scope-denied": { reason: "project-scope-denied", message: "This token is not allowed for this project. Create a personal token that includes it." },
  "not-found": { reason: "not-found", message: "Session not found or not shared with you." },
  "not-owner": { reason: "not-owner", message: "Only the owner of this session can do that." },
  "session-deleted": { reason: "session-deleted", message: "This session was deleted from the Hub." },
  "session-sync-disabled": { reason: "sync-disabled", message: "Session sync is turned off for this project or Hub." },
  "hub-busy": { reason: "hub-busy", message: "The Hub is busy. Try again in a moment." },
  "hub-stopping": { reason: "hub-busy", message: "The Hub is stopping. Try again in a moment." },
};

function clip(text: string): string {
  return text.length > MAX_HUB_MESSAGE_CHARS ? `${text.slice(0, MAX_HUB_MESSAGE_CHARS)}…` : text;
}

/**
 * Maps what the Hub client and this module throw to a reason from a closed set
 * and a message a person can act on. `undefined` for any other error: it is
 * not a failure of the Hub, and the caller keeps it.
 */
export function describeHubFailure(error: unknown, context: { tokenEnv?: string } = {}): HubFailure | undefined {
  if (error instanceof HubLibraryError) return { reason: error.reason, message: error.message };
  if (error instanceof HubSyncTokenMissingError) {
    const where = context.tokenEnv === undefined ? "" : ` in the environment variable ${context.tokenEnv}`;
    return { reason: "token-missing", message: `No Hub token found${where}. Set it to your personal Hub token and try again.` };
  }
  if (error instanceof HubSyncTransportError) {
    return error.reason === "invalid-response"
      ? { reason: "invalid-response", message: "The Hub's answer was not in the expected form. Check the Hub address in the connection." }
      : { reason: "hub-unreachable", message: "The Hub did not answer (no connection, or it took too long). Check the connection and try again." };
  }
  if (error instanceof HubSyncRequestError) {
    const known = error.code === undefined ? undefined : REFUSALS[error.code];
    if (known !== undefined) return { reason: known.reason, message: known.message };
    const named = `${error.status}${error.code === undefined ? "" : ` ${error.code}`}`;
    const detail = error.hubMessage === undefined || error.hubMessage.length === 0 ? "" : `: ${clip(error.hubMessage)}`;
    return {
      reason: "hub-refused",
      message: `The Hub refused the request (${named})${detail}`,
      ...(error.code !== undefined ? { hubCode: error.code } : {}),
    };
  }
  return undefined;
}
