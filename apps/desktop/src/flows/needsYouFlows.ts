import type { FlowCard } from "../platform/commands";
import { byUpdatedDesc, criteriaCountOf, stateActions } from "./model";

/** Why a flow waits for the user: it is blocked, or the one step keryx cannot take for it is the user's (a primary state action). */
export type FlowNeed = "blocked" | "next";

/**
 * What a flow waits on the user for, or null. A done flow and one that could not be read wait for nothing; a blocked
 * flow waits for an unblock; any other flow waits when `stateActions` marks one of its buttons primary (freeze or start).
 */
export function flowNeed(card: FlowCard): FlowNeed | null {
  if (card.error || card.status === "done" || card.status === "closed") return null;
  if (card.blocked || card.status === "blocked") return "blocked";
  return stateActions(card, criteriaCountOf(card)).some(action => action.primary) ? "next" : null;
}

export interface NeedsYouFlow {
  card: FlowCard;
  need: FlowNeed;
  /** The one-line reason, in plain words. */
  reason: string;
}

const REASON: Record<FlowNeed, (card: FlowCard) => string> = {
  blocked: () => "Blocked: unblock it to continue",
  next: card => (card.status === "ready" ? "Ready: start it" : "Criteria written: freeze them"),
};

/** The flows that need the user, blocked ones first, each group newest first. */
export function needsYouFlows(cards: readonly FlowCard[]): NeedsYouFlow[] {
  const out: NeedsYouFlow[] = [];
  for (const card of cards) {
    const need = flowNeed(card);
    if (need) out.push({ card, need, reason: REASON[need](card) });
  }
  return out.sort((a, b) => Number(b.need === "blocked") - Number(a.need === "blocked") || byUpdatedDesc(a.card, b.card));
}
