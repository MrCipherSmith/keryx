// Topics left behind (owner decision, 2026-12-18): the topic of a project whose folder no longer exists is renamed
// "<name> (gone)" and closed, so the forum does not keep live-looking topics for projects that are gone. This covers
// the session topics (session-topics.ts) and the project topics of the earlier design (project-topics.ts).
//
// A missing folder is not proof on its own: an unmounted volume or a network share that dropped out looks the same for
// a moment. A topic is retired only when its folder is missing on two consecutive passes AND the folder's parent still
// exists (the volume is there, the project is not).
//
// Archiving or deleting a session is NOT handled here yet: the owner decides that later. `sessionTopicRetired` in
// session-topics.ts is the one place that rule goes; every record it returns true for is closed by the same pass.

import { existsSync } from "node:fs";
import path from "node:path";
import { isBotApiError, type BotApi } from "../remote/types";
import { listProjectTopics, saveProjectTopic } from "./project-topics";
import { goneName, listSessionTopics, saveSessionTopic, sessionTopicRetired } from "./session-topics";
import type { AssistantTelegramConfig } from "./telegram-config";

/** How often the assistant process looks for gone projects. */
export const GONE_CHECK_MS = 10 * 60_000;

export interface TopicCleanupDeps {
  bot: BotApi;
  telegram: Pick<AssistantTelegramConfig, "chatId">;
  dir?: string;
  onEvent?: (event: string, detail: string) => void;
  /** Test seam: whether a project folder exists. */
  exists?: (folder: string) => boolean;
  /**
   * The topics whose folder the previous pass found missing (keyed by `goneKey`); the caller keeps one set for the
   * life of the process. A topic is retired on the second consecutive pass that finds its folder missing.
   */
  missing: Set<string>;
}

const goneKey = (kind: "session" | "project", threadId: number): string => `${kind}:${threadId}`;

/**
 * Whether the topic's folder is gone for good, as far as this pass can tell: missing now and on the previous pass,
 * with its parent folder present (a missing parent is an unmounted volume or a share that dropped out, not a deletion).
 * Records the sighting for the next pass; a folder that is back clears it.
 */
function folderGone(deps: TopicCleanupDeps, exists: (folder: string) => boolean, key: string, folder: string): boolean {
  if (exists(folder) || !exists(path.dirname(folder))) {
    deps.missing.delete(key);
    return false;
  }
  if (deps.missing.has(key)) return true;
  deps.missing.add(key);
  return false;
}

/**
 * Rename and close one topic. True when it is settled (done, or Telegram refused for good: the topic is gone or
 * already reads so); false on a network or server error, which the next pass tries again.
 */
async function retire(deps: TopicCleanupDeps, threadId: number, name: string): Promise<boolean> {
  const chatId = deps.telegram.chatId;
  try {
    await deps.bot.editForumTopic({ chatId, messageThreadId: threadId, name: goneName(name) });
  } catch (error) {
    if (!isBotApiError(error) || error.kind !== "rejected") return false;
  }
  try {
    await deps.bot.closeForumTopic({ chatId, messageThreadId: threadId });
  } catch (error) {
    if (!isBotApiError(error) || error.kind !== "rejected") return false;
  }
  return true;
}

/** Close every open topic of this chat whose project folder is gone (see `folderGone`). Returns the thread ids closed. Never throws. */
export async function closeGoneTopics(deps: TopicCleanupDeps): Promise<number[]> {
  const exists = deps.exists ?? existsSync;
  const closed: number[] = [];
  try {
    for (const record of listSessionTopics(deps.dir)) {
      if (record.closed === true || record.chatId !== deps.telegram.chatId) continue;
      const gone = folderGone(deps, exists, goneKey("session", record.threadId), record.project);
      if (!gone && !sessionTopicRetired(record)) continue;
      if (!(await retire(deps, record.threadId, record.name))) continue;
      deps.missing.delete(goneKey("session", record.threadId));
      saveSessionTopic(deps.dir, { ...record, name: goneName(record.name), closed: true });
      closed.push(record.threadId);
    }
    for (const record of listProjectTopics(deps.dir)) {
      if (record.closed === true || record.chatId !== deps.telegram.chatId) continue;
      if (!folderGone(deps, exists, goneKey("project", record.threadId), record.project)) continue;
      if (!(await retire(deps, record.threadId, record.name))) continue;
      deps.missing.delete(goneKey("project", record.threadId));
      saveProjectTopic(deps.dir, { ...record, name: goneName(record.name), closed: true });
      closed.push(record.threadId);
    }
  } catch (error) {
    deps.onEvent?.("topic-cleanup-failed", error instanceof Error ? error.message : String(error));
  }
  return closed;
}
