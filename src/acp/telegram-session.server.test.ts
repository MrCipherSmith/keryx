import { existsSync, mkdirSync } from "node:fs";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { FORWARDED_TAG } from "../assistant/forwarded-message";
import { expect, test } from "bun:test";
import type { ProviderPort } from "../harness/provider/types";
import path from "node:path";
import { sessionDir } from "../session/paths";
import { openSession } from "../session/store";
import { writeSessionSyncState, writeSessionSyncStop } from "../session/sync/state";
import { ACP_PROTOCOL_VERSION } from "./protocol";
import { ACP_PERMISSION_OPTION_IDS } from "./permission";
import { harness } from "./server-harness.test-helpers";
import { driveTurn, recordingProvider, removeFixtureFiles, shellHarness, textRound, toolRound } from "./shell-profile.test-helpers";
import { ACP_TELEGRAM_SESSION_METHOD } from "./telegram-session";

async function open(h: ReturnType<typeof harness>): Promise<string> {
  const init = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION });
  await h.waitFor((frame) => frame.id === init);
  const request = h.request("session/new", { cwd: h.projectDir, mcpServers: [] });
  const response = await h.waitFor((frame) => frame.id === request);
  return String(response.result?.sessionId);
}

test("session control is unavailable by default and refuses an unheld session", async () => {
  const h = harness({ profile: "shell", provider: {} as ProviderPort });
  try {
    const sessionId = await open(h);
    const request = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    expect((await h.waitFor((frame) => frame.id === request)).result).toEqual({ sessionId, state: "unavailable", reason: "capability-unavailable" });
    const unknown = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId: "unheld" });
    expect((await h.waitFor((frame) => frame.id === unknown)).result).toEqual({ sessionId: "unheld", state: "unavailable", reason: "lease-lost" });
  } finally { await h.end(); }
});

test("session control binds the held root, emits state, and closes on connection end", async () => {
  const inputs: { sessionId: string; project: string; owner: { kind: string; incarnation: string; generation: string } }[] = [];
  let closed = 0;
  const h = harness({ profile: "shell", provider: {} as ProviderPort, telegramBindingTestOnly: { create: (input) => {
    inputs.push(input);
    return { start: async () => ({ ok: true, threadId: 123 }), close: async () => { closed++; }, reply: async () => true };
  } } });
  try {
    const sessionId = await open(h);
    const unknown = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId: "unheld" });
    await h.waitFor((frame) => frame.id === unknown);
    expect(inputs).toHaveLength(0);
    const request = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId, topicName: "work" });
    const reply = await h.waitFor((frame) => frame.id === request);
    expect(reply.result).toEqual({ sessionId, state: "active" });
    expect(inputs[0]?.project).toBe(h.projectDir);
    expect(inputs[0]?.owner.kind).toBe("desktop");
    expect(inputs[0]?.owner.generation).toBeTruthy();
    expect(h.frames.some((frame) => frame.method === "session/update" && frame.params?.update?.sessionUpdate === "_keryx/telegram/session")).toBe(true);
  } finally { await h.end(); }
  expect(closed).toBe(1);
});

test.each([
  ["archived", "_keryx/session_flags", { archived: true }],
  ["moved to the trash", "_keryx/session_trash", {}],
] as const)("a session %s in the app ends its topic at once; one that is only pinned keeps it", async (_what, method, change) => {
  let closed = 0;
  const h = harness({ profile: "shell", provider: {} as ProviderPort, telegramBindingTestOnly: { create: () => ({ start: async () => ({ ok: true, threadId: 123 }), close: async () => { closed++; }, reply: async () => true }) } });
  const call = async (name: string, params: Record<string, unknown>) => {
    const id = h.request(name, params);
    return h.waitFor((frame) => frame.id === id);
  };
  try {
    const sessionId = await open(h);
    await call(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    expect((await call("_keryx/session_flags", { sessionId, cwd: h.projectDir, pinned: true })).error).toBeUndefined();
    expect((await call(ACP_TELEGRAM_SESSION_METHOD, { operation: "status", sessionId })).result).toEqual({ sessionId, state: "active" });
    expect(closed).toBe(0);
    expect((await call(method, { sessionId, cwd: h.projectDir, ...change })).error).toBeUndefined();
    expect(closed).toBe(1);
  } finally { await h.end(); }
});

test("trusted inbound shares the ACP turn slot and refuses busy, duplicate and invalid actor", async () => {
  let onLine!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const enteredTurn = new Promise<void>((resolve) => { entered = resolve; });
  let turns = 0;
  const replies: string[] = [];
  const provider = {
    describe: () => ({ capabilities: { streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
    stream: (_request: unknown, opts: { attemptId: string }) => (async function* () {
      turns++; entered(); await wait;
      yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "done" };
      yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" };
    })(),
  } as unknown as ProviderPort;
  const h = harness({ profile: "shell", provider, telegramBindingTestOnly: { create: (input) => {
    onLine = input.onLine;
    return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async (text) => { replies.push(text); return true; } };
  } } });
  try {
    const sessionId = await open(h);
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    await h.waitFor((frame) => frame.id === attach);
    const meta = { updateId: 1, threadId: 123, fromId: 42, receivedAt: Date.now() };
    const first = onLine("first", meta);
    await enteredTurn;
    const startIndex = h.frames.findIndex((frame) => frame.method === "session/update" && frame.params?.update?.sessionUpdate === "_keryx/telegram/turn" && (frame.params.update as { phase?: string }).phase === "started");
    expect(startIndex).toBeGreaterThanOrEqual(0);
    expect(h.frames[startIndex + 1]?.params?.update?.sessionUpdate).toBe("user_message_chunk");
    expect(h.frames[startIndex + 1]?.params?.update?.content?.text).toBe("first");
    await onLine("second", { ...meta, updateId: 2 });
    await onLine("duplicate", meta);
    await onLine("forged", { ...meta, updateId: 3, fromId: 0 });
    expect(turns).toBe(1);
    expect(replies).toEqual(["Input refused: this session is busy.", "Input refused: this update was already received.", "Input refused: invalid sender or message."]);
    release();
    await first;
    await h.waitFor((frame) => frame.method === "session/update" && frame.params?.update?.sessionUpdate === "_keryx/telegram/turn" && (frame.params.update as { phase?: string }).phase === "finished");
    const persisted = openSession({ cwd: h.projectDir, dataDir: path.join(h.projectDir, "data"), resumeId: sessionId });
    expect(persisted.archive.find((message) => message.role === "user")).toMatchObject({ content: "first", source: "telegram" });
  } finally { release(); await h.end(); }
});

test("a model call retried inside a topic's turn replies once, without the failed call's cut-off text, and the turn stays the topic's", async () => {
  let onLine!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
  const replies: string[] = [];
  const { provider, requests } = recordingProvider([
    [{ kind: "text_delta", text: "Two tick" }, { kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "HTTP 504" } }],
    textRound("Two tickets are open."),
  ]);
  const h = harness({ profile: "shell", provider, telegramBindingTestOnly: { create: (input) => {
    onLine = input.onLine;
    return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async (text) => { replies.push(text); return true; } };
  } } });
  try {
    const sessionId = await open(h);
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    await h.waitFor((frame) => frame.id === attach);
    await onLine("which tickets are open?", { updateId: 1, threadId: 123, fromId: 42, receivedAt: Date.now() });
    await h.waitFor((frame) => frame.method === "session/update" && frame.params?.update?.sessionUpdate === "_keryx/telegram/turn" && (frame.params.update as { phase?: string }).phase === "finished");
    expect(requests).toHaveLength(2);
    expect(replies.filter((text) => text.includes("Two tick"))).toEqual(["Two tickets are open."]);
    // The message is in the history once, still marked as the topic's.
    const persisted = openSession({ cwd: h.projectDir, dataDir: path.join(h.projectDir, "data"), resumeId: sessionId });
    expect(persisted.archive.filter((message) => message.role === "user")).toMatchObject([{ content: "which tickets are open?", source: "telegram" }]);
  } finally { await h.end(); }
}, 20_000);

test("Telegram stop aborts only its own turn and suppresses its final reply", async () => {
  let onLine!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const replies: string[] = [];
  const provider = {
    describe: () => ({ capabilities: { streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
    stream: (_request: unknown, opts: { attemptId: string }) => (async function* () {
      started(); await wait;
      yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "should not appear" };
      yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" };
    })(),
  } as unknown as ProviderPort;
  const h = harness({ profile: "shell", provider, telegramBindingTestOnly: { create: (input) => {
    onLine = input.onLine;
    return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async (text) => { replies.push(text); return true; } };
  } } });
  try {
    const sessionId = await open(h);
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    await h.waitFor((f) => f.id === attach);
    const meta = { updateId: 1, threadId: 123, fromId: 42, receivedAt: Date.now() };
    await onLine("hello", meta);
    await entered;
    await onLine("/stop", { ...meta, updateId: 2 });
    expect(replies).toContain("Stopping the Telegram turn.");
    finish();
  } finally { finish(); await h.end(); }
  expect(replies).not.toContain("should not appear");
});

/** Made up, and put together here so that no scanner reads one in the file. */
const LINE_SECRET = ["kD8f2LmQp9", "xZr4TvWn7Yb3"].join("");

test("final Telegram response is emitted once with secrets redacted", async () => {
  let onLine!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
  let replied!: () => void;
  const replySeen = new Promise<void>((resolve) => { replied = resolve; });
  const replies: string[] = [];
  const provider = {
    describe: () => ({ capabilities: { streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
    stream: (_request: unknown, opts: { attemptId: string }) => (async function* () {
      yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: `final answer Authorization: Bearer test-secret-token-value-123456789\n\nAPI key:\n\n${LINE_SECRET}` };
      yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" };
    })(),
  } as unknown as ProviderPort;
  const h = harness({ profile: "shell", provider, telegramBindingTestOnly: { create: (input) => {
    onLine = input.onLine;
    return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async (text) => { replies.push(text); replied(); return true; } };
  } } });
  try {
    const sessionId = await open(h);
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    await h.waitFor((f) => f.id === attach);
    await onLine("hello", { updateId: 1, threadId: 123, fromId: 42, receivedAt: Date.now() });
    await replySeen;
    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("final answer");
    expect(replies[0]).not.toContain("test-secret-token-value-123456789");
    expect(replies[0]).toContain("API key:\n\n[REDACTED:entropy]");
  } finally { await h.end(); }
});

test("Telegram stop and detach leave a Desktop-origin turn running", async () => {
  let onLine!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const replies: string[] = [];
  const provider = {
    describe: () => ({ capabilities: { streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
    stream: (_request: unknown, opts: { attemptId: string }) => (async function* () {
      started(); await wait;
      yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "desktop done" };
      yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" };
    })(),
  } as unknown as ProviderPort;
  const h = harness({ profile: "shell", provider, telegramBindingTestOnly: { create: (input) => {
    onLine = input.onLine;
    return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async (text) => { replies.push(text); return true; } };
  } } });
  try {
    const sessionId = await open(h);
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    await h.waitFor((f) => f.id === attach);
    const prompt = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "local" }] });
    await entered;
    await onLine("/stop", { updateId: 1, threadId: 123, fromId: 42, receivedAt: Date.now() });
    expect(replies).toEqual(["No Telegram turn is running for this attachment."]);
    const detach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "detach", sessionId });
    await h.waitFor((f) => f.id === detach);
    finish();
    expect((await h.waitFor((f) => f.id === prompt)).result?.stopReason).toBe("end_turn");
    expect(replies).toEqual(["No Telegram turn is running for this attachment."]);
  } finally { finish(); await h.end(); }
});

test("Desktop turns finish while Telegram replies queue in order and report unconfirmed delivery", async () => {
  const replies: string[] = [];
  let replyStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => { replyStarted = resolve; });
  let secondReplyStarted!: () => void;
  const secondStarted = new Promise<void>((resolve) => { secondReplyStarted = resolve; });
  let finishReply!: (accepted: boolean) => void;
  const firstReply = new Promise<boolean>((resolve) => { finishReply = resolve; });
  let turn = 0;
  const provider = {
    describe: () => ({ capabilities: { streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
    stream: (_request: unknown, opts: { attemptId: string }) => (async function* () {
      yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: `desktop answer ${++turn}` };
      yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" };
    })(),
  } as unknown as ProviderPort;
  const h = harness({ profile: "shell", provider, telegramBindingTestOnly: { create: () => ({
    start: async () => ({ ok: true, threadId: 123 }),
    close: async () => {},
    reply: async (text) => {
      replies.push(text);
      if (replies.length === 1) {
        replyStarted();
        return firstReply;
      }
      secondReplyStarted();
      return true;
    },
  }) } });
  try {
    const sessionId = await open(h);
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    await h.waitFor((f) => f.id === attach);
    const prompt = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "local" }] });
    await firstStarted;
    expect((await h.waitFor((f) => f.id === prompt)).result?.stopReason).toBe("end_turn");
    const next = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "next" }] });
    expect((await h.waitFor((f) => f.id === next)).result?.stopReason).toBe("end_turn");
    expect(replies).toEqual(["desktop answer 1"]);
    finishReply(false);
    const delivery = await h.waitFor((f) => f.params?.update?.sessionUpdate === "_keryx/telegram/delivery");
    expect(delivery.params).toMatchObject({ sessionId, update: { status: "unconfirmed" } });
    await secondStarted;
    expect(replies).toEqual(["desktop answer 1", "desktop answer 2"]);
  } finally { finishReply(false); await h.end(); }
});

test("production composition requires explicit Desktop opt-in and verified serve", async () => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const configDir = mkdtempSync(join(tmpdir(), "keryx-telegram-gate-"));
  const h = harness({ profile: "shell", provider: {} as ProviderPort, telegramSessionEnabled: true, shellConfigDir: configDir });
  try {
    const init = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: { _meta: { keryx: { telegramSession: true } } } });
    const initialized = await h.waitFor((frame) => frame.id === init);
    const meta = initialized.result?._meta as { keryx?: { extensions?: string[] } };
    expect(meta.keryx?.extensions).toContain(ACP_TELEGRAM_SESSION_METHOD);
    const create = h.request("session/new", { cwd: h.projectDir, mcpServers: [] });
    const sessionId = String((await h.waitFor((frame) => frame.id === create)).result?.sessionId);
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    expect((await h.waitFor((frame) => frame.id === attach)).result).toMatchObject({ sessionId, state: "unavailable" });
  } finally { await h.end(); rmSync(configDir, { recursive: true, force: true }); }
});

test("trusted host gate alone does not advertise capability to other clients", async () => {
  const h = harness({ profile: "shell", provider: {} as ProviderPort, telegramSessionEnabled: true });
  try {
    const init = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} });
    const initialized = await h.waitFor((frame) => frame.id === init);
    const meta = initialized.result?._meta as { keryx?: { extensions?: string[] } };
    expect(meta.keryx?.extensions).not.toContain(ACP_TELEGRAM_SESSION_METHOD);
  } finally { await h.end(); }
});

test("the Telegram client of a desktop session reads the Hub link from that session's own directory, each time it asks", async () => {
  let reader: (() => string | undefined) | undefined;
  const h = harness({ profile: "shell", provider: {} as ProviderPort, telegramBindingTestOnly: { create: (input) => {
    reader = input.hubLink;
    return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async () => true };
  } } });
  try {
    const sessionId = await open(h);
    const request = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    expect((await h.waitFor((frame) => frame.id === request)).result).toEqual({ sessionId, state: "active" });
    // Nothing is uploaded yet when the topic opens.
    expect(reader?.()).toBeUndefined();

    const dir = sessionDir(h.projectDir, sessionId, path.join(h.projectDir, "data"));
    const project = "3f2b8c1e-9a4d-4e7b-8c21-5d6f7a8b9c0d";
    const stored = "b7e1c2d3-4f5a-4b6c-9d7e-8f9a0b1c2d3e";
    writeSessionSyncState(dir, { hubUrl: "https://hub.example.test", hubProjectId: project, hubSessionId: stored, generation: 1, seq: 1, contextVersion: 1, prefixDigest: "digest" });
    expect(reader?.()).toBe(`https://hub.example.test/?project=${project}&view=library&synced=${stored}`);

    writeSessionSyncStop(dir, { code: "session-deleted", message: "gone" });
    expect(reader?.()).toBeUndefined();
  } finally { await h.end(); }
});

test("a forwarded line reaches the model as outside text, is no command, and is shown and replayed with its mark", async () => {
  let onLine!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
  const replies: string[] = [];
  const prompts: string[] = [];
  const provider = {
    describe: () => ({ capabilities: { streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
    stream: (request: { messages: { role: string; content: string }[] }, opts: { attemptId: string }) => (async function* () {
      prompts.push(request.messages.filter((message) => message.role === "user").at(-1)?.content ?? "");
      yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "noted" };
      yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" };
    })(),
  } as unknown as ProviderPort;
  const h = harness({ profile: "shell", provider, telegramBindingTestOnly: { create: (input) => {
    onLine = input.onLine;
    return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async (text) => { replies.push(text); return true; } };
  } } });
  const userChunks = () => h.frames.filter((frame) => frame.params?.update?.sessionUpdate === "user_message_chunk").map((frame) => frame.params?.update?.content?.text);
  try {
    const sessionId = await open(h);
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    await h.waitFor((f) => f.id === attach);
    const sent = `${FORWARDED_TAG} /stop`;
    await onLine(sent, { updateId: 1, threadId: 123, fromId: 42, receivedAt: Date.now() });
    await h.waitFor((frame) => frame.params?.update?.sessionUpdate === "_keryx/telegram/turn" && (frame.params.update as { phase?: string }).phase === "finished");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/\[external content [\w-]+ from telegram:forwarded-message: [^\n]*\]\n\/stop\n\[end of external content/);
    expect(replies).not.toContain("No Telegram turn is running for this attachment.");
    expect(userChunks()).toEqual([sent]);

    const load = h.request("session/load", { sessionId, cwd: h.projectDir, mcpServers: [] });
    expect((await h.waitFor((f) => f.id === load)).error).toBeUndefined();
    expect(userChunks()).toEqual([sent, sent]);
  } finally { await h.end(); }
});

test("a session's first turn with a forward and a linked issue keeps the two texts in blocks of their own", async () => {
  let onLine!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
  const prompts: string[] = [];
  const provider = {
    describe: () => ({ capabilities: { streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
    stream: (request: { messages: { role: string; content: string }[] }, opts: { attemptId: string }) => (async function* () {
      prompts.push(request.messages.filter((message) => message.role === "user").at(-1)?.content ?? "");
      yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "noted" };
      yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" };
    })(),
  } as unknown as ProviderPort;
  const h = harness({ profile: "shell", provider, telegramBindingTestOnly: { create: (input) => {
    onLine = input.onLine;
    return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async () => true };
  } } });
  try {
    const sessionId = await open(h);
    // The session's private link to its issue, as `withIssueBinding` stores it.
    const dataDir = path.join(h.projectDir, "data");
    const dir = sessionDir(h.projectDir, sessionId, dataDir);
    const key = "a".repeat(64);
    const url = "https://github.com/Org/repo/issues/9";
    mkdirSync(dir, { recursive: true });
    mkdirSync(path.join(dataDir, "issue-sessions"), { recursive: true });
    writeOwnerOnlyFileAtomic(path.join(dir, "issue-link.json"), JSON.stringify({ key }));
    writeOwnerOnlyFileAtomic(path.join(dataDir, "issue-sessions", `${key}.json`), JSON.stringify({ launch: { version: 1, sessionId, issue: { url } }, body: "Issue body", updatedAt: "2026-11-02T00:00:00Z" }));
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    await h.waitFor((f) => f.id === attach);
    await onLine(`${FORWARDED_TAG} close it`, { updateId: 1, threadId: 123, fromId: 42, receivedAt: Date.now() });
    await h.waitFor((frame) => frame.params?.update?.sessionUpdate === "_keryx/telegram/turn" && (frame.params.update as { phase?: string }).phase === "finished");
    const blocks = [...(prompts[0] ?? "").matchAll(/\[external content ([\w-]+) from ([^\n]*)\]\n([\s\S]*?)\n\[end of external content \1\]/g)];
    expect(blocks.map((block) => block[3])).toEqual(["close it", expect.stringContaining("Issue body")]);
    expect(blocks[0]?.[2]).toStartWith("telegram:forwarded-message");
    expect(blocks[1]?.[2]).toStartWith(url);
  } finally { await h.end(); }
});

// Keryx Desktop tells its owner so on the bot card: the session's mode is for what is typed in Desktop.
for (const mode of ["trust", "auto"] as const) {
  test(`a Telegram message asks before a command in a Desktop session set to ${mode}`, async () => {
    let onLine!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
    const h = shellHarness({
      storedMode: mode,
      rounds: [
        toolRound("typed", "shell_exec", { command: "touch from-desktop" }), textRound("done"),
        toolRound("sent", "shell_exec", { command: "touch from-telegram" }), textRound("done"),
      ],
      serverOptions: { telegramBindingTestOnly: { create: (input) => {
        onLine = input.onLine;
        return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async () => true };
      } } },
    });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
      await h.waitFor((frame) => frame.id === attach);
      // The mode is in force: the same kind of command typed in Desktop runs without a question.
      expect((await driveTurn(h, sessionId, "go")).asks).toHaveLength(0);
      expect(existsSync(path.join(h.projectDir, "from-desktop"))).toBe(true);

      const turn = onLine("go", { updateId: 1, threadId: 123, fromId: 42, receivedAt: Date.now() });
      const finished = (frame: (typeof h.frames)[number]) => frame.params?.update?.sessionUpdate === "_keryx/telegram/turn" && (frame.params.update as { phase?: string }).phase === "finished";
      const next = await h.waitFor((frame) => frame.method === "session/request_permission" || finished(frame));
      expect(next.method).toBe("session/request_permission");
      expect(existsSync(path.join(h.projectDir, "from-telegram"))).toBe(false);
      h.respond(next.id, { result: { outcome: { outcome: "selected", optionId: ACP_PERMISSION_OPTION_IDS.rejectOnce } } });
      await turn;
      await h.waitFor(finished);
      expect(existsSync(path.join(h.projectDir, "from-telegram"))).toBe(false);
    } finally {
      await h.end();
      removeFixtureFiles();
    }
  });
}
