// Scenarios 3 and 4 (AV-1.2) with the request registry on (assistant v2 P2 slice 3, ADR-0001, `KERYX_REQUEST_REGISTRY=1`):
// the chat's question is one registry record, Desktop drops its card on the record's settled event, and the Telegram
// card closes in the record's words; a late Telegram press is refused naming the state and the place (AV-2.4).

import { afterEach, expect, test } from "bun:test";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { KERYX_ASSISTANT_PROJECT_TURN_UPDATE, KERYX_REQUEST_UPDATE } from "../../../src/acp/protocol";
import { updates } from "../../../src/acp/shell-profile.test-helpers";
import { fileRequestStore, RequestRegistry } from "../../../src/assistant/request-registry";
import { OWNER_ID, until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

const records = () => RequestRegistry.load(fileRequestStore(world!.dir)).registry.list();

/** The callback data of the first button of a Telegram card, as it was posted. */
function firstButton(cardId: number): string {
  const sent = world!.api.sent.find((message) => message.messageId === cardId);
  const button = (sent?.inlineKeyboard ?? []).flat().find((candidate) => "callback_data" in candidate && typeof candidate.callback_data === "string");
  if (button === undefined || !("callback_data" in button) || button.callback_data === undefined) throw new Error("scenario: the card had no button");
  return button.callback_data;
}

test("registry on: answered in Desktop, the Telegram card says 'Answered in the assistant chat' and refuses a late press", async () => {
  world = await startWorld({ scenario: "own-question", askUser: true, requestRegistry: true });
  const { chat, api } = world;

  const { promptId } = await world.ownerSaysInTelegram("make me a report");
  const desktopCard = await chat.waitFor((f) => f.method === "_keryx/ask_user");
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Which report format do you want?")), "the question card in Telegram");
  const card = world.telegramMessages().find((message) => message.text.includes("Which report format do you want?"));
  const cardId = card?.messageId ?? 0;
  const button = firstButton(cardId);

  chat.respond(desktopCard.id, { result: { outcome: "answered", answers: ["Short"] } });
  await world.turnEnded(promptId);
  expect(world.chatReply()).toContain("Short report it is.");

  // Desktop: one settled event for its card, from the registry; no v1 close.
  const closes = updates(chat.frames, KERYX_REQUEST_UPDATE).filter((u) => u["requestId"] === desktopCard.id);
  expect(closes).toHaveLength(1);
  expect(closes[0]).toMatchObject({ request: { state: "answered", settled: { by: "owner", where: "desktop" } } });
  expect(updates(chat.frames, "_keryx/telegram/decision")).toEqual([]);
  // One record for the question, one transition.
  expect(records()).toHaveLength(1);
  expect(records()[0]?.history.map((entry) => entry.to)).toEqual(["open", "answered"]);

  // Telegram: the card closes in the record's words.
  await until(() => world!.telegramTextOf(cardId).includes("Answered in the assistant chat"), "the card to say where it was answered");
  await until(() => (api.message(cardId)?.inlineKeyboard ?? []).length === 0, "the buttons to go");

  // A press that was already on its way is refused, naming the state and the place.
  api.pushCallback({ fromId: OWNER_ID, data: button, messageId: cardId, threadId: world.threadId });
  await until(() => api.answeredCallbacks.some((entry) => entry.text?.startsWith("Already answered in the assistant chat") === true), "the late press to be refused");
  expect(api.answeredCallbacks.at(-1)?.text).toMatch(/^Already answered in the assistant chat \(\d\d:\d\d UTC\)\. Your answer was not delivered\.$/);
  expect(records()[0]?.history).toHaveLength(2);
}, 20_000);

test("registry on: the question's wait runs out, and it is expired in Desktop and in Telegram alike", async () => {
  world = await startWorld({ scenario: "question-timeout", askUser: true, projects: true, permissionWaitMs: 400, requestRegistry: true });
  const { chat, sessionId, api } = world;
  const mode = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === mode);
  const { promptId } = await world.ownerSaysInTelegram("run alpha's tests");
  const send = await chat.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject);
  chat.respond(send.id, { result: { opened: true, sessionId: "alpha-s1" } });
  await world.turnEnded(promptId);

  chat.notify(KERYX_ACP_EXTENSION_METHODS.assistantProjectReply, { requestId: send.id, status: "answered", projectSessionId: "alpha-s1", text: "Tests pass." });
  const desktopCard = await chat.waitFor((f) => f.method === "_keryx/ask_user");
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Push the fix to main?")), "the question card in Telegram");
  const cardId = world.telegramMessages().find((message) => message.text.includes("Push the fix to main?"))?.messageId ?? 0;
  await chat.waitFor((f) => updates([f], KERYX_ASSISTANT_PROJECT_TURN_UPDATE).some((u) => u["phase"] === "finished"));

  // Desktop: the card's record expired at its deadline.
  await until(() => updates(chat.frames, KERYX_REQUEST_UPDATE).some((u) => u["requestId"] === desktopCard.id), "Desktop's settled event");
  expect(updates(chat.frames, KERYX_REQUEST_UPDATE).find((u) => u["requestId"] === desktopCard.id)).toMatchObject({ request: { state: "expired", settled: { by: "keryx", where: "deadline" } } });
  // Telegram: the same word, from the same record.
  await until(() => (api.message(cardId)?.inlineKeyboard ?? []).length === 0, "the Telegram card to close");
  expect(world.telegramTextOf(cardId)).toContain("⏰ <b>Expired</b>");
  expect(world.telegramTextOf(cardId)).not.toContain("Answered");
}, 20_000);
