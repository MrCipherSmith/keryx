import { parseDeskReviewOptions, type DeskReviewOptions } from "../review/desk-run-options";
import type { ManagedReviewTarget } from "../review/session/contract";
export type { SessionReviewSummary } from "../review/session/contract";

export const SESSION_REVIEWS_METHOD = "_keryx/session_reviews";
export const SESSION_REVIEW_REQUEST_METHOD = "_keryx/session_review_request";
export const SESSION_REVIEW_REQUEST_LIMIT = 2000;

export function managedReviewTarget(value: unknown): ManagedReviewTarget | undefined {
  if (!value || typeof value !== "object") return;
  const item = value as Partial<ManagedReviewTarget>;
  if (typeof item.reviewId !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(item.reviewId)
    || typeof item.baseSha !== "string" || !/^[a-f0-9]{40}$/.test(item.baseSha)
    || typeof item.headSha !== "string" || !/^[a-f0-9]{40}$/.test(item.headSha)
    || (item.round !== undefined && (!Number.isSafeInteger(item.round) || item.round < 1))) return;
  return { reviewId: item.reviewId, baseSha: item.baseSha, headSha: item.headSha, ...(item.round !== undefined && { round: item.round }) };
}

/**
 * The launch settings a Desktop host sends with a review's turn (`session/prompt` `_meta.keryx.reviewOptions`).
 * `undefined` when the turn carries none; throws on a malformed value, so a host never believes settings were applied
 * that were not. This is the only way the settings reach routing: `review.json` holds a copy the agent wrote.
 */
export function reviewLaunchOptions(value: unknown): DeskReviewOptions | undefined {
  return value === undefined ? undefined : parseDeskReviewOptions(value);
}
