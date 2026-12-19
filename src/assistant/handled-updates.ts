// The Telegram updates the assistant already handled, kept across restarts (review S-01).
//
// The poller (src/remote/poller.ts) confirms a batch only with its NEXT getUpdates call, and the first call after a
// start carries no offset: Telegram serves again whatever it was not told the assistant holds. Its contract is that
// the sink drops a repeat by exact id. Without this file a restart between a batch and its confirmation would queue
// every message of that batch a second time as a new chat task.
//
// `telegram-handled-updates.json` in the assistant directory, owner-only, keeps the newest `HANDLED_UPDATES_KEEP` ids
// and none older than `HANDLED_UPDATE_TTL_MS` (Telegram keeps an unconfirmed update for 24 hours, so an older repeat
// cannot come). The age bound also keeps a reset of Telegram's numbering from matching ids of long ago.

import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantDirPath, ensureAssistantDir } from "./paths";

export const HANDLED_UPDATES_FILE = "telegram-handled-updates.json";
export const HANDLED_UPDATES_KEEP = 500;
export const HANDLED_UPDATE_TTL_MS = 24 * 60 * 60_000;

export interface HandledUpdates {
  has(updateId: number): boolean;
  /** Remember `updateId`. Throws when the file cannot be written; the id is still remembered in memory. */
  add(updateId: number): void;
}

const filePath = (dir: string | undefined): string => path.join(assistantDirPath(dir), HANDLED_UPDATES_FILE);

/** `[updateId, handledAtMs]` pairs read from disk; anything unreadable counts as none. */
function load(dir: string | undefined): Array<[number, number]> {
  const read = readConfigFile(filePath(dir));
  if (!read.ok) return [];
  try {
    const value: unknown = JSON.parse(read.text);
    const ids = typeof value === "object" && value !== null && "ids" in value ? value.ids : undefined;
    if (!Array.isArray(ids)) return [];
    return ids.filter(
      (pair): pair is [number, number] => Array.isArray(pair) && pair.length === 2 && Number.isSafeInteger(pair[0]) && typeof pair[1] === "number",
    );
  } catch {
    return [];
  }
}

export function openHandledUpdates(dir: string | undefined, now: () => number = Date.now): HandledUpdates {
  const seen = new Map<number, number>();
  let loaded = false;
  const ensureLoaded = (): void => {
    if (loaded) return;
    loaded = true;
    for (const [id, at] of load(dir)) seen.set(id, at);
  };
  const prune = (): void => {
    const oldest = now() - HANDLED_UPDATE_TTL_MS;
    for (const [id, at] of seen) if (at < oldest) seen.delete(id);
    // A Map keeps insertion order: the first keys are the oldest.
    const extra = seen.size - HANDLED_UPDATES_KEEP;
    if (extra > 0) for (const id of [...seen.keys()].slice(0, extra)) seen.delete(id);
  };
  return {
    has(updateId) {
      ensureLoaded();
      const at = seen.get(updateId);
      return at !== undefined && at >= now() - HANDLED_UPDATE_TTL_MS;
    },
    add(updateId) {
      ensureLoaded();
      seen.delete(updateId);
      seen.set(updateId, now());
      prune();
      ensureAssistantDir(dir);
      writeOwnerOnlyFileAtomic(filePath(dir), `${JSON.stringify({ ids: [...seen] })}\n`);
    },
  };
}
