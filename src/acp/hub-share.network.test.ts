// The shell profile's opt-in Hub share against a real Team Hub: the Hub's own HTTP server on a loopback
// port, a machine it enrolled, and the in-process agent server joined to it by that enrollment. Every
// expectation about the Hub is read through the routes the web application calls, with its cookie.

import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fixture, publishCapabilities, success, type Fixture } from "../hub/remote-v2/fixture.test-support";
import { allowCheckout, saveEnrollment } from "../lib/hub-machine/config";
import type { LiveShellDetail, LiveShellSummary } from "../remote-control/live-shell";
import { hubShareMessages } from "../tui/remote-control-text";
import { ACP_PERMISSION_OPTION_IDS } from "./permission";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_AGENT_METHODS, ACP_CLIENT_METHODS, KERYX_HUB_SHARE_TURN_UPDATE, KERYX_HUB_SHARE_UPDATE } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { isUpdate, shellHarness, textRound, toolRound, updateOf, updates, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 30_000;
/** The longest a Hub read is polled for one expected state. */
const WAIT_MS = 10_000;
const POLL_MS = 20;
/** The checkout id the Hub fixture's inventory publishes. */
const CHECKOUT_ID = "checkout";
const COUNTED_COMMAND = "echo ran >> runs.log";
const text = hubShareMessages("desktop");

/**
 * Counts every request this process sends to `origin`, and passes each one through unchanged. The bodies of the
 * machine's live-shell updates are kept, so a test can read what the share told the Hub.
 */
function countRequests(origin: string): { readonly count: () => number; readonly updates: () => Record<string, unknown>[]; readonly restore: () => void } {
  const original = globalThis.fetch;
  let seen = 0;
  const posted: Record<string, unknown>[] = [];
  const counting = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith(origin)) seen += 1;
    if (url.startsWith(`${origin}/hub/v2/machines/`) && url.includes("/live-shells/") && init?.method === "POST" && typeof init.body === "string") {
      posted.push(JSON.parse(init.body) as Record<string, unknown>);
    }
    return original(input, init);
  };
  globalThis.fetch = Object.assign(counting, { preconnect: original.preconnect });
  return { count: () => seen, updates: () => [...posted], restore: () => { globalThis.fetch = original; } };
}

interface Joined {
  readonly hub: Fixture;
  readonly h: ShellHarness;
  readonly sessionId: string;
  /** Requests this process has sent to the Hub, the test's own included. */
  readonly sent: () => number;
  /** The live-shell updates the share has sent the Hub, in order. */
  readonly posted: () => Record<string, unknown>[];
  readonly command: (args: string) => Promise<Frame>;
  readonly states: () => unknown[];
  readonly live: () => Promise<LiveShellSummary[]>;
  readonly detail: (shellId: string, operationId?: string) => Promise<LiveShellDetail>;
  /** A mutation on the Hub's human route; answers the operation receipt. */
  readonly act: (shellId: string, action: string, body: Record<string, unknown>) => Promise<{ operationId: string }>;
  readonly close: () => Promise<void>;
}

let joined: Joined | undefined;
afterEach(async () => {
  const current = joined;
  joined = undefined;
  await current?.close();
});

/** A real Hub with one connected machine, and a shell-profile connection enrolled as that machine. */
async function join(rounds: readonly Round[] = []): Promise<Joined> {
  const hub = await fixture();
  const requests = countRequests(hub.origin);
  const configRoot = mkdtempSync(path.join(tmpdir(), "keryx-acp-hub-network-"));
  const configDir = path.join(configRoot, "config");
  mkdirSync(configDir, { mode: 0o700 });
  const h = shellHarness({ rounds, storedMode: "ask", serverOptions: { shellConfigDir: configDir, hubSharePollMsTestOnly: POLL_MS } });
  const close = async (): Promise<void> => {
    await h.end();
    requests.restore();
    await hub.close();
    rmSync(configRoot, { recursive: true, force: true });
  };
  try {
    const machine = await hub.enroll();
    await publishCapabilities(hub, await hub.connect(machine));
    expect(Bun.spawnSync(["git", "-C", h.projectDir, "init", "-q"]).exitCode).toBe(0);
    saveEnrollment(configDir, { hubUrl: hub.origin, machineId: machine.machineId, secret: machine.secret });
    allowCheckout(configDir, { projectId: hub.project.id, checkoutId: CHECKOUT_ID, cwd: h.projectDir, profileId: "native" });
    await h.initialize();
    const { sessionId } = await h.newSession();
    const projectPath = `/hub/v2/projects/${hub.project.id}/live-shells`;
    joined = {
      hub, h, sessionId, close,
      sent: requests.count,
      posted: requests.updates,
      command: (args) => {
        const id = h.request(KERYX_ACP_EXTENSION_METHODS.command, { sessionId, name: "remote-control", args });
        return h.waitFor((f) => f.id === id && f.method === undefined);
      },
      states: () => updates(h.frames, KERYX_HUB_SHARE_UPDATE).map((update) => (update["hubShare"] as { state?: unknown } | undefined)?.state),
      live: async () => (await success<{ shells: LiveShellSummary[] }>(await hub.call(projectPath, { cookie: hub.cookie }))).shells,
      detail: async (shellId, operationId) =>
        success<LiveShellDetail>(await hub.call(`${projectPath}/${shellId}${operationId === undefined ? "" : `?operationId=${operationId}`}`, { cookie: hub.cookie })),
      act: async (shellId, action, body) =>
        success<{ operationId: string }>(await hub.call(`${projectPath}/${shellId}/${action}`, { method: "POST", cookie: hub.cookie, body })),
    };
    return joined;
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * Reads the Hub until `done` holds. The human routes are request/response, so a read is repeated at the
 * share's own poll interval; the wait is bounded and fails with the last value read.
 */
async function eventually<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for ${what}; last read: ${JSON.stringify(value)}`);
    await Bun.sleep(POLL_MS);
  }
}

const stateIs = (wanted: string) => (frame: Frame): boolean =>
  isUpdate(KERYX_HUB_SHARE_UPDATE)(frame) && (updateOf(frame)["hubShare"] as { state?: unknown } | undefined)?.state === wanted;
const isAsk = (frame: Frame): boolean => frame.method === ACP_CLIENT_METHODS.sessionRequestPermission;
const replyTo = (id: number) => (frame: Frame): boolean => frame.id === id && frame.method === undefined;

/** Turns the share on and answers the one shell the project's live list then holds. */
async function shareOn(s: Joined): Promise<LiveShellSummary> {
  const reply = await s.command("hub on");
  expect(reply.result?.["text"]).toBe(`${text.starting}\n`);
  // The client reads the state it holds when the answer arrives: `connecting` is sent before the answer.
  const connecting = s.h.frames.findIndex(stateIs("connecting"));
  expect(connecting).toBeGreaterThanOrEqual(0);
  expect(connecting).toBeLessThan(s.h.frames.indexOf(reply));
  await s.h.waitFor(stateIs("shared"));
  const shells = await s.live();
  expect(shells).toHaveLength(1);
  // Proven by the length just asserted.
  return shells[0]!;
}

/** Takes control of the shell as one browser tab of the operator. */
async function claim(s: Joined, shellId: string): Promise<string> {
  const clientId = randomUUID();
  const claimed = await success<{ ok: boolean }>(await s.hub.call(`/hub/v2/projects/${s.hub.project.id}/live-shells/${shellId}/claim`, {
    method: "POST", cookie: s.hub.cookie, body: { clientId },
  }));
  expect(claimed.ok).toBe(true);
  return clientId;
}

describe("AC1 — a shared desktop session is driven through the Hub's human routes", () => {
  test("hub on puts the session in the project's live list and the client sees connecting, then shared", async () => {
    const s = await join();
    expect(await s.live()).toEqual([]);

    const shell = await shareOn(s);

    expect(s.states()).toEqual(["connecting", "shared"]);
    expect(shell).toMatchObject({ checkoutId: CHECKOUT_ID, title: `Keryx desktop · ${s.sessionId.slice(0, 8)}`, busy: false });
  }, TIMEOUT_MS);

  test("a message sent through the Hub starts a turn, and its reply reaches the Hub transcript", async () => {
    const s = await join([textRound("answer to the hub")]);
    const shell = await shareOn(s);
    const clientId = await claim(s, shell.id);

    const receipt = await s.act(shell.id, "message", { clientId, text: "Message from the Hub" });

    const finished = await s.h.waitFor((f) => isUpdate(KERYX_HUB_SHARE_TURN_UPDATE)(f) && updateOf(f)["phase"] === "finished");
    const turn = updates(s.h.frames, KERYX_HUB_SHARE_TURN_UPDATE);
    expect(turn.map((update) => update["phase"])).toEqual(["started", "finished"]);
    expect(turn[0]?.["turnId"]).toBe(updateOf(finished)["turnId"]);
    expect(updates(s.h.frames, "user_message_chunk").map((update) => update.content?.text)).toEqual(["Message from the Hub"]);
    const seen = await eventually("the reply in the Hub transcript and the applied delivery", () => s.detail(shell.id, receipt.operationId),
      (detail) => detail.delivery?.status === "applied" && detail.messages.length >= 2);
    expect(seen.messages).toEqual([{ role: "user", text: "Message from the Hub" }, { role: "assistant", text: "answer to the hub" }]);
    expect(seen.delivery).toMatchObject({ id: receipt.operationId, kind: "message", status: "applied" });
  }, TIMEOUT_MS);

  test("an approval answered allow through the Hub runs the tool call once and closes the desktop's request", async () => {
    const s = await join([toolRound("c1", "shell_exec", { command: COUNTED_COMMAND }), textRound("done")]);
    const runLog = path.join(s.h.projectDir, "runs.log");
    const shell = await shareOn(s);
    const clientId = await claim(s, shell.id);
    const promptId = s.h.prompt(s.sessionId, "go");
    const ask = await s.h.waitFor(isAsk);
    const pending = await eventually("the approval in the Hub detail", () => s.detail(shell.id), (detail) => detail.context?.approval !== undefined);
    const approval = pending.context?.approval;
    expect(approval).toMatchObject({ tool: "shell_exec", summary: COUNTED_COMMAND, canAnswer: true });
    expect(existsSync(runLog)).toBe(false);

    const receipt = await s.act(shell.id, "answer-approval", { clientId, approvalId: approval?.id, decision: "allow" });

    const closed = await s.h.waitFor((f) => isUpdate("_keryx/request")(f) && updateOf(f)["requestId"] === ask.id);
    expect(updateOf(closed)["request"]).toMatchObject({ kind: "permission", state: "answered", settled: { to: "answered", by: "owner", where: "hub" } });
    // The desktop never answers its own request: the turn ends on the Hub's decision alone.
    expect((await s.h.waitFor(replyTo(promptId))).result).toEqual({ stopReason: "end_turn" });
    expect(readFileSync(runLog, "utf8")).toBe("ran\n");
    const settled = await eventually("the applied answer and the finished turn in the Hub detail", () => s.detail(shell.id, receipt.operationId),
      (detail) => detail.delivery?.status === "applied" && !detail.shell.busy && detail.messages.some((message) => message.text === "done"));
    expect(settled.delivery).toMatchObject({ kind: "answer-approval", status: "applied" });
    expect(settled.context?.approval).toBeUndefined();
    expect(readFileSync(runLog, "utf8")).toBe("ran\n");
  }, TIMEOUT_MS);
});

describe("the share tells a Hub that asks what started each turn", () => {
  /** Waits until the share has told the Hub about a running turn; answers the updates that name it. */
  const namedTurn = async (s: Joined, turnId?: string): Promise<Record<string, unknown>[]> => {
    const naming = (): Record<string, unknown>[] =>
      s.posted().filter((update) => (turnId === undefined ? typeof update["turnId"] === "string" : update["turnId"] === turnId));
    return eventually("updates that name the running turn", async () => naming(), (found) => found.length >= 2);
  };

  test("a turn the desktop client prompted is told to the Hub as the operator's", async () => {
    const s = await join([toolRound("c1", "shell_exec", { command: COUNTED_COMMAND }), textRound("done")]);
    await shareOn(s);
    const promptId = s.h.prompt(s.sessionId, "go");
    // The ask holds the turn open, so the share's polls see it running.
    const ask = await s.h.waitFor(isAsk);
    const named = await namedTurn(s);
    expect(named.map((update) => update["turnOrigin"])).toEqual(named.map(() => "operator"));
    s.h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: ACP_PERMISSION_OPTION_IDS.rejectOnce } } });
    await s.h.waitFor(replyTo(promptId));
  }, TIMEOUT_MS);

  test("a turn a message sent through the Hub started is told to the Hub as automatic", async () => {
    const s = await join([toolRound("c1", "shell_exec", { command: COUNTED_COMMAND }), textRound("done")]);
    const shell = await shareOn(s);
    const clientId = await claim(s, shell.id);
    await s.act(shell.id, "message", { clientId, text: "Message from the Hub" });
    const started = await s.h.waitFor((f) => isUpdate(KERYX_HUB_SHARE_TURN_UPDATE)(f) && updateOf(f)["phase"] === "started");
    const turnId = updateOf(started)["turnId"] as string;
    const ask = await s.h.waitFor(isAsk);
    const named = await namedTurn(s, turnId);
    expect(named.map((update) => update["turnOrigin"])).toEqual(named.map(() => "automatic"));
    s.h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: ACP_PERMISSION_OPTION_IDS.rejectOnce } } });
    await s.h.waitFor((f) => isUpdate(KERYX_HUB_SHARE_TURN_UPDATE)(f) && updateOf(f)["phase"] === "finished");
  }, TIMEOUT_MS);
});

describe("AC2 — nothing reaches the Hub before the opt-in, and the share ends with it", () => {
  test("a new, prompted and reloaded session with no share sends the Hub no request (program V11)", async () => {
    const s = await join([textRound("plain answer")]);
    // Everything sent so far is the fixture's own setup; from here the test calls the Hub only where marked.
    const before = s.sent();

    const promptId = s.h.prompt(s.sessionId, "hello");
    expect((await s.h.waitFor(replyTo(promptId))).result).toEqual({ stopReason: "end_turn" });
    const loadId = s.h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId: s.sessionId, cwd: s.h.projectDir, mcpServers: [] });
    await s.h.waitFor(replyTo(loadId));
    expect((await s.command("hub status")).result?.["text"]).toBe(`${text.off}\n`);

    expect(s.sent()).toBe(before);
    expect(s.states()).toEqual([]);
    expect(await s.live()).toEqual([]);
    // The counter does see the agent server's requests: the opt-in is what sends the first ones.
    const afterRead = s.sent();
    await shareOn(s);
    // More than the one live-list read `shareOn` itself makes.
    expect(s.sent()).toBeGreaterThan(afterRead + 1);
  }, TIMEOUT_MS);

  test("hub off removes the session from the live list, the client sees off, and polling stops", async () => {
    const s = await join();
    await shareOn(s);

    expect((await s.command("hub off")).result?.["text"]).toBe(`${text.turnedOff}\n`);

    await s.h.waitFor(stateIs("off"));
    expect(s.states()).toEqual(["connecting", "shared", "off"]);
    await eventually("an empty live list", s.live, (shells) => shells.length === 0);
    const sent = s.sent();
    // Nothing can announce "no further poll": several poll intervals pass, and the count must not move.
    await Bun.sleep(POLL_MS * 6);
    expect(s.sent()).toBe(sent);
    expect(await s.live()).toEqual([]);
  }, TIMEOUT_MS);

  test("the end of the connection removes the session from the live list", async () => {
    const s = await join();
    await shareOn(s);

    await s.h.end();

    expect(s.states().at(-1)).toBe("off");
    expect(await s.live()).toEqual([]);
  }, TIMEOUT_MS);
});
