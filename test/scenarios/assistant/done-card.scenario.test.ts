// AV-5.2 and AV-5.4 (Continue): a project session the assistant drives finishes. The owner gets one card in that session's
// Telegram topic, and the assistant's answer where they asked; Continue sends the session on; its next end, a failure, is one card again.

import { afterEach, expect, test } from "bun:test";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { KERYX_ASSISTANT_PROJECT_TURN_UPDATE, KERYX_REQUEST_UPDATE, KERYX_REQUESTS_METHOD } from "../../../src/acp/protocol";
import { updates } from "../../../src/acp/shell-profile.test-helpers";
import { readSessionTopic } from "../../../src/assistant/session-topics";
import { OWNER_ID, until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

const SEND = KERYX_ACP_EXTENSION_METHODS.assistantSendToProject;
const REPLY = KERYX_ACP_EXTENSION_METHODS.assistantProjectReply;

test("answered, continued from Telegram, then failed: one card per end, in the session's topic, and the assistant's answer in its own", async () => {
  world = await startWorld({ scenario: "done-card", askUser: true, projects: true, doneCard: true });
  const { chat, api, sessionId, dir } = world;
  const finished = (): number => updates(chat.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).filter((u) => u["phase"] === "finished").length;
  const cards = (word: string) => api.sent.filter((message) => message.text.includes(`<b>${word}</b>`));
  const sends = () => chat.frames.filter((f) => f.method === SEND);
  /**
   * The messages from `from` on that are not the chat's answers to the owner (to the task, Continue and "thanks"; each
   * goes to both topics). An answer and its live status quote the message they answer; a follow-up quotes none.
   */
  const besidesReplies = (from: number): string[] =>
    api.sent
      .slice(from)
      .filter((message) => message.replyToMessageId === undefined && !["Told alpha to go on.", "You're welcome."].some((reply) => message.text.includes(reply)))
      .map((message) => message.text);
  const mode = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === mode);

  // The owner asks from Telegram; the chat sends the work to alpha's session.
  const { promptId } = await world.ownerSaysInTelegram("have alpha run its tests");
  const send = await chat.waitFor((f) => f.method === SEND);
  chat.respond(send.id, { result: { opened: true, sessionId: "alpha-s1", title: "test run" } });
  await world.turnEnded(promptId);
  await until(() => readSessionTopic(dir, "alpha-s1", api.chatId) !== undefined, "the session's topic");
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Sent to alpha.")), "the chat's reply in Telegram");
  const topic = readSessionTopic(dir, "alpha-s1", api.chatId)!.threadId;

  // The session finishes.
  const before = api.sent.length;
  chat.notify(REPLY, { requestId: send.id, status: "answered", projectSessionId: "alpha-s1", text: "All 42 tests pass. See https://evil.example/report" });
  await until(() => cards("Done").length > 0, "the card");
  await until(() => finished() === 1, "the follow-up turn");
  const card = cards("Done")[0]!;
  expect(card.messageThreadId).toBe(topic);
  // What was asked, not the session's title.
  expect(card.text).toContain("alpha · run the tests");
  expect(card.text).toContain("All 42 tests pass.");
  expect(card.text).not.toContain("https://");
  // The chat in Desktop still hears of it, in the assistant's words, and shows the card's question.
  expect(world.chatReply()).toContain("Alpha's tests pass.");
  const question = await chat.waitFor((f) => f.method === "_keryx/ask_user");
  expect(question.params).toMatchObject({ sessionId, _meta: { keryx: { standing: true } } });

  // Continue, twice: the chat gets one message, with nothing of the session's text in it.
  const button = (card.inlineKeyboard ?? []).flat().find((candidate) => candidate.text.includes("Continue"));
  const data = button !== undefined && "callback_data" in button ? (button.callback_data ?? "") : "";
  api.pushCallback({ fromId: OWNER_ID, data, messageId: card.messageId, threadId: topic });
  api.pushCallback({ fromId: OWNER_ID, data, messageId: card.messageId, threadId: topic });
  const { text, promptId: continued } = await world.desktopTakesMessage();
  expect(text).toContain("alpha-s1");
  expect(text).not.toMatch(/42 tests|evil/);
  await until(() => api.answeredCallbacks.length === 2, "both presses answered");
  expect(api.answeredCallbacks[0]?.text).toBe("Continuing.");
  expect(api.answeredCallbacks[1]?.text).toMatch(/^Already continued in Telegram \(\d\d:\d\d UTC\)\./);
  await until(() => (api.message(card.messageId)?.inlineKeyboard ?? []).length === 0, "the buttons to go");
  expect(world.telegramTextOf(card.messageId)).toContain("Continued in Telegram");
  // Desktop's copy of the card closes from the same record.
  await until(() => updates(chat.frames, KERYX_REQUEST_UPDATE).some((u) => u["requestId"] === question.id), "Desktop's settled event");
  // A view that was away when it closed asks, and is told the same.
  const query = chat.request(KERYX_REQUESTS_METHOD, { sessionId, requestIds: [question.id] });
  expect((await chat.waitFor((f) => f.id === query)).result).toMatchObject({ requests: [{ requestId: question.id, request: { state: "answered", settled: { where: "telegram" } } }] });

  // The chat sends the session on.
  await until(() => sends().length === 2, "the second send");
  const second = sends()[1]!;
  // The recorded call names no session: keryx holds it to the card's.
  expect(second.params).toMatchObject({ project: world.alpha, text: "Continue.", projectSessionId: "alpha-s1" });
  chat.respond(second.id, { result: { opened: true, sessionId: "alpha-s1", title: "test run" } });
  await world.turnEnded(continued);
  await until(() => api.sent.some((message) => message.text.includes("Told alpha to go on.")), "the chat's reply to Continue");

  // Messages leave in order, so by now anything the first end's follow-up had queued would be here: there is the card, and the assistant's answer.
  expect(besidesReplies(before).sort()).toEqual(["Alpha's tests pass.", card.text].sort());
  expect(api.sent.filter((message) => message.text.includes("Alpha's tests pass.")).map((message) => message.messageThreadId)).toEqual([world.threadId]);

  // This time the session fails.
  const beforeFailure = api.sent.length;
  chat.notify(REPLY, { requestId: second.id, status: "failed", projectSessionId: "alpha-s1", text: "", reason: "the model provider is unreachable" });
  await until(() => cards("Failed").length > 0, "the second card");
  await until(() => finished() === 2, "the second follow-up turn");
  expect(cards("Failed")).toHaveLength(1);
  expect(cards("Failed")[0]?.messageThreadId).toBe(topic);
  expect(cards("Failed")[0]?.text).toContain("the model provider is unreachable");
  // A line written after the end is answered in order, so nothing of the end is still on its way.
  const { promptId: last } = await world.ownerSaysInTelegram("thanks");
  await world.turnEnded(last);
  await until(() => api.sent.some((message) => message.text.includes("You're welcome.")), "the last reply");
  expect(besidesReplies(beforeFailure).sort()).toEqual(["Alpha failed: its model provider is unreachable.", cards("Failed")[0]!.text].sort());
}, 30_000);

test("Continue while the project shows another session: nothing is sent, and the card names the open session instead of Continued", async () => {
  world = await startWorld({ scenario: "done-card", askUser: true, projects: true, doneCard: true });
  const { chat, api, sessionId } = world;
  const mode = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === mode);
  const { promptId } = await world.ownerSaysInTelegram("have alpha run its tests");
  const send = await chat.waitFor((f) => f.method === SEND);
  chat.respond(send.id, { result: { opened: true, sessionId: "alpha-s1", title: "test run" } });
  await world.turnEnded(promptId);
  // The view closed: Desktop names no session, and the card still belongs to the one that took the work.
  chat.notify(REPLY, { requestId: send.id, status: "closed", reason: "the project's view closed" });
  const cards = () => api.sent.filter((message) => message.text.includes("<b>Closed before it answered</b>"));
  await until(() => cards().length > 0, "the card");
  const card = cards()[0]!;
  expect(card.messageThreadId).toBe(readSessionTopic(world.dir, "alpha-s1", api.chatId)!.threadId);

  await until(() => updates(chat.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).some((u) => u["phase"] === "finished"), "the follow-up turn");
  // The view that showed the card in Desktop went away; the one that loads the chat next is asked again.
  const question = await chat.waitFor((f) => f.method === "_keryx/ask_user");
  chat.respond(question.id, { result: { outcome: "cancelled" } });
  const load = chat.request("session/load", { sessionId, cwd: chat.projectDir, mcpServers: [] });
  expect((await chat.waitFor((f) => f.id === load)).error).toBeUndefined();
  await chat.waitFor((f) => f.method === "_keryx/ask_user" && f.id !== question.id);

  const button = (card.inlineKeyboard ?? []).flat().find((candidate) => candidate.text.includes("Continue"));
  api.pushCallback({ fromId: OWNER_ID, data: button !== undefined && "callback_data" in button ? (button.callback_data ?? "") : "", messageId: card.messageId, threadId: card.messageThreadId! });
  const { promptId: continued } = await world.desktopTakesMessage();
  await until(() => chat.frames.filter((f) => f.method === SEND).length === 2, "the second send");
  const second = chat.frames.filter((f) => f.method === SEND)[1]!;
  chat.respond(second.id, { result: { opened: false, reason: "other-session: beef0000-s2 is the session open in this project; nothing was sent" } });
  await world.turnEnded(continued);
  await until(() => world!.telegramTextOf(card.messageId)?.includes("Not continued") === true, "the corrected card");
  expect(world.telegramTextOf(card.messageId)).toContain("alpha has another session open: session beef0000. Nothing was sent.");
  expect(world.telegramTextOf(card.messageId)).not.toContain("Continued in Telegram");
  expect(world.chatReply()).toContain("Not continued: alpha has another session open");
}, 30_000);

test("with the switch off, the end is told as before: the assistant's own words, no card", async () => {
  world = await startWorld({ scenario: "done-card", askUser: true, projects: true });
  const { chat, api, sessionId } = world;
  const mode = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === mode);
  const { promptId } = await world.ownerSaysInTelegram("have alpha run its tests");
  const send = await chat.waitFor((f) => f.method === SEND);
  chat.respond(send.id, { result: { opened: true, sessionId: "alpha-s1", title: "test run" } });
  await world.turnEnded(promptId);
  chat.notify(REPLY, { requestId: send.id, status: "answered", projectSessionId: "alpha-s1", text: "All 42 tests pass." });
  await until(() => api.sent.some((message) => message.text.includes("Alpha's tests pass.")), "the mirrored follow-up");
  expect(api.sent.filter((message) => message.text.includes("<b>Done</b>"))).toEqual([]);
}, 30_000);
