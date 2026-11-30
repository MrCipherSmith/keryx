import type { ManagedReviewTarget } from "../review/review-state-id";
import type { DeskRevision, DeskRunKey } from "../review/desk-run-types";

export const SESSION_REVIEWS_METHOD = "_keryx/session_reviews";
export const SESSION_REVIEW_REQUEST_METHOD = "_keryx/session_review_request";
export const SESSION_REVIEW_REQUEST_LIMIT = 2000;

export interface SessionReviewSummary {
  id: string;
  sessionId: string;
  prompt?: string;
  key: DeskRunKey;
  revision: DeskRevision;
}

export function managedReviewTarget(value: unknown): ManagedReviewTarget | undefined {
  if (!value || typeof value !== "object") return;
  const item = value as Partial<ManagedReviewTarget>;
  if (typeof item.reviewId !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(item.reviewId)
    || typeof item.baseSha !== "string" || !/^[a-f0-9]{40}$/.test(item.baseSha)
    || typeof item.headSha !== "string" || !/^[a-f0-9]{40}$/.test(item.headSha)
    || (item.round !== undefined && (!Number.isSafeInteger(item.round) || item.round < 1))) return;
  return { reviewId: item.reviewId, baseSha: item.baseSha, headSha: item.headSha, ...(item.round !== undefined && { round: item.round }) };
}
