// What the connected hub bot is, as Telegram sees it: its username, the group's title, and whether it can still work there.
//
// The status route must answer at once, so `read` never waits for Telegram: it returns what is known and, when that is
// old, starts one check in the background. The answer is kept in memory only. A bot paired before titles were shown is
// checked like any other, so nobody pairs again, and nothing new is written to the channel record (its schema is closed,
// and an older CLI on the same machine reads it).

import { printableTitleLine } from "../lib/printable-text";
import type { TelegramConnectionHealth } from "./protocol";
import { type BotApi, isBotApiError } from "./types";

/** A healthy answer is checked again after this long, a problem sooner, so a repaired bot is seen soon. */
const HEALTHY_TTL_MS = 60_000;
const PROBLEM_TTL_MS = 15_000;
/** With nobody reading, an answer gets this old and says nothing about now: it is `checking` until the next one. */
const EXPIRED_MS = 150_000;
const CHECK_TIMEOUT_MS = 8_000;
/** Telegram's own limit for a group title. */
export const MAX_GROUP_TITLE_CHARS = 128;

/** The health a check can find; `conflict` and `not-running` come from the poller, not from here. */
export type ProbeHealth = Exclude<TelegramConnectionHealth, "conflict" | "not-running">;
export type ProbeApi = Pick<BotApi, "getMe" | "getChat" | "getChatMember">;

export interface ProbeTarget {
  botId: number;
  chatId: number;
  /** The channel revision: a new one (a new token, say) is checked at once, and keeps the known names. */
  revision: number;
  open(): ProbeApi;
}

export interface ProbeResult {
  health: ProbeHealth;
  botUsername?: string;
  groupTitle?: string;
}

export interface BotProbeOptions {
  now?: () => number;
  timeoutMs?: number;
}

/** A Telegram username, or nothing: it goes into a line of text and no other shape is one. */
export function botUsernameText(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(value) ? value : undefined;
}

/** A group's title comes from whoever may rename the group: one bounded line of plain text. */
export function groupTitleText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const characters = Array.from(printableTitleLine(value));
  if (characters.length === 0) return undefined;
  return characters.length > MAX_GROUP_TITLE_CHARS ? `${characters.slice(0, MAX_GROUP_TITLE_CHARS - 1).join("")}…` : characters.join("");
}

/** What a failed call says about the connection; undefined when it says nothing (Telegram asked to slow down). */
export function telegramFailure(error: unknown, about: "bot" | "group"): "unreachable" | "token-rejected" | "bot-removed" | undefined {
  if (!isBotApiError(error)) return "unreachable";
  if (error.kind === "rate-limited") return undefined;
  if (error.kind !== "rejected") return "unreachable";
  if (error.status === 401 || error.status === 404) return "token-rejected";
  return about === "group" ? "bot-removed" : "unreachable";
}

async function check(target: ProbeTarget, learn: (names: Omit<ProbeResult, "health">) => void): Promise<ProbeHealth | undefined> {
  const api = target.open();
  let botId: number;
  try {
    const bot = await api.getMe();
    botId = bot.id;
    const botUsername = botUsernameText(bot.username);
    if (botUsername !== undefined) learn({ botUsername });
  } catch (error) {
    return telegramFailure(error, "bot");
  }
  try {
    const chat = await api.getChat({ chatId: target.chatId });
    const groupTitle = groupTitleText(chat.title);
    if (groupTitle !== undefined) learn({ groupTitle });
    const member = await api.getChatMember({ chatId: target.chatId, userId: botId });
    if (member.status === "left" || member.status === "kicked") return "bot-removed";
    if (chat.is_forum !== true) return "topics-off";
    return member.status === "creator" || (member.status === "administrator" && member.can_manage_topics === true) ? "ok" : "no-manage-topics";
  } catch (error) {
    return telegramFailure(error, "group");
  }
}

export class BotProbe {
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private subject: Omit<ProbeTarget, "open"> | undefined;
  private names: Omit<ProbeResult, "health"> = {};
  private last: { health: ProbeHealth; at: number } | undefined;
  /** Bumped whenever a running check must no longer count. */
  private generation = 0;
  private running = false;

  constructor(options: BotProbeOptions = {}) {
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? CHECK_TIMEOUT_MS;
  }

  /** What is known now. Never waits and never throws; an old answer starts a check for a later read. */
  read(target: ProbeTarget): ProbeResult {
    const before = this.subject;
    const sameChannel = before !== undefined && before.botId === target.botId && before.chatId === target.chatId;
    if (!sameChannel) this.names = {};
    if (!sameChannel || before.revision !== target.revision) {
      this.subject = { botId: target.botId, chatId: target.chatId, revision: target.revision };
      this.recheck();
    }
    // A clock set back makes the age negative: check again rather than trust the answer for as long.
    const elapsed = this.last === undefined ? -1 : this.now() - this.last.at;
    const age = elapsed < 0 ? Number.POSITIVE_INFINITY : elapsed;
    if (age >= (this.last?.health === "ok" ? HEALTHY_TTL_MS : PROBLEM_TTL_MS) && !this.running) void this.run(target);
    return { health: this.last === undefined || age >= EXPIRED_MS ? "checking" : this.last.health, ...this.names };
  }

  /** The last answer no longer holds (a message was just refused): the next read checks again. */
  recheck(): void {
    this.last = undefined;
    this.generation += 1;
    this.running = false;
  }

  private async run(target: ProbeTarget): Promise<void> {
    this.running = true;
    const generation = this.generation;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<ProbeHealth>((resolve) => {
      timer = setTimeout(() => resolve("unreachable"), this.timeoutMs);
      timer.unref?.();
    });
    let health: ProbeHealth | undefined;
    try {
      health = await Promise.race([
        check(target, (names) => {
          if (this.generation === generation) this.names = { ...this.names, ...names };
        }),
        timeout,
      ]);
    } catch {
      health = "unreachable";
    } finally {
      clearTimeout(timer);
    }
    if (this.generation !== generation) return;
    this.running = false;
    // Told to slow down: keep what was known, and wait as long as after a problem.
    this.last = { health: health ?? this.last?.health ?? "checking", at: this.now() };
  }
}
