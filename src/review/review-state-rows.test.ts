import { describe, expect, test } from "bun:test";
import { attemptRoundLabel, summarizeReview, type ReviewAttemptSummary, type ReviewRow } from "./review-entity";
import type { ReviewRecord, ReviewRound } from "./review-state";
import type { DeskRun } from "./desk-run-types";
import { mergeReviewStateRows, recordMatches, roundAttempts, savedRoundPass, withSessionRounds } from "./review-state-rows";
import { deskOptionsKey } from "./desk-run-options";

const sha = (c: string) => c.repeat(40);

function v2Attempt(overrides: Partial<ReviewAttemptSummary> = {}): ReviewAttemptSummary {
  return {
    id: "run-1", round: 1, previousRunId: null, state: "partial", source: "manual",
    baseSha: sha("a"), headSha: sha("b"), reviewed: { baseSha: sha("a"), headSha: sha("b") },
    coverage: "partial", findings: { blocker: 0, major: 0, minor: 0, info: 0 }, verdict: null,
    publication: null, decision: null, flowId: null, tokens: 100, awaitingAnswer: false, archived: false,
    createdAt: "2026-11-24T17:02:00.000Z", finishedAt: "2026-11-24T17:03:00.000Z",
    ...overrides,
  };
}
function v2Row(attempts: ReviewAttemptSummary[]): ReviewRow {
  return { id: "review-v2", repositoryId: "gid", number: 12, viewer: "me", closedAt: null, onHeadMove: "ask", attempts };
}
function round(overrides: Partial<ReviewRound> = {}): ReviewRound {
  return {
    number: 1, baseSha: sha("a"), headSha: sha("b"), settingsKey: null, state: "planning", previousRound: null,
    package: null, sessionId: "session-1", sessions: [], plan: null, reviewers: [], usage: { tokens: 0, costUsd: null },
    findings: null, verdict: null, openedAt: "2026-11-26T09:00:00.000Z", updatedAt: "2026-11-26T09:00:00.000Z",
    ...overrides,
  };
}
function record(rounds: ReviewRound[], overrides: Partial<ReviewRecord> = {}): ReviewRecord {
  return {
    schema: "keryx.review", version: 1, id: "org-repo-12-me",
    pr: { repo: "org/repo", number: 12, url: "https://github.com/org/repo/pull/12", repositoryId: "gid" },
    viewer: "me", state: "reviewing", onHeadMove: "ask", source: "desktop",
    createdAt: "2026-11-26T09:00:00.000Z", updatedAt: "2026-11-26T09:00:00.000Z", rounds, publications: [],
    ...overrides,
  };
}

describe("review.json rounds join the Reviews list", () => {
  test("a retry of a v2 Review in a live session puts the card in Running", () => {
    const [row] = mergeReviewStateRows([v2Row([v2Attempt()])], [record([round()])], "gid", "me");
    const summary = summarizeReview(row!, null);
    expect(summary.state).toBe("running");
    expect(summary.sessionId).toBe("session-1");
    expect(summary.latestRound).toBe(1);
    expect(summary.rounds).toHaveLength(1);
    expect(summary.rounds[0]!.attempts.map(attempt => attempt.id)).toEqual(["org-repo-12-me#1", "run-1"]);
  });

  test("a session review with no v2 attempts gets its own row", () => {
    const rows = mergeReviewStateRows([], [record([round()])], "gid", "me");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "org-repo-12-me", number: 12, repositoryId: "gid", viewer: "me" });
    expect(summarizeReview(rows[0]!, null).state).toBe("running");
  });

  test("a ready round is a finished result with its findings; a published one reads published", () => {
    const ready = round({ state: "ready", findings: { blocker: 1, major: 2, minor: 0, info: 0, carried: 0, rechecked: 0 }, usage: { tokens: 50, costUsd: null } });
    const [attempt] = roundAttempts(record([ready]));
    expect(attempt).toMatchObject({ state: "completed", reviewed: { baseSha: sha("a"), headSha: sha("b") }, findings: { blocker: 1, major: 2, minor: 0, info: 0 }, publication: "pending", tokens: 50 });
    const published = record([ready], { publications: [{ round: 1, headSha: sha("b"), verdict: "comment", at: "2026-11-26T10:00:00.000Z" }] });
    expect(summarizeReview(mergeReviewStateRows([], [published], "gid", "me")[0]!, null).state).toBe("published");
  });

  test("a paused round reads stopped", () => {
    expect(summarizeReview(mergeReviewStateRows([], [record([round({ state: "paused" })])], "gid", "me")[0]!, null).state).toBe("stopped");
  });

  test("an abandoned round is a finished cancelled attempt that says it was replaced, never running or resumable", () => {
    const abandoned = round({ state: "abandoned", updatedAt: "2026-11-26T09:30:00.000Z" });
    const fresh = round({ number: 2, previousRound: 1, state: "dispatching", openedAt: "2026-11-26T09:30:00.000Z", updatedAt: "2026-11-26T09:30:00.000Z" });
    const [attempt] = roundAttempts(record([abandoned, fresh]));
    expect(attempt).toMatchObject({ round: 1, state: "cancelled", finishedAt: "2026-11-26T09:30:00.000Z", reviewed: null, publication: null });
    expect(attempt!.reason).toMatch(/fresh round/);
    const summary = summarizeReview(mergeReviewStateRows([], [record([abandoned, fresh])], "gid", "me")[0]!, null);
    expect(summary.state).toBe("running");
    expect(summary.rounds.flatMap(r => r.attempts).filter(a => a.state === "running")).toHaveLength(1);
  });

  test("a stored session draft joined to an abandoned round reads cancelled, not interrupted or running", () => {
    const stored = v2Attempt({ id: "draft-1", source: "session", state: "partial", reviewed: null, coverage: null, findings: null, finishedAt: "2026-11-26T09:10:00.000Z",
      createdAt: "2026-11-26T09:00:00.000Z" });
    const abandoned = round({ state: "abandoned", updatedAt: "2026-11-26T09:30:00.000Z" });
    const fresh = round({ number: 2, previousRound: 1, state: "planning", openedAt: "2026-11-26T09:30:00.000Z", updatedAt: "2026-11-26T09:30:00.000Z" });
    const [row] = mergeReviewStateRows([v2Row([stored])], [record([abandoned, fresh])], "gid", "me");
    const draft = row!.attempts.find(attempt => attempt.id === "draft-1");
    expect(draft).toMatchObject({ state: "cancelled", finishedAt: "2026-11-26T09:10:00.000Z", awaitingAnswer: false });
    expect(draft!.reason).toMatch(/fresh round/);
  });

  test("a saved single-reviewer verdict has partial coverage even without a reviewer assignment plan", () => {
    const settingsKey = deskOptionsKey({ mode: "manual", adaptive: false, orchestrator: false, modelPools: { strong: [], middle: [], light: [] } });
    const solo = round({ state: "ready", settingsKey, verdict: "approve", usage: { tokens: 0, costUsd: 0 },
      findings: { blocker: 0, major: 0, minor: 0, info: 0, carried: 0, rechecked: 0 } });
    expect(roundAttempts(record([solo]))[0]).toMatchObject({
      state: "completed", coverage: "partial", verdict: "approve", findings: { blocker: 0, major: 0, minor: 0, info: 0 }, tokens: 0, costUsd: 0,
    });
  });

  test("a round over a new range is numbered after the Review's stored rounds", () => {
    const worker = v2Row([v2Attempt(), v2Attempt({ id: "run-2", round: 2, headSha: sha("d") })]);
    const [row] = mergeReviewStateRows([worker], [record([round({ headSha: sha("c") })])], "gid", "me");
    expect(row!.attempts.map(attempt => attempt.round)).toEqual([1, 2, 3]);
  });

  test("mixed histories follow the time each round opened and retain the durable IDs", () => {
    const scheduled = v2Attempt({ source: "scheduled", state: "failed", reviewed: null, headSha: sha("c"), previousRunId: "predecessor" });
    const session = record([round()]);
    for (const sessionFirst of [true, false]) {
      const worker = { ...scheduled, createdAt: sessionFirst ? "2026-11-27T12:00:00.000Z" : "2026-11-25T12:00:00.000Z" };
      const [row] = mergeReviewStateRows([v2Row([worker])], [session], "gid", "me");
      const summary = summarizeReview(row!, null);
      const ids = summary.rounds.map(r => [r.number, r.headSha, r.attempts[0]!.id]);
      const sessionRound = [sessionFirst ? 1 : 2, sha("b"), session.id + "#1"];
      const workerRound = [sessionFirst ? 2 : 1, sha("c"), worker.id];
      expect(ids).toEqual(sessionFirst ? [workerRound, sessionRound] : [sessionRound, workerRound]);
      expect(summary).toMatchObject({ latestRound: 2, source: sessionFirst ? "scheduled" : "session" });
      expect(row!.attempts.find(a => a.id === worker.id)?.previousRunId).toBe("predecessor");
      if (!sessionFirst) expect(summary.runId).toBe(session.id + "#1");
      expect(worker.round).toBe(1);
    }
  });

  test("each settings revision on identical SHAs retains its own round", () => {
    const first = round({ state: "ready", settingsKey: "solo" });
    const second = round({ number: 2, settingsKey: "team", previousRound: 1, openedAt: "2026-11-26T11:00:00.000Z" });
    for (const stored of [[], [v2Row([v2Attempt()])]]) {
      const [row] = mergeReviewStateRows(stored, [record([first, second])], "gid", "me");
      const summary = summarizeReview(row!, null);
      expect(summary.latestRound).toBe(2);
      expect(summary.rounds).toHaveLength(2);
    }
  });

  test("records of another repository or viewer are left out", () => {
    expect(recordMatches(record([round()]), "org/repo", "gid", "me")).toBe(true);
    expect(recordMatches(record([round()]), "org/repo", "other", "me")).toBe(false);
    expect(recordMatches(record([round()]), "org/repo", "gid", "someone")).toBe(false);
    expect(recordMatches(record([round()], { pr: { repo: "Org/Repo", number: 12, url: "u" } }), "org/repo", "gid", "me")).toBe(true);
  });

  test("a round whose package is registered as a session attempt is one attempt, with the report's coverage and review.json's verdict and tokens", () => {
    const stored = v2Attempt({ id: "attempt-1", source: "session", state: "completed", coverage: "complete", tokens: null, publication: "pending",
      findings: { blocker: 0, major: 0, minor: 2, info: 5 }, sessionId: "session-1", createdAt: "2026-11-26T09:20:00.000Z", finishedAt: "2026-11-26T09:25:00.000Z" });
    const ready = round({ state: "ready", verdict: "comment", usage: { tokens: 1204112, costUsd: null }, updatedAt: "2026-11-26T09:30:00.000Z" });
    const [row] = mergeReviewStateRows([v2Row([stored])], [record([ready])], "gid", "me");
    expect(row!.attempts).toHaveLength(1);
    expect(row!.attempts[0]).toMatchObject({ id: "attempt-1", state: "completed", coverage: "complete", verdict: "comment", tokens: 1204112, publication: "pending" });
    // A publication recorded in review.json reaches the joined attempt.
    const published = record([ready], { publications: [{ round: 1, headSha: sha("b"), verdict: "comment", at: "2026-11-26T10:00:00.000Z" }] });
    expect(mergeReviewStateRows([v2Row([stored])], [published], "gid", "me")[0]!.attempts[0]!.publication).toBe("published");
  });

  test("a settled session attempt reads running again only when the session resumed its round afterwards", () => {
    const settled = v2Attempt({ id: "attempt-1", source: "session", state: "partial", finishedAt: "2026-11-26T09:10:00.000Z" });
    const stale = round({ state: "dispatching", updatedAt: "2026-11-26T09:05:00.000Z" });
    expect(mergeReviewStateRows([v2Row([settled])], [record([stale])], "gid", "me")[0]!.attempts.map(attempt => attempt.state)).toEqual(["partial"]);
    const resumed = round({ state: "dispatching", updatedAt: "2026-11-26T09:15:00.000Z" });
    expect(mergeReviewStateRows([v2Row([settled])], [record([resumed])], "gid", "me")[0]!.attempts.map(attempt => attempt.state)).toEqual(["running"]);
  });

  test("a retry of the same range joins one session attempt per round, oldest first", () => {
    const first = v2Attempt({ id: "attempt-1", source: "session", state: "completed", createdAt: "2026-11-26T09:20:00.000Z" });
    const rounds = [round({ state: "ready", verdict: "comment" }), round({ number: 2, state: "planning", previousRound: 1, openedAt: "2026-11-26T10:00:00.000Z" })];
    const [row] = mergeReviewStateRows([v2Row([first])], [record(rounds)], "gid", "me");
    expect(row!.attempts.map(attempt => attempt.id)).toEqual(["attempt-1", "org-repo-12-me#2"]);
    expect(row!.attempts[0]!.verdict).toBe("comment");
  });

  test("desk-run status shows a session attempt with the verdict and tokens its round recorded", () => {
    const run = {
      id: "attempt-1", source: "session", sessionId: "session-1", scope: "review-autonomous/fixed-pr/v2", baseSha: sha("a"), headSha: sha("b"),
      state: "completed", phase: "Session review", reason: "Reviewed in an agent session.", createdAt: "2026-11-26T09:20:00.000Z",
      startedAt: "2026-11-26T09:20:00.000Z", finishedAt: "2026-11-26T09:25:00.000Z",
      result: { reviewed: { baseSha: sha("a"), headSha: sha("b") }, verdict: null, coverage: "complete", findingsKnown: true,
        findings: { blocker: 0, major: 0, minor: 2, info: 5 }, report: "# Review" },
    } as unknown as DeskRun;
    const other = round({ sessionId: "session-2", state: "ready", verdict: "approve", updatedAt: "2026-11-26T11:00:00.000Z" });
    const own = round({ state: "ready", verdict: "comment", usage: { tokens: 1204112, costUsd: 3.5 }, updatedAt: "2026-11-26T09:30:00.000Z" });
    const [shown] = withSessionRounds([run], [record([own]), record([other], { id: "org-repo-12-other" })]);
    // The round of the attempt's own session wins over a later round of another session on the same range.
    expect(shown!.result?.verdict).toBe("comment");
    expect(shown!.usage).toEqual({ total: { totalTokens: 1204112, cost: { amount: 3.5, currency: "USD" } }, coordinator: {}, reviewers: [], partial: true });
    // Another range, another source, or no record: the attempt is left as stored.
    expect(withSessionRounds([run], [record([round({ headSha: sha("c"), verdict: "comment" })])])).toEqual([run]);
    expect(withSessionRounds([{ ...run, source: "manual" } as DeskRun], [record([own])])[0]!.result?.verdict).toBeNull();
    expect(withSessionRounds([run], [])).toEqual([run]);
  });

  test("a closed record closes a Review that has no other close", () => {
    const [row] = mergeReviewStateRows([], [record([round({ state: "ready" })], { state: "closed", updatedAt: "2026-11-26T11:00:00.000Z" })], "gid", "me");
    expect(row!.closedAt).toBe("2026-11-26T11:00:00.000Z");
  });

  test("an attempt started after the record closed keeps the Review open and is its latest attempt", () => {
    const update = v2Attempt({ id: "run-update", round: 2, state: "running", headSha: sha("c"), reviewed: null, createdAt: "2026-11-26T12:00:00.000Z", finishedAt: null });
    const closed = record([round({ state: "ready" })], { state: "closed", updatedAt: "2026-11-26T11:00:00.000Z" });
    const [row] = mergeReviewStateRows([v2Row([update])], [closed], "gid", "me");
    expect(row!.closedAt).toBeNull();
    expect(summarizeReview(row!, null).state).toBe("running");
  });
});

test("recovery reads the stored duration, cap and original deadline; an unparseable launch stays unverified", () => {
  const settingsKey = JSON.stringify({ mode: "manual", adaptive: true, modelPools: { strong: [], middle: [], light: [] }, maxMinutes: 3, maxTokens: 8000 });
  const deadline = "2026-11-26T09:02:30.000Z";
  expect(roundAttempts(record([round({ settingsKey, deadline })]))[0]).toMatchObject({
    sessionBudget: { maxMinutes: 3, maxTokens: 8000 }, sessionDeadline: deadline,
  });
  expect(roundAttempts(record([round()]))[0]?.sessionBudget).toEqual({});
  expect(roundAttempts(record([round({ settingsKey: "{incomplete" })]))[0]?.sessionBudget).toBeUndefined();
});

test("the round a head has in review.json is read by pull request and head, whatever packages exist", () => {
  const records = [record([round(), round({ number: 2, headSha: sha("c"), previousRound: 1 })]),
    record([round({ number: 5, headSha: sha("c") })], { id: "org-repo-13-me", pr: { repo: "org/repo", number: 13, url: "https://github.com/org/repo/pull/13", repositoryId: "gid" } })];
  expect(savedRoundPass(records, "Org/Repo", 12, sha("c").toUpperCase())?.round).toBe(2);
  expect(savedRoundPass(records, "org/repo", 12, sha("b"))?.round).toBe(1);
  // Another pull request's rounds, an unknown head and another repository give nothing.
  expect(savedRoundPass(records, "org/repo", 12, sha("d"))?.round).toBeUndefined();
  expect(savedRoundPass(records, "org/other", 12, sha("c"))?.round).toBeUndefined();
  expect(savedRoundPass(records, "org/repo", 13, sha("c"))?.round).toBe(5);
});

describe("the PR round of a package reaches the Desktop projection", () => {
  test("a review.json round exposes its prRound, and the round group and label carry it", () => {
    const [attempt] = roundAttempts(record([round({ prRound: 6 })]));
    expect(attempt).toMatchObject({ round: 1, savedRound: 1, prRound: 6 });
    expect(attemptRoundLabel(attempt!)).toBe(6);
    const summary = summarizeReview(mergeReviewStateRows([], [record([round({ prRound: 6 })])], "gid", "me")[0]!, null);
    expect(summary.rounds[0]).toMatchObject({ number: 1, prRound: 6 });
    expect(roundAttempts(record([round()]))[0]?.prRound).toBeUndefined();
    expect(attemptRoundLabel(roundAttempts(record([round()]))[0]!)).toBe(1);
  });

  test("a stored session attempt keeps the PR round its row took from the package; review.json's fills one it lacks", () => {
    const stored = v2Attempt({ id: "attempt-6", source: "session", round: 6, prRound: 6, state: "completed", sessionId: "session-1",
      createdAt: "2026-11-26T09:20:00.000Z", finishedAt: "2026-11-26T09:25:00.000Z" });
    const [row] = mergeReviewStateRows([v2Row([stored])], [record([round({ state: "ready", prRound: 6 })])], "gid", "me");
    expect(row!.attempts).toHaveLength(1);
    // The combined list numbers its own rounds; the label still says the PR round.
    expect(attemptRoundLabel(row!.attempts[0]!)).toBe(6);
    const bare = v2Attempt({ id: "attempt-x", source: "session", state: "completed", sessionId: "session-1",
      createdAt: "2026-11-26T09:20:00.000Z", finishedAt: "2026-11-26T09:25:00.000Z" });
    const [joined] = mergeReviewStateRows([v2Row([bare])], [record([round({ state: "ready", prRound: 4 })])], "gid", "me");
    expect(joined!.attempts[0]?.prRound).toBe(4);
  });

  test("a round the operator ended says why, not that a fresh round replaced it", () => {
    const [attempt] = roundAttempts(record([round({ state: "abandoned", abandonedReason: "closed by the operator: not needed" })]));
    expect(attempt).toMatchObject({ state: "cancelled", reason: "Closed by the operator: not needed." });
  });
});

describe("flow 566: a session round's pass and closure", () => {
  test("the attempt carries the round's last pass and its package mode; a round before passes reads as pass 1", () => {
    const passes = [
      { number: 1, baseSha: sha("a"), headSha: sha("b"), mode: "first" as const, package: "p1", attempts: 1, openedAt: "2026-11-26T09:00:00.000Z", state: "ready" as const },
      { number: 2, baseSha: sha("a"), headSha: sha("c"), mode: "delta" as const, package: "p2", attempts: 1, openedAt: "2026-11-26T10:00:00.000Z", state: "ready" as const },
    ];
    const [caughtUp] = roundAttempts(record([round({ state: "ready", headSha: sha("c"), package: "p2", passes })]));
    expect(caughtUp).toMatchObject({ pass: 2, passMode: "delta", headSha: sha("c") });
    const [legacy] = roundAttempts(record([round({ state: "ready" })]));
    expect(legacy?.pass).toBe(1);
    expect(legacy).not.toHaveProperty("passMode");
  });

  test("a skipped publication closes the round: the attempt reads skipped, not pending (D-C1)", () => {
    const ready = round({ state: "ready" });
    expect(roundAttempts(record([ready]))[0]?.publication).toBe("pending");
    const skipped = record([ready], { skips: [{ round: 1, headSha: sha("b"), at: "2026-11-26T11:00:00.000Z" }] });
    expect(roundAttempts(skipped)[0]?.publication).toBe("skipped");
    const published = record([ready], { publications: [{ round: 1, headSha: sha("b"), verdict: "approve", at: "2026-11-26T11:00:00.000Z" }] });
    expect(roundAttempts(published)[0]?.publication).toBe("published");
  });
});
