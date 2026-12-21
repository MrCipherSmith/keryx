// Which forum topics belong to the serve-side hub, for readers outside serve (the assistant).
//
// Read-only: the files are the hub's. A channel connected through the revisioned control keeps its state under
// `remote/channel-state/<binding>/remote/`, the older one directly under `remote/`; both are looked at, because the
// active binding is named only in `channel.json`, which also holds the bot token and is never read here.

import { readdirSync } from "node:fs";
import path from "node:path";
import { readConfigFile } from "../lib/config-dir";
import { REGISTRY_FILE, remoteDirPath, SERVICE_TOPICS_FILE } from "./paths";

function holdsThread(file: string, chatId: number, threadId: number): boolean {
  const read = readConfigFile(file);
  if (!read.ok) return false;
  try {
    const records = (JSON.parse(read.text) as { records?: unknown } | null)?.records;
    return (
      Array.isArray(records) &&
      records.some((entry: unknown) => {
        const topic = entry as { chatId?: unknown; threadId?: unknown } | null;
        return topic?.chatId === chatId && topic.threadId === threadId;
      })
    );
  } catch {
    return false;
  }
}

/** True when a thread is one of the hub's: a session's topic or a service topic. Unreadable files own nothing. */
export function hubOwnsTopic(dir: string | undefined, chatId: number, threadId: number): boolean {
  const roots = [remoteDirPath(dir)];
  try {
    const bindings = path.join(remoteDirPath(dir), "channel-state");
    for (const binding of readdirSync(bindings)) roots.push(remoteDirPath(path.join(bindings, binding)));
  } catch {
    // No revisioned channel on this machine.
  }
  return roots.some((root) => [REGISTRY_FILE, SERVICE_TOPICS_FILE].some((file) => holdsThread(path.join(root, file), chatId, threadId)));
}
