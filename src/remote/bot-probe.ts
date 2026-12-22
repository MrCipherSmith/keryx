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
/** The longest a request to wait is obeyed: a wrong or huge number must not leave the card without a check for days. */
const MAX_PAUSE_MS = 60 * 60_000;
/** For each of the three calls of a check. The client's own request limit is shorter; this one holds for any client. */
const CALL_TIMEOUT_MS = 8_000;
/** Telegram's own limit for a group title. */
export const MAX_GROUP_TITLE_CHARS = 128;

/** The health a check can find; the others come from the hub, not from here. */
export type ProbeHealth = Exclude<TelegramConnectionHealth, "conflict" | "bot-in-use" | "not-running">;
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
  /** The limit of one call to Telegram. */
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

/** Telegram asked to wait: nothing was learned about the connection. */
interface Paused {
  waitMs: number;
}

type Call = <T>(work: Promise<T>) => Promise<T>;

async function check(target: ProbeTarget, call: Call, learn: (names: Omit<ProbeResult, "health">) => void): Promise<ProbeHealth | Paused> {
  const failed = (error: unknown, about: "bot" | "group"): ProbeHealth | Paused =>
    telegramFailure(error, about) ?? { waitMs: (isBotApiError(error) ? (error.retryAfterSec ?? 0) : 0) * 1000 };
  let api: ProbeApi;
  let botId: number;
  try {
    api = target.open();
    const bot = await call(api.getMe());
    botId = bot.id;
    const botUsername = botUsernameText(bot.username);
    if (botUsername !== undefined) learn({ botUsername });
  } catch (error) {
    return failed(error, "bot");
  }
  try {
    const chat = await call(api.getChat({ chatId: target.chatId }));
    const groupTitle = groupTitleText(chat.title);
    if (groupTitle !== undefined) learn({ groupTitle });
    const member = await call(api.getChatMember({ chatId: target.chatId, userId: botId }));
    if (member.status === "left" || member.status === "kicked") return "bot-removed";
    if (chat.is_forum !== true) return "topics-off";
    return member.status === "creator" || (member.status === "administrator" && member.can_manage_topics === true) ? "ok" : "no-manage-topics";
  } catch (error) {
    return failed(error, "group");
  }
}

export class BotProbe {
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private subject: Omit<ProbeTarget, "open"> | undefined;
  private names: Omit<ProbeResult, "health"> = {};
  private last: { health: ProbeHealth; at: number } | undefined;
  /** Telegram asked this bot to wait: no check until then. It outlives `recheck`; {@link resume} ends it. */
  private pause: { at: number; ms: number } | undefined;
  /** Bumped whenever a running check must no longer count. */
  private generation = 0;
  private running = false;

  constructor(options: BotProbeOptions = {}) {
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? CALL_TIMEOUT_MS;
  }

  /** What is known now. Never waits and never throws; an old answer starts a check for a later read. */
  read(target: ProbeTarget): ProbeResult {
    const before = this.subject;
    const sameChannel = before !== undefined && before.botId === target.botId && before.chatId === target.chatId;
    if (!sameChannel) this.names = {};
    if (before?.botId !== target.botId) this.pause = undefined;
    if (!sameChannel || before.revision !== target.revision) {
      this.subject = { botId: target.botId, chatId: target.chatId, revision: target.revision };
      this.recheck();
    }
    // A clock set back makes the age negative: check again rather than trust the answer for as long.
    const age = this.since(this.last?.at);
    const paused = this.pause !== undefined && this.since(this.pause.at) < this.pause.ms;
    if (age >= (this.last?.health === "ok" ? HEALTHY_TTL_MS : PROBLEM_TTL_MS) && !paused && !this.running) void this.run(target);
    return { health: this.last === undefined || age >= EXPIRED_MS ? "checking" : this.last.health, ...this.names };
  }

  /** The last check found a problem. */
  hasProblem(): boolean {
    return this.last !== undefined && this.last.health !== "ok";
  }

  private since(at: number | undefined): number {
    const elapsed = at === undefined ? -1 : this.now() - at;
    return elapsed < 0 ? Number.POSITIVE_INFINITY : elapsed;
  }

  /** The last answer no longer holds (a test message just said otherwise): the next read checks again. */
  recheck(): void {
    this.last = undefined;
    this.generation += 1;
    this.running = false;
  }

  /** Telegram just took a message from this bot, so the wait it asked for is over. */
  resume(): void {
    this.pause = undefined;
  }

  /** One call to Telegram, given up after its own limit: a slow Telegram that answers every call is not a silent one. */
  private async call<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Telegram did not answer in time")), this.timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async run(target: ProbeTarget): Promise<void> {
    this.running = true;
    const generation = this.generation;
    const found = await check(target, (work) => this.call(work), (names) => {
      if (this.generation === generation) this.names = { ...this.names, ...names };
    });
    if (this.generation !== generation) return;
    this.running = false;
    if (typeof found === "object") {
      // What was known keeps its age, so it still expires when Telegram goes on refusing.
      this.pause = { at: this.now(), ms: Math.min(MAX_PAUSE_MS, Math.max(PROBLEM_TTL_MS, found.waitMs)) };
      return;
    }
    this.pause = undefined;
    this.last = { health: found, at: this.now() };
  }
}
