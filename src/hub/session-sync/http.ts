import { createHash } from "node:crypto";
import { authorizeAgentRequest } from "../agent-credentials";
import type { Principal } from "../contracts";
import { HubFailure, fail } from "../domain";
import {
  EMPTY_ARCHIVE_DIGEST,
  OWNER_SESSIONS_MAX,
  SESSION_LIST_DEFAULT_LIMIT,
  SESSION_LIST_MAX_LIMIT,
  canonicalJson,
  contextDigestOfLineDigests,
  extendPrefixDigestWith,
  type CreateSyncedSessionResponse,
  type DeleteSyncedSessionResponse,
  type GetSyncedSessionResponse,
  type HubSessionSyncSettings,
  type ListSyncedSessionsResponse,
  type ProjectSessionSyncSettings,
  type ReceiptResponse,
  type SessionSyncErrorCode,
  type SessionSyncLimits,
  type SessionTombstone,
  type SetVisibilityResponse,
  type SyncCounters,
  type SyncLimitDetail,
  type SyncReceipt,
  type SyncedSession,
} from "./contract";
import { decideSessionAccess, hasProjectAccess, isPersonalWriter, sessionTarget, type Refusal, type SessionAction } from "./authorization";
import {
  checkLineDepth,
  lineViolation,
  parseAppend,
  parseContextRequest,
  parseCreate,
  parseHubSettings,
  parseProjectSettings,
  parseReplace,
  parseSetVisibility,
  queryCount,
  queryText,
  type RawContextUpload,
} from "./requests";
import {
  PreparedLine,
  RETENTION_SWEEP_BATCH,
  SessionSyncStorageError,
  decodeListCursor,
  prepareLine,
  type SessionSyncRepository,
  type StorageContext,
} from "./storage";

type Identity = { actor: Principal; cookie: boolean };

type Dependencies = {
  store: { sessionSync: SessionSyncRepository; workTransaction: <T>(action: () => T) => T; project: (id: string) => unknown };
  authenticate: (request: Request) => Promise<Identity>;
  checkOrigin: (request: Request) => void;
  serialized: <T>(action: () => Promise<T>) => Promise<T>;
  now: () => number;
  respond: (value: unknown, status?: number) => Response;
  limits: SessionSyncLimits;
  /** Sessions one retention sweep turn tombstones at most; the default is `RETENTION_SWEEP_BATCH`. */
  sweepBatchSize?: number;
  /** Sessions, tombstones included, one person may hold on this Hub; the default is `OWNER_SESSIONS_MAX`. */
  maxOwnerSessions?: number;
  /** Returns to the event loop once, between two batches of work done outside the mutation queue; the default waits for one `setImmediate`. */
  pause?: () => Promise<void>;
  /** True once the Hub is closing: a sweep then starts no further batch and touches no storage. */
  stopped?: () => boolean;
};

/** A refusal with the structured error body of plan.md section 6. */
class SyncRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: SessionSyncErrorCode | "project-scope-denied" | "operator-required",
    message: string,
    readonly extra: { current?: SyncCounters; limit?: SyncLimitDetail; tombstone?: SessionTombstone } = {},
  ) {
    super(message);
    this.name = "SyncRefusal";
  }
}

const refuse = (...args: ConstructorParameters<typeof SyncRefusal>): never => {
  throw new SyncRefusal(...args);
};

const REFUSAL_MESSAGES: Record<Refusal["code"], string> = {
  "project-scope-denied": "Project access denied",
  "personal-identity-required": "Synced sessions require an individual sign-in with write access",
  "not-found": "Synced session not found",
  "session-deleted": "This synced session was deleted",
  "not-owner": "Only the owner of a synced session may do this",
  "not-origin-installation": "Only the installation that created the session may upload to it",
};

const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");
const countersOf = (value: SyncCounters): SyncCounters => ({
  generation: value.generation,
  nextSeq: value.nextSeq,
  prefixDigest: value.prefixDigest,
  contextVersion: value.contextVersion,
  contextDigest: value.contextDigest,
  uploadComplete: value.uploadComplete,
});
/** Line bytes the per-line pass of an upload works through before it returns to the event loop. */
export const PREPARE_BATCH_BYTES = 256 * 1024;
/** Lines the per-line pass of an upload works through before it returns to the event loop. */
export const PREPARE_BATCH_LINES = 500;

/** What the per-line pass of an upload learned about one list of lines. */
export type PreparedLines = { lines: PreparedLine[]; /** The message of the first line that cannot be stored. */ violation?: string };

/**
 * The per-line pass of an upload: depth check, serialisation, canonical form and digest of every line, and
 * the first line that cannot be stored. It works in batches of at most `PREPARE_BATCH_LINES` lines or
 * `PREPARE_BATCH_BYTES` of them and awaits `pause` between two batches, so a request of many megabytes does
 * not hold the Hub's one thread from its first line to its last. A line nested too deep is refused at once.
 */
export async function prepareLines(raw: readonly unknown[], what: string, pause: () => Promise<void>): Promise<PreparedLines> {
  const lines: PreparedLine[] = [];
  let violation: string | undefined;
  let batchLines = 0;
  let batchBytes = 0;
  for (const [index, entry] of raw.entries()) {
    if (batchLines >= PREPARE_BATCH_LINES || batchBytes >= PREPARE_BATCH_BYTES) {
      await pause();
      batchLines = 0;
      batchBytes = 0;
    }
    // Depth first: serialising a line nested thousands of levels deep overflows the stack.
    checkLineDepth(entry, what, index);
    violation ??= lineViolation(entry, what, index);
    const line = prepareLine(entry);
    lines.push(line);
    batchLines += 1;
    batchBytes += line.bytes;
  }
  return violation === undefined ? { lines } : { lines, violation };
}

/** Which module route a path is; `unknown-session-sync` is a path under `session-sync` the module answers 404 itself. */
type Route = "hub-settings" | "project-settings" | "unknown-session-sync" | "sessions";

function classify(path: string[]): Route | undefined {
  if (path[0] === "session-sync" && path[1] === "settings" && path.length === 2) return "hub-settings";
  if (path[0] !== "projects") return undefined;
  if (path[2] === "session-sync") return path[3] === "settings" && path.length === 4 ? "project-settings" : "unknown-session-sync";
  return path[2] === "synced-sessions" ? "sessions" : undefined;
}

/**
 * The synced-session routes and the session-sync settings routes. `handle`
 * returns `undefined` for any other path so the caller keeps dispatching.
 * Every mutation runs in the mutation queue and in one SQLite transaction,
 * after re-authenticating inside the queue.
 */
export function createSessionSyncHttp(dependencies: Dependencies) {
  const { store, authenticate, checkOrigin, serialized, now, respond, limits } = dependencies;
  const sweepBatchSize = Math.max(1, Math.trunc(dependencies.sweepBatchSize ?? RETENTION_SWEEP_BATCH));
  const maxOwnerSessions = Math.max(1, Math.trunc(dependencies.maxOwnerSessions ?? OWNER_SESSIONS_MAX));
  const pause = dependencies.pause ?? ((): Promise<void> => new Promise<void>((resolve) => { setImmediate(resolve); }));
  const repository = store.sessionSync;
  const stamp = (): string => new Date(now()).toISOString();

  // -- request plumbing ------------------------------------------------------

  /** Reads a JSON body under the session-sync request limit; an over-limit body is 413 `sync-limit-exceeded`. */
  async function readBody(request: Request): Promise<unknown> {
    if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) fail(400, "json-required", "Expected application/json");
    if (!request.body) fail(400, "invalid-json", "JSON body required");
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (declared > limits.maxRequestBytes) refuse(413, "sync-limit-exceeded", "Request exceeds the session sync request limit", { limit: { kind: "request-bytes", max: limits.maxRequestBytes, actual: declared } });
    const reader = request.body.getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limits.maxRequestBytes) break;
        parts.push(value);
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    if (size > limits.maxRequestBytes) refuse(413, "sync-limit-exceeded", "Request exceeds the session sync request limit", { limit: { kind: "request-bytes", max: limits.maxRequestBytes, actual: size } });
    try {
      return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
    } catch {
      return fail(400, "invalid-json", "Invalid JSON body");
    }
  }

  /** A 200 answer whose body is JSON text that is already serialised, under the headers `respond` sets. */
  const respondText = (text: string): Response => new Response(text, { status: 200, headers: respond(null).headers });

  /** Re-authenticates inside the mutation queue: the session may have changed while the request waited. */
  async function reauthenticate(request: Request, identity: Identity, projectId?: string): Promise<Principal> {
    const current = await authenticate(request);
    if (current.actor.id !== identity.actor.id) fail(403, "access-denied", "Session changed");
    if (current.cookie && request.method !== "GET") checkOrigin(request);
    if (projectId !== undefined) {
      if (!hasProjectAccess(current.actor, projectId)) refuse(403, "project-scope-denied", "Project access denied");
      authorizeAgentRequest(current.actor, ["projects", projectId, "synced-sessions"], request.method);
    }
    return current.actor;
  }

  /**
   * One mutation: queued, re-authenticated, atomic. A refusal thrown inside rolls everything back.
   * The project is looked up again inside the queue: it may have been deleted while the request waited.
   */
  function mutation(request: Request, identity: Identity, projectId: string | undefined, action: (actor: Principal) => Response): Promise<Response> {
    return serialized(async () => {
      const actor = await reauthenticate(request, identity, projectId);
      return store.workTransaction(() => {
        if (projectId !== undefined) requireProject(projectId);
        return action(actor);
      });
    });
  }

  /** Decides one action on one session id and returns the live session, or refuses with the table's answer. */
  function authorizeSession(actor: Principal, projectId: string, sessionId: string, action: SessionAction, installationId?: string): SyncedSession {
    const found = repository.get(sessionId, projectId);
    const decision = decideSessionAccess({ principal: actor, projectId, action, target: sessionTarget(found), ...(installationId === undefined ? {} : { installationId }) });
    if (!decision.allow) {
      const tombstone = decision.code === "session-deleted" && found?.kind === "tombstone" ? found.tombstone : undefined;
      return refuse(decision.status, decision.code, REFUSAL_MESSAGES[decision.code], tombstone ? { tombstone } : {});
    }
    return found?.kind === "session" ? found.session : refuse(404, "not-found", REFUSAL_MESSAGES["not-found"]);
  }

  function requireProject(projectId: string): void {
    if (!store.project(projectId)) fail(404, "not-found", "Project not found");
  }

  function requireSyncEnabled(projectId: string): void {
    const effective = repository.settings.effective(projectId);
    if (effective.enabled) return;
    refuse(403, "session-sync-disabled", effective.hubEnabled ? "Session sync is disabled for this project" : "Session sync is disabled for this Hub");
  }

  // -- uploads ---------------------------------------------------------------

  /** What an upload needs of its lines, worked out once before the mutation queue is taken. */
  type Preparation = {
    lines: PreparedLine[];
    contextLines: PreparedLine[];
    requestDigest: string;
    /** The largest line of the upload, archive and context together. */
    largestLineBytes: number;
    /** The message of the first line that is not a storable object, archive lines before context lines. */
    violation?: string;
  };

  type Upload = {
    kind: "append" | "replace" | "context";
    operationId: string;
    installationId: string;
    expectedGeneration: number;
    expectedNextSeq?: number;
    expectedPrefixDigest?: string;
    resultPrefixDigest?: string;
    context?: RawContextUpload;
    prepared: Preparation;
    run: (checked: { lines: PreparedLine[]; context: StorageContext | undefined }, operation: { operationId: string; requestDigest: string }, at: string) => SyncReceipt;
  };

  const sum = (lines: readonly PreparedLine[]): number => lines.reduce((total, line) => total + line.bytes, 0);

  /**
   * Walks every line once, in batches with a turn of the event loop between them (`prepareLines`), so that
   * nothing is left to walk inside the mutation queue. The request digest is the SHA-256 of the canonical JSON
   * of `{ route, body }` where the elements of `lines` and `context.lines` are replaced by their line digests,
   * which leave out the write timestamp.
   */
  async function prepare(kind: Upload["kind"], parsed: { lines?: unknown[]; context?: RawContextUpload }): Promise<Preparation> {
    const archive = await prepareLines(parsed.lines ?? [], "lines", pause);
    const context = await prepareLines(parsed.context?.lines ?? [], "context.lines", pause);
    const folded = {
      ...parsed,
      ...(parsed.lines === undefined ? {} : { lines: archive.lines.map((line) => line.digest) }),
      ...(parsed.context === undefined ? {} : { context: { ...parsed.context, lines: context.lines.map((line) => line.digest) } }),
    };
    const violation = archive.violation ?? context.violation;
    return {
      lines: archive.lines,
      contextLines: context.lines,
      requestDigest: sha256(canonicalJson({ route: kind, body: folded })),
      largestLineBytes: [...archive.lines, ...context.lines].reduce((largest, line) => Math.max(largest, line.bytes), 0),
      ...(violation === undefined ? {} : { violation }),
    };
  }

  /**
   * The refusals that need no line, decided before the per-line pass so that a caller who may not write the
   * session, or who sends too many lines, costs the Hub no more than reading the body. A read outside the
   * queue: the same checks run again, authoritatively, inside it. Sync being disabled is refused here only
   * when no receipt exists, because a retried operation still gets its receipt back.
   */
  function precheck(actor: Principal, projectId: string, sessionId: string, kind: Upload["kind"], parsed: { installationId: string; operationId: string; lines?: readonly unknown[]; context?: { lines: readonly unknown[] } }): void {
    const session = authorizeSession(actor, projectId, sessionId, kind, parsed.installationId);
    if (!repository.receipts.get(sessionId, parsed.operationId)) requireSyncEnabled(projectId);
    const sent = parsed.lines?.length ?? 0;
    if (sent > limits.maxArchiveLines) {
      const actual = (kind === "append" ? session.nextSeq : 0) + sent;
      refuse(413, "sync-limit-exceeded", "The archive would exceed the session sync line limit", { limit: { kind: "archive-lines", max: limits.maxArchiveLines, actual } });
    }
    const contextSent = parsed.context?.lines.length ?? 0;
    if (contextSent > limits.maxArchiveLines) refuse(413, "sync-limit-exceeded", "The context window exceeds the session sync line limit", { limit: { kind: "archive-lines", max: limits.maxArchiveLines, actual: contextSent } });
  }

  /** Steps 1 to 11 of plan.md section 6, inside the caller's transaction. */
  function applyUpload(actor: Principal, projectId: string, sessionId: string, upload: Upload): Response {
    const action: SessionAction = upload.kind;
    const session = authorizeSession(actor, projectId, sessionId, action, upload.installationId);
    const { prepared, context: rawContext } = upload;
    const { requestDigest } = prepared;
    const prior = repository.receipts.get(sessionId, upload.operationId);
    if (prior) {
      if (prior.requestDigest !== requestDigest) refuse(409, "idempotency-conflict", "Operation id was already used for another payload");
      return respond({ receipt: prior.receipt } satisfies ReceiptResponse);
    }
    requireSyncEnabled(projectId);
    const counters = countersOf(session);
    const oversized = prepared.largestLineBytes > limits.maxLineBytes ? [...prepared.lines, ...prepared.contextLines].find((line) => line.bytes > limits.maxLineBytes) : undefined;
    if (oversized) refuse(413, "sync-limit-exceeded", "A line exceeds the session sync line limit", { limit: { kind: "line-bytes", max: limits.maxLineBytes, actual: oversized.bytes } });
    const archiveLines = (upload.kind === "append" ? counters.nextSeq : 0) + prepared.lines.length;
    if (archiveLines > limits.maxArchiveLines) refuse(413, "sync-limit-exceeded", "The archive would exceed the session sync line limit", { limit: { kind: "archive-lines", max: limits.maxArchiveLines, actual: archiveLines } });
    const usage = repository.ownerBytes(sessionId, { kind: upload.kind, lineBytes: sum(prepared.lines), ...(rawContext === undefined ? {} : { contextBytes: sum(prepared.contextLines) }) });
    if (usage && usage.projected > limits.maxOwnerBytes && usage.projected > usage.current)
      refuse(413, "sync-limit-exceeded", "The owner would exceed the session sync storage budget", { limit: { kind: "owner-bytes", max: limits.maxOwnerBytes, actual: usage.projected } });
    const stale =
      upload.expectedGeneration !== counters.generation ||
      (upload.kind === "append" && (upload.expectedNextSeq !== counters.nextSeq || upload.expectedPrefixDigest !== counters.prefixDigest)) ||
      (rawContext !== undefined && rawContext.contextVersion !== counters.contextVersion + 1);
    if (stale) refuse(409, "stale-expectation", "The session moved on; refresh its counters and retry", { current: counters });
    if (prepared.violation !== undefined) fail(400, "forbidden-field", prepared.violation);
    const context = rawContext;
    if (upload.resultPrefixDigest !== undefined) {
      const computed = prepared.lines.reduce((digest, line) => extendPrefixDigestWith(digest, line.digest), upload.kind === "append" ? counters.prefixDigest : EMPTY_ARCHIVE_DIGEST);
      if (computed !== upload.resultPrefixDigest) refuse(400, "digest-mismatch", "resultPrefixDigest does not match the uploaded lines");
    }
    if (context?.digest !== undefined && context.digest !== contextDigestOfLineDigests(prepared.contextLines.map((line) => line.digest))) refuse(400, "digest-mismatch", "context.digest does not match the uploaded context lines");
    const stored = context === undefined ? undefined : { contextVersion: context.contextVersion, lines: prepared.contextLines };
    return respond({ receipt: upload.run({ lines: prepared.lines, context: stored }, { operationId: upload.operationId, requestDigest }, stamp()) } satisfies ReceiptResponse);
  }

  async function upload(request: Request, identity: Identity, projectId: string, sessionId: string, kind: Upload["kind"]): Promise<Response> {
    const body = await readBody(request);
    let prepared: Upload;
    if (kind === "append") {
      const parsed = parseAppend(body);
      precheck(identity.actor, projectId, sessionId, kind, parsed);
      prepared = {
        kind, prepared: await prepare(kind, parsed), operationId: parsed.operationId, installationId: parsed.installationId, expectedGeneration: parsed.expectedGeneration,
        expectedNextSeq: parsed.expectedNextSeq, expectedPrefixDigest: parsed.expectedPrefixDigest,
        ...(parsed.resultPrefixDigest === undefined ? {} : { resultPrefixDigest: parsed.resultPrefixDigest }),
        ...(parsed.context === undefined ? {} : { context: parsed.context }),
        run: (checked, operation, at) =>
          repository.append(sessionId, {
            lines: checked.lines, operation, now: at,
            ...(checked.context === undefined ? {} : { context: checked.context }),
            ...(parsed.meta === undefined ? {} : { meta: parsed.meta }),
            ...(parsed.more === undefined ? {} : { more: parsed.more }),
          }),
      };
    } else if (kind === "replace") {
      const parsed = parseReplace(body);
      precheck(identity.actor, projectId, sessionId, kind, parsed);
      prepared = {
        kind, prepared: await prepare(kind, parsed), operationId: parsed.operationId, installationId: parsed.installationId, expectedGeneration: parsed.expectedGeneration, context: parsed.context,
        ...(parsed.resultPrefixDigest === undefined ? {} : { resultPrefixDigest: parsed.resultPrefixDigest }),
        run: (checked, operation, at) =>
          repository.replace(sessionId, { lines: checked.lines, context: checked.context!, meta: parsed.meta, operation, now: at, ...(parsed.more === undefined ? {} : { more: parsed.more }) }),
      };
    } else {
      const parsed = parseContextRequest(body);
      precheck(identity.actor, projectId, sessionId, kind, parsed);
      prepared = {
        kind, prepared: await prepare(kind, parsed), operationId: parsed.operationId, installationId: parsed.installationId, expectedGeneration: parsed.expectedGeneration, context: parsed.context,
        run: (checked, operation, at) => repository.putContext(sessionId, { context: checked.context!, operation, now: at }),
      };
    }
    const answered = await mutation(request, identity, projectId, (actor) => applyUpload(actor, projectId, sessionId, prepared));
    // A replace leaves the lines of the old generation past the line-delete bound to the purge.
    if (kind === "replace") startPurge();
    return answered;
  }

  // -- session routes --------------------------------------------------------

  async function create(request: Request, identity: Identity, projectId: string): Promise<Response> {
    const body = await readBody(request);
    return mutation(request, identity, projectId, (actor) => {
      const decision = decideSessionAccess({ principal: actor, projectId, action: "create", target: { kind: "none" } });
      if (!decision.allow) refuse(decision.status, decision.code, REFUSAL_MESSAGES[decision.code]);
      requireSyncEnabled(projectId);
      const input = parseCreate(body);
      // A session record and the tombstone that replaces it are kept outside the byte budget, so their number is bounded here.
      if (!repository.hasOrigin(actor.id, projectId, input) && repository.ownerSessionCount(actor.id, maxOwnerSessions) >= maxOwnerSessions)
        fail(413, "quota-exceeded", "This person already holds as many synced sessions as one person may hold on this Hub");
      const outcome = repository.createOrGet({
        projectId, owner: { id: actor.id, label: actor.email ?? actor.id },
        origin: { installationId: input.installationId, localSessionId: input.localSessionId, machineLabel: input.machineLabel, projectPath: input.projectPath },
        meta: input.meta, visibility: input.visibility ?? "private", now: stamp(),
      });
      if (outcome.kind === "tombstoned") return refuse(410, "session-deleted", REFUSAL_MESSAGES["session-deleted"], { tombstone: outcome.tombstone });
      return respond({ session: outcome.session, created: outcome.kind === "created" } satisfies CreateSyncedSessionResponse, outcome.kind === "created" ? 201 : 200);
    });
  }

  function list(request: Request, identity: Identity, projectId: string): Response {
    const params = new URL(request.url).searchParams;
    const requested = queryCount(params, "limit", 1);
    const cursor = queryText(params, "cursor", 400);
    const after = cursor === undefined ? undefined : decodeListCursor(cursor);
    if (cursor !== undefined && after === undefined) fail(400, "invalid-request", "cursor is not a cursor this Hub issued");
    const page = repository.listByProject(projectId, { id: identity.actor.id }, {
      limit: Math.min(requested ?? SESSION_LIST_DEFAULT_LIMIT, SESSION_LIST_MAX_LIMIT),
      ...(after === undefined ? {} : { after }),
    });
    return respond(page satisfies ListSyncedSessionsResponse);
  }

  function readArchive(request: Request, identity: Identity, projectId: string, sessionId: string): Response {
    authorizeSession(identity.actor, projectId, sessionId, "read");
    const params = new URL(request.url).searchParams;
    const fromSeq = queryCount(params, "fromSeq");
    const limit = queryCount(params, "limit", 1);
    // Served as stored: a page of several megabytes is not parsed and serialised again on the Hub's one thread.
    const page = repository.readArchiveText(sessionId, {
      ...(fromSeq === undefined ? {} : { fromSeq }), ...(limit === undefined ? {} : { limit }), maxResponseBytes: limits.maxRequestBytes,
    });
    return page === undefined ? refuse(404, "not-found", REFUSAL_MESSAGES["not-found"]) : respondText(page);
  }

  function readContext(identity: Identity, projectId: string, sessionId: string): Response {
    authorizeSession(identity.actor, projectId, sessionId, "read");
    const context = repository.readContextText(sessionId);
    return context === undefined ? refuse(404, "context-not-found", "No context was uploaded for the current generation") : respondText(context);
  }

  async function setVisibility(request: Request, identity: Identity, projectId: string, sessionId: string): Promise<Response> {
    const body = await readBody(request);
    return mutation(request, identity, projectId, (actor) => {
      authorizeSession(actor, projectId, sessionId, "visibility");
      const { visibility } = parseSetVisibility(body);
      return respond({ session: repository.setVisibility(sessionId, visibility) } satisfies SetVisibilityResponse);
    });
  }

  async function remove(request: Request, identity: Identity, projectId: string, sessionId: string): Promise<Response> {
    const answered = await mutation(request, identity, projectId, (actor) => {
      const found = repository.get(sessionId, projectId);
      const decision = decideSessionAccess({ principal: actor, projectId, action: "delete", target: sessionTarget(found) });
      if (!decision.allow) return refuse(decision.status, decision.code, REFUSAL_MESSAGES[decision.code]);
      const tombstone = repository.tombstone(sessionId, "owner", stamp());
      return tombstone ? respond({ tombstone } satisfies DeleteSyncedSessionResponse) : refuse(404, "not-found", REFUSAL_MESSAGES["not-found"]);
    });
    // The lines past the line-delete bound are deleted after the answer, a bounded transaction at a time.
    startPurge();
    return answered;
  }

  async function sessions(request: Request, path: string[], identity: Identity): Promise<Response> {
    const projectId = path[1]!;
    if (!hasProjectAccess(identity.actor, projectId)) refuse(403, "project-scope-denied", "Project access denied");
    const method = request.method;
    const wrongMethod = (): never => fail(405, "method-not-allowed", "Unsupported method");
    if (path.length === 3) {
      if (method === "GET") return list(request, identity, projectId);
      return method === "POST" ? create(request, identity, projectId) : wrongMethod();
    }
    const sessionId = path[3]!;
    if (path.length === 4) {
      if (method === "GET") {
        const session = authorizeSession(identity.actor, projectId, sessionId, "read");
        return respond({ session } satisfies GetSyncedSessionResponse);
      }
      return method === "DELETE" ? remove(request, identity, projectId, sessionId) : wrongMethod();
    }
    if (path.length !== 5) return fail(404, "not-found", "Route not found");
    switch (path[4]) {
      case "archive": return method === "GET" ? readArchive(request, identity, projectId, sessionId) : wrongMethod();
      case "context":
        if (method === "GET") return readContext(identity, projectId, sessionId);
        return method === "POST" ? upload(request, identity, projectId, sessionId, "context") : wrongMethod();
      case "append": return method === "POST" ? upload(request, identity, projectId, sessionId, "append") : wrongMethod();
      case "replace": return method === "POST" ? upload(request, identity, projectId, sessionId, "replace") : wrongMethod();
      case "visibility": return method === "POST" ? setVisibility(request, identity, projectId, sessionId) : wrongMethod();
      default: return fail(404, "not-found", "Route not found");
    }
  }

  // -- settings --------------------------------------------------------------

  const isOperator = (actor: Principal): boolean => actor.kind === "human" && actor.role === "operator" && actor.readOnly !== true;
  const requireOperator = (actor: Principal): void => {
    if (!isOperator(actor)) refuse(403, "operator-required", "Changing session sync settings requires an operator");
  };

  /** Hub-wide settings are not available to a principal confined to a project list, for reads and writes alike. */
  const requireUnconfined = (actor: Principal): void => {
    if (actor.projectIds !== undefined) refuse(403, "project-scope-denied", "Hub settings are not available to a project-scoped principal");
  };

  function hubSettings(): HubSessionSyncSettings {
    const hub = repository.settings.hub();
    return { enabled: hub.enabled, retentionDays: hub.retentionDays, limits: { ...limits } };
  }

  function projectSettings(actor: Principal, projectId: string): ProjectSessionSyncSettings {
    const effective = repository.settings.effective(projectId);
    const canOwn = isPersonalWriter(actor) && hasProjectAccess(actor, projectId);
    return { enabled: effective.enabled, hubEnabled: effective.hubEnabled, projectEnabled: effective.projectEnabled, retentionDays: effective.retentionDays, limits: { ...limits }, canOwn };
  }

  async function hubSettingsRoute(request: Request, identity: Identity): Promise<Response> {
    if (request.method === "GET") {
      requireUnconfined(identity.actor);
      return respond(hubSettings());
    }
    if (request.method !== "POST") return fail(405, "method-not-allowed", "Unsupported method");
    requireUnconfined(identity.actor);
    requireOperator(identity.actor);
    const update = parseHubSettings(await readBody(request));
    return mutation(request, identity, undefined, (actor) => {
      requireUnconfined(actor);
      requireOperator(actor);
      repository.settings.updateHub(update);
      return respond(hubSettings());
    });
  }

  async function projectSettingsRoute(request: Request, identity: Identity, projectId: string): Promise<Response> {
    if (!hasProjectAccess(identity.actor, projectId)) refuse(403, "project-scope-denied", "Project access denied");
    requireProject(projectId);
    if (request.method === "GET") return respond(projectSettings(identity.actor, projectId));
    if (request.method !== "POST") return fail(405, "method-not-allowed", "Unsupported method");
    requireOperator(identity.actor);
    const { enabled } = parseProjectSettings(await readBody(request));
    return mutation(request, identity, projectId, (actor) => {
      requireOperator(actor);
      repository.settings.setProject(projectId, enabled);
      return respond(projectSettings(actor, projectId));
    });
  }

  // -- entry -----------------------------------------------------------------

  const failureResponse = (error: SyncRefusal): Response =>
    respond({ error: { code: error.code, message: error.message, ...error.extra } }, error.status);

  /** Tombstones one batch of the sessions past the Hub retention, synchronously; the caller serializes it when requests may be running. */
  function sweepBatch(at: Date): { swept: number; more: boolean } {
    const batch = store.workTransaction(() => repository.sweepRetention(at, sweepBatchSize));
    return { swept: batch.swept.length, more: batch.more };
  }

  let purging = false;

  /**
   * Deletes the lines that a delete, a sweep, a replace or a project purge left behind: one turn of the mutation
   * queue per bounded transaction and a turn of the event loop between two, until none is left or the Hub is
   * stopping. One run at a time; what a busy or closing queue refuses stays recorded for the next run.
   */
  async function purgePendingLines(): Promise<void> {
    if (purging) return;
    purging = true;
    try {
      while (!dependencies.stopped?.()) {
        const more = await serialized(async () => (dependencies.stopped?.() ? false : store.workTransaction(() => repository.purgeLines())));
        if (!more) return;
        await pause();
      }
    } catch (error) {
      if (!(error instanceof HubFailure && (error.code === "hub-stopping" || error.code === "hub-busy"))) throw error;
    } finally {
      purging = false;
    }
  }

  /** Starts a purge run without waiting for it, when lines wait and none is running. */
  function startPurge(): void {
    if (purging || dependencies.stopped?.() || !repository.hasPendingPurge()) return;
    void purgePendingLines().catch((error: unknown) => console.error("Hub synced-session line purge failed", error instanceof Error ? error.name : "UnknownError"));
  }

  return {
    /** Whether the path belongs to this module (the server uses it to place the project-scope check). */
    owns(path: string[]): boolean {
      const route = classify(path);
      return route !== undefined && route !== "unknown-session-sync";
    },

    async handle(request: Request, path: string[], identity: Identity): Promise<Response | undefined> {
      try {
        switch (classify(path)) {
          case "hub-settings": return await hubSettingsRoute(request, identity);
          case "project-settings": return await projectSettingsRoute(request, identity, path[1]!);
          case "unknown-session-sync": return fail(404, "not-found", "Route not found");
          case "sessions":
            requireProject(path[1]!);
            return await sessions(request, path, identity);
          default: return undefined;
        }
      } catch (error) {
        if (error instanceof SyncRefusal) return failureResponse(error);
        if (error instanceof SessionSyncStorageError && error.kind === "not-found") return failureResponse(new SyncRefusal(404, "not-found", REFUSAL_MESSAGES["not-found"]));
        throw error;
      }
    },

    /**
     * Startup sweep: every batch in turn, no requests are running yet. Returns the sessions tombstoned. Lines
     * past the line-delete bound, and any an earlier run left, are deleted after the Hub has started serving.
     */
    sweepRetentionAtStart(at: Date = new Date(now())): number {
      let total = 0;
      while (true) {
        const batch = sweepBatch(at);
        total += batch.swept;
        if (!batch.more) break;
      }
      startPurge();
      return total;
    },

    /**
     * Tombstones the sessions past the Hub retention in batches, then deletes the lines waiting to be purged.
     * A batch is bounded by the sessions it tombstones and by the lines it deletes; each takes one turn of the
     * mutation queue, with a turn of the event loop between two, so that requests are read and answered while a
     * backlog is worked off. It stops, with what it has done, when the Hub is stopping. Returns the sessions
     * tombstoned.
     */
    async sweepRetention(at: Date = new Date(now())): Promise<number> {
      let total = 0;
      while (!dependencies.stopped?.()) {
        let batch: { swept: number; more: boolean };
        try {
          batch = await serialized(async () => (dependencies.stopped?.() ? { swept: 0, more: false } : sweepBatch(at)));
        } catch (error) {
          if (error instanceof HubFailure && error.code === "hub-stopping") return total;
          throw error;
        }
        total += batch.swept;
        if (!batch.more) break;
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      // A stopping Hub closes its store at once: nothing below may read it then.
      if (!dependencies.stopped?.() && repository.hasPendingPurge()) await purgePendingLines();
      return total;
    },
  };
}
