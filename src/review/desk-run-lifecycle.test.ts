// Stage 3: an operator decision on a session attempt (Close, Archive, Delete) reaches review.json, so the next Desktop
// launch on the same head opens a new round instead of reusing the one the operator dismissed.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { applyDeskLifecycle, type DeskDecisionRecord } from "./desk-run-lifecycle";
import { DeskRunStore } from "./desk-run-store";
import type { DeskReviewAction, DeskRun } from "./desk-run-types";
import { openReviewRound, readReviewState, reviewStatePath, updateReviewRound } from "./review-state";

const key = { repo: "org/repo", repositoryId: "gid", viewer: "User", number: 12 };
const revision = { baseSha: "a".repeat(40), headSha: "b".repeat(40) };
const pr = { repo: "org/repo", number: 12, url: "https://github.com/org/repo/pull/12" };
const REVIEW_ID = "org-repo-12-user";
const SESSION = "7e3d06ec-76b0-4a08-8110-188a51944032";
const ATTEMPT = "11111111-1111-4111-8111-111111111111";

let project: string;
let storeRoot: string;
let store: DeskRunStore;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "keryx-lifecycle-project-"));
  mkdirSync(path.join(project, ".metaproject"));
  storeRoot = mkdtempSync(path.join(tmpdir(), "keryx-lifecycle-store-"));
  store = new DeskRunStore(storeRoot);
});
afterEach(() => {
  store.close();
  rmSync(project, { recursive: true, force: true });
  rmSync(storeRoot, { recursive: true, force: true });
});

/** A session's settled attempt, as `registerSessionPackage` records it, registered from the project. */
function sessionAttempt(id = ATTEMPT, source: DeskRun["source"] = "session"): string {
  const run: DeskRun = {
    id, source, sessionId: SESSION, scope: "review-autonomous/fixed-pr/v2", ...revision, state: "partial",
    phase: "Session review paused", reason: "The session turn ended before review ingest.",
    createdAt: "2026-12-16T07:23:00.000Z", startedAt: "2026-12-16T07:23:00.000Z", finishedAt: "2026-12-16T07:40:00.000Z", result: null,
  };
  if (source === "session") store.recordSession(project, key, run);
  else store.recordExisting(project, key, [run]);
  return id;
}

async function pausedRound() {
  await openReviewRound(project, { pr, viewer: "user", ...revision, sessionId: SESSION, source: "desktop" });
  await updateReviewRound(project, REVIEW_ID, { state: "paused" });
}

const decide = (decision: DeskReviewAction, id = ATTEMPT) =>
  applyDeskLifecycle(store, project, key, { action: "decide", id, decision, reason: "Not needed" }, undefined);
const decision = (id = ATTEMPT) => store.byId(id)?.run.decision as DeskDecisionRecord | undefined;

test("Close abandons the attempt's paused round with the reason, and the next open on that head opens a new round", async () => {
  await pausedRound();
  sessionAttempt();
  await decide("close");
  expect(decision()).toMatchObject({ action: "close", reason: "Not needed", reviewState: `abandoned round 1 of ${REVIEW_ID}` });
  expect(store.byId(ATTEMPT)?.run.closure).toBe("closed");
  expect((await readReviewState(project, REVIEW_ID))?.rounds[0]).toMatchObject({
    state: "abandoned", abandonedReason: "closed by the operator: Not needed",
  });
  const next = await openReviewRound(project, { pr, viewer: "user", ...revision, sessionId: SESSION, source: "desktop" });
  expect(next.action).toBe("advanced");
  expect(next.round).toMatchObject({ number: 2, previousRound: 1, state: "planning" });
});

test("Archive and Delete abandon the round too; Restore leaves review.json as it is", async () => {
  await pausedRound();
  sessionAttempt();
  await decide("archive");
  expect(decision()?.reviewState).toBe(`abandoned round 1 of ${REVIEW_ID}`);
  expect((await readReviewState(project, REVIEW_ID))?.rounds[0]?.abandonedReason).toBe("archived by the operator: Not needed");
  const archived = readFileSync(reviewStatePath(project, REVIEW_ID), "utf8");
  await decide("restore");
  expect(decision()).toMatchObject({ action: "restore" });
  expect(decision()?.reviewState).toBeUndefined();
  expect(readFileSync(reviewStatePath(project, REVIEW_ID), "utf8")).toBe(archived);

  const other = "22222222-2222-4222-8222-222222222222";
  await openReviewRound(project, { pr, viewer: "user", ...revision, sessionId: SESSION, source: "desktop" });
  sessionAttempt(other);
  await decide("delete", other);
  expect(decision(other)?.reviewState).toBe(`abandoned round 2 of ${REVIEW_ID}`);
  expect((await readReviewState(project, REVIEW_ID))?.rounds.map((round) => round.state)).toEqual(["abandoned", "abandoned"]);
});

test("Complete never touches review.json", async () => {
  await pausedRound();
  sessionAttempt();
  const before = readFileSync(reviewStatePath(project, REVIEW_ID), "utf8");
  await expect(decide("complete")).rejects.toThrow("No managed review package");
  expect(readFileSync(reviewStatePath(project, REVIEW_ID), "utf8")).toBe(before);
});

test("a ready round, another range and an attempt that is not a session's are left alone, and the result says so", async () => {
  await openReviewRound(project, { pr, viewer: "user", ...revision, sessionId: SESSION, source: "desktop" });
  await updateReviewRound(project, REVIEW_ID, { state: "ready", verdict: "comment" });
  sessionAttempt();
  await decide("close");
  expect(decision()?.reviewState).toMatch(/^unchanged: .*already ready/);
  expect((await readReviewState(project, REVIEW_ID))?.rounds[0]?.state).toBe("ready");

  const imported = "33333333-3333-4333-8333-333333333333";
  await openReviewRound(project, { pr, viewer: "user", ...revision, headSha: "c".repeat(40), sessionId: SESSION, source: "desktop" });
  sessionAttempt(imported, "existing");
  await decide("archive", imported);
  expect(decision(imported)?.reviewState).toBeUndefined();
  // Flow 566 (R1): the new head before publication is pass 2 of round 1, still planning.
  expect((await readReviewState(project, REVIEW_ID))?.rounds.map((round) => [round.number, round.state, round.passes?.length])).toEqual([[1, "planning", 2]]);
});

test("a review.json that cannot be read never fails the decision; the decision says it failed", async () => {
  const file = reviewStatePath(project, REVIEW_ID);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ schema: "keryx.review", version: 99, id: REVIEW_ID }));
  sessionAttempt();
  await decide("close");
  expect(store.byId(ATTEMPT)?.run.closure).toBe("closed");
  expect(decision()).toMatchObject({ action: "close", reviewState: expect.stringMatching(/^failed: .*version 99/) });
  expect(readFileSync(file, "utf8")).toBe(JSON.stringify({ schema: "keryx.review", version: 99, id: REVIEW_ID }));
});
