// The idle wake of the external child channel (keryx-external-child-channel §6.3,
// D-10, AC12; lane 3C). The controller is driven with a fake host; the server's
// wiring is driven in an in-process `keryx acp --profile shell` connection whose
// child is a scripted fake process. No vendor CLI is started.

import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import type { NormalizedRequest, ProviderPort } from "../harness/provider/types";
import { CHILD_MESSAGE_BANNER } from "./child-channel";
import { BRIEF, claudeSessionOf, claudeTurn, gate, report, scriptedSpawn, testConfig } from "./child-channel.test-helpers";
import { ChildWakeController, type ChildWakeHost, type ChildWakeNotice } from "./child-channel-wake";
import { loadAcpFixtureProvider } from "./fixture-provider";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import type { Frame } from "./server-harness.test-helpers";
import { driveTurn, shellHarness, textRound, toolRound, type Round } from "./shell-profile.test-helpers";

const S = "sess-1";

/** A fake server: the session is idle unless `busy`, and a started turn stays open until the test ends it. */
function fakeHost(over: { cap?: number } = {}) {
  const state = { busy: false, pending: 0, cap: over.cap ?? 5 };
  const notices: ChildWakeNotice[] = [];
  const turns: { sessionId: string; end: () => void; fail: (e: Error) => void }[] = [];
  const host: ChildWakeHost = {
    canStart: () => !state.busy,
    pending: () => state.pending,
    maxAutoWake: () => state.cap,
    startTurn: (sessionId) =>
      new Promise<unknown>((resolve, reject) => {
        turns.push({ sessionId, end: () => resolve({}), fail: reject });
      }),
    notify: (notice) => notices.push(notice),
  };
  return { state, notices, turns, host, wake: new ChildWakeController(host) };
}

const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("ChildWakeController (§6.3)", () => {
  test("an envelope for an idle session starts one wake turn and tells the client started: true", () => {
    const f = fakeHost();
    f.state.pending = 1;
    expect(f.wake.inboxMessage(S, 1)).toBe("started");
    expect(f.turns).toHaveLength(1);
    expect(f.notices).toEqual([{ sessionId: S, pending: 1, started: true }]);
    expect(f.wake.count(S)).toBe(1);
  });

  test("no wake while a turn is running: that turn's drains deliver the envelope", () => {
    const f = fakeHost();
    f.state.busy = true;
    expect(f.wake.inboxMessage(S, 1)).toBe("busy");
    expect(f.turns).toHaveLength(0);
    expect(f.notices).toEqual([]);
    expect(f.wake.count(S)).toBe(0);
  });

  test("an inbox a child_wait already emptied wakes nothing", () => {
    const f = fakeHost();
    expect(f.wake.inboxMessage(S, 0)).toBe("empty");
    expect(f.turns).toHaveLength(0);
  });

  test("no second wake for envelopes that arrive while a wake turn is starting", () => {
    const f = fakeHost();
    expect(f.wake.inboxMessage(S, 1)).toBe("started");
    // The turn has not taken its slot yet: the server would still call the session idle.
    expect(f.wake.inboxMessage(S, 2)).toBe("wake-pending");
    expect(f.wake.inboxMessage(S, 3)).toBe("wake-pending");
    expect(f.turns).toHaveLength(1);
    expect(f.wake.count(S)).toBe(1);
  });

  test("at the cap no turn starts, the client is told started: false, and the envelopes stay pending", () => {
    const f = fakeHost({ cap: 2 });
    for (let i = 0; i < 2; i++) {
      expect(f.wake.inboxMessage(S, 1)).toBe("started");
      f.wake.turnEnded(S, { wake: true, cancelled: false });
    }
    f.notices.length = 0;
    f.state.pending = 4;
    expect(f.wake.inboxMessage(S, 4)).toBe("capped");
    expect(f.turns).toHaveLength(2);
    expect(f.notices).toEqual([{ sessionId: S, pending: 4, started: false }]);
    expect(f.wake.count(S)).toBe(2);
  });

  test("KERYX_SHELL_MAX_AUTO_WAKE=0 disables the wake", () => {
    const f = fakeHost({ cap: 0 });
    expect(f.wake.inboxMessage(S, 1)).toBe("capped");
    expect(f.turns).toHaveLength(0);
  });

  test("an operator prompt resets the counter", () => {
    const f = fakeHost({ cap: 1 });
    expect(f.wake.inboxMessage(S, 1)).toBe("started");
    f.wake.turnEnded(S, { wake: true, cancelled: false });
    expect(f.wake.inboxMessage(S, 1)).toBe("capped");
    f.wake.operatorPrompt(S);
    expect(f.wake.count(S)).toBe(0);
    expect(f.wake.inboxMessage(S, 1)).toBe("started");
  });

  test("the counter is per session", () => {
    const f = fakeHost({ cap: 1 });
    expect(f.wake.inboxMessage("a", 1)).toBe("started");
    expect(f.wake.inboxMessage("b", 1)).toBe("started");
    expect(f.wake.count("a")).toBe(1);
    expect(f.wake.count("b")).toBe(1);
  });

  test("the end of a wake turn is told once, as finished, with the inbox size then", async () => {
    const f = fakeHost();
    f.wake.inboxMessage(S, 1);
    f.notices.length = 0;
    f.wake.turnEnded(S, { wake: true, cancelled: false });
    expect(f.notices).toEqual([{ sessionId: S, pending: 0, started: true, finished: true }]);
    f.turns[0]!.end();
    await tick();
    expect(f.notices).toHaveLength(1);
    expect(f.wake.isWaking(S)).toBe(false);
  });

  test("an envelope that came after a turn's last drain wakes the session when the turn ends", () => {
    const f = fakeHost();
    f.state.pending = 1;
    expect(f.wake.turnEnded(S, { wake: false, cancelled: false })).toBe("started");
    expect(f.turns).toHaveLength(1);
  });

  test("a turn the operator cancelled leaves the inbox for the next prompt", () => {
    const f = fakeHost();
    f.wake.inboxMessage(S, 1);
    f.state.pending = 1;
    f.notices.length = 0;
    expect(f.wake.turnEnded(S, { wake: true, cancelled: true })).toBeUndefined();
    expect(f.turns).toHaveLength(1);
    expect(f.notices).toEqual([{ sessionId: S, pending: 1, started: true, finished: true }]);
  });

  test("the finished notice of one wake turn comes before the next wake's started notice", () => {
    const f = fakeHost();
    f.wake.inboxMessage(S, 1);
    f.state.pending = 1;
    f.notices.length = 0;
    expect(f.wake.turnEnded(S, { wake: true, cancelled: false })).toBe("started");
    expect(f.notices).toEqual([
      { sessionId: S, pending: 1, started: true, finished: true },
      { sessionId: S, pending: 1, started: true },
    ]);
  });

  test("a wake turn the server refused is told finished, so the client is not left busy", async () => {
    const f = fakeHost();
    const errors: string[] = [];
    const wake = new ChildWakeController({ ...f.host, logError: (m) => errors.push(m) });
    wake.inboxMessage(S, 1);
    f.turns[0]!.fail(new Error("session-busy"));
    await tick();
    expect(f.notices.at(-1)).toEqual({ sessionId: S, pending: 0, started: true, finished: true });
    expect(wake.isWaking(S)).toBe(false);
    expect(errors.join("\n")).toContain("session-busy");
  });

  test("forget drops a released session's counter", () => {
    const f = fakeHost({ cap: 1 });
    f.wake.inboxMessage(S, 1);
    f.wake.forget(S);
    expect(f.wake.count(S)).toBe(0);
    expect(f.wake.isWaking(S)).toBe(false);
  });
});

// ---- the wake in a keryx acp shell-profile connection -------------------------------------------------------------

const T = 60_000;
const managedStart = { task: "notes", brief: BRIEF, runtime: { kind: "external", agent: "claude", managed: true } };

/** The fixture provider over `rounds`, with every request it was sent; call number `held.call` waits for `held.until`. */
function capturingProvider(rounds: readonly Round[], held?: { call: number; until: Promise<void> }): { provider: ProviderPort; requests: NormalizedRequest[] } {
  const file = path.join(tmpdir(), `keryx-child-wake-fixture-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify({ turns: rounds }), "utf8");
  const base = loadAcpFixtureProvider(file);
  const requests: NormalizedRequest[] = [];
  return {
    requests,
    provider: {
      describe: () => base.describe(),
      stream: (request, opts) => {
        requests.push(request);
        if (held === undefined || requests.length - 1 !== held.call) return base.stream(request, opts);
        return (async function* () {
          await held.until;
          yield* base.stream(request, opts);
        })();
      },
    },
  };
}

type WakeFrame = Frame & { params?: Record<string, unknown> };
const isWake = (f: Frame): boolean => f.method === KERYX_ACP_EXTENSION_METHODS.childWake;
const wakeParams = (f: Frame) => (f as WakeFrame).params as Record<string, unknown>;
const lastUser = (request: NormalizedRequest | undefined) =>
  [...(request?.messages ?? [])].reverse().find((m) => m.role === "user");
const text = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/** A connection whose child answers NEEDS_CONTEXT every turn (escalated); its first turn is held until `hold.open()`. */
function wakeHarness(rounds: readonly Round[], env?: Record<string, string>, held?: { call: number; until: Promise<void> }) {
  const hold = gate();
  const spawn = scriptedSpawn((call, n) =>
    claudeTurn(claudeSessionOf(call.argv) ?? "s", JSON.stringify(report("NEEDS_CONTEXT")), n === 0 ? { hold: hold.promise } : {}),
  );
  const { provider, requests } = capturingProvider(rounds, held);
  const h = shellHarness({
    storedMode: "trust",
    clientCapabilities: { _meta: { keryx: { managedChildren: true } } },
    serverOptions: {
      provider,
      childChannelDeps: { spawn, env: { PATH: process.env.PATH ?? "" }, gate: async () => ({ ok: true, config: testConfig({ isolation: "shared" }) }) },
      ...(env !== undefined ? { childWakeEnv: env } : {}),
    },
  });
  return { h, hold, spawn, requests };
}

/** The n-th (0-based) `_keryx/child_wake` frame matching `match`, waited for. */
async function nthWake(h: ReturnType<typeof shellHarness>, n: number, match: (p: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
  const seen = () => h.frames.filter((f) => isWake(f) && match(wakeParams(f)));
  if (seen().length > n) return wakeParams(seen()[n]!);
  await h.waitFor(() => seen().length > n);
  return wakeParams(seen()[n]!);
}

const started = (p: Record<string, unknown>) => p["started"] === true && p["finished"] === undefined;
const finished = (p: Record<string, unknown>) => p["finished"] === true;
const capped = (p: Record<string, unknown>) => p["started"] === false;

describe("the idle wake in a keryx acp shell-profile connection (§6.3)", () => {
  test("AC12 a child message for an idle parent starts one turn of origin child-message inside the server, which begins with the inbox drain, and sends _keryx/child_wake started: true", async () => {
    const { h, hold, requests } = wakeHarness([toolRound("c1", "spawn_subagent", managedStart), textRound("started"), textRound("read it")]);
    await h.initialize();
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "start a child");
    expect(requests).toHaveLength(2);
    hold.open();

    expect(await nthWake(h, 0, started)).toEqual({ sessionId, pending: 1, started: true });
    const end = await nthWake(h, 0, finished);
    expect(end).toEqual({ sessionId, pending: 0, started: true, finished: true });

    // One turn, one model call, and the model was sent the drained inbox as the turn's input.
    expect(requests).toHaveLength(3);
    const input = lastUser(requests[2]);
    expect(input?.provenance).toBe("tool");
    expect(text(input?.content)).toContain(CHILD_MESSAGE_BANNER);
    expect(text(input?.content)).toContain("<child-message");
    // The turn was keryx's: no operator line went into it.
    expect(requests[2]!.messages.filter((m) => m.role === "user" && text(m.content) === "")).toHaveLength(0);
    expect(JSON.stringify(h.frames)).toContain("read it");
    expect(h.frames.filter((f) => isWake(f) && started(wakeParams(f)))).toHaveLength(1);
    await h.end();
  }, T);

  test("AC12 at the cap no turn starts, the notification carries started: false, and the message waits for the next turn the user starts", async () => {
    const { h, hold, requests } = wakeHarness(
      [toolRound("c1", "spawn_subagent", managedStart), textRound("started"), textRound("looking"), textRound("seen it")],
      { KERYX_SHELL_MAX_AUTO_WAKE: "0" },
    );
    await h.initialize();
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "start a child");
    hold.open();

    expect(await nthWake(h, 0, capped)).toEqual({ sessionId, pending: 1, started: false });
    expect(requests).toHaveLength(2);
    expect(h.frames.some((f) => isWake(f) && wakeParams(f)["started"] === true)).toBe(false);

    // The operator's next prompt delivers it (the drain after a plain-text answer).
    await driveTurn(h, sessionId, "anything new?");
    expect(requests.slice(2).some((r) => r.messages.some((m) => text(m.content).includes("<child-message")))).toBe(true);
    expect(h.frames.some((f) => isWake(f) && wakeParams(f)["started"] === true)).toBe(false);
    await h.end();
  }, T);

  test("AC12 an operator prompt resets the counter: capped after one wake, woken again after the operator spoke", async () => {
    const { h, hold, requests } = wakeHarness(
      [
        toolRound("c1", "spawn_subagent", managedStart), textRound("started"),
        textRound("wake one"),
        textRound("operator turn"), textRound("operator saw it"),
        textRound("wake two"),
      ],
      { KERYX_SHELL_MAX_AUTO_WAKE: "1" },
    );
    await h.initialize();
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "start a child");
    hold.open();
    await nthWake(h, 0, finished);
    expect(requests).toHaveLength(3);

    type Fleet = { params?: { event?: Record<string, unknown> } };
    const idle = await h.waitFor((f) => {
      const e = (f as Fleet).params?.event;
      return f.method === KERYX_ACP_EXTENSION_METHODS.subagent && e?.["kind"] === "upsert" && e["managed"] === true && e["status"] === "idle";
    });
    const runId = (idle as Fleet).params!.event!["id"] as string;

    // The channel says `idle` before its turn loop has ended (`settleIdle` persists after the upsert), and a
    // message sent in between is queued, not started. Give the loop time to end before messaging the child.
    const loopEnded = () => new Promise<void>((resolve) => setTimeout(resolve, 300));
    await loopEnded();

    // The operator messages the child; its next escalated turn finds the counter at the cap.
    const send1 = h.request(KERYX_ACP_EXTENSION_METHODS.childSend, { sessionId, runId, text: "go on" });
    expect((await h.waitFor((f) => f.id === send1)).result).toMatchObject({ started: true });
    expect(await nthWake(h, 0, capped)).toEqual({ sessionId, pending: 1, started: false });
    expect(requests).toHaveLength(3);

    // An operator prompt resets the counter and drains the waiting message.
    await driveTurn(h, sessionId, "what did it say?");
    expect(requests).toHaveLength(5);

    await loopEnded();
    const send2 = h.request(KERYX_ACP_EXTENSION_METHODS.childSend, { sessionId, runId, text: "go on again" });
    expect((await h.waitFor((f) => f.id === send2)).result).toMatchObject({ started: true });
    expect(await nthWake(h, 1, started)).toEqual({ sessionId, pending: 1, started: true });
    await nthWake(h, 1, finished);
    expect(requests).toHaveLength(6);
    expect(text(lastUser(requests[5])?.content)).toContain("<child-message");
    await h.end();
  }, T);

  test("a client prompt while a wake turn runs is refused as for any busy session", async () => {
    // The wake turn (the third model call) is held in its model call until the operator's prompt has been answered.
    const slow = gate();
    const { h, hold } = wakeHarness(
      [toolRound("c1", "spawn_subagent", managedStart), textRound("started"), textRound("reading")],
      undefined,
      { call: 2, until: slow.promise },
    );
    await h.initialize();
    const { sessionId } = await h.newSession();
    await driveTurn(h, sessionId, "start a child");
    hold.open();
    await nthWake(h, 0, started);
    // Sent right after the started notice: the wake turn holds the session's slot, or is about to take it.
    const id = h.prompt(sessionId, "hello?");
    const reply = await h.waitFor((f) => f.id === id && f.method === undefined);
    expect(reply.error?.data?.["condition"]).toBe("session-busy");
    slow.open();
    expect(await nthWake(h, 0, finished)).toMatchObject({ sessionId, finished: true });
    expect(JSON.stringify(h.frames)).toContain("reading");
    await h.end();
  }, T);
});
