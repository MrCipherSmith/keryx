import type { DeskRunKey } from "../../../../src/review/desk-run-types";
import type { DeskReviewModel } from "../../../../src/review/desk-run-options";
import type { ReviewAttemptSummary, ReviewSummary, ReviewsSnapshot } from "../../../../src/review/review-entity";
import { sessionRoundDeadline } from "../../../../src/review/session-round-budget";
import { sendSessionReviewTurn, type ReviewTurnSession } from "./prWork";
import { assertSessionReviewBudget, reviewPullRequestUrl, unavailableReviewModelMessage, unavailableReviewModels } from "./reviewTurn";

type RecoverySession = Pick<ReviewTurnSession, "loadSession" | "releaseHold" | "sendPrompt" | "sendDeadlinePrompt" | "sendManagedReviewPrompt"> & {
  ensureReviewConnection?: () => Promise<void>;
};

function savedDeadline(attempt: ReviewAttemptSummary, session: RecoverySession): number | undefined {
  const budget = attempt.sessionBudget;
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
 * session's lease and checking that its range, owner and unfinished state still match the card. */
export async function resumeReviewRound(
  session: RecoverySession,
  key: DeskRunKey, review: ReviewSummary, read: () => Promise<ReviewsSnapshot>, availableModels?: () => readonly DeskReviewModel[],
): Promise<void> {
  const { sessionId, runId } = review;
  const round = /^([a-z0-9][a-z0-9-]*)#([1-9]\d*)$/.exec(runId ?? "");
  if (review.state !== "interrupted" || !sessionId || !round) throw new Error("This round cannot be resumed.");
  const saved = review.rounds.flatMap(item => item.attempts).find(item => item.id === runId);
  if (!saved) throw new Error("This round is missing from its review history.");
  const auto = saved.settings?.mode === "auto";
  const originalDeadline = auto ? undefined : savedDeadline(saved, session);
  await session.ensureReviewConnection?.();
  try {
    if (!await session.loadSession(sessionId, { holdForCaller: true })) throw new Error("Could not open the originating review session.");
    const snapshot = await read();
    const current = snapshot.reviews.find(item => item.id === review.id);
    const attempt = current?.rounds.flatMap(item => item.attempts).find(item => item.id === runId);
    if (snapshot.repositoryId !== key.repositoryId || snapshot.viewer.toLowerCase() !== key.viewer.toLowerCase()
      || current?.number !== key.number || !current.card || current.archived || current.runId !== runId || current.sessionId !== sessionId
      || !attempt || saved.baseSha !== attempt.baseSha || saved.headSha !== attempt.headSha
      || (current.state !== "interrupted" && current.state !== "running") || attempt.source !== "session" || attempt.state !== "running") {
      throw new Error("This round changed. Check its latest status before resuming.");
    }
    if (auto) {
      if (attempt.settings?.mode !== "auto") throw new Error("This round changed. Check its latest status before resuming.");
      // The originating session’s Auto panel uses checkpoint-backed Continue, not an unbound prompt.
      return;
    }
    const currentDeadline = savedDeadline(attempt, session);
    if (originalDeadline !== currentDeadline) throw new Error("The time limit changed. Check the latest round before resuming.");
    const unavailable = unavailableReviewModels(attempt.pendingModels ?? [], availableModels?.());
    if (unavailable.length) throw new Error(unavailableReviewModelMessage(unavailable));
    const text = [
      `Resume round ${round[2]} of the Desktop review of ${reviewPullRequestUrl(key)} in this session.`,
      `Read the saved round with \`keryx review state show --review ${round[1]}\`. Continue its existing package and settings on base ${attempt.baseSha}, head ${attempt.headSha}.`,
      "Continue from its last recorded step. Keep the current round and its existing publication settings.",
    ].join("\n");
    await sendSessionReviewTurn(session, sessionId, text, currentDeadline, { reviewId: round[1]!, round: Number(round[2]), baseSha: attempt.baseSha, headSha: attempt.headSha });
  } finally {
    session.releaseHold(sessionId);
  }
}
