/**
 * Hub session sync wire contract: types, limits, error codes and route
 * builders. The prose description and the protocol version are in
 * docs/requirements/hub-session-sync/protocol.md.
 *
 * This module imports nothing, so the Hub server, the CLI client and a browser
 * bundle can all take its values. The digest functions, which need
 * `node:crypto`, are in `./digest`; `./contract` re-exports both.
 */

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/**
 * Every error code the session-sync, session-sync settings and personal-token routes answer themselves, and the
 * Hub's general codes a request to them passes on its way: authentication, the request and body-read guards of
 * the server, and the mutation queue. A client reports a code that is not listed here as unknown.
 */
export const SESSION_SYNC_ERROR_CODES = [
  "unauthorized",
  "access-denied",
  "project-scope-denied",
  "not-found",
  "individual-account-required",
  "personal-identity-required",
  "token-limit-reached",
  "session-deleted",
  "not-owner",
  "not-origin-installation",
  "idempotency-conflict",
  "session-sync-disabled",
  "sync-limit-exceeded",
  "stale-expectation",
  "forbidden-field",
  "invalid-request",
  "digest-mismatch",
  "context-not-found",
  "operator-required",
  "method-not-allowed",
  "json-required",
  "invalid-json",
  "agent-scope-denied",
  "agent-read-only",
  "origin-denied",
  "quota-exceeded",
  "access-unavailable",
  "hub-busy",
  "hub-stopping",
  "request-aborted",
  "agent-credentials-unavailable",
  "internal-error",
  "closed",
  "sso-required",
  "request-timeout",
  "access-invalid",
  "invalid-path",
] as const;

export type SessionSyncErrorCode = (typeof SESSION_SYNC_ERROR_CODES)[number];

export type SyncLimitKind = "request-bytes" | "line-bytes" | "archive-lines" | "owner-bytes";

export type SyncLimitDetail = { kind: SyncLimitKind; max: number; actual: number };

/** Counters of a synced session as the Hub holds them. */
export type SyncCounters = {
  generation: number;
  nextSeq: number;
  prefixDigest: string;
  contextVersion: number;
  contextDigest: string;
  uploadComplete: boolean;
};

export type SyncedSessionError = {
  error: {
    code: SessionSyncErrorCode;
    message: string;
    current?: SyncCounters;
    limit?: SyncLimitDetail;
    tombstone?: SessionTombstone;
  };
};

// ---------------------------------------------------------------------------
// Limits, settings
// ---------------------------------------------------------------------------

export type SessionSyncLimits = {
  maxRequestBytes: number;
  maxLineBytes: number;
  maxArchiveLines: number;
  /** Bytes of stored lines and context one person may hold on this Hub, all projects together. Session records and tombstones are not counted here: `OWNER_SESSIONS_MAX` bounds their number. */
  maxOwnerBytes: number;
};

export const DEFAULT_MAX_REQUEST_BYTES = 8 * 1024 * 1024;
export const DEFAULT_MAX_LINE_BYTES = 1024 * 1024;
export const DEFAULT_MAX_ARCHIVE_LINES = 100_000;
export const DEFAULT_MAX_OWNER_BYTES = 2 * 1024 * 1024 * 1024;
/** The Hub-wide request body ceiling a session-sync request limit cannot exceed. */
export const HUB_MAX_REQUEST_BYTES = 32 * 1024 * 1024;

export const DEFAULT_SESSION_SYNC_LIMITS: SessionSyncLimits = {
  maxRequestBytes: DEFAULT_MAX_REQUEST_BYTES,
  maxLineBytes: DEFAULT_MAX_LINE_BYTES,
  maxArchiveLines: DEFAULT_MAX_ARCHIVE_LINES,
  maxOwnerBytes: DEFAULT_MAX_OWNER_BYTES,
};

/** Environment variables that set the limits, in the same order as the limits type. */
export const SESSION_SYNC_LIMIT_ENV = {
  maxRequestBytes: "KERYX_HUB_SESSION_SYNC_MAX_REQUEST_BYTES",
  maxLineBytes: "KERYX_HUB_SESSION_SYNC_MAX_LINE_BYTES",
  maxArchiveLines: "KERYX_HUB_SESSION_SYNC_MAX_ARCHIVE_LINES",
  maxOwnerBytes: "KERYX_HUB_SESSION_SYNC_MAX_OWNER_BYTES",
} as const;

export const ARCHIVE_PAGE_DEFAULT_LIMIT = 500;
export const ARCHIVE_PAGE_MAX_LIMIT = 2000;
export const SESSION_LIST_DEFAULT_LIMIT = 100;
export const SESSION_LIST_MAX_LIMIT = 500;
/** Nesting depth of an archive or context line, the line itself being depth 1. */
export const LINE_MAX_DEPTH = 64;
/**
 * Sessions one person may hold on this Hub, all projects together, tombstones included (a tombstone is kept for
 * good, so that its origin is never created again). A create past it is answered 413 `quota-exceeded`.
 */
export const OWNER_SESSIONS_MAX = 100_000;
/** Receipts kept per session. */
export const RECEIPTS_KEPT_PER_SESSION = 256;
/** Unrevoked personal tokens one person may hold. */
export const PERSONAL_TOKEN_LIMIT = 20;
export const PERSONAL_TOKEN_NAME_MAX = 100;
export const PERSONAL_TOKEN_PREFIX = "kxp_";
export const RETENTION_DAYS_MIN = 1;
export const RETENTION_DAYS_MAX = 3650;

export type HubSessionSyncSettings = {
  enabled: boolean;
  /** `null` keeps synced history until it is deleted. */
  retentionDays: number | null;
  limits: SessionSyncLimits;
};

export type UpdateHubSessionSyncSettingsRequest = { enabled?: boolean; retentionDays?: number | null };

export type ProjectSessionSyncSettings = {
  /** Effective value: Hub and project both enabled. */
  enabled: boolean;
  hubEnabled: boolean;
  projectEnabled: boolean;
  retentionDays: number | null;
  limits: SessionSyncLimits;
  /** Whether the caller could own a synced session in this project. */
  canOwn: boolean;
};

export type UpdateProjectSessionSyncSettingsRequest = { enabled: boolean };

// ---------------------------------------------------------------------------
// Personal tokens
// ---------------------------------------------------------------------------

export type PersonalToken = {
  id: string;
  name: string;
  ownerId: string;
  issuer: string;
  subject: string;
  email: string;
  projectIds?: string[];
  createdAt: string;
  lastUsedAt?: string;
  revokedAt?: string;
};

export type CreatePersonalTokenRequest = { name: string; projectIds?: string[] };
/** `value` is shown once and never stored. */
export type CreatePersonalTokenResponse = { token: PersonalToken; value: string };
export type ListPersonalTokensResponse = { tokens: PersonalToken[] };
export type RevokePersonalTokenResponse = { token: PersonalToken };

// ---------------------------------------------------------------------------
// Synced sessions
// ---------------------------------------------------------------------------

export type SessionVisibility = "private" | "project";

/** One archive or context line: a JSON object. */
export type SessionLine = Record<string, unknown>;

export type SyncedSessionOrigin = {
  installationId: string;
  localSessionId: string;
  machineLabel: string;
  projectPath: string;
};

export type SyncedSessionGit = {
  remote: string;
  branch: string;
  head: string;
  dirty: boolean;
};

export type SyncedSessionRestoredFrom = { hubSessionId: string; generation: number; seq: number };

/** Session metadata the client supplies (summary fields and git state). */
export type SyncedSessionMeta = {
  title: string;
  provider: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  messageCounts: Record<string, number>;
  compactionCount: number;
  parentSessionId?: string;
  restoredFrom?: SyncedSessionRestoredFrom;
  git: SyncedSessionGit;
};

export type SyncedSession = SyncedSessionMeta &
  SyncCounters & {
    id: string;
    projectId: string;
    ownerId: string;
    ownerLabel: string;
    visibility: SessionVisibility;
    origin: SyncedSessionOrigin;
    createdOnHubAt: string;
    syncedAt: string;
  };

export type SessionTombstone = {
  id: string;
  projectId: string;
  ownerId: string;
  deleted: true;
  deletedAt: string;
  deletedBy: "owner" | "retention";
};

export type SyncReceipt = {
  operationId: string;
  sessionId: string;
  generation: number;
  nextSeq: number;
  prefixDigest: string;
  contextVersion: number;
  contextDigest: string;
  acceptedLines: number;
  uploadComplete: boolean;
  syncedAt: string;
};

export type SyncContextUpload = {
  /** Must equal the stored `contextVersion + 1`. */
  contextVersion: number;
  lines: SessionLine[];
  digest?: string;
};

export type CreateSyncedSessionRequest = {
  installationId: string;
  localSessionId: string;
  machineLabel: string;
  projectPath: string;
  meta: SyncedSessionMeta;
  visibility?: SessionVisibility;
};
export type CreateSyncedSessionResponse = { session: SyncedSession; created: boolean };
export type ListSyncedSessionsQuery = { limit?: number; cursor?: string };
/** `nextCursor` is present when more sessions follow; pass it back as `cursor` unchanged. */
export type ListSyncedSessionsResponse = { sessions: SyncedSession[]; nextCursor?: string };
export type GetSyncedSessionResponse = { session: SyncedSession };

export type AppendRequest = {
  operationId: string;
  installationId: string;
  expectedGeneration: number;
  expectedNextSeq: number;
  expectedPrefixDigest: string;
  lines: SessionLine[];
  resultPrefixDigest?: string;
  context?: SyncContextUpload;
  meta?: SyncedSessionMeta;
  /** Further lines of the same upload follow. */
  more?: boolean;
};

export type ReplaceRequest = {
  operationId: string;
  installationId: string;
  expectedGeneration: number;
  lines: SessionLine[];
  resultPrefixDigest?: string;
  context: SyncContextUpload;
  meta: SyncedSessionMeta;
  more?: boolean;
};

export type ContextRequest = {
  operationId: string;
  installationId: string;
  expectedGeneration: number;
  context: SyncContextUpload;
};

export type ReceiptResponse = { receipt: SyncReceipt };

export type ArchiveQuery = { fromSeq?: number; limit?: number };
export type ArchiveResponse = {
  generation: number;
  fromSeq: number;
  lines: { seq: number; line: SessionLine }[];
  nextSeq: number;
  hasMore: boolean;
};

export type ContextResponse = {
  generation: number;
  contextVersion: number;
  digest: string;
  lines: SessionLine[];
};

export type SetVisibilityRequest = { visibility: SessionVisibility };
export type SetVisibilityResponse = { session: SyncedSession };
export type DeleteSyncedSessionResponse = { tombstone: SessionTombstone };

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

export const HUB_API_PREFIX = "/hub/v1";

const segment = (value: string): string => encodeURIComponent(value);

export const personalTokensPath = (): string => `${HUB_API_PREFIX}/personal-tokens`;
export const personalTokenPath = (tokenId: string): string => `${personalTokensPath()}/${segment(tokenId)}`;

export const hubSessionSyncSettingsPath = (): string => `${HUB_API_PREFIX}/session-sync/settings`;
export const projectSessionSyncSettingsPath = (projectId: string): string =>
  `${HUB_API_PREFIX}/projects/${segment(projectId)}/session-sync/settings`;

export const syncedSessionsPath = (projectId: string): string =>
  `${HUB_API_PREFIX}/projects/${segment(projectId)}/synced-sessions`;
export const syncedSessionsListPath = (projectId: string, query: ListSyncedSessionsQuery = {}): string => {
  const params: string[] = [];
  if (query.limit !== undefined) params.push(`limit=${encodeURIComponent(String(query.limit))}`);
  if (query.cursor !== undefined) params.push(`cursor=${encodeURIComponent(query.cursor)}`);
  const base = syncedSessionsPath(projectId);
  return params.length === 0 ? base : `${base}?${params.join("&")}`;
};
export const syncedSessionPath = (projectId: string, sessionId: string): string =>
  `${syncedSessionsPath(projectId)}/${segment(sessionId)}`;
export const syncedSessionAppendPath = (projectId: string, sessionId: string): string =>
  `${syncedSessionPath(projectId, sessionId)}/append`;
export const syncedSessionReplacePath = (projectId: string, sessionId: string): string =>
  `${syncedSessionPath(projectId, sessionId)}/replace`;
export const syncedSessionContextPath = (projectId: string, sessionId: string): string =>
  `${syncedSessionPath(projectId, sessionId)}/context`;
export const syncedSessionVisibilityPath = (projectId: string, sessionId: string): string =>
  `${syncedSessionPath(projectId, sessionId)}/visibility`;
export const syncedSessionArchivePath = (projectId: string, sessionId: string, query: ArchiveQuery = {}): string => {
  const params: string[] = [];
  if (query.fromSeq !== undefined) params.push(`fromSeq=${encodeURIComponent(String(query.fromSeq))}`);
  if (query.limit !== undefined) params.push(`limit=${encodeURIComponent(String(query.limit))}`);
  const base = `${syncedSessionPath(projectId, sessionId)}/archive`;
  return params.length === 0 ? base : `${base}?${params.join("&")}`;
};
