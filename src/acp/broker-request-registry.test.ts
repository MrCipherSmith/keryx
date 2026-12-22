// The broker adapter of the request registry (assistant v2 P2 slice 3, ADR-0001), on the wire of a project session in
// Keryx Desktop's `shell` profile with the assistant leg on (`KERYX_ASSISTANT=1`) and the request registry (always on):
//
//   - the row the leg posts to the assistant's broker is linked to the session's own record (`registryId`), so one
//     owner question is one record wherever it is shown;
//   - answered in Telegram: one transition, `answered` by the owner in `telegram`; Desktop's card drops on it;
//   - answered in Desktop: the Telegram card closes saying "Answered in Keryx Desktop", and a late press there is
//     refused naming the state and the place;
//   - the vetted format question: a Desktop answer the projected decision could not use is recorded `withdrawn`, not
//     `answered`, so the record follows what the tool got.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { listPending, requestStatus, resolveRequest } from "../assistant/broker";
import { createCallbackHandler } from "../assistant/callbacks";
import { escalatePending, readEscalation } from "../assistant/escalation";
import { assistantRequestsJournalPath } from "../assistant/paths";
import { fileRequestStore, RequestRegistry } from "../assistant/request-registry";
import { press, stubProvider, TELEGRAM } from "../assistant/telegram.test-helpers";
import type { AssistantRequest } from "../assistant/types";
import type { ProviderPort } from "../harness/provider/types";
import { ASK_USER_CANCEL, type AskUserFn } from "../lib/ask-user-contract";
import { FakeBotApi } from "../remote/fake-bot-api";
import { ACP_CLIENT_METHODS, ACP_PROTOCOL_VERSION, KERYX_REQUEST_UPDATE } from "./protocol";
import { harness } from "./server-harness.test-helpers";
import { removeFixtureFiles, shellHarness, textRound, toolRound, updates, type ShellHarness } from "./shell-profile.test-helpers";
import { ACP_TELEGRAM_SESSION_METHOD } from "./telegram-session";

const TIMEOUT_MS = 60_000;
const PERMISSION = ACP_CLIENT_METHODS.sessionRequestPermission;
const DEADLINE_MS = 60_000;
const SHELL = toolRound("x1", "shell_exec", { command: "echo registry" });

const cleanup: string[] = [];
afterEach(() => {
  removeFixtureFiles();
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  cleanup.push(dir);
  return dir;
}

function relayHarness(): { h: ShellHarness; dir: string } {
  const dir = path.join(tempDir("keryx-broker-registry-"), "home");
  mkdirSync(dir, { recursive: true });
  const h = shellHarness({
    rounds: [SHELL, textRound("done")],
    clientCapabilities: { _meta: { keryx: { askUser: true } } },
    serverOptions: { assistant: { env: { KERYX_ASSISTANT: "1" }, dir, pollMs: 10, deadlineMs: DEADLINE_MS } },
  });
  return { h, dir };
}

const journal = (dir: string) => RequestRegistry.load(fileRequestStore(dir)).registry;
const registryUpdates = (h: ShellHarness) => updates(h.frames, KERYX_REQUEST_UPDATE);

async function until<T>(read: () => T | undefined, what: string): Promise<T> {
  const end = Date.now() + 10_000;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await Bun.sleep(10);
  }
}

/** The session's permission ask, the broker row it posted, and that row's Telegram card. */
async function askedAndPosted(h: ShellHarness, dir: string, api: FakeBotApi) {
  await h.initialize();
  const { sessionId } = await h.newSession();
  const turn = h.prompt(sessionId, "run it");
  const ask = await h.waitFor((f) => f.method === PERMISSION);
  const row = await until<AssistantRequest>(() => listPending(dir)[0], "the broker row");
  const report = await escalatePending({ bot: api, telegram: TELEGRAM, provider: stubProvider(), dir, deadlineMs: DEADLINE_MS, now: Date.now, rightsVersion: () => 1 });
  expect(report.sent).toEqual([row.id]);
  const messageId = readEscalation(row.id, dir)?.messageId ?? -1;
  return { sessionId, turn, ask, row, messageId };
}

describe("flag on: the broker row is one projection of the session's record", () => {
  test("answered in Telegram: one `answered` transition by the owner in telegram; Desktop's card drops on it", async () => {
    const { h, dir } = relayHarness();
    const api = new FakeBotApi();
    try {
      const { turn, ask, row, messageId } = await askedAndPosted(h, dir, api);
      const [record] = journal(dir).list();
      // One record for the owner question: the row carries its id, and no second record was opened for the row.
      expect(row.registryId).toBe(record!.id);
      expect(journal(dir).list()).toHaveLength(1);

      const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS });
      await handler.handle([press(api, "allow", row.id, { messageId })]);
      await h.waitFor((f) => f.id === turn);

      expect(journal(dir).get(record!.id)?.history.map((e) => [e.to, e.by, e.where, e.decision])).toEqual([
        ["open", "keryx", "project-session", undefined],
        // Slice 5: the record names what the press decided.
        ["answered", "owner", "telegram", "allow"],
      ]);
      // Desktop hears one settled event for its card (and ACP's own cancel), nothing else.
      expect(registryUpdates(h)).toHaveLength(1);
      expect(registryUpdates(h)[0]).toMatchObject({ requestId: ask.id, request: { id: record!.id, state: "answered", settled: { by: "owner", where: "telegram" } } });
      expect(h.frames.some((f) => f.method === "$/cancel_request" && (f.params as { requestId?: unknown } | undefined)?.requestId === ask.id)).toBe(true);
      expect(api.message(messageId)?.text).toContain("Allowed");
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("answered in Desktop: the Telegram card closes saying so, and a late press there is refused naming the state and place", async () => {
    const { h, dir } = relayHarness();
    const api = new FakeBotApi();
    try {
      const { turn, ask, row, messageId } = await askedAndPosted(h, dir, api);
      const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS });
      await handler.sweep();

      h.respond(ask.id as string, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
      await h.waitFor((f) => f.id === turn);
      await until(() => (requestStatus(row.id, dir).ok && (requestStatus(row.id, dir) as { status: string }).status !== "pending" ? true : undefined), "the row's close");
      const record = journal(dir).get(row.registryId!);
      expect(record?.history.map((e) => [e.to, e.by, e.where, e.decision])).toEqual([
        ["open", "keryx", "project-session", undefined],
        ["answered", "owner", "desktop", "allow"],
      ]);

      expect((await handler.sweep()).settledInChat).toEqual([row.id]);
      const card = api.message(messageId);
      expect(card?.inlineKeyboard).toBeUndefined();
      // Slice 5 (live test 2026-12-20): the card says what Desktop decided, not only that it answered.
      expect(card?.text).toContain("Allowed in Keryx Desktop");
      expect(card?.text).not.toContain("Answered in Keryx Desktop");

      await handler.handle([press(api, "allow", row.id, { messageId })]);
      expect(api.answeredCallbacks.at(-1)?.text).toMatch(/^Already allowed in Keryx Desktop \(\d\d:\d\d UTC\)\. Your answer was not delivered\.$/);
      // The press changed nothing: the row stays closed by its session, the record keeps its one transition.
      expect(requestStatus(row.id, dir)).toMatchObject({ status: "dropped" });
      expect(journal(dir).get(row.registryId!)?.history).toHaveLength(2);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("denied in Desktop (slice 5): the record says deny and the Telegram card reads Denied in Keryx Desktop", async () => {
    const { h, dir } = relayHarness();
    const api = new FakeBotApi();
    try {
      const { turn, ask, row, messageId } = await askedAndPosted(h, dir, api);
      const handler = createCallbackHandler({ bot: api, telegram: TELEGRAM, dir, deadlineMs: DEADLINE_MS });
      await handler.sweep();

      h.respond(ask.id as string, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
      await h.waitFor((f) => f.id === turn);
      await until(() => (requestStatus(row.id, dir).ok && (requestStatus(row.id, dir) as { status: string }).status !== "pending" ? true : undefined), "the row's close");
      expect(journal(dir).get(row.registryId!)?.history.at(-1)).toMatchObject({ to: "answered", by: "owner", where: "desktop", decision: "deny" });

      expect((await handler.sweep()).settledInChat).toEqual([row.id]);
      const card = api.message(messageId);
      expect(card?.text).toContain("❌ <b>Denied in Keryx Desktop</b>");
      expect(card?.text).not.toContain("Allowed");

      await handler.handle([press(api, "allow", row.id, { messageId })]);
      expect(api.answeredCallbacks.at(-1)?.text).toMatch(/^Already denied in Keryx Desktop \(\d\d:\d\d UTC\)\. Your answer was not delivered\.$/);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});

describe("flag on: the vetted format question records what the tool got", () => {
  test("a Desktop answer the projected decision could not use is `withdrawn`, not `answered`", async () => {
    const dir = path.join(tempDir("keryx-vetted-registry-"), "home");
    mkdirSync(dir, { recursive: true });
    let ask!: AskUserFn;
    let finish!: () => void;
    const wait = new Promise<void>((resolve) => { finish = resolve; });
    let started!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    const provider = {
      describe: () => ({ capabilities: { streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
      stream: (_request: unknown, opts: { attemptId: string }) => (async function* () { started(); await wait; yield { sequence: 0, attemptId: opts.attemptId, kind: "model_end" }; })(),
    } as unknown as ProviderPort;
    const h = harness({
      profile: "shell",
      provider,
      assistant: { dir, relayAvailable: () => false },
      buildShellRoster: (input) => { if (input.askUser) ask = input.askUser; return []; },
      telegramBindingTestOnly: { create: () => ({
        start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async () => true,
        askChoice: async () => new Promise(() => {}),
      }) },
    });
    try {
      const init = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: { _meta: { keryx: { askUser: true } } } });
      await h.waitFor((f) => f.id === init);
      const create = h.request("session/new", { cwd: h.projectDir, mcpServers: [] });
      const sessionId = String((await h.waitFor((f) => f.id === create)).result?.sessionId);
      const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
      await h.waitFor((f) => f.id === attach);
      const prompt = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "hello" }] });
      await entered;
      const answer = ask({ question: "Which response format do you prefer?", options: [{ id: "brief", label: "Concise", description: "" }, { id: "long", label: "Detailed", description: "" }] });
      const question = await h.waitFor((f) => f.method === "_keryx/ask_user");
      // The turn ends while the question waits: the decision is no longer current, so Desktop's answer cannot be used.
      finish();
      await h.waitFor((f) => f.id === prompt);
      h.respond(question.id as string, { result: { outcome: "answered", answers: ["Concise"] } });
      expect(await answer).toBe(ASK_USER_CANCEL);

      const [record] = journal(dir).list();
      expect(record?.source.clientRequestId).toBe(String(question.id));
      expect(record?.state).toBe("withdrawn");
      expect(record?.history.map((e) => [e.to, e.by, e.where])).toEqual([
        ["open", "keryx", "project-session"],
        ["withdrawn", "keryx", "session"],
      ]);
      expect(record?.history.at(-1)?.reason).toBe("the Desktop answer came after the question was settled; it was not used");
    } finally {
      finish();
      await h.end();
    }
  }, TIMEOUT_MS);
});

// Review r3: an answer the record refuses is never handed to the tool, and its record does not stay open.
const IS_ROOT = typeof process.getuid === "function" && process.getuid() === 0;

/** A shell session whose turn waits, with the session's own `ask_user` in hand (and, optionally, its Telegram topic). */
async function waitingSession(options: { assistantEnv?: Record<string, string>; telegram?: { claim: (c: (index: number, fromId: number) => boolean) => void } }) {
  const dir = path.join(tempDir("keryx-r3-registry-"), "home");
  mkdirSync(dir, { recursive: true });
  let ask!: AskUserFn;
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => { finish = resolve; });
  let started!: () => void;
  const entered = new Promise<void>((resolve) => { started = resolve; });
  const provider = {
    describe: () => ({ capabilities: { streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "test" } }),
    stream: (_request: unknown, opts: { attemptId: string }) => (async function* () { started(); await wait; yield { sequence: 0, attemptId: opts.attemptId, kind: "model_end" }; })(),
  } as unknown as ProviderPort;
  const telegram = options.telegram;
  const h = harness({
    profile: "shell",
    provider,
    assistant: { dir, relayAvailable: () => false, pollMs: 10, deadlineMs: DEADLINE_MS, ...(options.assistantEnv !== undefined ? { env: options.assistantEnv } : {}) },
    buildShellRoster: (input) => { if (input.askUser) ask = input.askUser; return []; },
    ...(telegram !== undefined ? { telegramBindingTestOnly: { create: () => ({
      start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async () => true,
      askChoice: async (_q: string, _rows: unknown, _timeout: unknown, opts: { claim: (index: number, fromId: number) => boolean }) => { telegram.claim(opts.claim); return new Promise(() => {}); },
    }) } } : {}),
  });
  const init = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: { _meta: { keryx: { askUser: true } } } });
  await h.waitFor((f) => f.id === init);
  const create = h.request("session/new", { cwd: h.projectDir, mcpServers: [] });
  const sessionId = String((await h.waitFor((f) => f.id === create)).result?.sessionId);
  if (telegram !== undefined) {
    const attach = h.request(ACP_TELEGRAM_SESSION_METHOD, { operation: "attach", sessionId });
    await h.waitFor((f) => f.id === attach);
  }
  h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "hello" }] });
  await entered;
  return { h, dir, sessionId, ask: () => ask, finish, journal: assistantRequestsJournalPath(dir) };
}

const FORMAT = { question: "Which response format do you prefer?", options: [{ id: "brief", label: "Concise", description: "" }, { id: "long", label: "Detailed", description: "" }] };

describe("review r3: a refused answer never reaches the tool", () => {
  test.skipIf(IS_ROOT)("the vetted question: a Desktop answer the record refuses (its journal cannot be read) is declined", async () => {
    const s = await waitingSession({ telegram: { claim: () => undefined } });
    try {
      const answer = s.ask()(FORMAT);
      const question = await s.h.waitFor((f) => f.method === "_keryx/ask_user");
      chmodSync(s.journal, 0o000);
      s.h.respond(question.id as string, { result: { outcome: "answered", answers: ["Concise"] } });
      expect(await answer).toBe(ASK_USER_CANCEL);
    } finally {
      chmodSync(s.journal, 0o600);
      s.finish();
      await s.h.end();
    }
  }, TIMEOUT_MS);

  test.skipIf(IS_ROOT)("the vetted question: a Telegram answer the record refuses is not claimed", async () => {
    let claim!: (index: number, fromId: number) => boolean;
    const s = await waitingSession({ telegram: { claim: (c) => { claim = c; } } });
    try {
      void s.ask()(FORMAT);
      const question = await s.h.waitFor((f) => f.method === "_keryx/ask_user");
      const project = s.h.request("_keryx/telegram/project-question", { sessionId: s.sessionId, requestId: question.id });
      expect((await s.h.waitFor((f) => f.id === project)).result).toEqual({ projected: true });
      chmodSync(s.journal, 0o000);
      expect(claim(1, 42)).toBe(false);
    } finally {
      chmodSync(s.journal, 0o600);
      s.finish();
      await s.h.end();
    }
  }, TIMEOUT_MS);

  test.skipIf(IS_ROOT)("a question answered through the assistant that the record refuses is declined, and its record is withdrawn", async () => {
    const s = await waitingSession({ assistantEnv: { KERYX_ASSISTANT: "1" } });
    try {
      const answer = s.ask()({ question: "Which branch?", options: [{ id: "main", label: "main", description: "" }, { id: "dev", label: "dev", description: "" }] });
      const question = await s.h.waitFor((f) => f.method === "_keryx/ask_user");
      const row = await until<AssistantRequest>(() => listPending(s.dir)[0], "the broker row");
      chmodSync(s.journal, 0o000);
      resolveRequest(row.id, { status: "answered", answer: { decision: "other", text: "main" }, decidedBy: "operator" }, s.dir);
      expect(await answer).toBe(ASK_USER_CANCEL);
      // The record is not left open and untracked: Desktop hears it withdrawn.
      const update = await s.h.waitFor((f) => updates([f], KERYX_REQUEST_UPDATE).some((u) => u["requestId"] === question.id));
      expect(updates([update], KERYX_REQUEST_UPDATE)[0]).toMatchObject({ request: { state: "withdrawn" } });
    } finally {
      chmodSync(s.journal, 0o600);
      s.finish();
      await s.h.end();
    }
  }, TIMEOUT_MS);
});
