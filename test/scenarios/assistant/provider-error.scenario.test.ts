// Scenario 8 (AV-1.2): the model provider fails; the owner sees the real error in Telegram and in the chat, and the
// next turn works.

import { afterEach, expect, test } from "bun:test";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

test("a provider error reaches Telegram and the chat with its real text, and the next message is answered", async () => {
  world = await startWorld({ scenario: "provider-error" });

  const first = await world.ownerSaysInTelegram("status?");
  await world.turnEnded(first.promptId);
  await until(() => world!.telegramMessages().some((message) => message.text.includes("401 Insufficient Balance")), "the error in Telegram");

  // Telegram says what failed, not that the turn "ended without a reply".
  const failure = world.telegramMessages().filter((message) => message.text.includes("401 Insufficient Balance"));
  expect(failure).toHaveLength(1);
  expect(failure[0]?.text).toContain("The model call failed: 401 Insufficient Balance");
  expect(failure[0]?.messageThreadId).toBe(world.threadId);
  expect(world.telegramMessages().some((message) => message.text.includes("ended the turn without a reply"))).toBe(false);
  // The chat shows the same real error.
  expect(world.chatReply()).toContain("401 Insufficient Balance");

  // The next message works: the owner gets an answer in both places.
  const second = await world.ownerSaysInTelegram("try again");
  const reply = await world.turnEnded(second.promptId);
  expect((reply as { error?: unknown }).error).toBeUndefined();
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Back again: all green.")), "the answer in Telegram");
  expect(world.chatReply()).toContain("Back again: all green.");
}, 20_000);
