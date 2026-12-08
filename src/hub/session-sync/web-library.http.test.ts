import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RemoteSocketData } from "../contracts";
import {
  EMPTY_ARCHIVE_DIGEST, extendPrefixDigest, syncedSessionAppendPath, syncedSessionArchivePath, syncedSessionContextPath, syncedSessionPath, syncedSessionsPath,
  syncedSessionVisibilityPath,
  type AppendRequest, type CreateSyncedSessionRequest, type SessionLine, type SetVisibilityRequest, type SyncedSession, type SyncedSessionMeta,
} from "./contract";
import { bearer, createSyncHarness, origin, type Person, type SyncHarness } from "./hub-harness.test-support";

/**
 * The browser path to synced sessions (hub-session-sync phase 4b): every
 * request here is shaped the way apps/hub-web/src/api/client.ts sends it, the
 * session cookie of a per-person sign-in, the Hub origin, X-Requested-With, and
 * an Idempotency-Key on every request that is not a GET. Sessions are seeded
 * through the sync routes the way a shell does (personal token), then read and
 * changed through the cookie.
 *
 * AC5: private by default is enforced by the Hub on this path, and a refusal for
 * a private session is the answer for an identifier that does not exist.
 * AC6 (partial): a stored session stays listed and readable regardless of any live
 * share of the project: the live shell leaves the live list, the library still lists
 * the session and still returns its archive. AC-32 is not proven here: the live shell
 * and the stored session are unrelated objects in this phase.
 */

type Reader = { name: string; call: Web };
type Web = (path: string, method?: string, body?: unknown) => Promise<Response>;
type Answer = { status: number; body: { error?: { code: string; message: string }; sessions?: SyncedSession[]; session?: SyncedSession; lines?: unknown[] } };

const CLIENT_HEADERS = { Origin: origin, "X-Requested-With": "XMLHttpRequest" };
const LIVE_PROJECT = (projectId: string): string => `/hub/v2/projects/${projectId}/live-shells`;
const INSTALLATION = "installation-one";

let h: SyncHarness;
let projectId: string;
let owner: Person;
let other: Person;
let ownerToken: string;
let ownerWeb: Web;
let otherWeb: Web;
let operatorWeb: Web;
let agentWeb: Web;

/** A request the way the web client sends it: a Hub origin, the CSRF marker, and an Idempotency-Key unless it is a GET. */
const browser = (headers: Record<string, string>): Web => (path, method = "GET", body) =>
  h.call(path, method, { ...headers, ...CLIENT_HEADERS, ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }) }, body);
/** The session cookie of the sign-in; the Access edge adds the signed assertion to every request the browser makes, which the Hub checks beside the cookie. */
const cookieOf = (person: Person): Web => browser({ Cookie: person.cookie, "Cf-Access-Jwt-Assertion": person.jwt });

beforeAll(async () => {
  h = createSyncHarness({
    prefix: "hub-web-library-",
    roles: [{ email: "owner@example.com", role: "operator" }, { email: "member@example.com", role: "operator" }],
  });
  owner = await h.signIn();
  other = await h.signIn({ sub: "person-b", email: "member@example.com" });
  ownerWeb = cookieOf(owner);
  otherWeb = cookieOf(other);
  const project = await ownerWeb("/hub/v1/projects", "POST", { name: "Web library" });
  expect(project.status).toBeLessThan(300);
  projectId = ((await project.json()) as { id: string }).id;
  ownerToken = (await h.createValue(owner, { name: "owner laptop" })).value;

  // A browser session of the shared bootstrap token, and an agent bearer token: neither is a person.
  const login = await h.call("/hub/v1/session", "POST", { Origin: origin }, { token: h.config.operatorToken });
  expect(login.status).toBe(200);
  operatorWeb = browser({ Cookie: login.headers.get("set-cookie")!.split(";")[0]! });
  agentWeb = browser(bearer(h.config.agentToken));
});
afterAll(() => { h?.close(); });

const meta = (title: string): SyncedSessionMeta => ({
  title, provider: "fake", model: "fake-model", createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z",
  messageCounts: { user: 1, assistant: 1 }, compactionCount: 0,
  git: { remote: "https://git.example/team/repo.git", branch: "main", head: "a".repeat(40), dirty: false },
});
const line = (text: string): SessionLine => ({ type: "message", role: "user", content: text, ts: 1_700_000_000_000 });

/** Seeds a session the way a shell syncs it: personal token, create then append two lines with a context window. Private unless asked. */
async function seed(visibility: "private" | "project" = "private"): Promise<{ id: string; title: string }> {
  const sync = browser(bearer(ownerToken));
  const title = `library-${randomUUID()}`;
  const create: CreateSyncedSessionRequest = {
    installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "owner laptop", projectPath: "/work/repo", meta: meta(title), visibility,
  };
  const created = await sync(syncedSessionsPath(projectId), "POST", create);
  expect(created.status).toBe(201);
  const id = ((await created.json()) as { session: SyncedSession }).session.id;
  const lines = [line("first"), line("second")];
  const append: AppendRequest = {
    operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_ARCHIVE_DIGEST,
    lines, resultPrefixDigest: lines.reduce(extendPrefixDigest, EMPTY_ARCHIVE_DIGEST), context: { contextVersion: 1, lines: [line("window")] },
  };
  expect((await sync(syncedSessionAppendPath(projectId, id), "POST", append)).status).toBe(200);
  return { id, title };
}

async function answer(response: Response): Promise<Answer> {
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}
const code = (a: Answer): string => `${a.status} ${a.body.error?.code ?? "ok"}`;

const READ_AND_OWNER_ROUTES = ["list", "get", "archive", "context", "visibility", "delete"] as const;
type RouteName = (typeof READ_AND_OWNER_ROUTES)[number];

/**
 * One route for one session id, as the library page calls it. The visibility route asks for `wanted`
 * ("project" unless told otherwise): a caller that targets a session already shared as "project" passes
 * "private", so a wrongly allowed call would change state and the `ownerView` check after it would show it.
 */
function route(web: Web, name: RouteName, id: string, wanted: "private" | "project" = "project"): Promise<Answer> {
  const path = {
    list: syncedSessionsPath(projectId), get: syncedSessionPath(projectId, id), archive: syncedSessionArchivePath(projectId, id),
    context: syncedSessionContextPath(projectId, id), visibility: syncedSessionVisibilityPath(projectId, id), delete: syncedSessionPath(projectId, id),
  }[name];
  const method = name === "visibility" ? "POST" : name === "delete" ? "DELETE" : "GET";
  const body = name === "visibility" ? ({ visibility: wanted } satisfies SetVisibilityRequest) : undefined;
  return web(path, method, body).then(answer);
}
const listed = async (web: Web, id: string): Promise<boolean> => (await route(web, "list", id)).body.sessions!.some((session) => session.id === id);

/** The owner's view of a session through the cookie: proves a refused call left it untouched. */
async function ownerView(id: string): Promise<{ visibility: string; archiveLines: number }> {
  const session = await route(ownerWeb, "get", id);
  const archive = await route(ownerWeb, "archive", id);
  expect(session.status).toBe(200);
  expect(archive.status).toBe(200);
  return { visibility: session.body.session!.visibility, archiveLines: archive.body.lines!.length };
}

describe("AC5: another signed-in person on the browser path", () => {
  test("the owner's own cookie reads, shares and un-shares, so a refusal below is about the actor and not the request shape", async () => {
    const { id } = await seed();
    expect(await listed(ownerWeb, id)).toBe(true);
    expect([(await route(ownerWeb, "get", id)).status, (await route(ownerWeb, "archive", id)).status, (await route(ownerWeb, "context", id)).status]).toEqual([200, 200, 200]);
    expect((await route(ownerWeb, "visibility", id)).body.session!.visibility).toBe("project");
    expect((await ownerWeb(syncedSessionVisibilityPath(projectId, id), "POST", { visibility: "private" })).status).toBe(200);
    expect((await ownerWeb(syncedSessionPath(projectId, id), "DELETE")).status).toBe(200);
  });

  test("a private session is not listed, and every read and owner route answers exactly as for an identifier that does not exist", async () => {
    const { id, title } = await seed();
    const missing = randomUUID();
    for (const name of READ_AND_OWNER_ROUTES) {
      if (name === "list") continue;
      const refused = await route(otherWeb, name, id);
      const absent = await route(otherWeb, name, missing);
      expect(`${name}: ${code(refused)}`).toBe(`${name}: 404 not-found`);
      expect(`${name}: ${code(absent)}`).toBe(`${name}: 404 not-found`);
      // The same status, the same code and the same words: the refusal says nothing about the session.
      expect({ name, refused: { ...refused.body.error, message: refused.body.error!.message.replaceAll(id, "<id>") } })
        .toEqual({ name, refused: { ...absent.body.error, message: absent.body.error!.message.replaceAll(missing, "<id>") } });
      expect(JSON.stringify(refused.body)).not.toContain(title);
    }
    expect(await listed(otherWeb, id)).toBe(false);
    expect(await ownerView(id)).toEqual({ visibility: "private", archiveLines: 2 });
  });

  test("once the owner shares it the other person can list and read it, and still cannot change or delete it", async () => {
    const { id } = await seed();
    expect((await ownerWeb(syncedSessionVisibilityPath(projectId, id), "POST", { visibility: "project" } satisfies SetVisibilityRequest)).status).toBe(200);

    expect(await listed(otherWeb, id)).toBe(true);
    for (const name of ["get", "archive", "context"] as const) expect(`${name}: ${code(await route(otherWeb, name, id))}`).toBe(`${name}: 200 ok`);
    expect((await route(otherWeb, "archive", id)).body.lines).toHaveLength(2);

    for (const name of ["visibility", "delete"] as const) expect(`${name}: ${code(await route(otherWeb, name, id, "private"))}`).toBe(`${name}: 403 not-owner`);
    // Neither refused call changed anything.
    expect(await ownerView(id)).toEqual({ visibility: "project", archiveLines: 2 });
  });

  test("made private again, the other person cannot list or read it and is refused as for a missing identifier", async () => {
    const { id } = await seed("project");
    expect(await listed(otherWeb, id)).toBe(true);
    expect((await ownerWeb(syncedSessionVisibilityPath(projectId, id), "POST", { visibility: "private" } satisfies SetVisibilityRequest)).status).toBe(200);

    expect(await listed(otherWeb, id)).toBe(false);
    for (const name of ["get", "archive", "context", "visibility", "delete"] as const) expect(`${name}: ${code(await route(otherWeb, name, id))}`).toBe(`${name}: 404 not-found`);
    expect(await ownerView(id)).toEqual({ visibility: "private", archiveLines: 2 });
  });

  test("a deleted session is gone for the other person and is not revived by their refused delete", async () => {
    const { id } = await seed("project");
    expect((await ownerWeb(syncedSessionPath(projectId, id), "DELETE")).status).toBe(200);
    expect(await listed(otherWeb, id)).toBe(false);
    for (const name of ["get", "archive", "context"] as const) expect(`${name}: ${code(await route(otherWeb, name, id))}`).toBe(`${name}: 404 not-found`);
    // The other person's refused delete and visibility change on the tombstone are answered as for a missing identifier ...
    for (const name of ["delete", "visibility"] as const) expect(`${name}: ${code(await route(otherWeb, name, id, "private"))}`).toBe(`${name}: 404 not-found`);
    // ... and revive nothing: the owner still reads the tombstone and the session is not listed for the owner.
    for (const name of ["get", "archive", "context"] as const) expect(`owner ${name}: ${code(await route(ownerWeb, name, id))}`).toBe(`owner ${name}: 410 session-deleted`);
    expect(await listed(ownerWeb, id)).toBe(false);
    expect(await listed(otherWeb, id)).toBe(false);
  });

  test("a request without the person's cookie is not a reader of a private session either", async () => {
    const { id } = await seed();
    const anonymous = browser({});
    const answers = await Promise.all(["get", "archive", "context"].map((name) => route(anonymous, name as RouteName, id)));
    for (const a of answers) expect([401, 403]).toContain(a.status);
  });
});

describe("AC5: the bootstrap browser session and an agent token are readers of a project session and non-readers of a private one", () => {
  const readers = (): Reader[] => [{ name: "bootstrap-token browser session", call: operatorWeb }, { name: "agent token", call: agentWeb }];

  test("project-visible: both list and read it, and neither may change or delete it", async () => {
    const { id } = await seed("project");
    for (const { name, call } of readers()) {
      expect(await listed(call, id)).toBe(true);
      for (const route_ of ["get", "archive", "context"] as const) expect(`${name} ${route_}: ${code(await route(call, route_, id))}`).toBe(`${name} ${route_}: 200 ok`);
      expect((await route(call, "archive", id)).body.lines).toHaveLength(2);
      for (const route_ of ["visibility", "delete"] as const) expect(`${name} ${route_}: ${code(await route(call, route_, id, "private"))}`).toBe(`${name} ${route_}: 403 not-owner`);
    }
    expect(await ownerView(id)).toEqual({ visibility: "project", archiveLines: 2 });
  });

  test("private: both see nothing, and every other route is refused as for a missing identifier", async () => {
    const { id } = await seed();
    for (const { name, call } of readers()) {
      expect(await listed(call, id)).toBe(false);
      for (const route_ of ["get", "archive", "context", "visibility", "delete"] as const) {
        expect(`${name} ${route_}: ${code(await route(call, route_, id))}`).toBe(`${name} ${route_}: 404 not-found`);
        expect(`${name} ${route_} (missing): ${code(await route(call, route_, randomUUID()))}`).toBe(`${name} ${route_} (missing): 404 not-found`);
      }
    }
    expect(await ownerView(id)).toEqual({ visibility: "private", archiveLines: 2 });
  });
});

// ---------------------------------------------------------------------------
// AC6
// ---------------------------------------------------------------------------

const NativeWebSocket = WebSocket as unknown as { new (url: string, options: Bun.WebSocketOptions): WebSocket };

/** Hub in front of the harness application on a real port, only for the machine WebSocket a live share needs; everything else keeps going through the harness. */
async function onlineMachine(): Promise<{ machineId: string; secret: string; close(): void }> {
  const app = h.app;
  const server = Bun.serve<RemoteSocketData>({
    websocket: app.websocket!, hostname: "127.0.0.1", port: 0,
    fetch: (request, srv) => new URL(request.url).pathname.endsWith("/socket") && app.upgrade ? app.upgrade(request, srv) : app.fetch(request),
  });
  const pairing = await ownerWeb("/hub/v2/machines/pairings", "POST", { displayName: "Share machine", projectIds: [projectId] });
  expect(pairing.status).toBe(200);
  const { code: pairingCode } = (await pairing.json()) as { code: string };
  const enrolled = await h.call("/hub/v2/machines/enroll", "POST", { Origin: origin }, { code: pairingCode, agentVersion: "test-v2", ledgerId: "ledger-1" });
  expect(enrolled.status).toBe(200);
  const machine = (await enrolled.json()) as { machineId: string; secret: string };

  const socket = new NativeWebSocket(`${server.url.origin.replace("http", "ws")}/hub/v2/machines/socket`, { protocols: ["keryx.hub.machine.v2"], headers: { Authorization: `Bearer ${machine.secret}` } });
  const frames: Record<string, unknown>[] = [];
  const waiters: { type: string; resolve: (frame: Record<string, unknown>) => void }[] = [];
  socket.addEventListener("message", (event) => {
    const frame = JSON.parse(String(event.data)) as Record<string, unknown>;
    const at = waiters.findIndex((waiter) => waiter.type === frame.type);
    if (at >= 0) waiters.splice(at, 1)[0]!.resolve(frame); else frames.push(frame);
  });
  const next = (type: string): Promise<Record<string, unknown>> => new Promise((resolve, reject) => {
    const at = frames.findIndex((frame) => frame.type === type);
    if (at >= 0) { resolve(frames.splice(at, 1)[0]!); return; }
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), 3000);
    waiters.push({ type, resolve: (frame) => { clearTimeout(timer); resolve(frame); } });
  });
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Machine upgrade failed")), { once: true });
  });
  let epoch = 0;
  const send = (type: string, payload: unknown): void => socket.send(JSON.stringify({ v: 2, type, messageId: randomUUID(), epoch, payload }));
  send("hello", { machineId: machine.machineId, ledgerId: "ledger-1", daemonId: "daemon-1", agentVersion: "test-v2", capabilities: ["keryx-native-v1"], lastHubSequence: 0, runCursors: [], sessionCursors: [] });
  epoch = (await next("welcome")).epoch as number;
  send("inventory", { inventoryVersion: 1, checkouts: [{ projectId, checkoutId: "checkout", localBindingId: "binding", label: "Share checkout", headSha: "b".repeat(40), clean: true, available: true, busy: false, agentProfiles: [] }] });
  send("heartbeat", { daemonId: "daemon-1" });
  await next("heartbeat-ack");
  return { ...machine, close: () => { socket.close(); void server.stop(true); } };
}

describe("AC6: a stored session is independent of the live shares of its project", () => {
  // This does NOT prove AC-32 (a live-shared session with sync on, once ended, stays readable in the library).
  // The live shell shared below and the stored session read afterwards are two unrelated objects: no link
  // between a live shell and its stored copy exists in this phase. Proving AC-32 needs one session that is
  // both live-shared and synced, end to end (planned with P6, which gives a live share a Hub session id).
  test("a stored session stays listed and readable whether or not a live shell of the project is shared or ended", async () => {
    const { id } = await seed("project");
    const machine = await onlineMachine();
    try {
      const shellId = randomUUID();
      const machinePath = `/hub/v2/machines/${machine.machineId}/live-shells/${shellId}`;
      const machineCall = (method: string, body?: unknown): Promise<Response> =>
        h.call(machinePath, method, { Authorization: `Bearer ${machine.secret}`, "Idempotency-Key": randomUUID() }, body);
      const liveList = async (web: Web): Promise<string[]> => {
        const response = await web(LIVE_PROJECT(projectId));
        expect(response.status).toBe(200);
        return ((await response.json()) as { shells: { id: string }[] }).shells.map((shell) => shell.id);
      };

      expect(await liveList(otherWeb)).not.toContain(shellId);
      const shared = await machineCall("POST", { projectId, checkoutId: "checkout", title: "Shared shell", busy: false });
      expect(shared.status).toBe(200);
      expect(await liveList(ownerWeb)).toContain(shellId);
      expect(await liveList(otherWeb)).toContain(shellId);
      expect(await listed(otherWeb, id)).toBe(true);

      expect((await machineCall("DELETE")).status).toBe(200);
      expect(await liveList(ownerWeb)).not.toContain(shellId);
      expect(await liveList(otherWeb)).not.toContain(shellId);
      expect((await h.call(`${LIVE_PROJECT(projectId)}/${shellId}`, "GET", { Cookie: other.cookie, "Cf-Access-Jwt-Assertion": other.jwt, ...CLIENT_HEADERS })).status).toBe(404);

      for (const web of [ownerWeb, otherWeb]) {
        expect(await listed(web, id)).toBe(true);
        const archive = await route(web, "archive", id);
        expect(code(archive)).toBe("200 ok");
        expect(archive.body.lines).toHaveLength(2);
        expect((await route(web, "get", id)).body.session).toMatchObject({ id, visibility: "project", nextSeq: 2 });
      }
    } finally {
      machine.close();
    }
  });
});
