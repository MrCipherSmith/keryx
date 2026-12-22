// The spend limit of one errand (assistant v2, AV-6.3; ADR-0006 §3): where an errand stands, which sends its limit stops,
// and what the assistant process does about it. Files and Telegram are limit-guard.ts's, which runs the watch on its poll;
// the errands are reached through `ErrandBook`.
//
//   under     one line at 80 %, and one when a call has no known price: each once in an errand's life, across restarts.
//   over      the errand is paused: nothing more is sent for it, and one card offers Raise, Finish or Cancel.
//   unknown   nothing is sent for it either, and one line says why. It is not paused and no card asks: a higher limit
//             does not make a spend known, and the work goes on by itself once the ledger reads again.
//
// The daily limit comes first. While it holds, an errand's card is not shown, since its Raise would start nothing: an
// errand that reaches its limit then is paused, the day's card names it, and its own card follows when the day goes on.
//
// The answer's effect is on the errand before the card is gone from the state, and doing it twice changes nothing, so a
// crash in between costs the owner nothing.

import { randomBytes } from "node:crypto";
import { type LimitChoice, limitChoiceOf, nextLimit, openErrandLimitRecord, RAISED_ALONE, REPORT_WAITS } from "./limit-card";
import { DEFAULT_WARN_AT, type ErrandCard, type ErrandLimitState, type LimitState, reached, type ToldOnce, usd } from "./limits";
import type { RequestRecord, RequestRegistry } from "./request-registry";

/** What the limit needs to know of an open errand. */
export interface LimitedErrand {
  readonly id: string;
  readonly name: string;
  readonly state: string;
  readonly limitUsd?: number | undefined;
  readonly paused?: { readonly reason: string } | undefined;
}

/** An errand's spend so far. `problem`: it cannot be known, and then the dollars say nothing. */
export interface ErrandSpendNow {
  readonly usd: number | null;
  readonly unpricedCalls: number;
  /** The unpriced calls in words. */
  readonly unpricedText: string;
  readonly problem?: string | undefined;
}

export type ErrandStanding =
  | { readonly kind: "off" }
  | { readonly kind: "under" | "over"; readonly limitUsd: number; readonly spentUsd: number; readonly unpriced: number; readonly unpricedText: string }
  | { readonly kind: "unknown"; readonly limitUsd: number; readonly why: string };

/** `spend` is read only for an errand that has a limit. */
export function errandStanding(errand: Pick<LimitedErrand, "limitUsd">, spend: () => ErrandSpendNow): ErrandStanding {
  const { limitUsd } = errand;
  if (limitUsd === undefined) return { kind: "off" };
  const { usd: spent, unpricedCalls, unpricedText, problem } = spend();
  if (problem !== undefined) return { kind: "unknown", limitUsd, why: problem };
  const spentUsd = spent ?? 0;
  return { kind: reached(spentUsd, limitUsd) ? "over" : "under", limitUsd, spentUsd, unpriced: unpricedCalls, unpricedText };
}

// ---- which sends and turns it stops ----

const called = (errand: Pick<LimitedErrand, "id" | "name">): string => `errand ${errand.id} "${errand.name}"`;
/** How the owner lets a stopped errand go on. The command works where no card is shown: Keryx Desktop without the assistant. */
const raiseWay = ({ id }: Pick<LimitedErrand, "id">): string => `The operator raises its limit on its card, or with \`keryx assistant errands limit ${id} <usd>\``;
const knowWay = ({ id }: Pick<LimitedErrand, "id">): string =>
  `It goes on by itself once that is repaired. Or finish it, or take its limit away with \`keryx assistant errands limit ${id} none\``;
const overWords = (limitUsd: number, spentUsd: number): string => `its limit of ${usd(limitUsd)} is reached (${usd(spentUsd)} spent)`;

/**
 * Why no more work may start for `errand` now, or undefined when it may. The spend is looked at as well as the pause: the
 * assistant process pauses on its next look, and nothing is sent until then either.
 */
export function errandStop(errand: LimitedErrand, spend: () => ErrandSpendNow): string | undefined {
  if (errand.state === "paused") return `${called(errand)} is paused${errand.paused === undefined ? "" : `: ${errand.paused.reason}`}. ${raiseWay(errand)}`;
  if (errand.state !== "active") return undefined;
  const standing = errandStanding(errand, spend);
  if (standing.kind === "over") return `${called(errand)}: ${overWords(standing.limitUsd, standing.spentUsd)}. ${raiseWay(errand)}`;
  if (standing.kind === "unknown") return `${called(errand)}: its spend is unknown, so its limit of ${usd(standing.limitUsd)} cannot be checked: ${standing.why}. ${knowWay(errand)}`;
  return undefined;
}

/** An errand with the sessions it sent to: `sentAt` holds when it took each one. */
export interface ErrandAtWork extends LimitedErrand {
  readonly links: { readonly sessions: readonly { readonly sessionId: string; readonly project: string; readonly sentAt: readonly string[] }[] };
}

export interface WorkCall {
  /** The errand the call names. */
  readonly named?: string | undefined;
  /** The errand the chat's turn is about. */
  readonly turnErrand?: string | undefined;
  /** The session the call goes to, when it says which. */
  readonly sessionId?: string | undefined;
  /** The project's folder, when the call goes to the session that project shows. */
  readonly project?: string | undefined;
}

/**
 * Why the limit of an errand stops this call. The errand it is for comes first: the one it names, else the one the turn is
 * about. Then where it goes, for whichever errand: a session a stopped errand was the last to send to is refused, or that
 * errand's session would work on under another name. A project named without its session may show that session, so such a
 * send is refused too. Both are told how to go elsewhere.
 */
export function stoppedByErrand(call: WorkCall, errands: readonly ErrandAtWork[], stop: (errand: ErrandAtWork) => string | undefined): string | undefined {
  const byId = (id: string | undefined): ErrandAtWork | undefined => (id === undefined ? undefined : errands.find((errand) => errand.id === id));
  const about = byId(call.named ?? call.turnErrand);
  const why = about === undefined ? undefined : stop(about);
  if (why !== undefined) return why;
  /** Session → the errand that sent to it last. */
  const last = new Map<string, { readonly errand: ErrandAtWork; readonly project: string; readonly at: number }>();
  for (const errand of errands) {
    for (const { sessionId, project, sentAt } of errand.links.sessions) {
      const at = Date.parse(sentAt.at(-1) ?? "");
      if (at >= (last.get(sessionId)?.at ?? -Infinity)) last.set(sessionId, { errand, project, at });
    }
  }
  if (call.sessionId !== undefined) {
    const owner = last.get(call.sessionId)?.errand;
    const stopped = owner === undefined ? undefined : stop(owner);
    return stopped === undefined ? undefined : `${stopped}. This session is that errand's: send other work to another session, or open a new one with \`newSession\``;
  }
  for (const { errand, project } of call.project === undefined ? [] : last.values()) {
    const stopped = project === call.project ? stop(errand) : undefined;
    if (stopped !== undefined) return `${stopped}. The session this project shows may be that errand's: name another with \`sessionId\`, or open a new one with \`newSession\``;
  }
  return undefined;
}

// ---- the assistant process ----

/** The errands, as the watch reads and changes them. A change that could not be written returns false. */
export interface ErrandBook {
  /** The active and paused errands that have a limit. */
  open(): readonly LimitedErrand[];
  spend(id: string): ErrandSpendNow;
  pause(id: string, reason: string): boolean;
  /** One write: the limit is at least `limitUsd`, and the errand is active again; then the chat is told. Done before, the limit does not change. */
  raise(id: string, limitUsd: number): "chat-told" | "chat-not-told" | "failed";
  /** Its limit is not checked any more: every errand paused at its limit is active again. False when one could not be written. */
  release(): boolean;
  end(id: string, how: "finish" | "cancel"): Promise<boolean>;
}

/** What the watch needs of limit-guard.ts, which owns the state file. */
export interface ErrandWatchHost {
  readonly registry: RequestRegistry;
  readonly state: () => LimitState;
  readonly save: (next: LimitState) => boolean;
  readonly now: () => number;
  readonly event: (kind: string, detail: string) => void;
  /** The report of an errand that ends is sent; not with errands switched off, where it waits. */
  readonly reports: boolean;
}

/** A line for the owner about one errand. */
export interface ErrandLine {
  readonly id: string;
  readonly mark: "warned" | "unpriced" | "unknown";
  readonly text: string;
}

export interface ErrandWatch {
  /** Take the answers to the errands' cards. */
  answers(): Promise<void>;
  /** Close every card: no errand's limit is checked any more. */
  close(reason: string): void;
  /** Pause every errand over its limit. Returns whether one was. */
  pauseDue(): boolean;
  /** The errands their limit has paused. */
  paused(): readonly LimitedErrand[];
  /** Bring the cards up to where the errands stand, and return the lines that hold now; the caller tells each once. `dayHolds`: the daily limit holds the work. */
  look(dayHolds: boolean, warnAt?: number): ErrandLine[];
}

/** The digest's line of an errand's limit: those at it, and those whose spend it cannot see in full. */
export function errandLimitRows(book: Pick<ErrandBook, "open" | "spend">): { readonly name: string; readonly words: string }[] {
  return book.open().flatMap((errand) => {
    const standing = errandStanding(errand, () => book.spend(errand.id));
    if (standing.kind === "off") return [];
    if (standing.kind === "unknown") return [{ name: errand.name, words: `(limit ${usd(standing.limitUsd)}) spend unknown` }];
    const over = standing.kind === "over";
    if (!over && standing.unpriced === 0) return [];
    return [{ name: errand.name, words: `${usd(standing.spentUsd)} of ${usd(standing.limitUsd)}${over ? ", at its limit" : ""}${standing.unpriced === 0 ? "" : `, plus ${standing.unpricedText}`}` }];
  });
}

const share = (part: number, whole: number): number => Math.floor((part / whole) * 100 + 1e-6);

export const errandWarningText = (errand: LimitedErrand, spentUsd: number, limitUsd: number): string =>
  `⚠️ The errand "${errand.name}" has spent ${usd(spentUsd)} of its ${usd(limitUsd)} (${share(spentUsd, limitUsd)} %). At its limit it is paused and you are asked.`;
export const errandUnpricedText = (errand: LimitedErrand, unpricedText: string, limitUsd: number): string =>
  `⚠️ Part of the spend of the errand "${errand.name}" has no known price: ${unpricedText}. Such calls are not counted in dollars, so its limit of ${usd(limitUsd)} does not see them. Work goes on.`;
export const errandUnknownText = (errand: LimitedErrand, why: string, limitUsd: number): string =>
  `⚠️ The spend of the errand "${errand.name}" is unknown, so its limit of ${usd(limitUsd)} cannot be checked and nothing more is sent for it: ${why}. ${knowWay(errand)}.`;

/** The most errands the day's card names: with every name at its longest it stays one Telegram message. */
const NAMED_MAX = 10;

/** The day's card says which errands reached their own limit too. */
export function alsoOverText(errands: readonly Pick<LimitedErrand, "name">[]): string | undefined {
  if (errands.length === 0) return undefined;
  const one = errands.length === 1;
  const more = errands.length - NAMED_MAX;
  const names = `${errands.slice(0, NAMED_MAX).map(({ name }) => `"${name}"`).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  return `${one ? "An errand" : `${errands.length} errands`} also reached ${one ? "its" : "their"} own limit and ${one ? "is" : "are"} paused: ${names}. You are asked about ${one ? "it" : "them"} once the day goes on.`;
}

function newErrandCard(errand: LimitedErrand, standing: Extract<ErrandStanding, { kind: "under" | "over" }>, now: number, note: string | undefined): ErrandCard {
  const lines = [
    `The errand "${errand.name}" is paused: ${overWords(standing.limitUsd, standing.spentUsd)}. Nothing more is sent for it until you choose; your other work goes on.`,
    ...(standing.unpriced > 0 ? [`Not in that figure: ${standing.unpricedText}.`] : []),
    ...(note === undefined ? [] : [note]),
    "Counted: its sessions' calls, and the chat's turns that sent for it or that its sessions started. A session already at work finishes its turn.",
  ];
  return { id: `errand-limit-${String(now).padStart(15, "0")}-${randomBytes(4).toString("hex")}`, text: lines.join("\n"), limitUsd: standing.limitUsd, raiseTo: nextLimit(standing.limitUsd, standing.spentUsd, standing.limitUsd) };
}

export function createErrandWatch(book: ErrandBook, host: ErrandWatchHost): ErrandWatch {
  const { registry, state, save, event } = host;
  /** What an errand's next card adds: why the last answer had no effect. */
  const notes = new Map<string, string>();
  /**
   * Cards whose answer took effect while the state could not be written: they are still in it, and must not act again. The
   * value is what `apply` returned.
   */
  const applied = new Map<string, { readonly last?: string }>();

  const entryOf = (id: string): ErrandLimitState => state().errands?.[id] ?? {};
  const put = (id: string, entry: ErrandLimitState | undefined, closing: LimitState["closing"] = state().closing): boolean => {
    const { errands: all = {}, closing: _closing, ...rest } = state();
    const { [id]: _old, ...others } = all;
    const errands = entry === undefined || Object.keys(entry).length === 0 ? others : { ...others, [id]: entry };
    return save({ ...rest, ...(Object.keys(errands).length === 0 ? {} : { errands }), ...(closing === undefined || closing.length === 0 ? {} : { closing }) });
  };
  /** The card is done with; one that is in Telegram is kept aside until its buttons are gone. `last`: a line it closes with. */
  const dropCard = (id: string, last?: string): boolean => {
    const { card, ...entry } = entryOf(id);
    const closing = state().closing;
    if (card?.message === undefined) return put(id, entry, closing);
    const { message } = card;
    return put(id, entry, [...(closing ?? []), { id: card.id, message: last === undefined ? message : { ...message, text: `${message.text}\n${last}` } }]);
  };
  const recordOf = (id: string, card: ErrandCard): RequestRecord => registry.get(card.id) ?? openErrandLimitRecord(registry, id, card);

  const withdraw = (id: string, reason: string): void => {
    const { card } = entryOf(id);
    if (card === undefined) return;
    recordOf(id, card);
    // One answered at this very moment stays, for the next look.
    if (registry.settle(card.id, "withdrawn", { by: "keryx", where: "keryx", reason }).ok) dropCard(id);
  };

  /** `last`: what the closed card must add to the answer. */
  const apply = async (id: string, card: ErrandCard, choice: LimitChoice | undefined): Promise<{ readonly last?: string }> => {
    const raised = choice === "raise" ? book.raise(id, card.raiseTo) : undefined;
    if (raised === "failed") notes.set(id, "The last Raise could not be written.");
    const ended = choice === "finish" || choice === "cancel" ? await book.end(id, choice) : undefined;
    if (ended === false) notes.set(id, `The last ${choice === "finish" ? "Finish" : "Cancel"} could not be written.`);
    if (choice !== undefined) event("errand-limit-answer", `${choice} ${id}`);
    if (raised === "chat-not-told") return { last: RAISED_ALONE };
    return ended === true && !host.reports ? { last: REPORT_WAITS } : {};
  };

  const pauseDue = (): boolean => {
    let any = false;
    for (const errand of book.open()) {
      if (errand.state !== "active") continue;
      const standing = errandStanding(errand, () => book.spend(errand.id));
      if (standing.kind === "over" && book.pause(errand.id, overWords(standing.limitUsd, standing.spentUsd))) any = true;
    }
    return any;
  };

  const ask = (errand: LimitedErrand, standing: Extract<ErrandStanding, { kind: "under" | "over" }>): void => {
    if (entryOf(errand.id).card !== undefined) return;
    const card = newErrandCard(errand, standing, host.now(), notes.get(errand.id));
    // In the state first: a card nobody wrote down could be answered and then have no effect.
    if (!put(errand.id, { ...entryOf(errand.id), card })) return;
    notes.delete(errand.id);
    openErrandLimitRecord(registry, errand.id, card);
    event("errand-limit-card", `${errand.id} ${card.id}`);
  };

  return {
    async answers() {
      registry.refresh();
      for (const [id, { card }] of Object.entries(state().errands ?? {})) {
        if (card === undefined) continue;
        const record = recordOf(id, card);
        if (record.state === "open") continue;
        const done = applied.get(card.id) ?? (await apply(id, card, limitChoiceOf(record)));
        applied.set(card.id, done);
        if (dropCard(id, done.last)) applied.delete(card.id);
      }
    },
    close(reason) {
      for (const id of Object.keys(state().errands ?? {})) withdraw(id, reason);
    },
    pauseDue,
    paused: () => book.open().filter((errand) => errand.state === "paused"),
    look(dayHolds, warnAt = DEFAULT_WARN_AT) {
      const open = book.open();
      const lines: ErrandLine[] = [];
      for (const [id, entry] of Object.entries(state().errands ?? {})) {
        if (open.some((errand) => errand.id === id)) continue;
        // It ended, has no limit any more, or cannot be read. What it was told goes with it once no card is left.
        withdraw(id, "the errand ended, or has no limit now");
        if (entry.card === undefined) put(id, undefined);
      }
      for (const errand of open) {
        const { id } = errand;
        const standing = errandStanding(errand, () => book.spend(id));
        if (standing.kind === "off") continue;
        if (standing.kind === "unknown") {
          lines.push({ id, mark: "unknown", text: errandUnknownText(errand, standing.why, standing.limitUsd) });
          continue;
        }
        if (standing.unpriced > 0) lines.push({ id, mark: "unpriced", text: errandUnpricedText(errand, standing.unpricedText, standing.limitUsd) });
        if (errand.state === "paused") {
          if (dayHolds) withdraw(id, "the daily limit is reached; you are asked again once the day goes on");
          else {
            // The owner set another limit that is reached too: the card's figures are of the old one.
            if (entryOf(id).card?.limitUsd !== standing.limitUsd) withdraw(id, "its limit was changed");
            ask(errand, standing);
          }
          continue;
        }
        withdraw(id, "the errand goes on");
        // One at its limit is paused by now, and its card says so: no warning beside it.
        if (reached(standing.spentUsd, standing.limitUsd * warnAt)) lines.push({ id, mark: "warned", text: errandWarningText(errand, standing.spentUsd, standing.limitUsd) });
      }
      return lines;
    },
  };
}

/** Where `tellOnce` of limit-guard.ts keeps what an errand's line was told. */
export function toldOf(state: LimitState, id: string, mark: ErrandLine["mark"]): ToldOnce | undefined {
  return state.errands?.[id]?.[mark];
}
export function withTold(state: LimitState, id: string, mark: ErrandLine["mark"], told: ToldOnce): LimitState {
  return { ...state, errands: { ...state.errands, [id]: { ...state.errands?.[id], [mark]: told } } };
}
