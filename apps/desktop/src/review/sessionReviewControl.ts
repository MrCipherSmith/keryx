// Review control for a Desktop review that runs as turns in an agent session (`source: "session"` attempts): which
// attempt may be stopped, continued or restarted, and the managed-review target a continue turn carries so a Stop on it
// pauses the round again. Pure: the callers send the turns and run the commands.
import { runActive } from "../../../../src/review/board-badges";
import type { DeskRun, DeskRunState } from "../../../../src/review/desk-run-types";
import type { ReviewAttemptSummary, ReviewSummary } from "../../../../src/review/review-entity";
import { reviewStateId, type ManagedReviewTarget } from "../../../../src/review/review-state-id";
import { sessionRoundDeadline } from "../../../../src/review/session-round-budget";
import type { SessionReviewLink } from "./sessionReview";

/** Shown when the review's session is not held by this window, so its turn cannot be stopped from here. */
export const SESSION_REVIEW_STOP_UNAVAILABLE = "This review's session is not open in this window. Open the session to stop its review.";

/** What the Restart confirmation says before anything is sent. */
export const RESTART_REVIEW_CONFIRMATION = "Restarting abandons the current round of this review: it stays in the history but can no longer be continued. A fresh round then starts on the same revision.";

/** A review.json round's attempt id: `<review id>#<round>`. */
const ROUND_ID = /^([a-z0-9][a-z0-9-]*)#([1-9]\d*)$/;

/** The review and round a saved round's attempt id names, or undefined for a run-store attempt id. */
export function savedRoundId(id: string | undefined): { reviewId: string; round: number } | undefined {
  const match = ROUND_ID.exec(id ?? "");
  return match ? { reviewId: match[1]!, round: Number(match[2]) } : undefined;
}

/** The CLI's reason on an abandoned round ("Replaced by a fresh round of this review."), or any reason naming the abandonment. */
const ABANDONED = /\babandon|\breplaced by a fresh round\b/i;

/**
 * A round `keryx review state open --fresh` abandoned is a finished attempt that cannot be continued. The CLI projects
 * it as `cancelled` (like a paused round) with the reason "Replaced by a fresh round of this review."; a `skipped`
 * attempt, or one whose phase or reason names the abandonment, reads the same.
 */
export function isAbandonedAttempt(attempt: { state: DeskRunState; phase?: string | undefined; reason?: string | undefined }): boolean {
  return attempt.state === "skipped" || ABANDONED.test(attempt.phase ?? "") || ABANDONED.test(attempt.reason ?? "");
}

/**
 * The states a paused session round reads as: the run store's paused draft (`partial` with no reviewed result,
 * "Session review paused") or review.json's paused round (`cancelled`).
 */
function pausedState(state: DeskRunState, reviewed: boolean): boolean {
  return state === "cancelled" || (state === "partial" && !reviewed);
}

/** A session review's turn runs now: its Stop cancels that session's turn, never `desk-run cancel`. */
export function canStopSessionRun(run: Pick<DeskRun, "source" | "sessionId" | "state">): boolean {
  return run.source === "session" && !!run.sessionId && runActive(run);
}

/** Whether `run` was decided on (closed, completed, archived, deleted) and is history. */
function decided(run: Pick<DeskRun, "decision" | "closure">): boolean {
  return !!run.closure || (!!run.decision && run.decision.action !== "restore");
}

/**
 * A run-store session attempt that may be continued with a turn in its session: paused or stopped, not running,
 * not abandoned, not decided or closed, not published. Worker attempts keep `canContinueDeskRun`.
 */
export function canContinueSessionRun(run: DeskRun): boolean {
  return run.source === "session" && !!run.sessionId && !runActive(run) && !decided(run) && run.publication !== "published"
    && !isAbandonedAttempt(run) && pausedState(run.state, !!run.result?.reviewed);
}

/** A Reviews-list (or saved-round) session attempt that may be continued: the same rule as `canContinueSessionRun`. */
export function canContinueSessionAttempt(attempt: ReviewAttemptSummary): boolean {
  return attempt.source === "session" && !!attempt.sessionId && !attempt.archived && !attempt.sessionTimeExpired
    && (!attempt.decision || attempt.decision === "restore") && attempt.publication !== "published"
    && !isAbandonedAttempt(attempt) && pausedState(attempt.state, !!attempt.reviewed);
}

/**
 * A run-store session attempt whose round may be restarted on the same revision: not running and not finished for
 * good. A paused, stopped, failed, time-expired or partial round (or an interrupted one, `interrupted`) qualifies; a
 * complete or published result, an abandoned round and a decided attempt do not.
 */
export function canRestartSessionRun(run: DeskRun, interrupted = false): boolean {
  if (run.source !== "session" || decided(run) || run.publication === "published" || isAbandonedAttempt(run)) return false;
  if (interrupted) return true;
  return !runActive(run) && run.state !== "completed";
}

/** A saved (review.json) round of a session card: restartable unless it runs, finished complete, or was abandoned. */
export function canRestartSavedRound(attempt: ReviewAttemptSummary, interrupted = false): boolean {
  if (attempt.source !== "session" || attempt.archived || attempt.publication === "published" || isAbandonedAttempt(attempt)) return false;
  if (interrupted) return true;
  return !runActive(attempt) && (attempt.state !== "completed" || attempt.coverage === "partial");
}

/** A Review whose current session round is paused or stopped and can be continued in its session. */
export function canContinueSessionReview(review: ReviewSummary, attempt: ReviewAttemptSummary | undefined): attempt is ReviewAttemptSummary {
  return !!attempt && review.state === "stopped" && !!review.sessionId && !!review.card && !review.archived
    && review.sessionId === attempt.sessionId && canContinueSessionAttempt(attempt);
}

/**
 * A Review whose current session round may be restarted: on the pull request's current revision (same base and
 * head), not running, and paused, stopped, interrupted, time-expired or finished with partial coverage.
 */
export function canRestartSessionReview(review: ReviewSummary, attempt: ReviewAttemptSummary | undefined): attempt is ReviewAttemptSummary {
  const card = review.card;
  if (!attempt || attempt.source !== "session" || !card || card.state !== "open" || review.archived || review.state === "closed") return false;
  if (card.baseSha !== attempt.baseSha || card.headSha !== attempt.headSha || isAbandonedAttempt(attempt)) return false;
  return review.state === "interrupted" || review.state === "stopped" || review.state === "time_expired"
    || (review.state === "ready" && attempt.coverage === "partial" && review.publication !== "published");
}

/**
 * The managed-review target of a continue turn for a session card: the saved round's own review id and number when the
 * card stands for one, otherwise the pull request's review id with no round (the CLI resumes the review's current
 * round when it is paused and lists this session).
 */
export function sessionLinkReviewTarget(link: Pick<SessionReviewLink, "id" | "key" | "revision" | "savedRound" | "joinedRound">): ManagedReviewTarget {
  const saved = savedRoundId(link.savedRound?.id) ?? savedRoundId(link.joinedRound?.id) ?? savedRoundId(link.id);
  return {
    reviewId: saved?.reviewId ?? reviewStateId(link.key.repo, link.key.number, link.key.viewer || null),
    baseSha: link.revision.baseSha,
    headSha: link.revision.headSha,
    ...(saved && { round: saved.round }),
  };
}

/**
 * The deadline a continue turn of a saved round keeps: the round's own limit, never a fresh one. Undefined when the
 * round has none. Throws when it has passed.
 */
export function savedRoundDeadline(attempt: Pick<ReviewAttemptSummary, "createdAt" | "sessionBudget" | "sessionDeadline">): number | undefined {
  const deadline = sessionRoundDeadline(attempt.createdAt, attempt.sessionBudget, attempt.sessionDeadline);
  if (deadline === undefined) return;
  if (!Number.isFinite(deadline) || deadline <= Date.now()) throw new Error("The review time limit has expired.");
  return deadline;
}
