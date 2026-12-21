import type { FlowCard } from "../platform/commands";
import { flowNeed, type FlowNeed } from "../flows/needsYouFlows";
import { reviewNeedsViewer, type ReviewSummary } from "../../../../src/review/review-entity";

/** The view a clause leads to. */
export type WaitTarget = "reviews" | "flows" | "sessions";

/**
 * What the app has loaded, per source. `null` is "not read, still reading or failed to read": that source is left out
 * of the line, never counted as zero.
 */
export interface WaitSources {
  flows: readonly FlowCard[] | null;
  reviews: readonly Pick<ReviewSummary, "state" | "publication" | "card" | "archived">[] | null;
  /** Sessions of this window that wait for an answer. */
  sessions: number | null;
}

export interface WaitClause {
  id: "reviews" | "flows-blocked" | "flows-next" | "sessions";
  target: WaitTarget;
  count: number;
  text: string;
}

/** The Flows filter a clause opens: its flows only ("" for a clause that is not about flows). */
export function flowNeedOfClause(clause: Pick<WaitClause, "id">): FlowNeed | "" {
  return clause.id === "flows-blocked" ? "blocked" : clause.id === "flows-next" ? "next" : "";
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** The clauses of the line, in a fixed order; a source with nothing waiting, or none loaded, adds none. */
export function whatWaitsClauses(sources: WaitSources): WaitClause[] {
  const clauses: WaitClause[] = [];
  const add = (id: WaitClause["id"], target: WaitTarget, count: number, text: string) => {
    if (count > 0) clauses.push({ id, target, count, text });
  };
  if (sources.reviews) {
    const n = sources.reviews.filter(reviewNeedsViewer).length;
    add("reviews", "reviews", n, `${n} ${plural(n, "review waits", "reviews wait")} for you`);
  }
  if (sources.flows) {
    const needs = sources.flows.map(flowNeed);
    const blocked = needs.filter(need => need === "blocked").length;
    const next = needs.filter(need => need === "next").length;
    add("flows-blocked", "flows", blocked, `${blocked} ${plural(blocked, "flow is", "flows are")} blocked`);
    add("flows-next", "flows", next, `${next} ${plural(next, "flow waits", "flows wait")} for your next step`);
  }
  if (sources.sessions !== null) {
    const n = sources.sessions;
    add("sessions", "sessions", n, `${n} ${plural(n, "session asks", "sessions ask")} you`);
  }
  return clauses;
}

/** The whole line as text, clauses joined with " · "; empty when nothing waits (the line is then not drawn). */
export function whatWaitsText(clauses: readonly WaitClause[]): string {
  return clauses.map(clause => clause.text).join(" · ");
}
