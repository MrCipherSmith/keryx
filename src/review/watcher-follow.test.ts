import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRuleRequest } from "../commands/review-rules";
import type { ReviewBoardSnapshot, ReviewCard } from "./board-types";
import type { DeskRevision, DeskRun, DeskRunKey } from "./desk-run-types";
import { applyReviewRuleAction } from "./review-rules";
import { configureWatcher, pollWatcher } from "./watcher";
import { followTarget, followWatchedPullRequests } from "./watcher-follow";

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
const board = (...cards: ReviewCard[]): ReviewBoardSnapshot => ({
  version: 1, ...key, repositories: [key.repo], fetchedAt: new Date().toISOString(), cards, warnings: [],
});
const follow = (number: number, on: boolean) => applyReviewRuleAction(cwd, key, { kind: "follow", number, follow: on });

test("the update range is the card's when the latest round reviewed an older range and nothing is in flight", () => {
  expect(followTarget([run()], card())).toEqual({ baseSha: sha("b"), headSha: sha("2") });
  expect(followTarget([run({ headSha: sha("2") })], card())).toBeNull();
  expect(followTarget([run(), run({ id: "2", state: "running", round: 2, headSha: sha("2") })], card())).toBeNull();
  expect(followTarget([run({ state: "queued" })], card())).toBeNull();
  // No review to keep current: an imported review is not a round to update.
  expect(followTarget([], card())).toBeNull();
  expect(followTarget([run({ source: "existing" })], card())).toBeNull();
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

test("a followed PR gets one update round per new range; own and unfollowed PRs are left alone", async () => {
  configureWatcher(cwd, key, 1);
  follow(7, true);
  follow(8, true);
  const calls: { key: DeskRunKey; revision: DeskRevision }[] = [];
  const advance = async (_project: string, deskKey: DeskRunKey, revision: DeskRevision) => { calls.push({ key: deskKey, revision }); };
  const history = () => [run()];
  const cards = [card(), card({ number: 8, author: "Me" }), card({ number: 9 })];
  await followWatchedPullRequests(cwd, key, cards, advance, history);
  expect(calls).toEqual([{ key: { ...key, number: 7 }, revision: { baseSha: sha("b"), headSha: sha("2") } }]);
  // The same range is never opened twice, even when the run has not shown up yet.
  await followWatchedPullRequests(cwd, key, cards, advance, history);
  expect(calls).toHaveLength(1);
  await followWatchedPullRequests(cwd, key, [card({ headSha: sha("3") })], advance, history);
  expect(calls.map((call) => call.revision.headSha)).toEqual([sha("2"), sha("3")]);
  const activity = applyReviewRuleAction(cwd, key, { kind: "status", number: 7 }).subscriptions![0]!.activity!;
  expect(activity.map((event) => event.kind)).toEqual(["follow", "follow"]);
  expect(activity[0]!.description).toContain("Opened an update round of your review on 3333333");
});

test("a transient failure is retried on the next poll; a refusal waits for the next head", async () => {
  configureWatcher(cwd, key, 1);
  follow(7, true);
  let attempts = 0;
  const failing = (message: string) => async () => { attempts++; throw new Error(message); };
  await followWatchedPullRequests(cwd, key, [card()], failing("unavailable: GitHub did not answer."), () => [run()]);
  await followWatchedPullRequests(cwd, key, [card()], failing("unavailable: GitHub did not answer."), () => [run()]);
  expect(attempts).toBe(2);
  await followWatchedPullRequests(cwd, key, [card()], failing("stale: A later round of this Review already exists."), () => [run()]);
  await followWatchedPullRequests(cwd, key, [card()], failing("stale: again"), () => [run()]);
  expect(attempts).toBe(3);
  const [latest] = applyReviewRuleAction(cwd, key, { kind: "status", number: 7 }).subscriptions![0]!.activity!;
  expect(latest!.description).toBe("Could not open the update round on 2222222: A later round of this Review already exists.");
});

test("the poll follows only when the tick wires an advance, and a paused watcher opens nothing", async () => {
  configureWatcher(cwd, key, 1);
  follow(7, true);
  const calls: DeskRevision[] = [];
  const advanceFollowed = async (_p: string, _k: DeskRunKey, revision: DeskRevision) => { calls.push(revision); };
  await pollWatcher(cwd, key, { fetch: async () => board(card()) });
  expect(calls).toEqual([]);
  // Without a recorded review the watcher has nothing to update.
  await pollWatcher(cwd, key, { fetch: async () => board(card()), advanceFollowed });
  expect(calls).toEqual([]);
});
