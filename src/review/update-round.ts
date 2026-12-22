// Update round: pick the previous attempt a new round builds on (spec "Раунд обновления", items 1 and 4).
// It works on the DeskRun attempt format only, so it serves a review's rounds as well as a PR's run history.
//
// One rule for "the attempts before this round" ({@link earlierRoundAttempts}): the delta base and the publication
// answer carry-over both read it. A usable previous attempt is one whose package is a closed round, or a partial attempt
// whose package holds an ingested findings list; only the package on disk can tell, so {@link previousRoundAttempts}
// orders the candidates and the executor hands on the first one whose package qualifies (flow 520 T14 B1).
//
// The two placement rules ({@link earlierRoundAttempts}, {@link newerRoundOf}) read only an attempt's placement and outcome
// ({@link RoundPlacement}), so publication can answer them from the store's lean placement query instead of full history.
//
// Flow 566 (R1): a round holds passes, one per head reviewed before the round is published. Rounds are still compared by
// round number: a later pass of the same round never supersedes as a newer round ({@link newerRoundOf}), while the
// previous pass of the same round is the package a new pass builds on ({@link earlierRoundAttempts}), so the delta runs
// from that pass's head. {@link laterPassOf} answers "is this the round's last pass" for publication.
import { DESK_RUN_SCOPE, type DeskReviewAction, type DeskRun } from "./desk-run-types";

/** What the placement rules read of an attempt: a {@link DeskRun} is one, and so is a row of the store's lean placement query. */
export interface RoundPlacement {
  id: string;
  source: DeskRun["source"];
  state: DeskRun["state"];
  baseSha: string;
  headSha: string;
  reviewId?: string | undefined;
  round?: number | undefined;
  /** The pass of `round`; absent reads as pass 1. */
  pass?: number | undefined;
  decision?: { action: DeskReviewAction } | undefined;
  /** Only whether the attempt reviewed something is read. */
  result?: { reviewed?: unknown } | null | undefined;
}

export interface PriorAttempt {
  attempt: DeskRun;
  /** The attempt left part of the diff unreviewed; the new round plans that area as unreviewed. */
  partial: boolean;
}

/** Delete and archive withdraw an attempt (its evidence is discarded); complete and close keep real findings, restore re-admits. */
const withdrawn = (attempt: RoundPlacement): boolean => attempt.decision?.action === "delete" || attempt.decision?.action === "archive";

/** The pass of a placed attempt: a row placed before passes existed is its round's only pass. */
export const passOf = (attempt: Pick<RoundPlacement, "pass">): number => attempt.pass ?? 1;

/**
 * The round and pass an attempt belongs to; a store that has not placed rounds yet treats an attempt's own range as its
 * round. Each pass is its own group, so the newest pass of a round is tried before the earlier one.
 */
const roundOf = (attempt: DeskRun): string => attempt.round !== undefined ? `round:${attempt.round}:pass:${passOf(attempt)}` : `range:${attempt.baseSha}..${attempt.headSha}`;

/**
 * Every attempt that may hold accepted findings a next round builds on, in the order they are tried: the newest round
 * first (`attempts` is newest first) and, within one round, its completed attempts before its partial ones, so a later
 * partial retry never hides an older complete attempt of the same round. The options key is deliberately not compared:
 * changing settings between rounds does not break the link.
 */
export function priorAttemptCandidates(attempts: readonly DeskRun[], scope: string = DESK_RUN_SCOPE): PriorAttempt[] {
  const rounds = new Map<string, PriorAttempt[]>();
  for (const attempt of attempts) {
    if (attempt.source === "existing" || attempt.scope !== scope) continue;
    if (attempt.state !== "completed" && attempt.state !== "partial") continue;
    if (withdrawn(attempt)) continue;
    const result = attempt.result;
    if (!result?.reviewed || result.findingsKnown !== true) continue;
    const key = roundOf(attempt);
    const round = rounds.get(key) ?? [];
    round.push({ attempt, partial: attempt.state === "partial" || result.coverage !== "complete" });
    rounds.set(key, round);
  }
  return [...rounds.values()].flatMap((round) => [...round.filter((item) => !item.partial), ...round.filter((item) => item.partial)]);
}

/**
 * The attempts of the same Review from rounds and passes before `current`'s, newest first: never `current` itself nor
 * another attempt of its own pass, never an imported one, never one the operator deleted or archived. An earlier pass of
 * the same round counts (flow 566, R1): it is the package a new pass is a delta from, and the answers its findings got
 * carry over by finding id.
 */
export function earlierRoundAttempts<T extends RoundPlacement>(runs: readonly T[], current: RoundPlacement): T[] {
  return runs.filter((item) => {
    if (item.id === current.id || item.source === "existing" || withdrawn(item)) return false;
    if (current.reviewId !== undefined && item.reviewId !== undefined && item.reviewId !== current.reviewId) return false;
    if (current.round !== undefined && item.round !== undefined) {
      return item.round < current.round || (item.round === current.round && passOf(item) < passOf(current));
    }
    return item.baseSha !== current.baseSha || item.headSha !== current.headSha;
  });
}

/**
 * The attempts a new attempt may build on (flow 520 AC7, spec "Раунд обновления" item 1), in the order to try them:
 * {@link priorAttemptCandidates} over {@link earlierRoundAttempts}, whatever their settings.
 */
export function previousRoundAttempts(runs: readonly DeskRun[], current: DeskRun): PriorAttempt[] {
  return priorAttemptCandidates(earlierRoundAttempts(runs, current));
}

/**
 * One candidate as the executor receives it: its run directory, whether it ended partial, and the range it reviewed.
 * `samePass` (flow 566, R1): the candidate is an earlier pass of the attempt's own round, so the attempt is a new pass
 * and its round.json keeps the round number instead of counting the next round.
 */
export interface PreviousRunInput { runDir: string; partial: boolean; baseSha: string; headSha: string; samePass?: true }

/**
 * What the worker hands the executor, in order. The range lets the executor refuse a package whose manifest names
 * another base or head than the attempt it is handed on for (T16 B3).
 */
export function previousRunInputs(runs: readonly DeskRun[], current: DeskRun, directory: (id: string) => string): PreviousRunInput[] {
  return previousRoundAttempts(runs, current).map((item) => ({
    runDir: directory(item.attempt.id), partial: item.partial, baseSha: item.attempt.baseSha, headSha: item.attempt.headSha,
    ...(current.round !== undefined && item.attempt.round === current.round && { samePass: true as const }),
  }));
}


/**
 * Whether the newer round can be published from: one of its attempts has a reviewed result (`ready`), else one is still
 * queued or running (`running`), else none of them produced a result (`no-result`: failed, cancelled, blocked, ...).
 */
export type NewerRoundStatus = "ready" | "running" | "no-result";
export interface NewerRound { round: number; status: NewerRoundStatus }

const hasResult = (item: RoundPlacement): boolean => (item.state === "completed" || item.state === "partial") && !!item.result?.reviewed;
const inProgress = (item: RoundPlacement): boolean => item.state === "queued" || item.state === "running" || item.state === "cancelling";

/**
 * The highest pass of `current`'s own round after `current`'s pass, or undefined when `current` is its round's last pass
 * (flow 566): a round publishes its last pass, so publication of an earlier pass is offered the later one instead.
 * Withdrawn attempts are left out as in {@link newerRoundOf}.
 */
export function laterPassOf(runs: readonly RoundPlacement[], current: RoundPlacement): number | undefined {
  if (current.reviewId === undefined || current.round === undefined) return undefined;
  let latest: number | undefined;
  for (const item of runs) {
    if (item.id === current.id || item.source === "existing" || withdrawn(item) || item.reviewId !== current.reviewId || item.round !== current.round) continue;
    if (passOf(item) > passOf(current) && (latest === undefined || passOf(item) > latest)) latest = passOf(item);
  }
  return latest;
}

/**
 * The highest round of the same Review after `current`'s and its status, or undefined when `current` is its Review's
 * latest round. Passes are not rounds: a later pass of `current`'s own round is not a newer round. A deleted or archived
 * attempt is withdrawn here as in {@link earlierRoundAttempts}: a newer round whose attempts were all withdrawn supersedes
 * nothing (T16 B1). An imported package (`source: "existing"`) is skipped as there too: it is never published or updated
 * from, so it must not supersede the round a session reviewed — a stray ingest package once took round 2 and turned a
 * merged PR's Comment into "closed or its revision moved".
 */
export function newerRoundOf(runs: readonly RoundPlacement[], current: RoundPlacement): NewerRound | undefined {
  if (current.reviewId === undefined || current.round === undefined) return undefined;
  let newest: number | undefined;
  const rounds = new Map<number, RoundPlacement[]>();
  for (const item of runs) {
    if (item.id === current.id || item.source === "existing" || withdrawn(item) || item.reviewId !== current.reviewId ||
      item.round === undefined || item.round <= current.round) continue;
    rounds.set(item.round, [...rounds.get(item.round) ?? [], item]);
    if (newest === undefined || item.round > newest) newest = item.round;
  }
  if (newest === undefined) return undefined;
  const attempts = rounds.get(newest) ?? [];
  const status: NewerRoundStatus = attempts.some(hasResult) ? "ready" : attempts.some(inProgress) ? "running" : "no-result";
  return { round: newest, status };
}
