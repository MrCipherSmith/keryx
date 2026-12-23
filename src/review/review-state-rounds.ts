// The pure reads of a review.json round (flow 566): its passes and how it was closed. No node imports, because the
// Desktop webview reaches them through round-continuation.ts; review-state.ts, which owns the file, re-exports them.
import type { ReviewRecord, ReviewRound, RoundPass, Verdict } from "./review-state";

/** A round's passes; a round recorded before passes is one pass on its own range. Never mutates `round`. */
export function passesOf(round: ReviewRound): RoundPass[] {
  if (round.passes && round.passes.length > 0) return round.passes;
  return [{ number: 1, baseSha: round.baseSha, headSha: round.headSha, mode: null, package: round.package, attempts: Math.max(1, round.sessions.length), openedAt: round.openedAt, state: round.state }];
}

/** The pass the round's own fields describe: its last one. */
export function lastPassOf(round: ReviewRound): RoundPass {
  return passesOf(round).at(-1)!;
}

/** How a round was closed (R3, D-C1): published or its publication skipped, at a head and a time. */
export interface RoundClosureEntry { kind: "published" | "skipped"; round: number; headSha: string; at: string; verdict?: Verdict }

/** Every publication and skip of the record, oldest first. A record written before skips lists publications only. */
export function closuresOf(review: Pick<ReviewRecord, "publications" | "skips">): RoundClosureEntry[] {
  return [
    ...review.publications.map((entry): RoundClosureEntry => ({ kind: "published", round: entry.round, headSha: entry.headSha, at: entry.at, verdict: entry.verdict })),
    ...(Array.isArray(review.skips) ? review.skips : []).map((entry): RoundClosureEntry => ({ kind: "skipped", round: entry.round, headSha: entry.headSha, at: entry.at })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}

/** The latest publication or skip of round number `round`, if it was closed. */
export function roundClosure(review: Pick<ReviewRecord, "publications" | "skips">, round: number): RoundClosureEntry | undefined {
  return closuresOf(review).filter((entry) => entry.round === round).at(-1);
}
