// What the turns of a transcript cost, from the facts a reader reports. Host
// independent: one table of weights prices everything, carried results included.

import type { TokenUsage, TraceCall, TraceTurn } from "./types";

/** Price weights relative to one input token. Not money. `cacheWrite` is the 5-minute lifetime. */
export const WEIGHTS = { input: 1, cacheWrite: 1.25, cacheWrite1h: 2, cacheRead: 0.1, output: 5 } as const;

/** A context below this share of the previous turn's is a compaction. */
const COMPACTION_RATIO = 0.6;

export function contextOf(usage: TokenUsage | undefined): number {
  return usage === undefined ? 0 : usage.input + usage.cacheWrite + usage.cacheRead;
}

export function writeCost(usage: TokenUsage): number {
  return (usage.cacheWrite - usage.cacheWrite1h) * WEIGHTS.cacheWrite + usage.cacheWrite1h * WEIGHTS.cacheWrite1h;
}

export function turnCost(usage: TokenUsage): number {
  return (
    usage.input * WEIGHTS.input +
    writeCost(usage) +
    usage.cacheRead * WEIGHTS.cacheRead +
    usage.output * WEIGHTS.output
  );
}

export interface PricedCall extends TraceCall {
  /** What carrying the result cost, in input-token equivalents, until the session end or a compaction. */
  readonly resultCarryCost: number;
}

export interface CarriedTurn extends TraceTurn {
  /** The context dropped sharply before this turn: earlier results are no longer carried. */
  readonly compacted: boolean;
  readonly calls: readonly PricedCall[];
}

function compactions(turns: readonly TraceTurn[]): boolean[] {
  let previous: number | undefined;
  return turns.map(({ usage }) => {
    if (usage === undefined) return false;
    const context = contextOf(usage);
    const dropped = previous !== undefined && context < COMPACTION_RATIO * previous;
    previous = context;
    return dropped;
  });
}

/** A result is written into the cache by the turn after its call, at that turn's write price. */
function writeWeight(writer: TraceTurn | undefined): number {
  const usage = writer?.usage;
  return usage === undefined || usage.cacheWrite === 0 ? WEIGHTS.cacheWrite : writeCost(usage) / usage.cacheWrite;
}

/** Adds to each call of a whole transcript what carrying its result cost. */
export function carryCosts(turns: readonly TraceTurn[]): CarriedTurn[] {
  const compacted = compactions(turns);
  const out: CarriedTurn[] = [];
  let segmentEnd = turns.length;
  // Walked backwards so each turn knows where its stretch of context ends.
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index] as TraceTurn;
    // Turns that re-read a result after the one that first wrote it into the cache.
    const laterReads = segmentEnd - index - 2;
    const weight = laterReads < 0 ? 0 : writeWeight(turns[index + 1]) + WEIGHTS.cacheRead * laterReads;
    out[index] = {
      ...turn,
      compacted: compacted[index] === true,
      calls: turn.calls.map((call) => ({ ...call, resultCarryCost: call.resultTokens * weight })),
    };
    if (compacted[index] === true) segmentEnd = index;
  }
  return out;
}
