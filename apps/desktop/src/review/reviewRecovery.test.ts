import { expect, test } from "bun:test";
import type { ReviewAttemptSummary, ReviewsSnapshot, ReviewSummary } from "../../../../src/review/review-entity";
import type { ReviewCard } from "./types";
import { resumeReviewRound } from "./reviewRecovery";

const key = { viewer: "operator", repo: "org/repo", repositoryId: "repo", number: 42 };
const runId = "org-repo-42-operator#3";
const attempt = { id: runId, round: 4, source: "session", sessionBudget: {}, state: "running", baseSha: "a".repeat(40), headSha: "b".repeat(40) } as ReviewAttemptSummary;
const review = { id: "review", number: 42, sessionId: "original", runId, state: "interrupted", latestRound: 4,
  card: { number: key.number, state: "open", baseSha: attempt.baseSha, headSha: attempt.headSha } as ReviewCard,
  rounds: [{ number: 4, attempts: [attempt] }] } as ReviewSummary;

async function rejection(result: Promise<void>): Promise<string> {
  try { await result; } catch (error) { return String(error); }
  throw new Error("Expected resume to be refused");
}

function fixture(update?: Partial<ReviewSummary>, available = true) {
  const messages: string[] = [];
  const holds: string[] = [];
  const session = {
    loadSession: async (id: string, options?: { holdForCaller?: boolean }) => { expect(options?.holdForCaller).toBe(true); holds.push(id); return available; },
    sendPrompt: (message: string, id?: string) => { expect(id).toBe("original"); messages.push(message); return true; },
    releaseHold: (id: string) => { expect(id).toBe(holds.pop()!); },
  };
  const read = async (): Promise<ReviewsSnapshot> => ({ version: 1, ...key, repositories: [key.repo], warnings: [], fetchedAt: new Date().toISOString(), reviews: [{ ...review, ...update }] });
  return { session, read, messages, holds };
}

test("resume sends one continuation to the leased origin using the durable round id and range", async () => {
  const { session, read, messages, holds } = fixture({ state: "running" });
  await resumeReviewRound(session, key, review, read);
  expect(holds).toEqual([]);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("Resume round 3");
  expect(messages[0]).toContain("state show --review org-repo-42-operator");
  expect(messages[0]).toContain(attempt.headSha);
  expect(messages[0]).not.toContain("state open");
});

test("a moved PR head still resumes the interrupted round at its saved range", async () => {
  const pushed = "c".repeat(40);
  const { session, read, messages } = fixture({
    state: "running", card: { headSha: pushed, baseSha: attempt.baseSha } as ReviewCard,
    freshness: { kind: "behind", commits: 1, rewritten: false },
  });
  const sent: unknown[] = [];
  await resumeReviewRound({ ...session, sendManagedReviewPrompt: (text, sessionId, target) => {
    messages.push(text);
    sent.push({ sessionId, target });
    return true;
  } }, key, review, read);
  expect(sent).toEqual([{ sessionId: "original", target: {
    reviewId: "org-repo-42-operator", round: 3, baseSha: attempt.baseSha, headSha: attempt.headSha,
  } }]);
  expect(messages[0]).not.toContain(pushed);
  expect(messages[0]).not.toContain("state open");
});

test("a missing saved reviewer model sends no turn; restoring the model resumes the same round and exact SHA", async () => {
  const pendingModels = [{ provider: "openai-codex", model: "saved-model" }];
  const saved = { ...attempt, pendingModels };
  const interrupted = { ...review, rounds: [{ ...review.rounds[0]!, attempts: [saved] }] };
  const { session, read, messages, holds } = fixture(interrupted);
  expect(await rejection(resumeReviewRound(session, key, interrupted, read,
    () => [{ provider: "openai-codex", model: "current-model" }]))).toContain("openai-codex/saved-model");
  expect(messages).toEqual([]);
  expect(holds).toEqual([]);
  const dispatched: unknown[] = [];
  await resumeReviewRound({ ...session, sendManagedReviewPrompt: (text, sessionId, target) => {
    messages.push(text);
    dispatched.push({ sessionId, target });
    return true;
  } }, key, interrupted, read, () => pendingModels);
  expect(dispatched).toEqual([{ sessionId: "original", target: {
    reviewId: "org-repo-42-operator", round: 3, baseSha: saved.baseSha, headSha: saved.headSha,
  } }]);
  expect(messages[0]).toContain("Keep the current round and its existing publication settings.");
  expect(holds).toEqual([]);
});

test("a settled or replaced round, an unavailable lease and a busy origin cannot start another turn", async () => {
  for (const update of [{ state: "ready" }, { runId: "other" }, { sessionId: "different" }, { card: null }] as const) {
    const { session, read, messages, holds } = fixture(update);
    expect(await rejection(resumeReviewRound(session, key, review, read))).toContain("round changed");
    expect(messages).toEqual([]);
    expect(holds).toEqual([]);
  }
  const locked = fixture({}, false);
  expect(await rejection(resumeReviewRound(locked.session, key, review, locked.read))).toContain("Could not open");
  expect(locked.messages).toEqual([]);
  const busy = fixture();
  busy.session.sendPrompt = () => false;
  expect(await rejection(resumeReviewRound(busy.session, key, review, busy.read))).toContain("running a turn");
  expect(busy.holds).toEqual([]);
});


test("a historical round with an unverified or unenforceable token cap sends no continuation", async () => {
  for (const limit of [undefined, 8000]) {
    const source = { ...attempt };
    if (limit === undefined) delete source.sessionBudget;
    else source.sessionBudget = { maxTokens: limit };
    const capped = fixture({ rounds: [{ ...review.rounds[0]!, attempts: [source] }] });
    expect(await rejection(resumeReviewRound(capped.session, key, review, capped.read))).toContain(limit === undefined ? "budget" : "token limit");
    expect(capped.messages).toEqual([]);
    expect(capped.holds).toEqual([]);
  }
});


test("a timed round keeps its original deadline after restart, including time spent acquiring the session", async () => {
  const opened = Date.now() - 10_000;
  const timed = { ...attempt, sessionBudget: { maxMinutes: 2 }, createdAt: new Date(opened).toISOString() };
  const saved = { ...review, rounds: [{ ...review.rounds[0]!, attempts: [timed] }] };
  const current = fixture(saved);
  let sent = 0;
  const session = { ...current.session, sendDeadlinePrompt: (_: string, id: string, deadline: number) => {
    expect(id).toBe("original");
    expect(deadline).toBe(opened + 120_000);
    sent++;
    return true;
  } };
  await resumeReviewRound(session, key, saved, current.read);
  expect(sent).toBe(1);
  expect(current.messages).toEqual([]);
  const now = Date.now;
  try {
    const elapsed = async () => {
      Date.now = () => opened + 120_001;
      return current.read();
    };
    expect(await rejection(resumeReviewRound(session, key, saved, elapsed))).toContain("expired");
  } finally { Date.now = now; }
  expect(await rejection(resumeReviewRound(current.session, key, saved, current.read))).toContain("time limit");
  expect(sent).toBe(1);
});


test("Continue on a paused (stopped) session round sends a managed review turn naming the round, so a Stop pauses it again", async () => {
  const paused = { ...attempt, sessionId: "original", state: "cancelled" } as ReviewAttemptSummary;
  const stopped = { ...review, state: "stopped", rounds: [{ ...review.rounds[0]!, attempts: [paused] }] } as ReviewSummary;
  const current = fixture(stopped);
  const sent: unknown[] = [];
  await resumeReviewRound({ ...current.session, sendManagedReviewPrompt: (text, sessionId, target) => {
    current.messages.push(text);
    sent.push({ sessionId, target });
    return true;
  } }, key, stopped, current.read);
  expect(sent).toEqual([{ sessionId: "original", target: { reviewId: "org-repo-42-operator", round: 3, baseSha: paused.baseSha, headSha: paused.headSha } }]);
  expect(current.messages[0]).toContain("Resume round 3");
  expect(current.holds).toEqual([]);
});

test("a paused round the run store holds continues under the pull request's review id with its saved budget from settings", async () => {
  const stored = { ...attempt, sessionId: "original", id: "1b4e28ba-2fa1-11d2-883f-0016d3cca427", state: "partial", reviewed: null, sessionBudget: undefined,
    settings: { mode: "auto", adaptive: true, modelPools: { strong: [], middle: [], light: [] } } } as unknown as ReviewAttemptSummary;
  const stopped = { ...review, state: "stopped", runId: stored.id, rounds: [{ ...review.rounds[0]!, attempts: [stored] }] } as ReviewSummary;
  const current = fixture(stopped);
  const sent: unknown[] = [];
  await resumeReviewRound({ ...current.session, sendManagedReviewPrompt: (_text, sessionId, target) => { sent.push({ sessionId, target }); return true; } },
    key, stopped, current.read);
  expect(sent).toEqual([{ sessionId: "original", target: { reviewId: "org-repo-42-operator", baseSha: stored.baseSha, headSha: stored.headSha } }]);
});

test("a stopped round that is abandoned, finished or running again cannot be continued", async () => {
  for (const state of ["skipped", "completed", "running"] as const) {
    const other = { ...attempt, sessionId: "original", state } as ReviewAttemptSummary;
    const stopped = { ...review, state: "stopped", rounds: [{ ...review.rounds[0]!, attempts: [other] }] } as ReviewSummary;
    const current = fixture(stopped);
    expect(await rejection(resumeReviewRound(current.session, key, stopped, current.read))).toContain("cannot be resumed");
    expect(current.messages).toEqual([]);
  }
  // The round was continued or restarted elsewhere in the meantime.
  const paused = { ...attempt, sessionId: "original", state: "cancelled" } as ReviewAttemptSummary;
  const stopped = { ...review, state: "stopped", rounds: [{ ...review.rounds[0]!, attempts: [paused] }] } as ReviewSummary;
  const moved = fixture({ ...stopped, state: "running" });
  expect(await rejection(resumeReviewRound(moved.session, key, stopped, moved.read))).toContain("round changed");
  expect(moved.messages).toEqual([]);
});

test("the deadline minted before the initial turn takes precedence over the round creation timestamp", async () => {
  const opened = Date.now() - 10_000;
  const originalDeadline = opened + 60_000;
  const timed = { ...attempt, sessionBudget: { maxMinutes: 2 }, createdAt: new Date(opened).toISOString(), sessionDeadline: new Date(originalDeadline).toISOString() };
  const saved = { ...review, rounds: [{ ...review.rounds[0]!, attempts: [timed] }] };
  const current = fixture(saved);
  let sent = false;
  await resumeReviewRound({ ...current.session, sendDeadlinePrompt: (_text, _id, deadline) => {
    expect(deadline).toBe(originalDeadline);
    sent = true;
    return true;
  } }, key, saved, current.read);
  expect(sent).toBe(true);
});
