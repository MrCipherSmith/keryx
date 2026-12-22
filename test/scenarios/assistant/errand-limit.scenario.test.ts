// Scenario (ADR-0006, slice S5): an errand reaches its own limit of two dollars. The assistant process pauses it and asks in
// Telegram; the owner raises the limit there, and the chat goes on with the errand by itself, once. The owner's own
// messages run all along. When the day's limit is reached as the owner presses Raise, that turn waits behind the day's
// card like any message. The process restarts between the two halves.

import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { type AssistantService, startAssistantService } from "../../../src/acp/assistant-service";
import { type Box, inProcessChat, newBox } from "../../../src/acp/assistant-service.test-helpers";
import { recordingProvider, removeFixtureFiles, textRound } from "../../../src/acp/shell-profile.test-helpers";
import { saveAssistantTelegramConfig } from "../../../src/assistant/config-write";
import { type Errand, linkErrandSend, readErrand, startErrand } from "../../../src/assistant/errands";
import { chatSpent, limitOf, LIMITS_ON } from "../../../src/assistant/limits.test-helpers";
import { runAssistant } from "../../../src/assistant/process";
import { recordSpend } from "../../../src/assistant/spend-ledger";
import { cardsSent, stubProvider } from "../../../src/assistant/telegram.test-helpers";
import { FakeBotApi } from "../../../src/remote/fake-bot-api";
import { OWNER_ID, until } from "../../../src/remote/remote.test-helpers";

let box: Box | undefined;
let stopDaemon: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stopDaemon?.();
  stopDaemon = undefined;
  removeFixtureFiles();
  if (box !== undefined) rmSync(box.base, { recursive: true, force: true });
  box = undefined;
});

test("an errand at its limit: paused with a card, raised in Telegram, and gone on with by itself, behind the day's limit", async () => {
  const b = newBox();
  box = b;
  const env = { ...LIMITS_ON, KERYX_ASSISTANT_ERRANDS: "1" };
  const errands = { dir: b.dir, dataDir: b.dataDir, env };
  const api = new FakeBotApi();
  expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "limits" }, b.dir).ok).toBe(true);
  const started = startErrand({ name: "Notes", goal: "Write the notes", limitUsd: 2, createdFrom: { surface: "telegram", requestId: "r" } }, { ...errands, now: () => new Date(Date.now() - 60_000) });
  if (!started.ok) throw new Error(started.error);
  const { id } = started.value;
  linkErrandSend(id, { sessionId: "alpha-s1", project: b.base, chatSession: "gone", at: new Date(Date.now() - 60_000).toISOString() }, errands);
  const sessionSpent = (amount: number): void =>
    recordSpend({ sessionId: "alpha-s1", projectRoot: b.base, surface: "acp", provider: "p", model: "m", usage: { inputTokens: 1, outputTokens: 1, cost: { amount, currency: "USD" } } }, { env, dataDir: b.dataDir, configDir: b.dataDir });
  const errand = (): Errand => {
    const read = readErrand(id, b.dir);
    if (!read.ok) throw new Error(read.error);
    return read.value;
  };

  const model = recordingProvider([textRound("Own work."), textRound("On with the notes."), textRound("And on.")]);
  const prompts = (): string[] => model.requests.map((request) => JSON.stringify(request.messages.at(-1)));
  const sent = (part: string) => cardsSent(api).filter((message) => message.text.includes(part));
  const press = (messageId: number, label: string): void => {
    const button = (api.sent.find((message) => message.messageId === messageId)?.inlineKeyboard ?? []).flat().find((candidate) => candidate.text.startsWith(label));
    if (button === undefined || !("callback_data" in button) || button.callback_data === undefined) throw new Error(`no button ${label}`);
    api.pushCallback({ fromId: OWNER_ID, data: button.callback_data, messageId });
  };
  let service: AssistantService | undefined;
  const start = async (): Promise<void> => {
    const stopping = new AbortController();
    const daemon = runAssistant({
      dir: b.dir,
      bot: api,
      provider: stubProvider(),
      pollMs: 10,
      telegramTimeoutSec: 1,
      signal: stopping.signal,
      limits: { env, dataDir: b.dataDir },
      errands: { env, dataDir: b.dataDir },
      chatHost: (limits) => {
        service = startAssistantService({
          dir: b.dir,
          cwd: b.base,
          backoffMs: [5],
          desktopChatOpen: () => false,
          limitRetryMs: 50,
          limits,
          spawn: () => inProcessChat(b, model.provider, { assistant: { env, dir: b.dir, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 } }).conn,
        });
        return service;
      },
    });
    stopDaemon = async () => {
      stopping.abort();
      await daemon;
    };
    await until(() => service?.status().state === "running" && api.topics().length === 1, "the assistant to run", 10_000);
  };

  sessionSpent(2.1);
  await start();
  await until(() => sent('The errand "Notes" is paused').length === 1, "the errand's card", 10_000);
  expect(errand().state).toBe("paused");
  api.pushMessage({ fromId: OWNER_ID, text: "something else", threadId: api.topics()[0]?.messageThreadId ?? 0 });
  await until(() => sent("Own work.").length === 1, "the owner's own work", 10_000);

  press(sent("is paused")[0]?.messageId ?? 0, "Raise its limit to $4.00");
  await until(() => sent("On with the notes.").length === 1, "the chat to go on by itself", 10_000);
  expect(errand()).toMatchObject({ state: "active", limitUsd: 4 });
  expect(prompts()[1]).toContain(`[Raise pressed for errand ${id}`);

  // The next limit, across a restart, with the day's own limit reached at the moment of the press.
  await stopDaemon?.();
  sessionSpent(2);
  await start();
  await until(() => sent('The errand "Notes" is paused').length === 2, "the card at the higher limit", 10_000);
  limitOf(b.dir, 1);
  chatSpent(b.dataDir, 1.5);
  press(sent('The errand "Notes" is paused')[1]?.messageId ?? 0, "Raise its limit to $8.00");
  await until(() => sent("daily limit of $1.00 is reached").length === 1, "the day's card", 10_000);
  expect(sent("daily limit of $1.00 is reached")[0]?.text).toContain("1 message waits");
  expect(errand()).toMatchObject({ state: "active", limitUsd: 8 });
  await Bun.sleep(150);
  expect(model.requests).toHaveLength(2);
  press(sent("daily limit of $1.00 is reached")[0]?.messageId ?? 0, "Allow one turn");
  await until(() => sent("And on.").length === 1, "the turn once the day goes on", 10_000);
  expect(model.requests).toHaveLength(3);
}, 60_000);
