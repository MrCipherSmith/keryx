// Hub-session-sync 5.2: `keryx acp` leaves the session turn mark in the session directory while a prompt turn runs,
// so a sync reader (the background sender, `keryx sessions sync`) never copies a history that ends inside a turn.
// The mark opens when the turn starts and closes only once the session files hold the settled turn, on every exit.

import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import type { NormalizedEvent, ProviderPort, StreamOptions } from "../harness/provider/types";
import { SESSION_TURN_MARK_FILE, sessionTurnOpen } from "../lib/session-turn-mark";
import { loadContext } from "../session";
import { sessionDir } from "../session/paths";
import { subscribeSessionSync } from "../session/sync/signal";
import { ACP_PROTOCOL_VERSION } from "./protocol";
import { harness } from "./server-harness.test-helpers";

type Harness = ReturnType<typeof harness>;

const CAPABILITIES = {
  streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false,
  promptCaching: false, vision: false, tokenCounting: false, modelListing: false,
};

/** A provider that runs `during` inside each model call, then answers `answer`, or fails when `fail` is set. */
function provider(during: () => Promise<void> | void, fail = false): ProviderPort {
  return {
    describe: () => ({ capabilities: CAPABILITIES, descriptor: { providerId: "test" } }),
    stream: (_request, opts: StreamOptions): AsyncIterable<NormalizedEvent> =>
      (async function* (): AsyncGenerator<NormalizedEvent> {
        await during();
        if (fail) throw new Error("the model call failed");
        yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "answer" } as NormalizedEvent;
        yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" } as NormalizedEvent;
      })(),
  };
}

async function open(h: Harness): Promise<{ sessionId: string; dir: string }> {
  const init = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} });
  await h.waitFor((frame) => frame.id === init);
  const request = h.request("session/new", { cwd: h.projectDir, mcpServers: [] });
  const sessionId = String((await h.waitFor((frame) => frame.id === request)).result?.["sessionId"]);
  return { sessionId, dir: sessionDir(h.projectDir, sessionId, path.join(h.projectDir, "data")) };
}

const markGone = (dir: string): boolean => !sessionTurnOpen(dir) && !existsSync(path.join(dir, SESSION_TURN_MARK_FILE));

test("the mark is open while the turn runs and after its files are written, and closed when the prompt is answered", async () => {
  let dir = "";
  let openDuringTurn: boolean | undefined;
  let atCompletion: { open: boolean; settled: boolean } | undefined;
  const h = harness({ profile: "shell", provider: provider(() => { openDuringTurn = sessionTurnOpen(dir); }) });
  // The turn-completed signal is sent right after the turn's history is persisted.
  const unsubscribe = subscribeSessionSync((signal) => {
    if (signal.type !== "turn-completed" || signal.sessionDir !== dir) return;
    const context = loadContext(h.projectDir, signal.sessionId, path.join(h.projectDir, "data"));
    atCompletion = { open: sessionTurnOpen(dir), settled: context.some((message) => message.role === "assistant" && message.content === "answer") };
  });
  try {
    const session = await open(h);
    dir = session.dir;
    expect(sessionTurnOpen(dir)).toBe(false);
    const prompt = h.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "question" }] });
    const reply = await h.waitFor((frame) => frame.id === prompt);
    expect(reply.result?.["stopReason"]).toBe("end_turn");
    expect(openDuringTurn).toBe(true);
    // The files held the settled turn while the mark was still open: no reader could copy a mid-turn history.
    expect(atCompletion).toEqual({ open: true, settled: true });
    expect(markGone(dir)).toBe(true);
  } finally {
    unsubscribe();
    await h.end();
  }
});

test("a turn that fails closes the mark", async () => {
  let dir = "";
  let openDuringTurn: boolean | undefined;
  const h = harness({ profile: "shell", provider: provider(() => { openDuringTurn = sessionTurnOpen(dir); }, true) });
  try {
    const session = await open(h);
    dir = session.dir;
    const prompt = h.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "question" }] });
    await h.waitFor((frame) => frame.id === prompt);
    expect(openDuringTurn).toBe(true);
    expect(markGone(dir)).toBe(true);
  } finally {
    await h.end();
  }
});

test("a cancelled turn closes the mark", async () => {
  let entered!: () => void;
  const inTurn = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const h = harness({ profile: "shell", provider: provider(async () => { entered(); await held; }) });
  try {
    const session = await open(h);
    const { dir } = session;
    const prompt = h.request("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: "question" }] });
    await inTurn;
    expect(sessionTurnOpen(dir)).toBe(true);
    h.notify("session/cancel", { sessionId: session.sessionId });
    release();
    const reply = await h.waitFor((frame) => frame.id === prompt);
    expect(reply.result?.["stopReason"]).toBe("cancelled");
    expect(markGone(dir)).toBe(true);
  } finally {
    release();
    await h.end();
  }
});
