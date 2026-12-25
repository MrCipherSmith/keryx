// The topics the assistant opened itself, closed for good (owner decision, 2026-12-24): one per driven session
// (session-topics.ts) and, before that, one per project (project-topics.ts). A session's topic is the remote hub's now.
//
// Each open topic of the configured chat gets a last message that says where to write, then the mark " (moved)", and
// is closed; its history stays. Every step is recorded before the next topic is taken, so a restart goes on where it
// stopped. A topic is recorded as closed only when Telegram closed it or it is gone: a network or server error, and a
// refusal to close (the bot may not manage topics), leave it for a later pass, which does not post the message twice
// (`movedNote`). A refusal of the message or of the mark is final: neither holds the close back.

import { hubSessionTopicUrl } from "../remote/hub-topics";
import { type BotApi, isBotApiError } from "../remote/types";
import { carryOverDrivenSessions } from "./driven-sessions";
import { listProjectTopics, saveProjectTopic } from "./project-topics";
import { listSessionTopics, saveSessionTopic } from "./session-topics";
import type { AssistantTelegramConfig } from "./telegram-config";
import { isTopicGone } from "./telegram-topic";

const MOVED_SUFFIX = " (moved)";
/** Telegram caps a forum topic name at 128 characters. */
const TOPIC_NAME_MAX = 128;
/** How long after a pass that could not finish the next one starts. */
export const MIGRATION_RETRY_MS = 60_000;
const MIGRATION_RETRY_MAX_MS = 60 * 60_000;
/** The wait after `failures` unfinished passes in a row: a right the bot lacks may stay missing for days. */
export const migrationRetryMs = (failures: number): number => Math.min(MIGRATION_RETRY_MS * 2 ** Math.max(0, failures - 1), MIGRATION_RETRY_MAX_MS);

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

/** True when the topic is closed now: Telegram closed it, had closed it before, or it is gone. A refusal is false. */
async function topicClosed(bot: BotApi, params: { chatId: number; messageThreadId: number }, onRefused: (why: string) => void): Promise<boolean> {
  try {
    await bot.closeForumTopic(params);
  } catch (error) {
    if (!isBotApiError(error) || error.kind !== "rejected") throw error;
    if (!isTopicGone(error) && !/TOPIC_NOT_MODIFIED/i.test(error.message)) {
      onRefused(error.message);
      return false;
    }
  }
  return true;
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
    let allClosed = true;
    for (const { threadId, name, text, noted, save } of topics) {
      if (!noted) {
        await settled(bot.sendMessage({ chatId, messageThreadId: threadId, text }));
        save({ movedNote: true });
      }
      await settled(bot.editForumTopic({ chatId, messageThreadId: threadId, name: movedName(name) }));
      const refused = (why: string): void => onEvent?.("topic-migration-failed", `${threadId}: ${why}`);
      if (!(await topicClosed(bot, { chatId, messageThreadId: threadId }, refused))) {
        allClosed = false;
        continue;
      }
      save({ name: movedName(name), closed: true });
      onEvent?.("topic-migrated", String(threadId));
    }
    return allClosed;
  } catch (error) {
    onEvent?.("topic-migration-failed", error instanceof Error ? error.message : String(error));
    return false;
  }
}
