// What a session's host said about the review it started there, kept beside the session's transcript.
//
// The ACP server learns of a review from the turn its host sends (`session/prompt` `_meta.keryx.managedReview`, with
// the launch settings in `reviewOptions`). Reviewer dispatch resolves the Review category and the operator's model
// pools on that word. Held in memory alone it is lost when keryx restarts or the idle cap releases the session, and
// the turn that continues the review carries neither field: the round would finish on other models than it began on.
// This file is the server's own record of what it was told, written when it is told and read back when the session is
// held again. It is not `review.json`, which the agent writes through `keryx review state`.

import { readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseDeskReviewOptions, type DeskReviewOptions } from "../review/session/service";

/**
 * The launch settings a Desktop host sends with a review's turn (`session/prompt` `_meta.keryx.reviewOptions`).
 * `undefined` when the turn carries none; throws on a malformed value, so a host never believes settings were applied
 * that were not. This is the only way the settings reach routing: `review.json` holds a copy the agent wrote.
 */
export function reviewLaunchOptions(value: unknown): DeskReviewOptions | undefined {
  return value === undefined ? undefined : parseDeskReviewOptions(value);
}

/**
 * The review a session runs, as its host started it: `options` when the host sent launch settings with it, and the
 * review's id (`managedReview.reviewId`) so a later turn of the same review can be told apart from another review's.
 */
export interface HostedSessionReview { readonly options?: DeskReviewOptions; readonly reviewId?: string }

const FILE = "review-launch.json";
const REVIEW_ID = /^[a-z0-9][a-z0-9-]*$/;

/**
 * What a managed review turn leaves the session holding. A turn with launch settings replaces them. A turn without
 * them (a Continue, a Resume) keeps the settings the session holds for the SAME review, so a continued round still
 * dispatches its reviewers on the operator's model pools; for another review, or a record that names no review, it
 * holds none, so an earlier review's pools never route a later review's reviewers.
 */
export function hostedReviewForTurn(reviewId: string, options: DeskReviewOptions | undefined, held: HostedSessionReview | undefined): HostedSessionReview {
  if (options) return { options, reviewId };
  if (held?.reviewId === reviewId && held.options) return { options: held.options, reviewId };
  return { reviewId };
}

/** Record the review the host started in the session stored at `dir`. Returns false when it could not be written. */
export function writeHostedSessionReview(dir: string, review: HostedSessionReview): boolean {
  const file = path.join(dir, FILE);
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(temp, `${JSON.stringify({ version: 1, ...(review.reviewId && { reviewId: review.reviewId }), ...(review.options && { options: review.options }) })}\n`, { mode: 0o600 });
    renameSync(temp, file);
    return true;
  } catch {
    // A session with no directory yet, or a read-only store: the word stays in memory for this process's life.
    return false;
  }
}

/**
 * The review recorded for the session stored at `dir`; `undefined` when none was, or when the record does not parse.
 * A record whose settings are unreadable is no record: settings the operator did not choose are never applied.
 */
export function readHostedSessionReview(dir: string): HostedSessionReview | undefined {
  try {
    const raw: unknown = JSON.parse(readFileSync(path.join(dir, FILE), "utf8"));
    if (!raw || typeof raw !== "object" || Reflect.get(raw, "version") !== 1) return undefined;
    const options: unknown = Reflect.get(raw, "options");
    const id: unknown = Reflect.get(raw, "reviewId");
    const reviewId = typeof id === "string" && REVIEW_ID.test(id) ? { reviewId: id } : {};
    return options === undefined ? reviewId : { options: parseDeskReviewOptions(options), ...reviewId };
  } catch {
    return undefined;
  }
}
