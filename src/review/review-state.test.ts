import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  abandonReviewRound,
  appendNote,
  listReviewStates,
  markReview,
  openReviewRound,
  readReviewState,
  recordPublication,
  recordSkip,
  recordSkipForAttempt,
  reviewJournalPath,
  resumeManagedReviewRound,
  reviewStatePath,
  ReviewStateError,
  roundTransitionAllowed,
  stopManagedReviewRound,
  updateReviewRound,
  type OpenRoundInput,
} from "./review-state";

const sha = (c: string) => c.repeat(40);
const pr = { repo: "Org/Repo", number: 7, url: "https://github.com/Org/Repo/pull/7" };
const ID = "org-repo-7-alice";
let root: string;
let tick = 0;
const now = () => new Date(Date.UTC(2026, 10, 25, 0, 0, tick++));
const opts = { now };

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-review-state-"));
  mkdirSync(path.join(root, ".metaproject"));
  tick = 0;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function open(over: Partial<OpenRoundInput> = {}) {
  return openReviewRound(root, { pr, viewer: "alice", baseSha: sha("a"), headSha: sha("b"), settingsKey: "k1", sessionId: "s1", ...over }, opts);
}
const journal = () => readFileSync(reviewJournalPath(root, ID), "utf8").trimEnd().split("\n");

async function refused(promise: Promise<unknown>, code: string, pattern: RegExp): Promise<void> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(ReviewStateError);
  expect((error as ReviewStateError).code).toBe(code as ReviewStateError["code"]);
  expect((error as Error).message).toMatch(pattern);
}

describe("round rule R5 (AC2)", () => {
  test("a reused time-limited round retains its earlier deadline", async () => {
    const deadline = "2026-11-25T00:03:00.000Z";
    await open({ deadline });
    expect((await open({ sessionId: "s2", deadline: "2026-11-25T00:06:00.000Z" })).round.deadline).toBe(deadline);
    expect((await open({ sessionId: "s3" })).round.deadline).toBe(deadline);
  });

  test("the first open creates round 1 with the session as start", async () => {
    const result = await open();
    expect(result.action).toBe("created");
    expect(result.round).toMatchObject({ number: 1, previousRound: null, state: "planning", settingsKey: "k1", sessionId: "s1", package: null });
    expect(result.round.sessions).toEqual([{ id: "s1", openedAt: "2026-11-25T00:00:00.000Z", reason: "start", pass: 1 }]);
    expect(result.review).toMatchObject({ schema: "keryx.review", version: 1, id: ID, state: "reviewing", onHeadMove: "ask", source: "session", viewer: "alice" });
    const stored = JSON.parse(readFileSync(reviewStatePath(root, ID), "utf8"));
    expect(stored.rounds).toHaveLength(1);
    expect(path.relative(root, reviewStatePath(root, ID))).toBe(`.metaproject/reviews/pr/${ID}/review.json`);
  });

  test("the same base, head and key from another session reuses the round and records both sessions", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "dispatching" }, opts);
    const result = await open({ sessionId: "s2" });
    expect(result.action).toBe("reused");
    expect(result.round.number).toBe(1);
    expect(result.round.state).toBe("dispatching");
    expect(result.round.sessionId).toBe("s2");
    expect(result.round.sessions.map((s) => [s.id, s.reason])).toEqual([["s1", "start"], ["s2", "restart"]]);
    expect(result.review.rounds).toHaveLength(1);
  });

  test("the same session again reuses without a new session entry", async () => {
    await open();
    const result = await open();
    expect(result.action).toBe("reused");
    expect(result.round.sessions).toHaveLength(1);
  });

  test("flow 566 R1: a new head before publication is pass 2 of round 1, not round 2", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "ready", verdict: "comment", findings: { blocker: 0, major: 1, minor: 0, info: 0, carried: 0, rechecked: 0 } }, opts);
    const result = await open({ headSha: sha("c") });
    expect(result.action).toBe("passed");
    expect(result.round).toMatchObject({ number: 1, previousRound: null, baseSha: sha("a"), headSha: sha("c"), state: "planning", package: null, findings: null, verdict: null });
    expect(result.review.rounds.map((r) => r.number)).toEqual([1]);
    expect(result.round.passes?.map((pass) => [pass.number, pass.headSha, pass.state])).toEqual([[1, sha("b"), "ready"], [2, sha("c"), "planning"]]);
    expect(journal().at(-1)).toMatch(/round 1 pass 2 a{12}\.\.c{12}/);
  });

  test("a new head after publication opens round 2 with previousRound 1", async () => {
    await open();
    await recordPublication(root, ID, { verdict: "request-changes" }, opts);
    const result = await open({ headSha: sha("c") });
    expect(result.action).toBe("advanced");
    expect(result.round).toMatchObject({ number: 2, previousRound: 1, headSha: sha("c"), state: "planning" });
    expect(result.review.rounds.map((r) => r.number)).toEqual([1, 2]);
  });

  test("flow 566 R4: other settings before publication relaunch the same round, never round 2", async () => {
    await open();
    await updateReviewRound(root, ID, { round: 1, state: "dispatching" }, opts);
    const result = await open({ settingsKey: "k2", sessionId: "s-other" });
    expect(result.action).toBe("reused");
    expect(result.round).toMatchObject({ number: 1, settingsKey: "k2", state: "planning", sessionId: "s-other" });
    expect(result.round.passes?.map((pass) => [pass.number, pass.attempts, pass.state])).toEqual([[1, 2, "planning"]]);
    // A new head with yet other settings is the round's next pass with them.
    const moved = await open({ headSha: sha("c"), settingsKey: "k3" });
    expect(moved.action).toBe("passed");
    expect(moved.round).toMatchObject({ number: 1, settingsKey: "k3" });
    expect(moved.review.rounds).toHaveLength(1);
  });

  test("an unknown settings key on either side matches any key", async () => {
    await open({ settingsKey: null });
    expect((await open({ settingsKey: "k9" })).action).toBe("reused");
    expect((await open({ settingsKey: null })).action).toBe("reused");
  });

  test("an older pass's revision is not resurrected: a return to it is the round's next pass", async () => {
    await open();
    await open({ headSha: sha("c") });
    const result = await open();
    expect(result.action).toBe("passed");
    expect(result.round.number).toBe(1);
    expect(result.round.passes?.map((pass) => pass.headSha)).toEqual([sha("b"), sha("c"), sha("b")]);
  });

  test("a stale review goes back to reviewing on a new round", async () => {
    await open();
    await markReview(root, ID, "stale", opts);
    expect((await open({ headSha: sha("c") })).review.state).toBe("reviewing");
  });

  test("a closed review is refused without reopen and reopened with it", async () => {
    await open();
    await markReview(root, ID, "closed", opts);
    await refused(open(), "refused", /closed; pass --reopen/);
    const result = await open({ reopen: true });
    expect(result.action).toBe("reused");
    expect(result.review.state).toBe("reviewing");
  });

  test("short or non-hex SHAs are invalid and nothing is written", async () => {
    await refused(open({ headSha: "abc123" }), "invalid", /head must be a full 40-character SHA/);
    expect(existsSync(reviewStatePath(root, ID))).toBe(false);
  });

  test("another pull request whose id collides is refused and the record is left alone", async () => {
    const cases: { first: OpenRoundInput["pr"] & { viewer: string | null }; second: OpenRoundInput["pr"] & { viewer: string | null }; id: string }[] = [
      {
        first: { repo: "x.y/z", number: 3, url: "https://github.com/x.y/z/pull/3", viewer: null },
        second: { repo: "x-y/z", number: 3, url: "https://github.com/x-y/z/pull/3", viewer: null },
        id: "x-y-z-3",
      },
      {
        first: { repo: "o/r", number: 1, url: "https://github.com/o/r/pull/1", viewer: "2" },
        second: { repo: "o/r-1", number: 2, url: "https://github.com/o/r-1/pull/2", viewer: null },
        id: "o-r-1-2",
      },
    ];
    for (const { first, second, id } of cases) {
      const { viewer: firstViewer, ...firstPr } = first;
      const { viewer: secondViewer, ...secondPr } = second;
      expect((await open({ pr: firstPr, viewer: firstViewer })).review.id).toBe(id);
      const before = readFileSync(reviewStatePath(root, id), "utf8");
      const journalBefore = readFileSync(reviewJournalPath(root, id), "utf8");
      await refused(open({ pr: secondPr, viewer: secondViewer }), "refused", /ids collide/);
      expect(readFileSync(reviewStatePath(root, id), "utf8")).toBe(before);
      expect(readFileSync(reviewJournalPath(root, id), "utf8")).toBe(journalBefore);
    }
  });

  test("the same pull request in another letter case is the same review", async () => {
    await open();
    const result = await open({ pr: { ...pr, repo: "org/repo" }, viewer: "Alice" });
    expect(result.action).toBe("reused");
  });

  test("a review without a viewer has the bare PR id", async () => {
    const result = await open({ viewer: null });
    expect(result.review.id).toBe("org-repo-7");
  });
});

describe("round updates (AC3)", () => {
  test("forward transitions, a skip, and paused round trips", async () => {
    await open();
    expect((await updateReviewRound(root, ID, { state: "dispatching" }, opts)).round.state).toBe("dispatching");
    expect((await updateReviewRound(root, ID, { state: "paused" }, opts)).round.state).toBe("paused");
    expect((await updateReviewRound(root, ID, { state: "planning" }, opts)).round.state).toBe("planning");
    // A missed call is recovered by the next one: planning straight to reconciling.
    expect((await updateReviewRound(root, ID, { state: "reconciling" }, opts)).round.state).toBe("reconciling");
    const ready = await updateReviewRound(root, ID, { state: "ready", verdict: "comment" }, opts);
    expect(ready.round.state).toBe("ready");
    expect(ready.review.state).toBe("ready");
  });

  test("backward moves outside paused are refused", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "reconciling" }, opts);
    await refused(updateReviewRound(root, ID, { state: "planning" }, opts), "refused", /cannot go from reconciling to planning/);
    expect(roundTransitionAllowed("paused", "ready")).toBe(true);
    expect(roundTransitionAllowed("ready", "paused")).toBe(false);
    expect(roundTransitionAllowed("ready", "planning")).toBe(false);
    expect(roundTransitionAllowed("dispatching", "dispatching")).toBe(true);
  });

  test("a continuation after a pause finishes the round: paused to ready keeps verdict and findings", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "reconciling" }, opts);
    await updateReviewRound(root, ID, { state: "paused" }, opts);
    const findings = { blocker: 0, major: 2, minor: 1, info: 0, carried: 0, rechecked: 0 };
    const ready = await updateReviewRound(root, ID, { state: "ready", verdict: "request-changes", findings }, opts);
    expect(ready.round).toMatchObject({ state: "ready", verdict: "request-changes", findings });
    expect(ready.review.state).toBe("ready");
    expect((await readReviewState(root, ID))?.rounds[0]).toMatchObject({ state: "ready", verdict: "request-changes", findings });
  });

  test("a ready round takes only verdict, findings and usage", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "ready" }, opts);
    const before = readFileSync(reviewStatePath(root, ID), "utf8");
    await refused(updateReviewRound(root, ID, { plan: { slices: 1, waves: 1, assignments: { done: 0, total: 1 } } }, opts), "refused", /ready; it takes only/);
    await refused(updateReviewRound(root, ID, { reviewers: [{ role: "review-logic", state: "done" }] }, opts), "refused", /refused: reviewers/);
    await refused(updateReviewRound(root, ID, { state: "paused" }, opts), "refused", /refused: state/);
    await refused(updateReviewRound(root, ID, { package: ".metaproject/reviews/x" }, opts), "refused", /refused: package/);
    expect(readFileSync(reviewStatePath(root, ID), "utf8")).toBe(before);
    const after = await updateReviewRound(root, ID, {
      verdict: "approve", usage: { tokens: 900, costUsd: 1.5 },
      findings: { blocker: 0, major: 1, minor: 2, info: 0, carried: 1, rechecked: 0 },
    }, opts);
    expect(after.round).toMatchObject({ verdict: "approve", usage: { tokens: 900, costUsd: 1.5 }, findings: { major: 1, carried: 1 } });
  });

  test("plan, reviewers merged by role, usage replaced, package made project-relative, session restart", async () => {
    await open();
    await updateReviewRound(root, ID, { package: path.join(root, ".metaproject/reviews/rv-1"), state: "planning" }, opts);
    await updateReviewRound(root, ID, { state: "dispatching", plan: { slices: 3, waves: 2, assignments: { done: 0, total: 6 } } }, opts);
    await updateReviewRound(root, ID, { reviewers: [{ role: "review-logic", state: "running" }, { role: "review-testing", state: "running" }], usage: { tokens: 100, costUsd: null } }, opts);
    const result = await updateReviewRound(root, ID, { reviewers: [{ role: "review-logic", state: "done", findings: 2 }], usage: { tokens: 50, costUsd: 0.2 }, sessionId: "s3" }, opts);
    expect(result.round.package).toBe(".metaproject/reviews/rv-1");
    expect(result.round.plan).toEqual({ slices: 3, waves: 2, assignments: { done: 0, total: 6 } });
    expect(result.round.reviewers).toEqual([{ role: "review-logic", state: "done", findings: 2 }, { role: "review-testing", state: "running" }]);
    expect(result.round.usage).toEqual({ tokens: 50, costUsd: 0.2 });
    expect(result.round.sessionId).toBe("s3");
    expect(result.round.sessions.map((s) => s.reason)).toEqual(["start", "restart"]);
  });

  test("a package outside the project is refused", async () => {
    await open();
    await refused(updateReviewRound(root, ID, { package: "../elsewhere" }, opts), "invalid", /not a directory inside the project/);
  });

  test("an unknown review or round is not-found", async () => {
    await refused(updateReviewRound(root, ID, { state: "paused" }, opts), "not-found", /no review/);
    await open();
    await refused(updateReviewRound(root, ID, { round: 4, state: "paused" }, opts), "not-found", /no round 4/);
  });

  test("updating an older round leaves the review state alone", async () => {
    await open();
    await recordPublication(root, ID, { verdict: "comment" }, opts);
    await open({ headSha: sha("c") });
    const result = await updateReviewRound(root, ID, { round: 1, state: "ready" }, opts);
    expect(result.round.number).toBe(1);
    expect(result.review.state).toBe("reviewing");
  });
});

describe("publish, mark, note, list", () => {
  test("publish records the round's head and marks the review published; mark ready re-derives", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "ready", verdict: "comment" }, opts);
    const published = await recordPublication(root, ID, { verdict: "comment", url: "https://github.com/Org/Repo/pull/7#r1" }, opts);
    expect(published.review.state).toBe("published");
    expect(published.review.publications).toEqual([{ round: 1, headSha: sha("b"), verdict: "comment", url: "https://github.com/Org/Repo/pull/7#r1", at: "2026-11-25T00:00:02.000Z" }]);
    await markReview(root, ID, "stale", opts);
    expect((await markReview(root, ID, "ready", opts)).review.state).toBe("published");
  });

  test("flow 566 R4: the published head opens no round without a later review request", async () => {
    await open();
    await recordPublication(root, ID, { verdict: "comment" }, opts);
    const before = readFileSync(reviewStatePath(root, ID), "utf8");
    await refused(open({ sessionId: "s2" }), "refused", /^round 1 is published; a new round opens after the author responds — keryx review advance/);
    await refused(open({ baseSha: sha("d") }), "refused", /round 1 is published/);
    await refused(open({ fresh: true }), "refused", /round 1 is published/);
    await refused(open({ requestedAt: "2026-11-24T00:00:00.000Z" }), "refused", /round 1 is published/);
    await refused(open({ requestedAt: "yesterday" }), "invalid", /requestedAt/);
    expect(readFileSync(reviewStatePath(root, ID), "utf8")).toBe(before);
    const next = await open({ requestedAt: "2026-11-25T01:00:00.000Z" });
    expect(next).toMatchObject({ action: "advanced", round: { number: 2 } });
    expect((await open({ requestedAt: "2026-11-25T01:00:00.000Z" })).action).toBe("reused");
  });

  test("a review request after publication starts the next round on the published revision; the published one keeps its sessions", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "ready", verdict: "request-changes" }, opts);
    await recordPublication(root, ID, { verdict: "request-changes" }, opts);
    const again = await open({ sessionId: "s2", requestedAt: "2026-11-25T01:00:00.000Z" });
    expect(again.action).toBe("advanced");
    expect(again.round).toMatchObject({ number: 2, baseSha: sha("a"), headSha: sha("b"), sessionId: "s2" });
    expect(again.review.rounds[0]!.sessions.map((session) => session.id)).toEqual(["s1"]);
    // An unpublished round of the same revision is still reused, as before.
    expect((await open({ sessionId: "s3" })).action).toBe("reused");
  });

  test("mark refuses a review without rounds and anything but closed on a closed review", async () => {
    await open();
    await markReview(root, ID, "closed", opts);
    await refused(markReview(root, ID, "ready", opts), "refused", /closed/);
    await refused(recordPublication(root, ID, { verdict: "approve" }, opts), "refused", /closed/);
  });

  test("a note appends one line and leaves review.json byte-for-byte", async () => {
    await open();
    const before = readFileSync(reviewStatePath(root, ID), "utf8");
    await appendNote(root, ID, "provider failed:\n  rate limit", opts);
    expect(readFileSync(reviewStatePath(root, ID), "utf8")).toBe(before);
    expect(journal().at(-1)).toBe("- 2026-11-25T00:00:01.000Z note provider failed: rate limit");
  });

  test("every write appends exactly one journal line", async () => {
    await open();
    await open({ sessionId: "s2" });
    await updateReviewRound(root, ID, { state: "dispatching" }, opts);
    await updateReviewRound(root, ID, { state: "ready" }, opts);
    await recordPublication(root, ID, { verdict: "approve" }, opts);
    await markReview(root, ID, "stale", opts);
    await appendNote(root, ID, "done", opts);
    const lines = journal();
    expect(lines).toHaveLength(7);
    expect(lines.map((line) => line.split(" ")[2])).toEqual(["open", "open", "round", "round", "publish", "mark", "note"]);
    for (const line of lines) expect(line).toMatch(/^- \d{4}-\d\d-\d\dT[\d:.]+Z \w+ \S/);
    // A refused write adds nothing.
    await refused(updateReviewRound(root, ID, { state: "paused" }, opts), "refused", /ready/);
    expect(journal()).toHaveLength(7);
  });

  test("updatedAt moves on every write", async () => {
    const first = await open();
    const second = await updateReviewRound(root, ID, { state: "dispatching" }, opts);
    expect(second.review.updatedAt > first.review.updatedAt).toBe(true);
    expect(second.review.createdAt).toBe(first.review.createdAt);
  });

  test("list returns every review by id and reports a foreign one", async () => {
    await open();
    await open({ viewer: null });
    const foreignDir = path.join(root, ".metaproject/reviews/pr/zz-foreign-1");
    mkdirSync(foreignDir, { recursive: true });
    writeFileSync(path.join(foreignDir, "review.json"), JSON.stringify({ schema: "keryx.review", version: 2 }));
    mkdirSync(path.join(root, ".metaproject/reviews/pr/empty-dir"), { recursive: true });
    const listing = await listReviewStates(root);
    expect(listing.reviews.map((r) => r.id)).toEqual(["org-repo-7", ID]);
    expect(listing.unreadable).toEqual([expect.objectContaining({ id: "zz-foreign-1", code: "foreign" })]);
  });

  test("list of a project with no reviews is empty", async () => {
    expect(await listReviewStates(root)).toEqual({ reviews: [], unreadable: [] });
  });
});

describe("foreign schema or version (AC3)", () => {
  for (const foreign of [{ schema: "keryx.review", version: 2, id: ID }, { schema: "other", version: 1, id: ID }]) {
    test(`${foreign.schema} v${foreign.version} is reported and never rewritten`, async () => {
      const file = reviewStatePath(root, ID);
      mkdirSync(path.dirname(file), { recursive: true });
      const text = `${JSON.stringify({ ...foreign, rounds: [], publications: [], pr }, null, 4)}\n`;
      writeFileSync(file, text);
      await refused(readReviewState(root, ID), "foreign", /leaves it unchanged/);
      await refused(open(), "foreign", /schema/);
      await refused(updateReviewRound(root, ID, { state: "paused" }, opts), "foreign", /schema/);
      await refused(recordPublication(root, ID, { verdict: "approve" }, opts), "foreign", /schema/);
      await refused(markReview(root, ID, "closed", opts), "foreign", /schema/);
      await refused(appendNote(root, ID, "x", opts), "foreign", /schema/);
      expect(readFileSync(file, "utf8")).toBe(text);
      expect(existsSync(reviewJournalPath(root, ID))).toBe(false);
    });
  }

  test("a broken file is unreadable, not foreign", async () => {
    const file = reviewStatePath(root, ID);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{not json");
    await refused(readReviewState(root, ID), "unreadable", /not valid JSON/);
    expect(readFileSync(file, "utf8")).toBe("{not json");
  });

  test("a missing review reads as null", async () => {
    expect(await readReviewState(root, ID)).toBeNull();
  });
});

describe("lock and atomic write (AC3)", () => {
  test("concurrent opens of the same revision yield one round with both sessions", async () => {
    const [a, b] = await Promise.all([open({ sessionId: "s1" }), open({ sessionId: "s2" })]);
    expect([a.action, b.action].sort()).toEqual(["created", "reused"]);
    const review = await readReviewState(root, ID);
    expect(review?.rounds).toHaveLength(1);
    expect(review?.rounds[0]?.sessions.map((s) => s.id).sort()).toEqual(["s1", "s2"]);
    expect(journal()).toHaveLength(2);
  });

  test("concurrent opens of two heads yield round 1 with two passes, never two round 1s", async () => {
    await Promise.all([open({ headSha: sha("c") }), open({ headSha: sha("d") })]);
    const review = await readReviewState(root, ID);
    expect(review?.rounds.map((r) => [r.number, r.previousRound, r.passes?.length])).toEqual([[1, null, 2]]);
  });

  test("no temp file or lock is left behind", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "dispatching" }, opts);
    const { readdirSync } = await import("node:fs");
    expect(readdirSync(path.dirname(reviewStatePath(root, ID))).sort()).toEqual(["journal.md", "review.json"]);
  });
});

test("an expired range restarts the same round and pass while a repeated open from the old launch stays idempotent", async () => {
  const deadline = "2026-11-25T00:00:01.000Z";
  await open({ deadline });
  expect((await open({ deadline })).action).toBe("reused");
  const next = await open({ deadline: "2026-11-25T00:05:00.000Z" });
  expect(next.action).toBe("reused");
  expect(next.round).toMatchObject({ number: 1, state: "planning", deadline: "2026-11-25T00:05:00.000Z" });
  expect(next.review.rounds).toHaveLength(1);
  expect(next.round.passes?.map((pass) => [pass.number, pass.attempts])).toEqual([[1, 2]]);
});

test("a round over its maxMinutes budget restarts on a renewed one, with a new session and no new number", async () => {
  const settingsKey = JSON.stringify({ mode: "manual", adaptive: true, modelPools: { strong: [], middle: [], light: [] }, maxMinutes: 1 });
  const { round: first } = await open({ settingsKey });
  tick = 120;
  const next = await open({ settingsKey, sessionId: "s2" });
  expect(next).toMatchObject({ action: "reused", round: { number: 1, sessionId: "s2" } });
  expect(next.round.openedAt > first.openedAt).toBe(true);
  expect(next.round.deadline).toBeUndefined();
  expect(journal().at(-1)).toMatch(/round 1 relaunched after its time budget/);
});

test("Stop writes only the explicitly targeted active round of the session holding the lease", async () => {
  const { round } = await open();
  const target = { reviewId: ID, baseSha: round.baseSha, headSha: round.headSha, round: 1 };
  for (const [owner, held, fields] of [["s2", true, {}], ["s1", false, {}], ["s1", true, { round: 2 }], ["s1", true, { headSha: sha("c") }]] as const) {
    await refused(stopManagedReviewRound(root, owner, { ...target, ...fields }, () => held), "refused", /owns/);
  }
  expect((await readReviewState(root, ID))?.rounds[0]?.state).toBe("planning");
  await stopManagedReviewRound(root, "s1", target, () => true);
  expect((await readReviewState(root, ID))?.rounds[0]?.state).toBe("paused");
});

describe("open --fresh", () => {
  test("abandons the last round on the same range and opens the next one", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "dispatching" }, opts);
    const result = await open({ fresh: true, sessionId: "s2" });
    expect(result.action).toBe("advanced");
    expect(result.round).toMatchObject({ number: 2, previousRound: 1, state: "planning", sessionId: "s2" });
    expect(result.review.rounds[0]).toMatchObject({ number: 1, state: "abandoned" });
    expect(journal().at(-1)).toMatch(/round 1 abandoned.*round 2 advanced/);
    expect(result.review.state).toBe("reviewing");
  });

  test("a paused round is abandoned too, and without --fresh the same open reuses it", async () => {
    await open();
    await stopManagedReviewRound(root, "s1", { reviewId: ID, baseSha: sha("a"), headSha: sha("b") }, () => true);
    expect((await open()).action).toBe("reused");
    const fresh = await open({ fresh: true });
    expect(fresh.review.rounds.map((r) => r.state)).toEqual(["abandoned", "planning"]);
    expect(fresh.review.rounds[0]).not.toHaveProperty("pausedFrom");
  });

  test("another range, or a published round, makes --fresh an ordinary open", async () => {
    await open();
    const moved = await open({ fresh: true, headSha: sha("c") });
    expect(moved.action).toBe("passed");
    expect(moved.review.rounds[0]!.state).toBe("planning");
    await recordPublication(root, ID, { verdict: "comment" }, opts);
    const published = await open({ fresh: true, headSha: sha("d") });
    expect(published.action).toBe("advanced");
    expect(published.review.rounds.map((r) => r.state)).toEqual(["planning", "planning"]);
  });

  test("a first --fresh open creates round 1", async () => {
    expect((await open({ fresh: true })).action).toBe("created");
  });

  test("works with --reopen on a closed review", async () => {
    await open();
    await markReview(root, ID, "closed", opts);
    await refused(open({ fresh: true }), "refused", /closed/);
    const result = await open({ fresh: true, reopen: true });
    expect(result.action).toBe("advanced");
    expect(result.review.state).toBe("reviewing");
    expect(result.review.rounds.map((r) => r.state)).toEqual(["abandoned", "planning"]);
  });

  test("an abandoned round is final: no transition in or out, no update", async () => {
    await open();
    await open({ fresh: true });
    expect(roundTransitionAllowed("abandoned", "planning")).toBe(false);
    expect(roundTransitionAllowed("abandoned", "paused")).toBe(false);
    expect(roundTransitionAllowed("planning", "abandoned")).toBe(false);
    await refused(updateReviewRound(root, ID, { round: 1, verdict: "comment" }, opts), "refused", /abandoned/);
    await refused(updateReviewRound(root, ID, { state: "abandoned" }, opts), "refused", /cannot go/);
  });
});

describe("resume on continue", () => {
  const target = { reviewId: ID, baseSha: sha("a"), headSha: sha("b") };

  test("a paused round goes back to the state it was paused from", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "reconciling" }, opts);
    await stopManagedReviewRound(root, "s1", target, () => true);
    expect((await readReviewState(root, ID))?.rounds[0]).toMatchObject({ state: "paused", pausedFrom: "reconciling" });
    expect(await resumeManagedReviewRound(root, "s1", { ...target, round: 1 }, () => true)).toBe(true);
    const round = (await readReviewState(root, ID))!.rounds[0]!;
    expect(round.state).toBe("reconciling");
    expect(round).not.toHaveProperty("pausedFrom");
    expect(journal().at(-1)).toMatch(/resume round 1 resumed by operator \(reconciling\)/);
    await stopManagedReviewRound(root, "s1", target, () => true);
    expect((await readReviewState(root, ID))?.rounds[0]?.state).toBe("paused");
  });

  test("a round paused before the origin was kept resumes to dispatching with a plan, else planning", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "paused", plan: { slices: 1, waves: 1, assignments: { done: 0, total: 2 } } }, opts);
    expect(await resumeManagedReviewRound(root, "s1", target, () => true)).toBe(true);
    expect((await readReviewState(root, ID))?.rounds[0]?.state).toBe("dispatching");
    await open({ fresh: true });
    await updateReviewRound(root, ID, { state: "paused" }, opts);
    await resumeManagedReviewRound(root, "s1", target, () => true);
    expect((await readReviewState(root, ID))?.rounds[1]?.state).toBe("planning");
  });

  test("a session listed in round.sessions resumes and becomes the owner", async () => {
    await open();
    await open({ sessionId: "s2" });
    await stopManagedReviewRound(root, "s2", target, () => true);
    expect(await resumeManagedReviewRound(root, "s1", target, () => true)).toBe(true);
    expect((await readReviewState(root, ID))?.rounds[0]).toMatchObject({ state: "planning", sessionId: "s1" });
  });

  test("anything else is left untouched and never throws", async () => {
    expect(await resumeManagedReviewRound(root, "s1", target, () => true)).toBe(false);
    expect(existsSync(path.dirname(reviewStatePath(root, ID)))).toBe(false);
    await open();
    expect(await resumeManagedReviewRound(root, "s1", target, () => true)).toBe(false);
    await stopManagedReviewRound(root, "s1", target, () => true);
    const before = readFileSync(reviewStatePath(root, ID), "utf8");
    const journalBefore = journal().length;
    for (const [session, owns, fields] of [["s9", true, {}], ["s1", false, {}], ["s1", true, { round: 2 }], ["s1", true, { headSha: sha("c") }], ["s1", true, { baseSha: sha("c") }]] as const) {
      expect(await resumeManagedReviewRound(root, session, { ...target, ...fields }, () => owns)).toBe(false);
    }
    expect(readFileSync(reviewStatePath(root, ID), "utf8")).toBe(before);
    expect(journal()).toHaveLength(journalBefore);
    await markReview(root, ID, "closed", opts);
    expect(await resumeManagedReviewRound(root, "s1", target, () => true)).toBe(false);
  });

  test("an abandoned round is never resumed", async () => {
    await open();
    await stopManagedReviewRound(root, "s1", target, () => true);
    await open({ fresh: true });
    expect((await readReviewState(root, ID))?.rounds[0]?.state).toBe("abandoned");
    await updateReviewRound(root, ID, { state: "ready" }, opts);
    expect(await resumeManagedReviewRound(root, "s1", target, () => true)).toBe(false);
    await refused(stopManagedReviewRound(root, "s1", target, () => true), "refused", /owns/);
  });
});

describe("operator decisions end the round (abandonReviewRound)", () => {
  const decided = { repo: "org/repo", number: 7, viewer: "Alice", baseSha: sha("a"), headSha: sha("b"), reason: "closed by the operator" };

  test("a paused round on the attempt's range is abandoned with the reason, and the next open on that head opens a new round", async () => {
    await open();
    await updateReviewRound(root, ID, { state: "paused" }, opts);
    const result = await abandonReviewRound(root, decided, opts);
    expect(result).toEqual({ action: "abandoned", reviewId: ID, round: 1 });
    const stored = await readReviewState(root, ID);
    expect(stored?.rounds[0]).toMatchObject({ state: "abandoned", abandonedReason: "closed by the operator" });
    expect(stored?.rounds[0]?.pausedFrom).toBeUndefined();
    expect(journal().at(-1)).toMatch(/ abandon round 1 abandoned: closed by the operator$/);
    await refused(updateReviewRound(root, ID, { state: "planning" }, opts), "refused", /abandoned \(closed by the operator\)/);
    const reopened = await open({ sessionId: "s2" });
    expect(reopened.action).toBe("advanced");
    expect(reopened.round).toMatchObject({ number: 2, previousRound: 1, state: "planning", sessionId: "s2" });
  });

  test("a ready, published or other-range round is left alone, with no journal line", async () => {
    expect(await abandonReviewRound(root, decided, opts)).toMatchObject({ action: "unchanged", why: expect.stringMatching(/no review\.json/) });
    await open();
    const lines = journal().length;
    expect(await abandonReviewRound(root, { ...decided, headSha: sha("c") }, opts)).toMatchObject({ action: "unchanged", why: expect.stringMatching(/not this attempt's range/) });
    expect(await abandonReviewRound(root, { ...decided, viewer: "bob" }, opts)).toMatchObject({ action: "unchanged" });
    await updateReviewRound(root, ID, { state: "ready" }, opts);
    expect(await abandonReviewRound(root, decided, opts)).toMatchObject({ action: "unchanged", why: expect.stringMatching(/already ready/) });
    await open({ headSha: sha("c") });
    await recordPublication(root, ID, { verdict: "comment" }, opts);
    expect(await abandonReviewRound(root, { ...decided, headSha: sha("c") }, opts)).toMatchObject({ action: "unchanged", why: expect.stringMatching(/published/) });
    // The ready update, the second open (pass 2 of the same round, flow 566) and the publication; no line for the refusals.
    expect(journal()).toHaveLength(lines + 3);
    expect((await readReviewState(root, ID))?.rounds.map((round) => [round.state, round.passes?.map((pass) => pass.state)])).toEqual([["planning", ["ready", "planning"]]]);
  });

  test("an already abandoned round stays as it was", async () => {
    await open();
    await abandonReviewRound(root, decided, opts);
    const before = readFileSync(reviewStatePath(root, ID), "utf8");
    expect(await abandonReviewRound(root, { ...decided, reason: "archived by the operator" }, opts))
      .toMatchObject({ action: "unchanged", why: expect.stringMatching(/already abandoned/) });
    expect(readFileSync(reviewStatePath(root, ID), "utf8")).toBe(before);
  });

  test("a review recorded without a viewer is found when the viewer's own is missing", async () => {
    await openReviewRound(root, { pr, baseSha: sha("a"), headSha: sha("b"), sessionId: "s1" }, opts);
    expect(await abandonReviewRound(root, decided, opts)).toEqual({ action: "abandoned", reviewId: "org-repo-7", round: 1 });
  });
});

describe("the package's PR round (prRound)", () => {
  function pkg(name: string, round?: number): string {
    const dir = path.join(root, ".metaproject", "reviews", name);
    mkdirSync(dir, { recursive: true });
    if (round !== undefined) writeFileSync(path.join(dir, "round.json"), JSON.stringify({ v: 1, round }));
    return path.relative(root, dir);
  }

  test("--package records the package's round.json number beside review.json's own", async () => {
    await open();
    const result = await updateReviewRound(root, ID, { package: pkg("r6", 6) }, opts);
    expect(result.round).toMatchObject({ number: 1, prRound: 6, package: ".metaproject/reviews/r6" });
    expect(journal().at(-1)).toMatch(/package \.metaproject\/reviews\/r6 \(PR round 6\)/);
    expect((await readReviewState(root, ID))?.rounds[0]?.prRound).toBe(6);
  });

  test("a package without a round.json leaves no PR round, and other fields keep the recorded one", async () => {
    await open();
    await updateReviewRound(root, ID, { package: pkg("r6", 6) }, opts);
    expect((await updateReviewRound(root, ID, { state: "dispatching" }, opts)).round.prRound).toBe(6);
    expect((await updateReviewRound(root, ID, { package: pkg("bare") }, opts)).round.prRound).toBeUndefined();
  });
});

describe("flow 566: passes of a round (AC12)", () => {
  test("a reader that ignores passes sees each round's base, head, package, findings and verdict equal to its last pass; version stays 1", async () => {
    await open();
    const f = { blocker: 0, major: 1, minor: 0, info: 0, carried: 0, rechecked: 0 };
    await updateReviewRound(root, ID, { package: ".metaproject/reviews/p1", state: "ready", findings: f, verdict: "comment" }, opts);
    await updateReviewRound(root, ID, { pass: { baseSha: sha("d"), headSha: sha("c") }, package: ".metaproject/reviews/p2", state: "ready", findings: { ...f, major: 0, carried: 1 }, verdict: "approve" }, opts);
    const stored = JSON.parse(readFileSync(reviewStatePath(root, ID), "utf8"));
    expect(stored.version).toBe(1);
    expect(stored.rounds).toHaveLength(1);
    const [round] = stored.rounds;
    const last = round.passes.at(-1);
    expect(round).toMatchObject({ number: 1, baseSha: sha("d"), headSha: sha("c"), package: ".metaproject/reviews/p2", verdict: "approve", findings: { major: 0, carried: 1 } });
    expect([last.baseSha, last.headSha, last.package, last.state]).toEqual([round.baseSha, round.headSha, round.package, round.state]);
    expect(round.passes.map((pass: { number: number; package: string; state: string }) => [pass.number, pass.package, pass.state])).toEqual([[1, ".metaproject/reviews/p1", "ready"], [2, ".metaproject/reviews/p2", "ready"]]);
  });

  test("a record written before passes still reads, updates and takes a pass", async () => {
    await open();
    const file = reviewStatePath(root, ID);
    const legacy = JSON.parse(readFileSync(file, "utf8"));
    delete legacy.rounds[0].passes;
    writeFileSync(file, JSON.stringify(legacy));
    expect((await readReviewState(root, ID))?.rounds[0]).toMatchObject({ number: 1, headSha: sha("b") });
    expect((await updateReviewRound(root, ID, { state: "dispatching" }, opts)).round.passes).toBeUndefined();
    const passed = await updateReviewRound(root, ID, { pass: { baseSha: sha("a"), headSha: sha("c") } }, opts);
    expect(passed.round.passes?.map((pass) => [pass.number, pass.headSha, pass.state])).toEqual([[1, sha("b"), "dispatching"], [2, sha("c"), "planning"]]);
  });

  test("state round --pass keeps the round number, is a no-op on the same range, and is refused once the round is published", async () => {
    await open();
    const passed = await updateReviewRound(root, ID, { pass: { baseSha: sha("a"), headSha: sha("c") }, state: "dispatching" }, opts);
    expect(passed.round).toMatchObject({ number: 1, headSha: sha("c"), state: "dispatching" });
    expect((await updateReviewRound(root, ID, { pass: { baseSha: sha("a"), headSha: sha("c") } }, opts)).round.passes).toHaveLength(2);
    await recordPublication(root, ID, { verdict: "comment" }, opts);
    await refused(updateReviewRound(root, ID, { pass: { baseSha: sha("a"), headSha: sha("d") } }, opts), "refused", /published.*keryx review advance/);
  });
});

describe("flow 566 D-C1: a skipped round is closed like a published one", () => {
  test("skip is recorded once per round and head in review.json, additively", async () => {
    await open();
    const first = await recordSkip(root, ID, {}, opts);
    expect(first.recorded).toBe(true);
    const again = await recordSkip(root, ID, {}, opts);
    expect(again.recorded).toBe(false);
    const record = JSON.parse(readFileSync(reviewStatePath(root, ID), "utf8"));
    expect(record.version).toBe(1);
    expect(record.publications).toEqual([]);
    expect(record.skips).toEqual([{ round: 1, headSha: sha("b"), at: "2026-11-25T00:00:01.000Z" }]);
    expect(journal().at(-1)).toMatch(/skip round 1 already skipped/);
    await refused(recordSkip(root, ID, { headSha: sha("c") }, opts), "refused", /has no pass on cccccccccccc/);
    await refused(recordSkip(root, ID, { round: 4 }, opts), "not-found", /no round 4/);
  });

  test("a published round is not skipped, and a closed review is refused", async () => {
    await open();
    await recordPublication(root, ID, { verdict: "comment" }, opts);
    await refused(recordSkip(root, ID, {}, opts), "refused", /is published at/);
    await markReview(root, ID, "closed", opts);
    await refused(recordSkip(root, ID, {}, opts), "refused", /is closed/);
  });

  test("a new head after a skip is an author response: round N+1, never a pass of the skipped round", async () => {
    await open();
    await recordSkip(root, ID, {}, opts);
    const next = await open({ headSha: sha("c") });
    expect(next).toMatchObject({ action: "advanced", round: { number: 2, previousRound: 1, headSha: sha("c") } });
    expect(next.review.rounds[0]!.passes ?? []).toHaveLength(1);
  });

  test("the skipped head opens no round without a review request later than the skip", async () => {
    await open();
    await recordSkip(root, ID, {}, opts);
    const before = readFileSync(reviewStatePath(root, ID), "utf8");
    await refused(open({ sessionId: "s2" }), "refused", /^round 1 is skipped; a new round opens after the author responds/);
    await refused(open({ requestedAt: "2026-11-25T00:00:00.000Z" }), "refused", /round 1 is skipped/);
    expect(readFileSync(reviewStatePath(root, ID), "utf8")).toBe(before);
    const next = await open({ requestedAt: "2026-11-25T01:00:00.000Z" });
    expect(next).toMatchObject({ action: "advanced", round: { number: 2, headSha: sha("b") } });
  });

  test("round --pass is refused on a skipped round", async () => {
    await open();
    await recordSkip(root, ID, {}, opts);
    await refused(updateReviewRound(root, ID, { pass: { baseSha: sha("a"), headSha: sha("c") } }, opts), "refused", /is skipped, so it takes no further pass/);
  });

  test("a record without skips reads as before", async () => {
    await open();
    const record = JSON.parse(readFileSync(reviewStatePath(root, ID), "utf8"));
    expect(record.skips).toBeUndefined();
    expect((await open({ headSha: sha("c") })).action).toBe("passed");
  });

  test("a Desktop skip is recorded on the round that holds the attempt's head, and never throws", async () => {
    await open();
    await open({ headSha: sha("c") });
    const key = { repo: "org/repo", number: 7, viewer: "Alice" };
    const recorded = await recordSkipForAttempt([root], key, { baseSha: sha("d"), headSha: sha("c"), sessionId: "s1" }, opts);
    expect(recorded.kind).toBe("recorded");
    expect((await readReviewState(root, ID))!.skips).toEqual([expect.objectContaining({ round: 1, headSha: sha("c") })]);
    expect((await recordSkipForAttempt([root], key, { baseSha: sha("a"), headSha: sha("c") }, opts)).kind).toBe("unchanged");
    expect((await recordSkipForAttempt([root], key, { baseSha: sha("a"), headSha: sha("e") }, opts)).kind).toBe("unchanged");
    expect((await recordSkipForAttempt([root], { ...key, number: 8 }, { baseSha: sha("a"), headSha: sha("c") }, opts)).kind).toBe("unchanged");
    writeFileSync(reviewStatePath(root, ID), "{not json");
    const failed = await recordSkipForAttempt([root], key, { baseSha: sha("a"), headSha: sha("c") }, opts);
    expect(failed.kind).toBe("failed");
    expect(failed.note).toStartWith("The publication was skipped, but review.json could not record it:");
  });
});

test("flow 566: a new head on a round over its time budget opens the next pass on a renewed budget", async () => {
  const settingsKey = JSON.stringify({ mode: "manual", adaptive: true, modelPools: { strong: [], middle: [], light: [] }, maxMinutes: 1 });
  const { round: first } = await open({ settingsKey, deadline: "2026-11-25T00:00:30.000Z" });
  tick = 120;
  const next = await open({ settingsKey, headSha: sha("c") });
  expect(next).toMatchObject({ action: "passed", round: { number: 1, headSha: sha("c") } });
  expect(next.round.openedAt > first.openedAt).toBe(true);
  expect(next.round.deadline).toBeUndefined();
  expect(next.round.passes?.map((pass) => pass.number)).toEqual([1, 2]);
});

test("flow 566: a new head inside the time budget keeps the round's budget", async () => {
  const settingsKey = JSON.stringify({ mode: "manual", adaptive: true, modelPools: { strong: [], middle: [], light: [] }, maxMinutes: 10 });
  const { round: first } = await open({ settingsKey });
  const next = await open({ settingsKey, headSha: sha("c") });
  expect(next.action).toBe("passed");
  expect(next.round.openedAt).toBe(first.openedAt);
});
