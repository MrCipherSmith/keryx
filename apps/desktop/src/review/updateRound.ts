// What a moved head asks of a Review in Desktop (flow 566). Before the round is published, a new head is a PASS of the
// same round (R1): «Catch up round», a continuation turn in the round's own session when it has one (R7), otherwise a
// background `keryx review catch-up`. After publication and an author response it is the next round (R4): «New round»,
// sent as a session start turn like any start. Pure: App reads the PR's attempt history and sends the turn; this decides
// whether it may go and how.
import type { DeskReviewOptions } from "../../../../src/review/desk-run-options";
import type { DeskRevision, DeskRun, DeskRunKey } from "../../../../src/review/desk-run-types";
import { advanceRequest, reviewedAttempt } from "../../../../src/review/review-advance";
import { catchUpGate, sessionPassTurn } from "../../../../src/review/review-catch-up";
import { reviewStateId, type ManagedReviewTarget } from "../../../../src/review/review-state-id";
import { statusOptions } from "../../../../src/review/round-continuation";
import { reviewSessionMode, type ReviewSessionMode } from "../session/useAcpSession";
import { reviewPullRequestUrl } from "./reviewTurn";

export interface UpdateRoundTurn {
  /** The reviewed attempt's settings without automatic publication; absent when the attempt recorded none. */
  options?: DeskReviewOptions;
  /** The permission mode the PR's session is raised to: the reviewed attempt's review mode, else Trust (never Auto
   * from a default, since no launch dialog showed the operator a mode). */
  mode: ReviewSessionMode;
  /** The new round opens on a Review the operator may have closed: `state open` needs `--reopen` for it. */
  reopen: true;
  /** The head the Review's latest round read: the turn names it, so the round is planned as a delta from it. */
  reviewedHead: string;
  /** The author's review request on an unchanged head that answered the published round (`state open --requested-at`). */
  requestedAt?: string;
}

/**
 * «New round»: whether the next round may start and with what. Refuses, as `keryx review advance` does (R4), while the
 * latest round is unpublished (`round-unpublished`: catch it up instead), after publication with no author response
 * (`awaiting-author`), when a later round already exists or the attempt was withdrawn. The open-PR check is the
 * caller's; the GitHub head is not re-read here.
 */
export function updateRoundTurn(runs: readonly DeskRun[], id: string, revision: DeskRevision, requestedAt?: string): UpdateRoundTurn {
  const reviewed = reviewedAttempt(runs, id);
  const events = requestedAt !== undefined ? [{ kind: "review_requested" as const, at: requestedAt }] : undefined;
  const { options } = advanceRequest({ reviewed, runs, current: revision, prState: "OPEN", events });
  // Only a request on the head the round was published on needs the time: a new head is an answer by itself.
  const requested = requestedAt !== undefined && revision.headSha === reviewed.headSha;
  return { ...(options && { options }), mode: options ? reviewSessionMode(options.mode) : "trust", reopen: true, reviewedHead: reviewed.headSha,
    ...(requested && { requestedAt }) };
}

/** «Catch up round»: the pass to run, as the session turn of the round's own session (R7) or in the background. */
export interface CatchUpPlan {
  round: number;
  /** The pass the catch-up opens: the round's last pass plus one. */
  pass: number;
  prRound?: number;
  /** The last pass's range, and the pull request's current range the new pass reviews. */
  from: DeskRevision;
  to: DeskRevision;
  /** The round's settings without automatic publication (R6), sent beside the turn so keryx routes reviewers by them. */
  options?: DeskReviewOptions;
  /** The session that owns the round; absent when the round was not started in a session (the pass runs in the background). */
  session?: { id: string; prompt: string; target: ManagedReviewTarget };
}

/** The continuation turn that catches a session's round up to the pull request's current head (R7). */
export function reviewCatchUpTurn(key: DeskRunKey, plan: Omit<CatchUpPlan, "session">, prompt: string): string {
  const id = reviewStateId(key.repo, key.number, key.viewer || null);
  const command = ["keryx review catch-up --session --json --repo", key.repo, "--number", String(key.number),
    "--base", plan.to.baseSha, "--head", plan.to.headSha].join(" ");
  return [
    `Continue the Desktop review of ${reviewPullRequestUrl(key)} in this session (review ${id}): catch round ${plan.prRound ?? plan.round} up to ${plan.to.headSha}.`,
    prompt,
    `If either command refuses, run \`${command}\` and follow the commands it returns; never start a new review or a new round for this head.`,
  ].join("\n");
}

/**
 * Whether the round of attempt `id` may be caught up to `current` (the pull request's verified range) and how. Throws
 * the refusals `keryx review catch-up` gives (`round-published`, `head-current` for a base-only move, `pass-exists`,
 * `pr-closed`, `no-review`), each message starting with its code. `session` is set when the round has a session; the
 * caller still decides whether that session can take the turn (busy or archived: background).
 */
export function catchUpPlan(key: DeskRunKey, runs: readonly DeskRun[], current: DeskRevision, prState: string, id?: string): CatchUpPlan {
  const status = catchUpGate({ runs, current, prState, id });
  const options = statusOptions(status);
  const plan: Omit<CatchUpPlan, "session"> = {
    round: status.round, pass: status.passes + 1, ...(status.prRound !== undefined && { prRound: status.prRound }),
    from: { baseSha: status.lastPass.baseSha, headSha: status.lastPass.headSha }, to: current, ...(options && { options }),
  };
  if (status.sessionId === null) return plan;
  const prompt = reviewCatchUpTurn(key, plan, sessionPassTurn(key, status, current).prompt);
  const target: ManagedReviewTarget = { reviewId: reviewStateId(key.repo, key.number, key.viewer || null), ...current };
  return { ...plan, session: { id: status.sessionId, prompt, target } };
}
