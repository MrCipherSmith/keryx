// What the assistant process does about the daily limit (assistant v2, AV-6.3; ADR-0006 §3). One per process, and the only
// writer of `limits-state.json`:
//
//   check()   the service's queue asks before it sends the next turn. At the limit, or with the spend unknown, the turn
//             stays queued and one card asks the owner.
//   tick()    once per poll: takes the owner's answer from the registry, warns once a day at 80 % and once a
//             day of calls without a price, and keeps the card's Telegram message in step. The errands' own limits are
//             looked after in the same place (errand-limit.ts): this is the one writer of the state, and the one that
//             knows whether the day's limit holds, which decides whose card the owner sees.
//
// The answer's effect is recorded before it is used. "Allow one turn" becomes `allow` in the state in the same write that
// takes the card away, and `allow` is gone from the file before the turn is sent. A crash at any point can cost the owner
// that one turn (the card then asks again), but can never run two. A state that cannot be written holds the queue.

import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { escapeHtml, isNotModified } from "../remote/format-html";
import { type InlineKeyboard, isBotApiError } from "../remote/types";
import { callbackData } from "./escalation";
import { alsoOverText, createErrandWatch, type ErrandBook, toldOf, withTold } from "./errand-limit";
import { errandChoicesOf, type LimitChoice, limitChoiceOf, limitChoicesOf, newLimitCard, openLimitRecord } from "./limit-card";
import {
  type KnownSpend,
  LIMIT_COUNTS,
  type LimitCard,
  type LimitCardMessage,
  type LimitCardKind,
  type LimitDeps,
  type LimitState,
  type LimitVerdict,
  limitsOn,
  limitVerdict,
  loadLimits,
  reachesWarning,
  readLimitState,
  stopHolds,
  type ToldOnce,
  type UnknownSpend,
  usd,
} from "./limits";
import { raiseToday } from "./limits-write";
import { assistantLimitsStatePath, ensureAssistantDir } from "./paths";
import { registryClosure } from "./registry-closure";
import type { RequestRecord, RequestRegistry } from "./request-registry";
import { localDay } from "./spend-ledger";
import { sendToAssistantTopic, type TopicContext } from "./telegram-topic";

/** How often the spend is read for the warning when nothing asks: a busy day's ledger is not read on every poll. */
const WATCH_MS = 15_000;
const RETRY_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;
/** Failed closing edits before a card's buttons are left as they are (a press is then still refused). */
const MAX_CLOSE_ATTEMPTS = 5;

export type LimitPass =
  /** `unlimited`: no limit is set, and the turn goes as if there were no guard. */
  | { readonly go: true; readonly how: "unlimited" | "under" }
  /** The one turn the owner allowed. `undo`: it was not taken after all and goes back to the queue. */
  | { readonly go: true; readonly how: "allowed"; readonly undo: () => void }
  | { readonly go: false };

export interface LimitGate {
  /** `waiting`: how many turns are in the queue, the next one included. */
  check(waiting: number): LimitPass;
  /** Calls back when the owner answered the card. Returns how to stop listening. */
  onAnswer(listener: () => void): () => void;
}

export interface LimitTick {
  /** Telegram, when it can be reached now. */
  readonly telegram?: TopicContext | undefined;
  /** Shows a line in the attached Keryx Desktops; false when none is attached. */
  readonly notice?: ((text: string) => boolean) | undefined;
}

export interface LimitGuard extends LimitGate {
  tick(on: LimitTick): Promise<void>;
  dispose(): void;
}

export interface LimitGuardOptions extends LimitDeps {
  readonly registry: RequestRegistry;
  /** The errands, for their own limits. */
  readonly errands?: ErrandBook | undefined;
  /** Errands are switched on; off, only an answer the owner already gave is taken, and the cards are closed. Default true. */
  readonly errandsOn?: boolean;
  readonly onEvent?: ((kind: string, detail: string) => void) | undefined;
}

const HOLD: LimitPass = { go: false };
const NO_ERRANDS: ErrandBook = {
  open: () => [],
  spend: () => ({ usd: null, unpricedCalls: 0, unpricedText: "" }),
  pause: () => false,
  raise: () => "failed",
  release: () => true,
  end: () => Promise.resolve(false),
};
const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** How long to wait after a failed call: what Telegram asked for, else longer each time. */
function waitMs(error: unknown, attempt: number): number {
  const wait = isBotApiError(error) && error.kind === "rate-limited" ? Math.max(1, error.retryAfterSec ?? 1) * 1000 : RETRY_MS * 2 ** (attempt - 1);
  return Math.min(wait, RETRY_MAX_MS);
}

export function warningText(spend: KnownSpend): string {
  const share = Math.floor((spend.spentUsd / spend.limitUsd) * 100 + 1e-6);
  return `⚠️ The assistant has spent ${usd(spend.spentUsd)} of today's ${usd(spend.limitUsd)} (${share} %). ${LIMIT_COUNTS}`;
}

/** The first call of the day without a price: what the limit does not see. It asks for nothing and holds nothing. */
export function unpricedText(spend: KnownSpend): string {
  return `⚠️ Part of today's assistant spend has no known price: ${spend.unpricedText}. Such calls are not counted in dollars, so your daily limit of ${usd(spend.limitUsd)} does not see them. Work goes on.`;
}

export function createLimitGuard(options: LimitGuardOptions): LimitGuard {
  const { dir, registry } = options;
  const now = options.now ?? (() => new Date());
  const time = (): number => now().getTime();
  const event = options.onEvent ?? (() => undefined);
  let state = readLimitState(dir);
  /** What the next card adds: why the last answer had no effect. */
  let note: string | undefined;
  let watchedAt = -Infinity;
  let sendAfter = 0;
  let sendFailures = 0;
  const closeFailures = new Map<string, { readonly attempts: number; readonly after: number }>();

  /** False, with nothing changed in memory either, when the file could not be written. */
  const save = (next: LimitState): boolean => {
    try {
      ensureAssistantDir(dir);
      writeOwnerOnlyFileAtomic(assistantLimitsStatePath(dir), `${JSON.stringify(next)}\n`);
    } catch (error) {
      event("limit-state-write-failed", messageOf(error));
      return false;
    }
    state = next;
    return true;
  };

  const watch = createErrandWatch(options.errands ?? NO_ERRANDS, { registry, state: () => state, save, now: time, event, reports: options.errandsOn !== false });
  /** Read once, as every switch is. */
  const checking = limitsOn(options.env ?? process.env);
  /** Why no errand's limit is checked by this process; undefined when they are. */
  const errandsOff = !checking ? "spend limits are off now" : options.errands === undefined || options.errandsOn === false ? "errands are off now" : undefined;
  /** No errand is left paused at a limit nobody checks. */
  let released = errandsOff === undefined;

  /** The state without its card; one that is in Telegram is kept aside until its buttons are gone. */
  const withoutCard = ({ card, ...rest }: LimitState): LimitState =>
    card?.message === undefined ? rest : { ...rest, closing: [...(rest.closing ?? []), { id: card.id, message: card.message }] };

  /** The card's record. One a crash kept from being opened is opened now: the card is in the state before the journal. */
  const recordOf = (card: LimitCard): RequestRecord => registry.get(card.id) ?? openLimitRecord(registry, card);

  /** Take the answer of a settled card, once: the write that records its effect also takes the card away. */
  const applyAnswer = (): void => {
    const { card } = state;
    if (card === undefined) return;
    registry.refresh();
    const record = recordOf(card);
    if (record.state === "open") return;
    const choice = limitChoiceOf(record);
    const rest = withoutCard(state);
    const { day } = card;
    if (choice === "raise" && card.raiseTo !== undefined) {
      const raised = raiseToday(day, card.raiseTo, dir);
      if (!raised.ok) {
        note = `Today's limit was not raised: ${raised.detail}.`;
        event("limit-raise-failed", raised.detail);
      }
      save(rest);
    } else if (choice === "once") save({ ...rest, allow: { id: card.id, day } });
    else if (choice === "stop") save({ ...rest, stopped: { day, limitUsd: card.limitUsd } });
    else if (choice === "resume") {
      const { stopped: _stopped, ...resumed } = rest;
      save(resumed);
    }
    else save(rest);
    if (choice !== undefined) event("limit-answer", `${choice} ${card.id}`);
  };

  /** Close the card without an answer. One answered at this very moment stays, for the next look. */
  const withdraw = (reason: string): void => {
    const { card } = state;
    if (card === undefined) return;
    recordOf(card);
    if (registry.settle(card.id, "withdrawn", { by: "keryx", where: "keryx", reason }).ok) save(withoutCard(state));
  };

  const raise = (kind: LimitCardKind, spend: KnownSpend | UnknownSpend, waiting: number): void => {
    if (state.card !== undefined && state.card.kind !== kind) withdraw("where the assistant's spend stands has changed");
    if (state.card !== undefined) return;
    let also: string | undefined;
    if (errandsOff === undefined && kind !== "stopped") {
      // Both limits reached at once are one card: an errand's own follows when the day goes on.
      watch.pauseDue();
      also = alsoOverText(watch.paused());
    }
    const notes = [note, also].filter((line) => line !== undefined);
    const card = newLimitCard(kind, spend, { waiting, now: time(), ...(notes.length === 0 ? {} : { note: notes.join("\n") }) });
    // In the state first: a card nobody wrote down could be answered and then have no effect.
    if (!save({ ...state, card })) return;
    note = undefined;
    openLimitRecord(registry, card);
    event("limit-card", `${kind} ${card.id}`);
  };

  /** Where the spend stands, after the card was brought up to it: an answer taken, a card of another day or a raise closed. */
  const look = (): LimitVerdict => {
    applyAnswer();
    if (state.card !== undefined && state.card.day !== localDay(now())) withdraw("the day is over");
    const spend = limitVerdict({ ...options, now });
    if (spend.kind === "off") {
      // Nothing of a limit that is gone stays behind. With none ever set nothing is written.
      withdraw("no daily limit is set");
      if (state.allow !== undefined || state.stopped !== undefined) {
        const { allow: _allow, stopped: _stopped, ...rest } = state;
        save(rest);
      }
    } else if (spend.kind === "under" && state.card !== undefined && !(state.card.kind === "stopped" && stopHolds(state, spend))) withdraw("the assistant is under its limit again");
    return spend;
  };

  const dueWarnings = (spend: KnownSpend): { readonly mark: "warned" | "unpriced"; readonly text: string }[] => [
    ...(spend.unpriced > 0 ? [{ mark: "unpriced" as const, text: unpricedText(spend) }] : []),
    ...(reachesWarning(spend) ? [{ mark: "warned" as const, text: warningText(spend) }] : []),
  ];

  const check = (waiting: number): LimitPass => {
    const spend = look();
    if (spend.kind === "off") return { go: true, how: "unlimited" };
    // The next poll warns, not one up to WATCH_MS later: the owner hears of the warning before the limit.
    if (spend.kind !== "unknown" && dueWarnings(spend).some(({ mark }) => state[mark]?.day !== spend.day)) watchedAt = -Infinity;
    if (stopHolds(state, spend)) {
      // Said once, with the way back: a stop pressed by mistake would else hold every later message without a word.
      raise("stopped", spend, waiting);
      return HOLD;
    }
    const { allow, ...rest } = state;
    if (spend.kind === "under") {
      // Kept, an allowance nobody needed would let a second turn through later today.
      if (allow !== undefined && !save(rest)) return HOLD;
      return { go: true, how: "under" };
    }
    if (allow?.day === spend.day) {
      if (!save(rest)) return HOLD;
      return { go: true, how: "allowed", undo: () => void save({ ...state, allow }) };
    }
    raise(spend.kind, spend, waiting);
    return HOLD;
  };

  // ---- Telegram ----

  const keyboard = (cardId: string, choices: readonly { readonly id: LimitChoice; readonly label: string }[]): InlineKeyboard =>
    choices.map(({ id, label }) => [{ text: label, callback_data: callbackData(id, cardId) }]);

  /** One message to the general topic. False: not now, tried again later. A refusal is final: no retry mends it. */
  const post = async (telegram: TopicContext, message: Parameters<typeof sendToAssistantTopic>[1]): Promise<{ readonly messageId?: number } | false> => {
    try {
      const { messageId } = await sendToAssistantTopic(telegram, message);
      sendFailures = 0;
      return { messageId };
    } catch (error) {
      event("limit-message-failed", messageOf(error));
      if (isBotApiError(error) && error.kind === "rejected") return {};
      sendFailures += 1;
      sendAfter = time() + waitMs(error, sendFailures);
      return false;
    }
  };

  /** `keep`: the state with the card's message in it; undefined when the card is no longer there. */
  const postCard = async (telegram: TopicContext, card: Pick<LimitCard, "id" | "text" | "message">, choices: Parameters<typeof keyboard>[1], keep: (message: LimitCardMessage) => LimitState | undefined): Promise<void> => {
    if (card.message !== undefined || sendAfter > time()) return;
    const text = `💰 ${escapeHtml(card.text)}`;
    const sent = await post(telegram, { text, parseMode: "HTML", inlineKeyboard: keyboard(card.id, choices) });
    if (sent === false) return;
    const message = { chatId: telegram.telegram.chatId, messageId: sent.messageId ?? 0, text };
    // The card may have been answered or replaced while the message was on its way.
    save(keep(message) ?? { ...state, closing: [...(state.closing ?? []), { id: card.id, message }] });
  };

  const postCards = async (telegram: TopicContext): Promise<void> => {
    const { card } = state;
    if (card !== undefined) await postCard(telegram, card, limitChoicesOf(card), (message) => (state.card?.id === card.id ? { ...state, card: { ...card, message } } : undefined));
    for (const [id, { card: asked }] of Object.entries(state.errands ?? {})) {
      if (asked === undefined) continue;
      await postCard(telegram, asked, errandChoicesOf(asked), (message) => {
        const entry = state.errands?.[id];
        return entry?.card?.id === asked.id ? { ...state, errands: { ...state.errands, [id]: { ...entry, card: { ...asked, message } } } } : undefined;
      });
    }
  };

  const closingLine = (id: string): string => {
    const record = registry.get(id);
    const closure = record === undefined ? undefined : registryClosure(record);
    if (closure === undefined) return "Closed";
    return record?.state === "withdrawn" ? `${closure.label}: ${closure.closing}` : closure.label;
  };

  const closeCards = async (telegram: TopicContext): Promise<void> => {
    for (const { id, message } of state.closing ?? []) {
      const failed = closeFailures.get(id);
      if (failed !== undefined && failed.after > time()) continue;
      try {
        // No keyboard in the edit: the buttons go. Message 0 is one Telegram refused to post.
        if (message.messageId !== 0) {
          await telegram.bot.editMessageText({ chatId: message.chatId, messageId: message.messageId, text: `${message.text}\n<b>${escapeHtml(closingLine(id))}</b>`, parseMode: "HTML" });
        }
      } catch (error) {
        const attempts = (failed?.attempts ?? 0) + 1;
        if (!isNotModified(error) && !(isBotApiError(error) && error.kind === "rejected") && attempts < MAX_CLOSE_ATTEMPTS) {
          closeFailures.set(id, { attempts, after: time() + waitMs(error, attempts) });
          continue;
        }
      }
      closeFailures.delete(id);
      const { closing = [], ...rest } = state;
      const left = closing.filter((entry) => entry.id !== id);
      save(left.length === 0 ? rest : { ...rest, closing: left });
    }
  };

  /**
   * A line told once: `last` is what was told of it, and `mark` the state with another. It is marked before the line goes out, so neither a restart nor a crash sends a second
   * one; only a send Telegram did not take is tried again. It waits for a surface that can show it.
   */
  const tellOnce = async (before: ToldOnce, mark: (told: ToldOnce) => LimitState, text: string, on: LimitTick): Promise<void> => {
    if (before.telegram !== undefined) return;
    let told = before;
    if (before.app === undefined && on.notice !== undefined && save(mark({ ...before, app: true }))) {
      if (on.notice(text)) told = { ...before, app: true };
      else save(mark(before));
    }
    if (on.telegram === undefined || sendAfter > time()) return;
    if (!save(mark({ ...told, telegram: "sending" }))) return;
    const sent = await post(on.telegram, { text: escapeHtml(text), parseMode: "HTML" });
    save(mark(sent === false ? told : { ...told, telegram: "done" }));
  };

  /** Once per poll interval, after the day: an errand's card is not shown while the day's limit holds. */
  const lookAtErrands = async (day: LimitVerdict, on: LimitTick): Promise<void> => {
    if (errandsOff !== undefined) return;
    const stopped = day.kind !== "off" && stopHolds(state, day);
    const reachedNow = watch.pauseDue();
    // Nothing may be waiting in the queue, and then no card says yet that the day's limit is reached.
    if (reachedNow && !stopped && (day.kind === "over" || day.kind === "unknown")) raise(day.kind, day, 0);
    const limits = loadLimits(dir);
    const lines = watch.look(stopped || day.kind === "over" || day.kind === "unknown", limits.kind === "ok" ? limits.limits.warnAt : undefined);
    for (const { id, mark, text } of lines) await tellOnce(toldOf(state, id, mark) ?? { day: localDay(now()) }, (told) => withTold(state, id, mark, told), text, on);
  };

  const listeners = new Set<() => void>();
  const unsubscribe = registry.subscribe(({ type, record }) => {
    if (type !== "settled" || record.state !== "answered" || record.id !== state.card?.id) return;
    for (const listener of listeners) listener();
  });

  return {
    check,
    onAnswer(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async tick(on) {
      applyAnswer();
      await watch.answers();
      if (errandsOff !== undefined) watch.close(errandsOff);
      if (!released) released = options.errands?.release() ?? true;
      const at = time();
      if (at - watchedAt >= WATCH_MS || at < watchedAt) {
        watchedAt = at;
        const spend = look();
        if (spend.kind === "under" || spend.kind === "over") {
          for (const { mark, text } of dueWarnings(spend)) {
            const last = state[mark];
            await tellOnce(last?.day === spend.day ? last : { day: spend.day }, (told) => ({ ...state, [mark]: told }), text, on);
          }
        }
        await lookAtErrands(spend, on);
      }
      if (on.telegram === undefined) return;
      await postCards(on.telegram);
      await closeCards(on.telegram);
    },
    dispose: unsubscribe,
  };
}
