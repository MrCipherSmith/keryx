import { autoReviewDeadline, type AutoReviewCheckpoint } from "./automatic-review-checkpoint";
import type { AutoReviewBinding, AutoReviewStatus } from "./session-reviews-contract";

export const AUTO_REVIEW_OPERATOR_PAUSE = "Auto review paused by the operator.";
export const AUTO_REVIEW_OPERATOR_STOP = "Auto review stopped by the operator.";

export function autoReviewBinding(run: AutoReviewCheckpoint): AutoReviewBinding {
  return { ...run.start, ...run.target, generation: run.generation,
    ...(run.package && { attemptId: run.package.attemptId }) };
}

/** Do not turn workspace estimates or missing usage into verified coverage or zero spend. */
export function autoReviewStatus(run: AutoReviewCheckpoint, context: {
  now: number; ownTurn: boolean; sessionBusy: boolean; writable: boolean; hostMaxTokens?: number | undefined;
}): AutoReviewStatus {
  const { progress } = run;
  const { counters } = progress;
  const state = progress.lastDecision === "running" && !context.ownTurn ? "interrupted" : progress.lastDecision;
  const deadline = autoReviewDeadline(run);
  const elapsedMs = Math.max(0, (progress.settledAt ?? context.now) - progress.startedAt);
  const remainingMs = Math.max(0, deadline - context.now);
  const tokenCap = Math.min(run.settings.maxTokens ?? Infinity, context.hostMaxTokens ?? Infinity);
  const actions: AutoReviewStatus["actions"] = [];
  if (context.writable && state !== "stopped" && state !== "complete") {
    if (context.ownTurn && state === "running") actions.push("pause");
    if (!context.sessionBusy && (state === "paused" || state === "interrupted") && run.package && remainingMs > 0) actions.push("continue");
    if (context.ownTurn || !context.sessionBusy) actions.push("stop");
  }
  const uncertain = progress.journal?.some(entry => entry.state === "started" || entry.state === "writing");
  const reason = progress.stopReason ?? (!context.ownTurn && uncertain
    ? "An Auto assignment may have run without a confirmed result. Uncertain assignments will not be replayed." : undefined) ?? (state === "interrupted" ? "No active Auto turn owns this checkpoint."
    : state === "paused" && remainingMs === 0 ? "Time limit reached."
    : state === "paused" && !run.package ? "No verified package is bound to this checkpoint."
    : state === "paused" ? "The turn ended before the review completed." : undefined);
  return {
    binding: autoReviewBinding(run), state, stage: progress.stage, deadline, startedAt: progress.startedAt, elapsedMs, remainingMs,
    requests: counters.requests, actions,
    ...(progress.usageReported || counters.tokens > 0 ? { reportedTokens: counters.tokens } : {}),
    ...(progress.reservedTokens !== undefined && { reservedTokens: progress.reservedTokens }),
    ...(tokenCap !== Infinity && { remainingTokens: Math.max(0, tokenCap - counters.tokens - (progress.reservedTokens ?? 0)) }),
    ...(progress.dispatchWaves !== undefined && { waves: progress.dispatchWaves }),
    ...(run.settings.maxWaves !== undefined && { maxWaves: run.settings.maxWaves }),
    ...(progress.verifiedSlices && { coverage: progress.verifiedSlices }),
    ...(progress.verifiedAssignments && { assignments: progress.verifiedAssignments }),
    ...(progress.lastProgressAt !== undefined && { lastProgressAt: progress.lastProgressAt }),
    ...(reason && { reason }),
  };
}
