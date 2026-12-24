// The topics the assistant opened itself, closed for good (owner decision, 2026-12-24): one per driven session
// (session-topics.ts) and, before that, one per project (project-topics.ts). A session's topic is the remote hub's now.
//
// Each open topic of the configured chat gets a last message that says where to write, then the mark " (moved)", and
// is closed; its history stays. Every step is recorded before the next topic is taken, so a restart goes on where it
// stopped. A network or server error leaves the topic for a later pass, which does not post the message twice
// (`movedNote`). A refusal by Telegram (the topic was deleted, the bot may not manage topics) is final.

import { hubSessionTopicUrl } from "../remote/hub-topics";
import { type BotApi, isBotApiError } from "../remote/types";
import { carryOverDrivenSessions } from "./driven-sessions";
import { listProjectTopics, saveProjectTopic } from "./project-topics";
import { listSessionTopics, saveSessionTopic } from "./session-topics";
import type { AssistantTelegramConfig } from "./telegram-config";

const MOVED_SUFFIX = " (moved)";
/** Telegram caps a forum topic name at 128 characters. */
const TOPIC_NAME_MAX = 128;
/** How long after a pass that could not finish the next one starts. */
export const MIGRATION_RETRY_MS = 60_000;

export interface TopicMigrationDeps {
  bot: BotApi;
  telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">;
  dir?: string;
  onEvent?: (event: string, detail: string) => void;
}

/** A name with the "(moved)" mark, within Telegram's limit. */
export function movedName(name: string): string {
  if (name.endsWith(MOVED_SUFFIX)) return name;
  const room = TOPIC_NAME_MAX - MOVED_SUFFIX.length;
  return `${name.length > room ? `${name.slice(0, room - 1)}…` : name}${MOVED_SUFFIX}`;
}

interface OpenTopic {
  readonly threadId: number;
  readonly name: string;
  readonly text: string;
  /** The last message is already there. */
  readonly noted: boolean;
  save(state: { movedNote: true } | { name: string; closed: true }): void;
}

/** A refusal is final; any other failure is thrown, and a later pass tries again. */
async function settled(step: Promise<unknown>): Promise<void> {
  try {
    await step;
  } catch (error) {
    if (!isBotApiError(error) || error.kind !== "rejected") throw error;
  }
}

function openTopics({ dir, telegram }: TopicMigrationDeps): OpenTopic[] {
  const isOpen = (record: { chatId: number; closed?: true }): boolean => record.closed !== true && record.chatId === telegram.chatId;
  const farewell = (each: string): string => `This topic is closed: the assistant no longer keeps a topic for each ${each}. Write to the assistant in “${telegram.topicName}”.`;
  const sessions = listSessionTopics(dir).filter(isOpen).map((record): OpenTopic => {
    const link = hubSessionTopicUrl(dir, record.sessionId);
    return {
      threadId: record.threadId,
      name: record.name,
      text: `${farewell("session")}${link === undefined ? "" : `\nWork in this session here: ${link}`}`,
      noted: record.movedNote === true,
      save: (state) => saveSessionTopic(dir, { ...record, ...state }),
    };
  });
  const projects = listProjectTopics(dir).filter(isOpen).map(
    (record): OpenTopic => ({
      threadId: record.threadId,
      name: record.name,
      text: farewell("project"),
      noted: record.movedNote === true,
      save: (state) => saveProjectTopic(dir, { ...record, ...state }),
    }),
  );
  return [...sessions, ...projects];
}

/** Close every topic the assistant opened. True when none is left open; false when a later pass has to go on. Never throws. */
export async function closeMovedTopics(deps: TopicMigrationDeps): Promise<boolean> {
  const { bot, dir, onEvent } = deps;
  const { chatId } = deps.telegram;
  try {
    const topics = openTopics(deps);
    if (topics.length > 0) carryOverDrivenSessions(dir);
    for (const { threadId, name, text, noted, save } of topics) {
      if (!noted) {
        await settled(bot.sendMessage({ chatId, messageThreadId: threadId, text }));
        save({ movedNote: true });
      }
      await settled(bot.editForumTopic({ chatId, messageThreadId: threadId, name: movedName(name) }));
      await settled(bot.closeForumTopic({ chatId, messageThreadId: threadId }));
      save({ name: movedName(name), closed: true });
      onEvent?.("topic-migrated", String(threadId));
    }
    return true;
  } catch (error) {
    onEvent?.("topic-migration-failed", error instanceof Error ? error.message : String(error));
    return false;
  }
}
