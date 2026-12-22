// The Review read model: one Review per (repository, PR, viewer), its rounds and attempts.
// Pure: the store supplies rows, GitHub supplies the PR card and the head comparison.
import type { ReviewCard } from "./board-types";
import type { PublicationOutcome } from "./desk-publication-types";
import type { DeskReviewModel, DeskReviewOptions } from "./desk-run-options";
import type { DeskResult, DeskReviewAction, DeskRevision, DeskRunState } from "./desk-run-types";
import type { RoundMode } from "./round-record";

export type ReviewState = "queued" | "running" | "needs_answer" | "interrupted" | "time_expired" | "stopped" | "ready" | "published" | "closed";
export type ReviewOnHeadMove = "ask" | "follow" | "ignore";
export type ReviewSource = "manual" | "scheduled" | "existing" | "session";
/** `unknown`: the PR head could not be read (the PR card is unreadable or the PR is missing). */
export type ReviewFreshness = { kind: "current" } | { kind: "unknown" } | { kind: "behind"; commits: number | null; rewritten: boolean };
/** GitHub's comparison of the reviewed head (base) with the PR head. */
export interface ReviewCompare { status: "ahead" | "behind" | "diverged" | "identical"; aheadBy: number }

/** One attempt as the Reviews list reads it: no report and no reviewer session history. */
export interface ReviewAttemptSummary {
  /** Session rounds only. Empty means unbounded; absent means the CLI could not resolve the saved settings. */
  sessionBudget?: Pick<DeskReviewOptions, "maxTokens" | "maxMinutes">;
  /** The original session turn's deadline, including any time before the round was recorded. */
  sessionDeadline?: string;
  /** An unfinished review.json round passed its saved time limit. */
  sessionTimeExpired?: true;
  /** Why a finished attempt ended as it did, when review.json says (an abandoned round: replaced by a fresh one). */
  reason?: string;
  /** The on-disk round number, independent of a combined worker/session list's numbering. */
  savedRound?: number;
  /**
   * The pull request's round from the review package (its round.json, detected from the PR's history): the number
   * `keryx review state show` prints as "PR round" and `desk-run status` gives the session attempt. Session attempts
   * only, when known. Round labels show it before `savedRound` and `round`, which number only one store's rounds.
   */
  prRound?: number;
  /**
   * The pass of the round this attempt reviews (flow 566, R1): a new head before publication is a new pass of the same
   * round. From the store's `pass` column (worker attempts) or review.json's last pass (session attempts); absent for an
   * attempt placed before passes existed, which reads as pass 1.
   */
  pass?: number;
  /**
   * How the pass was reviewed, from its package's round.json `mode` as review.json records it (session attempts): a
   * `first` review, a `delta` since the round's previous pass, or `fallback-first` when history was rewritten. Absent
   * when no package with a round.json was recorded. Not the launch mode (`settings.mode`).
   */
  passMode?: RoundMode;
  settings?: DeskReviewOptions;
  /** The pending assignments' explicit model pins in the saved dispatch plan, when readable. */
  pendingModels?: DeskReviewModel[];
  costUsd?: number;
  assignments?: { done: number; total: number };
  sessionId?: string;
  id: string;
  round: number;
  previousRunId: string | null;
  /** An interrupted attempt awaiting recovery reads as `failed`, as in the attempt history. */
  state: DeskRunState;
  source: ReviewSource;
  baseSha: string;
  headSha: string;
  reviewed: DeskRevision | null;
  coverage: DeskResult["coverage"] | null;
  findings: DeskResult["findings"] | null;
  verdict: string | null;
  publication: PublicationOutcome | null;
  decision: DeskReviewAction | null;
  flowId: string | null;
  /** Total tokens the attempt reported, when known. */
  tokens: number | null;
  awaitingAnswer: boolean;
  /** Archived by the viewer: still listed, but never the attempt state, findings or publication come from. */
  archived: boolean;
  createdAt: string;
  finishedAt: string | null;
}

/** A stored Review with its visible attempts (archived ones flagged, deleted ones left out), oldest first. */
export interface ReviewRow {
  id: string;
  repositoryId: string;
  number: number;
  viewer: string;
  closedAt: string | null;
  onHeadMove: ReviewOnHeadMove;
  attempts: ReviewAttemptSummary[];
}

export interface ReviewRound {
  number: number;
  baseSha: string;
  headSha: string;
  /** The attempt the round's first attempt follows; null for round 1. */
  previousRunId: string | null;
  /** The PR round of the round's newest attempt that knows one ({@link ReviewAttemptSummary.prRound}); the label to show. */
  prRound?: number;
  /** Newest first. */
  attempts: ReviewAttemptSummary[];
}

/** The round number to show for an attempt: the PR round when known, else its store's own number. */
export function attemptRoundLabel(attempt: Pick<ReviewAttemptSummary, "prRound" | "savedRound" | "round">): number {
  return attempt.prRound ?? attempt.savedRound ?? attempt.round;
}

export interface ReviewSummary {
  sessionId?: string;
  runId?: string;
  id: string;
  number: number;
  card: ReviewCard | null;
  state: ReviewState;
  freshness: ReviewFreshness;
  onHeadMove: ReviewOnHeadMove;
  closedAt: string | null;
  /** Newest round first. */
  rounds: ReviewRound[];
  latestRound: number;
  /** The range the reference attempt (the newest finished attempt with a reviewed range) reviewed; null without one. */
  reviewed: DeskRevision | null;
  /** Every attempt is archived: the Review is kept for restore or delete, and its state is its last attempt's. */
  archived: boolean;
  /** Findings of the latest round that produced a reviewed result. */
  findings: DeskResult["findings"] | null;
  publication: PublicationOutcome | null;
  source: ReviewSource;
  flowId: string | null;
  tokens: number | null;
}

export interface ReviewsSnapshot {
  version: 1;
  repo: string;
  repositories: string[];
  repositoryId: string;
  viewer: string;
  fetchedAt: string;
  reviews: ReviewSummary[];
  warnings: string[];
}

const FINISHED: ReadonlySet<DeskRunState> = new Set(["completed", "partial", "budget"]);

/** The state of a Review, derived from its latest attempt. */
export function reviewState(latest: ReviewAttemptSummary, closed: boolean): ReviewState {
  if (closed) return "closed";
  if (latest.sessionTimeExpired) return "time_expired";
  if (latest.state === "queued") return "queued";
  if (latest.state === "running" || latest.state === "cancelling") {
    return latest.state === "running" && latest.source === "manual" && latest.awaitingAnswer ? "needs_answer" : "running";
  }
  if (FINISHED.has(latest.state) && latest.reviewed) return latest.publication === "published" ? "published" : "ready";
  return "stopped";
}

/**
 * Whether the PR head moved past the reviewed head. An unknown PR head is `unknown`; an unknown reviewed head cannot be behind.
 * Only heads are compared: a base that moved in any way (advanced, retargeted) with the reviewed head still the PR head is
 * `current` (flow 566, R2), as publication treats it.
 */
export function freshness(reviewedHead: string | null, prHead: string | null, compare?: ReviewCompare | null): ReviewFreshness {
  if (!prHead) return { kind: "unknown" };
  if (!headsDiffer(reviewedHead, prHead) || compare?.status === "identical") return { kind: "current" };
  if (!compare) return { kind: "behind", commits: null, rewritten: false };
  return { kind: "behind", commits: compare.aheadBy, rewritten: compare.status !== "ahead" };
}

/** A pending answer always waits on the viewer. Otherwise a Review whose PR card could not be read does not count
 * (it may be merged or closed on GitHub), nor does an archived one; `stopped` and `ready` with a publication still
 * to choose do. `ready` without a publication outcome (partial, budget, an imported package) has no decision to make. */
export function reviewNeedsViewer(review: Pick<ReviewSummary, "state" | "publication" | "card" | "archived">): boolean {
  if (review.state === "needs_answer") return true;
  if (review.archived || review.card === null) return false;
  return review.state === "interrupted" || review.state === "time_expired" || review.state === "stopped" || (review.state === "ready" && review.publication === "pending");
}

const reviewedResult = (attempt: ReviewAttemptSummary) => FINISHED.has(attempt.state) && attempt.reviewed !== null;
const live = (attempt: ReviewAttemptSummary) => ["queued", "running", "cancelling"].includes(attempt.state);
function newest(attempts: ReviewAttemptSummary[], wanted: (attempt: ReviewAttemptSummary) => boolean) {
  for (let i = attempts.length - 1; i >= 0; i--) if (wanted(attempts[i]!)) return attempts[i];
}
/** The attempts the Review's state, findings and publication come from: the unarchived ones, or all when every one is archived. */
/**
 * An imported package (`existing`) over the requested range of one of the PR's own finished, reviewed attempts is a
 * copy of that result: it is never the Review's state or its Latest review beside the attempt it copies. One rule for
 * the Reviews list (below) and Desktop's Latest review (ReviewRuns.latestAttempt), which passes its own `ownResult`.
 */
export function isImportedCopy<T extends { source: string; baseSha: string; headSha: string }>(
  attempt: T, attempts: readonly T[], ownResult: (attempt: T) => boolean,
): boolean {
  return attempt.source === "existing" && attempts.some(other =>
    other.source !== "existing" && ownResult(other) && other.baseSha === attempt.baseSha && other.headSha === attempt.headSha);
}

function stateAttempts(row: ReviewRow): ReviewAttemptSummary[] {
  const kept = row.attempts.filter(attempt => !attempt.archived);
  const visible = kept.length ? kept : row.attempts;
  // An own attempt still running on the range also outranks an import of it: the import is not the review's result.
  const own = visible.filter(attempt => !isImportedCopy(attempt, visible, other => reviewedResult(other) || live(other)));
  return own.length ? own : visible;
}

/** The head a Review last checked: the newest reviewed result, else the newest requested range. */
export function referenceHead(row: ReviewRow): string | null {
  const attempts = stateAttempts(row);
  return newest(attempts, reviewedResult)?.reviewed?.headSha ?? attempts[attempts.length - 1]?.headSha ?? null;
}

/** The attempt the Review's state comes from: the latest one, unless it stopped in a round that already holds an
 * accepted (finished, reviewed) result — then that result's attempt, so a failed retry does not undo it. */
function stateAttempt(attempts: ReviewAttemptSummary[]): ReviewAttemptSummary | undefined {
  const latest = attempts[attempts.length - 1];
  if (!latest || live(latest) || reviewedResult(latest) || latest.sessionTimeExpired) return latest;
  return newest(attempts, a => a.round === latest.round && reviewedResult(a)) ?? latest;
}

export function reviewClosed(row: ReviewRow, card: ReviewCard | null): boolean {
  return row.closedAt !== null || card?.state === "merged" || card?.state === "closed";
}

/** The (reviewed head, PR head) pair whose commit count freshness needs, or null when there is nothing to count:
 * the heads are equal or unknown, or the Review is closed. The one rule for the command's comparisons and for `freshness`. */
export function headComparison(row: ReviewRow, card: ReviewCard | null): { reviewed: string; head: string } | null {
  const reviewed = referenceHead(row);
  const head = card?.headSha ?? null;
  return reviewed && head && headsDiffer(reviewed, head) && !reviewClosed(row, card) ? { reviewed, head } : null;
}
const headsDiffer = (reviewed: string | null, head: string | null) => !!reviewed && !!head && reviewed !== head;

function roundsOf(attempts: ReviewAttemptSummary[]): ReviewRound[] {
  const byNumber = new Map<number, ReviewAttemptSummary[]>();
  for (const attempt of attempts) {
    const list = byNumber.get(attempt.round) ?? [];
    if (!list.length) byNumber.set(attempt.round, list);
    list.push(attempt);
  }
  return [...byNumber].sort(([a], [b]) => b - a).map(([number, list]) => {
    const first = list[0]!; // Every map entry holds at least the attempt that created it.
    const prRound = newest(list, attempt => attempt.prRound !== undefined)?.prRound;
    return { number, baseSha: first.baseSha, headSha: first.headSha, previousRunId: first.previousRunId, ...(prRound !== undefined && { prRound }), attempts: [...list].reverse() };
  });
}

/** Summarize one stored Review. `row.attempts` must be non-empty and oldest first. */
export function summarizeReview(row: ReviewRow, card: ReviewCard | null, compare?: ReviewCompare | null): ReviewSummary {
  const attempts = stateAttempts(row);
  const latest = attempts[attempts.length - 1];
  const settled = stateAttempt(attempts);
  if (!latest || !settled) throw new Error(`invalid: Review ${row.id} has no visible attempts.`);
  const reference = newest(attempts, reviewedResult);
  const tokens = attempts.reduce<number | null>((sum, a) => a.tokens === null ? sum : (sum ?? 0) + a.tokens, null);
  return {
    id: row.id,
    ...(settled.sessionId && { sessionId: settled.sessionId, runId: settled.id }),
    number: row.number,
    card,
    state: reviewState(settled, reviewClosed(row, card)),
    freshness: freshness(referenceHead(row), card?.headSha ?? null, compare),
    onHeadMove: row.onHeadMove,
    closedAt: row.closedAt,
    rounds: roundsOf(row.attempts),
    latestRound: latest.round,
    reviewed: reference?.reviewed ? { baseSha: reference.reviewed.baseSha, headSha: reference.reviewed.headSha } : null,
    archived: attempts.every(attempt => attempt.archived),
    findings: reference?.findings ?? null,
    publication: reference?.publication ?? null,
    source: latest.source,
    flowId: newest(attempts, a => a.flowId !== null)?.flowId ?? null,
    tokens,
  };
}
