// The shell profile's opt-in Hub share, driven in-process against a fake Hub: an HTTP server that
// records every request and answers the machine poll. The real-Hub integration is a separate suite.

import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, writeSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistantRequestsJournalPath } from "../assistant/paths";
import type { ApprovalMeta } from "../commands/agent";
import type { PermissionMode } from "../commands/permission-mode";
import type { NormalizedEvent, ProviderPort } from "../harness/provider/types";
import { allowCheckout, saveEnrollment } from "../lib/hub-machine/config";
import { LINKED_PROJECTS_PATH } from "../lib/linked-projects";
import { liveShellContextHeader, liveShellStreamHeader, liveShellSyncedHeader, type LiveShellCommand } from "../remote-control/live-shell";
import { liveShellTurnOriginHeader, type LiveShellOriginUpdate } from "../remote-control/live-shell-origin";
import { MachineError } from "../lib/hub-machine/errors";
import { hubShareMessages, hubShareOpenFailure, hubShareUsage } from "../tui/remote-control-text";
import { AcpHubShares, trackHubPreview, type AcpHubShareDeps, type AcpHubShareTurn } from "./hub-share";
import { ACP_PERMISSION_OPTION_IDS } from "./permission";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_AGENT_METHODS, ACP_CLIENT_METHODS, KERYX_HUB_SHARE_TURN_UPDATE, KERYX_HUB_SHARE_UPDATE, type AcpPermissionOption } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { isUpdate, removeFixtureFiles, shellHarness, textRound, toolRound, updateOf, updates, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 30_000;
const POLL_MS = 20;
const text = hubShareMessages("desktop");
afterEach(removeFixtureFiles);
/** The fake token the transport's own tests use; assembled so no scanner reads it as a credential. */
const FIXTURE_TOKEN = "ghp_" + "a1B".repeat(12);

type Post = { readonly raw: string; readonly update: LiveShellOriginUpdate };

/** A Hub that records what a machine sends it. `until` settles on the request that makes it true. */
function fakeHub() {
  const posts: Post[] = [];
  const queue: LiveShellCommand[] = [];
  const waiters: Array<{ done: () => boolean; resolve: () => void }> = [];
  const state = { deletes: 0, failing: false, requests: 0, holdDeletes: false, refusing: false, refused: 0, dropping: false, dropped: 0, announceTurnOrigin: false };
  const stopped = Promise.withResolvers<void>();
  const settle = (): void => {
    for (const waiter of [...waiters]) {
      if (!waiter.done()) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  const serve = (port: number) => Bun.serve({
    hostname: "127.0.0.1",
    port,
    async fetch(request) {
      // Refused with an answer: the request arrives and the Hub says no.
      if (state.refusing) {
        state.refused += 1;
        settle();
        return new Response("refused", { status: 503 });
      }
      state.requests += 1;
      if (request.method === "DELETE") {
        state.deletes += 1;
        settle();
        // A Hub that takes the removal and never answers it.
        if (state.holdDeletes) await stopped.promise;
        return new Response(null, { status: 204 });
      }
      const raw = await request.text();
      posts.push({ raw, update: JSON.parse(raw) as LiveShellOriginUpdate });
      const failing = state.failing;
      settle();
      if (failing) return new Response("unavailable", { status: 500 });
      const headers: Record<string, string> = { [liveShellContextHeader]: "1", [liveShellStreamHeader]: "1", [liveShellSyncedHeader]: "1" };
      if (state.announceTurnOrigin) headers[liveShellTurnOriginHeader] = "1";
      return Response.json({ command: queue.shift() ?? null }, { headers });
    },
  });
  const server = serve(0);
  // The machine talks to this door, which passes every byte on to the Hub behind it. While `dropping`, it
  // closes each connection without a byte in answer, so the machine's request fails as a request to a Hub
  // that is gone does. The door stays bound throughout, so no other process can take the port meanwhile.
  const open = new Set<Socket>();
  const door = createServer((socket) => {
    if (state.dropping) {
      state.dropped += 1;
      socket.destroy();
      settle();
      return;
    }
    const upstream = connect(server.port as number, "127.0.0.1");
    open.add(socket);
    socket.on("close", () => { open.delete(socket); upstream.destroy(); });
    socket.on("error", () => undefined);
    upstream.on("close", () => socket.destroy());
    upstream.on("error", () => socket.destroy());
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  door.listen(0, "127.0.0.1");
  const origin = `http://127.0.0.1:${(door.address() as AddressInfo).port}`;
  const until = (done: () => boolean): Promise<void> =>
    done() ? Promise.resolve() : new Promise((resolve) => waiters.push({ done, resolve }));
  return {
    origin,
    posts,
    state,
    until,
    /** The next poll delivers `command`. */
    send: (command: LiveShellCommand): void => { queue.push(command); },
    last: (): LiveShellOriginUpdate | undefined => posts.at(-1)?.update,
    /** No request gets an answer from now on: connections in use are cut, and each new one is closed at once. */
    unreachable: (): void => {
      state.dropping = true;
      for (const socket of open) socket.destroy();
    },
    /** Every request is answered 503 from now on. */
    refuse: (): void => { state.refusing = true; },
    /** Answers again. */
    reachable: (): void => {
      state.dropping = false;
      state.refusing = false;
    },
    stop: async (): Promise<void> => {
      stopped.resolve();
      for (const socket of open) socket.destroy();
      await new Promise<void>((resolve) => door.close(() => resolve()));
      await server.stop(true);
    },
  };
}

const operationId = (): string => randomBytes(32).toString("hex");

interface Shared {
  readonly h: ShellHarness;
  readonly hub: ReturnType<typeof fakeHub>;
  readonly sessionId: string;
  readonly command: (args: string) => Promise<Frame>;
  readonly states: () => unknown[];
  readonly close: () => Promise<void>;
}

/** A shell-profile connection whose project is enrolled with the fake Hub, with one new session. */
async function sharedSession(options: { rounds?: readonly Round[]; provider?: ProviderPort; enroll?: boolean; profile?: "editor" | "shell"; storedMode?: PermissionMode; trashHome?: string; assistantDir?: string } = {}): Promise<Shared> {
  const hub = fakeHub();
  const root = mkdtempSync(path.join(tmpdir(), "keryx-acp-hub-share-"));
  const configDir = path.join(root, "config");
  mkdirSync(configDir, { mode: 0o700 });
  const h = shellHarness({
    ...(options.rounds !== undefined ? { rounds: options.rounds } : {}),
    ...(options.profile !== undefined ? { profile: options.profile } : {}),
    ...(options.storedMode !== undefined ? { storedMode: options.storedMode } : {}),
    serverOptions: {
      ...(options.trashHome !== undefined ? { trash: { home: options.trashHome, platform: "darwin" as const } } : {}),
      shellConfigDir: configDir,
      hubSharePollMsTestOnly: POLL_MS,
      ...(options.assistantDir !== undefined ? { assistant: { dir: options.assistantDir, relayAvailable: () => false } } : {}),
      ...(options.provider !== undefined ? { provider: options.provider } : {}),
    },
  });
  expect(Bun.spawnSync(["git", "-C", h.projectDir, "init", "-q"]).exitCode).toBe(0);
  if (options.enroll !== false) {
    saveEnrollment(configDir, { hubUrl: hub.origin, machineId: "machine-1", secret: "s".repeat(43) });
    allowCheckout(configDir, { projectId: "project-1", checkoutId: "checkout-1", cwd: h.projectDir, profileId: "profile-1" });
  }
  await h.initialize();
  const { sessionId } = await h.newSession();
  const command = (args: string): Promise<Frame> => {
    const id = h.request(KERYX_ACP_EXTENSION_METHODS.command, { sessionId, name: "remote-control", args });
    return h.waitFor((f) => f.id === id && f.method === undefined);
  };
  const states = (): unknown[] =>
    updates(h.frames, KERYX_HUB_SHARE_UPDATE).map((update) => (update["hubShare"] as { state?: unknown } | undefined)?.state);
  return {
    h, hub, sessionId, command, states,
    close: async () => {
      await h.end();
      await hub.stop();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

const stateIs = (wanted: string) => (frame: Frame): boolean =>
  isUpdate(KERYX_HUB_SHARE_UPDATE)(frame) && (updateOf(frame)["hubShare"] as { state?: unknown } | undefined)?.state === wanted;

/** Turns the share on and waits until the client is told it is shared. */
async function shareOn(s: Shared): Promise<void> {
  const reply = await s.command("hub on");
  expect(reply.result?.["text"]).toBe(`${text.starting}\n`);
  // The client reads the state it holds when the answer arrives: `connecting` is sent before the answer.
  const connecting = s.h.frames.findIndex(stateIs("connecting"));
  expect(connecting).toBeGreaterThanOrEqual(0);
  expect(connecting).toBeLessThan(s.h.frames.indexOf(reply));
  await s.h.waitFor(stateIs("shared"));
}

const isAsk = (frame: Frame): boolean => frame.method === ACP_CLIENT_METHODS.sessionRequestPermission;
const approvalOf = (hub: Shared["hub"]) => hub.last()?.context?.approval;
const ackOf = (hub: Shared["hub"], id: string) => hub.posts.map((post) => post.update.ack).find((ack) => ack?.id === id);
const answer = (optionId: string) => ({ result: { outcome: { outcome: "selected", optionId } } });
const runLog = (s: Shared): string => path.join(s.h.projectDir, "runs.log");
const COUNTED_COMMAND = "echo ran >> runs.log";

describe("AC2 — nothing is shared before the opt-in, and the share ends with it", () => {
  test("a new and a reloaded session send nothing until hub on; hub off deletes the advertisement and stops polling", async () => {
    const s = await sharedSession({ rounds: [textRound("first answer")] });
    try {
      const promptId = s.h.prompt(s.sessionId, "hello");
      await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      const loadId = s.h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId: s.sessionId, cwd: s.h.projectDir, mcpServers: [] });
      await s.h.waitFor((f) => f.id === loadId && f.method === undefined);
      expect((await s.command("hub status")).result?.["text"]).toBe(`${text.off}\n`);
      expect((await s.command("hub")).result?.["text"]).not.toContain("Hub sharing is on");
      expect((await s.command("hub sideways")).result?.["text"]).toBe(`${hubShareUsage}\n`);
      expect(s.hub.state.requests).toBe(0);
      expect(s.states()).toEqual([]);

      await shareOn(s);
      expect(s.states()).toEqual(["connecting", "shared"]);
      expect(s.hub.posts[0]?.update.title).toBe(`Keryx desktop · ${s.sessionId.slice(0, 8)}`);
      expect(s.hub.posts[0]?.update.messages).toEqual([{ role: "user", text: "hello" }, { role: "assistant", text: "first answer" }]);
      // Already on: the switch answers its status and opens no second share.
      expect((await s.command("hub on")).result?.["text"]).toBe(`${text.on}\n`);
      expect((await s.command("hub status")).result?.["text"]).toBe(`${text.on}\n`);

      // A reload of the held session is told the state again, with no new opt-in.
      const before = s.states().length;
      const reloadId = s.h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId: s.sessionId, cwd: s.h.projectDir, mcpServers: [] });
      await s.h.waitFor((f) => f.id === reloadId && f.method === undefined);
      await s.h.waitFor((f) => stateIs("shared")(f) && s.h.frames.filter(isUpdate(KERYX_HUB_SHARE_UPDATE)).indexOf(f) >= before);

      expect((await s.command("hub off")).result?.["text"]).toBe(`${text.turnedOff}\n`);
      await s.hub.until(() => s.hub.state.deletes === 1);
      expect(s.states().at(-1)).toBe("off");
      const sent = s.hub.state.requests;
      // Nothing can announce "no further poll": several poll intervals pass, and the count must not move.
      await Bun.sleep(POLL_MS * 6);
      expect((await s.command("hub status")).result?.["text"]).toBe(`${text.off}\n`);
      expect(s.hub.state.requests).toBe(sent);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);

  test("the end of the connection ends the share: the Hub is told and the client sees off", async () => {
    const s = await sharedSession();
    try {
      await shareOn(s);
      await s.h.end();
      expect(s.hub.state.deletes).toBe(1);
      expect(s.states().at(-1)).toBe("off");
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);

  test("releasing the shared session ends its share while the connection stays open", async () => {
    const trashHome = mkdtempSync(path.join(tmpdir(), "keryx-acp-hub-trash-"));
    const s = await sharedSession({ rounds: [textRound("first answer")], trashHome });
    try {
      const promptId = s.h.prompt(s.sessionId, "hello");
      await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      await shareOn(s);
      // Moving a held session to the trash releases it first; the connection and its other work go on.
      const trashId = s.h.request(KERYX_ACP_EXTENSION_METHODS.sessionTrash, { sessionId: s.sessionId, cwd: s.h.projectDir });
      const trashed = await s.h.waitFor((f) => f.id === trashId && f.method === undefined);
      expect(trashed.error).toBeUndefined();
      expect(s.hub.state.deletes).toBe(1);
      expect(s.states()).toEqual(["connecting", "shared", "off"]);
      const sent = s.hub.state.requests;
      // Nothing can announce "no further poll": several poll intervals pass, and the count must not move.
      await Bun.sleep(POLL_MS * 6);
      expect(s.hub.state.requests).toBe(sent);
    } finally {
      await s.close();
      rmSync(trashHome, { recursive: true, force: true });
    }
  }, TIMEOUT_MS);

  test("a folder that is not enrolled answers the terminal's sentence and stays off", async () => {
    const s = await sharedSession({ enroll: false });
    try {
      expect((await s.command("hub on")).result?.["text"]).toBe(`${text.notEnrolled}\n`);
      expect((await s.command("hub status")).result?.["text"]).toBe(`${text.off}\n`);
      expect(s.states()).toEqual([]);
      expect(s.hub.state.requests).toBe(0);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);

  test("each reason a share cannot open has its own answer", () => {
    expect(hubShareOpenFailure(text, new MachineError("hub-checkout-not-enrolled"))).toBe(text.notEnrolled);
    expect(hubShareOpenFailure(text, new MachineError("hub-checkout-ambiguous"))).toBe(text.ambiguousCheckout);
    expect(hubShareOpenFailure(text, new MachineError("invalid-enrollment"))).toBe(text.startFailed);
    expect(hubShareOpenFailure(text, new Error("unreadable"))).toBe(text.startFailed);
  });

  test("the editor profile does not advertise the share and never opens one", async () => {
    const s = await sharedSession({ profile: "editor", rounds: [textRound("plain answer")] });
    try {
      const init = s.h.frames.find((f) => f.result?.["protocolVersion"] !== undefined);
      expect(JSON.stringify(init?.result)).not.toContain(KERYX_HUB_SHARE_UPDATE);
      const reply = await s.command("hub on");
      expect(reply.error).toBeDefined();
      const promptId = s.h.prompt(s.sessionId, "/remote-control hub on");
      await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(s.states()).toEqual([]);
      expect(s.hub.state.requests).toBe(0);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);
});

const SESSION = "session-1";

/** What a standalone share's deps answer; a test changes it while the share runs. */
interface World {
  owned: boolean;
  turn: AcpHubShareTurn | undefined;
  opening: boolean;
  stopping: boolean;
  /** The stored copy the session's deps report; absent: the session has none. */
  storedCopy?: { hubUrl: string; hubProjectId: string; hubSessionId: string };
  /** Runs when the host's `submit` reads `stopping`: after the transport's own busy probe, before the host's. */
  atSubmit?: () => void;
}

/** `AcpHubShares` by itself over the fake Hub, in an enrolled checkout: its deps are the test's to change. */
function standalone(deps: Partial<AcpHubShareDeps> = {}) {
  const hub = fakeHub();
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-acp-hub-lease-")));
  const configDir = path.join(root, "config");
  const checkout = path.join(root, "checkout");
  mkdirSync(configDir, { mode: 0o700 });
  mkdirSync(checkout);
  expect(Bun.spawnSync(["git", "-C", checkout, "init", "-q"]).exitCode).toBe(0);
  saveEnrollment(configDir, { hubUrl: hub.origin, machineId: "machine-1", secret: "s".repeat(43) });
  allowCheckout(configDir, { projectId: "project-1", checkoutId: "checkout-1", cwd: checkout, profileId: "profile-1" });
  const lease = {};
  const world: World = { owned: true, turn: undefined, opening: false, stopping: false };
  const seen: string[] = [];
  const submitted: string[] = [];
  const waiters: Array<{ state: string; resolve: () => void }> = [];
  const shares = new AcpHubShares({
    configDir,
    pollMs: POLL_MS,
    session: () => ({ cwd: checkout, history: [], lease, storedCopy: () => world.storedCopy }),
    owns: (_sessionId, held) => world.owned && held === lease,
    turn: () => world.turn,
    opening: () => world.opening,
    stopping: () => {
      world.atSubmit?.();
      return world.stopping;
    },
    submit: async (_sessionId, line) => { submitted.push(line); },
    stop: () => undefined,
    sendState: (_sessionId, state) => {
      seen.push(state);
      for (const waiter of [...waiters]) {
        if (waiter.state !== state) continue;
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
    },
    logError: () => undefined,
    ...deps,
  });
  return {
    hub, shares, world, seen, submitted,
    /** Settles when the share next reports `state`. */
    next: (state: string): Promise<void> => new Promise((resolve) => waiters.push({ state, resolve })),
    /** Turns the share on and waits until the Hub answered its first poll. */
    share: async (): Promise<void> => {
      const shared = seen.includes("shared") ? Promise.resolve() : new Promise<void>((resolve) => waiters.push({ state: "shared", resolve }));
      expect(await shares.on(SESSION)).toBe(text.starting);
      await shared;
    },
    close: async (): Promise<void> => {
      await shares.closeAll();
      await hub.stop();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

describe("the stored copy of a shared session", () => {
  test("the Hub is told the stored copy the session's deps report, after it announced the capability", async () => {
    const t = standalone();
    try {
      t.world.storedCopy = { hubUrl: t.hub.origin, hubProjectId: "project-1", hubSessionId: "6f1c2f0e-8a4b-4c1d-9e2f-0a1b2c3d4e5f" };
      await t.share();
      await t.hub.until(() => t.hub.posts.some((post) => post.update.syncedSessionId !== undefined));
      expect(t.hub.posts[0]?.update.syncedSessionId).toBeUndefined();
      expect(t.hub.last()?.syncedSessionId).toBe("6f1c2f0e-8a4b-4c1d-9e2f-0a1b2c3d4e5f");
    } finally {
      await t.close();
    }
  }, TIMEOUT_MS);

  test("no stored copy from the deps means the field is never sent", async () => {
    const t = standalone();
    try {
      await t.share();
      await t.hub.until(() => t.hub.posts.length >= 4);
      expect(t.hub.posts.some((post) => "syncedSessionId" in post.update)).toBe(false);
    } finally {
      await t.close();
    }
  }, TIMEOUT_MS);
});

describe("what started a shared turn", () => {
  const turnOf = (extra: Partial<AcpHubShareTurn> = {}): AcpHubShareTurn => ({ hubTurnId: randomUUID(), cancelled: false, permissionRequestIds: new Set(), ...extra });
  /** The origins the Hub was told for `turn`, once the share named it in a few updates. */
  const toldFor = async (t: ReturnType<typeof standalone>, turn: AcpHubShareTurn): Promise<unknown[]> => {
    t.world.turn = turn;
    const naming = () => t.hub.posts.filter((post) => post.update.turnId === turn.hubTurnId);
    await t.hub.until(() => naming().length >= 2);
    return naming().map((post) => post.update.turnOrigin);
  };

  test("a Hub that asked is told operator for the client's prompt, automatic for a Telegram turn or one the server names automatic", async () => {
    const t = standalone();
    try {
      t.hub.state.announceTurnOrigin = true;
      await t.share();
      expect(await toldFor(t, turnOf())).toEqual(["operator", "operator"]);
      expect(await toldFor(t, turnOf({ telegramGeneration: "generation-1" }))).toEqual(["automatic", "automatic"]);
      expect(await toldFor(t, turnOf({ hubTurnOrigin: "automatic" }))).toEqual(["automatic", "automatic"]);
      // A slot that is not a model turn names no turn, so it says nothing about one.
      t.world.turn = { cancelled: false, permissionRequestIds: new Set() };
      const seen = t.hub.posts.length;
      await t.hub.until(() => t.hub.posts.length >= seen + 3);
      expect(t.hub.last()?.turnId).toBeUndefined();
      expect("turnOrigin" in t.hub.last()!).toBe(false);
    } finally {
      await t.close();
    }
  }, TIMEOUT_MS);

  test("a Hub that did not ask is never told the origin", async () => {
    const t = standalone();
    try {
      await t.share();
      await toldFor(t, turnOf());
      await toldFor(t, turnOf({ telegramGeneration: "generation-1" }));
      expect(t.hub.posts.some((post) => "turnOrigin" in post.update)).toBe(false);
    } finally {
      await t.close();
    }
  }, TIMEOUT_MS);
});

describe("lease loss", () => {
  test("a session this connection no longer owns stops being shared at the next poll, and cannot be shared again", async () => {
    const d = standalone();
    try {
      await d.share();
      await d.hub.until(() => d.hub.posts.length >= 2);
      const off = d.next("off");
      d.world.owned = false;
      // The transport retires the share before it delivers a message that arrives with the lease gone.
      d.hub.send({ id: operationId(), kind: "message", text: "too late" });
      await off;
      await d.hub.until(() => d.hub.state.deletes === 1);
      expect(d.seen).toEqual(["connecting", "shared", "off"]);
      expect(d.submitted).toEqual([]);
      expect(d.shares.state(SESSION)).toBe("off");
      expect(await d.shares.on(SESSION)).toBe(text.leaseLost);
      expect(d.seen).toEqual(["connecting", "shared", "off"]);
    } finally {
      await d.close();
    }
  }, TIMEOUT_MS);

  test("the lease lost while the Hub is failing still ends the share: off is reported and hub on answers the lease", async () => {
    const d = standalone();
    try {
      await d.share();
      const lost = d.next("lost");
      d.hub.state.failing = true;
      await lost;
      const off = d.next("off");
      d.world.owned = false;
      await off;
      await d.hub.until(() => d.hub.state.deletes === 1);
      expect(d.seen).toEqual(["connecting", "shared", "lost", "off"]);
      expect(d.shares.state(SESSION)).toBe("off");
      expect(d.shares.status(SESSION)).toBe(text.off);
      expect(await d.shares.on(SESSION)).toBe(text.leaseLost);
    } finally {
      await d.close();
    }
  }, TIMEOUT_MS);
});

describe("the switch", () => {
  test("on, off, on inside the first transport load: the last command wins and the session is shared", async () => {
    const d = standalone();
    try {
      // All three before the load of the transport, which the first `on` awaits, can settle.
      const first = d.shares.on(SESSION);
      expect(d.shares.off(SESSION)).toBe(text.turnedOff);
      expect(d.shares.status(SESSION)).toBe(text.off);
      const shared = d.next("shared");
      const last = d.shares.on(SESSION);
      expect(d.shares.status(SESSION)).toBe(text.connecting);
      expect(await first).toBe(text.off);
      expect(await last).toBe(text.starting);
      await shared;
      expect(d.seen).toEqual(["connecting", "shared"]);
      expect(d.shares.status(SESSION)).toBe(text.on);
    } finally {
      await d.close();
    }
  }, TIMEOUT_MS);

  test("a release waits for a Hub that never answers the removal until its bound expires, and no longer", async () => {
    const asked: number[] = [];
    let expire: (() => void) | undefined;
    const d = standalone({ releaseBound: (ms, run) => { asked.push(ms); expire = run; return () => { expire = undefined; }; } });
    try {
      await d.share();
      d.hub.state.holdDeletes = true;
      const released = d.shares.release(SESSION);
      const order: string[] = [];
      void released.then(() => order.push("released"));
      // Off at once; only the wait for the Hub is bounded.
      expect(d.shares.state(SESSION)).toBe("off");
      await d.hub.until(() => d.hub.state.deletes === 1);
      // The Hub holds the removal: the release is still waiting for it, and for the bound.
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      expect(order).toEqual([]);
      // The bound the share asks for sits below the transport's own four-second request timeout.
      expect(asked).toEqual([2000]);
      order.push("bound expired");
      expire?.();
      await released;
      expect(order).toEqual(["bound expired", "released"]);
    } finally {
      await d.close();
    }
  }, TIMEOUT_MS);

  test("a release that the Hub answers returns at once and cancels its bound", async () => {
    let cancelled = false;
    const d = standalone({ releaseBound: () => () => { cancelled = true; } });
    try {
      await d.share();
      await d.shares.release(SESSION);
      expect(d.hub.state.deletes).toBe(1);
      expect(cancelled).toBe(true);
    } finally {
      await d.close();
    }
  }, TIMEOUT_MS);
});

describe("a Hub message at the host's own gate", () => {
  // The transport asks the host `isBusy` and then calls its `submit`. Each case changes the session between
  // those two calls, so the transport's probe passes and the refusal is the host's.
  const cases: ReadonlyArray<readonly [string, (world: World) => void]> = [
    ["a turn that took the slot", (world) => { world.turn = { hubTurnId: randomUUID(), cancelled: false, permissionRequestIds: new Set() }; }],
    ["a session that began to open", (world) => { world.opening = true; }],
    ["a server that began to stop", (world) => { world.stopping = true; }],
  ];
  for (const [name, arrange] of cases) {
    test(`${name} refuses the message and nothing is submitted`, async () => {
      const d = standalone();
      try {
        await d.share();
        d.world.atSubmit = () => arrange(d.world);
        const id = operationId();
        d.hub.send({ id, kind: "message", text: "second" });
        await d.hub.until(() => ackOf(d.hub, id) !== undefined);
        expect(ackOf(d.hub, id)?.status).toBe("rejected");
        expect(d.submitted).toEqual([]);
      } finally {
        await d.close();
      }
    }, TIMEOUT_MS);
  }

  test("with nothing in the way the same message is submitted once", async () => {
    const d = standalone();
    try {
      await d.share();
      let asked = 0;
      d.world.atSubmit = () => { asked += 1; };
      const id = operationId();
      d.hub.send({ id, kind: "message", text: "second" });
      await d.hub.until(() => ackOf(d.hub, id) !== undefined);
      expect(ackOf(d.hub, id)?.status).toBe("applied");
      expect(d.submitted).toEqual(["second"]);
      // The gate the cases above rely on was the one consulted.
      expect(asked).toBe(1);
    } finally {
      await d.close();
    }
  }, TIMEOUT_MS);
});

describe("AC3 — which asks the Hub may answer", () => {
  test("a plain shell command or patch of the turn is answerable; every other ask is shown as local-only", async () => {
    const d = standalone();
    const turn: AcpHubShareTurn = { hubTurnId: randomUUID(), cancelled: false, permissionRequestIds: new Set() };
    const options: AcpPermissionOption[] = [
      { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
      { optionId: "reject_once", name: "Reject", kind: "reject_once" },
    ];
    const command = "echo one";
    const patch = "*** Begin Patch\n*** Add File: a.txt\n+one\n*** End Patch";
    const shell = JSON.stringify({ command });
    const patchInput = JSON.stringify({ patch });
    const plain: ApprovalMeta = { fingerprint: "f", destructive: false };
    const rows: ReadonlyArray<readonly [string, string, string, ApprovalMeta | undefined, string | undefined]> = [
      ["a plain shell command", "shell_exec", shell, plain, command],
      ["a plain patch", "apply_patch", patchInput, plain, patch],
      ["a destructive patch", "apply_patch", patchInput, { ...plain, destructive: true }, undefined],
      ["a patch of credential files", "apply_patch", patchInput, { ...plain, credentials: true }, undefined],
      ["a patch under a publish lease", "apply_patch", patchInput, { ...plain, publishLease: true }, undefined],
      ["a subagent's shell command", "shell_exec", shell, { ...plain, subagent: true }, undefined],
      ["a subagent's patch", "apply_patch", patchInput, { ...plain, subagent: true }, undefined],
      ["an always-ask call", "shell_exec", shell, { ...plain, alwaysAsk: true }, undefined],
      ["a call after untrusted content", "shell_exec", shell, { ...plain, untrustedOrigin: true }, undefined],
      ["an ask a hook raised", "shell_exec", shell, { ...plain, hookAsk: true }, undefined],
      ["a patch a hook asked about", "apply_patch", patchInput, { ...plain, hookAsk: true }, undefined],
      ["a command that starts an ungranted agent", "shell_exec", shell, { ...plain, hcLaunch: "worker" }, undefined],
      ["a command in a linked project", "shell_exec", shell, { ...plain, foreignRoot: "/elsewhere" }, undefined],
      ["a tool that is neither", "write_file", JSON.stringify({ path: "a.txt", content: "one" }), plain, undefined],
      ["an ask with no approval facts", "shell_exec", shell, undefined, undefined],
    ];
    try {
      d.world.turn = turn;
      await d.share();
      for (const [name, tool, input, meta, exact] of rows) {
        const before = d.hub.posts.length;
        const shown = d.shares.present(SESSION, turn, { tool, input, meta, options });
        expect({ name, answerable: shown?.answerable }).toEqual({ name, answerable: exact !== undefined });
        // The second request from here was built after the ask was presented.
        await d.hub.until(() => d.hub.posts.length >= before + 2);
        expect({ name, ...approvalOf(d.hub) }).toMatchObject({ name, tool, canAnswer: exact !== undefined, summary: exact ?? text.localApproval });
        shown?.close();
      }
    } finally {
      await d.close();
    }
  }, TIMEOUT_MS);
});

describe("the preview text of a turn", () => {
  const preview = (): AcpHubShareTurn => ({ hubTurnId: randomUUID(), cancelled: false, permissionRequestIds: new Set() });

  test("is kept only while the session is shared, and restarts at each tool call", () => {
    const turn = preview();
    trackHubPreview(turn, false, { text: "before the opt-in " });
    expect(turn.hubPreview).toBeUndefined();
    // The message began unshared: the rest of it is not shown as if it were the whole.
    trackHubPreview(turn, true, { text: "and its tail" });
    expect(turn.hubPreview).toBeUndefined();
    trackHubPreview(turn, true, { boundary: true });
    trackHubPreview(turn, true, { text: "after the call, " });
    trackHubPreview(turn, true, { text: "all of it" });
    expect(turn.hubPreview).toBe("after the call, all of it");
    trackHubPreview(turn, false, { text: " once unshared" });
    expect(turn.hubPreview).toBeUndefined();
    trackHubPreview(turn, false, { boundary: true });
    expect(turn.hubPreview).toBeUndefined();
  });

  test("starts with a shared turn's first text and stops growing past the limit", () => {
    const turn = preview();
    trackHubPreview(turn, true, { text: "first words" });
    expect(turn.hubPreview).toBe("first words");
    trackHubPreview(turn, true, { text: "x".repeat(200_000) });
    const kept = turn.hubPreview?.length ?? 0;
    expect(kept).toBeGreaterThan("first words".length);
    trackHubPreview(turn, true, { text: "more" });
    expect(turn.hubPreview?.length).toBe(kept);
  });
});

describe("AC3 — one decision between the desktop and the Hub", () => {
  /** A shared session whose turn is waiting on the counted shell command, shown to both sides. */
  async function pendingAsk(command = COUNTED_COMMAND, assistantDir?: string): Promise<{ s: Shared; ask: Frame; promptId: number }> {
    const s = await sharedSession({ rounds: [toolRound("c1", "shell_exec", { command }), textRound("done")], ...(assistantDir !== undefined ? { assistantDir } : {}) });
    await shareOn(s);
    const promptId = s.h.prompt(s.sessionId, "go");
    const ask = await s.h.waitFor(isAsk);
    await s.hub.until(() => approvalOf(s.hub) !== undefined);
    return { s, ask, promptId };
  }

  test("the Hub answers first: allow selects allow-once, the desktop request is closed and its late answer changes nothing", async () => {
    const { s, ask, promptId } = await pendingAsk();
    try {
      const approval = approvalOf(s.hub);
      expect(approval).toMatchObject({ tool: "shell_exec", summary: COUNTED_COMMAND, canAnswer: true });
      expect(s.hub.last()?.context?.phase).toBe("waiting-input");
      // The desktop is offered more than the Hub can reach.
      const offered = ((ask.params as unknown as { options: { kind: string }[] }).options).map((option) => option.kind);
      expect(offered).toContain("allow_always");

      const first = operationId();
      s.hub.send({ id: first, kind: "answer-approval", approvalId: approval?.id ?? "", decision: "allow" });
      const closed = await s.h.waitFor((f) => isUpdate("_keryx/request")(f) && updateOf(f)["requestId"] === ask.id);
      expect(updateOf(closed)["request"]).toMatchObject({ kind: "permission", state: "answered", settled: { to: "answered", by: "owner", where: "hub" } });
      s.h.respond(ask.id, answer(ACP_PERMISSION_OPTION_IDS.rejectOnce));
      const reply = await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(reply.result).toEqual({ stopReason: "end_turn" });
      expect(readFileSync(runLog(s), "utf8")).toBe("ran\n");
      await s.hub.until(() => ackOf(s.hub, first) !== undefined);
      expect(ackOf(s.hub, first)?.status).toBe("applied");

      // The same approval cannot be answered twice.
      const second = operationId();
      s.hub.send({ id: second, kind: "answer-approval", approvalId: approval?.id ?? "", decision: "deny" });
      await s.hub.until(() => ackOf(s.hub, second) !== undefined);
      expect(ackOf(s.hub, second)?.status).toBe("rejected");
      expect(readFileSync(runLog(s), "utf8")).toBe("ran\n");
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);

  test("the Hub denies: the reject-once option is selected and the command never runs", async () => {
    const { s, ask, promptId } = await pendingAsk();
    try {
      const id = operationId();
      s.hub.send({ id, kind: "answer-approval", approvalId: approvalOf(s.hub)?.id ?? "", decision: "deny" });
      const closed = await s.h.waitFor((f) => isUpdate("_keryx/request")(f) && updateOf(f)["requestId"] === ask.id);
      expect(updateOf(closed)["request"]).toMatchObject({ kind: "permission", state: "answered", settled: { to: "answered", by: "owner", where: "hub" } });
      await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(existsSync(runLog(s))).toBe(false);
      await s.hub.until(() => ackOf(s.hub, id) !== undefined);
      expect(ackOf(s.hub, id)?.status).toBe("applied");
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);

  test("the desktop answers first: the Hub card closes and a later Hub answer is rejected", async () => {
    const { s, ask, promptId } = await pendingAsk();
    try {
      const approvalId = approvalOf(s.hub)?.id ?? "";
      s.h.respond(ask.id, answer(ACP_PERMISSION_OPTION_IDS.rejectOnce));
      const reply = await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(reply.result).toEqual({ stopReason: "end_turn" });
      const id = operationId();
      s.hub.send({ id, kind: "answer-approval", approvalId, decision: "allow" });
      await s.hub.until(() => ackOf(s.hub, id) !== undefined);
      expect(ackOf(s.hub, id)?.status).toBe("rejected");
      expect(approvalOf(s.hub)).toBeUndefined();
      expect(existsSync(runLog(s))).toBe(false);
      // One record, settled once, where the answer was given; the late Hub answer adds no transition.
      expect(updates(s.h.frames, "_keryx/request").filter((update) => update["requestId"] === ask.id).map((update) => update["request"]))
        .toMatchObject([{ kind: "permission", state: "answered", settled: { to: "answered", by: "owner", where: "desktop" } }]);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);

  // Review r2: the race takes an answer only once the request's record took it, so a refused answer never runs the call.
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  const notesOf = (s: Shared): string => updates(s.h.frames, "agent_message_chunk").map((u) => (u["content"] as { text?: string } | undefined)?.text ?? "").join("");

  test.skipIf(isRoot)("a desktop allow the record refuses (its journal cannot be read) is not the decision: the command never runs", async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-acp-hub-registry-")));
    const { s, ask, promptId } = await pendingAsk(COUNTED_COMMAND, dir);
    const journal = assistantRequestsJournalPath(dir);
    try {
      chmodSync(journal, 0o000);
      s.h.respond(ask.id, answer(ACP_PERMISSION_OPTION_IDS.allowOnce));
      await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(existsSync(runLog(s))).toBe(false);
      // Every allow is refused until the journal is fixed, so the note names it.
      expect(notesOf(s)).toContain(journal);
    } finally {
      chmodSync(journal, 0o600);
      await s.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, TIMEOUT_MS);

  test.skipIf(isRoot)("a Hub allow the record refuses is rejected, not the decision: the command never runs", async () => {
    const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-acp-hub-registry-")));
    const { s, promptId } = await pendingAsk(COUNTED_COMMAND, dir);
    const journal = assistantRequestsJournalPath(dir);
    try {
      chmodSync(journal, 0o000);
      const id = operationId();
      s.hub.send({ id, kind: "answer-approval", approvalId: approvalOf(s.hub)?.id ?? "", decision: "allow" });
      await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(existsSync(runLog(s))).toBe(false);
      await s.hub.until(() => ackOf(s.hub, id) !== undefined);
      expect(ackOf(s.hub, id)?.status).toBe("rejected");
    } finally {
      chmodSync(journal, 0o600);
      await s.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }, TIMEOUT_MS);

  test("an ask the Hub cannot be shown exactly is advertised as local-only and stays the desktop's", async () => {
    const destructive = "git push --force origin main";
    const { s, ask, promptId } = await pendingAsk(destructive);
    try {
      const approval = approvalOf(s.hub);
      expect(approval).toMatchObject({ tool: "shell_exec", summary: text.localApproval, canAnswer: false });
      expect(s.hub.posts.some((post) => post.raw.includes(destructive))).toBe(false);
      const id = operationId();
      s.hub.send({ id, kind: "answer-approval", approvalId: approval?.id ?? "", decision: "allow" });
      await s.hub.until(() => ackOf(s.hub, id) !== undefined);
      expect(ackOf(s.hub, id)?.status).toBe("rejected");
      s.h.respond(ask.id, answer(ACP_PERMISSION_OPTION_IDS.rejectOnce));
      const reply = await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(reply.result).toEqual({ stopReason: "end_turn" });
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);

  test("a Hub stop names the running turn and cancels it; the pending call is denied", async () => {
    const { s, promptId } = await pendingAsk();
    try {
      const turnId = s.hub.last()?.turnId ?? "";
      expect(turnId).toMatch(/^[0-9a-f-]{36}$/);
      const stale = operationId();
      s.hub.send({ id: stale, kind: "stop", turnId: "00000000-0000-4000-8000-000000000000" });
      await s.hub.until(() => ackOf(s.hub, stale) !== undefined);
      expect(ackOf(s.hub, stale)?.status).toBe("rejected");
      s.hub.send({ id: operationId(), kind: "stop", turnId });
      const reply = await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(reply.result).toEqual({ stopReason: "cancelled" });
      expect(existsSync(runLog(s))).toBe(false);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);
});

describe("a message from the Hub", () => {
  test("starts a turn the client sees begin and end, as literal text and not as a command", async () => {
    const s = await sharedSession({ rounds: [textRound("answer to the hub")] });
    try {
      await shareOn(s);
      const id = operationId();
      s.hub.send({ id, kind: "message", text: "/mode trust" });
      const finished = await s.h.waitFor((f) => isUpdate(KERYX_HUB_SHARE_TURN_UPDATE)(f) && updateOf(f)["phase"] === "finished");
      const turn = updates(s.h.frames, KERYX_HUB_SHARE_TURN_UPDATE);
      expect(turn.map((update) => update["phase"])).toEqual(["started", "finished"]);
      expect(turn[0]?.["turnId"]).toBe(updateOf(finished)["turnId"]);
      expect(updates(s.h.frames, "user_message_chunk").map((update) => update.content?.text)).toEqual(["/mode trust"]);
      expect(updates(s.h.frames, "agent_message_chunk").map((update) => update.content?.text)).toEqual(["answer to the hub"]);
      // The line reached the model as text: no mode was switched.
      expect(updates(s.h.frames, "current_mode_update")).toEqual([]);
      await s.hub.until(() => ackOf(s.hub, id) !== undefined);
      expect(ackOf(s.hub, id)?.status).toBe("applied");
      await s.hub.until(() => s.hub.last()?.messages?.some((message) => message.text === "answer to the hub") === true);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);
});

/** Every file under `dir`, read as text; with `historyOnly`, only the message history files (`*.jsonl`). */
function storedText(dir: string, historyOnly = false): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && (!historyOnly || entry.name.endsWith(".jsonl")))
    .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

describe("a turn the Hub started", () => {
  test("asks for its tool call in a session the desktop put in a permissive mode", async () => {
    const s = await sharedSession({
      storedMode: "trust",
      rounds: [
        toolRound("c1", "shell_exec", { command: COUNTED_COMMAND }), textRound("first done"),
        toolRound("c2", "shell_exec", { command: COUNTED_COMMAND }), textRound("second done"),
      ],
    });
    try {
      await shareOn(s);
      // The desktop's own prompt: the mode answers for it and nothing is asked.
      const promptId = s.h.prompt(s.sessionId, "go");
      expect((await s.h.waitFor((f) => f.id === promptId && f.method === undefined)).result).toEqual({ stopReason: "end_turn" });
      expect(readFileSync(runLog(s), "utf8")).toBe("ran\n");
      expect(s.h.frames.filter(isAsk)).toEqual([]);

      // The same command in a turn the Hub started is asked, on both surfaces, before it runs.
      s.hub.send({ id: operationId(), kind: "message", text: "again, from the Hub" });
      const ask = await s.h.waitFor(isAsk);
      await s.hub.until(() => approvalOf(s.hub) !== undefined);
      expect(approvalOf(s.hub)).toMatchObject({ tool: "shell_exec", summary: COUNTED_COMMAND, canAnswer: true });
      expect(readFileSync(runLog(s), "utf8")).toBe("ran\n");
      s.h.respond(ask.id, answer(ACP_PERMISSION_OPTION_IDS.allowOnce));
      await s.h.waitFor((f) => isUpdate(KERYX_HUB_SHARE_TURN_UPDATE)(f) && updateOf(f)["phase"] === "finished");
      expect(readFileSync(runLog(s), "utf8")).toBe("ran\nran\n");
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);

  test("is persisted when the connection ends under it", async () => {
    const message = "Message from the Hub before the window closed";
    const s = await sharedSession({ rounds: [toolRound("c1", "shell_exec", { command: COUNTED_COMMAND }), textRound("done")] });
    try {
      await shareOn(s);
      s.hub.send({ id: operationId(), kind: "message", text: message });
      // The turn is running, parked on its ask, when the client goes away.
      await s.h.waitFor(isAsk);
      // The message is in the history from the start of its turn; what the turn did is not there yet.
      expect(storedText(path.join(s.h.projectDir, "data"), true)).toContain(message);
      expect(storedText(path.join(s.h.projectDir, "data"), true)).not.toContain('"toolCalls"');
      await s.h.end();
      expect(storedText(path.join(s.h.projectDir, "data"), true)).toContain(message);
      expect(storedText(path.join(s.h.projectDir, "data"), true)).toContain('"toolCalls"');
      expect(s.h.stderr.filter((line) => line.includes("a turn started from Team Hub failed"))).toEqual([]);
      expect(existsSync(runLog(s))).toBe(false);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);
});

/**
 * Parks the next turn of the project where it reads the linked-projects list: the list is a FIFO that
 * holds nothing yet. `release` writes it. While parked, a turn is exactly between being admitted and running.
 */
function parkTurnStart(projectDir: string): { readonly release: () => void } {
  const file = path.join(projectDir, LINKED_PROJECTS_PATH);
  mkdirSync(path.dirname(file), { recursive: true });
  expect(Bun.spawnSync(["mkfifo", file]).exitCode).toBe(0);
  // Held open for writing from the start, so a reader opens it at once and waits in its read, where a
  // write cannot be missed.
  const held = openSync(file, constants.O_RDWR | constants.O_NONBLOCK);
  let released = false;
  return {
    release: () => {
      if (released) return;
      released = true;
      writeSync(held, JSON.stringify({ projects: [] }));
      // Gone before the end of the file is signalled, so the turn after this one finds no list and does not wait.
      rmSync(file, { force: true });
      closeSync(held);
    },
  };
}

/**
 * Settles once every request sent before it was taken up: requests are dispatched in wire order, and a
 * method keryx does not serve is answered without touching any session.
 */
async function takenUp(s: Shared): Promise<void> {
  const id = s.h.request("_keryx/test/not_served", {});
  const reply = await s.h.waitFor((f) => f.id === id && f.method === undefined);
  expect(reply.error).toBeDefined();
}

// A FIFO is how the turn is held; there is none on Windows.
describe.skipIf(process.platform === "win32")("one turn per session, whoever starts it", () => {
  test("a Hub message that arrives while a desktop prompt is starting is refused, and one turn runs", async () => {
    const s = await sharedSession({ rounds: [textRound("the only answer"), textRound("a second turn ran")] });
    await shareOn(s);
    const parked = parkTurnStart(s.h.projectDir);
    try {
      const promptId = s.h.prompt(s.sessionId, "from the desktop");
      await takenUp(s);
      const id = operationId();
      s.hub.send({ id, kind: "message", text: "from the Hub" });
      await s.hub.until(() => ackOf(s.hub, id) !== undefined);
      expect(ackOf(s.hub, id)?.status).toBe("rejected");
      parked.release();
      expect((await s.h.waitFor((f) => f.id === promptId && f.method === undefined)).result).toEqual({ stopReason: "end_turn" });
      expect(updates(s.h.frames, KERYX_HUB_SHARE_TURN_UPDATE)).toEqual([]);
      expect(updates(s.h.frames, "agent_message_chunk").map((update) => update.content?.text)).toEqual(["the only answer"]);
    } finally {
      parked.release();
      await s.close();
    }
  }, TIMEOUT_MS);

  test("a desktop prompt that arrives while a Hub message is starting is refused as busy, and one turn runs", async () => {
    const s = await sharedSession({ rounds: [textRound("the only answer"), textRound("a second turn ran")] });
    await shareOn(s);
    const parked = parkTurnStart(s.h.projectDir);
    try {
      const id = operationId();
      s.hub.send({ id, kind: "message", text: "from the Hub" });
      await s.hub.until(() => ackOf(s.hub, id) !== undefined);
      expect(ackOf(s.hub, id)?.status).toBe("applied");
      const promptId = s.h.prompt(s.sessionId, "from the desktop");
      await takenUp(s);
      parked.release();
      const reply = await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(reply.error?.data?.["condition"]).toBe("session-busy");
      await s.h.waitFor((f) => isUpdate(KERYX_HUB_SHARE_TURN_UPDATE)(f) && updateOf(f)["phase"] === "finished");
      expect(updates(s.h.frames, KERYX_HUB_SHARE_TURN_UPDATE).map((update) => update["phase"])).toEqual(["started", "finished"]);
      expect(updates(s.h.frames, "user_message_chunk").map((update) => update.content?.text)).toEqual(["from the Hub"]);
      expect(updates(s.h.frames, "agent_message_chunk").map((update) => update.content?.text)).toEqual(["the only answer"]);
    } finally {
      parked.release();
      await s.close();
    }
  }, TIMEOUT_MS);

  test("a Hub message that arrives while a desktop turn runs is refused and starts nothing", async () => {
    const s = await sharedSession({ rounds: [toolRound("c1", "shell_exec", { command: COUNTED_COMMAND }), textRound("done"), textRound("a second turn ran")] });
    try {
      await shareOn(s);
      const promptId = s.h.prompt(s.sessionId, "go");
      const ask = await s.h.waitFor(isAsk);
      const id = operationId();
      s.hub.send({ id, kind: "message", text: "from the Hub" });
      await s.hub.until(() => ackOf(s.hub, id) !== undefined);
      expect(ackOf(s.hub, id)?.status).toBe("rejected");
      s.h.respond(ask.id, answer(ACP_PERMISSION_OPTION_IDS.rejectOnce));
      expect((await s.h.waitFor((f) => f.id === promptId && f.method === undefined)).result).toEqual({ stopReason: "end_turn" });
      expect(updates(s.h.frames, KERYX_HUB_SHARE_TURN_UPDATE)).toEqual([]);
      expect(updates(s.h.frames, "user_message_chunk")).toEqual([]);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);
});

describe("AC4 — a failing Hub never touches the turn", () => {
  test("the turn completes while the Hub fails, the client sees lost, and shared returns with no new opt-in", async () => {
    const s = await sharedSession({ rounds: [toolRound("c1", "shell_exec", { command: COUNTED_COMMAND }), textRound("done")] });
    try {
      await shareOn(s);
      const promptId = s.h.prompt(s.sessionId, "go");
      const ask = await s.h.waitFor(isAsk);
      s.hub.state.failing = true;
      await s.h.waitFor(stateIs("lost"));
      s.h.respond(ask.id, answer(ACP_PERMISSION_OPTION_IDS.allowOnce));
      const reply = await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(reply.result).toEqual({ stopReason: "end_turn" });
      expect(readFileSync(runLog(s), "utf8")).toBe("ran\n");
      expect(updates(s.h.frames, "agent_message_chunk").map((update) => update.content?.text)).toContain("done");

      const lostAt = s.h.frames.findIndex(stateIs("lost"));
      s.hub.state.failing = false;
      await s.h.waitFor((f) => stateIs("shared")(f) && s.h.frames.indexOf(f) > lostAt);
      expect(s.states()).toEqual(["connecting", "shared", "lost", "shared"]);
      // The history the Hub missed arrives once it answers again.
      await s.hub.until(() => s.hub.last()?.messages?.some((message) => message.text === "done") === true);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);
});

describe("AC4 — an unreachable Hub never touches the turn", () => {
  test.each([
    ["every connection is dropped", "unreachable", "dropped"],
    ["every request is answered 503", "refuse", "refused"],
  ] as const)("the turn completes while %s, the client sees lost, and shared returns with no new opt-in", async (_name, away, counted) => {
    const s = await sharedSession({ rounds: [toolRound("c1", "shell_exec", { command: COUNTED_COMMAND }), textRound("done")] });
    try {
      await shareOn(s);
      const promptId = s.h.prompt(s.sessionId, "go");
      const ask = await s.h.waitFor(isAsk);
      s.hub[away]();
      await s.h.waitFor(stateIs("lost"));
      s.h.respond(ask.id, answer(ACP_PERMISSION_OPTION_IDS.allowOnce));
      const reply = await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(reply.result).toEqual({ stopReason: "end_turn" });
      expect(readFileSync(runLog(s), "utf8")).toBe("ran\n");
      // The machine keeps asking and gets nothing. `lost` can come from the request that was cut in flight, before
      // the first new one fails this way, so wait for that one: the turn may end sooner.
      await s.hub.until(() => s.hub.state[counted] > 0);

      const lostAt = s.h.frames.findIndex(stateIs("lost"));
      s.hub.reachable();
      await s.h.waitFor((f) => stateIs("shared")(f) && s.h.frames.indexOf(f) > lostAt);
      expect(s.states()).toEqual(["connecting", "shared", "lost", "shared"]);
      await s.hub.until(() => s.hub.last()?.messages?.some((message) => message.text === "done") === true);
    } finally {
      await s.close();
    }
  }, TIMEOUT_MS);
});

describe("AC5 — reasoning and credentials stay on the machine", () => {
  test("no request to the Hub carries the reasoning text or the credential from the transcript, the preview or the command", async () => {
    const reasoning = "private-deliberation-about-the-quartz-zebra";
    const held = Promise.withResolvers<void>();
    let call = 0;
    const scripted = (events: readonly (Partial<NormalizedEvent> & Pick<NormalizedEvent, "kind">)[], gateAfter?: number): ProviderPort["stream"] =>
      (_request, opts) => (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const [index, event] of events.entries()) {
          if (index === gateAfter) await held.promise;
          yield { sequence: sequence++, attemptId: opts.attemptId, ...event } as NormalizedEvent;
        }
      })();
    const rounds = [
      scripted([
        { kind: "reasoning_delta", text: reasoning },
        { kind: "text_delta", text: "Looking at the files now, with several trailing words" },
        { kind: "tool_call_start", toolCallId: "c1", toolName: "shell_exec" },
        { kind: "tool_call_end", toolCallId: "c1", input: JSON.stringify({ command: `echo ${FIXTURE_TOKEN}` }) },
        { kind: "model_end" },
      ], 2),
      scripted([{ kind: "text_delta", text: `All finished, the token was ${FIXTURE_TOKEN} today.` }, { kind: "model_end" }]),
    ];
    const provider: ProviderPort = {
      describe: () => ({
        capabilities: { streaming: true, toolCalls: true, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: true, promptCaching: false, vision: false, tokenCounting: false, modelListing: false },
        descriptor: { providerId: "acp-fixture" },
      }),
      stream: (request, opts) => (rounds[call++] ?? scripted([{ kind: "model_end" }]))(request, opts),
    };
    const s = await sharedSession({ provider });
    try {
      await shareOn(s);
      const promptId = s.h.prompt(s.sessionId, `Use ${FIXTURE_TOKEN} for this`);
      // The turn is held mid-stream: the Hub is sent a preview of the assistant text so far.
      await s.hub.until(() => s.hub.last()?.preview !== undefined);
      // Assistant text only, less the last word, which may still be half of a token.
      expect(s.hub.last()?.preview).toBe("Looking at the files now, with several trailing");
      expect(updates(s.h.frames, "agent_thought_chunk").map((update) => update.content?.text)).toEqual([reasoning]);
      held.resolve();
      const ask = await s.h.waitFor(isAsk);
      await s.hub.until(() => approvalOf(s.hub) !== undefined);
      expect(approvalOf(s.hub)).toMatchObject({ summary: text.localApproval, canAnswer: false });
      s.h.respond(ask.id, answer(ACP_PERMISSION_OPTION_IDS.allowOnce));
      await s.h.waitFor((f) => f.id === promptId && f.method === undefined);
      // The finished transcript is published: the prompt and the answer, each with the credential hidden.
      const published = (): Post | undefined => [...s.hub.posts].reverse().find((post) => !post.update.busy && (post.update.messages?.length ?? 0) >= 2);
      await s.hub.until(() => published() !== undefined);
      expect(published()?.update.messages?.map((message) => message.role)).toEqual(["user", "assistant"]);
      for (const post of s.hub.posts) {
        expect(post.raw).not.toContain(FIXTURE_TOKEN);
        expect(post.raw).not.toContain(reasoning);
      }
    } finally {
      // A failed expectation must not leave the scripted stream parked.
      held.resolve();
      await s.close();
    }
  }, TIMEOUT_MS);
});
