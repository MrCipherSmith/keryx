import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHubStore } from "../store";
import {
  EMPTY_ARCHIVE_DIGEST,
  EMPTY_CONTEXT_DIGEST,
  RECEIPTS_KEPT_PER_SESSION,
  contextDigest,
  extendPrefixDigest,
  type SessionLine,
  type SyncedSessionMeta,
} from "./contract";
import {
  SESSION_SYNC_TABLES,
  SessionSyncStorageError,
  migrateSessionSync,
  sessionSyncRepository,
  type CreateSessionInput,
  type SessionSyncRepository,
} from "./storage";

const T0 = "2026-12-01T10:00:00.000Z";
const T1 = "2026-12-01T11:00:00.000Z";
const owner = { id: "owner-1", label: "owner@example.com" };

const meta = (title = "First session"): SyncedSessionMeta => ({
  title, provider: "provider.example", model: "model-1", createdAt: T0, updatedAt: T0,
  messageCounts: { user: 1, assistant: 1 }, compactionCount: 0,
  git: { remote: "origin", branch: "main", head: "a".repeat(40), dirty: false },
});

const create = (overrides: Partial<CreateSessionInput> = {}): CreateSessionInput => ({
  projectId: "project-1", owner, visibility: "private", now: T0, meta: meta(),
  origin: { installationId: "install-1", localSessionId: "local-1", machineLabel: "laptop", projectPath: "/work/example" },
  ...overrides,
});

const lines = (count: number, from = 0): SessionLine[] => Array.from({ length: count }, (_, i) => ({ type: "message", index: from + i, text: `line ${from + i}`, ts: `t${i}` }));
const fold = (start: string, all: readonly SessionLine[]) => all.reduce(extendPrefixDigest, start);
const op = (n: number | string) => ({ operationId: `op-${n}`, requestDigest: `digest-${n}` });

let db: Database;
let repo: SessionSyncRepository;
beforeEach(() => { db = new Database(":memory:"); repo = sessionSyncRepository(db); });
afterEach(() => db.close());

const created = (overrides: Partial<CreateSessionInput> = {}) => {
  const outcome = repo.createOrGet(create(overrides));
  if (outcome.kind !== "created") throw new Error(`expected created, got ${outcome.kind}`);
  return outcome.session;
};
const entryCount = (sessionId: string) => db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM synced_session_entry WHERE sessionId=?").get(sessionId)!.n;

describe("migration", () => {
  test("creates the five tables and is repeatable", () => {
    migrateSessionSync(db); migrateSessionSync(db);
    const names = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((row) => row.name);
    expect(names).toEqual([...SESSION_SYNC_TABLES].sort());
  });
});

describe("create and read", () => {
  test("creates a session with empty counters and returns it without the origin key", () => {
    const session = created();
    expect(session).toMatchObject({ projectId: "project-1", ownerId: "owner-1", ownerLabel: "owner@example.com", visibility: "private", generation: 0, nextSeq: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST, contextVersion: 0, contextDigest: EMPTY_CONTEXT_DIGEST, uploadComplete: true, createdOnHubAt: T0, syncedAt: T0 });
    expect(JSON.stringify(session)).not.toContain("originKey");
    expect(repo.get(session.id)).toEqual({ kind: "session", session });
    expect(repo.get(session.id, "other-project")).toBeUndefined();
    expect(repo.get("missing")).toBeUndefined();
  });

  test("the same owner, project, installation and local id converge on one session", () => {
    const first = created();
    const again = repo.createOrGet(create({ now: T1, meta: meta("Changed") }));
    expect(again).toEqual({ kind: "existing", session: first });
    const otherInstallation = repo.createOrGet(create({ origin: { installationId: "install-2", localSessionId: "local-1", machineLabel: "desktop", projectPath: "/work/example" } }));
    expect(otherInstallation.kind).toBe("created");
    const otherOwner = repo.createOrGet(create({ owner: { id: "owner-2", label: "other@example.com" } }));
    expect(otherOwner.kind).toBe("created");
    expect(repo.listByProject("project-1")).toHaveLength(3);
  });

  test("lists live sessions of one project, newest sync first", () => {
    const a = created({ now: T0 });
    const b = created({ now: T1, origin: { installationId: "install-1", localSessionId: "local-2", machineLabel: "laptop", projectPath: "/work/example" } });
    created({ projectId: "project-2" });
    expect(repo.listByProject("project-1").map((s) => s.id)).toEqual([b.id, a.id]);
  });

  test("counters returns the current counters in one read", () => {
    const session = created();
    repo.append(session.id, { lines: lines(2), operation: op(1), now: T1 });
    expect(repo.counters(session.id)).toEqual({ generation: 0, nextSeq: 2, prefixDigest: fold(EMPTY_ARCHIVE_DIGEST, lines(2)), contextVersion: 0, contextDigest: EMPTY_CONTEXT_DIGEST, uploadComplete: true });
    expect(repo.counters("missing")).toBeUndefined();
  });

  test("visibility and metadata updates change only their fields", () => {
    const session = created();
    expect(repo.setVisibility(session.id, "project").visibility).toBe("project");
    const updated = repo.updateMeta(session.id, { ...meta("Renamed"), parentSessionId: "parent-1" }, T1);
    expect(updated).toMatchObject({ title: "Renamed", parentSessionId: "parent-1", visibility: "project", syncedAt: T1, nextSeq: 0 });
    expect(repo.updateMeta(session.id, meta("Renamed"), T1).parentSessionId).toBeUndefined();
  });
});

describe("append", () => {
  test("stores lines contiguously from 0, advances the prefix digest and writes the receipt", () => {
    const session = created();
    const first = repo.append(session.id, { lines: lines(3), operation: op(1), now: T1 });
    const second = repo.append(session.id, { lines: lines(2, 3), operation: op(2), now: T1 });
    expect(first).toMatchObject({ operationId: "op-1", sessionId: session.id, generation: 0, nextSeq: 3, acceptedLines: 3, uploadComplete: true, syncedAt: T1 });
    expect(second).toMatchObject({ nextSeq: 5, acceptedLines: 2, prefixDigest: fold(EMPTY_ARCHIVE_DIGEST, lines(5)) });
    expect(db.query("SELECT seq FROM synced_session_entry WHERE sessionId=? ORDER BY seq").all(session.id)).toEqual([0, 1, 2, 3, 4].map((seq) => ({ seq })));
    expect(repo.receipts.get(session.id, "op-1")).toEqual({ receipt: first, requestDigest: "digest-1" });
  });

  test("an upload marked `more` is incomplete until a request without it", () => {
    const session = created();
    expect(repo.append(session.id, { lines: lines(1), more: true, operation: op(1), now: T1 }).uploadComplete).toBe(false);
    expect(repo.get(session.id)).toMatchObject({ session: { uploadComplete: false } });
    expect(repo.append(session.id, { lines: lines(1, 1), operation: op(2), now: T1 }).uploadComplete).toBe(true);
  });

  test("can carry a context window and metadata in the same call", () => {
    const session = created();
    const context = { contextVersion: 1, lines: lines(2) };
    const receipt = repo.append(session.id, { lines: lines(1), context, meta: meta("Updated"), operation: op(1), now: T1 });
    expect(receipt).toMatchObject({ contextVersion: 1, contextDigest: contextDigest(context.lines) });
    expect(repo.get(session.id)).toMatchObject({ session: { title: "Updated" } });
    expect(repo.readContext(session.id)).toEqual({ generation: 0, contextVersion: 1, digest: contextDigest(context.lines), lines: context.lines });
  });

  test("a refused call writes nothing", () => {
    const session = created();
    expect(() => repo.append(session.id, { lines: lines(2), context: { contextVersion: 5, lines: [] }, operation: op(1), now: T1 })).toThrow(SessionSyncStorageError);
    expect(entryCount(session.id)).toBe(0);
    expect(repo.counters(session.id)).toMatchObject({ nextSeq: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST });
    expect(repo.receipts.get(session.id, "op-1")).toBeUndefined();
  });

  test("a position is held once whatever the counters say", () => {
    const session = created();
    repo.append(session.id, { lines: lines(2), operation: op(1), now: T1 });
    const duplicate = () => db.query("INSERT INTO synced_session_entry(id, projectId, sessionId, generation, seq, body) VALUES ('x', 'project-1', ?, 0, 1, '{}')").run(session.id);
    expect(duplicate).toThrow();
    expect(() => db.query("INSERT INTO synced_session_entry(id, projectId, sessionId, generation, seq, body) VALUES ('y', 'project-1', ?, 0, -1, '{}')").run(session.id)).toThrow();
  });

  test("a missing session is a typed failure", () => {
    expect(() => repo.append("missing", { lines: [], operation: op(1), now: T1 })).toThrow(expect.objectContaining({ kind: "not-found" }));
  });
});

describe("context", () => {
  test("only moves forward by one and reads back for the current generation", () => {
    const session = created();
    expect(repo.readContext(session.id)).toBeUndefined();
    const receipt = repo.putContext(session.id, { context: { contextVersion: 1, lines: lines(1) }, operation: op(1), now: T1 });
    expect(receipt).toMatchObject({ contextVersion: 1, acceptedLines: 0, nextSeq: 0 });
    expect(() => repo.putContext(session.id, { context: { contextVersion: 1, lines: [] }, operation: op(2), now: T1 })).toThrow(expect.objectContaining({ kind: "invariant" }));
    repo.putContext(session.id, { context: { contextVersion: 2, lines: lines(3) }, operation: op(3), now: T1 });
    expect(repo.readContext(session.id)).toMatchObject({ contextVersion: 2, lines: lines(3) });
    expect(db.query("SELECT count(*) AS n FROM synced_session_context").get()).toEqual({ n: 1 });
  });
});

describe("replace", () => {
  test("opens the next generation, drops the old lines and context and restarts at seq 0", () => {
    const session = created();
    repo.append(session.id, { lines: lines(4), context: { contextVersion: 1, lines: lines(1) }, operation: op(1), now: T1 });
    const replacement = lines(2).map((line) => ({ ...line, text: "rewritten" }));
    const receipt = repo.replace(session.id, { lines: replacement, context: { contextVersion: 2, lines: lines(2) }, meta: meta("Compacted"), operation: op(2), now: T1 });
    expect(receipt).toMatchObject({ generation: 1, nextSeq: 2, prefixDigest: fold(EMPTY_ARCHIVE_DIGEST, replacement), contextVersion: 2, acceptedLines: 2 });
    expect(db.query("SELECT generation, seq FROM synced_session_entry WHERE sessionId=? ORDER BY seq").all(session.id)).toEqual([{ generation: 1, seq: 0 }, { generation: 1, seq: 1 }]);
    expect(repo.readArchive(session.id)!.lines.map((entry) => entry.line)).toEqual(replacement);
    expect(repo.readContext(session.id)).toMatchObject({ generation: 1, contextVersion: 2 });
    expect(repo.get(session.id)).toMatchObject({ session: { title: "Compacted", generation: 1 } });
  });
});

describe("archive pages", () => {
  const filled = () => { const s = created(); repo.append(s.id, { lines: lines(10), operation: op(1), now: T1 }); return s; };

  test("returns the requested window with the next position and whether more remain", () => {
    const s = filled();
    const page = repo.readArchive(s.id, { fromSeq: 2, limit: 3 })!;
    expect(page).toMatchObject({ generation: 0, fromSeq: 2, nextSeq: 5, hasMore: true });
    expect(page.lines.map((entry) => entry.seq)).toEqual([2, 3, 4]);
    const last = repo.readArchive(s.id, { fromSeq: 8, limit: 500 })!;
    expect(last).toMatchObject({ nextSeq: 10, hasMore: false });
    expect(repo.readArchive(s.id, { fromSeq: 99 })).toMatchObject({ lines: [], nextSeq: 10, hasMore: false });
  });

  test("stops before the byte budget but always returns one line", () => {
    const s = filled();
    const serialized = (budget: number) => Buffer.byteLength(JSON.stringify(repo.readArchive(s.id, { maxResponseBytes: budget })));
    const three = repo.readArchive(s.id, { limit: 3 })!;
    const budget = Buffer.byteLength(JSON.stringify(three)) + 32;
    expect(repo.readArchive(s.id, { maxResponseBytes: budget })!.lines).toHaveLength(3);
    expect(serialized(budget)).toBeLessThanOrEqual(budget);
    expect(repo.readArchive(s.id, { maxResponseBytes: 1 })!.lines).toHaveLength(1);
  });

  test("clamps the limit", () => {
    const s = filled();
    expect(repo.readArchive(s.id, { limit: 0 })!.lines).toHaveLength(1);
    expect(repo.readArchive("missing")).toBeUndefined();
  });
});

describe("receipts", () => {
  test("keeps the most recent 256 per session and one session's receipts never touch another's", () => {
    const a = created();
    const b = created({ origin: { installationId: "install-1", localSessionId: "local-9", machineLabel: "laptop", projectPath: "/work/example" } });
    repo.receipts.put(b.id, op("b"), 0);
    for (let i = 0; i < RECEIPTS_KEPT_PER_SESSION + 20; i++) repo.receipts.put(a.id, op(i), 0);
    expect(repo.receipts.get(a.id, "op-0")).toBeUndefined();
    expect(repo.receipts.get(a.id, "op-19")).toBeUndefined();
    expect(repo.receipts.get(a.id, "op-20")).toBeDefined();
    expect(repo.receipts.get(a.id, `op-${RECEIPTS_KEPT_PER_SESSION + 19}`)).toBeDefined();
    expect(db.query("SELECT count(*) AS n FROM synced_session_operation WHERE sessionId=?").get(a.id)).toEqual({ n: RECEIPTS_KEPT_PER_SESSION });
    expect(repo.receipts.get(b.id, "op-b")).toBeDefined();
  });

  test("an operation id gets one receipt", () => {
    const s = created();
    repo.receipts.put(s.id, op(1), 0);
    expect(() => repo.receipts.put(s.id, op(1), 0)).toThrow(expect.objectContaining({ kind: "invariant" }));
  });
});

describe("tombstone", () => {
  test("deletes lines, context and receipts, keeps the origin, and is repeatable", () => {
    const s = created();
    repo.append(s.id, { lines: lines(3), context: { contextVersion: 1, lines: lines(1) }, operation: op(1), now: T1 });
    const tombstone = repo.tombstone(s.id, "owner", T1)!;
    expect(tombstone).toEqual({ id: s.id, projectId: "project-1", ownerId: "owner-1", deleted: true, deletedAt: T1, deletedBy: "owner" });
    expect(entryCount(s.id)).toBe(0);
    for (const table of ["synced_session_context", "synced_session_operation"]) expect(db.query(`SELECT count(*) AS n FROM ${table}`).get()).toEqual({ n: 0 });
    expect(repo.tombstone(s.id, "retention", "2027-01-01T00:00:00.000Z")).toEqual(tombstone);
    expect(repo.get(s.id)).toEqual({ kind: "tombstone", tombstone });
    expect(repo.tombstone("missing", "owner", T1)).toBeUndefined();
    expect(repo.listByProject("project-1")).toEqual([]);
    expect(JSON.stringify(repo.get(s.id))).not.toContain("originKey");
  });

  test("a tombstone never regains rows and its origin is not recreated", () => {
    const s = created();
    repo.tombstone(s.id, "owner", T1);
    for (const attempt of [
      () => repo.append(s.id, { lines: lines(1), operation: op(1), now: T1 }),
      () => repo.replace(s.id, { lines: [], context: { contextVersion: 1, lines: [] }, meta: meta(), operation: op(2), now: T1 }),
      () => repo.putContext(s.id, { context: { contextVersion: 1, lines: [] }, operation: op(3), now: T1 }),
      () => repo.setVisibility(s.id, "project"),
      () => repo.receipts.put(s.id, op(4), 0),
    ]) expect(attempt).toThrow(expect.objectContaining({ kind: "tombstoned" }));
    expect(entryCount(s.id)).toBe(0);
    expect(repo.readArchive(s.id)).toBeUndefined();
    expect(repo.readContext(s.id)).toBeUndefined();
    expect(repo.counters(s.id)).toBeUndefined();
    expect(repo.createOrGet(create({ now: T1 }))).toEqual({ kind: "tombstoned", tombstone: { id: s.id, projectId: "project-1", ownerId: "owner-1", deleted: true, deletedAt: T1, deletedBy: "owner" } });
  });
});

describe("settings", () => {
  test("default to enabled everywhere with retention kept until deleted", () => {
    expect(repo.settings.hub()).toEqual({ enabled: true, retentionDays: null });
    expect(repo.settings.effective("project-1")).toEqual({ enabled: true, hubEnabled: true, projectEnabled: true, retentionDays: null });
  });

  test("hub and project rows combine into the effective value", () => {
    repo.settings.updateHub({ retentionDays: 30 });
    repo.settings.setProject("project-1", false);
    expect(repo.settings.effective("project-1")).toEqual({ enabled: false, hubEnabled: true, projectEnabled: false, retentionDays: 30 });
    expect(repo.settings.effective("project-2").enabled).toBe(true);
    repo.settings.updateHub({ enabled: false });
    expect(repo.settings.effective("project-2")).toMatchObject({ enabled: false, hubEnabled: false, projectEnabled: true });
    expect(repo.settings.updateHub({ retentionDays: null })).toEqual({ enabled: false, retentionDays: null });
  });
});

describe("retention sweep", () => {
  test("does nothing without a retention period", () => {
    created();
    expect(repo.sweepRetention(new Date("2030-01-01T00:00:00.000Z"))).toEqual([]);
  });

  test("tombstones sessions last synced before the cutoff and returns their ids", () => {
    const old = created({ now: "2026-10-01T00:00:00.000Z" });
    const fresh = created({ now: "2026-11-25T00:00:00.000Z", origin: { installationId: "install-1", localSessionId: "local-2", machineLabel: "laptop", projectPath: "/work/example" } });
    repo.append(fresh.id, { lines: lines(1), operation: op(1), now: "2026-11-25T00:00:00.000Z" });
    repo.settings.updateHub({ retentionDays: 30 });
    const now = new Date("2026-12-01T00:00:00.000Z");
    expect(repo.sweepRetention(now)).toEqual([old.id]);
    expect(repo.get(old.id)).toMatchObject({ kind: "tombstone", tombstone: { deletedBy: "retention", deletedAt: now.toISOString() } });
    expect(repo.get(fresh.id)).toMatchObject({ kind: "session" });
    expect(repo.sweepRetention(now)).toEqual([]);
  });
});

describe("through the Hub store", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "session-sync-store-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("a project with a live synced session is blocked as retained history until it is tombstoned", () => {
    const store = openHubStore(dir);
    try {
      expect(store.projectDeletionBlockers(store.load(), "project-1")).toEqual([]);
      const outcome = store.sessionSync.createOrGet(create());
      if (outcome.kind !== "created") throw new Error("expected created");
      expect(store.projectDeletionBlockers(store.load(), "project-1")).toEqual(["retained-history"]);
      expect(store.projectDeletionBlockers(store.load(), "project-2")).toEqual([]);
      store.sessionSync.tombstone(outcome.session.id, "owner", T1);
      expect(store.projectDeletionBlockers(store.load(), "project-1")).toEqual([]);
    } finally { store.close(); }
  });
});
