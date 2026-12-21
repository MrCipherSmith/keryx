// One bot, one role (docs/requirements/telegram-roles-split, R2).
//
// The assistant and the remote hub each run a getUpdates loop. Telegram gives one bot one update stream, so the same
// bot in both makes the two loops end each other (HTTP 409) and both go silent. Each side therefore writes which bot
// it uses, by its public id, into `bot-identity.json` in its own directory, and refuses a bot the other side holds.
//
// The id is the part of a token before the colon: the bot's public user id, not a secret. This module reads only the
// other side's identity file, never its token file or `channel.json`, and returns fixed words with no token in them.
//
// A side writes its identity only after the check passed. So the side that already uses the bot keeps it, and the
// one that was refused does not take it over by trying.

import { existsSync } from "node:fs";
import path from "node:path";
import { ensureKeryxSubdir, keryxConfigDir, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";

export type BotRole = "assistant" | "hub";

const DIRNAME: Record<BotRole, string> = { assistant: "assistant", hub: "remote" };
const LABEL: Record<BotRole, string> = { assistant: "assistant", hub: "remote hub" };
/** The files that show a side has been given a bot. Only their presence is looked at, never their content. */
const CONFIGURED_BY: Record<BotRole, readonly string[]> = { assistant: ["bot-token"], hub: ["bot-token", "channel.json"] };
const IDENTITY_FILE = "bot-identity.json";

const otherRole = (role: BotRole): BotRole => (role === "assistant" ? "hub" : "assistant");

export function botIdentityPath(role: BotRole, dir?: string): string {
  return path.join(keryxConfigDir(dir), DIRNAME[role], IDENTITY_FILE);
}

/** The public bot id a token starts with, or undefined when it does not start with one. */
function botIdOf(token: string): number | undefined {
  const id = Number(/^(\d+):/.exec(token.trim())?.[1] ?? Number.NaN);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

/** The recorded bot id; null when the side recorded that it has no bot; undefined when nothing usable is recorded. */
function recordedBotId(role: BotRole, dir: string | undefined): number | null | undefined {
  const read = readConfigFile(botIdentityPath(role, dir));
  if (!read.ok) return undefined;
  try {
    const id = (JSON.parse(read.text) as { botId?: unknown } | null)?.botId;
    return id === null || (typeof id === "number" && Number.isSafeInteger(id)) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Best effort: a side that works must not stop because this file could not be written. The other side then cannot
 * compare and says so, and the next start writes it again.
 */
function record(role: BotRole, botId: number | null, dir: string | undefined): void {
  if (recordedBotId(role, dir) === botId) return;
  try {
    ensureKeryxSubdir([DIRNAME[role]], dir);
    writeOwnerOnlyFileAtomic(botIdentityPath(role, dir), `${JSON.stringify({ botId, writtenAt: new Date().toISOString() })}\n`);
  } catch {
    // See above.
  }
}

/** Say which bot this side uses. Call it only after `checkDistinctBot` passed for the same token. */
export function recordBotIdentity(role: BotRole, token: string, dir?: string): void {
  const id = botIdOf(token);
  if (id !== undefined) record(role, id, dir);
}

/** This side no longer has a bot (it was disconnected): the other side may use it. */
export function releaseBotIdentity(role: BotRole, dir?: string): void {
  // A side that was never set up has no folder: do not create one to say so.
  if (existsSync(path.dirname(botIdentityPath(role, dir)))) record(role, null, dir);
}

/** `warning`: the other side has a bot but has not said which one, so the two could not be compared. */
export type DistinctBotCheck = { ok: true; warning?: string } | { ok: false; reason: string };

export function sameBotReason(role: BotRole): string {
  return (
    `This bot is already used by the ${LABEL[otherRole(role)]} on this machine. Each needs its own bot: ` +
    "create a second bot with BotFather and use its token here. Both bots may join the same group."
  );
}

/** Whether `role` may use the bot of `token`: not when the other side on this machine already uses it. */
export function checkDistinctBot(role: BotRole, token: string, dir?: string): DistinctBotCheck {
  const other = otherRole(role);
  // No token on the other side any more (removed by hand, say): whatever it recorded is out of date.
  if (!CONFIGURED_BY[other].some((file) => existsSync(path.join(keryxConfigDir(dir), DIRNAME[other], file)))) return { ok: true };
  const used = recordedBotId(other, dir);
  if (used === undefined) {
    return { ok: true, warning: `Could not check that the ${LABEL[other]} uses another bot; start it once so Keryx can compare.` };
  }
  return used !== null && used === botIdOf(token) ? { ok: false, reason: sameBotReason(role) } : { ok: true };
}
