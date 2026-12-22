import { expect, test } from "bun:test";
import type { DeskRun } from "../../../../src/review/desk-run-types";
import type { ReviewAttemptSummary, ReviewSummary } from "../../../../src/review/review-entity";
import type { ReviewCard } from "./types";
import {
  canContinueSessionAttempt, canContinueSessionReview, canContinueSessionRun, canRestartSavedRound, canRestartSessionReview,
  canRestartSessionRun, canStopSessionRun, isAbandonedAttempt, savedRoundDeadline, savedRoundId, sessionLinkReviewTarget,
} from "./sessionReviewControl";

const base = "b".repeat(40);
const head = "a".repeat(40);
const key = { repo: "org/project", repositoryId: "RID", viewer: "Me", number: 12 };
const run: DeskRun = {
  id: "run-1", source: "session", sessionId: "session-1", state: "partial", phase: "Session review paused", reason: "",
  baseSha: base, headSha: head, createdAt: "2026-11-20T00:00:00Z", startedAt: null, finishedAt: "2026-11-20T00:10:00Z", result: null,
};
const attempt: ReviewAttemptSummary = {
  id: "org-project-12-me#2", round: 2, savedRound: 2, previousRunId: null, source: "session", sessionId: "session-1", state: "cancelled",
  baseSha: base, headSha: head, reviewed: null, coverage: null, findings: null, verdict: null, publication: null, decision: null,
  flowId: null, tokens: null, awaitingAnswer: false, archived: false, createdAt: "2026-11-20T00:00:00Z", finishedAt: null,
};
const review = {
  id: "review", number: 12, sessionId: "session-1", runId: attempt.id, state: "stopped", archived: false, publication: null,
  card: { number: 12, state: "open", baseSha: base, headSha: head } as ReviewCard, rounds: [{ number: 2, attempts: [attempt] }],
} as unknown as ReviewSummary;

test("only a running session attempt with a session is stopped through its session", () => {
  expect(canStopSessionRun({ ...run, state: "running" })).toBe(true);
  expect(canStopSessionRun({ ...run, state: "queued" })).toBe(true);
  expect(canStopSessionRun(run)).toBe(false);
  expect(canStopSessionRun({ ...run, state: "running", sessionId: undefined } as DeskRun)).toBe(false);
  // A worker attempt keeps its desk-run cancel.
  expect(canStopSessionRun({ ...run, state: "running", source: "manual" })).toBe(false);
});

test("a paused or stopped session attempt continues; running, abandoned, decided, published or finished ones do not", () => {
  expect(canContinueSessionRun(run)).toBe(true);
  expect(canContinueSessionRun({ ...run, state: "cancelled" })).toBe(true);
  expect(canContinueSessionRun({ ...run, state: "running" })).toBe(false);
  expect(canContinueSessionRun({ ...run, state: "skipped" })).toBe(false);
  expect(canContinueSessionRun({ ...run, phase: "Session review abandoned" })).toBe(false);
  expect(canContinueSessionRun({ ...run, closure: "closed" })).toBe(false);
  expect(canContinueSessionRun({ ...run, decision: { action: "archive", reason: "", at: "" } })).toBe(false);
  expect(canContinueSessionRun({ ...run, decision: { action: "restore", reason: "", at: "" } })).toBe(true);
  expect(canContinueSessionRun({ ...run, publication: "published" })).toBe(false);
  expect(canContinueSessionRun({ ...run, source: "manual" })).toBe(false);
  // A partial run with a reviewed result is a finished (partial coverage) result, not a paused round.
  expect(canContinueSessionRun({ ...run, result: { reviewed: { baseSha: base, headSha: head }, verdict: null, coverage: "partial",
    findings: { blocker: 0, major: 0, minor: 0, info: 0 }, report: "" } })).toBe(false);

  expect(canContinueSessionAttempt(attempt)).toBe(true);
  expect(canContinueSessionAttempt({ ...attempt, state: "running" })).toBe(false);
  expect(canContinueSessionAttempt({ ...attempt, state: "skipped" })).toBe(false);
  expect(canContinueSessionAttempt({ ...attempt, sessionTimeExpired: true })).toBe(false);
  expect(canContinueSessionAttempt({ ...attempt, archived: true })).toBe(false);
  expect(canContinueSessionAttempt({ ...attempt, decision: "close" })).toBe(false);
  expect(isAbandonedAttempt({ state: "partial", reason: "Round abandoned by a fresh restart" })).toBe(true);
  // The CLI projects an abandoned round as `cancelled`, like a paused one, and says why in its reason.
  const replaced = { ...attempt, reason: "Replaced by a fresh round of this review." } as ReviewAttemptSummary;
  expect(isAbandonedAttempt(replaced)).toBe(true);
  expect(canContinueSessionAttempt(replaced)).toBe(false);
  expect(canRestartSavedRound(replaced)).toBe(false);
  expect(canContinueSessionReview(review, replaced)).toBe(false);
  expect(canRestartSessionReview(review, replaced)).toBe(false);
  expect(canContinueSessionRun({ ...run, state: "cancelled", reason: "Replaced by a fresh round of this review." })).toBe(false);
});

test("Restart is offered for a session round that is not running and not finished for good", () => {
  expect(canRestartSessionRun(run)).toBe(true);
  expect(canRestartSessionRun({ ...run, state: "failed" })).toBe(true);
  expect(canRestartSessionRun({ ...run, state: "budget" })).toBe(true);
  expect(canRestartSessionRun({ ...run, state: "running" })).toBe(false);
  expect(canRestartSessionRun({ ...run, state: "completed" })).toBe(false);
  expect(canRestartSessionRun({ ...run, state: "skipped" })).toBe(false);
  expect(canRestartSessionRun({ ...run, publication: "published" })).toBe(false);
  // An interrupted round restarts whatever its settled attempt says.
  expect(canRestartSessionRun({ ...run, state: "running" }, true)).toBe(true);

  expect(canRestartSavedRound(attempt)).toBe(true);
  expect(canRestartSavedRound({ ...attempt, state: "running" })).toBe(false);
  expect(canRestartSavedRound({ ...attempt, state: "running" }, true)).toBe(true);
  expect(canRestartSavedRound({ ...attempt, state: "completed", coverage: "partial" })).toBe(true);
  expect(canRestartSavedRound({ ...attempt, state: "completed" })).toBe(false);
});

test("the Reviews panel continues a stopped session Review and restarts it on the same revision only", () => {
  expect(canContinueSessionReview(review, attempt)).toBe(true);
  expect(canContinueSessionReview({ ...review, state: "interrupted" }, attempt)).toBe(false);
  expect(canContinueSessionReview({ ...review, sessionId: "other" }, attempt)).toBe(false);
  expect(canContinueSessionReview({ ...review, card: null }, attempt)).toBe(false);

  for (const state of ["stopped", "interrupted", "time_expired"] as const) expect(canRestartSessionReview({ ...review, state }, attempt)).toBe(true);
  expect(canRestartSessionReview({ ...review, state: "running" }, attempt)).toBe(false);
  expect(canRestartSessionReview({ ...review, state: "closed" }, attempt)).toBe(false);
  expect(canRestartSessionReview({ ...review, state: "ready" }, { ...attempt, state: "completed", coverage: "partial" })).toBe(true);
  expect(canRestartSessionReview({ ...review, state: "ready" }, { ...attempt, state: "completed", coverage: "complete" })).toBe(false);
  // The pull request moved: that is a new round, not a restart.
  expect(canRestartSessionReview({ ...review, card: { ...review.card!, headSha: "c".repeat(40) } }, attempt)).toBe(false);
  expect(canRestartSessionReview(review, { ...attempt, source: "manual" })).toBe(false);
});

test("a continue turn's managed target names the saved round, or the review with no round for a run-store attempt", () => {
  expect(savedRoundId("org-project-12-me#3")).toEqual({ reviewId: "org-project-12-me", round: 3 });
  expect(savedRoundId("1b4e28ba-2fa1-11d2-883f-0016d3cca427")).toBeUndefined();
  const revision = { baseSha: base, headSha: head };
  expect(sessionLinkReviewTarget({ id: "org-project-12-me#3", key, revision })).toEqual({ reviewId: "org-project-12-me", round: 3, baseSha: base, headSha: head });
  expect(sessionLinkReviewTarget({ id: "run-1", key, revision, joinedRound: attempt })).toEqual({ reviewId: "org-project-12-me", round: 2, baseSha: base, headSha: head });
  expect(sessionLinkReviewTarget({ id: "run-1", key, revision })).toEqual({ reviewId: "org-project-12-me", baseSha: base, headSha: head });
});

test("a saved round's continue keeps the round's own deadline and refuses an expired one", () => {
  const opened = Date.now() - 10_000;
  expect(savedRoundDeadline({ createdAt: new Date(opened).toISOString(), sessionBudget: {} })).toBeUndefined();
  expect(savedRoundDeadline({ createdAt: new Date(opened).toISOString(), sessionBudget: { maxMinutes: 2 } })).toBe(opened + 120_000);
  expect(() => savedRoundDeadline({ createdAt: new Date(opened - 3 * 60_000).toISOString(), sessionBudget: { maxMinutes: 2 } })).toThrow("expired");
});
