// The assistant's forum topics: created once, verified before every send (flow 540, task T7, AC10). The machine
// topic takes the assistant's own chat and anything without a project; a project has a topic of its own
// (project-topics.ts).
//
// The topic id lives in `ServiceTopics({dir})`, the same owner-only store the serve-side hub uses for
// its service topics. This module never keeps the id in memory:
//
//   - every send builds a fresh `ServiceTopics`, calls `load()` and reads the id from disk, so a topic
//     recreated by another process (or by this one a moment ago) is the one that is used;
//   - before the message goes out the topic is PROBED. `BotApi` has no probe method; `sendChatAction`
//     with `messageThreadId` is the cheapest call that fails for a topic Telegram no longer has (400
//     "message thread not found"), and it sends nothing the operator sees beyond a typing indicator;
//   - a probe or send that says the topic is gone makes this module forget the stored id, create the
//     topic again and retry ONCE. A second failure is thrown to the caller.
//
// Only a refusal that names the topic counts as "gone". A network error, a 5xx or a 429 says nothing
// about the topic, and recreating on one would leave a duplicate topic behind every outage; those are
// thrown, and the caller decides (the escalation step records the row `undelivered`).
//
// Limit, stated honestly: `service-topics.json` is shared with the serve-side hub, whose in-memory
// copy is loaded once and written whole. This module loads right before each write to keep the window
// small, but a hub that saves its own topics in the same instant can still overwrite the record; the
// next send then simply creates the topic again.

import { ServiceTopics } from "../remote/service-topics";
import { type BotApi, isBotApiError, type InlineKeyboard } from "../remote/types";
import { forgetProjectTopic, projectTopicName, readProjectTopic, saveProjectTopic } from "./project-topics";
import type { AssistantTelegramConfig } from "./telegram-config";

export interface TopicContext {
  bot: BotApi;
  /** The user-global keryx directory seam. */
  dir?: string;
  telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">;
}

const TOPIC_GONE = /thread not found|topic[_ ]?(id[_ ])?(invalid|deleted|not found|closed)/i;

/** True when the Bot API refused because the topic does not exist (or can no longer take messages). */
export function isTopicGone(error: unknown): boolean {
  return isBotApiError(error) && error.kind === "rejected" && TOPIC_GONE.test(error.message);
}

function openStore(dir: string | undefined): ServiceTopics {
  const store = new ServiceTopics(dir === undefined ? {} : { dir });
  store.load();
  return store;
}

/** The stored topic id, read from disk now. Never cached. */
export function readAssistantTopicId(dir: string | undefined, telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">): number | undefined {
  return openStore(dir).get(telegram.topicName, telegram.chatId)?.threadId;
}

/** Drop the stored id so the next send creates the topic again. */
export function forgetAssistantTopic(dir: string | undefined, telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">): void {
  openStore(dir).remove(telegram.topicName);
}

/**
 * The topic id for this machine's assistant, creating the topic on first use. The id is read from the
 * store on every call; a created id is written to the store before it is returned.
 */
export async function ensureAssistantTopic(bot: BotApi, dir: string | undefined, telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">): Promise<number> {
  const existing = readAssistantTopicId(dir, telegram);
  if (existing !== undefined) return existing;
  const created = await bot.createForumTopic({ chatId: telegram.chatId, name: telegram.topicName });
  // Load again right before the write: another process may have saved a record since the read above.
  const store = openStore(dir);
  store.put({ name: telegram.topicName, chatId: telegram.chatId, threadId: created.message_thread_id });
  return created.message_thread_id;
}

/** The topic of `project` in the configured chat, creating it on first use. */
export async function ensureProjectTopic(bot: BotApi, dir: string | undefined, chatId: number, project: string): Promise<number> {
  const existing = readProjectTopic(dir, project, chatId);
  if (existing !== undefined) return existing.threadId;
  const name = projectTopicName(dir, project, chatId);
  const created = await bot.createForumTopic({ chatId, name });
  saveProjectTopic(dir, { project, chatId, name, threadId: created.message_thread_id });
  return created.message_thread_id;
}

export interface TopicMessage {
  text: string;
  parseMode?: "HTML";
  inlineKeyboard?: InlineKeyboard;
  forceReply?: { placeholder?: string };
  /** Answer this message of the chat: Telegram quotes it in the header instead of the topic's first message. */
  replyToMessageId?: number;
}

export interface TopicSendResult {
  messageId: number;
  threadId: number;
}

/**
 * Send one message into the topic of `project` (the machine topic without one): read the id, probe it, send.
 * When the probe or the send says the topic is gone, forget it, recreate it and try once more.
 */
export async function sendToAssistantTopic(context: TopicContext, message: TopicMessage, project?: string): Promise<TopicSendResult> {
  const { bot, dir, telegram } = context;
  for (let attempt = 0; ; attempt += 1) {
    const threadId = project === undefined ? await ensureAssistantTopic(bot, dir, telegram) : await ensureProjectTopic(bot, dir, telegram.chatId, project);
    try {
      await bot.sendChatAction({ chatId: telegram.chatId, action: "typing", messageThreadId: threadId });
      const sent = await bot.sendMessage({
        chatId: telegram.chatId,
        text: message.text,
        messageThreadId: threadId,
        ...(message.parseMode === undefined ? {} : { parseMode: message.parseMode }),
        ...(message.inlineKeyboard === undefined ? {} : { inlineKeyboard: message.inlineKeyboard }),
        ...(message.forceReply === undefined ? {} : { forceReply: message.forceReply }),
        ...(message.replyToMessageId === undefined ? {} : { replyToMessageId: message.replyToMessageId }),
      });
      return { messageId: sent.message_id, threadId };
    } catch (error) {
      if (attempt > 0 || !isTopicGone(error)) throw error;
      if (project === undefined) forgetAssistantTopic(dir, telegram);
      else forgetProjectTopic(dir, project, telegram.chatId);
    }
  }
}
