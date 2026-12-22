import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Principal } from "../contracts";
import { HubFailure } from "../domain";
import { createMutationQueue } from "../mutation-queue";
import { openHubStore, type HubStore } from "../store";
import { DEFAULT_SESSION_SYNC_LIMITS, EMPTY_ARCHIVE_DIGEST, type ArchiveResponse, type CreateSyncedSessionRequest, type CreateSyncedSessionResponse, type SyncedSessionMeta } from "./contract";
import { PREPARE_BATCH_BYTES, PREPARE_BATCH_LINES, createSessionSyncHttp, prepareLines } from "./http";
import { ANY_PROJECT, sessionSyncRepository } from "./storage";

/**
 * The route module with the mutation queue and the project registry under the
 * test's control: what happens to a request that waited in the queue while the
 * world changed, and how the retention sweep takes its turns.
 */

const actor: Principal = { id: "person-1", kind: "human", role: "operator", email: "person@example.com", issuer: "https://issuer.example", subject: "person-1" };
const identity = { actor, cookie: false };
const meta: SyncedSessionMeta = {
  title: "queued", provider: "fake", model: "fake-model", createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:00:00.000Z",
  messageCounts: {}, compactionCount: 0, git: { remote: "", branch: "main", head: "a".repeat(40), dirty: false },
};
const createBody: CreateSyncedSessionRequest = { installationId: "install-1", localSessionId: "local-1", machineLabel: "laptop", projectPath: "/work/repo", meta };

let directory: string;
let store: HubStore;
let projects: Set<string>;
let turns: number;
let release: () => void;
let gate: Promise<void>;
let entered: () => void;
let inQueue: Promise<void>;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "session-sync-queue-"));
  store = openHubStore(directory);
  projects = new Set(["project-1"]);
  turns = 0;
  gate = new Promise<void>((resolve) => { release = resolve; });
  inQueue = new Promise<void>((resolve) => { entered = resolve; });
});
afterEach(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });

function module(options: { gated: boolean; sweepBatchSize?: number }) {
  return createSessionSyncHttp({
    store: { sessionSync: store.sessionSync, workTransaction: store.workTransaction, project: (id) => (projects.has(id) ? { id } : undefined) },
    authenticate: async () => identity,
    checkOrigin: () => undefined,
    serialized: async (action) => { turns += 1; entered(); if (options.gated) await gate; return action(); },
    now: () => Date.parse("2026-12-06T12:00:00.000Z"),
    respond: (value, status = 200) => Response.json(value, { status }),
    limits: DEFAULT_SESSION_SYNC_LIMITS,
    ...(options.sweepBatchSize === undefined ? {} : { sweepBatchSize: options.sweepBatchSize }),
  });
}

/** Resolves when the request reached the queue; a request answered before it did is a failure that says what it was answered with. */
const reachedQueue = (answered: Promise<unknown>): Promise<void> =>
  Promise.race([inQueue, answered.then((value) => { throw new Error(`answered before the queue: ${String(value)}`); })]);

const post = (path: string, body: unknown) => new Request(`https://hub.example/hub/v1${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("a synced-session create that waited in the queue is refused when its project was deleted meanwhile", async () => {
  const http = module({ gated: true });
  const pending = http.handle(post("/projects/project-1/synced-sessions", createBody), ["projects", "project-1", "synced-sessions"], identity);
  const outcome = pending.then(() => "answered" as const, (error: unknown) => error);
  await reachedQueue(outcome);
  projects.delete("project-1");
  release();
  const error = await outcome;
  expect(error).toBeInstanceOf(HubFailure);
  expect((error as HubFailure).status).toBe(404);
  expect(store.sessionSync.listByProject("project-1", "all-sessions").sessions).toEqual([]);
});

test("a project settings write that waited in the queue is refused when its project was deleted meanwhile", async () => {
  const http = module({ gated: true });
  const pending = http.handle(post("/projects/project-1/session-sync/settings", { enabled: false }), ["projects", "project-1", "session-sync", "settings"], identity);
  const outcome = pending.then(() => "answered" as const, (error: unknown) => error);
  await reachedQueue(outcome);
  projects.delete("project-1");
  release();
  const error = await outcome;
  expect(error).toBeInstanceOf(HubFailure);
  expect((error as HubFailure).status).toBe(404);
  expect(store.sessionSync.settings.project("project-1")).toEqual({ enabled: true });
});

test("the same create is accepted when the project is still there", async () => {
  const http = module({ gated: true });
  const pending = http.handle(post("/projects/project-1/synced-sessions", createBody), ["projects", "project-1", "synced-sessions"], identity);
  await reachedQueue(pending);
  release();
  expect((await pending)!.status).toBe(201);
});

test("the retention sweep takes one queue turn per batch and tombstones everything past the retention", async () => {
  const ids = [0, 1, 2, 3, 4].map((n) => {
    const outcome = store.sessionSync.createOrGet({
      projectId: "project-1", owner: { id: actor.id, label: "person" }, visibility: "private", now: "2026-10-01T00:00:00.000Z", meta,
      origin: { installationId: "install-1", localSessionId: `local-${n}`, machineLabel: "laptop", projectPath: "/work/repo" },
    });
    if (outcome.kind !== "created") throw new Error("expected created");
    return outcome.session.id;
  });
  store.sessionSync.settings.updateHub({ retentionDays: 30 });
  const http = module({ gated: false, sweepBatchSize: 2 });
  expect(await http.sweepRetention(new Date("2026-12-06T12:00:00.000Z"))).toBe(5);
  expect(turns).toBe(3);
  for (const id of ids) expect(store.sessionSync.get(id, ANY_PROJECT)).toMatchObject({ kind: "tombstone", tombstone: { deletedBy: "retention" } });
});

/** Five sessions past a 30 day retention, and a module on the real mutation queue whose batches are recorded in `order`. */
function sweepOnRealQueue(options: { stopped?: () => boolean; afterBatch?: (batch: number) => void; sessionSync?: typeof store.sessionSync } = {}) {
  for (const n of [0, 1, 2, 3, 4]) {
    store.sessionSync.createOrGet({
      projectId: "project-1", owner: { id: actor.id, label: "person" }, visibility: "private", now: "2026-10-01T00:00:00.000Z", meta,
      origin: { installationId: "install-1", localSessionId: `local-${n}`, machineLabel: "laptop", projectPath: "/work/repo" },
    });
  }
  store.sessionSync.settings.updateHub({ retentionDays: 30 });
  const queue = createMutationQueue();
  const order: string[] = [];
  let batches = 0;
  const http = createSessionSyncHttp({
    store: {
      sessionSync: options.sessionSync ?? store.sessionSync,
      workTransaction: (action) => { batches += 1; order.push("batch"); const result = store.workTransaction(action); options.afterBatch?.(batches); return result; },
      project: (id) => (projects.has(id) ? { id } : undefined),
    },
    authenticate: async () => identity,
    checkOrigin: () => undefined,
    serialized: queue.serialized,
    now: () => Date.parse("2026-12-06T12:00:00.000Z"),
    respond: (value, status = 200) => Response.json(value, { status }),
    limits: DEFAULT_SESSION_SYNC_LIMITS,
    sweepBatchSize: 2,
    ...(options.stopped === undefined ? {} : { stopped: options.stopped }),
  });
  return { http, queue, order, batches: () => batches };
}

const SWEEP_AT = new Date("2026-12-06T12:00:00.000Z");

test("a request that arrives while a sweep is running is served between two of its batches", async () => {
  const { http, queue, order } = sweepOnRealQueue();
  setTimeout(() => { void queue.serialized(async () => { order.push("request"); }); }, 0);
  expect(await http.sweepRetention(SWEEP_AT)).toBe(5);
  await queue.settle();
  expect(order.filter((entry) => entry === "batch")).toHaveLength(3);
  expect(order.indexOf("request")).toBeGreaterThan(0);
  expect(order.indexOf("request")).toBeLessThan(order.lastIndexOf("batch"));
});

test("a sweep stops without another batch once the Hub says it is stopping", async () => {
  let stopping = false;
  const { http, order } = sweepOnRealQueue({ stopped: () => stopping, afterBatch: () => { stopping = true; } });
  expect(await http.sweepRetention(SWEEP_AT)).toBe(2);
  expect(order).toEqual(["batch"]);
});

test("a sweep caught between two batches by a stopping Hub does not read the store again", async () => {
  // Stopping closes the store synchronously, so any read after it throws; the repository below stands in for that.
  let stopping = false;
  const closed = { ...store.sessionSync, hasPendingPurge: () => { if (stopping) throw new Error("Database has closed"); return store.sessionSync.hasPendingPurge(); } };
  const { http, order } = sweepOnRealQueue({ stopped: () => stopping, afterBatch: () => { stopping = true; }, sessionSync: closed });
  expect(await http.sweepRetention(SWEEP_AT)).toBe(2);
  expect(order).toEqual(["batch"]);
});

test("a sweep whose queue closes between two batches ends with what it did instead of failing", async () => {
  const holder: { queue?: { close: () => void } } = {};
  const { http, queue, order } = sweepOnRealQueue({ afterBatch: () => holder.queue?.close() });
  holder.queue = queue;
  expect(await http.sweepRetention(SWEEP_AT)).toBe(2);
  expect(order).toEqual(["batch"]);
});

test("a batch size below one still ends the startup sweep", () => {
  for (const n of [0, 1, 2]) {
    store.sessionSync.createOrGet({
      projectId: "project-1", owner: { id: actor.id, label: "person" }, visibility: "private", now: "2026-10-01T00:00:00.000Z", meta,
      origin: { installationId: "install-1", localSessionId: `local-${n}`, machineLabel: "laptop", projectPath: "/work/repo" },
    });
  }
  store.sessionSync.settings.updateHub({ retentionDays: 30 });
  expect(module({ gated: false, sweepBatchSize: 0 }).sweepRetentionAtStart(SWEEP_AT)).toBe(3);
});

test("the startup sweep drains every batch without the queue", () => {
  for (const n of [0, 1, 2]) {
    store.sessionSync.createOrGet({
      projectId: "project-1", owner: { id: actor.id, label: "person" }, visibility: "private", now: "2026-10-01T00:00:00.000Z", meta,
      origin: { installationId: "install-1", localSessionId: `local-${n}`, machineLabel: "laptop", projectPath: "/work/repo" },
    });
  }
  store.sessionSync.settings.updateHub({ retentionDays: 30 });
  expect(module({ gated: false, sweepBatchSize: 1 }).sweepRetentionAtStart(new Date("2026-12-06T12:00:00.000Z"))).toBe(3);
  expect(turns).toBe(0);
  expect(store.sessionSync.hasLiveSession("project-1")).toBe(false);
});

test("a sweep that was waiting in the queue when the Hub began to stop touches no storage", async () => {
  let stopping = false;
  for (const n of [0, 1]) {
    store.sessionSync.createOrGet({
      projectId: "project-1", owner: { id: actor.id, label: "person" }, visibility: "private", now: "2026-10-01T00:00:00.000Z", meta,
      origin: { installationId: "install-1", localSessionId: `local-${n}`, machineLabel: "laptop", projectPath: "/work/repo" },
    });
  }
  store.sessionSync.settings.updateHub({ retentionDays: 30 });
  let batches = 0;
  const http = createSessionSyncHttp({
    store: { sessionSync: store.sessionSync, workTransaction: (action) => { batches += 1; return store.workTransaction(action); }, project: (id) => (projects.has(id) ? { id } : undefined) },
    authenticate: async () => identity,
    checkOrigin: () => undefined,
    serialized: async (action) => { entered(); await gate; return action(); },
    now: () => Date.parse("2026-12-06T12:00:00.000Z"),
    respond: (value, status = 200) => Response.json(value, { status }),
    limits: DEFAULT_SESSION_SYNC_LIMITS,
    stopped: () => stopping,
  });
  const sweeping = http.sweepRetention(SWEEP_AT);
  await inQueue;
  stopping = true;
  release();
  expect(await sweeping).toBe(0);
  expect(batches).toBe(0);
  expect(store.sessionSync.hasLiveSession("project-1")).toBe(true);
});

// -- the per-line pass of an upload ------------------------------------------

test("the per-line pass returns to the event loop between batches bounded by lines and by bytes", async () => {
  const sizes: number[] = [];
  let since = 0;
  const pause = async () => { sizes.push(since); since = 0; };
  // A line is counted when the pass serialises it: `toJSON` is not enumerable, so no check of the line sees it.
  const counted = (lines: readonly Record<string, unknown>[]): unknown[] =>
    lines.map((line) => Object.defineProperty({ ...line }, "toJSON", { enumerable: false, value: () => { since += 1; return line; } }));
  const small = Array.from({ length: PREPARE_BATCH_LINES * 2 + 10 }, (_, index) => ({ type: "message", index }));
  const prepared = await prepareLines(counted(small), "lines", pause);
  expect(prepared.lines).toHaveLength(small.length);
  expect(prepared.violation).toBeUndefined();
  expect(sizes).toEqual([PREPARE_BATCH_LINES, PREPARE_BATCH_LINES]);

  sizes.length = 0;
  since = 0;
  const big = Array.from({ length: 9 }, (_, index) => ({ type: "message", index, text: "x".repeat(PREPARE_BATCH_BYTES / 2) }));
  await prepareLines(counted(big), "lines", pause);
  // Two lines pass the byte bound, so a pause comes before every third line.
  expect(sizes).toEqual([2, 2, 2, 2]);
});

test("the per-line pass names the first line that cannot be stored and refuses a line nested too deep at once", async () => {
  const pause = async () => undefined;
  const mixed = [{ ok: 1 }, "text", { reasoning: "kept" }];
  expect((await prepareLines(mixed, "context.lines", pause)).violation).toBe("context.lines[1] must be a JSON object");
  expect((await prepareLines([{ ok: 1 }, { spillPath: "/tmp/x" }], "lines", pause)).violation).toBe("lines[1] carries the spillPath field, which must be removed before upload");
  let deep: unknown = {};
  for (let depth = 0; depth < 5000; depth += 1) deep = { deep };
  const refused = await prepareLines([{ ok: 1 }, deep], "lines", pause).then(() => undefined, (error: unknown) => error);
  expect(refused).toBeInstanceOf(HubFailure);
  expect((refused as HubFailure).code).toBe("invalid-request");
});

/** A module over an in-memory repository whose line-delete bound is five lines, with every queue turn and transaction recorded. */
function boundedModule(options: { maxOwnerSessions?: number; pause?: () => Promise<void> } = {}) {
  const db = new Database(":memory:");
  const repository = sessionSyncRepository(db, { lineDelete: { rows: 5 } });
  const lines = () => db.query<{ n: number }, []>("SELECT count(*) AS n FROM synced_session_entry").get()!.n;
  const deletedPerTransaction: number[] = [];
  const queue = createMutationQueue();
  const http = createSessionSyncHttp({
    store: {
      sessionSync: repository,
      workTransaction: (action) => { const before = lines(); const result = db.transaction(action)(); deletedPerTransaction.push(Math.max(0, before - lines())); return result; },
      project: (id) => (projects.has(id) ? { id } : undefined),
    },
    authenticate: async () => identity,
    checkOrigin: () => undefined,
    serialized: queue.serialized,
    now: () => Date.parse("2026-12-06T12:00:00.000Z"),
    respond: (value, status = 200) => Response.json(value, { status }),
    limits: DEFAULT_SESSION_SYNC_LIMITS,
    ...(options.maxOwnerSessions === undefined ? {} : { maxOwnerSessions: options.maxOwnerSessions }),
    ...(options.pause === undefined ? {} : { pause: options.pause }),
  });
  const seeded = (n: number, at: string, lineCount: number): string => {
    const outcome = repository.createOrGet({
      projectId: "project-1", owner: { id: actor.id, label: "person" }, visibility: "private", now: at, meta,
      origin: { installationId: "install-1", localSessionId: `local-${n}`, machineLabel: "laptop", projectPath: "/work/repo" },
    });
    if (outcome.kind !== "created") throw new Error("expected created");
    repository.append(outcome.session.id, { lines: Array.from({ length: lineCount }, (_, index) => ({ type: "message", index })), operation: { operationId: `seed-${n}`, requestDigest: "seed" }, now: at });
    return outcome.session.id;
  };
  /** Resolves once no line waits to be purged and the queue is idle. */
  const purged = async (): Promise<void> => {
    for (let guard = 0; guard < 200; guard += 1) {
      await queue.settle();
      if (!repository.hasPendingPurge()) return;
      await new Promise<void>((resolve) => { setImmediate(resolve); });
    }
    throw new Error("the purge did not end");
  };
  return { http, db, repository, queue, lines, deletedPerTransaction, seeded, purged, close: () => db.close() };
}

test("a retention sweep through the route module deletes at most the bound per transaction and ends with no line left", async () => {
  const world = boundedModule();
  try {
    for (const n of [0, 1, 2]) world.seeded(n, "2026-10-01T00:00:00.000Z", 12);
    world.repository.settings.updateHub({ retentionDays: 30 });
    expect(await world.http.sweepRetention(SWEEP_AT)).toBe(3);
    expect(world.lines()).toBe(0);
    expect(world.repository.hasPendingPurge()).toBe(false);
    expect(Math.max(...world.deletedPerTransaction)).toBeLessThanOrEqual(5);
    expect(world.deletedPerTransaction.reduce((sum, n) => sum + n, 0)).toBe(36);
    expect(world.deletedPerTransaction.length).toBeGreaterThanOrEqual(8);
  } finally { world.close(); }
});

test("an owner delete answers after one bounded transaction and the rest of the lines is purged in further queue turns", async () => {
  const world = boundedModule();
  try {
    const id = world.seeded(0, "2026-12-06T10:00:00.000Z", 12);
    const answered = await world.http.handle(new Request(`https://hub.example/hub/v1/projects/project-1/synced-sessions/${id}`, { method: "DELETE" }), ["projects", "project-1", "synced-sessions", id], identity);
    expect(answered!.status).toBe(200);
    expect(await answered!.json()).toMatchObject({ tombstone: { id, deleted: true } });
    expect(world.repository.get(id, "project-1")).toMatchObject({ kind: "tombstone" });
    await world.purged();
    expect(world.lines()).toBe(0);
    expect(world.deletedPerTransaction).toEqual([5, 5, 2]);
  } finally { world.close(); }
});

test("the startup sweep tombstones at once and leaves the lines past the bound to queue turns after it", async () => {
  const world = boundedModule();
  try {
    for (const n of [0, 1]) world.seeded(n, "2026-10-01T00:00:00.000Z", 12);
    world.repository.settings.updateHub({ retentionDays: 30 });
    expect(world.http.sweepRetentionAtStart(SWEEP_AT)).toBe(2);
    expect(world.repository.hasLiveSession("project-1")).toBe(false);
    expect(world.lines()).toBeGreaterThan(0);
    await world.purged();
    expect(world.lines()).toBe(0);
    expect(Math.max(...world.deletedPerTransaction)).toBeLessThanOrEqual(5);
  } finally { world.close(); }
});

const sessionsPath = ["projects", "project-1", "synced-sessions"];
const createRequest = (localSessionId: string) => post("/projects/project-1/synced-sessions", { ...createBody, localSessionId });

test("an upload of many lines pauses between its batches, stores every line and serves the page back as it was sent", async () => {
  let pauses = 0;
  const world = boundedModule({ pause: async () => { pauses += 1; } });
  try {
    const created = (await (await world.http.handle(createRequest("local-1"), sessionsPath, identity))!.json()) as CreateSyncedSessionResponse;
    const id = created.session.id;
    const sent = Array.from({ length: PREPARE_BATCH_LINES * 3 }, (_, index) => ({ type: "message", index, text: `héllo "${index}" ✓` }));
    const append = { operationId: "op-1", installationId: "install-1", expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_ARCHIVE_DIGEST, lines: sent, context: { contextVersion: 1, lines: sent.slice(0, 3) } };
    const answered = await world.http.handle(post(`/projects/project-1/synced-sessions/${id}/append`, append), [...sessionsPath, id, "append"], identity);
    expect(answered!.status).toBe(200);
    expect(pauses).toBe(2);
    const get = (tail: string) => world.http.handle(new Request(`https://hub.example/hub/v1/projects/project-1/synced-sessions/${id}/${tail}`), [...sessionsPath, id, tail.split("?")[0]!], identity);
    const page = await get("archive?limit=2000");
    expect(page!.headers.get("content-type")).toContain("application/json");
    const archive = (await page!.json()) as ArchiveResponse;
    expect(archive).toMatchObject({ generation: 0, fromSeq: 0, nextSeq: sent.length, hasMore: false });
    expect(archive.lines.map((entry) => entry.line)).toEqual(sent);
    expect(await (await get("context"))!.json()).toMatchObject({ generation: 0, contextVersion: 1, lines: sent.slice(0, 3) });
  } finally { world.close(); }
});

test("a person at the session bound is refused a further session, tombstones included, and still gets an existing one back", async () => {
  const world = boundedModule({ maxOwnerSessions: 2 });
  try {
    const create = (localSessionId: string) => world.http.handle(createRequest(localSessionId), sessionsPath, identity);
    const first = (await (await create("local-1"))!.json()) as CreateSyncedSessionResponse;
    expect((await create("local-2"))!.status).toBe(201);
    const refused = await create("local-3").then(() => undefined, (error: unknown) => error);
    expect(refused).toBeInstanceOf(HubFailure);
    expect([(refused as HubFailure).status, (refused as HubFailure).code]).toEqual([413, "quota-exceeded"]);
    expect(world.repository.ownerSessionCount(actor.id, 10)).toBe(2);
    // The same origin again is an existing session, not a further one.
    expect((await create("local-1"))!.status).toBe(200);
    // A deleted session keeps its row, so it keeps its place.
    world.repository.tombstone(first.session.id, "owner", "2026-12-06T12:00:00.000Z");
    expect(await create("local-3").then(() => undefined, (error: unknown) => (error as HubFailure).code)).toBe("quota-exceeded");
    expect((await create("local-1"))!.status).toBe(410);
  } finally { world.close(); }
});
