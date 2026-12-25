// The daily limit in the ACP server itself (ADR-0006 §3), with a client that is not the assistant service: which turns are
// checked, whose sessions are, whose word counts, and what the open chat and the done card are told.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { listMirror } from "../assistant/chat-mailbox";
import { saveAssistantTelegramConfig } from "../assistant/config-write";
import { continueText, createDoneCardPublisher, listDoneCards, queueDoneCard } from "../assistant/done-card";
import { newLimitCard, openLimitRecord } from "../assistant/limit-card";
import { limitVerdict } from "../assistant/limits";
import { chatSpent, limitOf, LIMITS_ON } from "../assistant/limits.test-helpers";
import { fileRequestStore, RequestRegistry } from "../assistant/request-registry";
import { TELEGRAM } from "../assistant/telegram.test-helpers";
import { registerProject } from "../lib/project-registry";
import { FakeBotApi } from "../remote/fake-bot-api";
import { until } from "../remote/remote.test-helpers";
import { type Box, heldProvider, newBox, NO_FEED } from "./assistant-service.test-helpers";
import { ASSISTANT_PROJECT_REPLIES_CAPABILITY } from "./assistant-project-replies";
import { ASSISTANT_SEND_TO_PROJECT_CAPABILITY } from "./assistant-tools";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import type { ProviderPort } from "../harness/provider/types";
import { KERYX_ASSISTANT_PROJECT_TURN_UPDATE } from "./protocol";
import { recordingProvider, removeFixtureFiles, shellHarness, type ShellHarness, textRound, toolRound, updates } from "./shell-profile.test-helpers";

const SEND = KERYX_ACP_EXTENSION_METHODS.assistantSendToProject;
const REPLY = KERYX_ACP_EXTENSION_METHODS.assistantProjectReply;
const STOPPED = "This turn stops here: the daily limit of $1.00 is reached";

// With the address book on, a send asks on a card first; these tests are about what the limit does.
const bookBefore = process.env["KERYX_ASSISTANT_ADDRESS_BOOK"];
beforeAll(() => {
  process.env["KERYX_ASSISTANT_ADDRESS_BOOK"] = "0";
});
afterAll(() => {
  if (bookBefore === undefined) delete process.env["KERYX_ASSISTANT_ADDRESS_BOOK"];
  else process.env["KERYX_ASSISTANT_ADDRESS_BOOK"] = bookBefore;
});

let box: Box;
let alpha: string;
let open: ShellHarness | undefined;
beforeEach(() => {
  box = newBox();
  alpha = path.join(box.base, "alpha");
  mkdirSync(path.join(alpha, ".metaproject"), { recursive: true });
  expect(registerProject(alpha, { dir: box.dir, displayName: "alpha" }).ok).toBe(true);
});
afterEach(async () => {
  await open?.end();
  open = undefined;
  removeFixtureFiles();
  rmSync(box.base, { recursive: true, force: true });
});

function connect(provider: ProviderPort, profile: "assistant" | "shell" = "assistant", env: Record<string, string> = {}): ShellHarness {
  open = shellHarness({
    clientCapabilities: { _meta: { keryx: { askUser: true, [ASSISTANT_SEND_TO_PROJECT_CAPABILITY]: true, [ASSISTANT_PROJECT_REPLIES_CAPABILITY]: true } } },
    serverOptions: {
      profile,
      provider,
      ...(profile === "assistant" ? { assistantWorkspace: path.join(box.base, "workspace") } : {}),
      shellConfigDir: box.dir,
      dataDir: box.dataDir,
      assistantSessionFeed: NO_FEED,
      assistant: { dir: box.dir, env: { ...LIMITS_ON, KERYX_ASSISTANT_DONE_CARD: "1", ...env }, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 },
    },
  });
  return open;
}

async function chatOf(h: ShellHarness): Promise<string> {
  await h.initialize();
  const { sessionId } = await h.newSession();
  const mode = h.request("session/set_mode", { sessionId, modeId: "trust" });
  await h.waitFor((f) => f.id === mode);
  return sessionId;
}
const said = (h: ShellHarness): string => updates(h.frames, "agent_message_chunk").map((update) => update.content?.text ?? "").join("");
const overLimit = (): void => {
  limitOf(box.dir, 1);
  chatSpent(box.dataDir, 1.5);
};
const requests = (): RequestRegistry => RequestRegistry.load(fileRequestStore(box.dir)).registry;

test("a project's reply that comes at the limit starts no model call: its turn says why", async () => {
  limitOf(box.dir, 1);
  const model = recordingProvider([toolRound("t1", "project_session_send", { project: "alpha", text: "run the tests" }), textRound("Sent."), textRound("never said")]);
  const h = connect(model.provider);
  const sessionId = await chatOf(h);
  const prompt = h.prompt(sessionId, "have alpha run the tests");
  const send = await h.waitFor((f) => f.method === SEND);
  h.respond(send.id, { result: { opened: true, sessionId: "alpha-s1" } });
  await h.waitFor((f) => f.id === prompt && f.method === undefined);
  expect(model.requests).toHaveLength(2);

  chatSpent(box.dataDir, 1.5);
  h.notify(REPLY, { requestId: send.id, status: "answered", projectSessionId: "alpha-s1", text: "All pass." });
  await until(() => updates(h.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).some((update) => update["phase"] === "finished"), "the follow-up turn");
  expect(said(h)).toContain(STOPPED);
  expect(model.requests).toHaveLength(2);
}, 20_000);

const overloaded = { kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "HTTP 504" } } as const;

test("a limit reached while keryx waits to retry a failed model call stops the turn before the next one", async () => {
  limitOf(box.dir, 1);
  const inner = recordingProvider([[overloaded], textRound("never said")]);
  const held = heldProvider(inner.provider);
  const h = connect(held.provider);
  const sessionId = await chatOf(h);
  const prompt = h.prompt(sessionId, "work");
  await until(() => held.asked() === 1, "the first model call");
  chatSpent(box.dataDir, 1.5);
  held.release();
  await h.waitFor((f) => f.id === prompt && f.method === undefined);
  expect(inner.requests).toHaveLength(1);
  expect(said(h)).toContain(STOPPED);
}, 20_000);

test("the Telegram mirror gets the retried answer alone, without the cut-off half of the failed call", async () => {
  const model = recordingProvider([[{ kind: "text_delta", text: "Two tick" }, overloaded], textRound("Two tickets are open.")]);
  const h = connect(model.provider);
  const sessionId = await chatOf(h);
  const prompt = h.prompt(sessionId, "which tickets are open?");
  await h.waitFor((f) => f.id === prompt && f.method === undefined);
  expect(model.requests).toHaveLength(2);
  const mirrored = (): string => listMirror(box.dir).map((entry) => JSON.stringify(entry)).join("");
  await until(() => mirrored().includes("Two tickets are open."), "the mirrored reply");
  expect(mirrored().split("Two tick")).toHaveLength(2);
}, 20_000);

test("the owner's own session is not limited", async () => {
  overLimit();
  const model = recordingProvider([toolRound("t1", "todo_write", { todos: [] }), textRound("All of it.")]);
  const h = connect(model.provider, "shell");
  const sessionId = await chatOf(h);
  const prompt = h.prompt(sessionId, "work");
  await h.waitFor((f) => f.id === prompt && f.method === undefined);
  expect(model.requests).toHaveLength(2);
  expect(said(h)).toContain("All of it.");
}, 20_000);

test("only the assistant service may say a turn was allowed or checked", async () => {
  overLimit();
  const model = recordingProvider([textRound("never said")]);
  const h = connect(model.provider);
  const sessionId = await chatOf(h);
  for (const limit of ["allowed", "checked"]) {
    const prompt = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "work" }], _meta: { keryx: { limit } } });
    await h.waitFor((f) => f.id === prompt && f.method === undefined);
  }
  expect(model.requests).toHaveLength(0);
  expect(said(h).split(STOPPED)).toHaveLength(3);
}, 20_000);

test("a chat that is loaded again is shown the open card", async () => {
  overLimit();
  const first = connect(recordingProvider([]).provider);
  const sessionId = await chatOf(first);
  await first.end();
  const spend = limitVerdict({ dir: box.dir, dataDir: box.dataDir, env: LIMITS_ON });
  if (spend.kind !== "over") throw new Error("not over the limit");
  const card = newLimitCard("over", spend, { waiting: 1, now: Date.now() });
  openLimitRecord(requests(), card);

  const second = connect(recordingProvider([]).provider);
  await second.initialize();
  second.request("session/load", { sessionId, cwd: second.projectDir, mcpServers: [] });
  const question = await second.waitFor((f) => f.method === "_keryx/ask_user");
  expect(question.params).toMatchObject({ sessionId, question: card.text, _meta: { keryx: { standing: true } } });

  // The view closed, and the same connection loads the chat it still holds.
  second.respond(question.id, { result: { outcome: "cancelled" } });
  second.request("session/load", { sessionId, cwd: second.projectDir, mcpServers: [] });
  const again = await second.waitFor((f) => f.method === "_keryx/ask_user" && f.id !== question.id);
  expect(again.params).toMatchObject({ sessionId, question: card.text });
}, 20_000);

describe("the done card", () => {
  for (const doneCard of [true, false]) {
    test(`Telegram is told once of a follow-up turn the limit stopped (done card ${doneCard ? "on" : "off"})`, async () => {
      limitOf(box.dir, 1);
      expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, box.dir).ok).toBe(true);
      const model = recordingProvider([toolRound("t1", "project_session_send", { project: "alpha", text: "run the tests" }), textRound("Sent."), textRound("never said")]);
      const h = connect(model.provider, "assistant", { KERYX_ASSISTANT_DONE_CARD: doneCard ? "1" : "0" });
      const sessionId = await chatOf(h);
      const prompt = h.prompt(sessionId, "have alpha run the tests");
      const send = await h.waitFor((f) => f.method === SEND);
      h.respond(send.id, { result: { opened: true, sessionId: "alpha-s1" } });
      await h.waitFor((f) => f.id === prompt && f.method === undefined);
      chatSpent(box.dataDir, 1.5);
      h.notify(REPLY, { requestId: send.id, status: "answered", projectSessionId: "alpha-s1", text: "All pass." });
      await until(() => updates(h.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).some((update) => update["phase"] === "finished"), "the follow-up turn");
      // The owner started no turn there: one line about the reply, and no "This turn stops here".
      expect(listMirror(box.dir).filter((entry) => entry.text.includes("This turn stops here"))).toEqual([]);
      const stops = listMirror(box.dir).filter((entry) => entry.text.includes("The assistant did not go on with what the session replied"));
      expect(stops).toMatchObject([{ kind: "note" }]);
      expect(stops[0]?.text).toContain("the daily limit of $1.00 is reached");
      expect(stops[0]?.text).toContain("is kept in the assistant chat");
      expect(listMirror(box.dir).filter((entry) => entry.text.includes("without a reply"))).toEqual([]);
      expect(listDoneCards(box.dir)).toHaveLength(doneCard ? 1 : 0);
      expect(model.requests).toHaveLength(2);
    }, 20_000);
  }

  test("whose Continue the limit refused says it was not continued", async () => {
    limitOf(box.dir, 1);
    expect(saveAssistantTelegramConfig({ chatId: TELEGRAM.chatId, allowedUserIds: [...TELEGRAM.allowedUserIds], topicName: "t" }, box.dir).ok).toBe(true);
    const inner = recordingProvider([toolRound("t1", "project_session_send", { project: "alpha", text: "Continue." })]);
    const held = heldProvider(inner.provider);
    const h = connect(held.provider);
    const sessionId = await chatOf(h);
    const card = queueDoneCard(box.dir, { status: "answered", project: alpha, sessionId: "alpha-s1", chatSession: sessionId, text: "ok" });
    await createDoneCardPublisher().flush({ bot: new FakeBotApi(), telegram: TELEGRAM, registry: requests(), dir: box.dir });
    const prompt = h.prompt(sessionId, continueText(card.id, alpha, "alpha-s1"));
    await until(() => held.asked() === 1, "the first model call");
    chatSpent(box.dataDir, 1.5);
    held.release();
    await h.waitFor((f) => f.id === prompt && f.method === undefined);
    expect(h.frames.some((f) => f.method === SEND)).toBe(false);
    expect(said(h)).toContain("Not continued: ");
  }, 20_000);
});
