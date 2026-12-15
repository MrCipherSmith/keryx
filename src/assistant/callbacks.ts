// Button presses and replies from the operator's Telegram topic (flow 540, task T7, AC9, R14).
//
// This is the ONLY place that turns Telegram input into an answer for a session, and the only place
// that writes `decidedBy: "operator"`. A press or a reply is acted on when ALL of these hold:
//
//   1 the callback data is one of the assistant's (`ast:<allow|deny|other>:<requestId>`);
//   2 `isAllowedPress` passes: the sender is on the allowlist AND the chat is the configured one. The
//     allowlist and the chat are read from config.json on EVERY press and reply (`readLiveTelegram`),
//     so `keryx assistant telegram set-chat` takes effect at once in a running assistant; a config that
//     cannot be read allows nobody (fail closed);
//   3 the row is `pending`, and an escalation was posted for it;
//   4 the row is not past its deadline (a session that stopped waiting is not answered late);
//   5 the verb is one the posted message offered and the request kind can use (`offeredVerbs`): no
//     Other on a permission, no Allow on a question without a single shown recommended option, and no
//     Allow on a request that was not shown in full. A question's Other text must name an option or be
//     an own answer the question accepts; anything else is refused before an answer is written.
//
// Otherwise the press gets a short notice and NOTHING changes: no resolution, no journal line. That
// makes every press idempotent. Telegram delivers a callback at least once, so a duplicate finds the
// row `answered` and is a no-op, and the exactly-once resolution file (broker.ts) is the backstop if
// two presses ever raced.
//
// `allow` and `deny` resolve the row with the operator's answer, journal it, edit the posted message
// into its final state without buttons, and answer the callback. `other` asks for a reply in the topic
// (a force-reply prompt); the next text from the same allowed user in that topic becomes the answer
// text. That wait lives in memory only: a restart forgets it, the row stays `pending`, and the
// operator presses `other` again.
//
// A row the assistant's own chat raised (asker `assistant-chat`, flow 541 R22) that the chat closed itself
// (answered there, or the card went away) is not waited on for a press: `sweep` edits its message into the
// final state on the next poll, "Answered" for an answer given in the chat, and marks the record
// `closedAt` so a restart does not edit it again. A later press finds the row closed, is told so, and
// changes nothing.
//
// Nothing here throws for one bad update: a throw would make the poller serve the same update again
// forever. Failures are reported through `onEvent` and the update is dropped.
//
// Limit, stated honestly: a press is verified by sender id and chat id, which is what Telegram's own
// delivery gives us. It is not a cryptographic proof that a person pressed it.

import type { BotApi, BotCallbackQuery, BotMessage, BotUpdate } from "../remote/types";
import { UpdatePoller, type PollerStatus } from "../remote/poller";
import { listPending, requestStatus, resolveRequest } from "./broker";
import { loadAssistantConfig } from "./config";
import {
  askAllowTarget,
  askArgsOf,
  finalText,
  isAskRow,
  listEscalatedIds,
  matchAskText,
  offeredVerbs,
  parseCallbackData,
  readEscalation,
  requestLine,
  sessionClosure,
  writeEscalation,
  type EscalationRecord,
  type TelegramEventSink,
} from "./escalation";
import { journalDropped, journalOperatorAnswer, type DecisionBase } from "./journal";
import { acquireTelegramLock } from "./telegram-lock";
import { isAllowedPress, telegramFromConfig, type AssistantTelegramConfig } from "./telegram-config";
import { sendToAssistantTopic } from "./telegram-topic";
import { readRequest } from "./store";
import { ANSWERED_IN_CHAT_REASON, isAssistantChatRequest, SETTLED_BY_SESSION_REASON, type AssistantAnswer, type AssistantRequest } from "./types";

export const DEFAULT_OTHER_WAIT_MS = 10 * 60_000;
const ANSWER_TEXT_MAX = 2_000;

/**
 * The Telegram settings as config.json holds them NOW, or undefined when they are missing or the file
 * cannot be read. Read on every press, so a user removed from the allowlist is refused at once.
 */
export function readLiveTelegram(dir?: string, hostname?: () => string): AssistantTelegramConfig | undefined {
  try {
    const config = loadAssistantConfig(dir);
    if (!config.ok) return undefined;
    return hostname === undefined ? telegramFromConfig(config.config) : telegramFromConfig(config.config, hostname());
  } catch {
    return undefined;
  }
}

/** A fixed config, or a reader called on every press (production: `readLiveTelegram`). A reader that throws allows nobody. */
export type TelegramConfigSource = AssistantTelegramConfig | (() => AssistantTelegramConfig | undefined);

export interface CallbackDeps {
  bot: BotApi;
  telegram: TelegramConfigSource;
  dir?: string;
  /** How long a session waits for the assistant; a press after `raisedAt + deadlineMs` is not an answer. */
  deadlineMs: number;
  /** Test seam: the clock, in milliseconds. */
  now?: () => number;
  /** How long an `other` prompt waits for the operator's text. */
  otherWaitMs?: number;
  onEvent?: TelegramEventSink;
}

export interface SweepReport {
  /** Request ids dropped because their deadline passed with no press. */
  expired: string[];
  /** Rows of the assistant's own chat that the chat closed, whose message was edited into its final state now. */
  settledInChat: string[];
}

export interface CallbackHandler {
  /** Handle one batch of updates. Never throws. */
  handle(updates: BotUpdate[]): Promise<void>;
  /** Close the rows whose deadline passed with no answer. Never throws. */
  sweep(): Promise<SweepReport>;
}

interface AwaitingOther {
  requestId: string;
  expiresAt: number;
}

/** A `dropped` reason the session side writes when it stops waiting (src/acp/assistant-leg.ts). */
function closedBySession(reason: string | undefined): boolean {
  return reason === ANSWERED_IN_CHAT_REASON || reason === SETTLED_BY_SESSION_REASON;
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function createCallbackHandler(deps: CallbackDeps): CallbackHandler {
  const now = deps.now ?? Date.now;
  const otherWaitMs = deps.otherWaitMs ?? DEFAULT_OTHER_WAIT_MS;
  const event: TelegramEventSink = deps.onEvent ?? (() => undefined);
  const dirOption = deps.dir === undefined ? {} : { dir: deps.dir };
  /** One outstanding `other` prompt per allowed user. */
  const awaiting = new Map<number, AwaitingOther>();
  /** The allowlist and chat as they are now. Undefined (nobody allowed) when they cannot be read. */
  const currentTelegram = (): AssistantTelegramConfig | undefined => {
    if (typeof deps.telegram !== "function") return deps.telegram;
    try {
      return deps.telegram();
    } catch {
      event("config-unreadable", "");
      return undefined;
    }
  };

  const notice = async (callbackQueryId: string, text: string): Promise<void> => {
    try {
      await deps.bot.answerCallbackQuery({ callbackQueryId, text: clip(text, 190) });
    } catch {
      event("answer-callback-failed", callbackQueryId);
    }
  };

  const isExpired = (request: AssistantRequest): boolean => Date.parse(request.raisedAt) + deps.deadlineMs <= now();

  /** Edit the posted message into its final state. False when the edit failed (the resolution is what matters). */
  const editClosed = async (record: EscalationRecord, label: string, closing: string): Promise<boolean> => {
    try {
      await deps.bot.editMessageText({
        chatId: record.chatId,
        messageId: record.messageId,
        text: finalText(record, label, closing),
        parseMode: "HTML",
      });
      return true;
    } catch {
      // The message may be gone, or already in this state. The resolution is what matters.
      event("edit-failed", record.requestId);
      return false;
    }
  };

  /** Rows already judged by `closeSettledInChat`: not a chat row, or already in their final state. In memory only. */
  const settledChecked = new Set<string>();

  /**
   * Edit the message of every assistant-chat row the chat closed into its final state, once. The mark on
   * the record (`closedAt`) survives a restart; a failed edit is retried on the next poll.
   */
  const closeSettledInChat = async (): Promise<string[]> => {
    const closed: string[] = [];
    for (const id of listEscalatedIds(deps.dir)) {
      if (settledChecked.has(id)) continue;
      const read = readRequest(id, deps.dir);
      if (!read.ok || !isAssistantChatRequest(read.request)) {
        settledChecked.add(id);
        continue;
      }
      const status = requestStatus(id, deps.dir);
      if (!status.ok) {
        settledChecked.add(id);
        continue;
      }
      if (status.status === "pending") continue;
      const record = readEscalation(id, deps.dir);
      // An operator answer, an expiry and a failed record each edited the message when they closed the row.
      if (record === undefined || record.closedAt !== undefined || status.status !== "dropped" || !closedBySession(status.resolution?.reason)) {
        settledChecked.add(id);
        continue;
      }
      const closure = sessionClosure(status.status, status.resolution);
      if (!(await editClosed(record, closure.label, closure.closing))) continue;
      settledChecked.add(id);
      try {
        writeEscalation({ ...record, closedAt: new Date(now()).toISOString() }, deps.dir);
      } catch {
        // Unmarked, a restart edits the message once more into the same state; nothing else depends on it.
        event("record-failed", id);
      }
      closed.push(id);
    }
    return closed;
  };

  /** Close a row whose deadline passed. Returns true when this call closed it. */
  const closeExpired = async (request: AssistantRequest, record: EscalationRecord): Promise<boolean> => {
    const closed = resolveRequest(request.id, { status: "dropped", reason: "deadline-passed" }, deps.dir);
    if (!closed.ok) return false;
    const base: DecisionBase = { request, ruleMatched: record.reason, rightsVersion: record.rightsVersion, model: record.model };
    try {
      journalDropped({ ...base, note: "deadline passed with no answer; the session went on with its other ways" }, deps.dir);
    } catch {
      event("journal-failed", request.id);
    }
    await editClosed(record, "Expired", "no answer before the session's deadline; it carries on without the assistant");
    return true;
  };

  /** The one place an operator answer is recorded. Every caller has already passed the checks above. */
  const commitAnswer = async (
    request: AssistantRequest,
    record: EscalationRecord,
    answer: AssistantAnswer,
    press: { fromId: number; chatId: number },
  ): Promise<"recorded" | "already" | "failed"> => {
    const resolved = resolveRequest(request.id, { status: "answered", answer, decidedBy: "operator", reason: "telegram" }, deps.dir);
    if (!resolved.ok) {
      if (resolved.reason === "already-resolved") return "already";
      event("resolve-failed", `${request.id}: ${resolved.reason}`);
      return "failed";
    }
    try {
      journalOperatorAnswer(
        {
          request,
          ruleMatched: record.reason,
          rightsVersion: record.rightsVersion,
          model: record.model,
          answer,
          press: { via: "telegram", fromId: press.fromId, chatId: press.chatId },
        },
        deps.dir,
      );
    } catch {
      event("journal-failed", request.id);
    }
    const target = answer.decision === "allow" && isAskRow(request) ? askAllowTarget(request) : undefined;
    const closing =
      answer.decision === "other"
        ? `answered by you: ${clip(answer.text, 300)}`
        : answer.decision === "allow"
          ? target?.ok === true ? `allowed by you: ${target.option.id}: ${target.option.label}` : "allowed by you"
          : isAskRow(request) ? "dismissed by you" : "denied by you";
    await editClosed(record, "Answered", closing);
    return "recorded";
  };

  const handleCallback = async (query: BotCallbackQuery): Promise<void> => {
    const parsed = parseCallbackData(query.data);
    if (parsed === undefined) return;
    const chatId = query.message?.chat.id;
    const telegram = currentTelegram();
    if (telegram === undefined || !isAllowedPress(telegram, query.from.id, chatId)) {
      event("press-refused", parsed.requestId);
      await notice(query.id, "Not allowed.");
      return;
    }
    const status = requestStatus(parsed.requestId, deps.dir);
    if (!status.ok) {
      await notice(query.id, "Unknown request.");
      return;
    }
    const record = readEscalation(parsed.requestId, deps.dir);
    if (status.status !== "pending") {
      const closure = sessionClosure(status.status, status.resolution);
      await notice(query.id, closure.notice);
      // A row closed some other way (the session settled elsewhere) leaves live buttons behind; take them away,
      // unless the message was already put in its final state.
      if (record !== undefined && record.closedAt === undefined && status.status !== "answered") {
        await editClosed(record, closure.label, closure.closing);
      }
      return;
    }
    const read = readRequest(parsed.requestId, deps.dir);
    if (record === undefined || !read.ok) {
      await notice(query.id, "Unknown request.");
      return;
    }
    if (isExpired(read.request)) {
      await closeExpired(read.request, record);
      await notice(query.id, "This request has expired.");
      return;
    }
    // A verb the message did not offer, or the kind cannot use, is refused before anything is written.
    if (!offeredVerbs(read.request, record).includes(parsed.verb)) {
      event("verb-refused", `${parsed.requestId}: ${parsed.verb}`);
      await notice(query.id, "That answer is not offered for this request.");
      return;
    }

    if (parsed.verb === "other") {
      try {
        await sendToAssistantTopic(
          { bot: deps.bot, ...dirOption, telegram },
          {
            text: `Reply here with your answer to: ${requestLine(read.request)}\nSend /cancel to stop.`,
            forceReply: { placeholder: "Your answer" },
          },
        );
      } catch {
        event("prompt-failed", parsed.requestId);
        await notice(query.id, "Could not ask for a reply. Try again.");
        return;
      }
      awaiting.set(query.from.id, { requestId: parsed.requestId, expiresAt: now() + otherWaitMs });
      await notice(query.id, "Reply in the topic.");
      return;
    }

    const outcome = await commitAnswer(read.request, record, { decision: parsed.verb }, { fromId: query.from.id, chatId: chatId as number });
    const done = parsed.verb === "allow" ? "Allowed." : isAskRow(read.request) ? "Dismissed." : "Denied.";
    await notice(query.id, outcome === "recorded" ? done : outcome === "already" ? "Already answered." : "Could not record the answer.");
  };

  const handleMessage = async (message: BotMessage): Promise<void> => {
    const fromId = message.from?.id;
    const text = message.text?.trim();
    if (fromId === undefined || text === undefined || text.length === 0) return;
    const waiting = awaiting.get(fromId);
    if (waiting === undefined) return;
    const telegram = currentTelegram();
    if (telegram === undefined || !isAllowedPress(telegram, fromId, message.chat.id)) return;
    if (waiting.expiresAt <= now()) {
      awaiting.delete(fromId);
      return;
    }
    const record = readEscalation(waiting.requestId, deps.dir);
    // Only a message in the assistant's own topic counts as the reply.
    if (record === undefined || message.message_thread_id !== record.threadId) return;
    awaiting.delete(fromId);
    if (text === "/cancel") return;

    const status = requestStatus(waiting.requestId, deps.dir);
    const read = readRequest(waiting.requestId, deps.dir);
    if (!status.ok || status.status !== "pending" || !read.ok) return;
    if (isExpired(read.request)) {
      await closeExpired(read.request, record);
      return;
    }
    if (!offeredVerbs(read.request, record).includes("other")) return;
    const answerText = clip(text, ANSWER_TEXT_MAX);
    if (isAskRow(read.request)) {
      // The session can use only an option or, when the question takes one, an own answer. Anything else
      // is refused here, so nothing is recorded as answered that the session would ignore.
      const args = askArgsOf(read.request);
      if (args === undefined || matchAskText(args, answerText).kind === "refused") {
        event("other-refused", waiting.requestId);
        try {
          await sendToAssistantTopic(
            { bot: deps.bot, ...dirOption, telegram },
            { text: "That is not one of the options, and this question takes no own answer. Press Other answer again and reply with an option id or label." },
          );
        } catch {
          event("prompt-failed", waiting.requestId);
        }
        return;
      }
    }
    await commitAnswer(read.request, record, { decision: "other", text: answerText }, { fromId, chatId: message.chat.id });
  };

  return {
    async handle(updates) {
      for (const update of updates) {
        try {
          if (update.callback_query !== undefined) await handleCallback(update.callback_query);
          else if (update.message !== undefined) await handleMessage(update.message);
        } catch {
          event("update-failed", String(update.update_id));
        }
      }
    },

    async sweep() {
      const report: SweepReport = { expired: [], settledInChat: [] };
      try {
        for (const [userId, wait] of awaiting) {
          if (wait.expiresAt <= now()) awaiting.delete(userId);
        }
        for (const request of listPending(deps.dir)) {
          if (!isExpired(request)) continue;
          const record = readEscalation(request.id, deps.dir);
          // A row that was never posted is the escalation step's to close, not this one's.
          if (record === undefined) continue;
          if (await closeExpired(request, record)) report.expired.push(request.id);
        }
        report.settledInChat = await closeSettledInChat();
      } catch {
        event("sweep-failed", "");
      }
      return report;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The poller: the assistant's own getUpdates loop, under its own lock.

export interface TelegramPollerOptions extends CallbackDeps {
  /** Long-poll seconds per call. Default 25. */
  timeoutSec?: number;
  pid?: number;
  isAlive?: (pid: number) => boolean;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  backoffMs?: number[];
  onStatus?: (status: PollerStatus) => void;
}

export type StartedTelegramPoller =
  | { ok: true; handler: CallbackHandler; poller: UpdatePoller; stop(): Promise<void> }
  | { ok: false; reason: string };

/**
 * Take the assistant's poller lock and start polling. The lock is the assistant's own
 * (`telegram-poller.lock`); the serve-side hub's token, config and lock are never read. A 409 from
 * Telegram ends the loop (another consumer owns the token) and shows as `conflict` in the status.
 */
export function startTelegramPoller(options: TelegramPollerOptions): StartedTelegramPoller {
  const lock = acquireTelegramLock({
    ...(options.dir === undefined ? {} : { dir: options.dir }),
    ...(options.pid === undefined ? {} : { pid: options.pid }),
    ...(options.isAlive === undefined ? {} : { isAlive: options.isAlive }),
  });
  if (!lock.ok) return { ok: false, reason: lock.reason };
  const handler = createCallbackHandler(options);
  const poller = new UpdatePoller({
    api: options.bot,
    sink: { accept: (updates) => handler.handle(updates) },
    ...(options.timeoutSec === undefined ? {} : { timeoutSec: options.timeoutSec }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    ...(options.backoffMs === undefined ? {} : { backoffMs: options.backoffMs }),
    ...(options.onStatus === undefined ? {} : { onStatus: options.onStatus }),
  });
  poller.start();
  return {
    ok: true,
    handler,
    poller,
    async stop() {
      try {
        await poller.stop();
      } finally {
        lock.release();
      }
    },
  };
}
