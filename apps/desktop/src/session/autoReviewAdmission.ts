import { AUTO_REVIEW_ACK_UPDATE, type AutoReviewBinding } from "../../../../src/acp/session-reviews-contract";
import type { AutomaticReviewStart } from "../../../../src/acp/session-reviews-contract";
import type { ManagedReviewTarget } from "../../../../src/review/review-state-id";

type Expected = AutomaticReviewStart & ManagedReviewTarget & { generation?: string; attemptId?: string };
export function matchesAdmission(sessionId: string, update: unknown, requestId: string, action: "start" | "continue", expected: Expected): boolean {
  if (!update || typeof update !== "object") return false;
  const u = update as { sessionUpdate?: unknown; requestId?: unknown; action?: unknown; binding?: unknown };
  if (sessionId !== expected.sessionId || u.sessionUpdate !== AUTO_REVIEW_ACK_UPDATE || u.requestId !== requestId || u.action !== action || !u.binding || typeof u.binding !== "object") return false;
  const b = u.binding as Partial<AutoReviewBinding>;
  if (typeof b.generation !== "string" || !b.generation || !Number.isSafeInteger(b.round) || (b.round ?? 0) < 1 ||
      (b.attemptId !== undefined && (typeof b.attemptId !== "string" || !b.attemptId))) return false;
  const keys = ["sessionId", "repo", "viewer", "repositoryId", "number", "baseSha", "headSha", "reviewId"] as const;
  if (!keys.every(key => b[key] === expected[key]) || (expected.round !== undefined && b.round !== expected.round)) return false;
  return action === "start" ? b.attemptId === undefined :
    (expected.generation !== undefined && b.generation !== expected.generation && b.attemptId === expected.attemptId);
}
