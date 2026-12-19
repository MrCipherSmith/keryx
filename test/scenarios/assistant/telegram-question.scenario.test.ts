// Scenario 1 (AV-1.2): the owner asks a question in Telegram; the answer comes back in Telegram and in the chat.

import { afterEach, expect, test } from "bun:test";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

test("a question typed in Telegram is answered in the Telegram topic and shown in the chat", async () => {
  world = await startWorld({ scenario: "telegram-question" });
  const { api } = world;

  const { promptId } = await world.ownerSaysInTelegram("how many tests fail?");
  await world.turnEnded(promptId);
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Two tests fail in the cart module.")), "the answer in Telegram");

  // The chat shows the answer the model gave.
  expect(world.chatReply()).toBe("Two tests fail in the cart module.");
  // Telegram: the answer is in the assistant's own topic, as a message the owner reads.
  const answers = world.telegramMessages().filter((message) => message.text.includes("Two tests fail"));
  expect(answers).toHaveLength(1);
  expect(answers[0]?.messageThreadId).toBe(world.threadId);
  // The owner's own words are not echoed back at them.
  expect(world.telegramMessages().some((message) => message.text.includes("how many tests fail?"))).toBe(false);
  expect(api.answeredCallbacks).toEqual([]);
}, 20_000);
