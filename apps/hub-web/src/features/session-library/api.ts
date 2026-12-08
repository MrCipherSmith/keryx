import i18next from "i18next";
import { ApiError, deleteJson, errorMessage, getClientScope, getJson, postJson } from "../../api/client";
import type {
  ArchiveResponse,
  DeleteSyncedSessionResponse,
  GetSyncedSessionResponse,
  ListSyncedSessionsResponse,
  SessionTombstone,
  SessionVisibility,
  SetVisibilityResponse,
  SyncedSession,
} from "../../../../../src/hub/session-sync/contract";

/** Sessions asked per list page and lines per archive page; the Hub allows up to 500 and 2000. */
export const LIST_PAGE_SIZE = 50;
export const ARCHIVE_PAGE_SIZE = 200;
const TOMBSTONE_TIMEOUT_MS = 15_000;

/**
 * Mirror the route builders of src/hub/session-sync/contract.ts without the /hub/v1 prefix the client
 * adds. That module imports node:crypto, so the browser bundle takes only its types.
 */
const collectionPath = (projectId: string) => "/projects/" + encodeURIComponent(projectId) + "/synced-sessions";
const sessionPath = (projectId: string, sessionId: string) =>
  collectionPath(projectId) + "/" + encodeURIComponent(sessionId);

/** Every key starts with the client scope, so a sign-out drops the data with the scope. */
export const libraryKeys = {
  list: (scopeKey: number, projectId: string) => [scopeKey, "synced-sessions", projectId] as const,
  session: (scopeKey: number, projectId: string, sessionId: string) =>
    [scopeKey, "synced-session", projectId, sessionId] as const,
  archive: (scopeKey: number, projectId: string, sessionId: string) =>
    [scopeKey, "synced-session-archive", projectId, sessionId] as const,
};

/** A session as the Hub answers for it: live, or deleted and the reader is its owner. */
export type SessionRead =
  | { state: "live"; session: SyncedSession }
  | { state: "deleted"; tombstone: SessionTombstone | null };

export function listSessions(projectId: string, cursor: string | undefined, signal: AbortSignal) {
  const query =
    "?limit=" + LIST_PAGE_SIZE + (cursor === undefined ? "" : "&cursor=" + encodeURIComponent(cursor));
  return getJson<ListSyncedSessionsResponse>(collectionPath(projectId) + query, signal);
}

export function readArchivePage(projectId: string, sessionId: string, fromSeq: number, signal: AbortSignal) {
  return getJson<ArchiveResponse>(
    sessionPath(projectId, sessionId) + "/archive?fromSeq=" + fromSeq + "&limit=" + ARCHIVE_PAGE_SIZE,
    signal,
  );
}

function tombstoneOf(body: unknown): SessionTombstone | null {
  const error = typeof body === "object" && body !== null && "error" in body ? body.error : undefined;
  const value = typeof error === "object" && error !== null && "tombstone" in error ? error.tombstone : undefined;
  if (typeof value !== "object" || value === null) return null;
  const { id, projectId, ownerId, deleted, deletedAt, deletedBy } = value as Record<string, unknown>;
  if (typeof id !== "string" || typeof projectId !== "string" || typeof ownerId !== "string") return null;
  if (deleted !== true || typeof deletedAt !== "string") return null;
  if (deletedBy !== "owner" && deletedBy !== "retention") return null;
  return { id, projectId, ownerId, deleted, deletedAt, deletedBy };
}

/**
 * The tombstone of a deleted session. The API client keeps only the code and the message of a
 * refusal, so the body the Hub sends with 410 `session-deleted` is read by asking once more, after
 * the client has already answered for the sign-in state of the first request.
 */
async function readTombstone(path: string, signal: AbortSignal): Promise<SessionTombstone | null> {
  const scope = getClientScope();
  try {
    const response = await fetch("/hub/v1" + path, {
      headers: { "X-Requested-With": "XMLHttpRequest" },
      credentials: "same-origin",
      signal: AbortSignal.any([signal, AbortSignal.timeout(TOMBSTONE_TIMEOUT_MS)]),
    });
    const body: unknown = await response.json();
    return scope === getClientScope() && response.status === 410 ? tombstoneOf(body) : null;
  } catch (error) {
    if (signal.aborted) throw error;
    // The session is known to be deleted; without the tombstone the page says so without the time and cause.
    return null;
  }
}

export async function readSession(projectId: string, sessionId: string, signal: AbortSignal): Promise<SessionRead> {
  const path = sessionPath(projectId, sessionId);
  try {
    return { state: "live", session: (await getJson<GetSyncedSessionResponse>(path, signal)).session };
  } catch (error) {
    if (error instanceof ApiError && error.status === 410 && error.code === "session-deleted")
      return { state: "deleted", tombstone: await readTombstone(path, signal) };
    throw error;
  }
}

export async function setSessionVisibility(projectId: string, sessionId: string, visibility: SessionVisibility) {
  const result = await postJson<SetVisibilityResponse>(sessionPath(projectId, sessionId) + "/visibility", { visibility });
  return result.session;
}

export async function deleteSession(projectId: string, sessionId: string) {
  return (await deleteJson<DeleteSyncedSessionResponse>(sessionPath(projectId, sessionId))).tombstone;
}

/** A reply the Hub definitely refused: the request changed nothing. Anything else leaves the result unknown. */
export function isDefiniteRefusal(error: unknown) {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

export function isMissing(error: unknown) {
  return error instanceof ApiError && error.status === 404;
}

/** The library's own sentence for a refusal of these routes; any other failure reads as it does elsewhere in the application. */
export function libraryErrorMessage(error: unknown): string {
  if (error instanceof ApiError && i18next.exists("errors." + error.code, { ns: "library" }))
    return i18next.t("errors." + error.code, { ns: "library" }) + " (" + error.code + ")";
  return errorMessage(error);
}
