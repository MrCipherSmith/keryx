import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  ARCHIVE_PAGE_DEFAULT_LIMIT,
  ARCHIVE_PAGE_MAX_LIMIT,
  EMPTY_ARCHIVE_DIGEST,
  EMPTY_CONTEXT_DIGEST,
  RECEIPTS_KEPT_PER_SESSION,
  contextDigest,
  extendPrefixDigest,
  type ArchiveResponse,
  type ContextResponse,
  type SessionLine,
  type SessionTombstone,
  type SessionVisibility,
  type SyncContextUpload,
  type SyncCounters,
  type SyncReceipt,
  type SyncedSession,
  type SyncedSessionMeta,
  type SyncedSessionOrigin,
} from "./contract";

/**
 * Synced-session storage: five additive tables and a synchronous repository.
 *
 * The repository makes no authorization, limit or idempotency decision: the
 * route layer does, inside one transaction around these calls. It does enforce
 * what must hold whatever the caller does: archive sequence numbers are
 * contiguous from 0 inside a generation, a (session, generation, seq) position
 * is held once, context versions only move forward by one, and a tombstoned
 * session never regains a row.
 */

const SESSION_TABLE = "synced_session";
const ENTRY_TABLE = "synced_session_entry";
const CONTEXT_TABLE = "synced_session_context";
const OPERATION_TABLE = "synced_session_operation";
const SETTING_TABLE = "synced_session_setting";

export const SESSION_SYNC_TABLES = [SESSION_TABLE, ENTRY_TABLE, CONTEXT_TABLE, OPERATION_TABLE, SETTING_TABLE] as const;

const ROW_SHAPE = "id TEXT PRIMARY KEY, projectId TEXT, sessionId TEXT, generation INTEGER, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body))";

/** Creates the synced-session tables and indexes. Additive only: it never alters an existing table, row or schema marker. */
export function migrateSessionSync(db: Database): void {
  db.exec(
    `CREATE TABLE IF NOT EXISTS ${SESSION_TABLE} (${ROW_SHAPE});` +
      `CREATE TABLE IF NOT EXISTS ${ENTRY_TABLE} (${ROW_SHAPE});` +
      `CREATE TABLE IF NOT EXISTS ${CONTEXT_TABLE} (${ROW_SHAPE});` +
      `CREATE TABLE IF NOT EXISTS ${OPERATION_TABLE} (${ROW_SHAPE});` +
      `CREATE TABLE IF NOT EXISTS ${SETTING_TABLE} (id TEXT PRIMARY KEY, body TEXT NOT NULL CHECK(json_valid(body)));` +
      `CREATE INDEX IF NOT EXISTS synced_session_project ON ${SESSION_TABLE}(projectId, id);` +
      `CREATE INDEX IF NOT EXISTS synced_session_owner ON ${SESSION_TABLE}(json_extract(body,'$.ownerId'));` +
      `CREATE UNIQUE INDEX IF NOT EXISTS synced_session_origin ON ${SESSION_TABLE}(json_extract(body,'$.originKey'));` +
      `CREATE UNIQUE INDEX IF NOT EXISTS synced_session_entry_position ON ${ENTRY_TABLE}(sessionId, generation, seq);` +
      `CREATE INDEX IF NOT EXISTS synced_session_context_session ON ${CONTEXT_TABLE}(sessionId);` +
      `CREATE INDEX IF NOT EXISTS synced_session_operation_order ON ${OPERATION_TABLE}(sessionId, seq)`,
  );
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type StoredSession = SyncedSession & { originKey: string };
type StoredTombstone = SessionTombstone & { originKey: string };
type StoredRecord = StoredSession | StoredTombstone;

/** A session or its tombstone, with the origin key left out. */
export type SessionLookup = { kind: "session"; session: SyncedSession } | { kind: "tombstone"; tombstone: SessionTombstone };

export type SessionOwner = { id: string; label: string };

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
  lines: readonly SessionLine[];
  context?: SyncContextUpload;
  meta?: SyncedSessionMeta;
  more?: boolean;
  operation: OperationIdentity;
  now: string;
};

export type ReplaceInput = {
  lines: readonly SessionLine[];
  context: SyncContextUpload;
  meta: SyncedSessionMeta;
  more?: boolean;
  operation: OperationIdentity;
  now: string;
};

export type ContextInput = { context: SyncContextUpload; operation: OperationIdentity; now: string };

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

const stripOriginKey = <T extends { originKey: string }>(record: T): Omit<T, "originKey"> => {
  const { originKey: _originKey, ...rest } = record;
  return rest;
};

const countersOf = (session: SyncCounters): SyncCounters => ({
  generation: session.generation,
  nextSeq: session.nextSeq,
  prefixDigest: session.prefixDigest,
  contextVersion: session.contextVersion,
  contextDigest: session.contextDigest,
  uploadComplete: session.uploadComplete,
});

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

export function sessionSyncRepository(db: Database) {
  migrateSessionSync(db);

  const selectRecord = db.query<BodyRow, [string]>(`SELECT body FROM ${SESSION_TABLE} WHERE id=?`);
  const selectByOrigin = db.query<BodyRow, [string]>(`SELECT body FROM ${SESSION_TABLE} WHERE json_extract(body,'$.originKey')=?`);
  const insertSession = db.query<unknown, [string, string, string, string]>(`INSERT INTO ${SESSION_TABLE}(id, projectId, sessionId, body) VALUES (?, ?, ?, ?)`);
  const updateSession = db.query<unknown, [string, string]>(`UPDATE ${SESSION_TABLE} SET body=? WHERE id=?`);
  const selectLive = db.query<BodyRow, [string]>(
    `SELECT body FROM ${SESSION_TABLE} WHERE projectId=? AND json_extract(body,'$.deleted') IS NULL ORDER BY json_extract(body,'$.syncedAt') DESC, id`,
  );
  const anyLive = db.query<unknown, [string]>(`SELECT 1 FROM ${SESSION_TABLE} WHERE projectId=? AND json_extract(body,'$.deleted') IS NULL LIMIT 1`);
  const selectExpired = db.query<{ id: string }, [string]>(
    `SELECT id FROM ${SESSION_TABLE} WHERE json_extract(body,'$.deleted') IS NULL AND json_extract(body,'$.syncedAt') < ? ORDER BY id`,
  );

  const insertEntry = db.query<unknown, [string, string, string, number, number, string]>(
    `INSERT INTO ${ENTRY_TABLE}(id, projectId, sessionId, generation, seq, body) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  const selectEntries = db.query<{ seq: number; body: string }, [string, number, number, number]>(
    `SELECT seq, body FROM ${ENTRY_TABLE} WHERE sessionId=? AND generation=? AND seq>=? ORDER BY seq LIMIT ?`,
  );
  const countEntries = db.query<{ count: number }, [string, number]>(`SELECT count(*) AS count FROM ${ENTRY_TABLE} WHERE sessionId=? AND generation=?`);
  const deleteEntries = db.query<unknown, [string]>(`DELETE FROM ${ENTRY_TABLE} WHERE sessionId=?`);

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
  const upsertSetting = db.query<unknown, [string, string]>(`INSERT INTO ${SETTING_TABLE}(id, body) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`);

  const readRecord = (id: string): StoredRecord | undefined => {
    const row = selectRecord.get(id);
    return row ? (JSON.parse(row.body) as StoredRecord) : undefined;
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
  const writeLines = (session: StoredSession, lines: readonly SessionLine[]): StoredSession => {
    let seq = session.nextSeq;
    let digest = session.prefixDigest;
    for (const line of lines) {
      insertEntry.run(`${session.id}:${session.generation}:${seq}`, session.projectId, session.id, session.generation, seq, JSON.stringify(line));
      digest = extendPrefixDigest(digest, line);
      seq += 1;
    }
    return { ...session, nextSeq: seq, prefixDigest: digest };
  };

  const writeContext = (session: StoredSession, context: SyncContextUpload): StoredSession => {
    if (context.contextVersion !== session.contextVersion + 1) {
      throw failure("invariant", `Context version must be ${session.contextVersion + 1}, got ${context.contextVersion}`);
    }
    const digest = contextDigest(context.lines);
    upsertContext.run(session.id, session.projectId, session.id, session.generation, JSON.stringify({ generation: session.generation, contextVersion: context.contextVersion, digest, lines: context.lines }));
    return { ...session, contextVersion: context.contextVersion, contextDigest: digest };
  };

  const archiveInvariant = (session: StoredSession): void => {
    const stored = countEntries.get(session.id, session.generation)?.count ?? 0;
    if (stored !== session.nextSeq) throw failure("invariant", `Archive of ${session.id} holds ${stored} lines, counter says ${session.nextSeq}`);
  };

  const tombstoneSession = (sessionId: string, deletedBy: SessionTombstone["deletedBy"], now: string): SessionTombstone | undefined =>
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
      deleteEntries.run(sessionId);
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
        };
        insertSession.run(id, session.projectId, id, JSON.stringify(session));
        return { kind: "created", session: stripOriginKey(session) };
      })();
    },

    /** A session or its tombstone by id. With `projectId`, one that belongs to another project is reported as missing. */
    get(id: string, projectId?: string): SessionLookup | undefined {
      const record = readRecord(id);
      if (!record || (projectId !== undefined && record.projectId !== projectId)) return undefined;
      return lookupOf(record);
    },

    /** Every live session of the project, newest `syncedAt` first. Visibility filtering belongs to the caller. */
    listByProject(projectId: string): SyncedSession[] {
      return selectLive.all(projectId).map((row) => stripOriginKey(JSON.parse(row.body) as StoredSession));
    },

    /** Whether the project still holds a session that is not tombstoned. */
    hasLiveSession(projectId: string): boolean {
      return Boolean(anyLive.get(projectId));
    },

    /** The counters the route layer compares expectations against, in one read. */
    counters(id: string): SyncCounters | undefined {
      const record = readRecord(id);
      return record && !isTombstone(record) ? countersOf(record) : undefined;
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

    /** Opens the next generation: the old generation's lines and context are deleted and `lines` start at seq 0. */
    replace(sessionId: string, input: ReplaceInput): SyncReceipt {
      return db.transaction((): SyncReceipt => {
        const previous = requireSession(sessionId);
        deleteEntries.run(sessionId);
        deleteContext.run(sessionId);
        let session: StoredSession = { ...previous, generation: previous.generation + 1, nextSeq: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST };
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
      const record = readRecord(sessionId);
      if (!record || isTombstone(record)) return undefined;
      const fromSeq = Math.max(0, Math.trunc(options.fromSeq ?? 0));
      const limit = Math.min(ARCHIVE_PAGE_MAX_LIMIT, Math.max(1, Math.trunc(options.limit ?? ARCHIVE_PAGE_DEFAULT_LIMIT)));
      const lines: { seq: number; line: SessionLine }[] = [];
      // Framing of the response with no lines, counting the largest `nextSeq` and `hasMore` it can carry.
      let bytes = Buffer.byteLength(JSON.stringify({ generation: record.generation, fromSeq, lines: [], nextSeq: Number.MAX_SAFE_INTEGER, hasMore: false }), "utf8");
      for (const row of selectEntries.all(sessionId, record.generation, fromSeq, limit)) {
        // One array element `{"seq":n,"line":<text>}` plus the comma that separates it.
        const size = Buffer.byteLength(`{"seq":${row.seq},"line":${row.body}}`, "utf8") + 1;
        if (lines.length > 0 && options.maxResponseBytes !== undefined && bytes + size > options.maxResponseBytes) break;
        bytes += size;
        lines.push({ seq: row.seq, line: JSON.parse(row.body) as SessionLine });
      }
      const nextSeq = lines.length > 0 ? lines[lines.length - 1]!.seq + 1 : Math.min(fromSeq, record.nextSeq);
      return { generation: record.generation, fromSeq, lines, nextSeq, hasMore: nextSeq < record.nextSeq };
    },

    /** The latest context window of the current generation, or undefined when none was uploaded. */
    readContext(sessionId: string): ContextResponse | undefined {
      const record = readRecord(sessionId);
      if (!record || isTombstone(record)) return undefined;
      const row = selectContext.get(sessionId);
      if (!row || row.generation !== record.generation) return undefined;
      return JSON.parse(row.body) as ContextResponse;
    },

    setVisibility(sessionId: string, visibility: SessionVisibility): SyncedSession {
      return db.transaction((): SyncedSession => {
        const session = { ...requireSession(sessionId), visibility };
        writeSession(session);
        return stripOriginKey(session);
      })();
    },

    /** Replaces the client-supplied metadata of a session outside an upload. */
    updateMeta(sessionId: string, meta: SyncedSessionMeta, now: string): SyncedSession {
      return db.transaction((): SyncedSession => {
        const session = { ...withMeta(requireSession(sessionId), meta), syncedAt: now };
        writeSession(session);
        return stripOriginKey(session);
      })();
    },

    /**
     * Replaces the session by its tombstone and deletes its lines, context and receipts.
     * Repeating it returns the existing tombstone. Undefined when the id is unknown.
     */
    tombstone: tombstoneSession,

    receipts: {
      get(sessionId: string, operationId: string): StoredReceipt | undefined {
        const row = selectOperation.get(receiptId(sessionId, operationId));
        return row ? (JSON.parse(row.body) as StoredReceipt) : undefined;
      },
      /** Stores a receipt for the session's current counters and keeps the most recent `RECEIPTS_KEPT_PER_SESSION`. */
      put(sessionId: string, operation: OperationIdentity, acceptedLines: number): SyncReceipt {
        return db.transaction(() => storeReceipt(requireSession(sessionId), operation, acceptedLines))();
      },
    },

    settings,

    /** Tombstones every live session whose `syncedAt` is older than the Hub retention at `now`. Returns their ids. */
    sweepRetention(now: Date): string[] {
      return db.transaction((): string[] => {
        const { retentionDays } = settings.hub();
        if (retentionDays === null) return [];
        const cutoff = new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
        const stamp = now.toISOString();
        const ids = selectExpired.all(cutoff).map((row) => row.id);
        for (const id of ids) tombstoneSession(id, "retention", stamp);
        return ids;
      })();
    },
  };
}

export type SessionSyncRepository = ReturnType<typeof sessionSyncRepository>;
