import { expect } from "bun:test";
import { randomUUID } from "node:crypto";
import type { RemoteSocketData } from "../remote-v2";
import {
  EMPTY_ARCHIVE_DIGEST, extendPrefixDigest, syncedSessionAppendPath, syncedSessionsPath,
  type AppendRequest, type CreateSyncedSessionRequest, type SessionLine, type SyncedSession, type SyncedSessionMeta,
} from "./contract";
import { bearer, origin, type Person, type SyncHarness } from "./hub-harness.test-support";

/**
 * Helpers shared by the browser-path library tests: a request shaped the way the web client sends it,
 * a session seeded the way a shell syncs it, and a machine that is enrolled and online so a live share works.
 */

export type Web = (path: string, method?: string, body?: unknown) => Promise<Response>;

const CLIENT_HEADERS = { Origin: origin, "X-Requested-With": "XMLHttpRequest" };
const INSTALLATION = "installation-one";

/** A request the way the web client sends it: a Hub origin, the CSRF marker, and an Idempotency-Key unless it is a GET. */
export const browserCall = (h: SyncHarness, headers: Record<string, string>): Web => (path, method = "GET", body) =>
  h.call(path, method, { ...headers, ...CLIENT_HEADERS, ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }) }, body);

/** The session cookie of the sign-in; the Access edge adds the signed assertion to every request the browser makes, which the Hub checks beside the cookie. */
export const cookieCall = (h: SyncHarness, person: Person): Web => browserCall(h, { Cookie: person.cookie, "Cf-Access-Jwt-Assertion": person.jwt });

export const sessionMeta = (title: string): SyncedSessionMeta => ({
  title, provider: "fake", model: "fake-model", createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z",
  messageCounts: { user: 1, assistant: 1 }, compactionCount: 0,
  git: { remote: "https://git.example/team/repo.git", branch: "main", head: "a".repeat(40), dirty: false },
});
export const sessionLine = (text: string): SessionLine => ({ type: "message", role: "user", content: text, ts: 1_700_000_000_000 });

/** Seeds a session the way a shell syncs it: personal token, create then append two lines with a context window. Private unless asked. */
export async function seedSession(h: SyncHarness, projectId: string, personalToken: string, visibility: "private" | "project" = "private"): Promise<{ id: string; title: string }> {
  const sync = browserCall(h, bearer(personalToken));
  const title = `library-${randomUUID()}`;
  const create: CreateSyncedSessionRequest = {
    installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "owner laptop", projectPath: "/work/repo", meta: sessionMeta(title), visibility,
  };
  const created = await sync(syncedSessionsPath(projectId), "POST", create);
  expect(created.status).toBe(201);
  const id = ((await created.json()) as { session: SyncedSession }).session.id;
  const lines = [sessionLine("first"), sessionLine("second")];
  const append: AppendRequest = {
    operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_ARCHIVE_DIGEST,
    lines, resultPrefixDigest: lines.reduce(extendPrefixDigest, EMPTY_ARCHIVE_DIGEST), context: { contextVersion: 1, lines: [sessionLine("window")] },
  };
  expect((await sync(syncedSessionAppendPath(projectId, id), "POST", append)).status).toBe(200);
  return { id, title };
}

const NativeWebSocket = WebSocket as unknown as { new (url: string, options: Bun.WebSocketOptions): WebSocket };

/** Hub in front of the harness application on a real port, only for the machine WebSocket a live share needs; everything else keeps going through the harness. */
export async function onlineMachine(h: SyncHarness, ownerWeb: Web, projectId: string): Promise<{ machineId: string; secret: string; /** The loopback address the Hub answers on. */ origin: string; close(): void }> {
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
  return { ...machine, origin: server.url.origin, close: () => { socket.close(); void server.stop(true); } };
}
