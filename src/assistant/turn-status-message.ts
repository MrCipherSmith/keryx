// One live status message per assistant-chat turn in its Telegram topic (operator request, 2026-12-17).
//
// The chat process writes each running turn's status file (turn-status.ts); the assistant process, on every tick,
// sends one message per turn as a reply to the message the turn answers, edits it in place while the turn runs, and
// turns it into a one-line summary when the turn ends:
//
//   ⏳ <i>12s · ↓ 2.5k</i> 🧠            (🧠 thinking, ⚡ a tool, ✍️ writing; ⚠️ for ⏳ after 60 s without progress)
//   <blockquote expandable>the last ≤10 progress lines</blockquote>
//
//   ✅ 1m 5s · ↓ 2.5k · 🔧 3              (❌ failed, ⏹ stopped), the lines kept below it, folded
//
// Edits: at most one in flight per turn; every 3 s while something changed, every 15 s to move the timer when nothing
// did; never when the text without the timer is the same as last sent. A 429 holds every edit until Telegram's
// `retry_after` has passed (30 s at least when it repeats). "message is not modified" counts as done.
//
// The message is pinned (silently) while the turn runs and unpinned at the end, when the bot may pin; a failure is
// ignored. The message id is kept next to the status file, so a restarted assistant process edits the same message.
// On the first tick, a status left "running" for more than 10 minutes (its chat process died) is finalised as ⏹.

import { readFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { escapeHtml } from "../remote/format-html";
import { type BotApi, isBotApiError } from "../remote/types";
import { MAILBOX_TTL_MS, replyTarget } from "./chat-mailbox";
import type { AssistantTelegramConfig } from "./telegram-config";
import { sendToAssistantTopic } from "./telegram-topic";
import { listTurnStatuses, removeTurnStatus, readTurnStatus, type TurnStatus, turnStatusDir } from "./turn-status";

/** Edits while the turn shows progress. */
export const STATUS_ACTIVE_EDIT_MS = 3_000;
/** Edits that only move the timer. */
export const STATUS_IDLE_EDIT_MS = 15_000;
/** Without progress for this long, the status says so (⚠️). */
export const STATUS_STALL_MS = 60_000;
/** A 429 that repeats holds the edits at least this long. */
export const STATUS_REPEATED_429_MS = 30_000;
/** A status file still "running" after this long without a write is a turn whose chat process died. */
export const STATUS_ABANDONED_MS = 10 * 60_000;
/** How long a reply waits for its turn's status message to be posted first. */
const HOLD_REPLY_MS = 60_000;
/** How long a status waits for the "You · in the app" message it answers to be posted. */
const WAIT_FOR_TYPED_MS = 30_000;
const TELEGRAM_TEXT_MAX = 4_096;

const PHASE_ICON = { thinking: "🧠", tool: "⚡", writing: "✍️" } as const;
const END_ICON = { done: "✅", failed: "❌", stopped: "⏹" } as const;

/** `12s`, `1m 5s`, `1h 2m`. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** `850`, `2.5k`, `12k`, `1.2M`. */
export function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(Math.max(0, Math.round(tokens)));
  if (tokens < 10_000) return `${(tokens / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
  return `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

function body(lines: readonly string[]): string {
  if (lines.length === 0) return "";
  let shown = [...lines];
  // Lines are short, but the whole message must stay under Telegram's limit: the oldest go first.
  while (shown.length > 1 && shown.map(escapeHtml).join("\n").length > TELEGRAM_TEXT_MAX - 200) shown = shown.slice(1);
  return `\n<blockquote expandable>${escapeHtml(shown.join("\n"))}</blockquote>`;
}

const ended = (status: TurnStatus): boolean => status.state !== "running";
const stalled = (status: TurnStatus, now: number): boolean => now - Date.parse(status.progressAt ?? status.startedAt) > STATUS_STALL_MS;

/** The message for a status at `now`, and its signature: the same text without the timer. */
export function renderTurnStatus(status: TurnStatus, now: number): { text: string; signature: string } {
  const tokens = `↓ ${formatTokens(status.tokens)}`;
  if (ended(status)) {
    const elapsed = formatElapsed(Date.parse(status.endedAt ?? new Date(now).toISOString()) - Date.parse(status.startedAt));
    const icon = END_ICON[status.state as keyof typeof END_ICON] ?? END_ICON.stopped;
    const text = `${icon} ${elapsed} · ${tokens} · 🔧 ${status.toolCount}${body(status.lines)}`;
    return { text, signature: text };
  }
  const head = stalled(status, now) ? "⚠️" : "⏳";
  const icon = PHASE_ICON[status.phase] ?? PHASE_ICON.thinking;
  const lines = body(status.lines);
  return {
    text: `${head} <i>${formatElapsed(now - Date.parse(status.startedAt))} · ${tokens}</i> ${icon}${lines}`,
    signature: `${head} ${tokens} ${icon}${lines}`,
  };
}

/** What the assistant process keeps of one turn's message. Also written next to the status file. */
interface Posted {
  messageId?: number;
  /** The status could not be posted: nothing is held for it, nothing is edited. */
  failed?: boolean;
  pinned?: boolean;
  signature?: string;
  lastEditAt?: number;
}

const postedFile = (dir: string | undefined, turnId: string): string => path.join(turnStatusDir(dir), `${turnId}.posted`);

function readPosted(dir: string | undefined, turnId: string): Posted | undefined {
  try {
    const value = JSON.parse(readFileSync(postedFile(dir, turnId), "utf8")) as Posted | null;
    return value !== null && typeof value === "object" ? value : undefined;
  } catch {
    return undefined;
  }
}

function writePosted(dir: string | undefined, turnId: string, posted: Posted): void {
  try {
    writeOwnerOnlyFileAtomic(postedFile(dir, turnId), `${JSON.stringify({ ...(posted.messageId === undefined ? {} : { messageId: posted.messageId }), ...(posted.failed === true ? { failed: true } : {}), ...(posted.pinned === true ? { pinned: true } : {}) })}\n`);
  } catch {
    // Only spares a second message after a restart.
  }
}

function forget(dir: string | undefined, turnId: string): void {
  removeTurnStatus(dir, turnId);
  try {
    unlinkSync(postedFile(dir, turnId));
  } catch {
    // Already gone.
  }
}

export interface TurnStatusDeps {
  bot: BotApi;
  telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">;
  dir?: string;
  now?: () => number;
  onEvent?: (event: string, detail: string) => void;
}

export interface TurnStatusPublisher {
  /** Post, edit and finalise the status messages of every turn on file. Never throws. */
  flush(deps: TurnStatusDeps): Promise<void>;
  /** True while turn `turnId` has a status on file whose message is not posted yet: its reply waits. */
  holdTurn(dir: string | undefined, turnId: string, now?: number): boolean;
}

/** The publisher of one assistant process: what it posted, and when Telegram lets it edit again. */
export function createTurnStatusPublisher(): TurnStatusPublisher {
  const posted = new Map<string, Posted>();
  let firstFlush = true;
  /** Edits wait until then after a 429. */
  let notBefore = 0;
  let rateLimits = 0;
  /** False once Telegram said the bot may not pin here. */
  let canPin = true;

  const postedOf = (dir: string | undefined, turnId: string): Posted => {
    let entry = posted.get(turnId);
    if (entry === undefined) {
      entry = readPosted(dir, turnId) ?? {};
      posted.set(turnId, entry);
    }
    return entry;
  };

  /** A 429 holds every edit; true when the error was one. */
  const rateLimited = (error: unknown, now: number): boolean => {
    if (!isBotApiError(error) || error.kind !== "rate-limited") return false;
    rateLimits += 1;
    const asked = Math.max(1, error.retryAfterSec ?? 1) * 1000;
    notBefore = now + (rateLimits > 1 ? Math.max(asked, STATUS_REPEATED_429_MS) : asked);
    return true;
  };

  const pin = async (deps: TurnStatusDeps, entry: Posted): Promise<void> => {
    if (!canPin || deps.bot.pinChatMessage === undefined || entry.messageId === undefined) return;
    try {
      await deps.bot.pinChatMessage({ chatId: deps.telegram.chatId, messageId: entry.messageId, disableNotification: true });
      entry.pinned = true;
    } catch (error) {
      if (isBotApiError(error) && error.kind === "rejected") canPin = false;
    }
  };

  const unpin = async (deps: TurnStatusDeps, entry: Posted): Promise<void> => {
    if (entry.pinned !== true || deps.bot.unpinChatMessage === undefined || entry.messageId === undefined) return;
    try {
      await deps.bot.unpinChatMessage({ chatId: deps.telegram.chatId, messageId: entry.messageId });
    } catch {
      // Best effort: a pin left behind is only a pin.
    }
    entry.pinned = false;
  };

  /** Post the status of a turn that has no message yet. False: not now (try again next tick). */
  const post = async (deps: TurnStatusDeps, status: TurnStatus, entry: Posted, now: number): Promise<boolean> => {
    const fields = status as unknown as Record<string, unknown>;
    const replyToMessageId = replyTarget(deps.dir, fields, deps.telegram.chatId);
    // The "You · in the app" message this turn answers is posted by the mirror; wait for it a little.
    if (replyToMessageId === undefined && typeof fields["replyToKey"] === "string" && now - Date.parse(status.startedAt) < WAIT_FOR_TYPED_MS) return false;
    if (now < notBefore) return false;
    const { text, signature } = renderTurnStatus(status, now);
    try {
      const sent = await sendToAssistantTopic(
        { bot: deps.bot, telegram: deps.telegram, ...(deps.dir === undefined ? {} : { dir: deps.dir }) },
        { text, parseMode: "HTML", ...(replyToMessageId === undefined ? {} : { replyToMessageId }) },
        status.session === undefined ? undefined : { session: status.session },
      );
      entry.messageId = sent.messageId;
      entry.signature = signature;
      entry.lastEditAt = now;
      rateLimits = 0;
      if (!ended(status)) await pin(deps, entry);
      writePosted(deps.dir, status.turnId, entry);
      return true;
    } catch (error) {
      deps.onEvent?.("status-failed", status.turnId);
      if (rateLimited(error, now)) return false;
      if (isBotApiError(error) && error.kind === "rejected") {
        entry.failed = true;
        writePosted(deps.dir, status.turnId, entry);
      }
      return false;
    }
  };

  /** Edit the message to the current status. True when the message shows it (or cannot be edited any more). */
  const edit = async (deps: TurnStatusDeps, status: TurnStatus, entry: Posted, now: number, force: boolean): Promise<boolean> => {
    if (entry.messageId === undefined) return true;
    const { text, signature } = renderTurnStatus(status, now);
    const since = now - (entry.lastEditAt ?? 0);
    const changed = signature !== entry.signature;
    if (!force && !(changed ? since >= STATUS_ACTIVE_EDIT_MS : since >= STATUS_IDLE_EDIT_MS)) return false;
    if (now < notBefore) return false;
    try {
      await deps.bot.editMessageText({ chatId: deps.telegram.chatId, messageId: entry.messageId, text, parseMode: "HTML" });
      rateLimits = 0;
    } catch (error) {
      if (rateLimited(error, now)) return false;
      const notModified = isBotApiError(error) && /not modified/i.test(error.message);
      if (!notModified) {
        deps.onEvent?.("status-edit-failed", status.turnId);
        // A network or server error is tried again next tick; a refusal (the message is gone) ends the edits.
        if (!isBotApiError(error) || error.kind !== "rejected") return false;
      }
    }
    entry.signature = signature;
    entry.lastEditAt = now;
    return true;
  };

  const finalise = async (deps: TurnStatusDeps, status: TurnStatus, entry: Posted, now: number): Promise<void> => {
    if (entry.failed !== true) {
      if (entry.messageId === undefined) {
        // The turn ended before its message was posted: post the summary, so it still comes before the reply.
        // `post` marks the entry failed when Telegram refused it: then there is nothing to wait for.
        const refused = (): boolean => entry.failed === true;
        if (!(await post(deps, status, entry, now)) && !refused()) return;
      } else if (!(await edit(deps, status, entry, now, true))) return;
      await unpin(deps, entry);
    }
    forget(deps.dir, status.turnId);
    posted.delete(status.turnId);
  };

  return {
    async flush(deps) {
      const now = (deps.now ?? Date.now)();
      const recovering = firstFlush;
      firstFlush = false;
      for (const status of listTurnStatuses(deps.dir)) {
        try {
          const entry = postedOf(deps.dir, status.turnId);
          if (!ended(status) && recovering && now - Date.parse(status.updatedAt ?? status.startedAt) > STATUS_ABANDONED_MS) {
            // Its chat process is gone: the turn is shown as stopped.
            const stopped: TurnStatus = { ...status, state: "stopped", endedAt: status.updatedAt ?? status.startedAt };
            if (entry.messageId === undefined) forget(deps.dir, status.turnId);
            else await finalise(deps, stopped, entry, now);
            continue;
          }
          if (ended(status)) {
            // A turn that ended long ago, with nothing posted, is not shown any more: its reply is stale too.
            if (entry.messageId === undefined && now - Date.parse(status.endedAt ?? status.updatedAt) > MAILBOX_TTL_MS) forget(deps.dir, status.turnId);
            else await finalise(deps, status, entry, now);
            continue;
          }
          if (entry.failed === true) continue;
          if (entry.messageId === undefined) await post(deps, status, entry, now);
          else await edit(deps, status, entry, now, false);
        } catch (error) {
          deps.onEvent?.("status-failed", error instanceof Error ? error.message : String(error));
        }
      }
    },

    holdTurn(dir, turnId, now = Date.now()) {
      const status = readTurnStatus(dir, turnId);
      if (status === undefined) return false;
      const entry = postedOf(dir, turnId);
      if (entry.messageId !== undefined || entry.failed === true) return false;
      return now - Date.parse(status.startedAt) < HOLD_REPLY_MS;
    },
  };
}
