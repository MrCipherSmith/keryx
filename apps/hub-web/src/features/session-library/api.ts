import i18next from "i18next";
import { ApiError, deleteJson, errorMessage, getJson, postJson } from "../../api/client";
import type {
  ArchiveResponse,
  DeleteSyncedSessionResponse,
  GetSyncedSessionResponse,
  ListSyncedSessionsResponse,
  SessionTombstone,
  SessionVisibility,
  SetVisibilityResponse,
  SyncedSession,
} from "../../../../../src/hub/session-sync/wire";
// The wire module has no imports, so the bundle takes its values; the digest code with node:crypto stays out.
import {
  HUB_API_PREFIX,
  syncedSessionArchivePath,
  syncedSessionPath,
  syncedSessionsListPath,
  syncedSessionVisibilityPath,
} from "../../../../../src/hub/session-sync/wire";

/**
 * Sessions asked per list page and lines per archive page; at most SESSION_LIST_MAX_LIMIT and
 * ARCHIVE_PAGE_MAX_LIMIT of the wire contract, which a test checks.
 */
export const LIST_PAGE_SIZE = 50;
export const ARCHIVE_PAGE_SIZE = 200;

/** A route of the contract without the /hub/v1 prefix, which the client adds. */
const underClient = (path: string) => path.slice(HUB_API_PREFIX.length);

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
  return getJson<ListSyncedSessionsResponse>(
    underClient(syncedSessionsListPath(projectId, { limit: LIST_PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) })),
    signal,
  );
}

export function readArchivePage(projectId: string, sessionId: string, fromSeq: number, signal: AbortSignal) {
  return getJson<ArchiveResponse>(
    underClient(syncedSessionArchivePath(projectId, sessionId, { fromSeq, limit: ARCHIVE_PAGE_SIZE })),
    signal,
  );
}

/** The tombstone a 410 `session-deleted` reply carries, or null when it is missing or of another shape. */
function tombstoneOf(error: ApiError): SessionTombstone | null {
  const value = error.detail?.tombstone;
  if (typeof value !== "object" || value === null) return null;
  const { id, projectId, ownerId, deleted, deletedAt, deletedBy } = value as Record<string, unknown>;
  if (typeof id !== "string" || typeof projectId !== "string" || typeof ownerId !== "string") return null;
  if (deleted !== true || typeof deletedAt !== "string") return null;
  if (deletedBy !== "owner" && deletedBy !== "retention") return null;
  return { id, projectId, ownerId, deleted, deletedAt, deletedBy };
}

export async function readSession(projectId: string, sessionId: string, signal: AbortSignal): Promise<SessionRead> {
  const path = underClient(syncedSessionPath(projectId, sessionId));
  try {
    return { state: "live", session: (await getJson<GetSyncedSessionResponse>(path, signal)).session };
  } catch (error) {
    if (error instanceof ApiError && error.status === 410 && error.code === "session-deleted")
      return { state: "deleted", tombstone: tombstoneOf(error) };
    throw error;
  }
}

export async function setSessionVisibility(projectId: string, sessionId: string, visibility: SessionVisibility) {
  const result = await postJson<SetVisibilityResponse>(underClient(syncedSessionVisibilityPath(projectId, sessionId)), { visibility });
  return result.session;
}

export async function deleteSession(projectId: string, sessionId: string) {
  return (await deleteJson<DeleteSyncedSessionResponse>(underClient(syncedSessionPath(projectId, sessionId)))).tombstone;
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
