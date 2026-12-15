import type { ManagedReviewTarget } from "../review/session/contract";
import type { DeskRunKey } from "../review/desk-run-types";
import { reviewStateId } from "../review/review-state-id";
export type { SessionReviewSummary } from "../review/session/contract";

export const AUTO_REVIEW_ACK_UPDATE = "_keryx/auto_review_ack";
export const SESSION_AUTO_REVIEW_METHOD = "_keryx/session_auto_review";
export const SESSION_REVIEWS_METHOD = "_keryx/session_reviews";
export const SESSION_REVIEW_REQUEST_METHOD = "_keryx/session_review_request";
export const SESSION_REVIEW_REQUEST_LIMIT = 2000;
export const AUTO_REVIEW_UNAVAILABLE = "This Keryx CLI does not support starting Auto review from Desktop. Choose Manual or update the CLI.";

export type AutomaticReviewStart = DeskRunKey & { sessionId: string; baseSha: string; headSha: string };

export function clientStartsAutomaticReview(caps: { _meta?: { keryx?: unknown } } | undefined): boolean {
  const meta = caps?._meta?.keryx;
  return !!meta && typeof meta === "object" && Reflect.get(meta, "automaticReviewStart") === true;
}

/** The client opted in to the correlated, post-claim update. */
export function clientAcceptsAutoReviewAcknowledgement(caps: { _meta?: { keryx?: unknown } } | undefined): boolean {
  const meta = caps?._meta?.keryx;
  return clientStartsAutomaticReview(caps) && !!meta && typeof meta === "object" && Reflect.get(meta, "automaticReviewAcknowledgement") === true;
}

export function automaticReviewStart(value: unknown, sessionId: string, target: ManagedReviewTarget): AutomaticReviewStart | undefined {
  if (!value || typeof value !== "object") return;
  const { repo, viewer, repositoryId, number, baseSha, headSha, sessionId: owner } = value as Partial<AutomaticReviewStart>;
  if (owner !== sessionId || baseSha !== target.baseSha || headSha !== target.headSha || typeof repo !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(repo)
    || typeof viewer !== "string" || !/^[a-z0-9][a-z0-9-]{0,38}$/i.test(viewer)
    || typeof repositoryId !== "string" || !/^[a-z0-9_+=/-]{1,128}$/i.test(repositoryId)
    || typeof number !== "number" || !Number.isSafeInteger(number) || number < 1
    || target.reviewId !== reviewStateId(repo, number, viewer)) return;
  return { sessionId, repo, viewer, repositoryId, number, baseSha, headSha };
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

export type AutoReviewBinding = AutomaticReviewStart & ManagedReviewTarget & {
  round: number; generation: string; attemptId?: string;
};
export type AutoReviewAction = "pause" | "continue" | "stop";
export type AutoReviewStatus = {
  binding: AutoReviewBinding;
  state: "running" | "paused" | "stopped" | "complete" | "interrupted";
  stage: string;
  startedAt: number;
  deadline: number;
  elapsedMs: number;
  remainingMs: number;
  requests: number;
  reportedTokens?: number;
  reservedTokens?: number;
  remainingTokens?: number;
  waves?: number;
  maxWaves?: number;
  assignments?: { verified: number; pending: number; total: number };
  coverage?: { verified: number; total: number };
  lastProgressAt?: number;
  reason?: string;
  actions: AutoReviewAction[];
};

/** Only the full generation and target binding can address a checkpoint control. */
export function matchesAutoReviewBinding(value: unknown, expected: AutoReviewBinding): boolean {
  if (!value || typeof value !== "object") return false;
  return Object.entries(expected).every(([key, field]) => Reflect.get(value, key) === field) &&
    Reflect.get(value, "attemptId") === expected.attemptId;
}
