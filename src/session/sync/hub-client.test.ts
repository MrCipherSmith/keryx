import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  EMPTY_ARCHIVE_DIGEST,
  EMPTY_CONTEXT_DIGEST,
  contextDigest,
  extendPrefixDigest,
  projectSessionSyncSettingsPath,
  syncedSessionAppendPath,
  syncedSessionPath,
  syncedSessionVisibilityPath,
  syncedSessionsListPath,
  syncedSessionsPath,
  type AppendRequest,
  type SessionLine,
  type SyncedSessionMeta,
} from "../../hub/session-sync/contract";
import { bearer, createSyncHarness, origin, type SyncHarness } from "../../hub/session-sync/hub-harness.test-support";
import {
  HUB_SYNC_MAX_ANSWER_BYTES,
  HUB_SYNC_MAX_HISTORY_ANSWER_BYTES,
  HUB_SYNC_MAX_LIST_ANSWER_BYTES,
  HUB_SYNC_REQUEST_TIMEOUT_MS,
  HubSyncClient,
  HubSyncRequestError,
  HubSyncTokenMissingError,
  HubSyncTransportError,
  type HubSyncFetch,
} from "./hub-client";

/**
 * The Hub client against the real Hub application in this process. Hub answers
 * are never invented here; the only stand-ins are for what sits between the
 * client and the Hub (a connection that fails, a request that never answers, an
 * intermediary that answers in the Hub's place).
 */

const INSTALLATION = "installation-client";
const meta = (): SyncedSessionMeta => ({
  title: "client session", provider: "fixture-provider", model: "fixture-model",
  createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z",
  messageCounts: { context: 1, archive: 1 }, compactionCount: 0,
  git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: false },
});
const line = (text: string): SessionLine => ({ role: "user", content: text, ts: "2026-12-06T10:00:00.000Z" });
const fold = (lines: readonly SessionLine[], from = EMPTY_ARCHIVE_DIGEST): string => lines.reduce(extendPrefixDigest, from);

type Seen = { url: string; init: RequestInit };

let h: SyncHarness;
let projectId: string;
let token: string;
let seen: Seen[] = [];

/** Every request goes to the real application; `seen` keeps what the client handed to fetch. */
const toHub: HubSyncFetch = (input, init) => {
  seen.push({ url: input, init });
  return h.app.fetch(new Request(input, init));
};

const clientWith = (fetch: HubSyncFetch = toHub, tokenOf: () => string | undefined = () => token, hubUrl = origin): HubSyncClient =>
  new HubSyncClient({ hubUrl, projectId, token: tokenOf, fetch });

async function caught(work: () => Promise<unknown>): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to throw");
}

/** Everything reachable from an error as text: its message and every own field. */
const textOf = (error: unknown): string => `${String((error as Error).message)}\n${JSON.stringify(error, Object.getOwnPropertyNames(error as object))}`;

beforeAll(async () => {
  h = createSyncHarness({ prefix: "hub-client-" });
  const person = await h.signIn();
  const created = await h.call("/hub/v1/projects", "POST", { ...person.headers, "Idempotency-Key": randomUUID() }, { name: "Client" });
  expect(created.status).toBeLessThan(300);
  projectId = ((await created.json()) as { id: string }).id;
  token = (await h.createValue(person)).value;
});

afterAll(() => h?.close());

// Each test reads only the requests it made itself, whichever test ran before it.
beforeEach(() => {
  seen = [];
});

describe("requests", () => {
  test("every request carries the bearer token, refuses redirects and has a timeout signal; a body is JSON", async () => {
    const client = clientWith();
    await client.projectSettings();
    const { session } = await client.createSession({ installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "laptop", projectPath: "/work/repo", meta: meta() });

    expect(seen.map((entry) => `${entry.init.method} ${entry.url}`)).toEqual([
      `GET ${origin}${projectSessionSyncSettingsPath(projectId)}`,
      `POST ${origin}${syncedSessionsPath(projectId)}`,
    ]);
    for (const { init } of seen) {
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${token}`);
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
    expect((seen[0]!.init.headers as Record<string, string>)["Content-Type"]).toBeUndefined();
    expect(seen[0]!.init.body).toBeUndefined();
    expect((seen[1]!.init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
    expect(JSON.parse(seen[1]!.init.body as string)).toMatchObject({ installationId: INSTALLATION, machineLabel: "laptop" });
    expect(session.visibility).toBe("private");
  });

  test("the timeout asked for is 30 seconds", async () => {
    const asked: number[] = [];
    const client = new HubSyncClient({ hubUrl: origin, projectId, token: () => token, fetch: toHub, timeoutSignal: (ms) => { asked.push(ms); return new AbortController().signal; } });
    await client.projectSettings();
    expect(asked).toEqual([30_000]);
    expect(HUB_SYNC_REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  test("the token is read for each request, and a trailing slash of the Hub URL does not double", async () => {
    let reads = 0;
    const client = clientWith(toHub, () => { reads += 1; return token; }, `${origin}/`);
    await client.projectSettings();
    await client.projectSettings();
    expect(reads).toBe(2);
    expect(seen[0]!.url).toBe(`${origin}${projectSessionSyncSettingsPath(projectId)}`);
  });

  test("with no token nothing is sent", async () => {
    for (const absent of [undefined, ""]) {
      const error = await caught(() => clientWith(toHub, () => absent).projectSettings());
      expect(error).toBeInstanceOf(HubSyncTokenMissingError);
    }
    expect(seen).toEqual([]);
  });
});

describe("routes against the real Hub", () => {
  test("settings, create, append, replace, context and the reads round-trip", async () => {
    const client = clientWith();
    const settings = await client.projectSettings();
    expect(settings).toMatchObject({ enabled: true, hubEnabled: true, projectEnabled: true, canOwn: true });
    expect(settings.limits.maxLineBytes).toBeGreaterThan(0);

    const request = { installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "laptop", projectPath: "/work/repo", meta: meta() };
    const first = await client.createSession(request);
    expect(first.created).toBe(true);
    expect(first.session).toMatchObject({ generation: 0, nextSeq: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST, contextVersion: 0, contextDigest: EMPTY_CONTEXT_DIGEST });
    const again = await client.createSession(request);
    expect(again).toMatchObject({ created: false, session: { id: first.session.id } });
    const id = first.session.id;

    const lines = [line("one"), line("two"), line("three")];
    const appended = await client.append(id, {
      operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_ARCHIVE_DIGEST,
      lines, resultPrefixDigest: fold(lines), meta: meta(),
    });
    expect(appended).toMatchObject({ sessionId: id, generation: 0, nextSeq: 3, acceptedLines: 3, prefixDigest: fold(lines), uploadComplete: true });

    const window = [line("window")];
    const context = await client.uploadContext(id, { operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, context: { contextVersion: 1, lines: window, digest: contextDigest(window) } });
    expect(context).toMatchObject({ contextVersion: 1, contextDigest: contextDigest(window), acceptedLines: 0 });
    expect(await client.readContext(id)).toEqual({ generation: 0, contextVersion: 1, digest: contextDigest(window), lines: window });

    const page = await client.readArchive(id, { fromSeq: 1, limit: 1 });
    expect(page).toEqual({ generation: 0, fromSeq: 1, lines: [{ seq: 1, line: lines[1]! }], nextSeq: 2, hasMore: true });
    expect((await client.readArchive(id)).lines.map((entry) => entry.line)).toEqual(lines);

    const replaced = await client.replace(id, {
      operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, lines: [line("rewritten")], resultPrefixDigest: fold([line("rewritten")]),
      context: { contextVersion: 2, lines: window }, meta: meta(),
    });
    expect(replaced).toMatchObject({ generation: 1, nextSeq: 1, contextVersion: 2 });
    expect(await client.getSession(id)).toMatchObject({ id, generation: 1, nextSeq: 1, ownerId: expect.any(String), visibility: "private" });
  });
});

describe("list, visibility and delete", () => {
  const create = (client: HubSyncClient, label: string) =>
    client.createSession({ installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: label, projectPath: "/work/repo", meta: meta() });

  test("listSessions pages with the cursor the Hub gave and sends the query in the route builder's form", async () => {
    const client = clientWith();
    const made = [await create(client, "list-a"), await create(client, "list-b"), await create(client, "list-c")].map((answer) => answer.session.id);
    seen = [];
    const first = await client.listSessions({ limit: 1 });
    expect(first.sessions).toHaveLength(1);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(seen.map((entry) => `${entry.init.method} ${entry.url}`)).toEqual([`GET ${origin}${syncedSessionsListPath(projectId, { limit: 1 })}`]);

    const ids: string[] = [];
    for (let cursor: string | undefined; ; ) {
      const page = await client.listSessions({ limit: 1, ...(cursor !== undefined ? { cursor } : {}) });
      ids.push(...page.sessions.map((session) => session.id));
      cursor = page.nextCursor;
      if (cursor === undefined) break;
    }
    for (const id of made) expect(ids).toContain(id);
    expect(new Set(ids).size).toBe(ids.length);

    seen = [];
    await client.listSessions();
    expect(seen[0]!.url).toBe(`${origin}${syncedSessionsPath(projectId)}`);
  });

  test("setVisibility answers the session as the Hub now holds it", async () => {
    const client = clientWith();
    const { session } = await create(client, "visibility");
    seen = [];
    const shared = await client.setVisibility(session.id, "project");
    expect(shared).toMatchObject({ id: session.id, visibility: "project" });
    expect(seen.map((entry) => `${entry.init.method} ${entry.url}`)).toEqual([`POST ${origin}${syncedSessionVisibilityPath(projectId, session.id)}`]);
    expect(JSON.parse(seen[0]!.init.body as string)).toEqual({ visibility: "project" });
    expect(await client.setVisibility(session.id, "private")).toMatchObject({ visibility: "private" });
    expect(await client.getSession(session.id)).toMatchObject({ visibility: "private" });
  });

  test("deleteSession answers the tombstone, and a later read is a 410 with it", async () => {
    const client = clientWith();
    const { session } = await create(client, "delete");
    seen = [];
    const tombstone = await client.deleteSession(session.id);
    expect(tombstone).toMatchObject({ id: session.id, projectId, deleted: true, deletedBy: "owner" });
    expect(seen.map((entry) => `${entry.init.method} ${entry.url}`)).toEqual([`DELETE ${origin}${syncedSessionPath(projectId, session.id)}`]);
    const refusal = (await caught(() => client.getSession(session.id))) as HubSyncRequestError;
    expect(refusal).toMatchObject({ status: 410, code: "session-deleted" });
  });

  test("the three methods share the request path: no token sends nothing, a refusal is a request error, the token is in no error", async () => {
    const calls = [
      (client: HubSyncClient) => client.listSessions(),
      (client: HubSyncClient) => client.setVisibility(randomUUID(), "project"),
      (client: HubSyncClient) => client.deleteSession(randomUUID()),
    ];
    for (const call of calls) expect(await caught(() => call(clientWith(toHub, () => undefined)))).toBeInstanceOf(HubSyncTokenMissingError);
    expect(seen).toEqual([]);

    await calls[0]!(clientWith());
    for (const call of calls.slice(1)) {
      const refusal = (await caught(() => call(clientWith()))) as HubSyncRequestError;
      expect(refusal).toMatchObject({ status: 404, code: "not-found" });
      expect(textOf(refusal)).not.toContain(token);
    }
    expect(seen.map((entry) => entry.init.method)).toEqual(["GET", "POST", "DELETE"]);
    for (const { init } of seen) {
      expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${token}`);
      expect(init.redirect).toBe("error");
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  test("a list answer may be larger than an answer of counters; a delete answer that is not a tombstone is a transport error", async () => {
    const list = JSON.stringify({ sessions: [] });
    const large: HubSyncFetch = async () => new Response(`${list}${" ".repeat(2 * HUB_SYNC_MAX_ANSWER_BYTES)}`, { status: 200 });
    expect(await clientWith(large).listSessions()).toEqual({ sessions: [] });
    // A page of the list is metadata: its cap is its own, below the cap of a page of history.
    expect(HUB_SYNC_MAX_LIST_ANSWER_BYTES).toBeLessThan(HUB_SYNC_MAX_HISTORY_ANSWER_BYTES);
    const overTheListCap: HubSyncFetch = async () => new Response("{}", { status: 200, headers: { "Content-Length": String(HUB_SYNC_MAX_LIST_ANSWER_BYTES + 1) } });
    const tooLong = await caught(() => clientWith(overTheListCap).listSessions());
    expect(tooLong).toBeInstanceOf(HubSyncTransportError);
    expect((tooLong as Error).message).toContain(`an answer longer than ${HUB_SYNC_MAX_LIST_ANSWER_BYTES} bytes`);
    const notATombstone: HubSyncFetch = async () => new Response(JSON.stringify({ tombstone: { id: "s", deleted: true, deletedAt: "yesterday" } }), { status: 200 });
    const error = await caught(() => clientWith(notATombstone).deleteSession("s"));
    expect(error).toBeInstanceOf(HubSyncTransportError);
    expect((error as HubSyncTransportError).reason).toBe("invalid-response");
  });
});

describe("refusals", () => {
  const stale = (id: string): AppendRequest => ({
    operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, expectedNextSeq: 7, expectedPrefixDigest: EMPTY_ARCHIVE_DIGEST,
    lines: [line(`SECRET-BODY-MARKER for ${id}`)],
  });

  test("a stale expectation is a request error with the status, the code and the Hub's counters", async () => {
    const client = clientWith();
    const { session } = await client.createSession({ installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "laptop", projectPath: "/work/repo", meta: meta() });
    const error = await caught(() => client.append(session.id, stale(session.id)));
    expect(error).toBeInstanceOf(HubSyncRequestError);
    const refusal = error as HubSyncRequestError;
    expect(refusal).toMatchObject({ status: 409, code: "stale-expectation", limit: undefined, tombstone: undefined });
    expect(refusal.current).toEqual({ generation: 0, nextSeq: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST, contextVersion: 0, contextDigest: EMPTY_CONTEXT_DIGEST, uploadComplete: true });
    expect(refusal.message).toContain("409 stale-expectation");
    expect(refusal.message).toContain(`POST ${syncedSessionAppendPath(projectId, session.id)}`);
    expect(textOf(refusal)).not.toContain(token);
    expect(textOf(refusal)).not.toContain("SECRET-BODY-MARKER");
  });

  test("a deleted session is 410 with the tombstone", async () => {
    const client = clientWith();
    const { session } = await client.createSession({ installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "laptop", projectPath: "/work/repo", meta: meta() });
    expect((await h.call(syncedSessionPath(projectId, session.id), "DELETE", bearer(token))).status).toBe(200);
    const refusal = (await caught(() => client.getSession(session.id))) as HubSyncRequestError;
    expect(refusal).toBeInstanceOf(HubSyncRequestError);
    expect(refusal).toMatchObject({ status: 410, code: "session-deleted", tombstone: { id: session.id, deleted: true, deletedBy: "owner" } });
    expect(refusal.tombstone!.deletedAt).toBe(new Date(refusal.tombstone!.deletedAt).toISOString());
  });

  test("a tombstone is taken only with short identifiers and a time that is a timestamp", async () => {
    // What answers here stands in for anything that is not the Hub of this repository: the client trusts no string of it.
    const tombstone = { id: "session-1", projectId: "project-1", ownerId: "person-1", deleted: true, deletedAt: "2030-01-02T03:04:05.678Z", deletedBy: "owner" };
    const answering = (sent: Record<string, unknown>): HubSyncFetch => async () =>
      new Response(JSON.stringify({ error: { code: "session-deleted", message: "deleted", tombstone: sent } }), { status: 410 });
    const taken = async (sent: Record<string, unknown>): Promise<unknown> =>
      ((await caught(() => clientWith(answering(sent)).getSession("session-1"))) as HubSyncRequestError).tombstone;

    expect(await taken(tombstone)).toEqual(tombstone);
    expect(await taken({ ...tombstone, deletedAt: "2030-01-02T03:04:05+02:00" })).toMatchObject({ deletedAt: "2030-01-02T03:04:05+02:00" });
    // A time that is anything else would be written into the stop message as it stands.
    for (const deletedAt of ["yesterday\nSession sync: synced", `2030-01-02T03:04:05Z${"x".repeat(5000)}`, "", 5]) {
      expect(await taken({ ...tombstone, deletedAt })).toBeUndefined();
    }
    for (const key of ["id", "projectId", "ownerId"] as const) {
      expect(await taken({ ...tombstone, [key]: "i".repeat(201) })).toBeUndefined();
      expect(await taken({ ...tombstone, [key]: "" })).toBeUndefined();
      expect(await taken({ ...tombstone, [key]: "i".repeat(200) })).toMatchObject({ [key]: "i".repeat(200) });
    }
    // The refusal itself stands either way.
    expect(await caught(() => clientWith(answering({ ...tombstone, deletedAt: "soon" })).getSession("session-1"))).toMatchObject({ status: 410, code: "session-deleted" });
  });

  test("an unknown token is 401 unauthorized and the token is in no part of the error", async () => {
    const unknown = `kxp_${"u".repeat(43)}`;
    const refusal = (await caught(() => clientWith(toHub, () => unknown).projectSettings())) as HubSyncRequestError;
    expect(refusal).toMatchObject({ status: 401, code: "unauthorized" });
    expect(textOf(refusal)).not.toContain(unknown);
  });

  test("an unknown session is 404 not-found", async () => {
    const refusal = (await caught(() => clientWith().readContext(randomUUID()))) as HubSyncRequestError;
    expect(refusal).toMatchObject({ status: 404, code: "not-found" });
  });

  test("a line over the Hub's limit is 413 with the limit", async () => {
    const small = createSyncHarness({ prefix: "hub-client-limits-", config: () => ({ sessionSync: { maxLineBytes: 200 } }) });
    try {
      const person = await small.signIn();
      const created = await small.call("/hub/v1/projects", "POST", { ...person.headers, "Idempotency-Key": randomUUID() }, { name: "Small" });
      const smallProject = ((await created.json()) as { id: string }).id;
      const value = (await small.createValue(person)).value;
      const client = new HubSyncClient({ hubUrl: origin, projectId: smallProject, token: () => value, fetch: (input, init) => small.app.fetch(new Request(input, init)) });
      const { session } = await client.createSession({ installationId: INSTALLATION, localSessionId: "local-limit", machineLabel: "laptop", projectPath: "/work/repo", meta: meta() });
      const refusal = (await caught(() => client.append(session.id, {
        operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_ARCHIVE_DIGEST, lines: [line("x".repeat(400))],
      }))) as HubSyncRequestError;
      expect(refusal).toMatchObject({ status: 413, code: "sync-limit-exceeded", limit: { kind: "line-bytes", max: 200 } });
      expect(refusal.limit!.actual).toBeGreaterThan(200);
    } finally {
      small.close();
    }
  });

  test("an answer that is not the Hub's error shape is a request error without a code", async () => {
    // An intermediary in front of the Hub answers in its place.
    const gateway: HubSyncFetch = async () => new Response("<html>bad gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } });
    const refusal = (await caught(() => clientWith(gateway).projectSettings())) as HubSyncRequestError;
    expect(refusal).toBeInstanceOf(HubSyncRequestError);
    expect(refusal).toMatchObject({ status: 502, code: undefined, current: undefined });
  });
});

describe("transport failures", () => {
  test("a fetch that throws is a transport error; the token in the thrown message is cut out", async () => {
    const broken: HubSyncFetch = async () => { throw new TypeError(`connection refused while sending Bearer ${token}`); };
    const error = await caught(() => clientWith(broken).projectSettings());
    expect(error).toBeInstanceOf(HubSyncTransportError);
    expect(error).not.toBeInstanceOf(HubSyncRequestError);
    expect((error as HubSyncTransportError).reason).toBe("network");
    expect((error as Error).message).toContain("connection refused");
    expect(textOf(error)).not.toContain(token);
    expect((error as Error).cause).toBeUndefined();
  });

  test("a request that never answers ends with the timeout signal as a transport error", async () => {
    const controller = new AbortController();
    const never: HubSyncFetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
        controller.abort(new DOMException("The operation timed out.", "TimeoutError"));
      });
    const client = new HubSyncClient({ hubUrl: origin, projectId, token: () => token, fetch: never, timeoutSignal: () => controller.signal });
    const error = await caught(() => client.projectSettings());
    expect(error).toBeInstanceOf(HubSyncTransportError);
    expect((error as HubSyncTransportError).reason).toBe("timeout");
  });

  test("an answer is read up to a byte cap and no further: a longer one is a transport error", async () => {
    const settings = JSON.stringify({ hubEnabled: true });
    // Within the cap: read whole.
    const padded: HubSyncFetch = async () => new Response(`${settings}${" ".repeat(HUB_SYNC_MAX_ANSWER_BYTES - settings.length)}`, { status: 200 });
    expect(await clientWith(padded).projectSettings()).toMatchObject({ hubEnabled: true });

    // One byte over, with and without a declared length, as a success and as a refusal.
    for (const status of [200, 500]) {
      const over: HubSyncFetch = async () => new Response(`${settings}${" ".repeat(HUB_SYNC_MAX_ANSWER_BYTES)}`, { status });
      const declared: HubSyncFetch = async () => new Response("{}", { status, headers: { "Content-Length": String(HUB_SYNC_MAX_ANSWER_BYTES + 1) } });
      for (const answer of [over, declared]) {
        const error = await caught(() => clientWith(answer).projectSettings());
        expect(error).toBeInstanceOf(HubSyncTransportError);
        expect((error as HubSyncTransportError).reason).toBe("invalid-response");
        expect((error as Error).message).toContain(`an answer longer than ${HUB_SYNC_MAX_ANSWER_BYTES} bytes`);
      }
    }

    // A body that never ends is abandoned once the cap is passed, not read until the request times out.
    let pulled = 0;
    let cancelled = false;
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    const endless: HubSyncFetch = async () =>
      new Response(new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; controller.enqueue(chunk); }, cancel() { cancelled = true; } }, { highWaterMark: 0 }), { status: 200 });
    const error = await caught(() => clientWith(endless).projectSettings());
    expect((error as HubSyncTransportError).reason).toBe("invalid-response");
    expect(pulled).toBeGreaterThan(HUB_SYNC_MAX_ANSWER_BYTES / chunk.byteLength);
    expect(pulled).toBeLessThan(2 * (HUB_SYNC_MAX_ANSWER_BYTES / chunk.byteLength) + 2);
    expect(cancelled).toBe(true);

    // A page of history may be far larger than an answer of counters.
    const page = JSON.stringify({ lines: [], nextSeq: 0, hasMore: false });
    const large: HubSyncFetch = async () => new Response(`${page}${" ".repeat(2 * HUB_SYNC_MAX_ANSWER_BYTES)}`, { status: 200 });
    expect(await clientWith(large).readArchive("session-1")).toMatchObject({ lines: [], nextSeq: 0, hasMore: false });
    expect(HUB_SYNC_MAX_HISTORY_ANSWER_BYTES).toBeGreaterThan(2 * HUB_SYNC_MAX_ANSWER_BYTES);

    // A refusal holds an error and no history: on the routes with the larger caps it is still read up to the small one.
    const refusedWithin: HubSyncFetch = async () => new Response(JSON.stringify({ error: { code: "not-found", message: "gone" } }), { status: 404 });
    for (const read of [(client: HubSyncClient) => client.readArchive("session-1"), (client: HubSyncClient) => client.readContext("session-1"), (client: HubSyncClient) => client.listSessions()]) {
      expect(await caught(() => read(clientWith(refusedWithin)))).toMatchObject({ status: 404, code: "not-found" });
      for (const refusedOver of [
        (async () => new Response(" ".repeat(HUB_SYNC_MAX_ANSWER_BYTES + 1), { status: 500 })) as HubSyncFetch,
        (async () => new Response("{}", { status: 500, headers: { "Content-Length": String(HUB_SYNC_MAX_ANSWER_BYTES + 1) } })) as HubSyncFetch,
      ]) {
        const refusal = await caught(() => read(clientWith(refusedOver)));
        expect(refusal).toBeInstanceOf(HubSyncTransportError);
        expect((refusal as Error).message).toContain(`an answer longer than ${HUB_SYNC_MAX_ANSWER_BYTES} bytes`);
      }
    }
  });

  test("a success status with a body that is not a JSON object is a transport error", async () => {
    for (const body of ["<html>captive portal</html>", "[]", "null"]) {
      const portal: HubSyncFetch = async () => new Response(body, { status: 200 });
      const error = await caught(() => clientWith(portal).projectSettings());
      expect(error).toBeInstanceOf(HubSyncTransportError);
      expect((error as HubSyncTransportError).reason).toBe("invalid-response");
    }
  });
});
