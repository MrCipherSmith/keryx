import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Principal } from "../contracts";
import { HubFailure } from "../domain";
import { createMutationQueue } from "../mutation-queue";
import { openHubStore, type HubStore } from "../store";
import { DEFAULT_SESSION_SYNC_LIMITS, type CreateSyncedSessionRequest, type SyncedSessionMeta } from "./contract";
import { createSessionSyncHttp } from "./http";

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
  expect(store.sessionSync.listByProject("project-1").sessions).toEqual([]);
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
  for (const id of ids) expect(store.sessionSync.get(id)).toMatchObject({ kind: "tombstone", tombstone: { deletedBy: "retention" } });
});

/** Five sessions past a 30 day retention, and a module on the real mutation queue whose batches are recorded in `order`. */
function sweepOnRealQueue(options: { stopped?: () => boolean; afterBatch?: (batch: number) => void } = {}) {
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
      sessionSync: store.sessionSync,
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
