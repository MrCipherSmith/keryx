import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  ARCHIVE_PAGE_DEFAULT_LIMIT,
  ARCHIVE_PAGE_MAX_LIMIT,
  SESSION_LIST_DEFAULT_LIMIT,
  EMPTY_ARCHIVE_DIGEST,
  EMPTY_CONTEXT_DIGEST,
  RECEIPTS_KEPT_PER_SESSION,
  canonicalLine,
  contextDigestOfLineDigests,
  digestOfCanonicalText,
  extendPrefixDigestWith,
  type ArchiveResponse,
  type ContextResponse,
  type SessionLine,
  type SessionTombstone,
  type SessionVisibility,
  type SyncReceipt,
  type SyncedSession,
  type SyncedSessionMeta,
  type SyncedSessionOrigin,
} from "./contract";

/**
 * Synced-session storage: six additive tables and a synchronous repository.
 *
 * The repository makes no authorization, limit or idempotency decision: the
 * route layer does, inside one transaction around these calls. Two things it
 * does itself, because paging needs them in SQL: the project list is filtered
 * by the viewer the caller names, and a read by id is confined to the project
 * the caller names. Both scopes are required arguments, so an unfiltered read
 * is written out at its call site.
 *
 * It also enforces what must hold whatever the caller does: archive sequence
 * numbers are contiguous from 0 inside a generation, a (session, generation,
 * seq) position is held once, context versions only move forward by one, and a
 * tombstoned session never regains a row.
 *
 * Deleting lines is bounded work. A delete, a retention sweep, a replace and a
 * project purge remove at most `LINE_DELETE_ROWS` lines or `LINE_DELETE_BYTES`
 * of them in their own transaction and record the rest in the purge table;
 * `purgeLines` removes that rest in further transactions of the same size.
 * Lines waiting there belong to no live generation, so no read returns them.
 */

const SESSION_TABLE = "synced_session";
const ENTRY_TABLE = "synced_session_entry";
const CONTEXT_TABLE = "synced_session_context";
const OPERATION_TABLE = "synced_session_operation";
const SETTING_TABLE = "synced_session_setting";
const PURGE_TABLE = "synced_session_purge";

/** Sessions one retention sweep turn tombstones at most; the lines it deletes are bounded separately. */
export const RETENTION_SWEEP_BATCH = 200;
/** Lines one transaction deletes at most. */
export const LINE_DELETE_ROWS = 2000;
/** Stored line bytes one transaction deletes at most (one line is always deleted): what one default upload request writes. */
export const LINE_DELETE_BYTES = 8 * 1024 * 1024;

/** The bound on the lines one transaction deletes. */
export type LineDeleteBudget = { rows: number; bytes: number };

export type SessionSyncRepositoryOptions = { lineDelete?: Partial<LineDeleteBudget> };

export const SESSION_SYNC_TABLES = [SESSION_TABLE, ENTRY_TABLE, CONTEXT_TABLE, OPERATION_TABLE, SETTING_TABLE, PURGE_TABLE] as const;

/** `belowGeneration` of a purge row that covers every generation of its session. */
const EVERY_GENERATION = Number.MAX_SAFE_INTEGER;

const ROW_SHAPE = "id TEXT PRIMARY KEY, projectId TEXT, sessionId TEXT, generation INTEGER, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body))";

/**
 * Creates the synced-session tables and indexes. It adds and never removes: no table, row or schema marker of
 * another module is touched, and the one change to a table of its own is the `bytes` upgrade below.
 */
export function migrateSessionSync(db: Database): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS ${SESSION_TABLE} (${ROW_SHAPE});` +
      `CREATE TABLE IF NOT EXISTS ${ENTRY_TABLE} (${ROW_SHAPE}, bytes INTEGER);` +
      `CREATE TABLE IF NOT EXISTS ${CONTEXT_TABLE} (${ROW_SHAPE});` +
      `CREATE TABLE IF NOT EXISTS ${OPERATION_TABLE} (${ROW_SHAPE});` +
      `CREATE TABLE IF NOT EXISTS ${SETTING_TABLE} (id TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_valid(body)));` +
      `CREATE TABLE IF NOT EXISTS ${PURGE_TABLE} (sessionId TEXT PRIMARY KEY, belowGeneration INTEGER NOT NULL)`,
  );
  // Upgrade of a database written by a build of this feature from before line sizes were stored (no released
  // version wrote one; a trial Hub may have): the entry table has no `bytes` column and the session records
  // have no byte counters. Add the column, fill it, and give every live session the counters the owner budget
  // sums, in one step, so such a session is not counted from zero.
  if (!db.query<{ name: string }, []>(`PRAGMA table_info(${ENTRY_TABLE})`).all().some((column) => column.name === "bytes")) {
    db.transaction(() => {
      db.exec(`ALTER TABLE ${ENTRY_TABLE} ADD COLUMN bytes INTEGER`);
      db.exec(`UPDATE ${ENTRY_TABLE} SET bytes=length(CAST(body AS BLOB))`);
      db.exec(
        `UPDATE ${SESSION_TABLE} SET body=json_set(body,` +
          ` '$.entryBytes', (SELECT coalesce(sum(e.bytes),0) FROM ${ENTRY_TABLE} e WHERE e.sessionId=${SESSION_TABLE}.id AND e.generation=json_extract(${SESSION_TABLE}.body,'$.generation')),` +
          ` '$.contextBytes', coalesce((SELECT sum(length(CAST(line.value AS BLOB))) FROM ${CONTEXT_TABLE} c, json_each(c.body,'$.lines') line WHERE c.id=${SESSION_TABLE}.id AND c.generation=json_extract(${SESSION_TABLE}.body,'$.generation')),0))` +
          ` WHERE json_extract(body,'$.deleted') IS NULL AND json_extract(body,'$.entryBytes') IS NULL`,
      );
    })();
  }
  db.exec(
    `CREATE INDEX IF NOT EXISTS synced_session_project ON ${SESSION_TABLE}(projectId, id);` +
      `CREATE INDEX IF NOT EXISTS synced_session_project_recent ON ${SESSION_TABLE}(projectId, json_extract(body,'$.syncedAt') DESC, id);` +
      `CREATE INDEX IF NOT EXISTS synced_session_owner ON ${SESSION_TABLE}(json_extract(body,'$.ownerId'));` +
      // Covers the owner budget: the two counters of the owner's live sessions are summed from this index and no
      // record is read. `deleted` is a column, not a partial-index condition, because only then is the index covering.
      `CREATE INDEX IF NOT EXISTS synced_session_owner_usage ON ${SESSION_TABLE}(json_extract(body,'$.ownerId'), json_extract(body,'$.deleted'), json_extract(body,'$.entryBytes'), json_extract(body,'$.contextBytes'));` +
      // The retention sweep reads the oldest live sessions first and no other row.
      `CREATE INDEX IF NOT EXISTS synced_session_live_synced ON ${SESSION_TABLE}(json_extract(body,'$.syncedAt')) WHERE json_extract(body,'$.deleted') IS NULL;` +
      `CREATE UNIQUE INDEX IF NOT EXISTS synced_session_origin ON ${SESSION_TABLE}(json_extract(body,'$.originKey'));` +
      `CREATE UNIQUE INDEX IF NOT EXISTS synced_session_entry_position ON ${ENTRY_TABLE}(sessionId, generation, seq);` +
      // Covers the size pass of an archive read, which must not read a line body to measure it.
      `CREATE INDEX IF NOT EXISTS synced_session_entry_size ON ${ENTRY_TABLE}(sessionId, generation, seq, bytes);` +
      `CREATE INDEX IF NOT EXISTS synced_session_context_session ON ${CONTEXT_TABLE}(sessionId);` +
      `CREATE INDEX IF NOT EXISTS synced_session_operation_order ON ${OPERATION_TABLE}(sessionId, seq)`,
  );
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** A live session as stored: the public record plus the origin key and the byte counters the owner budget sums. */
type StoredSession = SyncedSession & { originKey: string; entryBytes: number; contextBytes: number };
type StoredTombstone = SessionTombstone & { originKey: string };
type StoredRecord = StoredSession | StoredTombstone;

/** A session or its tombstone, with the origin key left out. */
export type SessionLookup = { kind: "session"; session: SyncedSession } | { kind: "tombstone"; tombstone: SessionTombstone };

export type SessionOwner = { id: string; label: string };

/**
 * One archive or context line with the work the upload needs done once: its
 * stored JSON text, that text's UTF-8 size and its line digest. The route layer
 * builds these before it takes the mutation queue and the repository reuses
 * them, so a line is serialised and canonicalised once per upload.
 */
export class PreparedLine {
  constructor(
    readonly text: string,
    readonly bytes: number,
    /** `lineDigest` of the line; empty for a value that is not an object (the route refuses those before storage). */
    readonly digest: string,
  ) {}
}

export function prepareLine(line: unknown): PreparedLine {
  const text = JSON.stringify(line);
  const isObject = line !== null && typeof line === "object" && !Array.isArray(line);
  return new PreparedLine(text, Buffer.byteLength(text, "utf8"), isObject ? digestOfCanonicalText(canonicalLine(line as SessionLine)) : "");
}

/** A line as the repository accepts it: a plain line, or one the caller already prepared. */
export type LineInput = SessionLine | PreparedLine;

export type StorageContext = { contextVersion: number; lines: readonly LineInput[]; digest?: string };

const prepared = (line: LineInput): PreparedLine => (line instanceof PreparedLine ? line : prepareLine(line));

/** An opaque position in the project list: the `syncedAt` and id of the last session of the previous page. */
export type ListCursor = { syncedAt: string; id: string };

export const encodeListCursor = (cursor: ListCursor): string => Buffer.from(JSON.stringify([cursor.syncedAt, cursor.id]), "utf8").toString("base64url");

/** The position a cursor names, or `undefined` for text that is not a cursor this module wrote. */
export function decodeListCursor(value: string): ListCursor | undefined {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    if (Array.isArray(parsed) && parsed.length === 2 && typeof parsed[0] === "string" && typeof parsed[1] === "string") return { syncedAt: parsed[0], id: parsed[1] };
  } catch { /* not a cursor */ }
  return undefined;
}

/** Whose view a list is: a person sees their own sessions and the `project`-visible ones; `all-sessions` is every live session, for a caller that is not answering a person. */
export type ListViewer = { id: string } | "all-sessions";

/** A read by id that is not confined to a project, written out where it is meant. */
export const ANY_PROJECT: unique symbol = Symbol("any-project");
/** The project a read by id is confined to. */
export type ProjectScope = string | typeof ANY_PROJECT;

export type ListOptions = {
  limit?: number;
  after?: ListCursor;
};

export type SessionPage = { sessions: SyncedSession[]; nextCursor?: string };

/** How an upload would change what its owner stores, for the budget check. */
export type StorageChange = { kind: "append" | "replace" | "context"; lineBytes: number; contextBytes?: number };

export type CreateSessionInput = {
  projectId: string;
  owner: SessionOwner;
  origin: SyncedSessionOrigin;
  meta: SyncedSessionMeta;
  visibility: SessionVisibility;
  /** Hub time, ISO 8601. */
  now: string;
  /** Hub session id; a UUID is minted when absent. */
  id?: string;
};

export type CreateSessionOutcome =
  | { kind: "created"; session: SyncedSession }
  | { kind: "existing"; session: SyncedSession }
  | { kind: "tombstoned"; tombstone: SessionTombstone };

/** What identifies one accepted operation in its receipt. `requestDigest` lets the route compare a retry with the original. */
export type OperationIdentity = { operationId: string; requestDigest: string };

export type StoredReceipt = { receipt: SyncReceipt; requestDigest: string };

export type AppendInput = {
  lines: readonly LineInput[];
  context?: StorageContext;
  meta?: SyncedSessionMeta;
  more?: boolean;
  operation: OperationIdentity;
  now: string;
};

export type ReplaceInput = {
  lines: readonly LineInput[];
  context: StorageContext;
  meta: SyncedSessionMeta;
  more?: boolean;
  operation: OperationIdentity;
  now: string;
};

export type ContextInput = { context: StorageContext; operation: OperationIdentity; now: string };

export type ArchiveReadOptions = {
  fromSeq?: number;
  /** Clamped to 1..ARCHIVE_PAGE_MAX_LIMIT; defaults to ARCHIVE_PAGE_DEFAULT_LIMIT. */
  limit?: number;
  /** A page stops before its serialized JSON response (framing included) would exceed this many UTF-8 bytes; the first line is always returned. */
  maxResponseBytes?: number;
};

export type SessionSyncSettingsRow = { enabled: boolean; retentionDays: number | null };

export type EffectiveSessionSyncSettings = {
  enabled: boolean;
  hubEnabled: boolean;
  projectEnabled: boolean;
  retentionDays: number | null;
};

export type StorageFailureKind = "not-found" | "tombstoned" | "invariant";

/** A repository call was asked to do something that would break a storage invariant. The route layer is expected to have refused it earlier. */
export class SessionSyncStorageError extends Error {
  constructor(readonly kind: StorageFailureKind, message: string) {
    super(message);
    this.name = "SessionSyncStorageError";
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type BodyRow = { body: string };

const sha256Hex = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

/** The identity of a session across retries: owner, project, installation and local session id. Never returned to clients. */
export const originKeyOf = (ownerId: string, projectId: string, origin: Pick<SyncedSessionOrigin, "installationId" | "localSessionId">): string =>
  sha256Hex(JSON.stringify([ownerId, projectId, origin.installationId, origin.localSessionId]));

const isTombstone = (record: StoredRecord): record is StoredTombstone => "deleted" in record && record.deleted === true;

/** The record as clients see it: without the origin key and the byte counters. */
const stripOriginKey = <T extends { originKey: string }>(record: T): Omit<T, "originKey" | "entryBytes" | "contextBytes"> => {
  const { originKey: _originKey, entryBytes: _entryBytes, contextBytes: _contextBytes, ...rest } = record as T & { entryBytes?: number; contextBytes?: number };
  return rest;
};

/** Replaces the client-supplied metadata fields; optional ones that the new metadata omits are dropped. */
const withMeta = (session: StoredSession, meta: SyncedSessionMeta): StoredSession => {
  const { parentSessionId: _parent, restoredFrom: _restored, ...rest } = session;
  return {
    ...rest,
    title: meta.title,
    provider: meta.provider,
    model: meta.model,
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    messageCounts: meta.messageCounts,
    compactionCount: meta.compactionCount,
    git: meta.git,
    ...(meta.parentSessionId === undefined ? {} : { parentSessionId: meta.parentSessionId }),
    ...(meta.restoredFrom === undefined ? {} : { restoredFrom: meta.restoredFrom }),
  };
};

const failure = (kind: StorageFailureKind, message: string): SessionSyncStorageError => new SessionSyncStorageError(kind, message);

// ---------------------------------------------------------------------------
// Repository
// ---------------------------------------------------------------------------

export function sessionSyncRepository(db: Database, options: SessionSyncRepositoryOptions = {}) {
  migrateSessionSync(db);
  const lineDelete: LineDeleteBudget = {
    rows: Math.max(1, Math.trunc(options.lineDelete?.rows ?? LINE_DELETE_ROWS)),
    bytes: Math.max(1, Math.trunc(options.lineDelete?.bytes ?? LINE_DELETE_BYTES)),
  };

  const selectRecord = db.query<BodyRow, [string]>(`SELECT body FROM ${SESSION_TABLE} WHERE id=?`);
  const selectByOrigin = db.query<BodyRow, [string]>(`SELECT body FROM ${SESSION_TABLE} WHERE json_extract(body,'$.originKey')=?`);
  const insertSession = db.query<unknown, [string, string, string, string]>(`INSERT INTO ${SESSION_TABLE}(id, projectId, sessionId, body) VALUES (?, ?, ?, ?)`);
  const updateSession = db.query<unknown, [string, string]>(`UPDATE ${SESSION_TABLE} SET body=? WHERE id=?`);
  const PAGE_FILTER =
    `projectId=? AND json_extract(body,'$.deleted') IS NULL` +
    ` AND (? IS NULL OR json_extract(body,'$.visibility')='project' OR json_extract(body,'$.ownerId')=?)`;
  const PAGE_ORDER = ` ORDER BY json_extract(body,'$.syncedAt') DESC, id LIMIT ?`;
  const selectFirstPage = db.query<BodyRow, [string, string | null, string | null, number]>(`SELECT body FROM ${SESSION_TABLE} WHERE ${PAGE_FILTER}${PAGE_ORDER}`);
  // The cursor as a bound the index can seek to (`syncedAt<=?`), then the tie on id among the rows of that one instant.
  // A cursor written as one OR is applied as a filter, and every page then walks the project from its newest row.
  const selectPageAfter = db.query<BodyRow, [string, string | null, string | null, string, string, string, number]>(
    `SELECT body FROM ${SESSION_TABLE} WHERE ${PAGE_FILTER}` +
      ` AND json_extract(body,'$.syncedAt')<=? AND (json_extract(body,'$.syncedAt')<? OR id>?)${PAGE_ORDER}`,
  );
  // Live sessions only, answered from `synced_session_owner_usage` alone: no record is read, and no tombstone is visited.
  const selectOwnerBytes = db.query<{ bytes: number }, [string]>(
    `SELECT coalesce(sum(coalesce(json_extract(body,'$.entryBytes'),0) + coalesce(json_extract(body,'$.contextBytes'),0)),0) AS bytes FROM ${SESSION_TABLE}` +
      ` WHERE json_extract(body,'$.ownerId')=? AND json_extract(body,'$.deleted') IS NULL`,
  );
  // Every row of the owner, tombstones included, counted from `synced_session_owner`.
  // Never reads more index entries than the bound asked about: the caller wants "has it reached N", not the total.
  const countOwnerSessions = db.query<{ count: number }, [string, number]>(`SELECT count(*) AS count FROM (SELECT 1 FROM ${SESSION_TABLE} WHERE json_extract(body,'$.ownerId')=? LIMIT ?)`);
  const selectProjectSessionIds = db.query<{ id: string }, [string]>(`SELECT id FROM ${SESSION_TABLE} WHERE projectId=?`);
  const deleteProjectSessions = db.query<unknown, [string]>(`DELETE FROM ${SESSION_TABLE} WHERE projectId=?`);
  const anyLive = db.query<unknown, [string]>(`SELECT 1 FROM ${SESSION_TABLE} WHERE projectId=? AND json_extract(body,'$.deleted') IS NULL LIMIT 1`);
  // Oldest first, from `synced_session_live_synced`: the sweep reads expired live sessions and no other row.
  const selectExpired = db.query<{ id: string }, [string, number]>(
    `SELECT id FROM ${SESSION_TABLE} WHERE json_extract(body,'$.deleted') IS NULL AND json_extract(body,'$.syncedAt') < ? ORDER BY json_extract(body,'$.syncedAt') LIMIT ?`,
  );

  const insertEntry = db.query<unknown, [string, string, string, number, number, string, number]>(
    `INSERT INTO ${ENTRY_TABLE}(id, projectId, sessionId, generation, seq, body, bytes) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  // Sizes first, bodies only for the lines a page will carry: neither memory nor reads follow the row count.
  // The size is the stored `bytes`, answered from `synced_session_entry_size` without touching a line body.
  // Not a cached statement: it is iterated and left early, and a cached statement left early keeps its cursor.
  const ENTRY_SIZES_SQL = `SELECT seq, bytes AS size FROM ${ENTRY_TABLE} WHERE sessionId=? AND generation=? AND seq>=? ORDER BY seq LIMIT ?`;
  const selectEntryRange = db.query<{ seq: number; body: string }, [string, number, number, number]>(
    `SELECT seq, body FROM ${ENTRY_TABLE} WHERE sessionId=? AND generation=? AND seq>=? AND seq<=? ORDER BY seq`,
  );
  const selectLastSeq = db.query<{ last: number | null }, [string, number]>(`SELECT max(seq) AS last FROM ${ENTRY_TABLE} WHERE sessionId=? AND generation=?`);
  // The lines of a session below a generation, oldest first, with their sizes: answered from `synced_session_entry_size`.
  const selectDoomedLines = db.query<{ generation: number; seq: number; bytes: number | null }, [string, number, number]>(
    `SELECT generation, seq, bytes FROM ${ENTRY_TABLE} WHERE sessionId=? AND generation<? ORDER BY generation, seq LIMIT ?`,
  );
  const deleteLinesThrough = db.query<unknown, [string, number, number]>(`DELETE FROM ${ENTRY_TABLE} WHERE sessionId=? AND (generation, seq)<=(?, ?)`);
  const upsertPurge = db.query<unknown, [string, number]>(
    `INSERT INTO ${PURGE_TABLE}(sessionId, belowGeneration) VALUES (?, ?) ON CONFLICT(sessionId) DO UPDATE SET belowGeneration=max(belowGeneration, excluded.belowGeneration)`,
  );
  const settlePurge = db.query<unknown, [string, number]>(`DELETE FROM ${PURGE_TABLE} WHERE sessionId=? AND belowGeneration<=?`);
  const selectPurge = db.query<{ sessionId: string; belowGeneration: number }, []>(`SELECT sessionId, belowGeneration FROM ${PURGE_TABLE} ORDER BY rowid LIMIT 1`);

  const upsertContext = db.query<unknown, [string, string, string, number, string]>(
    `INSERT INTO ${CONTEXT_TABLE}(id, projectId, sessionId, generation, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET generation=excluded.generation, body=excluded.body`,
  );
  const selectContext = db.query<BodyRow & { generation: number }, [string]>(`SELECT generation, body FROM ${CONTEXT_TABLE} WHERE id=?`);
  const deleteContext = db.query<unknown, [string]>(`DELETE FROM ${CONTEXT_TABLE} WHERE sessionId=?`);

  const selectOperation = db.query<BodyRow, [string]>(`SELECT body FROM ${OPERATION_TABLE} WHERE id=?`);
  const insertOperation = db.query<unknown, [string, string, string, number, string]>(
    `INSERT INTO ${OPERATION_TABLE}(id, projectId, sessionId, seq, body) VALUES (?, ?, ?, ?, ?)`,
  );
  const nextOperationOrder = db.query<{ next: number }, [string]>(`SELECT coalesce(max(seq), -1) + 1 AS next FROM ${OPERATION_TABLE} WHERE sessionId=?`);
  const pruneOperations = db.query<unknown, [string, number]>(`DELETE FROM ${OPERATION_TABLE} WHERE sessionId=? AND seq<=?`);
  const deleteOperations = db.query<unknown, [string]>(`DELETE FROM ${OPERATION_TABLE} WHERE sessionId=?`);

  const selectSetting = db.query<BodyRow, [string]>(`SELECT body FROM ${SETTING_TABLE} WHERE id=?`);
  const deleteSetting = db.query<unknown, [string]>(`DELETE FROM ${SETTING_TABLE} WHERE id=?`);
  const upsertSetting = db.query<unknown, [string, string]>(`INSERT INTO ${SETTING_TABLE}(id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`);

  /** A session written before the byte counters existed has none; it is counted from zero. */
  const parseRecord = (body: string): StoredRecord => {
    const record = JSON.parse(body) as StoredRecord;
    if (!isTombstone(record)) {
      record.entryBytes ??= 0;
      record.contextBytes ??= 0;
    }
    return record;
  };

  const readRecord = (id: string): StoredRecord | undefined => {
    const row = selectRecord.get(id);
    return row ? parseRecord(row.body) : undefined;
  };

  /** The live session, or a typed failure for a missing or tombstoned one. */
  const requireSession = (id: string): StoredSession => {
    const record = readRecord(id);
    if (!record) throw failure("not-found", `Synced session ${id} does not exist`);
    if (isTombstone(record)) throw failure("tombstoned", `Synced session ${id} was deleted`);
    return record;
  };

  const writeSession = (session: StoredSession): void => {
    updateSession.run(JSON.stringify(session), session.id);
  };

  const lookupOf = (record: StoredRecord): SessionLookup =>
    isTombstone(record) ? { kind: "tombstone", tombstone: stripOriginKey(record) } : { kind: "session", session: stripOriginKey(record) };

  // -- receipts --------------------------------------------------------------

  const receiptId = (sessionId: string, operationId: string): string => `${sessionId}:${operationId}`;

  const storeReceipt = (session: StoredSession, operation: OperationIdentity, acceptedLines: number): SyncReceipt => {
    const id = receiptId(session.id, operation.operationId);
    if (selectOperation.get(id)) throw failure("invariant", `Operation ${operation.operationId} already has a receipt`);
    const receipt: SyncReceipt = {
      operationId: operation.operationId,
      sessionId: session.id,
      generation: session.generation,
      nextSeq: session.nextSeq,
      prefixDigest: session.prefixDigest,
      contextVersion: session.contextVersion,
      contextDigest: session.contextDigest,
      acceptedLines,
      uploadComplete: session.uploadComplete,
      syncedAt: session.syncedAt,
    };
    const order = nextOperationOrder.get(session.id)?.next ?? 0;
    const stored: StoredReceipt = { receipt, requestDigest: operation.requestDigest };
    insertOperation.run(id, session.projectId, session.id, order, JSON.stringify(stored));
    pruneOperations.run(session.id, order - RECEIPTS_KEPT_PER_SESSION);
    return receipt;
  };

  // -- lines and context -----------------------------------------------------

  /** Writes lines at `seq` = session.nextSeq onward and returns the session with advanced counters. */
  const writeLines = (session: StoredSession, lines: readonly LineInput[]): StoredSession => {
    let seq = session.nextSeq;
    let digest = session.prefixDigest;
    let bytes = 0;
    for (const input of lines) {
      const line = prepared(input);
      insertEntry.run(`${session.id}:${session.generation}:${seq}`, session.projectId, session.id, session.generation, seq, line.text, line.bytes);
      digest = extendPrefixDigestWith(digest, line.digest);
      bytes += line.bytes;
      seq += 1;
    }
    return { ...session, nextSeq: seq, prefixDigest: digest, entryBytes: session.entryBytes + bytes };
  };

  const writeContext = (session: StoredSession, context: StorageContext): StoredSession => {
    if (context.contextVersion !== session.contextVersion + 1) {
      throw failure("invariant", `Context version must be ${session.contextVersion + 1}, got ${context.contextVersion}`);
    }
    const lines = context.lines.map(prepared);
    const digest = contextDigestOfLineDigests(lines.map((line) => line.digest));
    const body = `{"generation":${session.generation},"contextVersion":${context.contextVersion},"digest":${JSON.stringify(digest)},"lines":[${lines.map((line) => line.text).join(",")}]}`;
    upsertContext.run(session.id, session.projectId, session.id, session.generation, body);
    return { ...session, contextVersion: context.contextVersion, contextDigest: digest, contextBytes: lines.reduce((sum, line) => sum + line.bytes, 0) };
  };

  /**
   * The archive ends where the counter says. The unique position index rules out a second line at one position
   * and `writeLines` writes contiguously from `nextSeq`, so the last position is the whole check: one index
   * lookup, whatever the length of the archive.
   */
  const archiveInvariant = (session: StoredSession): void => {
    const stored = (selectLastSeq.get(session.id, session.generation)?.last ?? -1) + 1;
    if (stored !== session.nextSeq) throw failure("invariant", `Archive of ${session.id} ends at line ${stored}, counter says ${session.nextSeq}`);
  };

  const freshBudget = (): LineDeleteBudget => ({ ...lineDelete });

  /**
   * Deletes the lines of `sessionId` below `belowGeneration`, oldest first, until they are gone or `budget` is
   * spent, and takes what it deleted off the budget. Lines it leaves are recorded in the purge table. Returns
   * whether lines remain.
   */
  const discardLines = (sessionId: string, belowGeneration: number, budget: LineDeleteBudget): boolean => {
    let remain = true;
    if (budget.rows > 0 && budget.bytes > 0) {
      const doomed = selectDoomedLines.all(sessionId, belowGeneration, budget.rows + 1);
      let taken = 0;
      let bytes = 0;
      for (const line of doomed.slice(0, budget.rows)) {
        const size = line.bytes ?? 0;
        if (taken > 0 && bytes + size > budget.bytes) break;
        bytes += size;
        taken += 1;
      }
      const last = doomed[taken - 1];
      if (last) deleteLinesThrough.run(sessionId, last.generation, last.seq);
      budget.rows -= taken;
      budget.bytes -= Math.min(budget.bytes, bytes);
      remain = taken < doomed.length;
    }
    if (remain) {
      // Nothing more in this transaction: a later call would otherwise take one more line past the byte bound.
      budget.rows = 0;
      upsertPurge.run(sessionId, belowGeneration);
    } else settlePurge.run(sessionId, belowGeneration);
    return remain;
  };

  type ArchivePage = { generation: number; fromSeq: number; rows: { seq: number; body: string }[]; nextSeq: number; hasMore: boolean };

  /** The rows of one archive page, chosen by the size pass; line bodies are read for the returned lines only. */
  const archivePage = (sessionId: string, options: ArchiveReadOptions): ArchivePage | undefined => {
    const record = readRecord(sessionId);
    if (!record || isTombstone(record)) return undefined;
    const fromSeq = Math.max(0, Math.trunc(options.fromSeq ?? 0));
    const limit = Math.min(ARCHIVE_PAGE_MAX_LIMIT, Math.max(1, Math.trunc(options.limit ?? ARCHIVE_PAGE_DEFAULT_LIMIT)));
    // Framing of the response with no lines, counting the largest `nextSeq` and `hasMore` it can carry.
    let bytes = Buffer.byteLength(JSON.stringify({ generation: record.generation, fromSeq, lines: [], nextSeq: Number.MAX_SAFE_INTEGER, hasMore: false }), "utf8");
    let lastSeq = -1;
    // Iterated, not collected: leaving the loop at the byte budget leaves the rows after it unread.
    const sizes = db.prepare<{ seq: number; size: number }, [string, number, number, number]>(ENTRY_SIZES_SQL);
    try {
      for (const row of sizes.iterate(sessionId, record.generation, fromSeq, limit)) {
        // One array element `{"seq":n,"line":<text>}` plus the comma that separates it.
        const size = row.size + String(row.seq).length + 17;
        if (lastSeq >= 0 && options.maxResponseBytes !== undefined && bytes + size > options.maxResponseBytes) break;
        bytes += size;
        lastSeq = row.seq;
      }
    } finally { sizes.finalize(); }
    const rows = lastSeq < 0 ? [] : selectEntryRange.all(sessionId, record.generation, fromSeq, lastSeq);
    const nextSeq = rows.length > 0 ? rows[rows.length - 1]!.seq + 1 : Math.min(fromSeq, record.nextSeq);
    return { generation: record.generation, fromSeq, rows, nextSeq, hasMore: nextSeq < record.nextSeq };
  };

  /** The stored context body of the current generation: already the JSON text of a `ContextResponse`. */
  const contextText = (sessionId: string): string | undefined => {
    const record = readRecord(sessionId);
    if (!record || isTombstone(record)) return undefined;
    const row = selectContext.get(sessionId);
    return row && row.generation === record.generation ? row.body : undefined;
  };

  const tombstoneSession = (sessionId: string, deletedBy: SessionTombstone["deletedBy"], now: string, budget: LineDeleteBudget = freshBudget()): SessionTombstone | undefined =>
    db.transaction((): SessionTombstone | undefined => {
      const record = readRecord(sessionId);
      if (!record) return undefined;
      if (isTombstone(record)) return stripOriginKey(record);
      const tombstone: StoredTombstone = {
        id: record.id,
        projectId: record.projectId,
        ownerId: record.ownerId,
        originKey: record.originKey,
        deleted: true,
        deletedAt: now,
        deletedBy,
      };
      discardLines(sessionId, EVERY_GENERATION, budget);
      deleteContext.run(sessionId);
      deleteOperations.run(sessionId);
      updateSession.run(JSON.stringify(tombstone), sessionId);
      return stripOriginKey(tombstone);
    })();

  const settings = {
    hub(): SessionSyncSettingsRow {
      const row = selectSetting.get("hub");
      const stored = row ? (JSON.parse(row.body) as Partial<SessionSyncSettingsRow>) : {};
      return { enabled: stored.enabled ?? true, retentionDays: stored.retentionDays ?? null };
    },
    updateHub(patch: { enabled?: boolean; retentionDays?: number | null }): SessionSyncSettingsRow {
      return db.transaction((): SessionSyncSettingsRow => {
        const current = settings.hub();
        const next: SessionSyncSettingsRow = {
          enabled: patch.enabled ?? current.enabled,
          retentionDays: patch.retentionDays === undefined ? current.retentionDays : patch.retentionDays,
        };
        upsertSetting.run("hub", JSON.stringify(next));
        return next;
      })();
    },
    /** A project without a row follows the Hub. */
    project(projectId: string): { enabled: boolean } {
      const row = selectSetting.get(`project:${projectId}`);
      return { enabled: row ? ((JSON.parse(row.body) as { enabled?: boolean }).enabled ?? true) : true };
    },
    setProject(projectId: string, enabled: boolean): { enabled: boolean } {
      upsertSetting.run(`project:${projectId}`, JSON.stringify({ enabled }));
      return { enabled };
    },
    /** The values a route acts on: Hub and project both enabled, plus the Hub's retention. */
    effective(projectId: string): EffectiveSessionSyncSettings {
      const hub = settings.hub();
      const project = settings.project(projectId);
      return { enabled: hub.enabled && project.enabled, hubEnabled: hub.enabled, projectEnabled: project.enabled, retentionDays: hub.retentionDays };
    },
  };

  return {
    /** Finds the session of this origin or creates it. A tombstoned origin is reported, never recreated. */
    createOrGet(input: CreateSessionInput): CreateSessionOutcome {
      return db.transaction((): CreateSessionOutcome => {
        const originKey = originKeyOf(input.owner.id, input.projectId, input.origin);
        const found = selectByOrigin.get(originKey);
        if (found) {
          const record = JSON.parse(found.body) as StoredRecord;
          return isTombstone(record) ? { kind: "tombstoned", tombstone: stripOriginKey(record) } : { kind: "existing", session: stripOriginKey(record) };
        }
        const id = input.id ?? randomUUID();
        const session: StoredSession = {
          id,
          projectId: input.projectId,
          ownerId: input.owner.id,
          ownerLabel: input.owner.label,
          visibility: input.visibility,
          origin: input.origin,
          title: input.meta.title,
          provider: input.meta.provider,
          model: input.meta.model,
          createdAt: input.meta.createdAt,
          updatedAt: input.meta.updatedAt,
          messageCounts: input.meta.messageCounts,
          compactionCount: input.meta.compactionCount,
          git: input.meta.git,
          ...(input.meta.parentSessionId === undefined ? {} : { parentSessionId: input.meta.parentSessionId }),
          ...(input.meta.restoredFrom === undefined ? {} : { restoredFrom: input.meta.restoredFrom }),
          generation: 0,
          nextSeq: 0,
          prefixDigest: EMPTY_ARCHIVE_DIGEST,
          contextVersion: 0,
          contextDigest: EMPTY_CONTEXT_DIGEST,
          uploadComplete: true,
          createdOnHubAt: input.now,
          syncedAt: input.now,
          originKey,
          entryBytes: 0,
          contextBytes: 0,
        };
        insertSession.run(id, session.projectId, id, JSON.stringify(session));
        return { kind: "created", session: stripOriginKey(session) };
      })();
    },

    /** A session or its tombstone by id. One that belongs to another project than `project` is reported as missing. */
    get(id: string, project: ProjectScope): SessionLookup | undefined {
      const record = readRecord(id);
      if (!record || (project !== ANY_PROJECT && record.projectId !== project)) return undefined;
      return lookupOf(record);
    },

    /** Whether this origin already has a row, live or tombstoned: `createOrGet` would then create nothing. */
    hasOrigin(ownerId: string, projectId: string, origin: Pick<SyncedSessionOrigin, "installationId" | "localSessionId">): boolean {
      return Boolean(selectByOrigin.get(originKeyOf(ownerId, projectId, origin)));
    },

    /**
     * Rows the owner holds on this Hub, all projects together, tombstones included (a tombstone is kept for
     * good), counted no further than `upTo`: an answer equal to `upTo` means "at least that many".
     */
    ownerSessionCount(ownerId: string, upTo: number): number {
      return countOwnerSessions.get(ownerId, Math.max(0, Math.trunc(upTo)))?.count ?? 0;
    },

    /**
     * One page of the live sessions of the project `viewer` may see, newest `syncedAt` first (ties by id).
     * The order follows `syncedAt`, which every accepted upload moves: a session that is uploaded to between
     * two page requests moves in front of the cursor and is absent from the rest of that listing. A new
     * listing shows it again; a caller that needs every session at one instant lists again when a page ends.
     */
    listByProject(projectId: string, viewer: ListViewer, options: ListOptions = {}): SessionPage {
      const limit = Math.max(1, Math.trunc(options.limit ?? SESSION_LIST_DEFAULT_LIMIT));
      const viewerId = viewer === "all-sessions" ? null : viewer.id;
      const after = options.after;
      const rows = after
        ? selectPageAfter.all(projectId, viewerId, viewerId, after.syncedAt, after.syncedAt, after.id, limit + 1)
        : selectFirstPage.all(projectId, viewerId, viewerId, limit + 1);
      const page = rows.slice(0, limit).map((row) => stripOriginKey(JSON.parse(row.body) as StoredSession));
      const last = page[page.length - 1];
      return rows.length > limit && last ? { sessions: page, nextCursor: encodeListCursor({ syncedAt: last.syncedAt, id: last.id }) } : { sessions: page };
    },

    /** Whether the project still holds a session that is not tombstoned. */
    hasLiveSession(projectId: string): boolean {
      return Boolean(anyLive.get(projectId));
    },

    /** What storing `change` would do to the owner's stored bytes: the current total and the total after the change. Undefined for a missing or tombstoned session. */
    ownerBytes(sessionId: string, change: StorageChange): { current: number; projected: number } | undefined {
      const record = readRecord(sessionId);
      if (!record || isTombstone(record)) return undefined;
      const current = selectOwnerBytes.get(record.ownerId)?.bytes ?? 0;
      const entryBytes = change.kind === "append" ? record.entryBytes + change.lineBytes : change.kind === "replace" ? change.lineBytes : record.entryBytes;
      const contextBytes = change.contextBytes === undefined ? record.contextBytes : change.contextBytes;
      return { current, projected: current - record.entryBytes - record.contextBytes + entryBytes + contextBytes };
    },

    /** Appends lines at the current `nextSeq`, optionally with a context window and metadata, and stores the receipt. */
    append(sessionId: string, input: AppendInput): SyncReceipt {
      return db.transaction((): SyncReceipt => {
        let session = requireSession(sessionId);
        session = writeLines(session, input.lines);
        if (input.context) session = writeContext(session, input.context);
        if (input.meta) session = withMeta(session, input.meta);
        session = { ...session, uploadComplete: input.more !== true, syncedAt: input.now };
        archiveInvariant(session);
        writeSession(session);
        return storeReceipt(session, input.operation, input.lines.length);
      })();
    },

    /**
     * Opens the next generation: `lines` start at seq 0 and the old generations' lines and context are gone for
     * every read. Their rows are deleted here up to the line-delete bound; `purgeLines` deletes the rest.
     */
    replace(sessionId: string, input: ReplaceInput): SyncReceipt {
      return db.transaction((): SyncReceipt => {
        const previous = requireSession(sessionId);
        discardLines(sessionId, previous.generation + 1, freshBudget());
        deleteContext.run(sessionId);
        let session: StoredSession = { ...previous, generation: previous.generation + 1, nextSeq: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST, entryBytes: 0, contextBytes: 0 };
        session = writeLines(session, input.lines);
        session = writeContext(session, input.context);
        session = withMeta(session, input.meta);
        session = { ...session, uploadComplete: input.more !== true, syncedAt: input.now };
        archiveInvariant(session);
        writeSession(session);
        return storeReceipt(session, input.operation, input.lines.length);
      })();
    },

    /** Stores the latest context window of the current generation and the receipt. */
    putContext(sessionId: string, input: ContextInput): SyncReceipt {
      return db.transaction((): SyncReceipt => {
        let session = requireSession(sessionId);
        session = writeContext(session, input.context);
        session = { ...session, syncedAt: input.now };
        writeSession(session);
        return storeReceipt(session, input.operation, 0);
      })();
    },

    /** One page of the current generation, from `fromSeq`. Undefined for a missing or tombstoned session. */
    readArchive(sessionId: string, options: ArchiveReadOptions = {}): ArchiveResponse | undefined {
      const page = archivePage(sessionId, options);
      return page && { generation: page.generation, fromSeq: page.fromSeq, lines: page.rows.map((row) => ({ seq: row.seq, line: JSON.parse(row.body) as SessionLine })), nextSeq: page.nextSeq, hasMore: page.hasMore };
    },

    /**
     * The same page as `readArchive`, as the JSON text of an `ArchiveResponse`, put together from the stored
     * line texts: no line is parsed or serialised again to be served.
     */
    readArchiveText(sessionId: string, options: ArchiveReadOptions = {}): string | undefined {
      const page = archivePage(sessionId, options);
      if (!page) return undefined;
      const lines = page.rows.map((row) => `{"seq":${row.seq},"line":${row.body}}`).join(",");
      return `{"generation":${page.generation},"fromSeq":${page.fromSeq},"lines":[${lines}],"nextSeq":${page.nextSeq},"hasMore":${page.hasMore}}`;
    },

    /** The latest context window of the current generation, or undefined when none was uploaded. */
    readContext(sessionId: string): ContextResponse | undefined {
      const text = contextText(sessionId);
      return text === undefined ? undefined : (JSON.parse(text) as ContextResponse);
    },

    /** The same answer as `readContext`, as the JSON text that was stored: nothing is parsed to serve it. */
    readContextText: (sessionId: string): string | undefined => contextText(sessionId),

    setVisibility(sessionId: string, visibility: SessionVisibility): SyncedSession {
      return db.transaction((): SyncedSession => {
        const session = { ...requireSession(sessionId), visibility };
        writeSession(session);
        return stripOriginKey(session);
      })();
    },

    /**
     * Replaces the session by its tombstone and deletes its context and receipts, and its lines up to the
     * line-delete bound; `purgeLines` deletes the rest, which no read returns meanwhile.
     * Repeating it returns the existing tombstone. Undefined when the id is unknown.
     */
    tombstone: (sessionId: string, deletedBy: SessionTombstone["deletedBy"], now: string): SessionTombstone | undefined => tombstoneSession(sessionId, deletedBy, now),

    receipts: {
      get(sessionId: string, operationId: string): StoredReceipt | undefined {
        const row = selectOperation.get(receiptId(sessionId, operationId));
        return row ? (JSON.parse(row.body) as StoredReceipt) : undefined;
      },
    },

    settings,

    /**
     * Tombstones live sessions whose `syncedAt` is older than the Hub retention at `now`, oldest first: at most
     * `limit` of them, and no more than the line-delete bound allows in one transaction. Returns their ids and
     * whether expired sessions remain; call again while `more` is true.
     */
    sweepRetention(now: Date, limit = RETENTION_SWEEP_BATCH): { swept: string[]; more: boolean } {
      return db.transaction((): { swept: string[]; more: boolean } => {
        const { retentionDays } = settings.hub();
        if (retentionDays === null) return { swept: [], more: false };
        const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
        const stamp = now.toISOString();
        const expired = selectExpired.all(cutoff, limit + 1).map((row) => row.id);
        const budget = freshBudget();
        const swept: string[] = [];
        for (const id of expired.slice(0, limit)) {
          tombstoneSession(id, "retention", stamp, budget);
          swept.push(id);
          if (budget.rows <= 0 || budget.bytes <= 0) break;
        }
        return { swept, more: swept.length < expired.length };
      })();
    },

    /** Whether lines of a deleted session or of an old generation still wait to be deleted. */
    hasPendingPurge(): boolean {
      return Boolean(selectPurge.get());
    },

    /** Deletes lines recorded in the purge table, up to the line-delete bound, and returns whether any remain recorded. */
    purgeLines(): boolean {
      return db.transaction((): boolean => {
        const budget = freshBudget();
        while (budget.rows > 0 && budget.bytes > 0) {
          const pending = selectPurge.get();
          if (!pending) return false;
          discardLines(pending.sessionId, pending.belowGeneration, budget);
        }
        return Boolean(selectPurge.get());
      })();
    },

    /**
     * Removes what a deleted project leaves behind: tombstones, any other row of its sessions, and its settings row.
     * Every statement is index-backed: the sessions come from the project index and their rows are deleted by
     * session id, so a project that never held a session touches none of the line, context or receipt tables.
     * Lines past the line-delete bound are left to `purgeLines`.
     */
    purgeProject(projectId: string): void {
      db.transaction(() => {
        const sessions = selectProjectSessionIds.all(projectId);
        const budget = freshBudget();
        for (const { id } of sessions) {
          discardLines(id, EVERY_GENERATION, budget);
          deleteContext.run(id);
          deleteOperations.run(id);
        }
        if (sessions.length > 0) deleteProjectSessions.run(projectId);
        deleteSetting.run(`project:${projectId}`);
      })();
    },
  };
}

export type SessionSyncRepository = ReturnType<typeof sessionSyncRepository>;
