import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  EMPTY_ARCHIVE_DIGEST,
  EMPTY_CONTEXT_DIGEST,
  contextDigest,
  extendPrefixDigest,
  projectSessionSyncSettingsPath,
  syncedSessionAppendPath,
  syncedSessionPath,
  syncedSessionsPath,
  type AppendRequest,
  type SessionLine,
  type SyncedSessionMeta,
} from "../../hub/session-sync/contract";
import { bearer, createSyncHarness, origin, type SyncHarness } from "../../hub/session-sync/hub-harness.test-support";
import {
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
let seen: Seen[];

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

describe("requests", () => {
  test("every request carries the bearer token, refuses redirects and has a timeout signal; a body is JSON", async () => {
    seen = [];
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
    seen = [];
    const asked: number[] = [];
    const client = new HubSyncClient({ hubUrl: origin, projectId, token: () => token, fetch: toHub, timeoutSignal: (ms) => { asked.push(ms); return new AbortController().signal; } });
    await client.projectSettings();
    expect(asked).toEqual([30_000]);
    expect(HUB_SYNC_REQUEST_TIMEOUT_MS).toBe(30_000);
  });

  test("the token is read for each request, and a trailing slash of the Hub URL does not double", async () => {
    seen = [];
    let reads = 0;
    const client = clientWith(toHub, () => { reads += 1; return token; }, `${origin}/`);
    await client.projectSettings();
    await client.projectSettings();
    expect(reads).toBe(2);
    expect(seen[0]!.url).toBe(`${origin}${projectSessionSyncSettingsPath(projectId)}`);
  });

  test("with no token nothing is sent", async () => {
    seen = [];
    for (const absent of [undefined, ""]) {
      const error = await caught(() => clientWith(toHub, () => absent).projectSettings());
      expect(error).toBeInstanceOf(HubSyncTokenMissingError);
    }
    expect(seen).toEqual([]);
  });
});

describe("routes against the real Hub", () => {
  test("settings, create, append, replace, context and the reads round-trip", async () => {
    seen = [];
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

  test("a success status with a body that is not a JSON object is a transport error", async () => {
    for (const body of ["<html>captive portal</html>", "[]", "null"]) {
      const portal: HubSyncFetch = async () => new Response(body, { status: 200 });
      const error = await caught(() => clientWith(portal).projectSettings());
      expect(error).toBeInstanceOf(HubSyncTransportError);
      expect((error as HubSyncTransportError).reason).toBe("invalid-response");
    }
  });
});
