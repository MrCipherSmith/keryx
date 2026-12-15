// The assistant's own getUpdates lock (flow 540, task T7).
//
// Telegram lets exactly one `getUpdates` consumer own a bot token. The assistant has its own bot and
// its own token, so it has its own lock: `<assistant dir>/telegram-poller.lock`, holding the owner's
// pid. It never touches `remote/poller.lock`, and the serve-side hub never touches this one.
//
// Same rules as the other locks of this package (process.ts, src/remote/poll-lock.ts): a lock whose
// holder is dead is replaced by renaming it aside and looking at what was actually moved, never by
// unlink-then-create; a lock with no readable pid is somebody mid-write while it is young.

import { randomBytes } from "node:crypto";
import { linkSync, renameSync, statSync, unlinkSync } from "node:fs";
import { createOwnerOnlyFileExclusive, isDefiniteAbsence, readConfigFile } from "../lib/config-dir";
import { assistantTelegramLockPath, ensureAssistantDir } from "./paths";

const EMPTY_LOCK_GRACE_MS = 5_000;

export type TelegramLock = { ok: true; release(): void } | { ok: false; holderPid: number; reason: string };

export interface AcquireTelegramLockOptions {
  dir?: string;
  pid?: number;
  isAlive?: (pid: number) => boolean;
}

function processIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error && error.code === "EPERM";
  }
}

function parsePid(text: string): number {
  const pid = Number.parseInt(text.trim(), 10);
  return Number.isInteger(pid) && pid > 0 ? pid : Number.NaN;
}

function readPid(file: string): number {
  const read = readConfigFile(file);
  return read.ok ? parsePid(read.text) : Number.NaN;
}

function unlinkQuietly(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    // Already gone.
  }
}

export function acquireTelegramLock(options: AcquireTelegramLockOptions = {}): TelegramLock {
  ensureAssistantDir(options.dir);
  const file = assistantTelegramLockPath(options.dir);
  const pid = options.pid ?? process.pid;
  const isAlive = options.isAlive ?? processIsAlive;
  const refusal = (holder: number): TelegramLock => ({
    ok: false,
    holderPid: holder,
    reason: holder > 0 ? `another assistant process (pid ${holder}) already polls this bot` : `could not take the telegram lock at ${file}`,
  });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    if (createOwnerOnlyFileExclusive(file, `${pid}\n`)) {
      return {
        ok: true,
        release() {
          if (readPid(file) === pid) unlinkQuietly(file);
        },
      };
    }
    const held = readConfigFile(file);
    if (!held.ok && isDefiniteAbsence(held.reason)) continue;
    const holder = held.ok ? parsePid(held.text) : Number.NaN;
    if (Number.isInteger(holder) && isAlive(holder)) return refusal(holder);
    if (!Number.isInteger(holder)) {
      let young: boolean;
      try {
        young = Date.now() - statSync(file).mtimeMs < EMPTY_LOCK_GRACE_MS;
      } catch {
        continue;
      }
      if (young) return refusal(0);
    }
    const aside = `${file}.stale-${pid}-${randomBytes(6).toString("hex")}`;
    try {
      renameSync(file, aside);
    } catch {
      continue;
    }
    const moved = readPid(aside);
    if (Number.isInteger(moved) && moved !== holder && isAlive(moved)) {
      // We moved somebody's fresh lock: put it back if the name is still free; either way we do not poll.
      try {
        linkSync(aside, file);
      } catch {
        // Somebody else created one meanwhile; theirs stands.
      }
      unlinkQuietly(aside);
      return refusal(moved);
    }
    unlinkQuietly(aside);
  }
  return refusal(0);
}
