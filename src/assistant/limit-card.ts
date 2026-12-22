// The cards of the daily spend limit and of an errand's own limit (assistant v2, AV-6.3; ADR-0006 §3): words, buttons, answers.
//
// The card is one record of the request registry (source `spend-limit`), opened by the assistant process. Telegram shows it
// (limit-guard.ts posts it, callbacks.ts takes the press) and so does Keryx Desktop (src/acp/assistant-limits.ts). An answer
// only settles the record, and the journal's first settle line wins, whichever process wrote it. What the answer does is
// done once, by the assistant process alone, when it reads the settled record (limit-guard.ts): two surfaces pressing at
// the same moment, or a restart in between, cannot make it happen twice.

import { randomBytes } from "node:crypto";
import { type ErrandCard, LIMIT_COUNTS, type KnownSpend, type LimitCard, type LimitCardKind, type UnknownSpend, usd } from "./limits";
import { lateAnswerNotice } from "./registry-closure";
import type { RequestRecord, RequestRegistry } from "./request-registry";

export const LIMIT_CHOICES = ["once", "raise", "stop", "resume", "finish", "cancel"] as const;
export type LimitChoice = (typeof LIMIT_CHOICES)[number];

interface ChoiceWords {
  /** The record's `reason`: how the choice travels in the journal, and what every surface closes the card with. */
  readonly done: string;
  /** What the owner is told at once. */
  readonly told: string;
  readonly described: string;
}
type CardWords = Readonly<Partial<Record<LimitChoice, ChoiceWords>>>;

const DAY_WORDS: CardWords = {
  once: { done: "allowed for one turn", told: "One turn may run.", described: "The next waiting message runs; the one after it asks again." },
  raise: { done: "raised for today", told: "Today's limit goes up.", described: "For today only. Tomorrow your daily limit holds again." },
  stop: {
    done: "stopped for today",
    told: "Stopped for today. Waiting messages stay in the queue.",
    described: "Nothing more runs until tomorrow, or until you resume or raise the limit. Waiting messages stay in the queue.",
  },
  resume: { done: "resumed", told: "Resumed. The daily limit still holds.", described: "Takes back Stop for today. At the limit you are asked again what to do." },
};

const ERRAND_WORDS: CardWords = {
  raise: { done: "raised", told: "The errand's limit goes up, and it goes on.", described: "The errand goes on, up to the higher limit. At that one you are asked again." },
  finish: { done: "finished", told: "The errand ends as done. Its report follows.", described: "The errand ends as done, and you get its report." },
  cancel: { done: "cancelled", told: "The errand is cancelled. Its report follows.", described: "The errand ends as cancelled, and you get its report." },
};

/** A Raise with no assistant chat to tell: the limit is higher, and nothing starts the work again. */
export const RAISED_ALONE = "It does not go on by itself: the assistant chat could not be told. Open it and ask it to go on with this errand.";
/** An errand that ended while errands are switched off: nothing sends reports then, and it is kept. */
export const REPORT_WAITS = "Its report comes once errands are switched on again (KERYX_ASSISTANT_ERRANDS=1).";

const ERRAND_CARD = "errand-limit-";
const wordsOf = (cardId: string): CardWords => (cardId.startsWith(ERRAND_CARD) ? ERRAND_WORDS : DAY_WORDS);

export const isLimitChoice = (value: unknown): value is LimitChoice => (LIMIT_CHOICES as readonly unknown[]).includes(value);
export const isLimitRecord = (record: Pick<RequestRecord, "source">): boolean => record.source.kind === "spend-limit";
export const describeLimitChoice = (id: string, cardId: string): string => (isLimitChoice(id) ? (wordsOf(cardId)[id]?.described ?? "") : "");

export function limitChoicesOf(card: Pick<LimitCard, "kind" | "raiseTo">): { readonly id: LimitChoice; readonly label: string }[] {
  if (card.kind === "stopped") return [{ id: "resume", label: "Resume" }];
  return [
    { id: "once", label: "Allow one turn" },
    ...(card.raiseTo === undefined ? [] : [{ id: "raise" as const, label: `Raise today's limit to ${usd(card.raiseTo)}` }]),
    { id: "stop", label: "Stop for today" },
  ];
}

/** What a settled card was answered with; undefined when it was closed without an answer. */
export function limitChoiceOf(record: RequestRecord): LimitChoice | undefined {
  const { reason } = record.history.at(-1) ?? {};
  return record.state === "answered" ? LIMIT_CHOICES.find((choice) => reason !== undefined && wordsOf(record.id)[choice]?.done === reason) : undefined;
}

/** The next limit offered: whole steps of `stepUsd` above the spend, with at least a fifth of one left to use. In whole cents, so that the button says what is written. */
export function nextLimit(stepUsd: number, spentUsd: number, limitUsd: number): number {
  const steps = Math.max(Math.ceil(spentUsd / stepUsd + 0.2), Math.floor(limitUsd / stepUsd + 1e-9) + 1);
  return Math.ceil(stepUsd * steps * 100 - 1e-6) / 100;
}

/** The card for where the spend stands. `waiting`: messages the queue holds. */
export function newLimitCard(kind: LimitCardKind, spend: KnownSpend | UnknownSpend, options: { readonly waiting: number; readonly now: number; readonly note?: string }): LimitCard {
  const waits = options.waiting === 0 ? "" : ` ${options.waiting} message${options.waiting === 1 ? " waits" : "s wait"} for your choice.`;
  const lines: string[] = [];
  if (kind === "stopped") {
    const n = options.waiting;
    lines.push(`You stopped the assistant for today. ${n === 1 ? "1 message waits" : `${n} messages wait`} until tomorrow. Resume takes the stop back; it does not lift the limit.`);
  } else if (spend.kind === "unknown") {
    lines.push(`Today's assistant spend is unknown${spend.limitUsd === undefined ? "" : `, so your limit of ${usd(spend.limitUsd)} cannot be checked`}.${waits}`, `Why: ${spend.why}.`);
  } else {
    lines.push(`The assistant's daily limit of ${usd(spend.limitUsd)} is reached: ${usd(spend.spentUsd)} spent today.${waits}`);
    if (spend.unpriced > 0) lines.push(`Not in that figure: ${spend.unpricedText}.`);
  }
  if (options.note !== undefined) lines.push(options.note);
  lines.push(LIMIT_COUNTS);
  return {
    id: `limit-${String(options.now).padStart(15, "0")}-${randomBytes(4).toString("hex")}`,
    day: spend.day,
    kind,
    text: lines.join("\n"),
    limitUsd: spend.limitUsd ?? 0,
    // A higher limit does not make an unknown spend known.
    ...(spend.kind !== "unknown" && kind === "over" ? { raiseTo: nextLimit(spend.dailyUsd, spend.spentUsd, spend.limitUsd) } : {}),
  };
}

export function openLimitRecord(registry: RequestRegistry, card: LimitCard): RequestRecord {
  return registry.open({
    id: card.id,
    source: { kind: "spend-limit", sessionId: "assistant" },
    kind: "question",
    question: { text: card.text, options: limitChoicesOf(card) },
    by: "keryx",
    where: "keryx",
  });
}

/** Opened by the assistant process for an errand paused at its limit. */
export function openErrandLimitRecord(registry: RequestRegistry, errandId: string, card: ErrandCard): RequestRecord {
  return registry.open({
    id: card.id,
    source: { kind: "spend-limit", sessionId: errandId },
    kind: "question",
    question: { text: card.text, options: errandChoicesOf(card) },
    by: "keryx",
    where: "keryx",
  });
}

export const errandChoicesOf = (card: Pick<ErrandCard, "raiseTo">): { readonly id: LimitChoice; readonly label: string }[] => [
  { id: "raise", label: `Raise its limit to ${usd(card.raiseTo)}` },
  { id: "finish", label: "Finish" },
  { id: "cancel", label: "Cancel" },
];

export interface LimitAnswerInput {
  readonly registry: RequestRegistry;
  readonly id: string;
  readonly choice: LimitChoice;
  readonly where: "telegram" | "desktop";
  /** Whether the assistant chat can hear of a Raise now. Left out where the answer comes from that chat's own view. */
  readonly chatTakesMessages?: () => boolean;
  /** False with errands switched off: the report of an errand that ends is then not sent. */
  readonly errandsOn?: boolean;
}

/** The owner answered the card on one surface. `message` is what they are told. */
export function answerLimitCard(input: LimitAnswerInput): { readonly ok: boolean; readonly message: string } {
  const { registry, id, choice, where } = input;
  registry.refresh();
  const record = registry.get(id);
  if (record === undefined || !isLimitRecord(record)) return { ok: false, message: "Unknown request." };
  if (record.state !== "open") return { ok: false, message: lateAnswerNotice(record) };
  const words = wordsOf(id)[choice];
  if (words === undefined || record.question?.options.some((option) => option.id === choice) !== true) return { ok: false, message: "That answer is not offered for this request." };
  const settled = registry.settle(id, "answered", { by: "owner", where, reason: words.done });
  if (!settled.ok) return { ok: false, message: lateAnswerNotice(registry.get(id) ?? record) };
  const alone = choice === "raise" && id.startsWith(ERRAND_CARD) && input.chatTakesMessages?.() === false;
  if (input.errandsOn === false && (choice === "finish" || choice === "cancel")) return { ok: true, message: `${choice === "finish" ? "The errand ends as done." : "The errand is cancelled."} ${REPORT_WAITS}` };
  return { ok: true, message: alone ? `The errand's limit goes up. ${RAISED_ALONE}` : words.told };
}
