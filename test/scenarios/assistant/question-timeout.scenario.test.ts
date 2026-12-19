// Scenario 4 (AV-1.2): a question the assistant asks on its own, in a turn nobody watches, times out; its card is
// withdrawn from every surface (the chat's ask is cancelled, Telegram's card loses its buttons).

import { afterEach, expect, test } from "bun:test";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { KERYX_ASSISTANT_PROJECT_TURN_UPDATE } from "../../../src/acp/protocol";
import { updates } from "../../../src/acp/shell-profile.test-helpers";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

/** Drives the scenario up to the withdrawn card: returns Desktop's question frame id and the Telegram card's message id. */
async function questionTimesOut(): Promise<{ desktopCardId: unknown; cardId: number }> {
  world = await startWorld({ scenario: "question-timeout", askUser: true, projects: true, permissionWaitMs: 400 });
  const { chat, sessionId } = world;

  const mode = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === mode);
  const { promptId } = await world.ownerSaysInTelegram("run alpha's tests");
  const send = await chat.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject);
  chat.respond(send.id, { result: { opened: true, sessionId: "alpha-s1" } });
  await world.turnEnded(promptId);

  // The project's reply starts a turn of the chat, and in it the assistant asks the owner something.
  chat.notify(KERYX_ACP_EXTENSION_METHODS.assistantProjectReply, { requestId: send.id, status: "answered", projectSessionId: "alpha-s1", text: "Tests pass." });
  const desktopCard = await chat.waitFor((f) => f.method === "_keryx/ask_user");
  await until(() => world!.telegramMessages().some((message) => message.text.includes("Push the fix to main?")), "the question card in Telegram");
  const card = world.telegramMessages().find((message) => message.text.includes("Push the fix to main?"));
  expect((card?.inlineKeyboard ?? []).flat().length).toBeGreaterThan(0);

  // Nobody answers; the wait runs out and the turn ends.
  await chat.waitFor((f) => updates([f], KERYX_ASSISTANT_PROJECT_TURN_UPDATE).some((u) => u["phase"] === "finished"));
  return { desktopCardId: desktopCard.id, cardId: card?.messageId ?? 0 };
}

test("an unanswered question of a project-reply turn is declined and withdrawn from Desktop and from Telegram", async () => {
  const { desktopCardId, cardId } = await questionTimesOut();
  const { chat, api } = world!;
  // The chat says the question was declined.
  expect(world!.chatReply()).toContain('The question "Push the fix to main?" was not answered within 1 s, so it was declined.');
  // Desktop's card is withdrawn, by ACP's own cancel and by the closing update the session view keys its card on.
  expect(chat.frames.some((f) => f.method === "$/cancel_request" && (f.params as { requestId?: unknown } | undefined)?.requestId === desktopCardId)).toBe(true);
  expect(updates(chat.frames, "_keryx/telegram/decision").some((u) => u["requestId"] === desktopCardId && u["phase"] === "closed")).toBe(true);
  // Telegram's card has no buttons left.
  await until(() => (api.message(cardId)?.inlineKeyboard ?? []).length === 0, "the Telegram buttons to go");
}, 20_000);

// PRODUCT BUG found by this scenario (P1 slice 1; not fixed here): the withdrawn card does not say "closed"; it says
// "↩️ Answered in the app · … settled in the session (answered there or cancelled)", although nobody answered. The
// owner reads that as "I (or Desktop) already answered this" and does not know the question was dropped.
// `outcomeOf` (src/assistant/escalation.ts) maps a row the session closed itself to "Answered in the app" whether it
// was answered there or cancelled. Runs with `bun test --todo`.
test.todo("the Telegram card of a timed-out question does not claim it was answered", async () => {
  const { cardId } = await questionTimesOut();
  expect(world!.telegramTextOf(cardId)).not.toContain("Answered");
}, 20_000);
