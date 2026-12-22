import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRuleRequest } from "../commands/review-rules";
import type { ReviewBoardSnapshot, ReviewCard } from "./board-types";
import { DeskRunStore, deskRunRoot } from "./desk-run-store";
import type { DeskRevision, DeskRun, DeskRunKey } from "./desk-run-types";
import type { OnHeadMove } from "./head-move";
import { applyReviewRuleAction } from "./review-rules";
import { roundStatus, type AuthorEvent } from "./round-continuation";
import { configureWatcher, pollWatcher } from "./watcher";
import { authorEvents, followMode, followTarget, followWatchedPullRequests, type FollowRequest, type FollowReviews } from "./watcher-follow";

const key = { repo: "team/shop", repositoryId: "R_test", viewer: "me" };
const sha = (c: string) => c.repeat(40);
let cwd: string;
let previous: string | undefined;
beforeEach(() => {
  previous = process.env.KERYX_DATA_DIR;
  cwd = mkdtempSync(join(tmpdir(), "keryx-follow-"));
  process.env.KERYX_DATA_DIR = cwd;
});
afterEach(() => {
  if (previous === undefined) delete process.env.KERYX_DATA_DIR;
  else process.env.KERYX_DATA_DIR = previous;
  rmSync(cwd, { recursive: true, force: true });
});

const card = (overrides: Partial<ReviewCard> = {}): ReviewCard => ({
  number: 7, title: "Change", url: "", state: "open", draft: false, author: "someone", assignees: [], reviewers: [],
  decision: null, ci: "passed", baseSha: sha("b"), headSha: sha("2"), updatedAt: "1", ...overrides,
});
const run = (overrides: Partial<DeskRun> = {}) => ({
  id: "11111111-1111-4111-8111-111111111111", state: "completed", source: "manual", round: 1,
  baseSha: sha("b"), headSha: sha("1"), createdAt: "2026-12-01T00:00:00.000Z", ...overrides,
}) as DeskRun;
const publishedAt = "2026-12-02T00:00:00.000Z";
/** Round 1 published on head 1 (R3); `skipped` closes it the same way (D-C1). */
const published = (overrides: Partial<DeskRun> = {}) => run({ publication: "published", publicationAt: publishedAt, ...overrides });
const board = (...cards: ReviewCard[]): ReviewBoardSnapshot => ({
  version: 1, ...key, repositories: [key.repo], fetchedAt: new Date().toISOString(), cards, warnings: [],
});
const follow = (number: number, on: boolean) => applyReviewRuleAction(cwd, key, { kind: "follow", number, follow: on });
const reviews = (runs: () => DeskRun[], stored: Record<number, OnHeadMove> = {}): FollowReviews => ({
  history: () => ({ runs: runs() }),
  policies: () => new Map(Object.entries(stored).map(([number, mode]) => [Number(number), mode])),
});
type Call = { number: number; revision: DeskRevision } & FollowRequest;
const recorder = () => {
  const calls: Call[] = [];
  const advance = async (_project: string, deskKey: DeskRunKey, revision: DeskRevision, request: FollowRequest) => {
    calls.push({ number: deskKey.number, revision, ...request });
  };
  return { calls, advance };
};
const activity = (number = 7) => applyReviewRuleAction(cwd, key, { kind: "status", number }).subscriptions!.find((sub) => sub.number === number)!.activity!;

describe("AC11: watcher routing by publication state", () => {
  test("a push on an unpublished round queues a pass of the same round; on a published round a new round", () => {
    expect(followTarget([run()], card())).toEqual({ step: "catch-up", round: 1, revision: { baseSha: sha("b"), headSha: sha("2") } });
    expect(followTarget([published()], card())).toEqual({ step: "new-round", round: 2, revision: { baseSha: sha("b"), headSha: sha("2") } });
    // A skipped publication closes the round like a publication (D-C1).
    expect(followTarget([run({ publication: "skipped", publicationAt: publishedAt })], card())).toMatchObject({ step: "new-round", round: 2 });
    // A later pass of round 1 is caught up as pass of round 1, not a round 2.
    expect(followTarget([run(), run({ id: "2", pass: 2, headSha: sha("2"), createdAt: "2026-12-01T01:00:00.000Z" })], card({ headSha: sha("3") })))
      .toMatchObject({ step: "catch-up", round: 1 });
  });

  test("a base-only change queues nothing, before or after publication (R2)", () => {
    const baseOnly = card({ baseSha: sha("c"), headSha: sha("1") });
    expect(followTarget([run()], baseOnly)).toBeNull();
    expect(followTarget([published()], baseOnly)).toBeNull();
    expect(followTarget([run()], card({ headSha: sha("1") }))).toBeNull();
  });

  test("review_requested for this account after publication queues a new round; before it, or a comment, does not (R4, D-C2)", () => {
    const current = card({ headSha: sha("1") });
    const after: AuthorEvent = { kind: "review_requested", at: "2026-12-03T00:00:00.000Z" };
    expect(followTarget([published()], current)).toBeNull();
    expect(followTarget([published()], current, { events: [after] })).toMatchObject({ step: "new-round", round: 2, revision: { headSha: sha("1") } });
    expect(followTarget([published()], current, { events: [{ ...after, at: "2026-12-01T12:00:00.000Z" }] })).toBeNull();
    expect(followTarget([published()], current, { events: [{ kind: "comment", at: "2026-12-03T00:00:00.000Z" }] })).toBeNull();
    // A head the watcher saw pushed before the publication is not an answer to it.
    expect(followTarget([published()], card(), { events: [{ kind: "push", at: "2026-12-01T12:00:00.000Z", headSha: sha("2") }] })).toBeNull();
    // On an unpublished round a review request changes nothing: the round already reviews this head.
    expect(followTarget([run()], current, { events: [after] })).toBeNull();
  });

  test("only push events and review requests for this account are author events", () => {
    const at = "2026-12-03T00:00:00.000Z";
    const base = { number: 7, at, headSha: sha("2"), description: "" };
    expect(authorEvents([
      { ...base, kind: "push" },
      { ...base, kind: "review_requested", reviewer: "ME" },
      { ...base, kind: "review_requested", reviewer: "team/core" },
      { ...base, kind: "review_submitted", reviewer: "someone" },
      { ...base, kind: "updated" },
      { ...base, number: 8, kind: "push" },
    ], 7, "me")).toEqual([{ kind: "push", at, headSha: sha("2") }, { kind: "review_requested", at }]);
  });

  test("no Review, or only an imported one, has nothing to follow", () => {
    expect(followTarget([], card())).toBeNull();
    expect(followTarget([run({ source: "existing" })], card())).toBeNull();
  });

  test("the poll routes a push to a pass, and a review request recorded after publication to a new round", async () => {
    configureWatcher(cwd, key, 1);
    follow(7, true);
    const { calls, advance } = recorder();
    let runs = [run()];
    const followReviews = reviews(() => runs);
    const poll = (current: ReviewCard) => pollWatcher(cwd, key, { fetch: async () => board(current), advanceFollowed: advance, followReviews });
    await poll(card({ headSha: sha("1") })); // Baseline: the round is current.
    expect(calls).toEqual([]);
    await poll(card()); // Push: a pass of round 1.
    expect(calls.map(({ step, number, revision }) => ({ step, number, head: revision.headSha }))).toEqual([{ step: "catch-up", number: 7, head: sha("2") }]);
    expect(calls[0]!.events).toMatchObject([{ kind: "push", headSha: sha("2") }]);
    // Pass 2 reviewed head 2 and the round was published there; the base moving changes nothing.
    runs = [run(), published({ id: "2", pass: 2, headSha: sha("2"), createdAt: "2026-12-01T01:00:00.000Z" })];
    await poll(card({ baseSha: sha("c") }));
    expect(calls).toHaveLength(1);
    // The author asks this account to review again: round 2 opens on the same head, its own attempt.
    await poll(card({ baseSha: sha("c"), reviewers: ["me"] }));
    expect(calls.map(({ step, revision }) => [step, revision.headSha])).toEqual([["catch-up", sha("2")], ["new-round", sha("2")]]);
    expect(calls[1]!.events.map((event) => event.kind)).toEqual(["push", "review_requested"]);
    expect(activity().filter((event) => event.kind === "follow").map((event) => event.description)).toEqual([
      "Opened round 2 of your review on 2222222 after the author's response.",
      "Queued pass of round 1 of your review on 2222222.",
    ]);
  });
});

describe("AC10: on_head_move decides what the watcher queues", () => {
  test("a pass waiting on the operator's answer is in flight: no second pass until it ends", () => {
    // An attempt waiting on a question stays `running`; the pending question is only a flag on the run list.
    const waiting = run({ id: "2", pass: 2, state: "running", headSha: sha("2"), createdAt: "2026-12-01T01:00:00.000Z" });
    const moved = card({ headSha: sha("3") });
    expect(roundStatus([run(), waiting])!.lastPass.inProgress).toBe(true);
    expect(followTarget([run(), waiting], moved)).toBeNull();
    // Ended without an answer (partial): same head queues nothing, a moved head is caught up (R1.6).
    const partial = { ...waiting, state: "partial" } as DeskRun;
    expect(followTarget([run(), partial], card())).toBeNull();
    expect(followTarget([run(), partial], moved)).toMatchObject({ step: "catch-up", round: 1 });
  });

  test("follow queues a pass only after the current pass finishes, and a new round after an author response", async () => {
    configureWatcher(cwd, key, 1);
    const { calls, advance } = recorder();
    let runs = [run({ state: "running" })];
    const followReviews = reviews(() => runs, { 7: "follow" });
    await followWatchedPullRequests(cwd, key, [card()], advance, followReviews);
    expect(calls).toEqual([]); // Never interrupts the running pass.
    runs = [run()];
    await followWatchedPullRequests(cwd, key, [card()], advance, followReviews);
    expect(calls.map((call) => call.step)).toEqual(["catch-up"]);
    // Published on head 2 with no answer from the author: nothing.
    runs = [published({ headSha: sha("2") })];
    await followWatchedPullRequests(cwd, key, [card()], advance, followReviews);
    expect(calls).toHaveLength(1);
    // The author pushes head 3: a new round, without user action.
    await followWatchedPullRequests(cwd, key, [card({ headSha: sha("3") })], advance, followReviews);
    expect(calls.map((call) => [call.step, call.revision.headSha])).toEqual([["catch-up", sha("2")], ["new-round", sha("3")]]);
  });

  test("ignore and ask queue nothing, before or after publication", async () => {
    configureWatcher(cwd, key, 1);
    const { calls, advance } = recorder();
    for (const mode of ["ignore", "ask"] as const) {
      expect(followTarget([run()], card(), { mode })).toBeNull();
      expect(followTarget([published()], card(), { mode })).toBeNull();
      for (const runs of [[run()], [published()]]) {
        await followWatchedPullRequests(cwd, key, [card()], advance, reviews(() => runs, { 7: mode }));
      }
    }
    expect(calls).toEqual([]);
  });

  test("the default reader takes the stored choice without reading attempts of an ask or ignore PR", async () => {
    configureWatcher(cwd, key, 1);
    const store = new DeskRunStore();
    for (const number of [7, 8, 9]) {
      store.atomic(() => store.requestManual(cwd, { ...key, number }, { baseSha: sha("b"), headSha: sha("1") }, null));
    }
    store.close();
    const db = new Database(join(deskRunRoot(), "runs.sqlite"));
    db.run("UPDATE reviews SET on_head_move='ignore' WHERE pr=8");
    db.run("UPDATE reviews SET on_head_move='follow' WHERE pr=9");
    db.close();
    const history = spyOn(DeskRunStore.prototype, "history");
    const rows = spyOn(DeskRunStore.prototype, "reviewRows");
    try {
      const { advance } = recorder();
      await followWatchedPullRequests(cwd, key, [card(), card({ number: 8 }), card({ number: 10 })], advance);
      expect(history).not.toHaveBeenCalled();
      await followWatchedPullRequests(cwd, key, [card(), card({ number: 9 })], advance);
      expect(history.mock.calls.map(([deskKey]) => deskKey.number)).toEqual([9]);
      expect(rows).not.toHaveBeenCalled();
    } finally {
      history.mockRestore();
      rows.mockRestore();
    }
  });

  test("the card's Follow review toggle reads as follow; otherwise the stored value applies", async () => {
    expect(followMode(true, "ignore")).toBe("follow");
    expect(followMode(false, "ignore")).toBe("ignore");
    expect(followMode(false, "follow")).toBe("follow");
    expect(followMode(false, undefined)).toBe("ignore");
    configureWatcher(cwd, key, 1);
    follow(7, true);
    const { calls, advance } = recorder();
    const cards = [card(), card({ number: 8 }), card({ number: 9 })];
    await followWatchedPullRequests(cwd, key, cards, advance, reviews(() => [run()], { 7: "ignore", 8: "follow", 9: "ask" }));
    expect(calls.map((call) => call.number)).toEqual([7, 8]);
  });
});

test("follow is a rules action that subscribes to every topic, and turning it off keeps the subscription", () => {
  expect(parseRuleRequest('{"kind":"follow","number":7,"follow":true}')).toEqual({ kind: "follow", number: 7, follow: true });
  expect(() => parseRuleRequest('{"kind":"follow","number":7}')).toThrow(/follow/);
  const subs = (snapshot: ReturnType<typeof follow>) => snapshot.subscriptions?.map(({ activity: _activity, ...rest }) => rest);
  expect(subs(follow(7, true))).toEqual([{ number: 7, topics: ["checks", "requests", "reviews", "status"], follow: true }]);
  // Editing topics in the subscription dialog keeps following on.
  expect(subs(applyReviewRuleAction(cwd, key, { kind: "subscription", number: 7, topics: ["checks"] })))
    .toEqual([{ number: 7, topics: ["checks"], follow: true }]);
  expect(subs(follow(7, false))).toEqual([{ number: 7, topics: ["checks"] }]);
  follow(7, true);
  // Unsubscribing stops following too.
  expect(subs(applyReviewRuleAction(cwd, key, { kind: "subscription", number: 7, topics: [] }))).toEqual([]);
});

test("a followed PR gets one attempt per round and head; own and unfollowed PRs are left alone", async () => {
  configureWatcher(cwd, key, 1);
  follow(7, true);
  follow(8, true);
  const { calls, advance } = recorder();
  const followReviews = reviews(() => [run()]);
  const cards = [card(), card({ number: 8, author: "Me" }), card({ number: 9 })];
  await followWatchedPullRequests(cwd, key, cards, advance, followReviews);
  expect(calls.map(({ number, step, revision }) => ({ number, step, revision }))).toEqual([{ number: 7, step: "catch-up", revision: { baseSha: sha("b"), headSha: sha("2") } }]);
  // The same head is never attempted twice for the round, even when the run has not shown up yet, nor when only the base moved.
  await followWatchedPullRequests(cwd, key, cards, advance, followReviews);
  await followWatchedPullRequests(cwd, key, [card({ baseSha: sha("c") })], advance, followReviews);
  expect(calls).toHaveLength(1);
  await followWatchedPullRequests(cwd, key, [card({ headSha: sha("3") })], advance, followReviews);
  expect(calls.map((call) => call.revision.headSha)).toEqual([sha("2"), sha("3")]);
  expect(activity().map((event) => event.kind)).toEqual(["follow", "follow"]);
  expect(activity()[0]!.description).toBe("Queued pass of round 1 of your review on 3333333.");
});

test("a transient failure is retried on the next poll; a refusal waits for the next head", async () => {
  configureWatcher(cwd, key, 1);
  follow(7, true);
  let attempts = 0;
  const failing = (message: string) => async () => { attempts++; throw new Error(message); };
  const followReviews = reviews(() => [run()]);
  await followWatchedPullRequests(cwd, key, [card()], failing("unavailable: GitHub did not answer."), followReviews);
  await followWatchedPullRequests(cwd, key, [card()], failing("unavailable: GitHub did not answer."), followReviews);
  expect(attempts).toBe(2);
  await followWatchedPullRequests(cwd, key, [card()], failing("round-published: Round 1 was published, so it takes no further pass."), followReviews);
  await followWatchedPullRequests(cwd, key, [card()], failing("stale: again"), followReviews);
  expect(attempts).toBe(3);
  const [latest] = activity();
  expect(latest!.description).toBe("Could not catch round 1 up to 2222222: Round 1 was published, so it takes no further pass.");
});

test("the poll follows only when the tick wires an advance, and a paused watcher opens nothing", async () => {
  configureWatcher(cwd, key, 1);
  follow(7, true);
  const calls: DeskRevision[] = [];
  const advanceFollowed = async (_p: string, _k: DeskRunKey, revision: DeskRevision) => { calls.push(revision); };
  await pollWatcher(cwd, key, { fetch: async () => board(card()), followReviews: reviews(() => [run()]) });
  expect(calls).toEqual([]);
  // Without a recorded review the watcher has nothing to update.
  await pollWatcher(cwd, key, { fetch: async () => board(card()), advanceFollowed });
  expect(calls).toEqual([]);
});
