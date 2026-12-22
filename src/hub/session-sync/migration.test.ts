import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openHubStore } from "../store";
import { PRE_SESSION_SYNC_DATA, PRE_SESSION_SYNC_SCHEMA, type FrozenValue } from "../fixtures/pre-session-sync.test-support";

const NEW_TABLES = ["hub_personal_token", "hub_push_key", "hub_push_subscription", "synced_session", "synced_session_context", "synced_session_entry", "synced_session_operation", "synced_session_purge", "synced_session_setting"];

type Snapshot = { master: { type: string; name: string; sql: string | null }[]; rows: Record<string, unknown[][]> };

let dir: string;
let path: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "session-sync-migration-")); path = join(dir, "hub.sqlite"); buildFromDump(path); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const decode = (value: FrozenValue): unknown => (value !== null && typeof value === "object" ? Buffer.from(value.$blob, "hex") : value);
const normalize = (value: unknown): unknown => (value instanceof Uint8Array ? { $blob: Buffer.from(value).toString("hex") } : value);

/** Rebuilds the database exactly as the frozen dump recorded it: its schema statements, then every row. */
function buildFromDump(file: string): void {
  const db = new Database(file, { create: true });
  try {
    for (const entry of PRE_SESSION_SYNC_SCHEMA) db.exec(entry.sql);
    for (const [name, table] of Object.entries(PRE_SESSION_SYNC_DATA)) {
      const insert = db.query(`INSERT INTO "${name}"(${table.columns.map((column) => `"${column}"`).join(",")}) VALUES (${table.columns.map(() => "?").join(",")})`);
      for (const row of table.rows) insert.run(...(row.map(decode) as never[]));
    }
  } finally { db.close(); }
}

/** Every schema entry and every row of every table, read with a plain connection. */
function snapshot(file: string): Snapshot {
  const db = new Database(file, { readonly: true });
  try {
    const master = db.query<{ type: string; name: string; sql: string | null }, []>("SELECT type, name, sql FROM sqlite_master ORDER BY type, name").all();
    const rows: Record<string, unknown[][]> = {};
    for (const { name } of db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()) {
      rows[name] = db.query(`SELECT * FROM "${name}" ORDER BY rowid`).values().map((row) => (row as unknown[]).map(normalize));
    }
    return { master, rows };
  } finally { db.close(); }
}

const openAndClose = (): void => { openHubStore(dir).close(); };

test("the fixture rebuilds into a database that holds data", () => {
  const before = snapshot(path);
  expect(Object.keys(before.rows).sort()).toEqual(Object.keys(PRE_SESSION_SYNC_DATA).sort());
  expect(before.rows.hub_legacy_records!.length).toBeGreaterThan(0);
  for (const table of NEW_TABLES) expect(before.rows[table]).toBeUndefined();
});

test("opening leaves every pre-existing table, index and row byte-identical and adds only the new tables", () => {
  const before = snapshot(path);
  openAndClose();
  const after = snapshot(path);

  const preExisting = new Map(before.master.map((entry) => [`${entry.type}:${entry.name}`, entry.sql]));
  for (const [key, sql] of preExisting) {
    const now = after.master.find((entry) => `${entry.type}:${entry.name}` === key);
    expect(now?.sql, key).toBe(sql);
  }
  for (const [table, rows] of Object.entries(before.rows)) expect(after.rows[table], table).toEqual(rows);

  const added = after.master.filter((entry) => !preExisting.has(`${entry.type}:${entry.name}`));
  const addedTables = added.filter((entry) => entry.type === "table").map((entry) => entry.name).sort();
  expect(addedTables).toEqual(NEW_TABLES);
  expect(added.every((entry) => entry.type === "table" || entry.type === "index")).toBe(true);
  for (const table of NEW_TABLES) expect(after.rows[table], table).toEqual([]);
});

test("the schema marker is unchanged", () => {
  const before = snapshot(path);
  openAndClose();
  const after = snapshot(path);
  expect(after.rows.remote_schema_version).toEqual(before.rows.remote_schema_version);
  expect(after.rows.remote_schema_version).toEqual([[5]]);
});

test("a second open and close changes nothing at all", () => {
  openAndClose();
  const afterFirst = snapshot(path);
  openAndClose();
  expect(snapshot(path)).toEqual(afterFirst);
});

test("the data is still served after the migration", () => {
  const store = openHubStore(dir);
  try {
    const state = store.load();
    expect(state.projects.map((project) => project.name)).toEqual(["Example project"]);
    expect(state.documents.map((document) => document.path)).toEqual(["wiki/architecture.md"]);
    expect(store.preferences.read(Object.keys(state.sessions).length ? Object.values(state.sessions)[0]!.principal.id : "")).toEqual({ theme: "dark", language: "en" });
  } finally { store.close(); }
});
