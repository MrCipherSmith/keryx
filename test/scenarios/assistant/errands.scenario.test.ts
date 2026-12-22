// ADR-0006 S4 (AV-6.4): an errand from the owner's yes to its one report. The owner confirms it in Telegram, the chat
// drives alpha for it, alpha finishes, the chat ends the errand, and Telegram hears of that end once.

import { afterEach, expect, test } from "bun:test";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { KERYX_ASSISTANT_PROJECT_TURN_UPDATE } from "../../../src/acp/protocol";
import { callsOf, updates } from "../../../src/acp/shell-profile.test-helpers";
import { readErrands } from "../../../src/assistant/errands";
import { press } from "../../../src/assistant/telegram.test-helpers";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

test("the owner's yes, a driven session, its end, the errand's end: one report in Telegram, and a second finish is refused", async () => {
  const w = (world = await startWorld({ scenario: "errands", projects: true, operatorCards: true, errands: true, doneCard: true }));
  const { chat, api, dir, sessionId } = w;
  const errand = () => readErrands(dir).errands[0];
  const mode = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === mode);

  const first = await w.ownerSaysInTelegram("see the release notes of alpha through");
  const allow = () => w.telegramMessages().flatMap((message) => (message.inlineKeyboard ?? []).flat().map((button) => ({ message, button }))).find(({ button }) => button.callback_data?.startsWith("ast:allow:"));
  await until(() => allow() !== undefined, "the errand's card in Telegram");
  const card = allow()!;
  expect(card.message.text).toContain("Goal: Write the release notes for 1.2 in alpha");
  expect(errand()).toBeUndefined();
  press(api, "allow", (card.button.callback_data ?? "").slice("ast:allow:".length), { messageId: card.message.messageId, threadId: w.threadId });

  const send = await chat.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject);
  expect(errand()).toMatchObject({ state: "active", goal: "Write the release notes for 1.2 in alpha", createdFrom: { surface: "telegram" } });
  chat.respond(send.id, { result: { opened: true, sessionId: "alpha-s1", title: "notes" } });
  await w.turnEnded(first.promptId);
  expect(errand()?.links.sessions).toMatchObject([{ sessionId: "alpha-s1", project: w.alpha }]);
  await until(() => w.telegramMessages().some((message) => message.text.includes("The errand is on; alpha is writing.")), "the chat's reply");

  const before = api.sent.length;
  chat.notify(KERYX_ACP_EXTENSION_METHODS.assistantProjectReply, { requestId: send.id, status: "answered", projectSessionId: "alpha-s1", text: "The notes are in docs/notes.md." });
  await until(() => updates(chat.frames, KERYX_ASSISTANT_PROJECT_TURN_UPDATE).some((u) => u["phase"] === "finished"), "the follow-up turn");
  await until(() => errand()?.report?.state === "sent", "the report");

  // Answered in order, so nothing about the end is still on its way when this turn's answer is here.
  const last = await w.ownerSaysInTelegram("finish it");
  await w.turnEnded(last.promptId);
  expect(callsOf(chat.frames, "errand_finish").updates.map((u) => String(u.rawOutput ?? "")).join("\n")).toContain("already done");
  await until(() => api.sent.some((message) => message.text.includes("It was already finished.")), "the last reply");
  // An answer to the owner, and its live status, quote the message they answer; what is left is about alpha's end.
  const about = api.sent.slice(before).filter((message) => message.replyToMessageId === undefined && !message.text.includes("It was already finished."));
  expect(about).toHaveLength(1);
  for (const part of ["Errand done", "Release notes", "The release notes for 1.2 are written.", "Spend: not tracked"]) expect(about[0]?.text).toContain(part);
  // The chat itself still says it.
  expect(w.chatReply()).toContain("Alpha wrote the notes, so the errand is finished.");
}, 30_000);
