// The durable outbound queue to the Bot API (flow 376, block 1).
//
// Every message bound for Telegram is written to disk first and sent second, so
// "serve was down" and "Telegram refused for a minute" are the same case: the
// entry stays queued and goes out on the next flush, including after a restart.
//
//   - Bounded at 200 entries; the oldest is dropped first and reported.
//   - A 429 pauses the whole queue until `retry_after` has passed.
//   - A network error or 5xx keeps the entry and stops the flush (retry later).
//   - Any other 4xx (the topic is gone, the bot was kicked) will never succeed:
//     the entry is dropped and reported rather than blocking the queue forever.
//
// Text is stored as the plain Markdown-ish text `formatReply` produced and rendered
// only when it is sent, in the rendering mode in effect then (`sendRendered`, flow 395):
// a rich message, Telegram HTML or plain text. If Telegram refuses a step the one part is
// resent once at the step below (rich to HTML to plain) and `onFallback` records it; a
// restart never sees stale HTML or blocks on disk.
//
// A crash between a successful send and its ack resends that one message on the
// next start. Telegram offers no idempotency key, so outbound is at-least-once.

import { randomUUID } from "node:crypto";
import path from "node:path";
import { redactSensitiveText } from "../security/service";
import { DurableLog, type LoadReport } from "./durable-log";
import { ensureRemoteDir, OUTBOUND_FILE } from "./paths";
import { formatReply } from "./format";
import { type RenderFallback, RenderingState, sendRendered } from "./rendering";
import { type BotApi, type InlineKeyboard, isBotApiError, isRetryable } from "./types";

export const OUTBOUND_MAX_ENTRIES = 200;

export interface OutboundEntry {
  id: string;
  chatId: number;
  threadId?: number;
  text: string;
  keyboard?: InlineKeyboard;
  /** Flow 401: the reply box opens on this message. Durable, so a restart still sends it as a prompt. */
  forceReply?: { placeholder?: string };
  createdAt: number;
}

/** What Telegram answered for one sent part: where the message lives, so it can be edited later. */
export interface SentMessageInfo {
  messageId: number;
  chatId: number;
  threadId?: number;
  /** The plain (pre-HTML) text of the part that was sent. */
  text: string;
}

export interface OutboundMessage {
  chatId: number;
  threadId?: number;
  text: string;
  keyboard?: InlineKeyboard;
  /** Flow 401: send with `force_reply` (rides on the last part, like the keyboard). */
  forceReply?: { placeholder?: string };
  /**
   * Called once, in memory only, after the LAST part (the one that carries the keyboard) was
   * sent. Not durable: a restart resends the entry without it, and the caller must cope.
   */
  onSent?: (info: SentMessageInfo) => void;
  /** Called once, in memory only, instead of `onSent`: the message was dropped and will never be sent (refused, or the queue was full). */
  onDropped?: () => void;
}

export interface FlushResult {
  sent: number;
  dropped: number;
  remaining: number;
  /** Set when entries remain and a retry is worthwhile: wait this long. */
  retryInMs?: number;
  /** Redacted description of the failure that stopped the flush, if any. */
  stoppedBy?: string;
}

export interface OutboundQueueOptions {
  api: BotApi;
  dir?: string;
  now: () => number;
  maxEntries?: number;
  /** Called for an entry that was discarded: bound overflow or a permanent refusal. */
  onDrop?: (entry: OutboundEntry, reason: string) => void;
  /** Called when Telegram refused a rendering of an entry and it was resent one step down (rich to HTML, HTML to plain). */
  onFallback?: (entry: OutboundEntry, fallback: RenderFallback) => void;
  /** The rendering mode and the last fallback, shared with whoever shows them. Default: mode `auto`. */
  rendering?: RenderingState;
  /** Default retry delay for a network or server error. */
  retryDelayMs?: number;
}

function parseEntry(value: unknown): OutboundEntry | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.id !== "string" ||
    typeof raw.chatId !== "number" ||
    typeof raw.text !== "string" ||
    typeof raw.createdAt !== "number"
  ) {
    return undefined;
  }
  if (raw.threadId !== undefined && typeof raw.threadId !== "number") {
    return undefined;
  }
  if (raw.keyboard !== undefined && !Array.isArray(raw.keyboard)) {
    return undefined;
  }
  if (raw.forceReply !== undefined && (typeof raw.forceReply !== "object" || raw.forceReply === null)) {
    return undefined;
  }
  return raw as unknown as OutboundEntry;
}

export class OutboundQueue {
  private readonly api: BotApi;
  private readonly now: () => number;
  private readonly log: DurableLog<OutboundEntry>;
  private readonly onDrop: (entry: OutboundEntry, reason: string) => void;
  private readonly onFallback: (entry: OutboundEntry, fallback: RenderFallback) => void;
  private readonly rendering: RenderingState;
  private readonly retryDelayMs: number;
  private readonly sentHooks = new Map<string, Pick<OutboundMessage, "onSent" | "onDropped">>();
  private blockedUntil = 0;
  private flushing: Promise<FlushResult> | undefined;

  constructor(options: OutboundQueueOptions) {
    this.api = options.api;
    this.now = options.now;
    this.onDrop = options.onDrop ?? (() => undefined);
    this.onFallback = options.onFallback ?? (() => undefined);
    this.rendering = options.rendering ?? new RenderingState({ now: options.now });
    this.retryDelayMs = options.retryDelayMs ?? 5_000;
    const directory = ensureRemoteDir(options.dir);
    this.log = new DurableLog<OutboundEntry>({
      file: path.join(directory, OUTBOUND_FILE),
      maxEntries: options.maxEntries ?? OUTBOUND_MAX_ENTRIES,
      parse: parseEntry,
    });
  }

  load(): LoadReport {
    return this.log.load();
  }

  get size(): number {
    return this.log.size;
  }

  pending(): OutboundEntry[] {
    return this.log.pending();
  }

  /**
   * Write to disk, then return. Sending is `flush()`'s job. The text goes through
   * `formatReply`: a long one becomes several numbered entries (the keyboard rides
   * on the last, next to the question it answers) and a blank one becomes none.
   */
  enqueue(message: OutboundMessage): OutboundEntry[] {
    const parts = formatReply(message.text);
    const entries: OutboundEntry[] = [];
    parts.forEach((text, index) => {
      const entry: OutboundEntry = {
        id: randomUUID(),
        chatId: message.chatId,
        ...(message.threadId === undefined ? {} : { threadId: message.threadId }),
        text,
        ...(message.keyboard === undefined || index !== parts.length - 1 ? {} : { keyboard: message.keyboard }),
        ...(message.forceReply === undefined || index !== parts.length - 1 ? {} : { forceReply: message.forceReply }),
        createdAt: this.now(),
      };
      if ((message.onSent !== undefined || message.onDropped !== undefined) && index === parts.length - 1) {
        this.sentHooks.set(entry.id, message);
      }
      const { dropped } = this.log.add(entry);
      for (const gone of dropped) this.drop(gone, "outbound queue is full; oldest message dropped");
      entries.push(entry);
    });
    return entries;
  }

  /** Forget everything queued for one topic (the topic is being deleted). */
  discardForThread(chatId: number, threadId: number): number {
    let removed = 0;
    for (const entry of this.log.pending()) {
      if (entry.chatId === chatId && entry.threadId === threadId) {
        this.sentHooks.delete(entry.id);
        this.log.ack(entry.id);
        removed += 1;
      }
    }
    return removed;
  }

  /** Send what can be sent. Single-flight: concurrent callers share one run. */
  flush(): Promise<FlushResult> {
    if (this.flushing === undefined) {
      this.flushing = this.run().finally(() => {
        this.flushing = undefined;
      });
    }
    return this.flushing;
  }

  /** Report an entry that left the queue unsent. */
  private drop(entry: OutboundEntry, reason: string): void {
    const hook = this.sentHooks.get(entry.id)?.onDropped;
    this.sentHooks.delete(entry.id);
    this.onDrop(entry, reason);
    // Whoever is told queues a line of its own: after this flush is over, or that line would wait for the next one.
    if (hook !== undefined) setTimeout(hook, 0);
  }

  private notifySent(entry: OutboundEntry, messageId: number): void {
    const hook = this.sentHooks.get(entry.id)?.onSent;
    this.sentHooks.delete(entry.id);
    if (hook === undefined) {
      return;
    }
    try {
      hook({
        messageId,
        chatId: entry.chatId,
        ...(entry.threadId === undefined ? {} : { threadId: entry.threadId }),
        text: entry.text,
      });
    } catch {
      // An observer that throws must never cost the operator the message or block the queue.
    }
  }

  private async run(): Promise<FlushResult> {
    let sent = 0;
    let dropped = 0;
    for (;;) {
      const entry = this.log.pending()[0];
      if (entry === undefined) {
        return { sent, dropped, remaining: 0 };
      }
      const wait = this.blockedUntil - this.now();
      if (wait > 0) {
        return { sent, dropped, remaining: this.log.size, retryInMs: wait, stoppedBy: "rate limited" };
      }
      try {
        const result = await sendRendered(
          this.api,
          {
            chatId: entry.chatId,
            text: entry.text,
            ...(entry.threadId === undefined ? {} : { messageThreadId: entry.threadId }),
            ...(entry.keyboard === undefined ? {} : { inlineKeyboard: entry.keyboard }),
            ...(entry.forceReply === undefined ? {} : { forceReply: entry.forceReply }),
          },
          { state: this.rendering, onFallback: (fallback) => this.onFallback(entry, fallback) },
        );
        this.log.ack(entry.id);
        sent += 1;
        this.notifySent(entry, result.message_id);
      } catch (error) {
        const description = describe(error);
        if (isBotApiError(error) && error.kind === "rate-limited") {
          const retryMs = Math.max(1, error.retryAfterSec ?? 1) * 1000;
          this.blockedUntil = this.now() + retryMs;
          return { sent, dropped, remaining: this.log.size, retryInMs: retryMs, stoppedBy: description };
        }
        if (isRetryable(error)) {
          return { sent, dropped, remaining: this.log.size, retryInMs: this.retryDelayMs, stoppedBy: description };
        }
        this.log.ack(entry.id);
        dropped += 1;
        this.drop(entry, description);
      }
    }
  }
}

function describe(error: unknown): string {
  return redactSensitiveText(error instanceof Error ? error.message : String(error));
}
