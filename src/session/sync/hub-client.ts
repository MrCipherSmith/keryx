// Typed HTTP client for the Hub's synced-session routes and the project
// session-sync settings route (docs/requirements/hub-session-sync/protocol.md).
//
// The wire types, error codes and route builders come from the Hub's contract
// module, which imports nothing but `node:crypto`. This file holds no upload
// logic: one method per route, and three typed failures.
//
// - `HubSyncRequestError`: the Hub answered with a status outside 2xx. Carries the
//   status, the contract error code when the body has the error shape, and the
//   body's optional `current`, `limit` and `tombstone`.
// - `HubSyncTransportError`: no usable answer (the fetch threw, the timeout fired,
//   a 2xx body was not a JSON object).
// - `HubSyncTokenMissingError`: the token getter returned nothing; no request is made.
//
// The bearer token and the request body never enter an error: a message is built
// from the method, the path, the status and the Hub's own message, and the token
// is cut out of any message text that did not originate here. The cause of a
// transport failure is kept as its name and scrubbed message, not as the
// object, so nothing reachable from an error holds the request.
//
// What an answer may put into a file or onto a terminal is bounded here: a
// message is cut to a fixed length, a tombstone is taken only with short
// identifiers and a timestamp-shaped time, and an answer is read up to a byte
// cap and no further.

import {
  SESSION_SYNC_ERROR_CODES,
  projectSessionSyncSettingsPath,
  syncedSessionAppendPath,
  syncedSessionArchivePath,
  syncedSessionContextPath,
  syncedSessionPath,
  syncedSessionReplacePath,
  syncedSessionVisibilityPath,
  syncedSessionsListPath,
  syncedSessionsPath,
  type AppendRequest,
  type ArchiveQuery,
  type ArchiveResponse,
  type ContextRequest,
  type ContextResponse,
  type CreateSyncedSessionRequest,
  type CreateSyncedSessionResponse,
  type ListSyncedSessionsQuery,
  type ListSyncedSessionsResponse,
  type SessionVisibility,
  type SetVisibilityRequest,
  type ProjectSessionSyncSettings,
  type ReplaceRequest,
  type SessionSyncErrorCode,
  type SessionTombstone,
  type SyncCounters,
  type SyncedSession,
  type SyncLimitDetail,
  type SyncReceipt,
} from "../../hub/session-sync/contract";

/** Time one request may take before it is abandoned. */
export const HUB_SYNC_REQUEST_TIMEOUT_MS = 30_000;

/** Longest text taken from a Hub answer or a thrown error into a message. */
const MAX_DETAIL_CHARS = 300;
/** Longest identifier taken from a Hub answer; the protocol's own bound for one. */
const MAX_IDENTIFIER_CHARS = 200;
/** An ISO 8601 date and time with a zone, as the Hub writes its times. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;

/** The most bytes read of an answer that carries counters, settings or an error: a few hundred bytes when the Hub wrote it. */
export const HUB_SYNC_MAX_ANSWER_BYTES = 1024 * 1024;
/** The most bytes read of an answer that carries history lines: a page of the archive, or the context window. */
export const HUB_SYNC_MAX_HISTORY_ANSWER_BYTES = 64 * 1024 * 1024;
/** The most bytes read of one page of the session list: metadata only, for the largest page the Hub gives (500 rows). */
export const HUB_SYNC_MAX_LIST_ANSWER_BYTES = 16 * 1024 * 1024;
const TOKEN_MASK = "[token]";

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set(SESSION_SYNC_ERROR_CODES);

export type HubSyncFetch = (input: string, init: RequestInit) => Promise<Response>;

export interface HubSyncClientOptions {
  /** Origin (and optional base path) of the Hub, for example `https://hub.example`. */
  hubUrl: string;
  projectId: string;
  /** Returns the bearer token, read at request time; nothing when there is none. */
  token: () => string | undefined;
  fetch?: HubSyncFetch;
  /** Builds the signal that abandons a request after `milliseconds`; tests pass their own. */
  timeoutSignal?: (milliseconds: number) => AbortSignal;
}

/** The Hub answered with a status outside 2xx. */
export class HubSyncRequestError extends Error {
  readonly status: number;
  /** The contract error code; `undefined` when the body is not the error shape. */
  readonly code: SessionSyncErrorCode | undefined;
  /** The Hub's own message, for people. */
  readonly hubMessage: string | undefined;
  readonly current: SyncCounters | undefined;
  readonly limit: SyncLimitDetail | undefined;
  readonly tombstone: SessionTombstone | undefined;

  constructor(request: string, status: number, body: ParsedErrorBody) {
    super(`Hub request ${request} was refused with ${status} ${body.code ?? "and no error code"}${body.message === undefined ? "" : `: ${body.message}`}`);
    this.name = "HubSyncRequestError";
    this.status = status;
    this.code = body.code;
    this.hubMessage = body.message;
    this.current = body.current;
    this.limit = body.limit;
    this.tombstone = body.tombstone;
  }
}

export type HubSyncTransportReason = "network" | "timeout" | "invalid-response";

/** No usable answer came back: the request may or may not have reached the Hub. */
export class HubSyncTransportError extends Error {
  readonly reason: HubSyncTransportReason;

  constructor(request: string, reason: HubSyncTransportReason, detail: string) {
    super(`Hub request ${request} got no usable answer (${reason}${detail.length === 0 ? "" : `: ${detail}`})`);
    this.name = "HubSyncTransportError";
    this.reason = reason;
  }
}

/** The token getter returned nothing. Thrown before any request is made. */
export class HubSyncTokenMissingError extends Error {
  constructor() {
    super("No Hub token is available for session sync");
    this.name = "HubSyncTokenMissingError";
  }
}

interface ParsedErrorBody {
  code: SessionSyncErrorCode | undefined;
  message: string | undefined;
  current: SyncCounters | undefined;
  limit: SyncLimitDetail | undefined;
  tombstone: SessionTombstone | undefined;
}

const NO_ERROR_BODY: ParsedErrorBody = { code: undefined, message: undefined, current: undefined, limit: undefined, tombstone: undefined };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function toCounters(value: unknown): SyncCounters | undefined {
  if (!isRecord(value)) return undefined;
  const { generation, nextSeq, prefixDigest, contextVersion, contextDigest, uploadComplete } = value;
  if (!isCount(generation) || !isCount(nextSeq) || !isCount(contextVersion)) return undefined;
  if (typeof prefixDigest !== "string" || typeof contextDigest !== "string" || typeof uploadComplete !== "boolean") return undefined;
  return { generation, nextSeq, prefixDigest, contextVersion, contextDigest, uploadComplete };
}

const LIMIT_KINDS: ReadonlySet<unknown> = new Set(["request-bytes", "line-bytes", "archive-lines", "owner-bytes"]);

function toLimit(value: unknown): SyncLimitDetail | undefined {
  if (!isRecord(value) || !LIMIT_KINDS.has(value.kind)) return undefined;
  if (typeof value.max !== "number" || typeof value.actual !== "number") return undefined;
  return { kind: value.kind as SyncLimitDetail["kind"], max: value.max, actual: value.actual };
}

function isIdentifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_IDENTIFIER_CHARS;
}

/**
 * The tombstone of a deleted session, or nothing when it is not one. Its strings
 * end up in the session's sync state and in a message a person reads, so each is
 * taken only in the shape the Hub writes: short identifiers and an ISO time.
 */
function toTombstone(value: unknown): SessionTombstone | undefined {
  if (!isRecord(value) || value.deleted !== true) return undefined;
  const { id, projectId, ownerId, deletedAt, deletedBy } = value;
  if (!isIdentifier(id) || !isIdentifier(projectId) || !isIdentifier(ownerId)) return undefined;
  if (typeof deletedAt !== "string" || !ISO_TIME.test(deletedAt)) return undefined;
  if (deletedBy !== "owner" && deletedBy !== "retention") return undefined;
  return { id, projectId, ownerId, deleted: true, deletedAt, deletedBy };
}

/** Removes the token from text that did not originate in this module, and bounds its length. */
function scrubDetail(text: string, token: string): string {
  const withoutToken = token.length === 0 ? text : text.split(token).join(TOKEN_MASK);
  return withoutToken.length > MAX_DETAIL_CHARS ? `${withoutToken.slice(0, MAX_DETAIL_CHARS)}…` : withoutToken;
}

function parseErrorBody(text: string, token: string): ParsedErrorBody {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return NO_ERROR_BODY; // not the error shape: the status alone describes the refusal
  }
  const error = isRecord(parsed) ? parsed.error : undefined;
  if (!isRecord(error)) return NO_ERROR_BODY;
  return {
    code: typeof error.code === "string" && KNOWN_ERROR_CODES.has(error.code) ? (error.code as SessionSyncErrorCode) : undefined,
    message: typeof error.message === "string" ? scrubDetail(error.message, token) : undefined,
    current: toCounters(error.current),
    limit: toLimit(error.limit),
    tombstone: toTombstone(error.tombstone),
  };
}

function transportReason(error: unknown): HubSyncTransportReason {
  const name = isRecord(error) || error instanceof Error ? (error as { name?: unknown }).name : undefined;
  return name === "TimeoutError" || name === "AbortError" ? "timeout" : "network";
}

function transportDetail(error: unknown, token: string): string {
  if (!(error instanceof Error)) return "";
  return scrubDetail(error.message.length === 0 ? error.name : `${error.name}: ${error.message}`, token);
}

/** An answer longer than the caller reads. */
class AnswerTooLargeError extends Error {}

/** The body of `response` as text, read up to `maxBytes`; a longer body is abandoned unread. */
async function readBounded(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? Number.NaN);
  if (declared > maxBytes) throw new AnswerTooLargeError();
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      // Told to stop sending; whether the other side does is its own matter.
      await reader.cancel().catch(() => {});
      throw new AnswerTooLargeError();
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** A Hub address as it is compared and requested: without trailing slashes. */
export const hubAddress = (url: string): string => url.replace(/\/+$/, "");

/** Whether two Hub addresses are the same Hub; a trailing slash makes no difference. */
export const sameHubAddress = (a: string, b: string): boolean => hubAddress(a) === hubAddress(b);

/** One HTTP client for one Hub project. Holds no state between calls. */
export class HubSyncClient {
  private readonly base: string;
  protected readonly projectId: string;
  private readonly token: () => string | undefined;
  private readonly fetchImpl: HubSyncFetch;
  private readonly timeoutSignal: (milliseconds: number) => AbortSignal;

  constructor(options: HubSyncClientOptions) {
    this.base = hubAddress(options.hubUrl);
    this.projectId = options.projectId;
    this.token = options.token;
    this.fetchImpl = options.fetch ?? ((input, init) => fetch(input, init));
    this.timeoutSignal = options.timeoutSignal ?? ((milliseconds) => AbortSignal.timeout(milliseconds));
  }

  projectSettings(): Promise<ProjectSessionSyncSettings> {
    return this.request<ProjectSessionSyncSettings>("GET", projectSessionSyncSettingsPath(this.projectId));
  }

  /** Create, or find again, the caller's session of this origin (an upsert). */
  createSession(body: CreateSyncedSessionRequest): Promise<CreateSyncedSessionResponse> {
    return this.request<CreateSyncedSessionResponse>("POST", syncedSessionsPath(this.projectId), body);
  }

  async getSession(sessionId: string): Promise<SyncedSession> {
    const answer = await this.request<{ session: SyncedSession }>("GET", syncedSessionPath(this.projectId, sessionId));
    return answer.session;
  }

  async append(sessionId: string, body: AppendRequest): Promise<SyncReceipt> {
    const answer = await this.request<{ receipt: SyncReceipt }>("POST", syncedSessionAppendPath(this.projectId, sessionId), body);
    return answer.receipt;
  }

  async replace(sessionId: string, body: ReplaceRequest): Promise<SyncReceipt> {
    const answer = await this.request<{ receipt: SyncReceipt }>("POST", syncedSessionReplacePath(this.projectId, sessionId), body);
    return answer.receipt;
  }

  async uploadContext(sessionId: string, body: ContextRequest): Promise<SyncReceipt> {
    const answer = await this.request<{ receipt: SyncReceipt }>("POST", syncedSessionContextPath(this.projectId, sessionId), body);
    return answer.receipt;
  }

  /** One page of the archive of the current generation. */
  readArchive(sessionId: string, query: ArchiveQuery = {}): Promise<ArchiveResponse> {
    return this.request<ArchiveResponse>("GET", syncedSessionArchivePath(this.projectId, sessionId, query), undefined, HUB_SYNC_MAX_HISTORY_ANSWER_BYTES);
  }

  /** One page of the sessions the caller may see in this project. A page may hold a few hundred rows, so it is read up to a cap of its own. */
  listSessions(query: ListSyncedSessionsQuery = {}): Promise<ListSyncedSessionsResponse> {
    return this.request<ListSyncedSessionsResponse>("GET", syncedSessionsListPath(this.projectId, query), undefined, HUB_SYNC_MAX_LIST_ANSWER_BYTES);
  }

  /** Owner only. Answers the session as the Hub now holds it. */
  async setVisibility(sessionId: string, visibility: SessionVisibility): Promise<SyncedSession> {
    const body: SetVisibilityRequest = { visibility };
    const answer = await this.request<{ session: SyncedSession }>("POST", syncedSessionVisibilityPath(this.projectId, sessionId), body);
    return answer.session;
  }

  /** Owner only. Deletes the Hub copy for good and answers its tombstone. */
  async deleteSession(sessionId: string): Promise<SessionTombstone> {
    const path = syncedSessionPath(this.projectId, sessionId);
    const answer = await this.request<{ tombstone?: unknown }>("DELETE", path);
    const tombstone = toTombstone(answer.tombstone);
    if (tombstone === undefined) throw new HubSyncTransportError(`DELETE ${path}`, "invalid-response", "the answer holds no tombstone");
    return tombstone;
  }

  readContext(sessionId: string): Promise<ContextResponse> {
    return this.request<ContextResponse>("GET", syncedSessionContextPath(this.projectId, sessionId), undefined, HUB_SYNC_MAX_HISTORY_ANSWER_BYTES);
  }

  protected async request<T>(method: "GET" | "POST" | "DELETE", path: string, body?: unknown, maxAnswerBytes: number = HUB_SYNC_MAX_ANSWER_BYTES): Promise<T> {
    const token = this.token();
    if (token === undefined || token.length === 0) throw new HubSyncTokenMissingError();
    // The path only: a query string or a host adds nothing a person needs to act on.
    const label = `${method} ${path.split("?")[0] ?? path}`;
    const { status, ok, text } = await this.exchange(label, token, method, path, body, maxAnswerBytes);
    if (!ok) throw new HubSyncRequestError(label, status, parseErrorBody(text, token));
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new HubSyncTransportError(label, "invalid-response", `status ${status} with a body that is not JSON`);
    }
    if (!isRecord(parsed)) throw new HubSyncTransportError(label, "invalid-response", `status ${status} with a body that is not a JSON object`);
    // The Hub is the trusted side of this contract; its 2xx bodies are typed by the contract module.
    return parsed as T;
  }

  /**
   * Sends the request and reads the answer up to `maxAnswerBytes`; every failure to do so is a transport error.
   * A refusal carries an error and no history, whatever the route: it is read up to the cap of the small answers.
   */
  private async exchange(
    label: string,
    token: string,
    method: string,
    path: string,
    body: unknown,
    maxAnswerBytes: number,
  ): Promise<{ status: number; ok: boolean; text: string }> {
    let readBytes = maxAnswerBytes;
    try {
      const response = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: this.timeoutSignal(HUB_SYNC_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) readBytes = Math.min(maxAnswerBytes, HUB_SYNC_MAX_ANSWER_BYTES);
      return { status: response.status, ok: response.ok, text: await readBounded(response, readBytes) };
    } catch (error) {
      if (error instanceof AnswerTooLargeError) {
        throw new HubSyncTransportError(label, "invalid-response", `an answer longer than ${readBytes} bytes`);
      }
      // The original error is not attached as `cause`: a fetch implementation may keep the
      // request, and with it the token and the body, reachable from what it throws.
      throw new HubSyncTransportError(label, transportReason(error), transportDetail(error, token));
    }
  }
}
