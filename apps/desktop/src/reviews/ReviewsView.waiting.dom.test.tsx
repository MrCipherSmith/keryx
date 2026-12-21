import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { ComponentProps } from "react";
import type { Root } from "react-dom/client";
import { reviewNeedsViewer, type ReviewSummary, type ReviewsSnapshot } from "../../../../src/review/review-entity";
import type { fetchReviews } from "../platform/review";
import type { reviewRules } from "../platform/reviewRules";
import type { reviewRun } from "../platform/reviewRuns";
import { registerDom, unregisterDom } from "../test/dom";

// The "what waits" line leads to the reviews that wait for the viewer, and a failed read drops the line's reviews clause.

let root: Root;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let ReviewsView: typeof import("./ReviewsView").ReviewsView;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ({ ReviewsView } = await import("./ReviewsView"));
  const host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
beforeEach(async () => { await act(async () => root.render(null)); });
afterAll(async () => {
  await act(async () => root.unmount());
  await unregisterDom();
});

const time = "2026-11-20T10:00:00Z";
function review(number: number, state: ReviewSummary["state"], publication: ReviewSummary["publication"] = "pending"): ReviewSummary {
  const sha = "c".repeat(40);
  return { id: "review-" + number, number, card: { number, title: "Change " + number, url: "u" + number, state: "open", draft: false, author: "lee",
    assignees: [], reviewers: [], decision: null, ci: "passed", baseSha: "b", headSha: "h", updatedAt: time }, state, freshness: { kind: "current" }, onHeadMove: "ask",
  closedAt: null, rounds: [], latestRound: 1, reviewed: { baseSha: sha, headSha: sha }, archived: false, findings: null, publication, source: "manual", flowId: null, tokens: null };
}
const reviews = [review(1, "running", null), review(2, "needs_answer"), review(3, "published", "published"), review(4, "ready")];
const snapshot = (): ReviewsSnapshot => ({ version: 1, repo: "org/repo", repositories: ["org/repo"], repositoryId: "repo1", viewer: "ann", fetchedAt: time, reviews, warnings: [] });
const waiting = reviews.filter(reviewNeedsViewer).map(item => "#" + item.number);
const shown = () => [...document.body.querySelectorAll(".review-summary-card .flow-id")].map(id => id.textContent);

const noRuns: typeof reviewRun = async () => ({ version: 1, runs: [] });
const noRules: typeof reviewRules = async () => ({ version: 1, rules: [], choice: { mode: "project" }, activity: [] }) as never;
type ViewProps = ComponentProps<typeof import("./ReviewsView").ReviewsView>;
const render = (load: typeof fetchReviews, extra: Partial<ViewProps> = {}) =>
  act(async () => { root.render(createElement(ReviewsView, { key: "k", cwd: "/project", active: true, load, runCommand: noRuns, rulesCommand: noRules, ...extra })); });

test("a waiting-reviews request shows only the reviews that wait for the viewer, and is handed back once", async () => {
  const handled: number[] = [];
  const load: typeof fetchReviews = async () => snapshot();
  await render(load);
  expect(waiting.length > 0 && waiting.length < reviews.length).toBe(true);
  await render(load, { waitingFocus: 1, onWaitingHandled: nonce => handled.push(nonce) });
  expect(handled).toEqual([1]);
  expect(shown().sort()).toEqual([...waiting].sort());
  const toggle = document.body.querySelector<HTMLButtonElement>('button[aria-label="Needs you"]');
  expect(toggle?.getAttribute("aria-pressed")).toBe("true");
  await act(async () => { toggle!.click(); });
  expect(shown().length > waiting.length).toBe(true);
});

test("a failed refresh reports the failure, a later good read clears it", async () => {
  const states: boolean[] = [];
  let fail = false;
  const load: typeof fetchReviews = async () => { if (fail) throw new Error("gh failed"); return snapshot(); };
  const onReadFailed = (failed: boolean) => states.push(failed);
  await render(load, { onReadFailed, reloadSignal: 0 });
  expect(states.at(-1)).toBe(false);
  fail = true;
  await render(load, { onReadFailed, reloadSignal: 1 });
  expect(states.at(-1)).toBe(true);
  fail = false;
  await render(load, { onReadFailed, reloadSignal: 2 });
  expect(states.at(-1)).toBe(false);
});
