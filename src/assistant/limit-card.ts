// The card of the daily spend limit (assistant v2, AV-6.3; ADR-0006 §3): its words, its buttons and its answer.
//
// The card is one record of the request registry (source `spend-limit`), opened by the assistant process. Telegram shows it
// (limit-guard.ts posts it, callbacks.ts takes the press) and so does Keryx Desktop (src/acp/assistant-limits.ts). An answer
// only settles the record, and the journal's first settle line wins, whichever process wrote it. What the answer does is
// done once, by the assistant process alone, when it reads the settled record (limit-guard.ts): two surfaces pressing at
// the same moment, or a restart in between, cannot make it happen twice.

import { randomBytes } from "node:crypto";
import { LIMIT_COUNTS, type KnownSpend, type LimitCard, type LimitCardKind, type UnknownSpend, usd } from "./limits";
import { lateAnswerNotice } from "./registry-closure";
import type { RequestRecord, RequestRegistry } from "./request-registry";

export const LIMIT_CHOICES = ["once", "raise", "stop", "goon"] as const;
export type LimitChoice = (typeof LIMIT_CHOICES)[number];

/** The record's `reason` for each answer: how the choice travels in the journal, and what every surface closes the card with. */
const DONE: Readonly<Record<LimitChoice, string>> = { once: "allowed for one turn", raise: "raised for today", stop: "stopped for today", goon: "noted" };

const TOLD: Readonly<Record<LimitChoice, string>> = {
  once: "One turn may run.",
  raise: "Today's limit goes up.",
  stop: "Stopped for today. Waiting messages stay in the queue.",
  goon: "Noted.",
};

const DESCRIBED: Readonly<Record<LimitChoice, string>> = {
  once: "The next waiting message runs; the one after it asks again.",
  raise: "For today only. Tomorrow your daily limit holds again.",
  stop: "Nothing more runs until tomorrow, or until you raise the limit. Waiting messages stay in the queue.",
  goon: "The assistant goes on. These calls stay out of the dollar limit.",
};

export const isLimitChoice = (value: unknown): value is LimitChoice => (LIMIT_CHOICES as readonly unknown[]).includes(value);
export const isLimitRecord = (record: Pick<RequestRecord, "source">): boolean => record.source.kind === "spend-limit";
export const describeLimitChoice = (id: string): string => (isLimitChoice(id) ? DESCRIBED[id] : "");

export function limitChoicesOf(card: Pick<LimitCard, "kind" | "raiseTo">): { readonly id: LimitChoice; readonly label: string }[] {
  if (card.kind === "unpriced") {
    return [
      { id: "stop", label: "Stop for today" },
      { id: "goon", label: "Go on" },
    ];
  }
  return [
    { id: "once", label: "Allow one turn" },
    ...(card.raiseTo === undefined ? [] : [{ id: "raise" as const, label: `Raise today's limit to ${usd(card.raiseTo)}` }]),
    { id: "stop", label: "Stop for today" },
  ];
}

/** What a settled card was answered with; undefined when it was closed without an answer. */
export function limitChoiceOf(record: RequestRecord): LimitChoice | undefined {
  const { reason } = record.history.at(-1) ?? {};
  return record.state === "answered" ? LIMIT_CHOICES.find((choice) => DONE[choice] === reason) : undefined;
}

/** The next limit offered: whole daily limits above the spend, with at least a fifth of one left to use. */
const raisedLimit = ({ dailyUsd, spentUsd, limitUsd }: KnownSpend): number => {
  const steps = Math.max(Math.ceil(spentUsd / dailyUsd + 0.2), Math.floor(limitUsd / dailyUsd + 1e-9) + 1);
  return Number((dailyUsd * steps).toFixed(6));
};

const unpricedCalls = (n: number): string => `${n} model call${n === 1 ? "" : "s"} today ${n === 1 ? "has" : "have"} no known price`;

/** The card for where the spend stands. `waiting`: messages the queue holds. */
export function newLimitCard(kind: LimitCardKind, spend: KnownSpend | UnknownSpend, options: { readonly waiting: number; readonly now: number; readonly note?: string }): LimitCard {
  const waits = options.waiting === 0 ? "" : ` ${options.waiting} message${options.waiting === 1 ? " waits" : "s wait"} for your choice.`;
  const lines: string[] = [];
  if (spend.kind === "unknown") {
    lines.push(`Today's assistant spend is unknown${spend.limitUsd === undefined ? "" : `, so your limit of ${usd(spend.limitUsd)} cannot be checked`}.${waits}`, `Why: ${spend.why}.`);
  } else if (kind === "unpriced") {
    lines.push(`Part of today's assistant spend is unknown: ${unpricedCalls(spend.unpriced)}. They are not in the ${usd(spend.spentUsd)} counted against your limit of ${usd(spend.limitUsd)}.`);
  } else {
    lines.push(`The assistant's daily limit of ${usd(spend.limitUsd)} is reached: ${usd(spend.spentUsd)} spent today.${waits}`);
    if (spend.unpriced > 0) lines.push(`${unpricedCalls(spend.unpriced)} and ${spend.unpriced === 1 ? "is" : "are"} not in that figure.`);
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
    ...(spend.kind !== "unknown" && kind === "over" ? { raiseTo: raisedLimit(spend) } : {}),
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

/** The owner answered the card on one surface. `message` is what they are told. */
export function answerLimitCard(input: { readonly registry: RequestRegistry; readonly id: string; readonly choice: LimitChoice; readonly where: "telegram" | "desktop" }): { readonly ok: boolean; readonly message: string } {
  const { registry, id, choice, where } = input;
  registry.refresh();
  const record = registry.get(id);
  if (record === undefined || !isLimitRecord(record)) return { ok: false, message: "Unknown request." };
  if (record.state !== "open") return { ok: false, message: lateAnswerNotice(record) };
  if (record.question?.options.some((option) => option.id === choice) !== true) return { ok: false, message: "That answer is not offered for this request." };
  const settled = registry.settle(id, "answered", { by: "owner", where, reason: DONE[choice] });
  return settled.ok ? { ok: true, message: TOLD[choice] } : { ok: false, message: lateAnswerNotice(registry.get(id) ?? record) };
}
