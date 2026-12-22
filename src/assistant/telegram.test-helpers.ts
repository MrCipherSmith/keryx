// Shared scaffolding for the T7 Telegram tests (flow 540): a temp assistant directory, a request
// factory, a stub AnswerProvider, and helpers that post an escalation and press its buttons against the
// in-process FakeBotApi. Nothing here opens a socket or waits on real time.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FakeBotApi } from "../remote/fake-bot-api";
import { FAKE_CHAT_ID, OWNER_ID } from "../remote/remote.test-helpers";
import type { BotUpdate } from "../remote/types";
import type { AnswerOutcome, AnswerProvider } from "./answer-provider";
import { submitRequest } from "./broker";
import { callbackData, escalatePending, readEscalation, type CallbackVerb, type CardVerb } from "./escalation";
import type { AssistantTelegramConfig } from "./telegram-config";
import { WRITE_HERE_TEXT } from "./telegram-topic";
import type { AssistantRequest } from "./types";

/** The clock every Telegram test starts on, in ms. `raisedAt` of `request()` is this instant. */
export const T0 = Date.parse("2026-12-14T10:00:00.000Z");
export const DEADLINE_MS = 120_000;

export const TELEGRAM: AssistantTelegramConfig = {
  chatId: FAKE_CHAT_ID,
  allowedUserIds: [OWNER_ID],
  topicName: "testhost assistant",
};

export function makeDir(label: string): string {
  return mkdtempSync(path.join(tmpdir(), `keryx-assistant-${label}-`));
}

export function request(id = "r1", over: Partial<AssistantRequest> = {}): AssistantRequest {
  return {
    id,
    sessionId: "s1",
    project: "/work/app",
    class: "read-only-tool",
    kind: "read",
    tool: "read_file",
    args: { path: "src/a.ts" },
    reason: "read a source file",
    raisedAt: "2026-12-14T10:00:00.000Z",
    sessionStateRef: "state-1",
    sessionName: "refactor",
    ...over,
  };
}

export const SUGGEST_ALLOW: AnswerOutcome = {
  kind: "escalate",
  reason: "suggest-only",
  suggestion: { verdict: "allow", reason: "reads one file in the project" },
  model: "p/m",
};

/** A provider that returns `outcome` for every request and records the ids it was asked about. */
export function stubProvider(outcome: AnswerOutcome = SUGGEST_ALLOW, asked: string[] = []): AnswerProvider {
  return {
    async consider(row) {
      asked.push(row.id);
      return outcome;
    },
  };
}

/** Submit a request and post its escalation. Returns where the message went. */
export async function post(
  api: FakeBotApi,
  dir: string,
  id = "r1",
  over: Partial<AssistantRequest> = {},
  provider: AnswerProvider = stubProvider(),
): Promise<{ messageId: number; threadId: number }> {
  const submitted = submitRequest(request(id, over), dir);
  if (!submitted.ok) throw new Error(`test setup: request ${id} was refused (${submitted.reason})`);
  const report = await escalatePending({
    bot: api,
    telegram: TELEGRAM,
    provider,
    dir,
    deadlineMs: DEADLINE_MS,
    now: () => T0 + 30_000,
    rightsVersion: () => 3,
  });
  const record = readEscalation(id, dir);
  if (record === undefined || !report.sent.includes(id)) throw new Error(`test setup: request ${id} was not posted`);
  return { messageId: record.messageId, threadId: record.threadId };
}

export interface PressOptions {
  fromId?: number;
  chatId?: number;
  messageId?: number;
  threadId?: number;
  /** For `opt`: the option button's index. */
  index?: number;
}

/** A button press, queued on the fake and returned so a test can hand it to the handler directly. */
export function press(api: FakeBotApi, verb: CallbackVerb | CardVerb, requestId: string, options: PressOptions = {}): BotUpdate {
  return api.pushCallback({
    fromId: options.fromId ?? OWNER_ID,
    data: callbackData(verb, requestId, options.index),
    ...(options.chatId === undefined ? {} : { chatId: options.chatId }),
    ...(options.messageId === undefined ? {} : { messageId: options.messageId }),
    ...(options.threadId === undefined ? {} : { threadId: options.threadId }),
  });
}

/** What the bot sent, without the machine topic's pinned "write here" message (the assistant process posts it once). */
export function cardsSent(api: FakeBotApi): FakeBotApi["sent"] {
  return api.sent.filter((message) => message.text !== WRITE_HERE_TEXT);
}
