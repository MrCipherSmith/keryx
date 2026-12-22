import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  DEFAULT_MAX_OWNER_BYTES, EMPTY_ARCHIVE_DIGEST, EMPTY_CONTEXT_DIGEST, LINE_MAX_DEPTH, SESSION_LIST_DEFAULT_LIMIT, SESSION_LIST_MAX_LIMIT, contextDigest, extendPrefixDigest, hubSessionSyncSettingsPath, projectSessionSyncSettingsPath, syncedSessionAppendPath, syncedSessionArchivePath,
  syncedSessionContextPath, syncedSessionPath, syncedSessionReplacePath, syncedSessionsListPath, syncedSessionsPath, syncedSessionVisibilityPath,
  type AppendRequest, type ArchiveResponse, type ContextRequest, type ContextResponse, type CreateSyncedSessionRequest, type HubSessionSyncSettings, type ProjectSessionSyncSettings,
  type ReplaceRequest, type SessionLine, type SessionTombstone, type SyncCounters, type SyncedSession, type SyncedSessionMeta, type SyncLimitDetail, type SyncReceipt,
} from "./contract";
import { createHubApplication, loadHubConfig, type HubServerConfig } from "../server";
import { bearer, createSyncHarness, type Person, type SyncHarness } from "./hub-harness.test-support";

/**
 * The synced-session protocol through the real application: idempotency,
 * expectations, digests, replace, context, paging, limits, deletion and
 * retention, administrator settings and restart persistence. Authorization of
 * every route is pinned by authorization.http.test.ts.
 */

type Body = {
  error?: { code: string; message: string; current?: SyncCounters; limit?: SyncLimitDetail; tombstone?: SessionTombstone };
  session?: SyncedSession;
  sessions?: SyncedSession[];
  created?: boolean;
  receipt?: SyncReceipt;
  tombstone?: SessionTombstone;
};

type Context = {
  h: SyncHarness;
  projectId: string;
  otherProjectId: string;
  ownerPerson: Person;
  owner: Record<string, string>;
  member: Record<string, string>;
  operator: Record<string, string>;
  reviewer: Person;
};

const INSTALLATION = "installation-one";
const meta = (title = "protocol session"): SyncedSessionMeta => ({
  title, provider: "fake", model: "fake-model", createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z",
  messageCounts: { user: 1, assistant: 1 }, compactionCount: 0,
  git: { remote: "https://git.example/team/repo.git", branch: "main", head: "a".repeat(40), dirty: false },
});
const line = (text: string, ts = 1_700_000_000_000): SessionLine => ({ type: "message", role: "user", content: text, ts });
const fold = (lines: readonly SessionLine[], from = EMPTY_ARCHIVE_DIGEST): string => lines.reduce((digest, entry) => extendPrefixDigest(digest, entry), from);
const countersOf = (receipt: SyncReceipt): SyncCounters => ({
  generation: receipt.generation, nextSeq: receipt.nextSeq, prefixDigest: receipt.prefixDigest, contextVersion: receipt.contextVersion, contextDigest: receipt.contextDigest, uploadComplete: receipt.uploadComplete,
});

async function setup(prefix: string, config?: (directory: string) => Partial<HubServerConfig>): Promise<Context> {
  const h = createSyncHarness({
    prefix,
    roles: [{ email: "owner@example.com", role: "operator" }, { email: "member@example.com", role: "operator" }, { email: "reviewer@example.com", role: "reviewer" }],
    ...(config ? { config } : {}),
  });
  const ownerPerson = await h.signIn();
  const memberPerson = await h.signIn({ sub: "person-b", email: "member@example.com" });
  const reviewer = await h.signIn({ sub: "person-r", email: "reviewer@example.com" });
  const project = async (name: string): Promise<string> => {
    const response = await h.call("/hub/v1/projects", "POST", { ...ownerPerson.headers, "Idempotency-Key": randomUUID() }, { name });
    expect(response.status).toBeLessThan(300);
    return ((await response.json()) as { id: string }).id;
  };
  const projectId = await project("Protocol");
  const otherProjectId = await project("Other");
  return {
    h, projectId, otherProjectId, ownerPerson, reviewer,
    owner: bearer((await h.createValue(ownerPerson, { name: "owner" })).value),
    member: bearer((await h.createValue(memberPerson, { name: "member" })).value),
    operator: bearer(h.config.operatorToken),
  };
}

async function parse(response: Response): Promise<{ status: number; body: Body }> {
  return { status: response.status, body: (await response.json()) as Body };
}

/** Drives one synced session as its owner and tracks the counters the way a client would. */
function client(ctx: Context, headers: Record<string, string> = ctx.owner, installationId = INSTALLATION) {
  const { h, projectId } = ctx;
  const state: { id: string; counters: SyncCounters } = { id: "", counters: { generation: 0, nextSeq: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST, contextVersion: 0, contextDigest: EMPTY_CONTEXT_DIGEST, uploadComplete: true } };
  const call = (path: string, method: string, body?: unknown) => h.call(path, method, headers, body);
  const api = {
    state,
    call,
    async create(localSessionId = `local-${randomUUID()}`, extra: Partial<CreateSyncedSessionRequest> = {}) {
      const request: CreateSyncedSessionRequest = { installationId, localSessionId, machineLabel: "laptop", projectPath: "/work/repo", meta: meta(), ...extra };
      const answered = await parse(await call(syncedSessionsPath(projectId), "POST", request));
      if (answered.body.session) { state.id = answered.body.session.id; state.counters = { ...answered.body.session }; }
      return { ...answered, request };
    },
    appendBody(lines: SessionLine[], extra: Partial<AppendRequest> = {}): AppendRequest {
      return {
        operationId: randomUUID(), installationId, expectedGeneration: state.counters.generation, expectedNextSeq: state.counters.nextSeq, expectedPrefixDigest: state.counters.prefixDigest,
        lines, resultPrefixDigest: lines.every((entry) => entry !== null && typeof entry === "object") ? fold(lines, state.counters.prefixDigest) : "", ...extra,
      };
    },
    async sendAppend(body: AppendRequest) {
      const answered = await parse(await call(syncedSessionAppendPath(projectId, state.id), "POST", body));
      if (answered.body.receipt) state.counters = countersOf(answered.body.receipt);
      return answered;
    },
    append(lines: SessionLine[], extra: Partial<AppendRequest> = {}) { return api.sendAppend(api.appendBody(lines, extra)); },
    replaceBody(lines: SessionLine[], extra: Partial<ReplaceRequest> = {}): ReplaceRequest {
      return {
        operationId: randomUUID(), installationId, expectedGeneration: state.counters.generation, lines, resultPrefixDigest: fold(lines),
        context: { contextVersion: state.counters.contextVersion + 1, lines: [line("replaced window")] }, meta: meta("replaced"), ...extra,
      };
    },
    async replace(lines: SessionLine[], extra: Partial<ReplaceRequest> = {}) {
      const answered = await parse(await call(syncedSessionReplacePath(projectId, state.id), "POST", api.replaceBody(lines, extra)));
      if (answered.body.receipt) state.counters = countersOf(answered.body.receipt);
      return answered;
    },
    contextBody(lines: SessionLine[], version = state.counters.contextVersion + 1, extra: Partial<ContextRequest> = {}): ContextRequest {
      return { operationId: randomUUID(), installationId, expectedGeneration: state.counters.generation, context: { contextVersion: version, lines }, ...extra };
    },
    async putContext(body: ContextRequest) {
      const answered = await parse(await call(syncedSessionContextPath(projectId, state.id), "POST", body));
      if (answered.body.receipt) state.counters = countersOf(answered.body.receipt);
      return answered;
    },
    async archive(query: { fromSeq?: number; limit?: number } = {}) {
      const response = await call(syncedSessionArchivePath(projectId, state.id, query), "GET");
      return { status: response.status, body: (await response.json()) as ArchiveResponse & Body };
    },
    async context() {
      const response = await call(syncedSessionContextPath(projectId, state.id), "GET");
      return { status: response.status, body: (await response.json()) as ContextResponse & Body };
    },
    async session() { return parse(await call(syncedSessionPath(projectId, state.id), "GET")); },
    remove() { return call(syncedSessionPath(projectId, state.id), "DELETE").then(parse); },
  };
  return api;
}

/** A line the Hub's per-line pass can be told apart by: it carries `probe: true`. */
const probe = (count: number): SessionLine[] => Array.from({ length: count }, (_, n) => ({ type: "message", content: `probe ${n}`, probe: true }));

/**
 * Runs `action` and counts the probe lines the Hub serialised meanwhile: the
 * per-line pass calls `JSON.stringify` on each line. Build request bodies
 * before calling it, because a client digest also serialises its lines.
 */
async function probed<T>(action: () => Promise<T>): Promise<{ result: T; seen: number }> {
  const original = JSON.stringify as (...args: unknown[]) => string;
  let seen = 0;
  const spy = spyOn(JSON, "stringify").mockImplementation(((value: unknown, ...rest: unknown[]) => {
    if (value !== null && typeof value === "object" && (value as { probe?: unknown }).probe === true) seen += 1;
    return original(value, ...rest);
  }) as typeof JSON.stringify);
  try {
    const result = await action();
    return { result, seen };
  } finally { spy.mockRestore(); }
}

type Rows = { entries: number; contexts: number; receipts: number; record: Record<string, unknown> };
/** Reads the tables directly: the answer to "what is still stored" must not depend on a route. */
function rows(ctx: Context, sessionId: string): Rows {
  const db = new Database(join(ctx.h.directory, "data", "hub.sqlite"), { readonly: true });
  try {
    const count = (table: string): number => (db.query(`SELECT count(*) AS n FROM ${table} WHERE sessionId=?`).get(sessionId) as { n: number }).n;
    const row = db.query("SELECT body FROM synced_session WHERE id=?").get(sessionId) as { body: string };
    return { entries: count("synced_session_entry"), contexts: count("synced_session_context"), receipts: count("synced_session_operation"), record: JSON.parse(row.body) as Record<string, unknown> };
  } finally { db.close(); }
}

// ---------------------------------------------------------------------------
// Create, append, idempotency, expectations
// ---------------------------------------------------------------------------

describe("protocol", () => {
  let ctx: Context;
  beforeAll(async () => { ctx = await setup("hub-session-protocol-"); });
  afterAll(() => ctx?.h.close());

  test("create is an upsert on the origin key", async () => {
    const owner = client(ctx);
    const first = await owner.create("local-fixed");
    expect(first.status).toBe(201);
    expect(first.body.created).toBe(true);
    const again = await owner.create("local-fixed", { meta: meta("changed title that the upsert must ignore") });
    expect(again.status).toBe(200);
    expect(again.body.created).toBe(false);
    expect(again.body.session!.id).toBe(first.body.session!.id);
    expect(again.body.session!.title).toBe("protocol session");
    const otherInstallation = await client(ctx, ctx.owner, "installation-two").create("local-fixed");
    expect(otherInstallation.status).toBe(201);
    expect(otherInstallation.body.session!.id).not.toBe(first.body.session!.id);
    expect(first.body.session).not.toHaveProperty("originKey");
  });

  test("append stores lines, advances the counters, and the prefix digest equals the client-side fold", async () => {
    const owner = client(ctx);
    await owner.create();
    const lines = [line("one"), line("two"), line("three")];
    const answered = await owner.append(lines);
    expect(answered.status).toBe(200);
    expect(answered.body.receipt).toMatchObject({ sessionId: owner.state.id, generation: 0, nextSeq: 3, acceptedLines: 3, uploadComplete: true, prefixDigest: fold(lines) });
    const more = [line("four")];
    const second = await owner.append(more);
    expect(second.body.receipt!.prefixDigest).toBe(fold([...lines, ...more]));
    const archive = await owner.archive();
    expect(archive.body.lines.map((entry) => entry.seq)).toEqual([0, 1, 2, 3]);
    expect(archive.body.lines.map((entry) => entry.line.content)).toEqual(["one", "two", "three", "four"]);
    const stored = (await owner.session()).body.session!;
    expect(stored).toMatchObject({ nextSeq: 4, prefixDigest: fold([...lines, ...more]) });
  });

  test("a repeated operation id returns the identical receipt and stores no duplicate, even after the counters moved", async () => {
    const owner = client(ctx);
    await owner.create();
    const body = owner.appendBody([line("only once")]);
    const first = await owner.sendAppend(body);
    await owner.append([line("later one")]);
    await owner.append([line("later two")]);
    const retry = await parse(await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "POST", body));
    expect(retry.status).toBe(200);
    expect(retry.body.receipt).toEqual(first.body.receipt!);
    const archive = await owner.archive();
    expect(archive.body.lines.map((entry) => entry.line.content)).toEqual(["only once", "later one", "later two"]);
  });

  test("a retry whose lines differ only in the top-level ts returns the original receipt; any other line difference is 409", async () => {
    const owner = client(ctx);
    await owner.create();
    const body = owner.appendBody([line("restamped", 1)], { context: { contextVersion: 1, lines: [line("window", 1)] } });
    const first = await owner.sendAppend(body);
    const restamped = { ...body, lines: [line("restamped", 2)], context: { contextVersion: 1, lines: [line("window", 3)] } };
    const retry = await parse(await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "POST", restamped));
    expect(retry.status).toBe(200);
    expect(retry.body.receipt).toEqual(first.body.receipt!);
    expect((await owner.archive()).body.lines).toHaveLength(1);
    const changed = { ...body, lines: [{ ...line("restamped", 2), role: "assistant" }] };
    expect((await parse(await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "POST", changed))).status).toBe(409);
    const changedContext = { ...body, context: { contextVersion: 1, lines: [line("other window", 1)] } };
    expect((await parse(await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "POST", changedContext))).status).toBe(409);
  });

  test("a person with the reviewer role creates, appends to and reads their own session", async () => {
    const token = bearer((await ctx.h.createValue(ctx.reviewer, { name: "reviewer laptop" })).value);
    const mine = client(ctx, token);
    expect((await mine.create()).status).toBe(201);
    expect((await mine.append([line("reviewer line")])).status).toBe(200);
    expect((await mine.archive()).body.lines.map((entry) => entry.line.content)).toEqual(["reviewer line"]);
    expect((await mine.session()).body.session!.ownerId).toBe(ctx.reviewer.principalId);
    const settings = (await (await ctx.h.call(projectSessionSyncSettingsPath(ctx.projectId), "GET", token)).json()) as ProjectSessionSyncSettings;
    expect(settings.canOwn).toBe(true);
  });

  test("the same operation id with another payload is 409 idempotency-conflict and stores nothing", async () => {
    const owner = client(ctx);
    await owner.create();
    const body = owner.appendBody([line("original")]);
    await owner.sendAppend(body);
    const counters = { ...owner.state.counters };
    const other = { ...body, lines: [line("different")], resultPrefixDigest: fold([line("different")]) };
    const conflict = await parse(await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "POST", other));
    expect(conflict.status).toBe(409);
    expect(conflict.body.error!.code).toBe("idempotency-conflict");
    expect((await owner.session()).body.session).toMatchObject(counters);
    expect((await owner.archive()).body.lines).toHaveLength(1);
  });

  test.each([
    ["expectedGeneration", { expectedGeneration: 5 }],
    ["expectedNextSeq", { expectedNextSeq: 7 }],
    ["expectedPrefixDigest", { expectedPrefixDigest: "f".repeat(64) }],
  ] as const)("a stale %s is 409 stale-expectation with the current counters and stores nothing", async (_name, override) => {
    const owner = client(ctx);
    await owner.create();
    await owner.append([line("seed")], { context: { contextVersion: 1, lines: [line("window")] } });
    const before = { ...owner.state.counters };
    const stale = await owner.append([line("never stored")], { ...override, resultPrefixDigest: undefined as unknown as string });
    expect(stale.status).toBe(409);
    expect(stale.body.error!.code).toBe("stale-expectation");
    expect(stale.body.error!.current).toEqual(before);
    expect((await owner.session()).body.session).toMatchObject(before);
    expect((await owner.archive()).body.lines).toHaveLength(1);
    expect(rows(ctx, owner.state.id).receipts).toBe(1);
  });

  test("two lines that differ only in the top-level ts give the same prefix digest", async () => {
    const left = client(ctx);
    const right = client(ctx);
    await left.create();
    await right.create();
    const a = await left.append([line("same", 1)]);
    const b = await right.append([line("same", 999_999)]);
    expect(a.body.receipt!.prefixDigest).toBe(b.body.receipt!.prefixDigest);
    expect(a.body.receipt!.prefixDigest).toBe(fold([line("same", 5)]));
  });

  test("replace opens the next generation, removes the old entries and context, and an append against the old generation is stale", async () => {
    const owner = client(ctx);
    await owner.create();
    await owner.append([line("a"), line("b")], { context: { contextVersion: 1, lines: [line("old window")] } });
    const oldCounters = { ...owner.state.counters };
    const replaced = await owner.replace([line("fresh")]);
    expect(replaced.status).toBe(200);
    expect(replaced.body.receipt).toMatchObject({ generation: 1, nextSeq: 1, contextVersion: 2, prefixDigest: fold([line("fresh")]) });
    const archive = await owner.archive();
    expect(archive.body).toMatchObject({ generation: 1, nextSeq: 1 });
    expect(archive.body.lines.map((entry) => entry.line.content)).toEqual(["fresh"]);
    expect(rows(ctx, owner.state.id).entries).toBe(1);
    expect((await owner.context()).body.lines[0]!.content).toBe("replaced window");
    expect((await owner.session()).body.session!.title).toBe("replaced");
    const staleBody: AppendRequest = { ...owner.appendBody([line("late")]), expectedGeneration: oldCounters.generation, expectedNextSeq: oldCounters.nextSeq, expectedPrefixDigest: oldCounters.prefixDigest };
    const stale = await owner.sendAppend(staleBody);
    expect(stale.status).toBe(409);
    expect(stale.body.error).toMatchObject({ code: "stale-expectation", current: { generation: 1, nextSeq: 1 } });
  });

  test("a context upload requires contextVersion = current + 1 and the digest must match", async () => {
    const owner = client(ctx);
    await owner.create();
    const accepted = await owner.putContext(owner.contextBody([line("window one")]));
    expect(accepted.status).toBe(200);
    expect(accepted.body.receipt).toMatchObject({ contextVersion: 1, contextDigest: contextDigest([line("window one")]), acceptedLines: 0 });
    for (const version of [1, 3]) {
      const stale = await owner.putContext(owner.contextBody([line("x")], version));
      expect(stale.status).toBe(409);
      expect(stale.body.error).toMatchObject({ code: "stale-expectation", current: { contextVersion: 1 } });
    }
    const wrongDigest = await owner.putContext({ ...owner.contextBody([line("x")]), context: { contextVersion: 2, lines: [line("x")], digest: "0".repeat(64) } });
    expect(wrongDigest.status).toBe(400);
    expect(wrongDigest.body.error!.code).toBe("digest-mismatch");
    const rightDigest = await owner.putContext({ ...owner.contextBody([line("two")]), context: { contextVersion: 2, lines: [line("two")], digest: contextDigest([line("two")]) } });
    expect(rightDigest.status).toBe(200);
    expect((await owner.context()).body).toMatchObject({ contextVersion: 2, digest: contextDigest([line("two")]) });
  });

  test("a resultPrefixDigest that does not match is 400 digest-mismatch and stores nothing", async () => {
    const owner = client(ctx);
    await owner.create();
    const answered = await owner.append([line("x")], { resultPrefixDigest: "0".repeat(64) });
    expect(answered.status).toBe(400);
    expect(answered.body.error!.code).toBe("digest-mismatch");
    expect((await owner.archive()).body.lines).toHaveLength(0);
  });

  test.each([
    ["a reasoning key", [{ type: "message", reasoning: "hidden" }]],
    ["a spillPath key", [{ type: "tool", spillPath: "/tmp/spill" }]],
    ["a non-object line", ["just text"]],
    ["an array line", [[1, 2]]],
    ["a null line", [null]],
  ])("%s is 400 forbidden-field and stores nothing", async (_name, lines) => {
    const owner = client(ctx);
    await owner.create();
    const answered = await owner.append(lines as unknown as SessionLine[], { resultPrefixDigest: undefined as unknown as string });
    expect(answered.status).toBe(400);
    expect(answered.body.error!.code).toBe("forbidden-field");
    expect((await owner.archive()).body.lines).toHaveLength(0);
    expect(rows(ctx, owner.state.id).receipts).toBe(0);
  });

  test("a forbidden key inside a context line is refused too", async () => {
    const owner = client(ctx);
    await owner.create();
    const answered = await owner.putContext(owner.contextBody([{ type: "message", reasoning: "hidden" }]));
    expect(answered.status).toBe(400);
    expect(answered.body.error!.code).toBe("forbidden-field");
  });

  test.each([
    ["an unknown field", { surprise: true }],
    ["a negative expectation", { expectedNextSeq: -1 }],
    ["a fractional expectation", { expectedGeneration: 0.5 }],
    ["an empty operation id", { operationId: "" }],
    ["an oversized operation id", { operationId: "x".repeat(201) }],
    ["lines that are not an array", { lines: "text" }],
    ["a non-boolean more", { more: "yes" }],
  ])("%s is 400 invalid-request", async (_name, override) => {
    const owner = client(ctx);
    await owner.create();
    const answered = await owner.append([line("x")], { resultPrefixDigest: undefined as unknown as string, ...(override as Partial<AppendRequest>) });
    expect(answered.status).toBe(400);
    expect(answered.body.error!.code).toBe("invalid-request");
  });

  test("create validates its body, including an unknown visibility and an unknown field", async () => {
    const owner = client(ctx);
    for (const bad of [{ visibility: "public" }, { extra: 1 }, { installationId: "" }, { meta: { ...meta(), compactionCount: -1 } }, { meta: { ...meta(), extra: 1 } }, { meta: { ...meta(), messageCounts: { user: "one" } } }]) {
      const answered = await owner.create(`local-${randomUUID()}`, bad as Partial<CreateSyncedSessionRequest>);
      expect(answered.status).toBe(400);
      expect(answered.body.error!.code).toBe("invalid-request");
    }
  });

  test("a body that is not JSON is refused", async () => {
    const response = await ctx.h.app.fetch(new Request(`https://hub.example${syncedSessionsPath(ctx.projectId)}`, { method: "POST", headers: { ...ctx.owner, "Content-Type": "application/json" }, body: "{not json" }));
    expect(response.status).toBe(400);
  });

  test("archive paging honours fromSeq, limit and hasMore", async () => {
    const owner = client(ctx);
    await owner.create();
    await owner.append([line("0"), line("1"), line("2"), line("3"), line("4")]);
    const first = await owner.archive({ limit: 2 });
    expect(first.body).toMatchObject({ generation: 0, fromSeq: 0, nextSeq: 2, hasMore: true });
    expect(first.body.lines.map((entry) => entry.line.content)).toEqual(["0", "1"]);
    const second = await owner.archive({ fromSeq: 2, limit: 2 });
    expect(second.body).toMatchObject({ fromSeq: 2, nextSeq: 4, hasMore: true });
    const last = await owner.archive({ fromSeq: 4, limit: 2 });
    expect(last.body).toMatchObject({ nextSeq: 5, hasMore: false });
    expect(last.body.lines.map((entry) => entry.seq)).toEqual([4]);
    const beyond = await owner.archive({ fromSeq: 99 });
    expect(beyond.body).toMatchObject({ lines: [], nextSeq: 5, hasMore: false });
    for (const query of ["?fromSeq=-1", "?limit=0", "?limit=abc", "?fromSeq=1.5"]) {
      const response = await owner.call(`${syncedSessionArchivePath(ctx.projectId, owner.state.id)}${query}`, "GET");
      expect(response.status).toBe(400);
    }
  });

  test("the context is 404 context-not-found before the first upload", async () => {
    const owner = client(ctx);
    await owner.create();
    const answered = await owner.context();
    expect(answered.status).toBe(404);
    expect(answered.body.error!.code).toBe("context-not-found");
  });

  test("more drives uploadComplete on the receipt and on the session", async () => {
    const owner = client(ctx);
    await owner.create();
    const partial = await owner.append([line("part one")], { more: true });
    expect(partial.body.receipt!.uploadComplete).toBe(false);
    expect((await owner.session()).body.session!.uploadComplete).toBe(false);
    const done = await owner.append([line("part two")]);
    expect(done.body.receipt!.uploadComplete).toBe(true);
    expect((await owner.session()).body.session!.uploadComplete).toBe(true);
    const replacing = await owner.replace([line("r1")], { more: true });
    expect(replacing.body.receipt!.uploadComplete).toBe(false);
  });

  test("visibility accepts only the known values", async () => {
    const owner = client(ctx);
    await owner.create();
    const bad = await owner.call(syncedSessionVisibilityPath(ctx.projectId, owner.state.id), "POST", { visibility: "public" });
    expect(bad.status).toBe(400);
    const missing = await owner.call(syncedSessionVisibilityPath(ctx.projectId, owner.state.id), "POST", {});
    expect(missing.status).toBe(400);
  });

  test("an unsupported method answers 405", async () => {
    const owner = client(ctx);
    await owner.create();
    expect((await owner.call(syncedSessionPath(ctx.projectId, owner.state.id), "PUT", {})).status).toBe(405);
    expect((await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "GET")).status).toBe(405);
  });
});

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

describe("limits", () => {
  let ctx: Context;
  const big = (size: number, label = "x"): SessionLine => ({ type: "message", content: label.repeat(size) });
  beforeAll(async () => { ctx = await setup("hub-session-limits-", () => ({ sessionSync: { maxRequestBytes: 1500, maxLineBytes: 600, maxArchiveLines: 5 } })); });
  afterAll(() => ctx?.h.close());

  test("a request over the request-size limit is 413 sync-limit-exceeded and stores nothing", async () => {
    const owner = client(ctx);
    await owner.create();
    const answered = await owner.append([big(500, "a"), big(500, "b"), big(500, "c")], { resultPrefixDigest: undefined as unknown as string });
    expect(answered.status).toBe(413);
    expect(answered.body.error!.code).toBe("sync-limit-exceeded");
    expect(answered.body.error!.limit).toMatchObject({ kind: "request-bytes", max: 1500 });
    expect(answered.body.error!.limit!.actual).toBeGreaterThan(1500);
    expect((await owner.session()).body.session).toMatchObject({ nextSeq: 0 });
    expect(rows(ctx, owner.state.id).entries).toBe(0);
  });

  test("a line over the line-size limit is 413 naming line-bytes and stores nothing", async () => {
    const owner = client(ctx);
    await owner.create();
    const answered = await owner.append([line("small"), big(700)], { resultPrefixDigest: undefined as unknown as string });
    expect(answered.status).toBe(413);
    expect(answered.body.error!.limit).toMatchObject({ kind: "line-bytes", max: 600 });
    expect(answered.body.error!.limit!.actual).toBeGreaterThan(600);
    expect((await owner.session()).body.session).toMatchObject({ nextSeq: 0 });
    expect(rows(ctx, owner.state.id).entries).toBe(0);
  });

  test("an archive that would exceed the archive-line limit is 413 naming archive-lines and stores nothing", async () => {
    const owner = client(ctx);
    await owner.create();
    expect((await owner.append([line("1"), line("2"), line("3")])).status).toBe(200);
    const before = { ...owner.state.counters };
    const answered = await owner.append([line("4"), line("5"), line("6")]);
    expect(answered.status).toBe(413);
    expect(answered.body.error!.limit).toEqual({ kind: "archive-lines", max: 5, actual: 6 });
    expect((await owner.session()).body.session).toMatchObject(before);
    expect(rows(ctx, owner.state.id).entries).toBe(3);
    const replaceTooLong = await owner.replace([1, 2, 3, 4, 5, 6].map((n) => line(String(n))));
    expect(replaceTooLong.status).toBe(413);
    expect(replaceTooLong.body.error!.limit).toMatchObject({ kind: "archive-lines", max: 5, actual: 6 });
  });

  test("an archive page stops before the request-size budget", async () => {
    const owner = client(ctx);
    await owner.create();
    await owner.append([big(500, "a"), big(500, "b")]);
    await owner.append([big(500, "c"), big(500, "d")]);
    const first = await owner.archive();
    expect(first.body.lines.map((entry) => entry.seq)).toEqual([0, 1]);
    expect(first.body).toMatchObject({ nextSeq: 2, hasMore: true });
    const second = await owner.archive({ fromSeq: first.body.nextSeq });
    expect(second.body.lines.map((entry) => entry.seq)).toEqual([2, 3]);
    expect(second.body.hasMore).toBe(false);
  });

  test("an archive page never exceeds the request-size limit as a serialized response", async () => {
    const owner = client(ctx);
    await owner.create();
    await owner.append([big(250, "é"), big(300, "b")]);
    await owner.append([big(520, "c"), big(100, "d")]);
    let fromSeq = 0;
    let pages = 0;
    for (let hasMore = true; hasMore; pages += 1) {
      const response = await owner.call(syncedSessionArchivePath(ctx.projectId, owner.state.id, { fromSeq }), "GET");
      const text = await response.text();
      const page = JSON.parse(text) as ArchiveResponse;
      if (page.lines.length > 1) expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(1500);
      fromSeq = page.nextSeq;
      hasMore = page.hasMore;
    }
    expect(fromSeq).toBe(4);
    expect(pages).toBeGreaterThan(1);
  });

  test("the limits are reported by the settings routes", async () => {
    const owner = client(ctx);
    const hub = (await (await owner.call(hubSessionSyncSettingsPath(), "GET")).json()) as HubSessionSyncSettings;
    expect(hub.limits).toEqual({ maxRequestBytes: 1500, maxLineBytes: 600, maxArchiveLines: 5, maxOwnerBytes: DEFAULT_MAX_OWNER_BYTES });
  });

  describe("work before authorization", () => {
    const send = async (owner: ReturnType<typeof client>, path: string, body: unknown) => parse(await owner.call(path, "POST", body));

    test("a caller who cannot write the session is refused before any of its lines is processed", async () => {
      const owner = client(ctx);
      await owner.create();
      const accepted = owner.appendBody(probe(2));
      const control = await probed(() => send(owner, syncedSessionAppendPath(ctx.projectId, owner.state.id), accepted));
      expect(control.result.status).toBe(200);
      expect(control.seen).toBeGreaterThan(0);

      const intruder = client(ctx, ctx.member);
      intruder.state.id = owner.state.id;
      intruder.state.counters = { ...owner.state.counters };
      const hidden = await probed(() => send(intruder, syncedSessionAppendPath(ctx.projectId, owner.state.id), { ...intruder.appendBody([], { resultPrefixDigest: undefined as unknown as string }), lines: probe(3) }));
      expect(hidden.result.status).toBe(404);
      expect(hidden.seen).toBe(0);

      const ghost = client(ctx);
      const missing = await probed(() => send(ghost, syncedSessionAppendPath(ctx.projectId, randomUUID()), { ...ghost.appendBody([], { resultPrefixDigest: undefined as unknown as string }), lines: probe(3) }));
      expect(missing.result.status).toBe(404);
      expect(missing.seen).toBe(0);

      const elsewhere = client(ctx, ctx.owner, "installation-two");
      elsewhere.state.id = owner.state.id;
      elsewhere.state.counters = { ...owner.state.counters };
      const otherInstallation = await probed(() => send(elsewhere, syncedSessionAppendPath(ctx.projectId, owner.state.id), { ...elsewhere.appendBody([], { resultPrefixDigest: undefined as unknown as string }), lines: probe(3) }));
      expect(otherInstallation.result.body.error?.code).toBe("not-origin-installation");
      expect(otherInstallation.seen).toBe(0);
    });

    test("an upload of more lines than the archive allows is refused before any line is processed", async () => {
      const owner = client(ctx);
      await owner.create();
      const noDigest = { resultPrefixDigest: undefined as unknown as string };
      const bodies: [string, unknown][] = [
        [syncedSessionAppendPath(ctx.projectId, owner.state.id), { ...owner.appendBody([], noDigest), lines: probe(6) }],
        [syncedSessionReplacePath(ctx.projectId, owner.state.id), { ...owner.replaceBody([], noDigest), lines: probe(6) }],
        [syncedSessionContextPath(ctx.projectId, owner.state.id), { ...owner.contextBody([]), context: { contextVersion: 1, lines: probe(6) } }],
      ];
      for (const [path, body] of bodies) {
        const refused = await probed(() => send(owner, path, body));
        expect([path, refused.result.status, refused.result.body.error?.limit]).toEqual([path, 413, { kind: "archive-lines", max: 5, actual: 6 }]);
        expect([path, refused.seen]).toEqual([path, 0]);
      }
    });

    test("an upload to a project with sync disabled is refused before any line is processed, unless its receipt exists", async () => {
      const owner = client(ctx);
      await owner.create();
      const first = owner.appendBody(probe(1));
      expect((await send(owner, syncedSessionAppendPath(ctx.projectId, owner.state.id), first)).status).toBe(200);
      const next = { ...owner.appendBody([], { resultPrefixDigest: undefined as unknown as string }), expectedNextSeq: 1, lines: probe(2) };
      expect((await ctx.h.call(hubSessionSyncSettingsPath(), "POST", ctx.operator, { enabled: false })).status).toBe(200);
      try {
        const refused = await probed(() => send(owner, syncedSessionAppendPath(ctx.projectId, owner.state.id), next));
        expect(refused.result.body.error?.code).toBe("session-sync-disabled");
        expect(refused.seen).toBe(0);
        const retried = await send(owner, syncedSessionAppendPath(ctx.projectId, owner.state.id), first);
        expect(retried.status).toBe(200);
      } finally { await ctx.h.call(hubSessionSyncSettingsPath(), "POST", ctx.operator, { enabled: true }); }
    });
  });
});

// ---------------------------------------------------------------------------
// Delete and retention
// ---------------------------------------------------------------------------

describe("deletion and retention", () => {
  let ctx: Context;
  beforeAll(async () => { ctx = await setup("hub-session-deletion-"); });
  afterAll(() => ctx?.h.close());

  async function seeded(localSessionId?: string) {
    const owner = client(ctx);
    await owner.create(localSessionId);
    await owner.append([line("a"), line("b")], { context: { contextVersion: 1, lines: [line("window")] } });
    await owner.append([line("c")]);
    expect(rows(ctx, owner.state.id)).toMatchObject({ entries: 3, contexts: 1, receipts: 2 });
    return owner;
  }

  async function expectGone(owner: ReturnType<typeof client>, request: CreateSyncedSessionRequest, deletedBy: "owner" | "retention") {
    const gone = (answered: { status: number; body: Body }) => {
      expect(answered.status).toBe(410);
      expect(answered.body.error!.code).toBe("session-deleted");
      expect(answered.body.error!.tombstone).toMatchObject({ id: owner.state.id, projectId: ctx.projectId, ownerId: ctx.ownerPerson.principalId, deleted: true, deletedBy });
    };
    gone(await owner.append([line("late")], { resultPrefixDigest: undefined as unknown as string }));
    gone(await owner.replace([line("late")]));
    gone(await owner.putContext(owner.contextBody([line("late")])));
    gone(await parse(await owner.call(syncedSessionsPath(ctx.projectId), "POST", request)));
    const list = await parse(await owner.call(syncedSessionsPath(ctx.projectId), "GET"));
    expect(list.body.sessions!.some((session) => session.id === owner.state.id)).toBe(false);
  }

  test("delete by the owner leaves a tombstone and no entry, context or receipt rows; later writes and create are 410; delete is idempotent", async () => {
    const owner = await seeded("local-delete");
    const removed = await owner.remove();
    expect(removed.status).toBe(200);
    expect(removed.body.tombstone).toMatchObject({ id: owner.state.id, projectId: ctx.projectId, ownerId: ctx.ownerPerson.principalId, deleted: true, deletedBy: "owner" });
    expect(typeof removed.body.tombstone!.deletedAt).toBe("string");
    const stored = rows(ctx, owner.state.id);
    expect(stored).toMatchObject({ entries: 0, contexts: 0, receipts: 0 });
    expect(stored.record).toMatchObject({ deleted: true, id: owner.state.id });
    expect(stored.record).not.toHaveProperty("title");
    await expectGone(owner, { installationId: INSTALLATION, localSessionId: "local-delete", machineLabel: "laptop", projectPath: "/work/repo", meta: meta() }, "owner");
    const repeated = await owner.remove();
    expect(repeated.status).toBe(200);
    expect(repeated.body.tombstone).toEqual(removed.body.tombstone!);
  });

  test("delete of an unknown session is 404", async () => {
    const owner = client(ctx);
    owner.state.id = randomUUID();
    expect((await owner.remove()).status).toBe(404);
  });

  test("the retention sweep tombstones a session past the retention with deletedBy retention", async () => {
    const stale = await seeded("local-retention");
    const settings = await ctx.h.call(hubSessionSyncSettingsPath(), "POST", ctx.operator, { retentionDays: 30 });
    expect(settings.status).toBe(200);
    ctx.h.advance(20 * 24 * 60 * 60 * 1000);
    const fresh = client(ctx);
    await fresh.create();
    await fresh.append([line("recent")]);
    ctx.h.advance(15 * 24 * 60 * 60 * 1000);
    ctx.h.reopen();
    expect(rows(ctx, stale.state.id)).toMatchObject({ entries: 0, contexts: 0, receipts: 0 });
    await expectGone(stale, { installationId: INSTALLATION, localSessionId: "local-retention", machineLabel: "laptop", projectPath: "/work/repo", meta: meta() }, "retention");
    expect((await fresh.session()).status).toBe(200);
    expect(rows(ctx, fresh.state.id).entries).toBe(1);
    await ctx.h.call(hubSessionSyncSettingsPath(), "POST", ctx.operator, { retentionDays: null });
  });
});

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

describe("settings", () => {
  let ctx: Context;
  beforeAll(async () => { ctx = await setup("hub-session-settings-"); });
  afterAll(() => ctx?.h.close());

  const setHub = (headers: Record<string, string>, body: unknown) => ctx.h.call(hubSessionSyncSettingsPath(), "POST", headers, body);
  const setProject = (headers: Record<string, string>, body: unknown, projectId = ctx.projectId) => ctx.h.call(projectSessionSyncSettingsPath(projectId), "POST", headers, body);

  test("defaults: enabled, retention kept until deleted", async () => {
    const hub = (await (await ctx.h.call(hubSessionSyncSettingsPath(), "GET", ctx.owner)).json()) as HubSessionSyncSettings;
    expect(hub).toMatchObject({ enabled: true, retentionDays: null });
    const project = (await (await ctx.h.call(projectSessionSyncSettingsPath(ctx.projectId), "GET", ctx.owner)).json()) as ProjectSessionSyncSettings;
    expect(project).toMatchObject({ enabled: true, hubEnabled: true, projectEnabled: true, retentionDays: null, canOwn: true });
    const shared = (await (await ctx.h.call(projectSessionSyncSettingsPath(ctx.projectId), "GET", ctx.operator)).json()) as ProjectSessionSyncSettings;
    expect(shared.canOwn).toBe(false);
  });

  test("only a human operator changes the settings", async () => {
    const bootstrapAgent = bearer(ctx.h.config.agentToken);
    for (const [who, headers] of [["agent", bootstrapAgent], ["reviewer person", ctx.reviewer.headers]] as const) {
      for (const answer of [await setHub(headers, { enabled: false }), await setProject(headers, { enabled: false })]) {
        expect([who, answer.status, ((await answer.json()) as Body).error!.code]).toEqual([who, 403, "operator-required"]);
      }
    }
    expect(((await (await ctx.h.call(hubSessionSyncSettingsPath(), "GET", ctx.owner)).json()) as HubSessionSyncSettings).enabled).toBe(true);
    expect((await setHub(ctx.operator, { enabled: true })).status).toBe(200);
    expect((await setHub(ctx.owner, { enabled: true })).status).toBe(200);
    expect((await setProject(ctx.owner, { enabled: true })).status).toBe(200);
    expect((await setProject(ctx.operator, { enabled: true }, "unknown-project")).status).toBe(404);
  });

  test("a principal confined to a project list cannot read or write Hub-wide settings", async () => {
    const memberPerson = await ctx.h.signIn({ sub: "person-b", email: "member@example.com" });
    const narrowed = bearer((await ctx.h.createValue(memberPerson, { name: "narrowed", projectIds: [ctx.otherProjectId] })).value);
    for (const answer of [await ctx.h.call(hubSessionSyncSettingsPath(), "GET", narrowed), await setHub(narrowed, { enabled: false })]) {
      expect(answer.status).toBe(403);
      expect(((await answer.json()) as Body).error!.code).toBe("project-scope-denied");
    }
    expect(((await (await ctx.h.call(hubSessionSyncSettingsPath(), "GET", ctx.owner)).json()) as HubSessionSyncSettings).enabled).toBe(true);
  });

  test("retentionDays is null or an integer from 1 to 3650; unknown fields and empty bodies are refused", async () => {
    for (const bad of [0, 3651, 1.5, "30", -1, {}]) expect([bad, (await setHub(ctx.operator, { retentionDays: bad })).status]).toEqual([bad, 400]);
    for (const bad of [{}, { enabled: "yes" }, { surprise: true }]) expect((await setHub(ctx.operator, bad)).status).toBe(400);
    expect((await setProject(ctx.operator, {})).status).toBe(400);
    expect((await setProject(ctx.operator, { enabled: true, retentionDays: 3 })).status).toBe(400);
    for (const good of [1, 3650, null]) {
      const answer = await setHub(ctx.operator, { retentionDays: good });
      expect(answer.status).toBe(200);
      expect(((await answer.json()) as HubSessionSyncSettings).retentionDays).toBe(good);
    }
  });

  async function disabledScenario(disable: () => Promise<Response>, enable: () => Promise<Response>, named: string) {
    const owner = client(ctx);
    await owner.create();
    await owner.append([line("before")]);
    const sibling = client(ctx);
    expect((await disable()).status).toBe(200);
    // The Hub is shared by every test of this group: whatever fails below, sync is enabled again for the next one.
    try {
    const refusedWith = (answered: { status: number; body: Body }) => {
      expect(answered.status).toBe(403);
      expect(answered.body.error!.code).toBe("session-sync-disabled");
      expect(answered.body.error!.message).toContain(named);
    };
    refusedWith(await sibling.create());
    refusedWith(await owner.append([line("blocked")], { resultPrefixDigest: undefined as unknown as string }));
    refusedWith(await owner.replace([line("blocked")]));
    refusedWith(await owner.putContext(owner.contextBody([line("blocked")])));

    expect((await owner.archive()).body.lines).toHaveLength(1);
    expect((await owner.session()).status).toBe(200);
    const list = await parse(await owner.call(syncedSessionsPath(ctx.projectId), "GET"));
    expect(list.body.sessions!.some((session) => session.id === owner.state.id)).toBe(true);
    const shared = await parse(await owner.call(syncedSessionVisibilityPath(ctx.projectId, owner.state.id), "POST", { visibility: "project" }));
    expect(shared.body.session!.visibility).toBe("project");
    expect((await parse(await owner.call(syncedSessionVisibilityPath(ctx.projectId, owner.state.id), "POST", { visibility: "private" }))).status).toBe(200);
    } finally {
      expect((await enable()).status).toBe(200);
    }
    expect((await owner.append([line("after")])).status).toBe(200);
    expect((await sibling.create()).status).toBe(201);
    expect((await owner.archive()).body.lines.map((entry) => entry.line.content)).toEqual(["before", "after"]);

    expect((await disable()).status).toBe(200);
    try {
      expect((await owner.remove()).status).toBe(200);
    } finally {
      expect((await enable()).status).toBe(200);
    }
  }

  test("a Hub-wide disable refuses create, append, replace and context upload; list, download, visibility and delete still work; re-enabling restores uploads", async () => {
    await disabledScenario(() => setHub(ctx.operator, { enabled: false }), () => setHub(ctx.operator, { enabled: true }), "Hub");
  });

  test("a project-level disable behaves the same for that project and leaves another project alone", async () => {
    await disabledScenario(() => setProject(ctx.operator, { enabled: false }), () => setProject(ctx.operator, { enabled: true }), "project");
    expect((await setProject(ctx.operator, { enabled: false })).status).toBe(200);
    const other = client({ ...ctx, projectId: ctx.otherProjectId });
    expect((await other.create()).status).toBe(201);
    const project = (await (await ctx.h.call(projectSessionSyncSettingsPath(ctx.projectId), "GET", ctx.owner)).json()) as ProjectSessionSyncSettings;
    expect(project).toMatchObject({ enabled: false, hubEnabled: true, projectEnabled: false });
    expect((await setProject(ctx.operator, { enabled: true })).status).toBe(200);
  });

  test("a retried operation still returns its receipt while sync is disabled", async () => {
    const owner = client(ctx);
    await owner.create();
    const body = owner.appendBody([line("kept")]);
    const first = await owner.sendAppend(body);
    expect((await setHub(ctx.operator, { enabled: false })).status).toBe(200);
    const retry = await parse(await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "POST", body));
    expect(retry.status).toBe(200);
    expect(retry.body.receipt).toEqual(first.body.receipt!);
    expect((await setHub(ctx.operator, { enabled: true })).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------
// Restart
// ---------------------------------------------------------------------------

describe("restart", () => {
  let ctx: Context;
  beforeAll(async () => { ctx = await setup("hub-session-restart-"); });
  afterAll(() => ctx?.h.close());

  test("counters, lines, context and receipts survive closing and reopening the application", async () => {
    const owner = client(ctx);
    await owner.create();
    const lines = [line("persist one"), line("persist two")];
    const body = owner.appendBody(lines, { context: { contextVersion: 1, lines: [line("window")] } });
    const first = await owner.sendAppend(body);
    const before = (await owner.session()).body.session!;

    ctx.h.reopen();

    const after = (await owner.session()).body.session!;
    expect(after).toEqual(before);
    expect(after).toMatchObject({ nextSeq: 2, prefixDigest: fold(lines), contextVersion: 1 });
    expect((await owner.archive()).body.lines.map((entry) => entry.line.content)).toEqual(["persist one", "persist two"]);
    expect((await owner.context()).body.lines[0]!.content).toBe("window");
    const retry = await parse(await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "POST", body));
    expect(retry.body.receipt).toEqual(first.body.receipt!);
    expect((await owner.append([line("after restart")])).body.receipt).toMatchObject({ nextSeq: 3 });
  });
});

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

describe("configuration", () => {
  const env = { KERYX_HUB_OPERATOR_TOKEN: "o".repeat(40), KERYX_HUB_AGENT_TOKEN: "a".repeat(40), KERYX_HUB_DATA_DIR: "/tmp/never-opened" };

  test("the four limits are read from the environment", () => {
    const config = loadHubConfig({ ...env, KERYX_HUB_SESSION_SYNC_MAX_REQUEST_BYTES: "2048", KERYX_HUB_SESSION_SYNC_MAX_LINE_BYTES: "512", KERYX_HUB_SESSION_SYNC_MAX_ARCHIVE_LINES: "10", KERYX_HUB_SESSION_SYNC_MAX_OWNER_BYTES: "4096" });
    expect(config.sessionSync).toEqual({ maxRequestBytes: 2048, maxLineBytes: 512, maxArchiveLines: 10, maxOwnerBytes: 4096 });
    expect(loadHubConfig(env).sessionSync).toBeUndefined();
  });

  test.each([["abc"], ["0"], ["-5"], ["1.5"], [""]])("%j is refused for a limit", (value) => {
    expect(() => loadHubConfig({ ...env, KERYX_HUB_SESSION_SYNC_MAX_LINE_BYTES: value })).toThrow("KERYX_HUB_SESSION_SYNC_MAX_LINE_BYTES");
  });

  test("a request limit above the Hub-wide ceiling is refused", () => {
    expect(() => loadHubConfig({ ...env, KERYX_HUB_SESSION_SYNC_MAX_REQUEST_BYTES: String(33 * 1024 * 1024) })).toThrow("KERYX_HUB_SESSION_SYNC_MAX_REQUEST_BYTES");
    expect(() => createHubApplication({ dataDir: "/tmp/never-opened", operatorToken: "o".repeat(40), agentToken: "a".repeat(40), sessionSync: { maxArchiveLines: 0 } })).toThrow("KERYX_HUB_SESSION_SYNC_MAX_ARCHIVE_LINES");
  });
});

// ---------------------------------------------------------------------------
// List pages
// ---------------------------------------------------------------------------

describe("list pages", () => {
  let ctx: Context;
  beforeAll(async () => { ctx = await setup("hub-session-list-"); });
  afterAll(() => ctx?.h.close());

  const listOf = async (headers: Record<string, string>, query: { limit?: number; cursor?: string } = {}) => {
    const response = await ctx.h.call(syncedSessionsListPath(ctx.projectId, query), "GET", headers);
    return { status: response.status, body: (await response.json()) as Body & { nextCursor?: string } };
  };

  test("pages newest first with limit and an opaque cursor, and the last page has no cursor", async () => {
    const owner = client(ctx);
    const ids: string[] = [];
    for (let n = 0; n < 5; n += 1) {
      ctx.h.advance(1000);
      await owner.create(`local-page-${n}`);
      ids.unshift(owner.state.id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await listOf(ctx.owner, { limit: 2, ...(cursor === undefined ? {} : { cursor }) });
      expect(page.status).toBe(200);
      expect(page.body.sessions!.length).toBeLessThanOrEqual(2);
      seen.push(...page.body.sessions!.map((session) => session.id));
      cursor = page.body.nextCursor;
      pages += 1;
    } while (cursor !== undefined && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(ids);
    const whole = await listOf(ctx.owner);
    expect(whole.body.sessions!.map((session) => session.id)).toEqual(ids);
    expect(whole.body.nextCursor).toBeUndefined();
  });

  test("a page holds only what the viewer may see, so a private session never shortens it", async () => {
    const owner = client(ctx);
    ctx.h.advance(1000);
    await owner.create("local-private-top");
    const privateId = owner.state.id;
    const member = await listOf(ctx.member, { limit: 3 });
    expect(member.body.sessions!.some((session) => session.id === privateId)).toBe(false);
    expect(member.body.sessions).toHaveLength(0);
    const own = await listOf(ctx.owner, { limit: 1 });
    expect(own.body.sessions![0]!.id).toBe(privateId);
  });

  test("an unusable limit or cursor is 400 invalid-request", async () => {
    for (const bad of [{ limit: 0 }, { limit: -1 }, { cursor: "not-a-cursor" }, { cursor: "x".repeat(401) }]) {
      const answered = await listOf(ctx.owner, bad);
      expect([JSON.stringify(bad), answered.status, answered.body.error?.code]).toEqual([JSON.stringify(bad), 400, "invalid-request"]);
    }
  });

  // That such a limit is served as the maximum is shown where a project holds more sessions than the maximum, in "list page sizes and visibility".
  test("a limit above the maximum is accepted, not refused", async () => {
    const answered = await listOf(ctx.owner, { limit: 100_000 });
    expect(answered.status).toBe(200);
  });

  test("a cursor that decodes but is over the length bound, an empty cursor and a repeated cursor are 400 invalid-request", async () => {
    const long = Buffer.from(JSON.stringify(["2026-12-01T10:00:00.000Z", "x".repeat(400)])).toString("base64url");
    expect(long.length).toBeGreaterThan(400);
    for (const query of [`cursor=${long}`, "cursor=", "cursor=abc&cursor=def"]) {
      const answered = await ctx.h.call(`${syncedSessionsPath(ctx.projectId)}?${query}`, "GET", ctx.owner);
      expect([query, answered.status, ((await answered.json()) as Body).error?.code]).toEqual([query, 400, "invalid-request"]);
    }
    const repeated = await ctx.h.call(`${syncedSessionsPath(ctx.projectId)}?limit=1&limit=2`, "GET", ctx.owner);
    expect([repeated.status, ((await repeated.json()) as Body).error?.code]).toEqual([400, "invalid-request"]);
  });
});

describe("list page sizes and visibility", () => {
  let ctx: Context;
  // Both tests read the shared rows, so the group seeds them: either test passes alone.
  beforeAll(async () => {
    ctx = await setup("hub-session-list-size-");
    seed(SESSION_LIST_MAX_LIMIT + 1, "project", ctx.ownerPerson.principalId);
  });
  afterAll(() => ctx?.h.close());

  const listOf = async (headers: Record<string, string>, query: { limit?: number } = {}) => {
    const response = await ctx.h.call(syncedSessionsListPath(ctx.projectId, query), "GET", headers);
    return { status: response.status, body: (await response.json()) as Body & { nextCursor?: string } };
  };

  /** Rows written straight into the table: the repository has no bulk create and a few hundred HTTP creates would only slow the test. */
  function seed(count: number, visibility: "project" | "private", ownerId: string, from = 0): void {
    const db = new Database(join(ctx.h.directory, "data", "hub.sqlite"));
    try {
      const insert = db.query("INSERT INTO synced_session(id, projectId, sessionId, body) VALUES (?, ?, ?, ?)");
      db.transaction(() => {
        for (let n = from; n < from + count; n += 1) {
          const id = `seed-${visibility}-${String(n).padStart(4, "0")}`;
          const syncedAt = new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
          insert.run(id, ctx.projectId, id, JSON.stringify({ id, projectId: ctx.projectId, ownerId, visibility, syncedAt, originKey: id }));
        }
      })();
    } finally { db.close(); }
  }

  test("the default page holds the default size and a limit above the maximum holds the maximum, each with a cursor", async () => {
    const byDefault = await listOf(ctx.owner);
    expect(byDefault.body.sessions).toHaveLength(SESSION_LIST_DEFAULT_LIMIT);
    expect(byDefault.body.nextCursor).toBeDefined();
    const capped = await listOf(ctx.owner, { limit: 100_000 });
    expect(capped.body.sessions).toHaveLength(SESSION_LIST_MAX_LIMIT);
    expect(capped.body.nextCursor).toBeDefined();
  });

  test("private sessions in front of an older shared one never shorten the viewer's page", async () => {
    // Newest first: three private sessions of the owner sit ahead of the shared ones the group seeded.
    seed(3, "private", ctx.ownerPerson.principalId, 10_000);
    const member = await listOf(ctx.member, { limit: 1 });
    expect(member.body.sessions).toHaveLength(1);
    expect(member.body.sessions![0]!.visibility).toBe("project");
    expect(member.body.nextCursor).toBeDefined();
    const owner = await listOf(ctx.owner, { limit: 3 });
    expect(owner.body.sessions!.map((session) => session.visibility)).toEqual(["private", "private", "private"]);
  });
});

// ---------------------------------------------------------------------------
// Owner storage budget
// ---------------------------------------------------------------------------

describe("owner storage budget", () => {
  let ctx: Context;
  const fat = (label: string): SessionLine => ({ type: "message", content: label.repeat(400) });
  const budget = 2000;
  beforeEach(async () => { ctx = await setup("hub-session-budget-", () => ({ sessionSync: { maxOwnerBytes: budget } })); });
  afterEach(() => ctx?.h.close());

  test("an append over the budget is 413 owner-bytes naming the budget and the usage it would reach, and stores nothing", async () => {
    const owner = client(ctx);
    await owner.create();
    expect((await owner.append([fat("a"), fat("b"), fat("c")])).status).toBe(200);
    const before = { ...owner.state.counters };
    const answered = await owner.append([fat("d"), fat("e")]);
    expect(answered.status).toBe(413);
    expect(answered.body.error!.code).toBe("sync-limit-exceeded");
    expect(answered.body.error!.limit).toMatchObject({ kind: "owner-bytes", max: budget });
    expect(answered.body.error!.limit!.actual).toBeGreaterThan(budget);
    expect((await owner.session()).body.session).toMatchObject(before);
    expect(rows(ctx, owner.state.id).entries).toBe(3);
  });

  test("the budget is per owner across sessions and does not touch another person", async () => {
    const first = client(ctx);
    await first.create();
    await first.append([fat("a"), fat("b"), fat("c")]);
    const second = client(ctx);
    await second.create();
    const refused = await second.append([fat("x"), fat("y"), fat("z")]);
    expect(refused.status).toBe(413);
    expect(refused.body.error!.limit).toMatchObject({ kind: "owner-bytes" });
    const member = client(ctx, ctx.member);
    await member.create();
    expect((await member.append([fat("m"), fat("n"), fat("o")])).status).toBe(200);
  });

  test("a replace that shrinks the archive is allowed and a context over the budget is refused", async () => {
    const owner = client(ctx);
    await owner.create();
    await owner.append([fat("a"), fat("b"), fat("c")]);
    expect((await owner.replace([fat("r")], { context: { contextVersion: 1, lines: [] } })).status).toBe(200);
    const context = await owner.putContext(owner.contextBody([fat("1"), fat("2"), fat("3"), fat("4"), fat("5")]));
    expect(context.status).toBe(413);
    expect(context.body.error!.limit).toMatchObject({ kind: "owner-bytes", max: budget });
    const tooBigReplace = await owner.replace([fat("1"), fat("2"), fat("3"), fat("4"), fat("5")], { context: { contextVersion: owner.state.counters.contextVersion + 1, lines: [] } });
    expect(tooBigReplace.status).toBe(413);
  });

  test("a person over a lowered budget may still shrink or keep their total but not grow it", async () => {
    const owner = client(ctx);
    await owner.create();
    expect((await owner.append([fat("a"), fat("b"), fat("c")])).status).toBe(200);
    ctx.h.reopen({ ...ctx.h.config, sessionSync: { maxOwnerBytes: 500 } });
    const shrunk = await owner.replace([fat("r"), fat("s")], { context: { contextVersion: 1, lines: [] } });
    expect(shrunk.status).toBe(200);
    const kept = await owner.putContext(owner.contextBody([]));
    expect(kept.status).toBe(200);
    const grown = await owner.append([fat("g")]);
    expect(grown.status).toBe(413);
    expect(grown.body.error!.limit).toMatchObject({ kind: "owner-bytes", max: 500 });
  });

  test("deleting a session frees its bytes", async () => {
    const owner = client(ctx);
    await owner.create();
    await owner.append([fat("a"), fat("b"), fat("c")]);
    const other = client(ctx);
    await other.create();
    expect((await other.append([fat("x"), fat("y"), fat("z")])).status).toBe(413);
    expect((await owner.remove()).status).toBe(200);
    expect((await other.append([fat("x"), fat("y"), fat("z")])).status).toBe(200);
  });

  test("the budget is in the settings and limits", async () => {
    const hub = (await (await client(ctx).call(hubSessionSyncSettingsPath(), "GET")).json()) as HubSessionSyncSettings;
    expect(hub.limits.maxOwnerBytes).toBe(budget);
  });
});

// ---------------------------------------------------------------------------
// Line shape
// ---------------------------------------------------------------------------

describe("line nesting", () => {
  let ctx: Context;
  beforeAll(async () => { ctx = await setup("hub-session-depth-"); });
  afterAll(() => ctx?.h.close());

  const nested = (depth: number): SessionLine => {
    let value: unknown = "leaf";
    for (let level = 0; level < depth; level += 1) value = { next: value };
    return { type: "message", value };
  };

  test("a line nested too deeply is 400 invalid-request and stores nothing", async () => {
    const owner = client(ctx);
    await owner.create();
    // `nested(n)` has n + 1 levels with the line itself as level 1: 64 levels are accepted, 65 are not, whatever the constant says.
    expect(LINE_MAX_DEPTH).toBe(64);
    const accepted = await owner.append([nested(63)]);
    expect(accepted.status).toBe(200);
    const refused = await owner.append([nested(64)], { resultPrefixDigest: undefined as unknown as string });
    expect(refused.status).toBe(400);
    expect(refused.body.error!.code).toBe("invalid-request");
    const context = await owner.putContext(owner.contextBody([nested(64)]));
    expect(context.status).toBe(400);
    expect(context.body.error!.code).toBe("invalid-request");
    expect((await owner.putContext(owner.contextBody([nested(63)]))).status).toBe(200);
    expect(rows(ctx, owner.state.id).entries).toBe(1);
  });

  test("a line nested far past any stack is still 400, not a server error", async () => {
    const owner = client(ctx);
    await owner.create();
    const depth = 100_000;
    const deep = "[".repeat(depth) + "]".repeat(depth);
    const body = `{"operationId":"deep-1","installationId":"${INSTALLATION}","expectedGeneration":0,"expectedNextSeq":0,"expectedPrefixDigest":"${EMPTY_ARCHIVE_DIGEST}","lines":[{"type":"message","value":${deep}}]}`;
    const response = await ctx.h.app.fetch(new Request(`https://hub.example${syncedSessionAppendPath(ctx.projectId, owner.state.id)}`, { method: "POST", headers: { ...ctx.owner, "Content-Type": "application/json" }, body }));
    expect(response.status).toBe(400);
    expect(((await response.json()) as Body).error!.code).toBe("invalid-request");
  });
});

// ---------------------------------------------------------------------------
// Idempotent retries of replace and context
// ---------------------------------------------------------------------------

describe("retries of replace and context", () => {
  let ctx: Context;
  beforeAll(async () => { ctx = await setup("hub-session-retry-"); });
  afterAll(() => ctx?.h.close());

  test("a replace retried with the same operationId returns the first receipt, even after the session moved on", async () => {
    const owner = client(ctx);
    await owner.create();
    await owner.append([line("a"), line("b")]);
    const body = owner.replaceBody([line("r1"), line("r2")]);
    const first = await parse(await owner.call(syncedSessionReplacePath(ctx.projectId, owner.state.id), "POST", body));
    expect(first.status).toBe(200);
    owner.state.counters = countersOf(first.body.receipt!);
    expect((await owner.append([line("after")])).status).toBe(200);
    const retry = await parse(await owner.call(syncedSessionReplacePath(ctx.projectId, owner.state.id), "POST", body));
    expect(retry.status).toBe(200);
    expect(retry.body.receipt).toEqual(first.body.receipt!);
    expect((await owner.archive()).body.lines).toHaveLength(3);
    const changed = await parse(await owner.call(syncedSessionReplacePath(ctx.projectId, owner.state.id), "POST", { ...body, meta: meta("different") }));
    expect(changed.status).toBe(409);
    expect(changed.body.error!.code).toBe("idempotency-conflict");
  });

  test("a context write retried with the same operationId returns the first receipt, even after the session moved on", async () => {
    const owner = client(ctx);
    await owner.create();
    const body = owner.contextBody([line("window")]);
    const first = await parse(await owner.call(syncedSessionContextPath(ctx.projectId, owner.state.id), "POST", body));
    expect(first.status).toBe(200);
    owner.state.counters = countersOf(first.body.receipt!);
    expect((await owner.putContext(owner.contextBody([line("newer")]))).status).toBe(200);
    const retry = await parse(await owner.call(syncedSessionContextPath(ctx.projectId, owner.state.id), "POST", body));
    expect(retry.status).toBe(200);
    expect(retry.body.receipt).toEqual(first.body.receipt!);
    expect((await owner.context()).body.lines[0]!.content).toBe("newer");
  });

  test("the write timestamp of a line may differ on retry and nothing else may", async () => {
    const owner = client(ctx);
    await owner.create();
    const body = owner.appendBody([line("same", 1)]);
    const first = await owner.sendAppend(body);
    const restamped = await parse(await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "POST", { ...body, lines: [line("same", 2)] }));
    expect(restamped.status).toBe(200);
    expect(restamped.body.receipt).toEqual(first.body.receipt!);
    const edited = await parse(await owner.call(syncedSessionAppendPath(ctx.projectId, owner.state.id), "POST", { ...body, lines: [line("edited", 1)] }));
    expect(edited.status).toBe(409);
  });
});
