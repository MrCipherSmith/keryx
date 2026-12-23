// The child channel's idle wake (keryx-external-child-channel §6.3) in a session that is shared to the Team
// Hub. Both start turns nobody typed at the desktop, through the same prompt path, and neither suite of its
// own meets the other. Pinned here, as the server has them:
//
//   - a wake turn is the session's own turn, not a Hub turn: the Hub sees the session busy under a turn id
//     it can name in a Stop, the client is told nothing of a Hub turn, and the turn runs in the session's mode;
//   - a Hub message that arrives while the wake turn holds the session is refused, as any message for a busy
//     session is, and starts nothing;
//   - the rule that a turn the Hub started always asks holds after a wake turn, whatever the session's mode.

import type { ExternalSpawnPort } from "../harness/external/supervise";
import { claudeAnswers, claudeAsking, interactiveClaude } from "./child-channel-gate.test-helpers";
import { afterEach, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedRequest, ProviderPort } from "../harness/provider/types";
import { allowCheckout, saveEnrollment } from "../lib/hub-machine/config";
import { liveShellContextHeader, liveShellStreamHeader, liveShellSyncedHeader, type LiveShellCommand } from "../remote-control/live-shell";
import { liveShellTurnOriginHeader, type LiveShellOriginUpdate } from "../remote-control/live-shell-origin";
import { BRIEF, claudeSessionOf, claudeTurn, gate, report, scriptedSpawn, testConfig } from "./child-channel.test-helpers";
import { loadAcpFixtureProvider } from "./fixture-provider";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_CLIENT_METHODS, KERYX_HUB_SHARE_TURN_UPDATE, KERYX_HUB_SHARE_UPDATE } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { driveTurn, isUpdate, removeFixtureFiles, shellHarness, textRound, toolRound, updateOf, updates, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 60_000;
const POLL_MS = 20;
const TURN_ID = /^[0-9a-f-]{36}$/;
const managedStart = { task: "notes", brief: BRIEF, runtime: { kind: "external", agent: "claude", managed: true } };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  removeFixtureFiles();
});

/** A Hub that records what the machine sends it and answers each poll with the next queued command. */
function fakeHub() {
  const posts: LiveShellOriginUpdate[] = [];
  const queue: LiveShellCommand[] = [];
  const waiters: Array<{ done: () => boolean; resolve: () => void }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      posts.push(JSON.parse(await request.text()) as LiveShellOriginUpdate);
      for (const waiter of [...waiters]) {
        if (!waiter.done()) continue;
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
      return Response.json({ command: queue.shift() ?? null }, { headers: { [liveShellContextHeader]: "1", [liveShellStreamHeader]: "1", [liveShellSyncedHeader]: "1", [liveShellTurnOriginHeader]: "1" } });
    },
  });
  return {
    origin: server.url.origin,
    posts,
    /** Settles on the poll that makes `done` true. */
    until: (done: () => boolean): Promise<void> => (done() ? Promise.resolve() : new Promise((resolve) => waiters.push({ done, resolve }))),
    send: (command: LiveShellCommand): void => { queue.push(command); },
    last: (): LiveShellOriginUpdate | undefined => posts.at(-1),
    ack: (id: string) => posts.map((post) => post.ack).find((ack) => ack?.id === id),
    stop: (): Promise<void> => server.stop(true),
  };
}

/** The fixture provider over `rounds`; call number `held.call` waits for `held.until`. */
function heldProvider(rounds: readonly Round[], dir: string, held: { call: number; until: Promise<void> }): { provider: ProviderPort; requests: NormalizedRequest[] } {
  const file = path.join(dir, "rounds.json");
  writeFileSync(file, JSON.stringify({ turns: rounds }), "utf8");
  const base = loadAcpFixtureProvider(file);
  const requests: NormalizedRequest[] = [];
  return {
    requests,
    provider: {
      describe: () => base.describe(),
      stream: (request, opts) => {
        requests.push(request);
        if (requests.length - 1 !== held.call) return base.stream(request, opts);
        return (async function* () {
          await held.until;
          yield* base.stream(request, opts);
        })();
      },
    },
  };
}

const operationId = (): string => randomBytes(32).toString("hex");
const isWake = (frame: Frame): boolean => frame.method === KERYX_ACP_EXTENSION_METHODS.childWake;
const wakeParams = (frame: Frame): Record<string, unknown> => (frame as Frame & { params?: Record<string, unknown> }).params ?? {};
const isAsk = (frame: Frame): boolean => frame.method === ACP_CLIENT_METHODS.sessionRequestPermission;
const hubShareStateIs = (wanted: string) => (frame: Frame): boolean =>
  isUpdate(KERYX_HUB_SHARE_UPDATE)(frame) && (updateOf(frame)["hubShare"] as { state?: unknown } | undefined)?.state === wanted;

/**
 * A shell-profile connection in `trust` mode whose project is enrolled with a fake Hub and whose one session is
 * shared to it. Its managed child answers NEEDS_CONTEXT (escalated), held until `child.open()`; the wake turn's
 * first model call (the third of the connection) is held until `wake.open()`.
 */
async function sharedSessionWithChild(rounds: readonly Round[], ownSpawn?: ExternalSpawnPort) {
  const hub = fakeHub();
  const root = mkdtempSync(path.join(tmpdir(), "keryx-acp-child-hub-share-"));
  const configDir = path.join(root, "config");
  mkdirSync(configDir, { mode: 0o700 });
  const child = gate();
  const wake = gate();
  const spawn = ownSpawn ?? scriptedSpawn((call, n) =>
    claudeTurn(claudeSessionOf(call.argv) ?? "s", JSON.stringify(report("NEEDS_CONTEXT")), n === 0 ? { hold: child.promise } : {}),
  );
  const { provider, requests } = heldProvider(rounds, root, { call: 2, until: wake.promise });
  const h: ShellHarness = shellHarness({
    storedMode: "trust",
    clientCapabilities: { _meta: { keryx: { managedChildren: true } } },
    serverOptions: {
      provider,
      shellConfigDir: configDir,
      hubSharePollMsTestOnly: POLL_MS,
      childChannelDeps: { spawn, env: { PATH: process.env.PATH ?? "" }, gate: async () => ({ ok: true, config: testConfig({ isolation: "shared" }) }) },
    },
  });
  cleanups.push(async () => {
    // Nothing may stay held when a test fails half way.
    child.open();
    wake.open();
    await h.end();
    await hub.stop();
    rmSync(root, { recursive: true, force: true });
  });
  expect(Bun.spawnSync(["git", "-C", h.projectDir, "init", "-q"]).exitCode).toBe(0);
  saveEnrollment(configDir, { hubUrl: hub.origin, machineId: "machine-1", secret: "s".repeat(43) });
  allowCheckout(configDir, { projectId: "project-1", checkoutId: "checkout-1", cwd: h.projectDir, profileId: "profile-1" });
  await h.initialize();
  const { sessionId } = await h.newSession();
  const shareId = h.request(KERYX_ACP_EXTENSION_METHODS.command, { sessionId, name: "remote-control", args: "hub on" });
  expect((await h.waitFor((f) => f.id === shareId && f.method === undefined)).error).toBeUndefined();
  await h.waitFor(hubShareStateIs("shared"));
  return { h, hub, sessionId, child, wake, requests };
}

/** Answers every permission request with `allow_once` until `done` holds; the asks it answered. */
async function allowUntil(h: ShellHarness, done: () => boolean): Promise<Frame[]> {
  const answered: Frame[] = [];
  for (;;) {
    const next = await h.waitFor((f) => done() || (isAsk(f) && !answered.includes(f)));
    if (!isAsk(next) || answered.includes(next)) return answered;
    answered.push(next);
    h.respond(next.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  }
}

const wakeFinished = (h: ShellHarness) => (): boolean => h.frames.some((f) => isWake(f) && wakeParams(f)["finished"] === true);
const hubTurn = (h: ShellHarness, phase: string) => (): boolean =>
  h.frames.some((f) => isUpdate(KERYX_HUB_SHARE_TURN_UPDATE)(f) && updateOf(f)["phase"] === phase);

test("a wake turn in a session shared to the Hub is the session's own turn: the Hub sees it busy under a turn id, a Hub message is refused while it runs, and no Hub turn is announced", async () => {
  const s = await sharedSessionWithChild([
    toolRound("c1", "spawn_subagent", managedStart), textRound("started"),
    textRound("read the child's message"),
  ]);
  await driveTurn(s.h, s.sessionId, "start a child");
  await s.hub.until(() => s.hub.last()?.busy === false);
  s.child.open();
  await s.h.waitFor((f) => isWake(f) && wakeParams(f)["started"] === true);

  // The wake turn holds the session in its model call. The Hub is told so, with the id a Stop would name.
  await s.hub.until(() => s.hub.last()?.busy === true && s.hub.last()?.turnId !== undefined);
  expect(s.hub.last()?.turnId).toMatch(TURN_ID);
  // Nobody at the desktop started it (review LOGIC-W35-001): every update that names it says so; the prompt typed
  // before it was the client's own.
  const wakeTurnId = s.hub.last()?.turnId;
  const origins = (turnId: string | undefined) => [...new Set(s.hub.posts.filter((post) => post.turnId === turnId).map((post) => post.turnOrigin))];
  expect(origins(wakeTurnId)).toEqual(["automatic"]);
  const typedTurnId = s.hub.posts.find((post) => post.turnId !== undefined && post.turnId !== wakeTurnId)?.turnId;
  if (typedTurnId !== undefined) expect(origins(typedTurnId)).toEqual(["operator"]);

  // A message from the Hub now is refused, and starts nothing.
  const refused = operationId();
  s.hub.send({ id: refused, kind: "message", text: "from the hub, too early" });
  await s.hub.until(() => s.hub.ack(refused) !== undefined);
  expect(s.hub.ack(refused)?.status).toBe("rejected");
  expect(s.requests).toHaveLength(3);

  s.wake.open();
  await s.h.waitFor(wakeFinished(s.h));
  expect(JSON.stringify(s.h.frames)).toContain("read the child's message");
  // One wake turn, and the refused message never became a turn or a line of the conversation.
  expect(s.requests).toHaveLength(3);
  expect(updates(s.h.frames, KERYX_HUB_SHARE_TURN_UPDATE)).toEqual([]);
  expect(updates(s.h.frames, "user_message_chunk").map((update) => update.content?.text)).not.toContain("from the hub, too early");
  expect(JSON.stringify(s.requests)).not.toContain("from the hub, too early");
  await s.hub.until(() => s.hub.last()?.busy === false);
  expect(s.hub.last()?.turnId).toBeUndefined();
}, TIMEOUT_MS);

test("after a wake turn, a turn the Hub starts in the same trust-mode session still asks for its command, under its own turn id", async () => {
  const s = await sharedSessionWithChild([
    toolRound("c1", "spawn_subagent", managedStart), textRound("started"),
    textRound("read the child's message"),
    toolRound("x1", "shell_exec", { command: "echo ran >> hub-ran.log" }), textRound("done for the hub"),
  ]);
  await driveTurn(s.h, s.sessionId, "start a child");
  s.child.open();
  await s.h.waitFor((f) => isWake(f) && wakeParams(f)["started"] === true);
  await s.hub.until(() => s.hub.last()?.busy === true && s.hub.last()?.turnId !== undefined);
  const wakeTurnId = s.hub.last()?.turnId;
  s.wake.open();
  await s.h.waitFor(wakeFinished(s.h));
  await s.hub.until(() => s.hub.last()?.busy === false);

  const asksBefore = s.h.frames.filter(isAsk).length;
  const accepted = operationId();
  s.hub.send({ id: accepted, kind: "message", text: "run it" });
  await s.h.waitFor(hubTurn(s.h, "started"));
  const asks = await allowUntil(s.h, hubTurn(s.h, "finished"));

  // `trust` grants the desktop operator's own prompts; a turn the Hub started asks.
  expect(asks).toHaveLength(1);
  expect(s.h.frames.filter(isAsk)).toHaveLength(asksBefore + 1);
  expect(existsSync(path.join(s.h.projectDir, "hub-ran.log"))).toBe(true);
  const turn = updates(s.h.frames, KERYX_HUB_SHARE_TURN_UPDATE);
  expect(turn.map((update) => update["phase"])).toEqual(["started", "finished"]);
  expect(turn[0]?.["turnId"]).toMatch(TURN_ID);
  expect(turn[0]?.["turnId"]).not.toBe(wakeTurnId);
  await s.hub.until(() => s.hub.ack(accepted) !== undefined);
  expect(s.hub.ack(accepted)?.status).toBe("applied");
}, TIMEOUT_MS);

test("a child the Hub's message starts asks for its command, and so does the turn that answers it, in a trust-mode session", async () => {
  const childProcess = interactiveClaude((call) => ({ lines: claudeAsking(claudeSessionOf(call.argv) ?? "s", ["touch by-child"], JSON.stringify(report("DONE"))) }));
  const s = await sharedSessionWithChild([
    toolRound("c1", "spawn_subagent", managedStart), textRound("started"),
    toolRound("x1", "shell_exec", { command: "git status --short" }), textRound("read it"),
  ], childProcess);
  s.wake.open();
  s.hub.send({ id: operationId(), kind: "message", text: "start a child" });
  const title = (frame: Frame): unknown => (frame.params as { toolCall?: { title?: unknown } } | undefined)?.toolCall?.title;
  const allow = (frame: Frame): void => s.h.respond(frame.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  allow(await s.h.waitFor(isAsk));
  await s.h.waitFor(hubTurn(s.h, "finished"));

  const childAsk = await s.h.waitFor((frame) => isAsk(frame) && title(frame) === "@claude-1: run touch by-child");
  // The Hub sees that something waits, not what, and cannot answer it: a child's request is answered in Desktop.
  await s.hub.until(() => s.hub.last()?.context?.approval !== undefined);
  expect(s.hub.last()?.context?.approval).toMatchObject({ canAnswer: false });
  expect(JSON.stringify(s.hub.posts)).not.toContain("by-child");
  expect(claudeAnswers(childProcess.calls[0]!).size).toBe(0);
  allow(childAsk);

  const wakeAsk = await s.h.waitFor((frame) => isAsk(frame) && frame !== childAsk && JSON.stringify(frame.params).includes("git status --short"));
  expect(claudeAnswers(childProcess.calls[0]!).get("request-0")?.behavior).toBe("allow");
  allow(wakeAsk);
  await s.h.waitFor(wakeFinished(s.h));
  expect(s.h.frames.filter(isAsk)).toHaveLength(3);
}, TIMEOUT_MS);
