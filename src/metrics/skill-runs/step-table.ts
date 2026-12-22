// Turns and spend per step. A turn's cost is split evenly over its calls; a turn
// with no call is its own row, so the shares add up to the whole spend.

import type { TokenUsage, TraceTurn } from "./types";
import { TEXT_ONLY_STEP, verdictFor, type Verdict } from "./verdicts";

/** Price weights relative to one input token. Not money. */
export const WEIGHTS = { input: 1, cacheWrite: 1.25, cacheRead: 0.1, output: 5 } as const;

/** A turn whose usage is known: runs with any other kind are left out before this point. */
export type PricedTurn = TraceTurn & { readonly usage: TokenUsage };

export function turnCost(usage: TokenUsage): number {
  return (
    usage.input * WEIGHTS.input +
    usage.cacheWrite * WEIGHTS.cacheWrite +
    usage.cacheRead * WEIGHTS.cacheRead +
    usage.output * WEIGHTS.output
  );
}

export interface StepRow {
  readonly step: string;
  readonly verdict: Verdict;
  readonly turnsPerRun: number;
  /** Part of the whole spend, 0 to 1. */
  readonly share: number;
  readonly removableTurnsPerRun: number;
  /** Cost of carrying this step's results, per run. Part of the turns' cost, not added to it. */
  readonly resultCarryCostPerRun: number;
}

interface Sum {
  turns: number;
  cost: number;
  removable: number;
  carried: number;
}

/** The verdict all calls of a turn share, when a later turn could absorb it. */
function mergeable(turn: PricedTurn): Verdict | undefined {
  const [first, ...others] = turn.calls.map((call) => verdictFor(call.step));
  return first !== undefined && first !== "ai" && others.every((verdict) => verdict === first) ? first : undefined;
}

/**
 * Removable turns: in an unbroken chain of turns whose calls are all `code` (or
 * all `batch`), every turn after the first. An upper bound.
 */
export function buildStepTable(runs: ReadonlyArray<readonly PricedTurn[]>): { rows: StepRow[]; removableTurnsPerRun: number } {
  const sums = new Map<string, Sum>();
  const sumFor = (step: string): Sum => {
    let sum = sums.get(step);
    if (sum === undefined) {
      sum = { turns: 0, cost: 0, removable: 0, carried: 0 };
      sums.set(step, sum);
    }
    return sum;
  };
  let total = 0;
  let removable = 0;
  for (const run of runs) {
    let chain: Verdict | undefined;
    for (const turn of run) {
      const cost = turnCost(turn.usage);
      total += cost;
      const verdict = mergeable(turn);
      const merged = verdict !== undefined && verdict === chain;
      chain = verdict;
      if (merged) removable += 1;
      const calls = turn.calls.length > 0 ? turn.calls : [{ step: TEXT_ONLY_STEP, resultCarryCost: 0 }];
      for (const call of calls) {
        const sum = sumFor(call.step);
        sum.turns += 1 / calls.length;
        sum.cost += cost / calls.length;
        sum.carried += call.resultCarryCost;
        if (merged) sum.removable += 1 / calls.length;
      }
    }
  }
  const perRun = (value: number) => (runs.length === 0 ? 0 : value / runs.length);
  const rows = [...sums]
    .map(([step, sum]) => ({
      step,
      verdict: verdictFor(step),
      turnsPerRun: perRun(sum.turns),
      share: total === 0 ? 0 : sum.cost / total,
      removableTurnsPerRun: perRun(sum.removable),
      resultCarryCostPerRun: perRun(sum.carried),
    }))
    .sort((a, b) => b.share - a.share || a.step.localeCompare(b.step));
  return { rows, removableTurnsPerRun: perRun(removable) };
}
