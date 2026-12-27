import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database, type SQLQueryBindings } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HubFlow } from "../contracts";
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
  PreparedLine,
  decodeListCursor,
  prepareLine,
  sessionSyncRepository,
  type CreateSessionInput,
  type SessionSyncRepository,
} from "./storage";
import type { ArchiveResponse, ContextResponse } from "./wire";

const T0 = "2026-12-01T10:00:00.000Z";
const T1 = "2026-12-01T11:00:00.000Z";
const readArchive = (from: SessionSyncRepository, id: string, options?: Parameters<SessionSyncRepository["readArchiveText"]>[1]) => {
  const text = from.readArchiveText(id, options);
  return text === undefined ? undefined : (JSON.parse(text) as ArchiveResponse);
};
const readContext = (from: SessionSyncRepository, id: string) => {
  const text = from.readContextText(id);
  return text === undefined ? undefined : (JSON.parse(text) as ContextResponse);
};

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

type Executed = { sql: string; args: SQLQueryBindings[] };

const planOf = (statement: Executed): string =>
  db.query<{ detail: string }, SQLQueryBindings[]>(`EXPLAIN QUERY PLAN ${statement.sql}`).all(...statement.args).map((row) => row.detail).join("\n");

/**
 * A second repository over the same database whose statements are observed:
 * every execution is recorded, and every row that carries a `size` is counted
 * with the statement that produced it, whether it came from `all` or `iterate`.
 */
function spiedRepository() {
  const executed: Executed[] = [];
  const sizeStatements: Executed[] = [];
  const sizeRows: unknown[] = [];
  const note = (row: unknown, entry: Executed): void => {
    if (row !== null && typeof row === "object" && typeof (row as { size?: unknown }).size === "number") {
      sizeRows.push(row);
      if (!sizeStatements.some((known) => known.sql === entry.sql)) sizeStatements.push(entry);
    }
  };
  const wrap = <T extends object>(statement: T, sql: string): T => new Proxy(statement, {
    get(target, property) {
      const value = Reflect.get(target, property) as unknown;
      if (typeof value !== "function") return value;
      if (property === "all" || property === "get" || property === "run" || property === "iterate") {
        return (...args: unknown[]) => {
          const entry: Executed = { sql, args: args as SQLQueryBindings[] };
          executed.push(entry);
          const result = (value as (...a: unknown[]) => unknown).apply(target, args);
          if (property === "iterate") return (function* () { for (const row of result as Iterable<unknown>) { note(row, entry); yield row; } })();
          for (const row of Array.isArray(result) ? result : [result]) note(row, entry);
          return result;
        };
      }
      return value.bind(target);
    },
  });
  const repository = sessionSyncRepository({ query: (sql: string) => wrap(db.query(sql), sql), prepare: (sql: string) => wrap(db.prepare(sql), sql), exec: db.exec.bind(db), transaction: db.transaction.bind(db) } as unknown as Database);
  return { repository, executed, sizeStatements, sizeRows };
}

describe("migration", () => {
  test("creates the six tables and is repeatable", () => {
    migrateSessionSync(db); migrateSessionSync(db);
    const names = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((row) => row.name);
    expect(names).toEqual([...SESSION_SYNC_TABLES].sort());
  });

  test("an entry table written before line sizes were stored gets the column and its sizes once, keeping every row", () => {
    const legacy = new Database(":memory:");
    try {
      legacy.exec("CREATE TABLE synced_session_entry (id TEXT PRIMARY KEY, projectId TEXT, sessionId TEXT, generation INTEGER, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body)))");
      const text = JSON.stringify({ type: "message", text: "héllo ✓" });
      legacy.query("INSERT INTO synced_session_entry(id, projectId, sessionId, generation, seq, body) VALUES ('s:0:0', 'p', 's', 0, 0, ?)").run(text);
      sessionSyncRepository(legacy);
      sessionSyncRepository(legacy);
      expect(legacy.query("SELECT id, seq, body, bytes FROM synced_session_entry").all()).toEqual([{ id: "s:0:0", seq: 0, body: text, bytes: Buffer.byteLength(text, "utf8") }]);
    } finally { legacy.close(); }
  });

  test("the same upgrade gives a session of that time the byte counters the owner budget sums", () => {
    const legacy = new Database(":memory:");
    try {
      const shape = "id TEXT PRIMARY KEY, projectId TEXT, sessionId TEXT, generation INTEGER, seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body))";
      legacy.exec(`CREATE TABLE synced_session (${shape}); CREATE TABLE synced_session_entry (${shape}); CREATE TABLE synced_session_context (${shape})`);
      const current = [JSON.stringify({ type: "message", text: "héllo ✓" }), JSON.stringify({ type: "message", text: "second" })];
      const window = [JSON.stringify({ type: "message", text: "wíndow" })];
      const record = { id: "s", projectId: "p", ownerId: "owner-1", generation: 1, nextSeq: 2, originKey: "k", syncedAt: T0 };
      legacy.query("INSERT INTO synced_session(id, projectId, sessionId, body) VALUES ('s', 'p', 's', ?)").run(JSON.stringify(record));
      legacy.query("INSERT INTO synced_session(id, projectId, sessionId, body) VALUES ('gone', 'p', 'gone', ?)").run(JSON.stringify({ id: "gone", projectId: "p", ownerId: "owner-1", originKey: "k2", deleted: true }));
      // A line of the generation before the current one is not part of what the session holds.
      legacy.query("INSERT INTO synced_session_entry(id, projectId, sessionId, generation, seq, body) VALUES ('s:0:0', 'p', 's', 0, 0, ?)").run(JSON.stringify({ old: "x".repeat(50) }));
      current.forEach((body, seq) => legacy.query("INSERT INTO synced_session_entry(id, projectId, sessionId, generation, seq, body) VALUES (?, 'p', 's', 1, ?, ?)").run(`s:1:${seq}`, seq, body));
      legacy.query("INSERT INTO synced_session_context(id, projectId, sessionId, generation, body) VALUES ('s', 'p', 's', 1, ?)").run(`{"generation":1,"contextVersion":1,"digest":"d","lines":[${window.join(",")}]}`);
      const upgraded = sessionSyncRepository(legacy);
      const size = (all: string[]) => all.reduce((sum, body) => sum + Buffer.byteLength(body, "utf8"), 0);
      const stored = JSON.parse(legacy.query<{ body: string }, []>("SELECT body FROM synced_session WHERE id='s'").get()!.body) as { entryBytes: number; contextBytes: number };
      expect([stored.entryBytes, stored.contextBytes]).toEqual([size(current), size(window)]);
      expect(upgraded.ownerBytes("s", { kind: "append", lineBytes: 0 })).toEqual({ current: size(current) + size(window), projected: size(current) + size(window) });
      expect(JSON.parse(legacy.query<{ body: string }, []>("SELECT body FROM synced_session WHERE id='gone'").get()!.body)).not.toHaveProperty("entryBytes");
    } finally { legacy.close(); }
  });
});

describe("a session stored before the byte counters existed", () => {
  test("is counted from zero and keeps finite counters when it is written to", () => {
    const s = created();
    const stored = JSON.parse(db.query<{ body: string }, [string]>("SELECT body FROM synced_session WHERE id=?").get(s.id)!.body) as Record<string, unknown>;
    delete stored.entryBytes;
    delete stored.contextBytes;
    db.query("UPDATE synced_session SET body=? WHERE id=?").run(JSON.stringify(stored), s.id);
    const usage = repo.ownerBytes(s.id, { kind: "append", lineBytes: 10 })!;
    expect(usage).toEqual({ current: 0, projected: 10 });
    repo.append(s.id, { lines: lines(2), operation: op(1), now: T1 });
    const after = JSON.parse(db.query<{ body: string }, [string]>("SELECT body FROM synced_session WHERE id=?").get(s.id)!.body) as { entryBytes: number; contextBytes: number };
    expect(after.entryBytes).toBe(lines(2).reduce((sum, line) => sum + Buffer.byteLength(JSON.stringify(line), "utf8"), 0));
    expect(after.contextBytes).toBe(0);
  });
});

describe("create and read", () => {
  test("creates a session with empty counters and returns it without the origin key", () => {
    const session = created();
    expect(session).toMatchObject({ projectId: "project-1", ownerId: "owner-1", ownerLabel: "owner@example.com", visibility: "private", generation: 0, nextSeq: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST, contextVersion: 0, contextDigest: EMPTY_CONTEXT_DIGEST, uploadComplete: true, createdOnHubAt: T0, syncedAt: T0 });
    expect(JSON.stringify(session)).not.toContain("originKey");
    expect(repo.get(session.id, "project-1")).toEqual({ kind: "session", session });
    expect(repo.get(session.id, "other-project")).toBeUndefined();
    expect(repo.get("missing", "project-1")).toBeUndefined();
  });

  test("the same owner, project, installation and local id converge on one session", () => {
    const first = created();
    const again = repo.createOrGet(create({ now: T1, meta: meta("Changed") }));
    expect(again).toEqual({ kind: "existing", session: first });
    const otherInstallation = repo.createOrGet(create({ origin: { installationId: "install-2", localSessionId: "local-1", machineLabel: "desktop", projectPath: "/work/example" } }));
    expect(otherInstallation.kind).toBe("created");
    const otherOwner = repo.createOrGet(create({ owner: { id: "owner-2", label: "other@example.com" } }));
    expect(otherOwner.kind).toBe("created");
    expect(repo.listByProject("project-1", { id: "owner-1" }).sessions).toHaveLength(2);
    expect(repo.listByProject("project-1", { id: "owner-2" }).sessions).toHaveLength(1);
  });

  test("lists live sessions of one project, newest sync first", () => {
    const a = created({ now: T0 });
    const b = created({ now: T1, origin: { installationId: "install-1", localSessionId: "local-2", machineLabel: "laptop", projectPath: "/work/example" } });
    created({ projectId: "project-2" });
    expect(repo.listByProject("project-1", { id: "owner-1" }).sessions.map((s) => s.id)).toEqual([b.id, a.id]);
  });

  test("a visibility update changes only the visibility", () => {
    const session = created();
    expect(repo.setVisibility(session.id, "project")).toEqual({ ...session, visibility: "project" });
  });

  test("an append and its metadata replace the metadata as a whole and keep the counters", () => {
    const session = created();
    repo.append(session.id, { lines: lines(2), meta: { ...meta("Renamed"), parentSessionId: "parent-1" }, operation: op(1), now: T1 });
    expect(repo.get(session.id, "project-1")).toMatchObject({ session: { title: "Renamed", parentSessionId: "parent-1", syncedAt: T1, nextSeq: 2, prefixDigest: fold(EMPTY_ARCHIVE_DIGEST, lines(2)), contextVersion: 0, contextDigest: EMPTY_CONTEXT_DIGEST, uploadComplete: true } });
    repo.append(session.id, { lines: [], meta: meta("Renamed"), operation: op(2), now: T1 });
    expect((repo.get(session.id, "project-1") as { session: { parentSessionId?: string } }).session.parentSessionId).toBeUndefined();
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
    expect(repo.get(session.id, "project-1")).toMatchObject({ session: { uploadComplete: false } });
    expect(repo.append(session.id, { lines: lines(1, 1), operation: op(2), now: T1 }).uploadComplete).toBe(true);
  });

  test("can carry a context window and metadata in the same call", () => {
    const session = created();
    const context = { contextVersion: 1, lines: lines(2) };
    const receipt = repo.append(session.id, { lines: lines(1), context, meta: meta("Updated"), operation: op(1), now: T1 });
    expect(receipt).toMatchObject({ contextVersion: 1, contextDigest: contextDigest(context.lines) });
    expect(repo.get(session.id, "project-1")).toMatchObject({ session: { title: "Updated" } });
    expect(readContext(repo, session.id)).toEqual({ generation: 0, contextVersion: 1, digest: contextDigest(context.lines), lines: context.lines });
  });

  test("a refused call writes nothing", () => {
    const session = created();
    expect(() => repo.append(session.id, { lines: lines(2), context: { contextVersion: 5, lines: [] }, operation: op(1), now: T1 })).toThrow(SessionSyncStorageError);
    expect(entryCount(session.id)).toBe(0);
    expect(repo.get(session.id, "project-1")).toMatchObject({ session: { nextSeq: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST } });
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
    expect(readContext(repo, session.id)).toBeUndefined();
    const receipt = repo.putContext(session.id, { context: { contextVersion: 1, lines: lines(1) }, operation: op(1), now: T1 });
    expect(receipt).toMatchObject({ contextVersion: 1, acceptedLines: 0, nextSeq: 0 });
    expect(() => repo.putContext(session.id, { context: { contextVersion: 1, lines: [] }, operation: op(2), now: T1 })).toThrow(expect.objectContaining({ kind: "invariant" }));
    repo.putContext(session.id, { context: { contextVersion: 2, lines: lines(3) }, operation: op(3), now: T1 });
    expect(readContext(repo, session.id)).toMatchObject({ contextVersion: 2, lines: lines(3) });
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
    expect(readArchive(repo, session.id)!.lines.map((entry) => entry.line)).toEqual(replacement);
    expect(readContext(repo, session.id)).toMatchObject({ generation: 1, contextVersion: 2 });
    expect(repo.get(session.id, "project-1")).toMatchObject({ session: { title: "Compacted", generation: 1 } });
  });
});

describe("archive pages", () => {
  const filled = () => { const s = created(); repo.append(s.id, { lines: lines(10), operation: op(1), now: T1 }); return s; };

  test("returns the requested window with the next position and whether more remain", () => {
    const s = filled();
    const page = readArchive(repo, s.id, { fromSeq: 2, limit: 3 })!;
    expect(page).toMatchObject({ generation: 0, fromSeq: 2, nextSeq: 5, hasMore: true });
    expect(page.lines.map((entry) => entry.seq)).toEqual([2, 3, 4]);
    const last = readArchive(repo, s.id, { fromSeq: 8, limit: 500 })!;
    expect(last).toMatchObject({ nextSeq: 10, hasMore: false });
    expect(readArchive(repo, s.id, { fromSeq: 99 })).toMatchObject({ lines: [], nextSeq: 10, hasMore: false });
  });

  test("stops before the byte budget but always returns one line", () => {
    const s = filled();
    const serialized = (budget: number) => Buffer.byteLength(JSON.stringify(readArchive(repo, s.id, { maxResponseBytes: budget })));
    const three = readArchive(repo, s.id, { limit: 3 })!;
    const budget = Buffer.byteLength(JSON.stringify(three)) + 32;
    expect(readArchive(repo, s.id, { maxResponseBytes: budget })!.lines).toHaveLength(3);
    expect(serialized(budget)).toBeLessThanOrEqual(budget);
    expect(readArchive(repo, s.id, { maxResponseBytes: 1 })!.lines).toHaveLength(1);
  });

  test("reads only the lines the page returns, whatever the row count", () => {
    const bodies: string[] = [];
    const wrap = <T extends object>(statement: T): T => new Proxy(statement, {
      get(target, property) {
        const value = Reflect.get(target, property) as unknown;
        if (typeof value !== "function") return value;
        if (property === "all" || property === "get") {
          return (...args: unknown[]) => {
            const result = (value as (...a: unknown[]) => unknown).apply(target, args);
            for (const row of Array.isArray(result) ? result : [result]) if (row && typeof (row as { body?: unknown }).body === "string") bodies.push((row as { body: string }).body);
            return result;
          };
        }
        return value.bind(target);
      },
    });
    const spied = sessionSyncRepository({ query: (sql: string) => wrap(db.query(sql)), prepare: (sql: string) => wrap(db.prepare(sql)), exec: db.exec.bind(db), transaction: db.transaction.bind(db) } as unknown as Database);
    const outcome = spied.createOrGet(create({ origin: { installationId: "install-9", localSessionId: "local-9", machineLabel: "laptop", projectPath: "/work/example" } }));
    if (outcome.kind !== "created") throw new Error("expected created");
    const big = Array.from({ length: 40 }, (_, i) => ({ type: "message", index: i, text: "x".repeat(10_000) }));
    spied.append(outcome.session.id, { lines: big, operation: op(1), now: T1 });
    bodies.length = 0;
    const page = readArchive(spied, outcome.session.id, { limit: 2000, maxResponseBytes: 35_000 })!;
    expect(page.lines.length).toBeGreaterThan(1);
    expect(page.lines.length).toBeLessThan(5);
    expect(page.hasMore).toBe(true);
    expect(bodies.filter((body) => body.includes("x".repeat(1000)))).toHaveLength(page.lines.length);
  });

  test("the size pass steps no row past the byte budget and is answered from an index alone", () => {
    const { repository, sizeStatements, sizeRows } = spiedRepository();
    const outcome = repository.createOrGet(create({ origin: { installationId: "install-9", localSessionId: "local-9", machineLabel: "laptop", projectPath: "/work/example" } }));
    if (outcome.kind !== "created") throw new Error("expected created");
    const big = Array.from({ length: 40 }, (_, i) => ({ type: "message", index: i, text: "x".repeat(10_000) }));
    repository.append(outcome.session.id, { lines: big, operation: op(1), now: T1 });
    sizeRows.length = 0;
    const page = readArchive(repository, outcome.session.id, { limit: 2000, maxResponseBytes: 35_000 })!;
    expect(page.lines.length).toBeGreaterThan(1);
    expect(page.hasMore).toBe(true);
    // The lines that fit, plus the one that did not.
    expect(sizeRows.length).toBeLessThanOrEqual(page.lines.length + 1);
    // The row bound above is the property. The plan wording is that of the SQLite this Bun bundles and may be
    // reworded by an upgrade with no change of behaviour: it is checked as a second, weaker witness.
    const [statement] = sizeStatements;
    expect(planOf(statement!)).toContain("COVERING INDEX");
  });

  test("a size is stored with every line, as the UTF-8 length of its stored text", () => {
    const s = created();
    repo.append(s.id, { lines: [{ type: "message", text: "héllo wörld ✓" }, ...lines(2)], operation: op(1), now: T1 });
    const stored = db.query<{ body: string; bytes: number }, [string]>("SELECT body, bytes FROM synced_session_entry WHERE sessionId=? ORDER BY seq").all(s.id);
    expect(stored.map((row) => row.bytes)).toEqual(stored.map((row) => Buffer.byteLength(row.body, "utf8")));
    expect(stored[0]!.bytes).toBeGreaterThan(stored[0]!.body.length);
  });

  test("a page and a context window are also served as text, from the stored line texts, and say the same", () => {
    const s = created();
    const odd = [{ type: "message", text: "héllo \"wörld\" ✓\n", nested: { b: [1, 2, { c: null }], a: 0.5 } }, ...lines(4)];
    repo.append(s.id, { lines: odd, context: { contextVersion: 1, lines: odd.slice(0, 2) }, operation: op(1), now: T1 });
    const pages = [
      { options: {}, fromSeq: 0, from: 0, to: 5, nextSeq: 5, hasMore: false },
      { options: { fromSeq: 1, limit: 2 }, fromSeq: 1, from: 1, to: 3, nextSeq: 3, hasMore: true },
      { options: { fromSeq: 99 }, fromSeq: 99, from: 5, to: 5, nextSeq: 5, hasMore: false },
      { options: { maxResponseBytes: 1 }, fromSeq: 0, from: 0, to: 1, nextSeq: 1, hasMore: true },
    ];
    for (const { options, fromSeq, from, to, nextSeq, hasMore } of pages) {
      const page = { generation: 0, fromSeq, lines: odd.slice(from, to).map((line, i) => ({ seq: from + i, line })), nextSeq, hasMore };
      expect(repo.readArchiveText(s.id, options)).toBe(JSON.stringify(page));
    }
    expect(repo.readContextText(s.id)).toBe(JSON.stringify({ generation: 0, contextVersion: 1, digest: contextDigest(odd.slice(0, 2)), lines: odd.slice(0, 2) }));
    expect(repo.readArchiveText("missing")).toBeUndefined();
    expect(repo.readContextText("missing")).toBeUndefined();
    const parse = JSON.parse;
    let parsed = 0;
    JSON.parse = ((...args: Parameters<typeof JSON.parse>) => { parsed += 1; return parse(...args); }) as typeof JSON.parse;
    try {
      repo.readArchiveText(s.id);
      repo.readContextText(s.id);
    } finally { JSON.parse = parse; }
    // The session record is parsed, once per read; no line is.
    expect(parsed).toBe(2);
  });

  test("clamps the limit", () => {
    const s = filled();
    expect(readArchive(repo, s.id, { limit: 0 })!.lines).toHaveLength(1);
    expect(readArchive(repo, "missing")).toBeUndefined();
  });
});

describe("receipts", () => {
  test("keeps the most recent 256 per session and one session's receipts never touch another's", () => {
    const a = created();
    const b = created({ origin: { installationId: "install-1", localSessionId: "local-9", machineLabel: "laptop", projectPath: "/work/example" } });
    const receipt = (id: string, operation: ReturnType<typeof op>) => repo.append(id, { lines: [], operation, now: T1 });
    receipt(b.id, op("b"));
    for (let i = 0; i < RECEIPTS_KEPT_PER_SESSION + 20; i++) receipt(a.id, op(i));
    expect(repo.receipts.get(a.id, "op-0")).toBeUndefined();
    expect(repo.receipts.get(a.id, "op-19")).toBeUndefined();
    expect(repo.receipts.get(a.id, "op-20")).toBeDefined();
    expect(repo.receipts.get(a.id, `op-${RECEIPTS_KEPT_PER_SESSION + 19}`)).toBeDefined();
    expect(db.query("SELECT count(*) AS n FROM synced_session_operation WHERE sessionId=?").get(a.id)).toEqual({ n: RECEIPTS_KEPT_PER_SESSION });
    expect(repo.receipts.get(b.id, "op-b")).toBeDefined();
  });

  test("an operation id gets one receipt", () => {
    const s = created();
    repo.append(s.id, { lines: [], operation: op(1), now: T1 });
    expect(() => repo.append(s.id, { lines: [], operation: op(1), now: T1 })).toThrow(expect.objectContaining({ kind: "invariant" }));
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
    expect(repo.get(s.id, "project-1")).toEqual({ kind: "tombstone", tombstone });
    expect(repo.tombstone("missing", "owner", T1)).toBeUndefined();
    expect(repo.listByProject("project-1", { id: "owner-1" }).sessions).toEqual([]);
    expect(JSON.stringify(repo.get(s.id, "project-1"))).not.toContain("originKey");
  });

  test("a tombstone never regains rows and its origin is not recreated", () => {
    const s = created();
    repo.tombstone(s.id, "owner", T1);
    for (const attempt of [
      () => repo.append(s.id, { lines: lines(1), operation: op(1), now: T1 }),
      () => repo.replace(s.id, { lines: [], context: { contextVersion: 1, lines: [] }, meta: meta(), operation: op(2), now: T1 }),
      () => repo.putContext(s.id, { context: { contextVersion: 1, lines: [] }, operation: op(3), now: T1 }),
      () => repo.setVisibility(s.id, "project"),
    ]) expect(attempt).toThrow(expect.objectContaining({ kind: "tombstoned" }));
    expect(entryCount(s.id)).toBe(0);
    expect(readArchive(repo, s.id)).toBeUndefined();
    expect(readContext(repo, s.id)).toBeUndefined();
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
    expect(repo.sweepRetention(new Date("2030-01-01T00:00:00.000Z"))).toEqual({ swept: [], more: false });
  });

  test("tombstones sessions last synced before the cutoff and returns their ids", () => {
    const old = created({ now: "2026-10-01T00:00:00.000Z" });
    const fresh = created({ now: "2026-11-25T00:00:00.000Z", origin: { installationId: "install-1", localSessionId: "local-2", machineLabel: "laptop", projectPath: "/work/example" } });
    repo.append(fresh.id, { lines: lines(1), operation: op(1), now: "2026-11-25T00:00:00.000Z" });
    repo.settings.updateHub({ retentionDays: 30 });
    const now = new Date("2026-12-01T00:00:00.000Z");
    expect(repo.sweepRetention(now)).toEqual({ swept: [old.id], more: false });
    expect(repo.get(old.id, "project-1")).toMatchObject({ kind: "tombstone", tombstone: { deletedBy: "retention", deletedAt: now.toISOString() } });
    expect(repo.get(fresh.id, "project-1")).toMatchObject({ kind: "session" });
    expect(repo.sweepRetention(now)).toEqual({ swept: [], more: false });
  });
});

describe("prepared lines", () => {
  test("a prepared line stores and digests exactly as the plain line does", () => {
    const [first, second] = [created(), created({ origin: { installationId: "install-1", localSessionId: "local-2", machineLabel: "laptop", projectPath: "/work/example" } })];
    const plain = lines(3);
    const a = repo.append(first.id, { lines: plain, context: { contextVersion: 1, lines: lines(2) }, operation: op(1), now: T1 });
    const b = repo.append(second.id, { lines: plain.map(prepareLine), context: { contextVersion: 1, lines: lines(2).map(prepareLine) }, operation: op(1), now: T1 });
    expect({ ...b, sessionId: first.id }).toEqual(a);
    expect(readArchive(repo, second.id)).toEqual(readArchive(repo, first.id));
    expect(readContext(repo, second.id)).toEqual(readContext(repo, first.id));
    expect(prepareLine(plain[0])).toBeInstanceOf(PreparedLine);
    expect(prepareLine(plain[0]).bytes).toBe(Buffer.byteLength(JSON.stringify(plain[0])));
  });
});

describe("owner byte accounting", () => {
  const size = (all: readonly SessionLine[]) => all.reduce((total, line) => total + Buffer.byteLength(JSON.stringify(line)), 0);
  const second = () => created({ origin: { installationId: "install-1", localSessionId: "local-2", machineLabel: "laptop", projectPath: "/work/example" } });

  test("sums the stored lines and context of every session of the owner, and nothing of another owner", () => {
    const a = created();
    const b = second();
    const other = created({ owner: { id: "owner-2", label: "other@example.com" } });
    repo.append(a.id, { lines: lines(3), context: { contextVersion: 1, lines: lines(2) }, operation: op(1), now: T1 });
    repo.append(b.id, { lines: lines(1), operation: op(2), now: T1 });
    repo.append(other.id, { lines: lines(5), operation: op(3), now: T1 });
    const expected = size(lines(3)) + size(lines(2)) + size(lines(1));
    expect(repo.ownerBytes(a.id, { kind: "append", lineBytes: 0 })).toEqual({ current: expected, projected: expected });
  });

  test("projects an append, a replace and a context upload against what the session holds now", () => {
    const a = created();
    repo.append(a.id, { lines: lines(3), context: { contextVersion: 1, lines: lines(2) }, operation: op(1), now: T1 });
    const entries = size(lines(3));
    const context = size(lines(2));
    const current = entries + context;
    expect(repo.ownerBytes(a.id, { kind: "append", lineBytes: 100 })).toEqual({ current, projected: current + 100 });
    expect(repo.ownerBytes(a.id, { kind: "append", lineBytes: 100, contextBytes: 7 })).toEqual({ current, projected: entries + 100 + 7 });
    expect(repo.ownerBytes(a.id, { kind: "replace", lineBytes: 10, contextBytes: 4 })).toEqual({ current, projected: 14 });
    expect(repo.ownerBytes(a.id, { kind: "context", lineBytes: 0, contextBytes: 9 })).toEqual({ current, projected: entries + 9 });
    expect(repo.ownerBytes("missing", { kind: "append", lineBytes: 1 })).toBeUndefined();
  });

  test("follows a replace and frees a tombstoned session", () => {
    const a = created();
    const b = second();
    repo.append(a.id, { lines: lines(4), operation: op(1), now: T1 });
    repo.append(b.id, { lines: lines(2), operation: op(2), now: T1 });
    repo.replace(a.id, { lines: lines(1), context: { contextVersion: 1, lines: [] }, meta: meta(), operation: op(3), now: T1 });
    expect(repo.ownerBytes(b.id, { kind: "append", lineBytes: 0 })!.current).toBe(size(lines(1)) + size(lines(2)));
    repo.tombstone(a.id, "owner", T1);
    expect(repo.ownerBytes(b.id, { kind: "append", lineBytes: 0 })!.current).toBe(size(lines(2)));
    expect(repo.ownerBytes(a.id, { kind: "append", lineBytes: 0 })).toBeUndefined();
  });

  test("the sum is answered from an index alone and visits no tombstone", () => {
    const a = created();
    const gone = second();
    repo.append(a.id, { lines: lines(2), operation: op(1), now: T1 });
    repo.append(gone.id, { lines: lines(2), operation: op(2), now: T1 });
    repo.tombstone(gone.id, "owner", T1);
    const { repository, executed } = spiedRepository();
    executed.length = 0;
    expect(repository.ownerBytes(a.id, { kind: "append", lineBytes: 0 })!.current).toBe(size(lines(2)));
    const sum = executed.find((statement) => statement.sql.includes("sum("))!;
    expect(sum.sql).toContain("'$.deleted') IS NULL");
    expect(planOf(sum)).toContain("COVERING INDEX synced_session_owner_usage");
  });

  test("counts the rows of an owner, tombstones included, and knows an origin that has one", () => {
    const a = created();
    second();
    created({ owner: { id: "owner-2", label: "other@example.com" } });
    repo.tombstone(a.id, "owner", T1);
    expect(repo.ownerSessionCount("owner-1", 10)).toBe(2);
    expect(repo.ownerSessionCount("nobody", 10)).toBe(0);
    // Counted no further than the bound asked about.
    expect(repo.ownerSessionCount("owner-1", 1)).toBe(1);
    expect(repo.hasOrigin("owner-1", "project-1", { installationId: "install-1", localSessionId: "local-1" })).toBe(true);
    expect(repo.hasOrigin("owner-1", "project-1", { installationId: "install-1", localSessionId: "local-9" })).toBe(false);
    expect(repo.hasOrigin("owner-1", "project-2", { installationId: "install-1", localSessionId: "local-1" })).toBe(false);
  });

  test("the counters never reach a client", () => {
    const a = created();
    repo.append(a.id, { lines: lines(1), operation: op(1), now: T1 });
    expect(JSON.stringify([repo.get(a.id, "project-1"), repo.listByProject("project-1", { id: "owner-1" })])).not.toMatch(/entryBytes|contextBytes|originKey/);
  });
});

describe("project list pages", () => {
  const origin = (n: number) => ({ installationId: "install-1", localSessionId: `local-${n}`, machineLabel: "laptop", projectPath: "/work/example" });
  const stamp = (n: number) => `2026-12-01T10:00:0${n}.000Z`;

  test("pages newest first with an opaque cursor and no overlap", () => {
    const made = [0, 1, 2, 3, 4].map((n) => created({ now: stamp(n), origin: origin(n) }).id);
    const newest = [...made].reverse();
    const first = repo.listByProject("project-1", { id: "owner-1" }, { limit: 2 });
    expect(first.sessions.map((s) => s.id)).toEqual(newest.slice(0, 2));
    expect(first.nextCursor).toBeString();
    const second = repo.listByProject("project-1", { id: "owner-1" }, { limit: 2, after: decodeListCursor(first.nextCursor!)! });
    expect(second.sessions.map((s) => s.id)).toEqual(newest.slice(2, 4));
    const third = repo.listByProject("project-1", { id: "owner-1" }, { limit: 2, after: decodeListCursor(second.nextCursor!)! });
    expect(third.sessions.map((s) => s.id)).toEqual(newest.slice(4));
    expect(third.nextCursor).toBeUndefined();
    expect(repo.listByProject("project-1", { id: "owner-1" }, { limit: 5 }).nextCursor).toBeUndefined();
  });

  test("ties on syncedAt are ordered by id and still page without gaps", () => {
    const ids = [0, 1, 2, 3].map((n) => created({ now: stamp(0), origin: origin(n) }).id).sort();
    const seen: string[] = [];
    let after: ReturnType<typeof decodeListCursor>;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = repo.listByProject("project-1", { id: "owner-1" }, { limit: 3, ...(after ? { after } : {}) });
      seen.push(...page.sessions.map((s) => s.id));
      if (!page.nextCursor) break;
      after = decodeListCursor(page.nextCursor);
    }
    expect(seen).toEqual(ids);
  });

  test("filters visibility in SQL so a page is full of what the viewer may see", () => {
    for (let n = 0; n < 6; n += 1) created({ now: stamp(n), origin: origin(n), visibility: "private" });
    const shared = created({ now: stamp(0), origin: origin(9), visibility: "project", owner: { id: "owner-2", label: "o2" } }).id;
    const mine = created({ now: stamp(1), origin: origin(10), visibility: "private", owner: { id: "owner-3", label: "o3" } }).id;
    const page = repo.listByProject("project-1", { id: "owner-3" }, { limit: 2 });
    expect(page.sessions.map((s) => s.id)).toEqual([mine, shared]);
    expect(page.nextCursor).toBeUndefined();
    expect(repo.listByProject("project-1", { id: "owner-1" }).sessions).toHaveLength(7);
  });

  test("a page after a cursor seeks to the cursor instead of walking the project from its newest session", () => {
    const made = [0, 1, 2, 3, 4].map((n) => created({ now: stamp(n), origin: origin(n) }).id);
    const first = repo.listByProject("project-1", { id: "owner-1" }, { limit: 2 });
    const { repository, executed } = spiedRepository();
    executed.length = 0;
    const next = repository.listByProject("project-1", { id: "owner-1" }, { limit: 2, after: decodeListCursor(first.nextCursor!)! });
    expect(next.sessions.map((s) => s.id)).toEqual([made[2]!, made[1]!]);
    expect(executed).toHaveLength(1);
    // A range on the second index column: the wording is that of the SQLite this Bun bundles.
    expect(planOf(executed[0]!)).toMatch(/synced_session_project_recent \(projectId=\? AND <expr><\?\)/);
  });

  test("a cursor is only what this module wrote", () => {
    expect(decodeListCursor("not a cursor")).toBeUndefined();
    expect(decodeListCursor(Buffer.from(JSON.stringify({ a: 1 })).toString("base64url"))).toBeUndefined();
  });
});

describe("retention sweep batches", () => {
  const expired = (n: number, day: number) => created({ now: `2026-10-0${day}T00:00:00.000Z`, origin: { installationId: "install-1", localSessionId: `local-${n}`, machineLabel: "laptop", projectPath: "/work/example" } }).id;

  test("tombstones at most `limit` sessions per call, oldest first, and says whether more remain", () => {
    // Created newest first, so the order of the sweep is the order of `syncedAt` and not that of the rows.
    const ids = [5, 4, 3, 2, 1].map((day) => expired(day, day)).reverse();
    repo.settings.updateHub({ retentionDays: 30 });
    const now = new Date("2026-12-01T00:00:00.000Z");
    expect(repo.sweepRetention(now, 2)).toEqual({ swept: ids.slice(0, 2), more: true });
    expect(repo.sweepRetention(now, 2)).toEqual({ swept: ids.slice(2, 4), more: true });
    expect(repo.sweepRetention(now, 2)).toEqual({ swept: ids.slice(4), more: false });
    expect(repo.sweepRetention(now, 2)).toEqual({ swept: [], more: false });
  });

  test("the sweep reads expired live sessions from an index and no other row", () => {
    expired(1, 1);
    repo.settings.updateHub({ retentionDays: 30 });
    const { repository, executed } = spiedRepository();
    executed.length = 0;
    repository.sweepRetention(new Date("2026-12-01T00:00:00.000Z"));
    const select = executed.find((statement) => /^SELECT id FROM synced_session WHERE/.test(statement.sql))!;
    // The wording is that of the SQLite this Bun bundles; the index name is this module's.
    expect(planOf(select)).toContain("synced_session_live_synced");
  });
});

describe("bounded line deletes", () => {
  const second = { installationId: "install-1", localSessionId: "local-2", machineLabel: "laptop", projectPath: "/work/example" };
  const third = { installationId: "install-1", localSessionId: "local-3", machineLabel: "laptop", projectPath: "/work/example" };
  const allLines = () => db.query<{ n: number }, []>("SELECT count(*) AS n FROM synced_session_entry").get()!.n;
  const allBytes = () => db.query<{ n: number }, []>("SELECT coalesce(sum(bytes),0) AS n FROM synced_session_entry").get()!.n;
  /** Runs `step` until it reports nothing left and returns how many lines each run deleted. */
  const drain = (step: () => boolean): number[] => {
    const deleted: number[] = [];
    for (let guard = 0; guard < 100; guard += 1) {
      const before = allLines();
      const more = step();
      deleted.push(before - allLines());
      if (!more) return deleted;
    }
    throw new Error("the purge did not end");
  };

  test("a retention sweep deletes no more lines per transaction than the bound, however long the swept archives are", () => {
    const bounded = sessionSyncRepository(db, { lineDelete: { rows: 5 } });
    const old = "2026-10-01T00:00:00.000Z";
    const ids = [undefined, second, third].map((origin) => created({ now: old, ...(origin ? { origin } : {}) }).id);
    for (const [n, id] of ids.entries()) bounded.append(id, { lines: lines(12), operation: op(n), now: old });
    bounded.settings.updateHub({ retentionDays: 30 });
    const now = new Date("2026-12-01T00:00:00.000Z");
    const perSweep = drain(() => bounded.sweepRetention(now).more);
    const perPurge = drain(() => bounded.purgeLines());
    expect(Math.max(...perSweep, ...perPurge)).toBeLessThanOrEqual(5);
    expect(perSweep.length).toBeGreaterThan(1);
    expect(allLines()).toBe(0);
    expect(bounded.hasPendingPurge()).toBe(false);
    for (const id of ids) expect(bounded.get(id, "project-1")).toMatchObject({ kind: "tombstone", tombstone: { deletedBy: "retention" } });
  });

  test("a delete tombstones at once, deletes up to the bound, and leaves nothing a read returns", () => {
    const bounded = sessionSyncRepository(db, { lineDelete: { rows: 5 } });
    const s = created();
    bounded.append(s.id, { lines: lines(12), context: { contextVersion: 1, lines: lines(1) }, operation: op(1), now: T1 });
    expect(bounded.tombstone(s.id, "owner", T1)).toMatchObject({ deleted: true });
    expect(entryCount(s.id)).toBe(7);
    expect(bounded.hasPendingPurge()).toBe(true);
    expect(readArchive(bounded, s.id)).toBeUndefined();
    expect(readContext(bounded, s.id)).toBeUndefined();
    expect(() => bounded.append(s.id, { lines: lines(1), operation: op(2), now: T1 })).toThrow(expect.objectContaining({ kind: "tombstoned" }));
    expect(drain(() => bounded.purgeLines())).toEqual([5, 2]);
    expect(bounded.hasPendingPurge()).toBe(false);
  });

  test("a replace serves only the new generation while the old one is deleted in bounded steps", () => {
    const bounded = sessionSyncRepository(db, { lineDelete: { rows: 5 } });
    const s = created();
    bounded.append(s.id, { lines: lines(12), operation: op(1), now: T1 });
    const replacement = lines(3).map((line) => ({ ...line, text: "rewritten" }));
    const replace = (n: number, all: SessionLine[], version: number) => bounded.replace(s.id, { lines: all, context: { contextVersion: version, lines: [] }, meta: meta(), operation: op(n), now: T1 });
    expect(replace(2, replacement, 1)).toMatchObject({ generation: 1, nextSeq: 3 });
    expect(db.query("SELECT generation, count(*) AS n FROM synced_session_entry WHERE sessionId=? GROUP BY generation ORDER BY generation").all(s.id)).toEqual([{ generation: 0, n: 7 }, { generation: 1, n: 3 }]);
    expect(readArchive(bounded, s.id)!.lines.map((entry) => entry.line)).toEqual(replacement);
    // A second replace before the purge ran leaves both old generations to it, and appends go on meanwhile.
    expect(replace(3, lines(2), 2)).toMatchObject({ generation: 2, nextSeq: 2 });
    expect(bounded.append(s.id, { lines: lines(1, 2), operation: op(4), now: T1 })).toMatchObject({ nextSeq: 3 });
    expect(Math.max(...drain(() => bounded.purgeLines()))).toBeLessThanOrEqual(5);
    expect(db.query("SELECT generation, seq FROM synced_session_entry WHERE sessionId=? ORDER BY seq").all(s.id)).toEqual([0, 1, 2].map((seq) => ({ generation: 2, seq })));
    expect(readArchive(bounded, s.id)!.lines.map((entry) => entry.line)).toEqual([...lines(2), ...lines(1, 2)]);
    expect(bounded.hasPendingPurge()).toBe(false);
  });

  test("the bound also counts bytes, and one line is always deleted", () => {
    const big = Array.from({ length: 6 }, (_, i) => ({ type: "message", index: i, text: "x".repeat(1000) }));
    const size = Buffer.byteLength(JSON.stringify(big[0]), "utf8");
    const bounded = sessionSyncRepository(db, { lineDelete: { bytes: size * 2 + 10 } });
    const s = created();
    bounded.append(s.id, { lines: big, operation: op(1), now: T1 });
    const before = allBytes();
    bounded.tombstone(s.id, "owner", T1);
    expect(before - allBytes()).toBe(size * 2);
    expect(drain(() => bounded.purgeLines())).toEqual([2, 2]);
    const tiny = sessionSyncRepository(db, { lineDelete: { bytes: 1 } });
    const t = created({ origin: second });
    tiny.append(t.id, { lines: big.slice(0, 2), operation: op(2), now: T1 });
    tiny.tombstone(t.id, "owner", T1);
    expect(entryCount(t.id)).toBe(1);
    expect(drain(() => tiny.purgeLines())).toEqual([1]);
  });

  test("a project purge deletes up to the bound and leaves the rest to the purge, with the sessions gone at once", () => {
    const bounded = sessionSyncRepository(db, { lineDelete: { rows: 5 } });
    const a = created();
    const b = created({ origin: second });
    const kept = created({ projectId: "project-2" });
    bounded.append(a.id, { lines: lines(4), operation: op(1), now: T1 });
    bounded.append(b.id, { lines: lines(4), operation: op(2), now: T1 });
    bounded.append(kept.id, { lines: lines(2), operation: op(3), now: T1 });
    bounded.purgeProject("project-1");
    expect(bounded.get(a.id, "project-1")).toBeUndefined();
    expect(allLines()).toBe(3 + 2);
    expect(drain(() => bounded.purgeLines())).toEqual([3]);
    expect(entryCount(kept.id)).toBe(2);
  });

  test("an append checks the end of the archive with one index lookup and still refuses an archive that lost its tail", () => {
    const s = created();
    repo.append(s.id, { lines: lines(3), operation: op(1), now: T1 });
    const { repository, executed } = spiedRepository();
    executed.length = 0;
    repository.append(s.id, { lines: lines(1, 3), operation: op(2), now: T1 });
    expect(executed.filter((statement) => /count\(/i.test(statement.sql))).toEqual([]);
    db.query("DELETE FROM synced_session_entry WHERE sessionId=? AND seq=3").run(s.id);
    expect(() => repo.append(s.id, { lines: [], operation: op(3), now: T1 })).toThrow(expect.objectContaining({ kind: "invariant" }));
  });
});

describe("project purge", () => {
  test("removes tombstones and the project setting of a deleted project and nothing of another", () => {
    const gone = created();
    const kept = created({ projectId: "project-2" });
    repo.tombstone(gone.id, "owner", T1);
    repo.settings.setProject("project-1", false);
    repo.settings.setProject("project-2", false);
    repo.purgeProject("project-1");
    expect(repo.get(gone.id, "project-1")).toBeUndefined();
    expect(repo.settings.project("project-1")).toEqual({ enabled: true });
    expect(repo.settings.project("project-2")).toEqual({ enabled: false });
    expect(repo.get(kept.id, "project-2")).toMatchObject({ kind: "session" });
    expect(db.query("SELECT count(*) AS n FROM synced_session WHERE projectId='project-1'").get()).toEqual({ n: 0 });
  });

  // A full scan by what it lacks, an index: `SCAN <table>` and the older `SCAN TABLE <table>` both match.
  const scans = (statement: Executed): string[] => planOf(statement).split("\n").filter((detail) => detail.startsWith("SCAN") && !detail.includes("USING"));

  test("every statement of a purge is answered from an index, whatever else the Hub stores", () => {
    const gone = created();
    repo.append(gone.id, { lines: lines(3), context: { contextVersion: 1, lines: lines(1) }, operation: op(1), now: T1 });
    const kept = created({ projectId: "project-2", origin: { installationId: "install-1", localSessionId: "local-2", machineLabel: "laptop", projectPath: "/work/example" } });
    repo.append(kept.id, { lines: lines(2), operation: op(2), now: T1 });
    const { repository, executed } = spiedRepository();
    executed.length = 0;
    repository.purgeProject("project-1");
    expect(executed.length).toBeGreaterThan(0);
    for (const statement of executed) expect([statement.sql, scans(statement)]).toEqual([statement.sql, []]);
    expect(entryCount(gone.id)).toBe(0);
    expect(entryCount(kept.id)).toBe(2);
    expect(db.query("SELECT count(*) AS n FROM synced_session_operation WHERE sessionId=?").get(gone.id)).toEqual({ n: 0 });
  });

  test("a project that never held a session costs no work on the line, context or receipt tables", () => {
    created({ projectId: "project-2" });
    const { repository, executed } = spiedRepository();
    executed.length = 0;
    repository.settings.setProject("project-1", false);
    repository.purgeProject("project-1");
    expect(executed.filter((statement) => /synced_session_(entry|context|operation)/.test(statement.sql))).toEqual([]);
    expect(repository.settings.project("project-1")).toEqual({ enabled: true });
  });
});

describe("through the Hub store", () => {
  test("deleting an empty project removes its tombstones and its sync setting", () => {
    const dir = mkdtempSync(join(tmpdir(), "session-sync-purge-"));
    const store = openHubStore(dir);
    try {
      const outcome = store.sessionSync.createOrGet(create());
      if (outcome.kind !== "created") throw new Error("expected created");
      store.sessionSync.tombstone(outcome.session.id, "owner", T1);
      store.sessionSync.settings.setProject("project-1", false);
      store.removeEmptyProject(store.load(), "project-1");
      expect(store.sessionSync.get(outcome.session.id, "project-1")).toBeUndefined();
      expect(store.sessionSync.settings.project("project-1").enabled).toBe(true);
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("through the Hub store (flows)", () => {
  test("flow 565: a closed flow, like a done one, is not an open flow that blocks deleting the project", () => {
    const dir = mkdtempSync(join(tmpdir(), "session-sync-flows-"));
    const store = openHubStore(dir);
    try {
      const blockers = (status: HubFlow["status"]) =>
        store.projectDeletionBlockers({ ...store.load(), flows: [{ id: "flow-1", projectId: "project-1", status } as HubFlow] }, "project-1");
      expect(blockers("in-progress")).toEqual(["open-flows"]);
      expect(blockers("done")).toEqual(["retained-history"]);
      expect(blockers("closed")).toEqual(["retained-history"]);
    } finally { store.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("through the Hub store (retained history)", () => {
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
