// Scenario 3 (AV-1.2): the assistant's own question is answered in Desktop; the Telegram card shows where it was answered
// and its buttons are gone.

import { afterEach, expect, test } from "bun:test";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

test("a question answered in Desktop turns its Telegram card into 'Answered in the app', without buttons", async () => {
  // The v1 close paths (`KERYX_REQUEST_REGISTRY=0`); request-registry.scenario.test.ts covers the same case with the registry on.
  world = await startWorld({ scenario: "own-question", askUser: true, requestRegistry: false });
  const { chat } = world;

  const { promptId } = await world.ownerSaysInTelegram("make me a report");
  // Desktop shows the question card…
  const desktopCard = await chat.waitFor((f) => f.method === "_keryx/ask_user");
  expect(JSON.stringify(desktopCard.params)).toContain("Which report format do you want?");
  // …and Telegram shows the same question with one button per option.
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Which report format do you want?")), "the question card in Telegram");
  const card = world.telegramMessages().find((message) => message.text.includes("Which report format do you want?"));
  expect(card?.messageThreadId).toBe(world.threadId);
  const labels = (card?.inlineKeyboard ?? []).flat().map((button) => button.text);
  expect(labels).toEqual(expect.arrayContaining(["Short", "Full"]));
  const cardId = card?.messageId ?? 0;

  // The owner answers in Desktop.
  chat.respond(desktopCard.id, { result: { outcome: "answered", answers: ["Short"] } });
  await world.turnEnded(promptId);

  // The turn went on with the answer from Desktop.
  expect(world.chatReply()).toContain("Short report it is.");
  // The Telegram card says where it was answered, and nothing is left to press.
  await until(() => world!.telegramTextOf(cardId).includes("Answered in the app"), "the card to show where it was answered");
  expect(world.telegramTextOf(cardId)).toContain("Which report format do you want?");
  await until(() => (world!.api.message(cardId)?.inlineKeyboard ?? []).length === 0, "the buttons to go");
  // No second card for the same question.
  expect(world.telegramMessages().filter((message) => message.text.includes("Which report format do you want?"))).toHaveLength(1);
}, 20_000);
