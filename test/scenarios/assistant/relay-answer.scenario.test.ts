// Scenario 5 (AV-1.2): the owner answers a project session's question by telling the assistant; the assistant shows a
// confirmation card naming the answer; on confirm the project session continues with it, and Telegram's question card
// is closed.

import { afterEach, expect, test } from "bun:test";
import { askViaAssistant } from "../../../src/assistant/answer-provider";
import { request } from "../../../src/assistant/telegram.test-helpers";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { ACP_CLIENT_METHODS } from "../../../src/acp/protocol";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

const OPTIONS = [
  { id: "repair-close", label: "Repair and close", description: "fix the journal, then close", recommended: true },
  { id: "no-force", label: "Do not force", description: "leave the flow open", recommended: false },
];

type Continued = Awaited<ReturnType<typeof askViaAssistant>>;

/** Drives the scenario up to the confirmation card; returns the card's frame id and what the project session got so far. */
async function ownerRelaysAnswer(): Promise<{ card: { id: number; params: unknown }; telegramCardId: number; promptId: number; continued: () => Continued | undefined }> {
  world = await startWorld({ scenario: "relay-answer", projects: true });
  const { chat, sessionId } = world;
  const mode = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === mode);

  // The owner sends work to alpha; Desktop opens the project session.
  const first = await world.ownerSaysInTelegram("close the flow in alpha");
  const send = await chat.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject);
  chat.respond(send.id, { result: { opened: true, sessionId: "alpha-s1" } });
  await world.turnEnded(first.promptId);

  // The project session asks a question in a turn the owner typed: not the assistant's to answer.
  let continued: Continued | undefined;
  const row = request("pq1", {
    sessionId: "alpha-s1",
    project: world.alpha,
    class: "question-clarify",
    kind: "ask",
    tool: "_keryx/ask_user",
    args: { question: "Close the flow how?", options: OPTIONS, allowFreeform: false },
    reason: "Close the flow how?",
    sessionTask: "close it by hand",
    raisedAt: new Date().toISOString(),
  });
  void askViaAssistant(row, { optedIn: true, dir: world.dir, deadlineMs: 15_000, pollMs: 10 }).then((result) => {
    continued = result;
  });
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Close the flow how?")), "the question card in Telegram");
  const telegramCard = world.telegramMessages().find((message) => message.text.includes("Close the flow how?"));
  expect(continued).toBeUndefined();

  // The owner answers to the assistant instead of pressing a button.
  const second = await world.ownerSaysInTelegram("do not force it");
  const card = await chat.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);
  return { card: { id: card.id as number, params: card.params }, telegramCardId: telegramCard?.messageId ?? 0, promptId: second.promptId, continued: () => continued };
}

test("a relayed answer asks the owner to confirm it; confirmed, the project session continues with it", async () => {
  const { card, telegramCardId, promptId, continued } = await ownerRelaysAnswer();
  const { chat } = world!;

  // The card names the answer, the question and the project; nothing has reached the session yet.
  const shown = JSON.stringify(card.params);
  expect(shown).toContain("Answer no-force: Do not force (leave the flow open) to alpha's question: Close the flow how?");
  expect(shown).toContain("recorded as your answer");
  expect(continued()).toBeUndefined();

  chat.respond(card.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await world!.turnEnded(promptId);
  await until(() => continued() !== undefined, "the project session to continue");

  // The session continues with exactly the answer the owner confirmed…
  expect(continued()).toMatchObject({ kind: "answered", answer: { decision: "other", text: "no-force" } });
  // …the chat tells the owner what was relayed…
  expect(world!.chatReply()).toContain("Relayed your answer: Do not force.");
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Relayed your answer: Do not force.")), "the confirmation in Telegram");
  // …and the question's Telegram card has no buttons left.
  await until(() => (world!.api.message(telegramCardId)?.inlineKeyboard ?? []).length === 0, "the buttons to go");
}, 20_000);

test("a relayed answer the owner declines on the card is not sent: the session keeps waiting and the buttons stay", async () => {
  const { card, telegramCardId, promptId, continued } = await ownerRelaysAnswer();
  const { chat } = world!;

  chat.respond(card.id, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
  await world!.turnEnded(promptId);

  expect(continued()).toBeUndefined();
  expect((world!.api.message(telegramCardId)?.inlineKeyboard ?? []).length).toBeGreaterThan(0);
  // The refusal reached the model as a failed tool call, not as a sent answer.
  const refused = world!.chat.frames.some((f) => JSON.stringify(f.params ?? "").includes("not confirmed by the operator"));
  expect(refused).toBe(true);
}, 20_000);
