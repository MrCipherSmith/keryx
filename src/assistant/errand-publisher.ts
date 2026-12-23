// What the assistant process does for the errands (errands.ts), once per poll: send each ended errand's one report, and
// ask the owner once about an errand with no activity for `ERRAND_IDLE_MS`.
//
// The report: `end` and `report: pending` were written together, so a report is found however the ending process went
// away. It is marked `sent` only after Telegram took it. A post that fails stays pending and is tried again; when the
// mark cannot be written, this process remembers that it sent the report and only tries the mark again.
//
// Telegram cannot be asked whether it has a message. When its answer was lost, or this process died before the mark, the
// report is sent again rather than lost, and that second message says it may be a repeat (`tried`, written before each
// send). The waits between such repeats grow to half a day and are kept on disk, so neither a connection that loses every
// answer nor a process that keeps dying fills the chat. The idle card follows the same rule.
//
// The idle card is a request-registry record (ADR-0001, source `telegram-escalation`, as the done card's), so the first
// answer wins and a late press is refused in the record's words. It is shown in Telegram only.

import path from "node:path";
import { escapeHtml, isNotModified } from "../remote/format-html";
import { type BotApi, type InlineKeyboard, isBotApiError, mayHaveArrived } from "../remote/types";
import { queueIncoming } from "./chat-mailbox";
import { callbackData, type TelegramEventSink } from "./escalation";
import { claimIdleCard, continueErrand, type Errand, type ErrandDeps, type ErrandOutcome, errandOfCard, finishErrand, isEnded, isIdle, markReportSent, markTries, readErrand, readErrands, saveIdleMessage } from "./errands";
import { lateAnswerNotice, registryClosure } from "./registry-closure";
import type { RequestRegistry } from "./request-registry";
import type { AssistantTelegramConfig } from "./telegram-config";
import { sendToAssistantTopic } from "./telegram-topic";

/** An active errand with no linked activity for this long is asked about, once (ADR-0006). */
export const ERRAND_IDLE_MS = 6 * 60 * 60_000;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;
const GOAL_SHOWN_MAX = 300;
const PROJECTS_SHOWN_MAX = 5;
/** How long after the first, second, ... send that Telegram may have taken the next one waits; the last wait stays. */
const REPEAT_WAITS_MS: readonly number[] = [60_000, 60 * 60_000, 6 * 60 * 60_000, 12 * 60 * 60_000];
const MAYBE_REPEAT = "\n<i>This may be a repeat: keryx could not tell whether Telegram took this message before.</i>";

export type ErrandChoice = "continue" | "finish" | "cancel";

const OUTCOME: Readonly<Record<ErrandOutcome, { readonly icon: string; readonly word: string }>> = {
  done: { icon: "🏁", word: "Errand done" },
  failed: { icon: "⚠️", word: "Errand failed" },
  cancelled: { icon: "⏹️", word: "Errand cancelled" },
};

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);

/** The report as Telegram HTML; undefined for an errand that has not ended. Every text in it was cleaned when it was stored. */
export function renderErrandReport(errand: Errand): string | undefined {
  const { end } = errand;
  if (end === undefined) return undefined;
  const { icon, word } = OUTCOME[end.outcome];
  const projects = [...new Set(errand.links.sessions.map((link) => path.basename(link.project) || link.project))];
  const shown = projects.slice(0, PROJECTS_SHOWN_MAX).join(", ");
  const sessions = errand.links.sessions.length;
  return [
    `${icon} <b>${word}</b> · ${escapeHtml(errand.name)}`,
    `<blockquote>${escapeHtml(end.summary)}</blockquote>`,
    `Goal: ${escapeHtml(clip(errand.goal, GOAL_SHOWN_MAX))}`,
    ...(sessions === 0 ? [] : [`Sessions: ${sessions} (${escapeHtml(shown)}${projects.length > PROJECTS_SHOWN_MAX ? ", …" : ""})`]),
    `Spend: ${escapeHtml(end.spend)}`,
    ...(end.outside === true ? ["<i>The assistant wrote this summary after reading text from outside, such as a session's reply.</i>"] : []),
    `<code>${errand.id}</code>`,
  ].join("\n");
}

function renderIdleCard(errand: Errand): string {
  const hours = Math.round(ERRAND_IDLE_MS / 3_600_000);
  return [`⏳ <b>Still working on it?</b> · ${escapeHtml(errand.name)}`, `Goal: ${escapeHtml(clip(errand.goal, GOAL_SHOWN_MAX))}`, `Nothing has happened for this errand in ${hours} hours.`].join("\n");
}

const CHOICES: readonly { readonly id: ErrandChoice; readonly label: string; readonly done: string }[] = [
  { id: "continue", label: "▶️ Continue", done: "continued" },
  { id: "finish", label: "🏁 Finish", done: "finished" },
  { id: "cancel", label: "⏹️ Cancel", done: "cancelled" },
];

const keyboard = (cardId: string): InlineKeyboard => [CHOICES.map(({ id, label }) => ({ text: label, callback_data: callbackData(id, cardId) }))];

/** What Continue puts into the chat: keryx's words, the id, and the name the owner confirmed. */
function continueErrandText(errand: Errand): string {
  return (
    `[Continue pressed for errand ${errand.id} "${errand.name.replace(/"/g, "'")}"] The errand is still wanted and nothing has happened for it in a while. ` +
    `Read it with errand_status { id: "${errand.id}" }, go on with what is left, and tell me what you do next.`
  );
}

/** The owner's Finish or Cancel on a card: the errand ends with its last note, as nobody wrote a summary. */
export function endByOwner(errand: Errand, choice: "finish" | "cancel", where: string, deps: ErrandDeps): ReturnType<typeof finishErrand> {
  const note = errand.notes.at(-1);
  const summary = `${choice === "finish" ? "Finished" : "Cancelled"} by you ${where}.${note === undefined ? "" : ` Last note: ${note.text}`}`;
  return finishErrand(errand.id, { outcome: choice === "finish" ? "done" : "cancelled", summary, by: "owner", outside: note?.outside === true }, deps);
}

export interface ErrandAnswerInput {
  readonly errands: ErrandDeps;
  readonly registry: RequestRegistry;
  readonly cardId: string;
  readonly choice: ErrandChoice;
  /** Whether the assistant chat can take the text of a Continue now. */
  readonly chatTakesMessages: () => boolean;
}

/** The owner pressed a button of an idle card: the first press that takes effect closes it, and any later one is refused. */
export async function answerErrandCard(input: ErrandAnswerInput): Promise<{ readonly ok: boolean; readonly message: string }> {
  const { registry, cardId, choice } = input;
  registry.refresh();
  const id = errandOfCard(cardId);
  const record = registry.get(cardId);
  const option = CHOICES.find((entry) => entry.id === choice);
  if (id === undefined || record === undefined || option === undefined) return { ok: false, message: "Unknown request." };
  if (record.state !== "open") return { ok: false, message: lateAnswerNotice(record) };
  const read = readErrand(id, input.errands.dir);
  if (!read.ok) return { ok: false, message: "The errand cannot be read. Nothing was changed." };
  if (isEnded(read.value)) return { ok: false, message: "This errand has already ended." };
  // The errand first, the card after it: a press whose change could not be written leaves the card open for another.
  const settle = (): ReturnType<RequestRegistry["settle"]> => registry.settle(cardId, "answered", { by: "owner", where: "telegram", reason: option.done });
  if (choice === "continue") {
    const continued = continueErrand(id, input.errands);
    if (!continued.ok) return { ok: false, message: `Not continued: ${continued.error}.` };
    if (!settle().ok) return { ok: false, message: lateAnswerNotice(registry.get(cardId) ?? record) };
    if (!input.chatTakesMessages()) return { ok: true, message: "It stays active. The assistant chat is not open, so it was not told." };
    try {
      const message = read.value.idle?.message;
      queueIncoming(input.errands.dir, continueErrandText(read.value), (input.errands.now?.() ?? new Date()).getTime(), message === undefined ? {} : { chatId: message.chatId, messageId: message.messageId, threadId: message.threadId });
    } catch {
      return { ok: true, message: "It stays active. The assistant chat could not be told." };
    }
    return { ok: true, message: "Continuing." };
  }
  const ended = await endByOwner(read.value, choice, "in Telegram", input.errands);
  if (!ended.ok) return { ok: false, message: `Not changed: ${ended.error}.` };
  // Not written, or overtaken: the next look closes the card of an ended errand.
  settle();
  return { ok: true, message: choice === "finish" ? "Finished." : "Cancelled." };
}

export interface ErrandFlushDeps {
  readonly bot: BotApi;
  readonly telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">;
  readonly registry: RequestRegistry;
  readonly errands: ErrandDeps;
  readonly onEvent?: TelegramEventSink;
}

/** The marks a report or a card leaves on its errand. A test seam: a disk that refuses them must not repeat a message. */
export interface ErrandMarks {
  readonly tries: typeof markTries;
  readonly sent: typeof markReportSent;
  readonly card: typeof saveIdleMessage;
}

/** Built once per process: it holds the retry waits, and what is in Telegram already but could not be written down. */
export function createErrandPublisher(marks: ErrandMarks = { tries: markTries, sent: markReportSent, card: saveIdleMessage }): { flush(deps: ErrandFlushDeps): Promise<void> } {
  /** No message before this time: Telegram asked to wait, or could not be reached. */
  let sendAfter = 0;
  let failures = 0;
  /** A message Telegram refused outright, by errand: the others are not held back by it. */
  const refused = new Map<string, { readonly after: number; readonly times: number }>();
  /** Reports Telegram has, whose errand could not be marked: errand id → message id. */
  const unmarkedReports = new Map<string, number>();
  const unmarkedCards = new Map<string, NonNullable<NonNullable<Errand["idle"]>["message"]>>();
  const closeAfter = new Map<string, { readonly after: number; readonly times: number }>();
  const warned = new Set<string>();
  /** Ended errands with nothing left to send: their files are not read again on every poll. */
  const over = new Set<string>();

  const backoff = (times: number): number => Math.min(RETRY_BASE_MS * 2 ** (times - 1), RETRY_MAX_MS);

  /** Send one message; undefined when it did not go out, or may have but nobody said so. */
  const send = async (deps: ErrandFlushDeps, errand: Errand, what: "report" | "idle", body: string, now: number, inlineKeyboard?: InlineKeyboard): Promise<{ messageId: number; threadId: number; text: string } | undefined> => {
    const { id } = errand;
    if (sendAfter > now || (refused.get(id)?.after ?? 0) > now) return undefined;
    const { dir } = deps.errands;
    const tried = errand[what]?.tried;
    const since = tried === undefined ? undefined : now - Date.parse(tried.at);
    // A time still to come (the clock was set back) holds nothing.
    if (tried !== undefined && since !== undefined && since >= 0 && since < (REPEAT_WAITS_MS[tried.times - 1] ?? REPEAT_WAITS_MS.at(-1) ?? 0)) return undefined;
    // Not on disk that it is being sent: a crash would repeat it without saying so. The next look tries again.
    if (!marks.tries(id, what, { times: (tried?.times ?? 0) + 1, at: new Date(now).toISOString() }, deps.errands)) {
      deps.onEvent?.("errand-message-failed", id);
      return undefined;
    }
    const text = tried === undefined ? body : `${body}${MAYBE_REPEAT}`;
    try {
      const sent = await sendToAssistantTopic({ bot: deps.bot, telegram: deps.telegram, ...(dir === undefined ? {} : { dir }) }, { text, parseMode: "HTML", ...(inlineKeyboard === undefined ? {} : { inlineKeyboard }) });
      failures = 0;
      refused.delete(id);
      return { ...sent, text };
    } catch (error) {
      deps.onEvent?.("errand-message-failed", id);
      if (!mayHaveArrived(error)) marks.tries(id, what, tried, deps.errands);
      if (isBotApiError(error) && error.kind === "rejected") {
        const times = (refused.get(id)?.times ?? 0) + 1;
        refused.set(id, { times, after: now + backoff(times) });
        return undefined;
      }
      failures += 1;
      sendAfter = now + (isBotApiError(error) && error.kind === "rate-limited" ? Math.max(1, error.retryAfterSec ?? 1) * 1000 : backoff(failures));
      return undefined;
    }
  };

  const report = async (deps: ErrandFlushDeps, errand: Errand, now: number): Promise<void> => {
    let messageId = unmarkedReports.get(errand.id);
    if (messageId === undefined) {
      const text = renderErrandReport(errand);
      const sent = text === undefined ? undefined : await send(deps, errand, "report", text, now);
      if (sent === undefined) return;
      messageId = sent.messageId;
      unmarkedReports.set(errand.id, messageId);
    }
    if (marks.sent(errand.id, messageId, deps.errands)) unmarkedReports.delete(errand.id);
    else deps.onEvent?.("errand-report-unmarked", errand.id);
  };

  /** Post the idle card the errand holds, unless it is in Telegram already. */
  const ask = async (deps: ErrandFlushDeps, errand: Errand, now: number): Promise<void> => {
    const { registry } = deps;
    const cardId = errand.idle?.cardId;
    if (cardId === undefined) return;
    let message = unmarkedCards.get(cardId);
    if (message === undefined) {
      if (registry.get(cardId) === undefined) {
        registry.open({
          id: cardId,
          source: { kind: "telegram-escalation", sessionId: errand.id },
          kind: "question",
          question: { text: `Still working on the errand "${errand.name}"?`, options: CHOICES.map(({ id, label }) => ({ id, label })) },
          by: "keryx",
          where: "telegram",
        });
      }
      const sent = await send(deps, errand, "idle", renderIdleCard(errand), now, keyboard(cardId));
      if (sent === undefined) return;
      message = { chatId: deps.telegram.chatId, messageId: sent.messageId, threadId: sent.threadId, text: sent.text };
      unmarkedCards.set(cardId, message);
    }
    if (marks.card(errand.id, cardId, message, deps.errands)) unmarkedCards.delete(cardId);
  };

  /** Take the buttons of an answered or overtaken idle card away and say how it ended. */
  const close = async (deps: ErrandFlushDeps, errand: Errand, now: number): Promise<void> => {
    const { registry } = deps;
    const { idle } = errand;
    const message = idle?.message;
    if (idle === undefined || message === undefined || (closeAfter.get(idle.cardId)?.after ?? 0) > now) return;
    const overtaken = isEnded(errand) ? "the errand has ended" : Date.parse(errand.activityAt) > Date.parse(idle.at) ? "the errand went on" : undefined;
    registry.refresh();
    if (registry.get(idle.cardId)?.state === "open") {
      if (overtaken === undefined) return;
      registry.settle(idle.cardId, "withdrawn", { by: "keryx", where: "keryx", reason: overtaken });
    }
    const record = registry.get(idle.cardId);
    const closure = record === undefined ? undefined : registryClosure(record);
    if (record === undefined && overtaken === undefined) return;
    const words = record?.state === "answered" && closure !== undefined ? closure.label : `Closed: ${overtaken ?? closure?.closing ?? "no longer needed"}`;
    try {
      // No keyboard in the edit: the buttons go.
      await deps.bot.editMessageText({ chatId: message.chatId, messageId: message.messageId, text: `${message.text}\n<b>${escapeHtml(words)}</b>`, parseMode: "HTML" });
    } catch (error) {
      if (!isNotModified(error) && !(isBotApiError(error) && error.kind === "rejected")) {
        const times = (closeAfter.get(idle.cardId)?.times ?? 0) + 1;
        const wait = isBotApiError(error) && error.kind === "rate-limited" ? Math.max(1, error.retryAfterSec ?? 1) * 1000 : backoff(times);
        closeAfter.set(idle.cardId, { times, after: now + wait });
        return;
      }
    }
    closeAfter.delete(idle.cardId);
    marks.card(errand.id, idle.cardId, undefined, deps.errands);
  };

  return {
    async flush(deps) {
      const now = (deps.errands.now?.() ?? new Date()).getTime();
      const { errands, problems } = readErrands(deps.errands.dir, over);
      for (const problem of problems) {
        if (warned.has(problem)) continue;
        warned.add(problem);
        deps.onEvent?.("errand-unreadable", problem);
      }
      for (const errand of errands) {
        if (errand.report?.state === "sent" && errand.idle?.message === undefined) {
          over.add(errand.id);
          continue;
        }
        if (errand.report?.state === "pending") await report(deps, errand, now);
        if (errand.idle?.message !== undefined) await close(deps, errand, now);
        else if (isIdle(errand, now, ERRAND_IDLE_MS)) {
          const claimed = claimIdleCard(errand.id, ERRAND_IDLE_MS, deps.errands);
          if (claimed.ok) await ask(deps, claimed.value, now);
        } else if (errand.state === "active" && errand.idle !== undefined && Date.parse(errand.idle.at) >= Date.parse(errand.activityAt)) {
          // Claimed but not in Telegram: the post failed, or this process started after it. A card whose message was
          // closed has a settled record.
          deps.registry.refresh();
          if ((deps.registry.get(errand.idle.cardId)?.state ?? "open") === "open") await ask(deps, errand, now);
        }
      }
    },
  };
}
