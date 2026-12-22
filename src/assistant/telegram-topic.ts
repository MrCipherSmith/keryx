// The assistant's forum topics: created once, verified before every send (flow 540, task T7, AC10). The machine
// topic takes everything; a project session the assistant chat drives has a topic of its own (session-topics.ts),
// which gets a copy of what concerns that session (`sendToTopics`).
//
// The topic id lives in the assistant's own store, `assistant/topics.json` (the format of the serve-side hub's service
// topics). This module never keeps the id in memory:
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
// Before the roles split the id was a record in the hub's `remote/service-topics.json`. It is moved over once, when
// `topics.json` does not exist yet, so the topic itself stays the same. Limit, stated honestly: a hub that is running
// at that moment holds its copy in memory and may write the moved record back with its next save. The assistant never
// reads it again, so it is only a leftover line in the hub's file.

import { existsSync } from "node:fs";
import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { isAssistantTopicName } from "../remote/naming";
import { type ServiceTopicRecord, ServiceTopics } from "../remote/service-topics";
import { assistantDirPath, assistantTopicsPath, ensureAssistantDir } from "./paths";
import { type BotApi, isBotApiError, type InlineKeyboard } from "../remote/types";
import { type DrivenSession, forgetSessionTopic, readSessionTopic, saveSessionTopic, sessionTopicName } from "./session-topics";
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

type TopicOwner = Pick<AssistantTelegramConfig, "chatId" | "topicName">;

/** The assistant's own store. The first call on a machine moves the assistant's records over from the hub's file. */
function openStore(dir: string | undefined, telegram: TopicOwner): ServiceTopics {
  const file = assistantTopicsPath(dir);
  const store = new ServiceTopics({ file });
  if (existsSync(file)) {
    store.load();
    return store;
  }
  ensureAssistantDir(dir);
  const hub = new ServiceTopics(dir === undefined ? {} : { dir });
  hub.load();
  // The configured name, and every name of the default form: only the assistant ever used that form.
  const own = hub.get(telegram.topicName, telegram.chatId);
  const moved = hub.records().filter((record) => record.chatId === telegram.chatId && (record === own || isAssistantTopicName(record.name)));
  // Own copy first: a crash between the two writes leaves a leftover in the hub's file, never a lost topic.
  store.save();
  for (const record of moved) store.put(record);
  for (const record of moved) hub.remove(record.name);
  return store;
}

/**
 * This machine's topic in the store. A default name follows the machine's name, which changes with the network it is
 * on (`MacBookPro.lan`, `MacBook-Pro.local`); the store is this machine's alone, so a topic it holds under another
 * default name is still its topic, and no second one is created.
 */
function findTopic(store: ServiceTopics, telegram: TopicOwner): ServiceTopicRecord | undefined {
  const exact = store.get(telegram.topicName, telegram.chatId);
  if (exact !== undefined || !isAssistantTopicName(telegram.topicName)) return exact;
  return store.records().filter((record) => record.chatId === telegram.chatId && isAssistantTopicName(record.name)).at(-1);
}

/** The stored topic id, read from disk now. Never cached. */
export function readAssistantTopicId(dir: string | undefined, telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">): number | undefined {
  return findTopic(openStore(dir, telegram), telegram)?.threadId;
}

/** Drop the stored id so the next send creates the topic again. */
export function forgetAssistantTopic(dir: string | undefined, telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">): void {
  const store = openStore(dir, telegram);
  const record = findTopic(store, telegram);
  if (record !== undefined) store.remove(record.name);
}

/** The message pinned at the top of the machine topic when it is created. */
export const WRITE_HERE_TEXT =
  "✍️ Write to the assistant here. Each project session the assistant drives gets its own topic: what you write there reaches the assistant with that session named.";

/**
 * Topic creations in flight in this process, by store and topic. The pinned message, the mirror, a card and a voice
 * note may all find no topic in the same instant (the voice flush and the pin run apart from the tick): they share ONE
 * `createForumTopic`, or each would leave a topic of its own behind (review S-10).
 */
const creating = new Map<string, Promise<number>>();

function singleFlight(key: string, create: () => Promise<number>): Promise<number> {
  const running = creating.get(key);
  if (running !== undefined) return running;
  const started = create().finally(() => {
    creating.delete(key);
  });
  creating.set(key, started);
  return started;
}

/**
 * The topic id for this machine's assistant, creating the topic on first use. The id is read from the
 * store on every call; a created id is written to the store before it is returned.
 */
export async function ensureAssistantTopic(bot: BotApi, dir: string | undefined, telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">): Promise<number> {
  const existing = readAssistantTopicId(dir, telegram);
  if (existing !== undefined) return existing;
  return singleFlight(`machine\0${dir ?? ""}\0${telegram.chatId}\0${telegram.topicName}`, async () => {
    // Another caller may have finished a creation between the read above and this one.
    const stored = readAssistantTopicId(dir, telegram);
    if (stored !== undefined) return stored;
    const created = await bot.createForumTopic({ chatId: telegram.chatId, name: telegram.topicName });
    // Load again right before the write: another process may have saved a record since the read above.
    const store = openStore(dir, telegram);
    store.put({ name: telegram.topicName, chatId: telegram.chatId, threadId: created.message_thread_id });
    return created.message_thread_id;
  });
}

const pinnedMarkPath = (dir: string | undefined): string => path.join(assistantDirPath(dir), "write-here-pinned.json");

/**
 * The machine topic's pinned "write here" message: posted and pinned once per topic (a topic created again gets it
 * again). Called by the assistant process on its tick. Best effort: a bot that may not pin still has its topic, and
 * the mark is written only once the message is out, so a failed send is tried on a later tick. A stored topic that
 * Telegram no longer has is forgotten (false), so it is created again instead of failing the same way every tick.
 */
export async function ensureWriteHerePinned(bot: BotApi, dir: string | undefined, telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">): Promise<boolean> {
  const threadId = await ensureAssistantTopic(bot, dir, telegram);
  const read = readConfigFile(pinnedMarkPath(dir));
  if (read.ok) {
    try {
      const mark = JSON.parse(read.text) as { chatId?: unknown; threadId?: unknown } | null;
      if (mark?.chatId === telegram.chatId && mark.threadId === threadId) return false;
    } catch {
      // Unreadable: post again.
    }
  }
  let sent: Awaited<ReturnType<BotApi["sendMessage"]>>;
  try {
    sent = await bot.sendMessage({ chatId: telegram.chatId, text: WRITE_HERE_TEXT, messageThreadId: threadId });
  } catch (error) {
    if (!isTopicGone(error)) throw error;
    // The stored topic is gone: forget it, so the next send (or the next tick) creates it again and pins there.
    forgetAssistantTopic(dir, telegram);
    return false;
  }
  try {
    await bot.pinChatMessage?.({ chatId: telegram.chatId, messageId: sent.message_id });
  } catch {
    // Only a sign; the message is there either way.
  }
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(pinnedMarkPath(dir), `${JSON.stringify({ chatId: telegram.chatId, threadId })}\n`);
  return true;
}

/** The topic of a driven session in the configured chat, creating it on first use. */
export async function ensureSessionTopic(bot: BotApi, dir: string | undefined, chatId: number, session: DrivenSession): Promise<number> {
  const existing = readSessionTopic(dir, session.sessionId, chatId);
  if (existing !== undefined) return existing.threadId;
  return singleFlight(`session\0${dir ?? ""}\0${chatId}\0${session.sessionId}`, async () => {
    const stored = readSessionTopic(dir, session.sessionId, chatId);
    if (stored !== undefined) return stored.threadId;
    const name = session.name ?? sessionTopicName(session);
    const created = await bot.createForumTopic({ chatId, name });
    saveSessionTopic(dir, { sessionId: session.sessionId, project: session.project, chatId, name, threadId: created.message_thread_id });
    return created.message_thread_id;
  });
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
 * Where a message goes: the machine topic (nothing), the topic of a driven session (`session`; the machine topic when
 * that session has no open topic), or a thread the caller already knows (`threadId`, the one a press came from; the
 * machine topic when that thread is gone).
 */
export type TopicTarget = { session: string } | { threadId: number } | undefined;

async function post(context: TopicContext, threadId: number, message: TopicMessage): Promise<TopicSendResult> {
  const { bot, telegram } = context;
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
}

/**
 * Send one message into the topic `target` names (the machine topic without one): read the id, probe it, send.
 * When the probe or the send says the topic is gone, forget it, recreate it and try once more. A thread named by id
 * is not recreated: the message goes to the machine topic instead.
 */
export async function sendToAssistantTopic(context: TopicContext, message: TopicMessage, target?: TopicTarget): Promise<TopicSendResult> {
  const { bot, dir, telegram } = context;
  const session = target !== undefined && "session" in target ? readSessionTopic(dir, target.session, telegram.chatId) : undefined;
  if (target !== undefined && "threadId" in target) {
    try {
      return await post(context, target.threadId, message);
    } catch (error) {
      if (!isTopicGone(error)) throw error;
    }
    return sendToAssistantTopic(context, message);
  }
  for (let attempt = 0; ; attempt += 1) {
    const threadId =
      session === undefined ? await ensureAssistantTopic(bot, dir, telegram) : await ensureSessionTopic(bot, dir, telegram.chatId, session);
    try {
      return await post(context, threadId, message);
    } catch (error) {
      if (attempt > 0 || !isTopicGone(error)) throw error;
      if (session === undefined) forgetAssistantTopic(dir, telegram);
      else forgetSessionTopic(dir, session.sessionId, telegram.chatId);
    }
  }
}

export interface TopicsSendResult {
  /** The message in the machine topic. */
  main: TopicSendResult;
  /** The copy in the session's topic, when it has one and the copy went out. */
  copy?: TopicSendResult;
}

/**
 * Send one message to the machine topic and, when `session` has an open topic, a copy there (owner decision
 * 2026-12-18: everything about a driven session is in both places). The machine topic's send decides the outcome; a
 * copy that fails is reported through `onCopyFailed` and does not fail the send. `replyIn` says which of the two
 * messages quotes `replyToMessageId`: a quote only works in the topic the quoted message is in.
 */
export async function sendToTopics(
  context: TopicContext,
  message: TopicMessage,
  session: string | undefined,
  options: { replyIn?: "main" | "session"; onCopyFailed?: (error: unknown) => void } = {},
): Promise<TopicsSendResult> {
  const { replyToMessageId, ...plain } = message;
  const replyIn = options.replyIn ?? "main";
  const quoted = (where: "main" | "session"): TopicMessage => (replyToMessageId !== undefined && replyIn === where ? { ...plain, replyToMessageId } : plain);
  const copyTo = session === undefined ? undefined : readSessionTopic(context.dir, session, context.telegram.chatId);
  const main = await sendToAssistantTopic(context, quoted("main"));
  if (copyTo === undefined || session === undefined) return { main };
  try {
    const copy = await sendToAssistantTopic(context, quoted("session"), { session });
    // A session whose topic could not be had falls back to the machine topic: that is not a copy.
    return copy.threadId === main.threadId ? { main } : { main, copy };
  } catch (error) {
    options.onCopyFailed?.(error);
    return { main };
  }
}
