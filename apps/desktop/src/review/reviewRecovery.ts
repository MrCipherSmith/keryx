import type { DeskRunKey } from "../../../../src/review/desk-run-types";
import type { DeskReviewModel } from "../../../../src/review/desk-run-options";
import type { ReviewAttemptSummary, ReviewSummary, ReviewsSnapshot } from "../../../../src/review/review-entity";
import { sessionRoundDeadline } from "../../../../src/review/session-round-budget";
import { sendSessionReviewTurn, type ReviewTurnSession } from "./prWork";
import { reviewStateId } from "../../../../src/review/review-state-id";
import { assertSessionReviewBudget, reviewPullRequestUrl, unavailableReviewModelMessage, unavailableReviewModels } from "./reviewTurn";
import { canContinueSessionAttempt, savedRoundId } from "./sessionReviewControl";

type RecoverySession = Pick<ReviewTurnSession, "loadSession" | "releaseHold" | "sendPrompt" | "sendDeadlinePrompt" | "sendManagedReviewPrompt"> & {
  ensureReviewConnection?: () => Promise<void>;
};

/** The round's saved budget: review.json's, else (a run-store attempt) the limits of its saved settings. */
function savedBudget(attempt: ReviewAttemptSummary): ReviewAttemptSummary["sessionBudget"] {
  if (attempt.sessionBudget) return attempt.sessionBudget;
  const settings = attempt.settings;
  if (!settings) return;
  return { ...(settings.maxMinutes !== undefined && { maxMinutes: settings.maxMinutes }), ...(settings.maxTokens !== undefined && { maxTokens: settings.maxTokens }) };
}

function savedDeadline(attempt: ReviewAttemptSummary, session: RecoverySession): number | undefined {
  const budget = savedBudget(attempt);
  if (!budget) throw new Error("The saved review budget could not be verified. Check the selected Keryx CLI in Desktop settings.");
  assertSessionReviewBudget(budget);
  // Older round records only kept the launch duration. Never grant another full duration on resume.
  const deadline = sessionRoundDeadline(attempt.createdAt, budget, attempt.sessionDeadline);
  if (deadline === undefined) return;
  if (!Number.isSafeInteger(deadline) || deadline <= Date.now()) throw new Error("The time limit for this round has expired.");
  if (!session.sendDeadlinePrompt) throw new Error("The session cannot enforce this round's time limit. Check the selected Keryx CLI in Desktop settings.");
  return deadline;
}

/** A session review is a round in review.json. Resume only that saved round, after acquiring the
 * session's lease and checking that its range, owner and unfinished state still match the card. An interrupted round
 * and a paused (stopped) one are resumed the same way: a managed review turn naming the round, so a Stop on that turn
 * pauses the round again. */
export async function resumeReviewRound(
  session: RecoverySession,
  key: DeskRunKey, review: ReviewSummary, read: () => Promise<ReviewsSnapshot>, availableModels?: () => readonly DeskReviewModel[],
): Promise<void> {
  const { sessionId, runId } = review;
  const saved = review.rounds.flatMap(item => item.attempts).find(item => item.id === runId);
  const savedId = savedRoundId(runId);
  // A paused round the run store holds has that store's attempt id: its review is the pull request's, the round its current one.
  const paused = review.state === "stopped" && !!saved && canContinueSessionAttempt(saved);
  if (!sessionId || !(review.state === "interrupted" ? savedId : paused)) throw new Error("This round cannot be resumed.");
  if (!saved) throw new Error("This round is missing from its review history.");
  const reviewId = savedId?.reviewId ?? reviewStateId(key.repo, key.number, key.viewer || null);
  const roundNumber = savedId?.round ?? saved.savedRound;
  const originalDeadline = savedDeadline(saved, session);
  await session.ensureReviewConnection?.();
  try {
    if (!await session.loadSession(sessionId, { holdForCaller: true })) throw new Error("Could not open the originating review session.");
    const snapshot = await read();
    const current = snapshot.reviews.find(item => item.id === review.id);
    const attempt = current?.rounds.flatMap(item => item.attempts).find(item => item.id === runId);
    if (snapshot.repositoryId !== key.repositoryId || snapshot.viewer.toLowerCase() !== key.viewer.toLowerCase()
      || current?.number !== key.number || !current.card || current.archived || current.runId !== runId || current.sessionId !== sessionId
      || !attempt || saved.baseSha !== attempt.baseSha || saved.headSha !== attempt.headSha || attempt.source !== "session"
      || (paused ? current.state !== "stopped" || !canContinueSessionAttempt(attempt)
        : (current.state !== "interrupted" && current.state !== "running") || attempt.state !== "running")) {
      throw new Error("This round changed. Check its latest status before resuming.");
    }
    const currentDeadline = savedDeadline(attempt, session);
    if (originalDeadline !== currentDeadline) throw new Error("The time limit changed. Check the latest round before resuming.");
    const unavailable = unavailableReviewModels(attempt.pendingModels ?? [], availableModels?.());
    if (unavailable.length) throw new Error(unavailableReviewModelMessage(unavailable));
    const text = [
      `Resume ${roundNumber ? `round ${roundNumber}` : "the current round"} of the Desktop review of ${reviewPullRequestUrl(key)} in this session.`,
      `Read the saved round with \`keryx review state show --review ${reviewId}\`. Continue its existing package and settings on base ${attempt.baseSha}, head ${attempt.headSha}.`,
      "Continue from its last recorded step. Keep the current round and its existing publication settings.",
    ].join("\n");
    sendSessionReviewTurn(session, sessionId, text, currentDeadline, {
      reviewId, ...(roundNumber !== undefined && { round: roundNumber }), baseSha: attempt.baseSha, headSha: attempt.headSha,
    });
  } finally {
    session.releaseHold(sessionId);
  }
}
