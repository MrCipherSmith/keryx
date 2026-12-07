// The shell profile's opt-in Hub share, driven in-process against a fake Hub: an HTTP server that
// records every request and answers the machine poll. The real-Hub integration is a separate suite.

import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedEvent, ProviderPort } from "../harness/provider/types";
import { allowCheckout, saveEnrollment } from "../lib/hub-machine/config";
import { liveShellContextHeader, liveShellStreamHeader, type LiveShellCommand, type LiveShellUpdate } from "../remote-control/live-shell";
import { hubShareMessages, hubShareUsage } from "../tui/remote-control-text";
import { AcpHubShares } from "./hub-share";
import { ACP_PERMISSION_OPTION_IDS } from "./permission";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_AGENT_METHODS, ACP_CLIENT_METHODS, KERYX_HUB_SHARE_TURN_UPDATE, KERYX_HUB_SHARE_UPDATE } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { isUpdate, shellHarness, textRound, toolRound, updateOf, updates, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 30_000;
const POLL_MS = 20;
const text = hubShareMessages("desktop");
/** The fake token the transport's own tests use; assembled so no scanner reads it as a credential. */
const FIXTURE_TOKEN = "ghp_" + "a1B".repeat(12);

type Post = { readonly raw: string; readonly update: LiveShellUpdate };

/** A Hub that records what a machine sends it. `until` settles on the request that makes it true. */
function fakeHub() {
  const posts: Post[] = [];
  const queue: LiveShellCommand[] = [];
  const waiters: Array<{ done: () => boolean; resolve: () => void }> = [];
  const state = { deletes: 0, failing: false, requests: 0 };
  const settle = (): void => {
    for (const waiter of [...waiters]) {
      if (!waiter.done()) continue;
      waiters.splice(waiters.indexOf(waiter), 1);
      waiter.resolve();
    }
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      state.requests += 1;
      if (request.method === "DELETE") {
        state.deletes += 1;
        settle();
        return new Response(null, { status: 204 });
      }
      const raw = await request.text();
      posts.push({ raw, update: JSON.parse(raw) as LiveShellUpdate });
      const failing = state.failing;
      settle();
      if (failing) return new Response("unavailable", { status: 500 });
      return Response.json({ command: queue.shift() ?? null }, { headers: { [liveShellContextHeader]: "1", [liveShellStreamHeader]: "1" } });
    },
  });
  const until = (done: () => boolean): Promise<void> =>
    done() ? Promise.resolve() : new Promise((resolve) => waiters.push({ done, resolve }));
  return {
    origin: server.url.origin,
    posts,
    state,
    until,
    /** The next poll delivers `command`. */
    send: (command: LiveShellCommand): void => { queue.push(command); },
    last: (): LiveShellUpdate | undefined => posts.at(-1)?.update,
    stop: (): Promise<void> => server.stop(true),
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
async function sharedSession(options: { rounds?: readonly Round[]; provider?: ProviderPort; enroll?: boolean; profile?: "editor" | "shell" } = {}): Promise<Shared> {
  const hub = fakeHub();
  const configDir = path.join(mkdtempSync(path.join(tmpdir(), "keryx-acp-hub-share-")), "config");
  mkdirSync(configDir, { mode: 0o700 });
  const h = shellHarness({
    ...(options.rounds !== undefined ? { rounds: options.rounds } : {}),
    ...(options.profile !== undefined ? { profile: options.profile } : {}),
    serverOptions: {
      shellConfigDir: configDir,
      hubSharePollMsTestOnly: POLL_MS,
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
    },
  };
}

const stateIs = (wanted: string) => (frame: Frame): boolean =>
  isUpdate(KERYX_HUB_SHARE_UPDATE)(frame) && (updateOf(frame)["hubShare"] as { state?: unknown } | undefined)?.state === wanted;

/** Turns the share on and waits until the client is told it is shared. */
async function shareOn(s: Shared): Promise<void> {
  const reply = await s.command("hub on");
  expect(reply.result?.["text"]).toBe(`${text.starting}\n`);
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

describe("lease loss", () => {
  test("a session this connection no longer owns stops being shared at the next poll, and cannot be shared again", async () => {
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
    let owned = true;
    const seen: string[] = [];
    const off = Promise.withResolvers<void>();
    const submitted: string[] = [];
    const shares = new AcpHubShares({
      configDir,
      pollMs: POLL_MS,
      session: () => ({ cwd: checkout, history: [], lease }),
      owns: (_sessionId, held) => owned && held === lease,
      turn: () => undefined,
      opening: () => false,
      stopping: () => false,
      submit: async (_sessionId, line) => { submitted.push(line); },
      stop: () => undefined,
      sendState: (_sessionId, state) => {
        seen.push(state);
        if (state === "off") off.resolve();
      },
      logError: () => undefined,
    });
    try {
      expect(await shares.on("session-1")).toBe(text.starting);
      await hub.until(() => hub.posts.length >= 2);
      owned = false;
      // A message that arrives with the lease gone is not delivered either.
      hub.send({ id: operationId(), kind: "message", text: "too late" });
      await off.promise;
      await hub.until(() => hub.state.deletes === 1);
      expect(seen).toEqual(["connecting", "shared", "off"]);
      expect(submitted).toEqual([]);
      expect(shares.state("session-1")).toBe("off");
      expect(await shares.on("session-1")).toBe(text.leaseLost);
      expect(seen).toEqual(["connecting", "shared", "off"]);
    } finally {
      await shares.closeAll();
      await hub.stop();
    }
  }, TIMEOUT_MS);
});

describe("AC3 — one decision between the desktop and the Hub", () => {
  /** A shared session whose turn is waiting on the counted shell command, shown to both sides. */
  async function pendingAsk(command = COUNTED_COMMAND): Promise<{ s: Shared; ask: Frame; promptId: number }> {
    const s = await sharedSession({ rounds: [toolRound("c1", "shell_exec", { command }), textRound("done")] });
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
      const closed = await s.h.waitFor((f) => isUpdate("_keryx/telegram/decision")(f) && updateOf(f)["requestId"] === ask.id);
      expect(updateOf(closed)["phase"]).toBe("closed");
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
      await s.h.waitFor((f) => isUpdate("_keryx/telegram/decision")(f) && updateOf(f)["requestId"] === ask.id);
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
      expect(updates(s.h.frames, "_keryx/telegram/decision")).toEqual([]);
    } finally {
      await s.close();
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
