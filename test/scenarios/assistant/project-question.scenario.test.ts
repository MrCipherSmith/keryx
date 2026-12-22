// Scenario 2 (AV-1.2): a project session asks a question with options; Telegram shows one button per option; the owner
// presses one and the session continues with that answer.

import { afterEach, expect, test } from "bun:test";
import { askViaAssistant } from "../../../src/assistant/answer-provider";
import { request } from "../../../src/assistant/telegram.test-helpers";
import { until } from "../../../src/remote/remote.test-helpers";
import { OWNER_ID, startDaemon, type Daemon } from "./harness";

let world: Daemon | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

const OPTIONS = [
  { id: "repair-close", label: "Repair and close", description: "fix the journal, then close", recommended: false },
  { id: "no-force", label: "Do not force", description: "leave the flow open", recommended: false },
  { id: "cancel", label: "Cancel the flow", description: "", recommended: false },
];

test("a project question with three options gets three buttons; the press is the session's answer", async () => {
  world = await startDaemon();
  const { api } = world;

  // The project session: the same call a session makes when it asks and waits for the operator.
  const row = request("pq1", {
    sessionId: "alpha-s1",
    project: world.alpha,
    class: "question-clarify",
    kind: "ask",
    tool: "_keryx/ask_user",
    args: { question: "Close the flow how?", options: OPTIONS, allowFreeform: false },
    reason: "Close the flow how?",
    raisedAt: new Date().toISOString(),
  });
  let continued: Awaited<ReturnType<typeof askViaAssistant>> | undefined;
  void askViaAssistant(row, { optedIn: true, dir: world.dir, deadlineMs: 15_000, pollMs: 10 }).then((result) => {
    continued = result;
  });

  // Telegram: one message in the assistant's topic, one button per option, in the order the session gave them.
  await until(() => world!.telegramMessages().length === 1, "the question card");
  const card = world.telegramMessages()[0];
  expect(card?.text).toContain("Close the flow how?");
  expect((card?.inlineKeyboard ?? []).flat().map((button) => button.text)).toEqual(expect.arrayContaining(["Repair and close", "Do not force", "Cancel the flow"]));
  const buttons = (card?.inlineKeyboard ?? []).flat().filter((button) => ["Repair and close", "Do not force", "Cancel the flow"].includes(button.text));
  expect(buttons.map((button) => button.text)).toEqual(["Repair and close", "Do not force", "Cancel the flow"]);
  expect(new Set(buttons.map((button) => button.callback_data)).size).toBe(3);
  // Nothing has reached the session yet.
  expect(continued).toBeUndefined();

  // The owner presses the button of the second option, as Telegram delivers it.
  api.pushCallback({ fromId: OWNER_ID, data: buttons[1]?.callback_data ?? "", messageId: card?.messageId ?? 0, threadId: world.threadId });
  await until(() => continued !== undefined, "the session to continue");

  // The session continues with exactly the option pressed…
  expect(continued).toMatchObject({ kind: "answered", answer: { decision: "other", text: "no-force" } });
  // …and the card says it was answered, without buttons.
  await until(() => (world!.api.message(card?.messageId ?? 0)?.inlineKeyboard ?? []).length === 0 && world!.telegramTextOf(card?.messageId ?? 0).includes("Answered"), "the card to show it was answered");
  expect(world.telegramTextOf(card?.messageId ?? 0)).toContain("Answered");
  expect(world.telegramMessages()).toHaveLength(1);
}, 20_000);
