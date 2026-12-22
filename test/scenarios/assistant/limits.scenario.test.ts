// Scenario (ADR-0006, slice S3): the owner has a daily limit of one dollar. The assistant process hosts the chat and talks
// to Telegram; the chat is a real ACP server whose model's calls carry their price. The owner is warned once, then a
// message waits behind a card in the topic; "Allow one turn" runs one message, a restart keeps what waits, "Stop for today"
// is taken back with "Resume", and "Raise today's limit" runs the rest.

import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { type AssistantService, startAssistantService } from "../../../src/acp/assistant-service";
import { type Box, inProcessChat, newBox } from "../../../src/acp/assistant-service.test-helpers";
import { recordingProvider, removeFixtureFiles, textRound } from "../../../src/acp/shell-profile.test-helpers";
import { saveAssistantTelegramConfig } from "../../../src/assistant/config-write";
import { loadLimits } from "../../../src/assistant/limits";
import { limitOf, LIMITS_ON } from "../../../src/assistant/limits.test-helpers";
import { runAssistant } from "../../../src/assistant/process";
import { cardsSent, stubProvider } from "../../../src/assistant/telegram.test-helpers";
import { setModelCapabilityField } from "../../../src/harness/routing/model-profile";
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

/** A reply whose call costs `cents`: the test model is priced at a cent a token. */
const priced = (text: string, cents: number) => textRound(text, { inputTokens: 1, outputTokens: cents - 1 });

test("a daily limit: one warning, a card at the limit, one allowed turn, and the queue kept until the limit is raised", async () => {
  const b = newBox();
  box = b;
  const api = new FakeBotApi();
  expect(saveAssistantTelegramConfig({ chatId: api.chatId, allowedUserIds: [OWNER_ID], topicName: "limits" }, b.dir).ok).toBe(true);
  limitOf(b.dir, 1);
  for (const field of ["price.input", "price.output"] as const) await setModelCapabilityField("test", "test-model", { path: field, value: 10_000 }, b.dir);
  const model = recordingProvider([priced("Reply one.", 85), priced("Reply two.", 20), priced("Reply three.", 5), priced("Reply four.", 5)]);
  const says = (text: string): void => void api.pushMessage({ fromId: OWNER_ID, text, threadId: api.topics()[0]?.messageThreadId ?? 0 });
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
      limits: { env: LIMITS_ON, dataDir: b.dataDir },
      chatHost: (limits) => {
        service = startAssistantService({
          dir: b.dir,
          cwd: b.base,
          backoffMs: [5],
          desktopChatOpen: () => false,
          limitRetryMs: 50,
          limits,
          spawn: () => inProcessChat(b, model.provider, { assistant: { env: LIMITS_ON, dir: b.dir, relayAvailable: () => true, pollMs: 10, followUpGraceMs: 0 } }).conn,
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

  await start();
  says("one");
  await until(() => sent("Reply one.").length === 1, "the first reply", 10_000);
  says("two");
  await until(() => sent("Reply two.").length === 1, "the second reply, under the limit when it started", 10_000);
  await until(() => sent("⚠️ The assistant has spent").length === 1, "the warning", 10_000);
  says("three");
  says("four");
  await until(() => sent("daily limit of $1.00 is reached: $1.05 spent today").length === 1, "the card", 10_000);
  await until(() => service?.queued().length === 2, "both messages to wait", 10_000);
  expect(model.requests).toHaveLength(2);

  press(sent("is reached")[0]?.messageId ?? 0, "Allow one turn");
  await until(() => sent("Reply three.").length === 1, "the allowed turn", 10_000);
  await until(() => sent("is reached").length === 2, "a new card for the next message", 10_000);
  expect(model.requests).toHaveLength(3);

  // The assistant restarts: the message and its card are still there, and the owner is not asked twice.
  await stopDaemon?.();
  await start();
  await until(() => service?.queued().length === 1, "the message to be back in the queue");
  await Bun.sleep(150);
  expect(sent("is reached")).toHaveLength(2);
  expect(model.requests).toHaveLength(3);

  // A stop is taken back from the topic: the limit asks again, and nothing ran in between.
  press(sent("is reached")[1]?.messageId ?? 0, "Stop for today");
  await until(() => sent("You stopped the assistant for today. 1 message waits").length === 1, "the way back", 10_000);
  press(sent("You stopped the assistant")[0]?.messageId ?? 0, "Resume");
  await until(() => sent("is reached").length === 3, "the limit's card again", 10_000);
  expect(model.requests).toHaveLength(3);

  press(sent("is reached")[2]?.messageId ?? 0, "Raise today's limit to $2.00");
  await until(() => sent("Reply four.").length === 1, "the rest under the higher limit", 10_000);
  expect(loadLimits(b.dir)).toMatchObject({ kind: "ok", limits: { dailyUsd: 1, today: { usd: 2 } } });
  expect(sent("⚠️ The assistant has spent")).toHaveLength(1);
}, 60_000);
