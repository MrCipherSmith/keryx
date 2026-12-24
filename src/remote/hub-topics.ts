// Which forum topics belong to the serve-side hub, for readers outside serve (the assistant).
//
// Read-only: the files are the hub's. A channel connected through the revisioned control keeps its state under
// `remote/channel-state/<binding>/remote/`, the older one directly under `remote/`; both are looked at, because the
// active binding is named only in `channel.json`, which also holds the bot token and is never read here.

import { readdirSync } from "node:fs";
import path from "node:path";
import { readConfigFile } from "../lib/config-dir";
import { REGISTRY_FILE, remoteDirPath, SERVICE_TOPICS_FILE } from "./paths";
import { pollerIsHeld } from "./poll-lock";
import { telegramTopicUrl } from "./topic-url";

function registryRecords(file: string): Record<string, unknown>[] {
  const read = readConfigFile(file);
  if (!read.ok) return [];
  try {
    const records = (JSON.parse(read.text) as { records?: unknown } | null)?.records;
    return Array.isArray(records) ? records.filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null) : [];
  } catch {
    return [];
  }
}

/** The directories a hub of this machine may keep its state under: the user-global one, and one per channel binding. */
function stateDirs(dir: string | undefined): (string | undefined)[] {
  const bindings = path.join(remoteDirPath(dir), "channel-state");
  try {
    return [dir, ...readdirSync(bindings).map((binding) => path.join(bindings, binding))];
  } catch {
    // No revisioned channel on this machine.
    return [dir];
  }
}

/** True when a thread is one of the hub's: a session's topic or a service topic. Unreadable files own nothing. */
export function hubOwnsTopic(dir: string | undefined, chatId: number, threadId: number): boolean {
  return stateDirs(dir).some((state) =>
    [REGISTRY_FILE, SERVICE_TOPICS_FILE].some((file) =>
      registryRecords(path.join(remoteDirPath(state), file)).some((record) => record["chatId"] === chatId && record["threadId"] === threadId),
    ),
  );
}

/**
 * The link to the topic the hub keeps for `sessionId`, while someone answers there: the hub runs, the session is live
 * in its registry and the topic is not being closed. `undefined` otherwise, also for a chat Telegram has no link to.
 */
export function hubSessionTopicUrl(dir: string | undefined, sessionId: string): string | undefined {
  if (sessionId === "") return undefined;
  const hubRuns = pollerIsHeld(dir);
  for (const state of stateDirs(dir)) {
    if (!hubRuns && !pollerIsHeld(state)) continue;
    for (const record of registryRecords(path.join(remoteDirPath(state), REGISTRY_FILE))) {
      const { sessionId: id, status, closing, chatId, threadId } = record;
      if (id !== sessionId || status !== "live" || closing === true || typeof chatId !== "number" || typeof threadId !== "number") continue;
      const url = telegramTopicUrl(chatId, threadId);
      if (url !== undefined) return url;
    }
  }
  return undefined;
}
