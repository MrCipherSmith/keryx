import { expect } from "bun:test";
import { randomUUID } from "node:crypto";
import type { Control, FrameOf } from "../../remote-control/protocol";
import type { LiveShellReply, LiveShellUpdate } from "../../remote-control/live-shell";
import type { RemoteSocketData } from "../remote-v2";
import { admittedSession, appliedController, publishCapabilities, success, type Fixture } from "../remote-v2/fixture.test-support";
import { createSyncHarness, origin as hubOrigin, type Person, type SyncHarness } from "../session-sync/hub-harness.test-support";
import type { HubServerConfig } from "../server";
import type { PushLocale, PushMessageType, PushNotice } from "./contract";
import { decryptJson, registerDevice, type FakeSubscription, type PushFetchStub, type RecordedPush } from "./push-receiver.test-support";

/**
 * A Hub with per-person sign-in and an injected clock (the session-sync
 * harness) that an enrolled machine can also reach: HTTP calls go to the
 * application in process, the machine's WebSocket crosses a real local socket.
 *
 * The object has the shape of the remote-control network fixture, so its
 * session helpers (`admittedSession`, `appliedController`) work on it unchanged.
 */

const NativeWebSocket = WebSocket as unknown as { new (url: string, options: Bun.WebSocketOptions): WebSocket };

/** Recognisable texts planted in everything a push must never carry. */
export const PLANTED = {
  machine: "PLANTED-MACHINE-NAME",
  title: "PLANTED-SHELL-TITLE",
  message: "PLANTED-MESSAGE-TEXT",
  reply: "PLANTED-ASSISTANT-REPLY",
  preview: "PLANTED-PREVIEW-TEXT",
  tool: "planted_tool",
  summary: "PLANTED-APPROVAL-SUMMARY",
  reason: "PLANTED-APPROVAL-REASON",
} as const;

export const DEFAULT_ROLES = [
  { email: "owner@example.com", role: "operator" },
  { email: "other@example.com", role: "operator" },
  { email: "leaver@example.com", role: "operator" },
  { email: "reviewer@example.com", role: "reviewer" },
];

export type MachineHub = Fixture & {
  h: SyncHarness;
  /** The person who created the project; `cookie` is theirs. */
  owner: Person;
  signIn(claims: { sub: string; email: string }): Promise<Person>;
  /** Waits until no push is queued or in flight. */
  settle(): Promise<void>;
};

export type MachineHubOptions = { prefix: string; fetch: PushFetchStub; push?: HubServerConfig["push"]; roles?: unknown };

export async function createMachineHub(options: MachineHubOptions): Promise<MachineHub> {
  const h = createSyncHarness({
    prefix: options.prefix, roles: options.roles ?? DEFAULT_ROLES,
    config: () => ({ pushDependencies: { fetch: options.fetch }, ...(options.push ? { push: options.push } : {}) }),
  });
  const app = h.app;
  const server = Bun.serve<RemoteSocketData>({
    websocket: app.websocket!, hostname: "127.0.0.1", port: 0, // Present: the Hub server application always has a socket handler.
    fetch: (request, bunServer) => (new URL(request.url).pathname.endsWith("/socket") && app.upgrade ? app.upgrade(request, bunServer) : app.fetch(request)),
  });
  const sockets: WebSocket[] = [];
  const people = new Map<string, Person>();

  const call: Fixture["call"] = (path, callOptions = {}) => {
    const method = callOptions.method ?? "GET";
    const headers: Record<string, string> = {};
    if (callOptions.cookie) {
      headers.Cookie = callOptions.cookie;
      const person = people.get(callOptions.cookie);
      if (person) headers["Cf-Access-Jwt-Assertion"] = person.jwt;
    }
    if (callOptions.token) headers.Authorization = `Bearer ${callOptions.token}`;
    if (callOptions.origin !== null) headers.Origin = callOptions.origin ?? hubOrigin;
    if (method !== "GET") headers["Idempotency-Key"] = callOptions.key ?? randomUUID();
    return h.call(path, method, headers, callOptions.body);
  };
  const signIn: MachineHub["signIn"] = async (claims) => {
    const person = await h.signIn(claims);
    people.set(person.cookie, person);
    return person;
  };
  const owner = await signIn({ sub: "human-1", email: "owner@example.com" });
  const cookie = owner.cookie;
  const project = await success<{ id: string; version: number }>(await call("/hub/v1/projects", { method: "POST", cookie, body: { name: "Push trigger tests" } }));

  const enroll: Fixture["enroll"] = async (projects = [project.id]) => {
    const pairing = await success<{ pairingId: string; code: string; expiresAt: string }>(await call("/hub/v2/machines/pairings", { method: "POST", cookie, body: { displayName: PLANTED.machine, projectIds: projects } }));
    const machine = await success<{ machineId: string; secret: string }>(await call("/hub/v2/machines/enroll", { method: "POST", body: { code: pairing.code, agentVersion: "test-v2", ledgerId: "ledger-1" } }));
    return { ...machine, pairing };
  };
  // The machine peer of the remote-control fixture, pointed at this Hub's socket.
  const connect: Fixture["connect"] = async (machine) => {
    const socket = new NativeWebSocket(`ws://127.0.0.1:${server.port}/hub/v2/machines/socket`, { protocols: ["keryx.hub.machine.v2"], headers: { Authorization: `Bearer ${machine.secret}` } });
    sockets.push(socket);
    const pending: { type: string; resolve: (frame: Record<string, unknown>) => void; timer: ReturnType<typeof setTimeout> }[] = [];
    const frames: Record<string, unknown>[] = [];
    socket.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data)) as Record<string, unknown>;
      const index = pending.findIndex((waiter) => waiter.type === frame.type);
      if (index < 0) { frames.push(frame); return; }
      const waiter = pending.splice(index, 1)[0]!; // Present: the index was just found.
      clearTimeout(waiter.timer);
      waiter.resolve(frame);
    });
    const next = (type: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
      const index = frames.findIndex((frame) => frame.type === type);
      if (index >= 0) { resolve(frames.splice(index, 1)[0]!); return; } // Present: the index was just found.
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${type}`)), 1500);
      pending.push({ type, resolve, timer });
    });
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("Machine upgrade failed")), { once: true });
    });
    let epoch = 0;
    const send = (type: string, payload: unknown) => socket.send(JSON.stringify({ v: 2, type, messageId: randomUUID(), epoch, payload }));
    send("hello", { machineId: machine.machineId, ledgerId: "ledger-1", daemonId: "daemon-1", agentVersion: "test-v2", capabilities: ["keryx-native-v1"], lastHubSequence: 0, runCursors: [], sessionCursors: [] });
    const welcome = await next("welcome");
    epoch = welcome.epoch as number;
    return { socket, next, send, epoch, pendingFrames() { return [...frames]; } };
  };

  return {
    h, owner, signIn, dataDir: h.config.dataDir, server, origin: hubOrigin, cookie, project, call, enroll, connect,
    login: () => Promise.reject(new Error("This Hub signs people in one by one: use signIn")),
    settle: () => app.push!.settle(), // Present: the Hub server application always carries push.
    async close() {
      for (const socket of sockets) socket.close();
      app.closeTransports?.();
      await server.stop(true);
      h.close();
    },
  };
}

export type SharedShell = {
  shellId: string;
  machine: { machineId: string; secret: string };
  /** Path of the shell for a person: `/hub/v2/projects/<project>/live-shells/<shell>`. */
  detailPath: string;
  /** The machine's poll: the base state with `patch` over it. */
  post(patch?: Partial<LiveShellUpdate>): Promise<Response>;
  /** A poll that must succeed; returns the Hub's reply. */
  update(patch?: Partial<LiveShellUpdate>): Promise<LiveShellReply>;
  /** The terminal's next poll with nothing changed: the last state again, without its acknowledgement. */
  beat(): Promise<void>;
  /** The terminal ends the share itself. */
  remove(): Promise<Response>;
};

/** Enrols a machine, brings it online with one mapped checkout and prepares a shell on it; nothing is posted yet. */
export async function shareShell(hub: MachineHub): Promise<SharedShell> {
  const machine = await hub.enroll();
  const peer = await hub.connect(machine);
  await publishCapabilities(hub, peer);
  const shellId = randomUUID();
  const machinePath = `/hub/v2/machines/${machine.machineId}/live-shells/${shellId}`;
  const base: LiveShellUpdate = { projectId: hub.project.id, checkoutId: "checkout", title: PLANTED.title, busy: false };
  let last: Partial<LiveShellUpdate> = {};
  const post: SharedShell["post"] = (patch = {}) => {
    const { ack: _ack, ...state } = patch;
    last = state;
    return hub.call(machinePath, { method: "POST", origin: null, token: machine.secret, body: { ...base, ...patch } });
  };
  return {
    shellId, machine, post,
    beat: async () => { await success(await post(last)); },
    detailPath: `/hub/v2/projects/${hub.project.id}/live-shells/${shellId}`,
    update: async (patch) => success<LiveShellReply>(await post(patch)),
    remove: () => hub.call(machinePath, { method: "DELETE", origin: null, token: machine.secret }),
  };
}

/** A turn that is running, with every planted text in the update. */
export function busyTurn(turnId: string = randomUUID()): Partial<LiveShellUpdate> {
  return { busy: true, turnId, preview: `${PLANTED.preview} and more`, messages: [{ role: "user", text: PLANTED.message }, { role: "assistant", text: PLANTED.reply }] };
}

export function plantedApproval(id: string = randomUUID()): NonNullable<NonNullable<LiveShellUpdate["context"]>["approval"]> {
  return { id, tool: PLANTED.tool, summary: PLANTED.summary, reason: PLANTED.reason, canAnswer: true };
}

/** A Hub-started session with a turn the machine has been handed; the run is still `dispatching`. */
export async function startedTurn(hub: MachineHub) {
  const s = await admittedSession(hub);
  const lease = await appliedController(hub, s);
  const turn = await success<Control["TurnReceipt"]>(await hub.call(`${s.path}/messages`, {
    method: "POST", cookie: hub.cookie,
    body: {
      expectedSessionVersion: lease.sessionVersion, expectedConfigVersion: 1, text: PLANTED.message, interpretation: "literal-message", busyPolicy: "reject",
      controller: { controllerLeaseId: lease.lease.controllerLeaseId, expectedControllerVersion: lease.lease.version }, association: { mode: "ad-hoc", profileConsentVersion: 1 },
    },
  }));
  const command = (await s.peer.next("command")).payload as FrameOf<"command">["payload"];
  const sessionId = s.session.sessionId;
  const runId = turn.runId;
  if (runId === null) throw new Error("The accepted message started no run");
  const common = { runId, projectId: hub.project.id, checkoutId: "checkout", sessionId, turnId: turn.turnId, observedAt: new Date().toISOString() };
  const nativeIdentity = { sessionId, turnId: turn.turnId, daemonId: "daemon-1", supervisorHandleId: "supervisor" };
  /** Sends one run event and waits for the Hub's answer to it: an acknowledgement, or an error frame. */
  const runEvent = async (localSeq: number, event: Record<string, unknown>, answer: "run-event-ack" | "error" = "run-event-ack"): Promise<Record<string, unknown>> => {
    s.peer.send("run-event", { ...common, localSeq, ...event });
    return s.peer.next(answer);
  };
  const state = (localSeq: number, value: string, answer?: "run-event-ack" | "error") =>
    runEvent(localSeq, { kind: "state", state: value, reasonCode: "none", ...(["received", "starting"].includes(value) ? {} : { nativeIdentity }) }, answer);
  /** Moves the run to `running`: local sequences 1 to 3. */
  const running = async (): Promise<void> => { for (const [index, value] of ["received", "starting", "running"].entries()) await state(index + 1, value); };
  return { s, turn, command, sessionId, runId, runEvent, state, running };
}

/**
 * Lets `milliseconds` pass on the Hub's clock while the shells keep polling:
 * a shell that stays silent for 15 seconds is retired, so the clock moves in
 * shorter steps with an unchanged poll of every shell after each.
 */
export async function elapse(hub: MachineHub, milliseconds: number, shells: readonly Pick<SharedShell, "beat">[]): Promise<void> {
  for (let left = milliseconds; left > 0; left -= 10_000) {
    hub.h.advance(Math.min(left, 10_000));
    for (const shell of shells) await shell.beat();
  }
}

export type Device = { person: Person; subscription: FakeSubscription; lang: PushLocale; id: string };

/** Registers one device for the person. */
export async function device(hub: MachineHub, person: Person, lang: PushLocale = "en"): Promise<Device> {
  const registered = await registerDevice(hub.h, person, undefined, { locale: lang });
  return { person, subscription: registered.subscription, lang, id: registered.device.id };
}

const PAYLOAD_KEYS = ["id", "kind", "lang", "projectId", "type", "v"];

/**
 * Decrypts every push the device received and checks the payload rule on each:
 * exactly the six keys, the device's language, and none of the planted texts.
 * Returns, in order, the types of those that are about the `expected` session.
 */
export function received(requests: readonly RecordedPush[], target: Device, expected: Omit<PushNotice, "type">): PushMessageType[] {
  const payloads = requests.filter((request) => request.url === target.subscription.endpoint).map((request) => {
    const payload = decryptJson(request, target.subscription) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(PAYLOAD_KEYS);
    expect(payload).toMatchObject({ v: 1, projectId: expected.projectId, lang: target.lang });
    const text = JSON.stringify(payload);
    for (const planted of [...Object.values(PLANTED), "Persistent session", "Push trigger tests"]) expect(text).not.toContain(planted);
    return payload;
  });
  return payloads.filter((payload) => payload.kind === expected.kind && payload.id === expected.id).map((payload) => payload.type as PushMessageType);
}
