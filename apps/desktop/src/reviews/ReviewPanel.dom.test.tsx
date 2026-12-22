import { afterAll, beforeAll, expect, test } from "bun:test";
import type { ComponentProps } from "react";
import type { Root } from "react-dom/client";
import type { DeskReviewOptions } from "../../../../src/review/desk-run-options";
import { DESK_RUN_SCOPE, type DeskRun, type DeskRunSnapshot } from "../../../../src/review/desk-run-types";
import type { ReviewAttemptSummary, ReviewSummary } from "../../../../src/review/review-entity";
import type { ReviewRunAction, reviewRun } from "../platform/reviewRuns";
import type { FlowCard } from "../platform/commands";
import { registerDom, unregisterDom } from "../test/dom";
import type { ReviewPanel } from "./ReviewPanel";
import type { PublicationRequest, PublicationSettings, PublicationState } from "../../../../src/review/desk-publication-types";
import type { ReviewCard } from "../review/types";

// The review interface moved here from the Pull requests panel ("Keryx review" tab): these are its tests,
// run against the Review panel of the Reviews tab.
let root: Root;
let renderComponent: (props: ComponentProps<typeof ReviewPanel>) => Promise<void>;
let act: (task: () => void | Promise<void>) => Promise<void>;
beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  const panel = (await import("./ReviewPanel")).ReviewPanel;
  const { ToastProvider } = await import("../components/Toasts");
  const host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
  // The app renders the panel under its toast provider; the tests read the toasts the panel raises.
  renderComponent = props => act(async () => { root.render(React.createElement(ToastProvider, null, React.createElement(panel, props))); });
});
const toastTitles = () => [...document.querySelectorAll(".toast-title")].map(node => node.textContent);
afterAll(async () => { await act(() => root.unmount()); await unregisterDom(); });

const time = "2026-11-19T12:00:00Z";
const pr: ReviewCard = {
  number: 42, title: "Fix owner lookup", url: "https://github.com/owner/repo/pull/42",
  state: "open", draft: false, author: "tester", reviewers: [], assignees: [], decision: "APPROVED", ci: "passed",
  headSha: "head", baseSha: "base", updatedAt: time,
};
const running: DeskRun = {
  id: "attempt-1", scope: DESK_RUN_SCOPE, baseSha: "base", headSha: "head", source: "manual", state: "running", phase: "Reviewing diff",
  reason: "", createdAt: time, startedAt: time, finishedAt: null, result: null,
};
const complete: DeskRun = { ...running, state: "completed", phase: "Consolidated", finishedAt: time,
  result: { reviewed: { baseSha: "base", headSha: "head" }, verdict: "REQUEST_CHANGES", coverage: "complete",
    findings: { blocker: 1, major: 0, minor: 0, info: 0 }, report: "Incorrect owner on rename <script>alert(1)</script>" } };

const target = { repo: "owner/repo", viewer: "tester", repositoryId: "node" };
function summary(card: ReviewCard): ReviewSummary {
  return { id: "review-" + card.number, number: card.number, card, state: "ready", freshness: { kind: "current" }, onHeadMove: "ask",
    closedAt: null, rounds: [{ number: 1, baseSha: card.baseSha, headSha: card.headSha, previousRunId: null, attempts: [] }],
    latestRound: 1, reviewed: null, archived: false, findings: null, publication: null, source: "manual", flowId: null, tokens: null };
}
type Extra = Partial<Pick<ComponentProps<typeof ReviewPanel>, "reviewIntent" | "publishCommand" | "onAccessLost" | "onClose" | "onOpenReviewSession">> & { onRefreshBoard?: () => void };
async function show(command: typeof reviewRun, card: ReviewCard, { onRefreshBoard = () => {}, onClose = () => {}, ...extra }: Extra = {}) {
  await renderComponent({ cwd: "/project", target, review: summary(card), runCommand: command, onRefresh: onRefreshBoard, onClose, ...extra });
}
function btn(text: string) {
  const b = [...document.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") ?? b.textContent) === text);
  if (!b) throw new Error("Missing button " + text);
  return b;
}
const click = (name: string) => act(async () => btn(name).click());

test("a closed Flow of the PR is neither shown before an open one nor preselected in the launch form", async () => {
  const flow = (id: string, status: string, day: string): FlowCard => ({
    id, dir: id + "-work", idValid: true, commandRef: null, title: "Work " + id, status, previousStatus: null, blocked: false,
    owner: null, prUrl: pr.url, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0, acConfirmed: 0,
    updatedAt: `2026-12-${day}T00:00:00Z`, completionExceptions: false, error: null,
  });
  const [closed, open] = [flow("010", "closed", "02"), flow("020", "in-progress", "01")];
  /** The Flow the panel links, and the one its launch form starts with. `ran` is the Flow of the last attempt on this range. */
  const launch = async (flows: FlowCard[], ran?: string) => {
    const runs: DeskRun[] = ran ? [{ ...running, state: "failed", finishedAt: time, options: { mode: "auto", adaptive: true,
      modelPools: { strong: [], middle: [], light: [] }, flowId: ran } }] : [];
    await act(() => root.render(null));
    await renderComponent({ cwd: "/project", target, review: summary(pr), flows, reviewModels: [{ provider: "p", model: "m", label: "M" }],
      runCommand: async () => ({ version: 1, runs }), onRefresh() {}, onClose() {}, onOpenFlow() {} });
    await click(ran ? "Retry review" : "Start review");
    const select = [...document.querySelectorAll("label")].find(l => l.textContent?.startsWith("Associated Flow"))!.querySelector("select")!;
    return [document.querySelector(".review-associated-flow")?.textContent, select.value];
  };
  expect(await launch([closed, open])).toEqual(["Flow #020 · Work 020", "020"]);
  expect(await launch([closed])).toEqual(["Flow #010 · Work 010", ""]);
  // The last attempt ran with the Flow that has been closed since: a new start takes the open one.
  expect(await launch([closed, open], "010")).toEqual(["Flow #010 · Work 010", "020"]);
  await act(() => root.render(null));
});

test("completion pre-fills the coordinator reason and requires an explicit exception", async () => {
  let attempt: DeskRun = { ...running, state: "partial", finishedAt: time };
  const actions: ReviewRunAction[] = [];
  await act(() => root.render(null));
  await show(async (_cwd, _key, action) => {
    actions.push(action);
    if (action.kind === "readiness") return { version: 1, runs: [attempt], completion: { checks: [
      { id: "reviewers", title: "All reviewers reported", evidence: "Two reviewers did not report", canWaive: true },
    ] } };
    if (action.kind === "status" && action.id) return { version: 1, runs: [{ ...attempt, coordinatorActivity: [
      { kind: "message", final: true, text: "Suggested review action: complete — Retain the explicitly limited result." },
    ] }] };
    if (action.kind === "decide") attempt = { ...attempt, closure: "completed",
      decision: { action: action.decision, reason: action.reason, at: time } };
    return { version: 1, runs: [attempt] };
  }, pr);
  await click("Complete review");
  const dialog = document.querySelector('[role="dialog"][aria-modal="true"]:has(textarea)')!;
  expect(dialog.querySelector("textarea")?.value).toBe("Retain the explicitly limited result.");
  expect([...dialog.querySelectorAll("button")].find(button => button.textContent === "Complete review")?.disabled).toBe(true);
  await act(async () => dialog.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click());
  await click("Complete with exceptions");
  expect(actions.find(action => action.kind === "decide")).toEqual({ kind: "decide", id: attempt.id,
    decision: "complete", reason: "Retain the explicitly limited result.", waive: ["reviewers"] });
  expect(document.body.textContent).toContain("Completed by operator");
  await act(() => root.render(null));
});

test("starts the pinned range, ignores an older read and polls through to a distinct local verdict", async () => {
  let old!: (r: DeskRunSnapshot) => void;
  let launched = false;
  const actions: ReviewRunAction[] = [];
  const command: typeof reviewRun = async (_cwd, key, action) => {
    expect(key).toEqual({ repo: "owner/repo", repositoryId: "node", viewer: "tester", number: 42 });
    actions.push(action);
    if (action.kind === "start") { launched = true; return { version: 1, runs: [running] }; }
    if (launched) return { version: 1, runs: [complete] };
    return new Promise(resolve => { old = resolve; });
  };
  const clock: Window = window;
  const schedule = clock.setInterval, cancel = clock.clearInterval;
  const activeTimers = new Map<number, () => void>();
  let nextTimer = -1;
  clock.setInterval = (fn, delay, ...args) => {
    if (delay !== 3000 || typeof fn !== "function") return schedule.call(window, fn, delay, ...args);
    const id = nextTimer--;
    activeTimers.set(id, () => fn(...args));
    return id;
  };
  clock.clearInterval = id => {
    if (id === undefined || !activeTimers.delete(id)) cancel.call(window, id);
  };
  try {
    await show(command, pr);
    expect(btn("Checking review…").disabled).toBe(true);
    await act(async () => old({ version: 1, runs: [] }));
    await click("Refresh runs");
    await click("Start review");
    expect(actions.at(-1)).toEqual({ kind: "start", baseSha: "base", headSha: "head" });
    expect(document.body.textContent).toContain("Reviewing diff");
    await act(async () => old({ version: 1, runs: [] }));
    expect(document.body.textContent).toContain("In progress");
    expect(activeTimers.size).toBe(1);
    const [tick] = activeTimers.values();
    const beforeTick = actions.length;
    await act(async () => { tick!(); });
    expect(actions.slice(beforeTick)).toEqual([{ kind: "status" }]);
    const outcome = document.querySelector('article [aria-label="Review result"]');
    expect(outcome?.textContent).toContain("REQUEST_CHANGES");
    expect(document.body.textContent).toContain("GitHub review decision · Approved");
    expect(outcome?.textContent).toContain("1 blocker");
    expect(document.querySelector(".desk-run-report summary")?.textContent).toBe("Open review report");
    const disclosure = document.querySelector<HTMLDetailsElement>(".desk-run-report")!;
    expect(disclosure.open).toBe(false);
    await act(async () => { disclosure.open = true; disclosure.dispatchEvent(new Event("toggle")); });
    expect(disclosure.textContent).toContain("Incorrect owner on rename");
    expect(disclosure.querySelector("script")).toBeNull();
    await click("View review result");
    expect(actions.filter(a => a.kind === "start")).toHaveLength(1);
  } finally {
    clock.setInterval = schedule;
    clock.clearInterval = cancel;
  }
});

test("historic result survives a push, and retry and stop target the correct attempt", async () => {
  const newer = { ...pr, number: 43, headSha: "next" };
  const next: DeskRun = { ...running, id: "attempt-2", headSha: "next" };
  const actions: ReviewRunAction[] = [];
  const command: typeof reviewRun = async (_cwd, _key, action) => {
    actions.push(action);
    if (action.kind === "status") return { version: 1, runs: [complete] };
    if (action.kind === "start") return { version: 1, runs: [next, complete] };
    return { version: 1, runs: [{ ...next, state: "cancelled", reason: "Stopped by user" }, complete] };
  };
  await show(command, newer);
  await click("New review round");
  expect(document.querySelectorAll("article.desk-run")).toHaveLength(1);
  expect(document.body.textContent).not.toContain("Earlier revision");
  await click("Stop review");
  expect(actions.at(-1)).toEqual({ kind: "cancel", id: "attempt-2" });
  expect(document.body.textContent).toContain("Stopped by user");
  await click("Retry review");
  expect(actions.at(-1)).toEqual({ kind: "start", baseSha: "base", headSha: "next" });
});

test("shows the latest completed plan with its own revision and scope, not current card metadata", async () => {
  const oldBase = "a".repeat(40), oldHead = "b".repeat(40);
  const newerBase = "c".repeat(40), newerHead = "d".repeat(40);
  const historical = (id: string, createdAt: string, title: string, files: number, additions: number): DeskRun => ({
    ...complete,
    id,
    baseSha: oldBase,
    headSha: oldHead,
    pullRequestTitle: title,
    createdAt,
    pullRequestScope: {
      changeStats: { files, additions, deletions: 4 },
      files: [{ path: `src/${id}.ts`, additions, deletions: 4 }],
      filesComplete: true,
    },
    reviewerProgress: {
      planned: 1, finished: 1, completed: 1, wave: 1, sessions: [],
      planSummary: {
        baseSha: oldBase, headSha: oldHead, files: [`src/${id}.ts`], filesComplete: true,
        checks: [{ name: "review-logic", category: "baseline", slices: ["slice-01"], assignments: [
          { wave: 1, slices: ["slice-01"], tier: "middle", tierReason: "Reviewer default", provider: "openai-codex", model: "gpt-6.1-terra" },
        ] }],
        sliceReasons: [], checksComplete: true,
      },
    },
  });
  const latest = historical("latest-plan", "2026-11-19T12:00:00Z", "Title at reviewed head", 3, 31);
  const older = historical("older-plan", "2026-11-18T12:00:00Z", "Older title", 2, 21);
  const currentCard = {
    ...pr, title: "Current card title", baseSha: newerBase, headSha: newerHead,
    changeStats: { files: 1, additions: 2, deletions: 1 },
  };
  await show(async () => ({ version: 1, runs: [older, latest] }), currentCard);

  const summaryNode = document.querySelector<HTMLElement>(".review-plan-summary")!;
  expect(summaryNode.dataset.headSha).toBe(oldHead);
  expect(summaryNode.querySelector("h3")?.textContent).toBe("Title at reviewed head");
  expect(summaryNode.textContent).toContain("3 files changed");
  expect(summaryNode.textContent).toContain("+31");
  expect(summaryNode.textContent).toContain("src/latest-plan.ts");
  expect(summaryNode.textContent).not.toContain("Current card title");
  expect(summaryNode.textContent).not.toContain("+2");
  await act(() => root.render(null));
});

test("does not show a terminal plan summary when the attempt has no pinned plan data", async () => {
  await show(async () => ({ version: 1, runs: [complete] }), pr);
  expect(document.querySelector(".review-plan-summary")).toBeNull();
  await act(() => root.render(null));
});

test("a late status from another PR cannot reveal its report and a closed PR cannot launch", async () => {
  let finish!: (r: DeskRunSnapshot) => void;
  const waiting: typeof reviewRun = () => new Promise(resolve => { finish = resolve; });
  await show(waiting, { ...pr, number: 44 });
  await show(async () => ({ version: 1, runs: [] }), { ...pr, number: 45, state: "merged" });
  await act(async () => finish({ version: 1, runs: [complete] }));
  expect(document.body.textContent).toContain("No Keryx reviews");
  expect(document.body.textContent).not.toContain("Start review");
  expect(document.body.textContent).not.toContain("Incorrect owner");
});

test("a stale range keeps the board refresh action through status polling; denied history removes stored reports", async () => {
  let deny = false, refreshed = 0, denied = "";
  const command: typeof reviewRun = async (_cwd, _key, action) => {
    if (action.kind === "start") throw new Error("stale: Range changed");
    if (deny) throw new Error("access: Permission revoked");
    return { version: 1, runs: [complete] };
  };
  await show(command, { ...pr, number: 46, baseSha: "new-base" }, {
    onRefreshBoard: () => { refreshed++; },
    onAccessLost: message => { denied = message; },
  });
  await click("New review round");
  expect(btn("New review round").disabled).toBe(true);
  await click("Refresh runs");
  // The Review panel lives in the Reviews tab: its refresh re-reads that list, not "the board".
  expect(document.body.textContent).toContain("The PR revision changed. Refresh to load the latest range.");
  await click("Refresh");
  expect(refreshed).toBe(1);
  const attempt = document.querySelector(`article[aria-label="Review attempt ${complete.id}"]`)!;
  expect(attempt.textContent).toContain("REQUEST_CHANGES");
  const disclosure = attempt.querySelector<HTMLDetailsElement>(".desk-run-report")!;
  await act(async () => { disclosure.open = true; disclosure.dispatchEvent(new Event("toggle")); });
  expect(disclosure.textContent).toContain("Incorrect owner on rename");
  deny = true;
  await click("Refresh runs");
  expect(document.body.contains(attempt)).toBe(false);
  expect(document.querySelector("article.desk-run")).toBeNull();
  expect(denied).toBe("access: Permission revoked");
  expect(document.body.textContent).not.toContain("Incorrect owner");
});

test("opening one deferred report loads its own attempt and leaves concurrent history polling enabled", async () => {
  const item: DeskRun = { ...complete, result: { ...complete.result!, report: "", reportDeferred: true } };
  const actions: ReviewRunAction[] = [];
  let finish!: (s: DeskRunSnapshot) => void;
  const command: typeof reviewRun = async (_cwd, _key, action) => {
    actions.push(action);
    if (action.kind === "status" && action.id) return new Promise(resolve => { finish = resolve; });
    return { version: 1, runs: [item] };
  };
  await show(command, { ...pr, number: 48 });
  await click("View review result");
  expect(actions).toEqual([{ kind: "status" }]);
  const disclosure = document.querySelector<HTMLDetailsElement>(".desk-run-report")!;
  await act(async () => { disclosure.open = true; disclosure.dispatchEvent(new Event("toggle")); });
  expect(actions.at(-1)).toEqual({ kind: "status", id: complete.id });
  await click("Refresh runs");
  expect(actions).toEqual([{ kind: "status" }, { kind: "status", id: complete.id }, { kind: "status" }]);
  expect(disclosure.textContent).not.toContain("Incorrect owner on rename");
  await act(async () => finish({ version: 1, runs: [complete] }));
  expect(disclosure.textContent).toContain("Incorrect owner on rename");
  expect(actions.filter(action => action.kind === "status" && action.id)).toHaveLength(1);
});

test("a closed result from an earlier review scope stays readable and allows a new run", async () => {
  const archived = { ...complete, id: "archived-attempt", scope: "earlier-profile" };
  const requests: ReviewRunAction[] = [];
  await show(async (_cwd, _key, action) => {
    requests.push(action);
    return { version: 1, runs: action.kind === "start" ? [running, archived] : [archived] };
  }, pr);
  expect(document.body.textContent).toContain("Open review report");
  await click("Retry review");
  expect(requests.at(-1)).toEqual({ kind: "start", baseSha: pr.baseSha, headSha: pr.headSha });
});

test("a partial worker result is the primary action and a separate retry starts the review", async () => {
  const partial: DeskRun = { ...complete, state: "partial", result: { ...complete.result!, coverage: "partial" } };
  const actions: ReviewRunAction[] = [];
  await show(async (_cwd, _key, action) => {
    actions.push(action);
    return { version: 1, runs: action.kind === "start" ? [running, partial] : [partial] };
  }, pr);
  await click("View review result");
  expect(actions).toEqual([{ kind: "status" }]);
  await click("Retry review");
  expect(actions).toContainEqual({ kind: "start", baseSha: pr.baseSha, headSha: pr.headSha });
});

test("docked review actions let Tab and Shift+Tab leave the panel", async () => {
  await show(async () => ({ version: 1, runs: [complete] }), { ...pr, number: 105 });
  await click("View review result");
  const publish = btn("Publish to GitHub");
  const first = document.querySelector<HTMLButtonElement>('.review-run-history button')!;
  const tab = (shiftKey: boolean) => document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }),
  );
  first.focus();
  expect(tab(true)).toBe(true);
  publish.focus();
  expect(tab(false)).toBe(true);
});

test("a scheduled review shares the card action and identifies its rule and budget in history", async () => {
  const scheduled: DeskRun = { ...running, source: "scheduled", schedule: {
    project: "/project", ruleId: "r", ruleName: "Core team on green", event: "review_requested", recipient: "org/core",
    author: "", assignee: "", requireGreen: true, budgetMinutes: 7, budgetTokens: 15000, attemptKey: "work",
  } };
  const actions: ReviewRunAction[] = [];
  await show(async (_cwd, _key, action) => { actions.push(action); return { version: 1, runs: [scheduled] }; }, { ...pr, number: 78 });
  await click("View active review");
  expect(document.body.textContent).toContain("Scheduled");
  expect(document.body.textContent).toContain("Core team on green");
  expect(document.body.textContent).toContain("7 min");
  expect(actions.some(action => action.kind === "start")).toBe(false);
});

test("review history shows measured tokens for each reviewer, the orchestrator and the run", async () => {
  const usage = {
    coordinator: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    reviewers: [
      { reviewer: "review-logic", provider: "codex", model: "test-model", inputTokens: 1200, outputTokens: 34, totalTokens: 1234, cacheReadTokens: 600, cost: { amount: 0.005, currency: "USD" } },
      { reviewer: "review-style", inputTokens: 15, estimatedCost: { amount: 0.001, currency: "USD" } },
    ],
    total: { inputTokens: 1215, outputTokens: 34, totalTokens: 1249, reportedCosts: [{ amount: 0.005, currency: "USD" }] },
    partial: true,
  };
  await show(async () => ({ version: 1, runs: [{ ...complete, usage }] }), { ...pr, number: 81 });
  await click("View review result");
  const table = document.querySelector<HTMLTableElement>('table[aria-label="Token usage"]')!;
  const details = table.closest("details")!;
  const summary = details.querySelector("summary")!;
  expect(details.open).toBe(false);
  expect(summary.textContent).toContain(`${(1249).toLocaleString()} tokens`);
  expect(summary.textContent).toContain("Partial");
  summary.click();
  expect(details.open).toBe(true);
  expect(table.closest('[role="region"]')?.getAttribute("tabindex")).toBe("0");
  const cells = (name: string) => Array.from(table.rows).find(row => row.cells[0]?.textContent?.startsWith(name))!;
  expect(table.textContent).toContain("Cache read");
  expect(cells("Orchestrator").cells[1]!.textContent).toBe("0");
  expect(cells("review-logic").cells[0]!.textContent).toContain("codex");
  expect(cells("review-logic").cells[0]!.textContent).toContain("test-model");
  expect(cells("review-logic").cells[1]!.textContent).toBe((1200).toLocaleString());
  expect(cells("review-logic").textContent).toContain("600");
  expect(cells("review-logic").textContent).toContain(`${(0.005).toLocaleString()} USD`);
  expect(table.textContent).toContain("Estimated cost");
  expect(cells("review-style").textContent).toContain(`${(0.001).toLocaleString()} USD`);
  expect(cells("review-style").cells[2]!.getAttribute("aria-label")).toBe("Unreported");
  expect(cells("Total").textContent).toContain(`Reported subtotal · ${(0.005).toLocaleString()} USD`);
  expect(cells("Total").cells[1]!.textContent).toBe((1215).toLocaleString());
  expect(document.body.textContent).toContain("Partial usage");
  summary.click();
  expect(details.open).toBe(false);
});

test("an old result without usage and a scheduled run with an unlimited budget stay readable", async () => {
  const scheduled: DeskRun = { ...complete, source: "scheduled", schedule: {
    project: "/project", ruleId: "r", ruleName: "Team", event: "push", recipient: null,
    author: "", assignee: "", requireGreen: false, budgetMinutes: 12, budgetTokens: null, attemptKey: "work",
  } };
  await show(async () => ({ version: 1, runs: [scheduled] }), { ...pr, number: 82 });
  await click("View review result");
  expect(document.body.textContent).toContain("12 min");
  expect(document.body.textContent).toContain("No token limit");
  expect(document.body.textContent).toContain("Token usage was not recorded");
  expect(document.querySelector('table[aria-label="Token usage"]')).toBeNull();
});

test("a metered subscription review can have measured tokens with no reported price", async () => {
  const measured = { inputTokens: 1000, outputTokens: 10, totalTokens: 1010 };
  const usage = {
    total: measured, coordinator: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    reviewers: [{ reviewer: "review-logic", provider: "codex", ...measured }], partial: false,
  };
  await show(async () => ({ version: 1, runs: [{ ...complete, usage }] }), { ...pr, number: 83 });
  await click("View review result");
  const table = document.querySelector('table[aria-label="Token usage"]')!;
  expect(table.querySelector("tfoot")?.textContent).toContain((1010).toLocaleString());
  expect(table.textContent).not.toMatch(/cost/i);
  expect(document.body.textContent).toContain("Cost unavailable for this run.");
  expect(document.body.textContent).not.toContain("Partial usage");
});

test("a reviewer session follows its own wave through completion and Escape returns focus to its row", async () => {
  const early = { id: "logic-1", reviewer: "review-logic", wave: 1, state: "completed" as const };
  const current = { id: "logic-2", reviewer: "review-logic", wave: 2, state: "running" as const,
    provider: "codex", model: "review-model", startedAt: time };
  let finished = false, closeSheet = 0;
  const actions: ReviewRunAction[] = [];
  const command: typeof reviewRun = async (_cwd, _target, action) => {
    actions.push(action);
    const recent = finished ? { ...current, state: "completed" as const, finishedAt: "2026-11-19T12:00:35Z",
      usage: { inputTokens: 0, outputTokens: 21, totalTokens: 21 } } : current;
    const detailed = action.kind === "status" && action.activityId === running.id;
    const session = detailed ? { ...recent, activity: [{ at: time, label: finished ? "Review saved" : "Reading file" }] } : recent;
    return { version: 1, runs: [{ ...(finished ? complete : running),
      reviewerProgress: { planned: 2, finished: finished ? 2 : 1, completed: finished ? 2 : 1, wave: 2, sessions: [early, session] } }] };
  };
  await show(command, { ...pr, number: 91 }, { onClose: () => { closeSheet++; } });
  await click("View active review");
  expect(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("50");
  const list = document.querySelector<HTMLDetailsElement>(".review-sessions")!;
  await act(async () => list.querySelector("summary")!.click());
  const row = list.querySelector<HTMLButtonElement>('[aria-label="Open review-logic session, wave 2, In progress"]')!;
  row.focus();
  await act(async () => row.click());
  const dialog = document.querySelector<HTMLElement>(".dialog")!;
  expect(dialog.textContent).toContain("review-model");
  expect(dialog.textContent).toContain("Reading file");
  expect(dialog.textContent).toContain("Wave 2");
  expect(dialog.textContent).toContain("Tokens unreported");
  finished = true;
  actions.length = 0;
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(actions).toEqual([{ kind: "status", activityId: running.id }]);
  expect(dialog.textContent).toContain("Review saved");
  expect(dialog.textContent).toContain("0 in");
  expect(dialog.textContent).toContain("35s");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true })); });
  expect(document.querySelector(".dialog")).toBeNull();
  expect(closeSheet).toBe(0);
  expect(document.activeElement).toBe(row);
});

test("a starting attempt shows pending assignment totals while preparing the plan", async () => {
  await show(async () => ({ version: 1, runs: [running] }), { ...pr, number: 92 });
  await click("View active review");
  const progress = document.querySelector('[role="progressbar"]');
  expect(progress).toBeNull();
  expect(document.querySelector(".review-progress-caption")?.textContent).toContain("Assignment totals pending");
});

test("expanding a historical session recovers its recorded failure without assigning a duration or token estimate", async () => {
  const command: typeof reviewRun = async (_cwd, _target, action) => {
    const item = action.kind === "status" && (action.id === complete.id || action.activityId === complete.id) ? { ...complete,
      reviewerProgress: { planned: null, wave: 3, finished: 1, sessions: [{ id: "partial-runner", reviewer: "review-style", wave: 3,
        state: "failed" as const, activity: [{ label: "Runner exited" }] },
        { id: "queued-runner", reviewer: "review-logic", wave: 4, state: "planned" as const }] } } : complete;
    return { version: 1, runs: [item] };
  };
  await show(command, { ...pr, number: 93 });
  await click("View review result");
  const details = document.querySelector<HTMLDetailsElement>(".review-sessions")!;
  await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
  const row = details.querySelector<HTMLButtonElement>('[aria-label="Open review-style session, wave 3, Failed"]')!;
  expect(details.querySelector<HTMLButtonElement>('[aria-label="review-logic session, wave 4, Planned"]')?.disabled).toBe(true);
  await act(async () => row.click());
  const dialog = document.querySelector(".dialog")!;
  expect(dialog.textContent).toContain("Failed");
  expect(dialog.textContent).toContain("Runner exited");
  expect(dialog.textContent).toContain("Time unreported");
  expect(dialog.textContent).toContain("Tokens unreported");
  await click("Close");
});

test("interrupted reviewer dialog marks its recorded tokens partial", async () => {
  await show(async () => ({ version: 1, runs: [{ ...complete,
    reviewerProgress: { planned: 1, wave: 1, finished: 1, sessions: [{
      id: "interrupted", reviewer: "review-logic", wave: 1, state: "cancelled",
      usage: { inputTokens: 9, outputTokens: 2, totalTokens: 11 }, usagePartial: true,
    }] } }] }), { ...pr, number: 94 });
  await click("View review result");
  const details = document.querySelector<HTMLDetailsElement>(".review-sessions")!;
  await act(async () => { details.open = true; details.dispatchEvent(new Event("toggle")); });
  const row = details.querySelector<HTMLButtonElement>('[aria-label="Open review-logic session, wave 1, Cancelled"]')!;
  await act(async () => row.click());
  expect(document.querySelector(".dialog")!.textContent).toContain("Partial tokens · 9 in / 2 out / 11 total");
  await click("Close");
});

test("previews a GitHub draft, collects finding answers and only publishes the confirmed settings on submit", async () => {
  const actions: PublicationRequest[] = [];
  let refuseSubmission = true;
  let saved: PublicationSettings | undefined;
  const firstOption = `option:${"a".repeat(64)}` as const;
  const secondOption = `option:${"b".repeat(64)}` as const;
  const defaults: PublicationSettings = { inline: true, general: true, keryxTemplate: true, overlay: true, verdict: "changes", verdictOverride: null, answers: {} };
  const questions: PublicationState["questions"] = [
    { id: "first", text: "Keep the owner finding?", options: [
      { id: firstOption, label: "Include the ownership finding" },
      { id: secondOption, label: "Omit it as out of scope" },
    ] },
    { id: "second", text: "Keep the unrelated case?", recommendation: "dismiss" },
  ];
  await show(async () => ({ version: 1, runs: [complete] }), pr, {
    publishCommand: async (cwd, subject, request) => {
      expect(cwd).toBe("/project");
      expect(subject).toEqual({ repo: "owner/repo", viewer: "tester", repositoryId: "node", number: 42 });
      expect(request.id).toBe(complete.id);
      actions.push(request);
      if (request.kind === "submit" && refuseSubmission) {
        refuseSubmission = false;
        throw new Error("permission: GitHub refused the review. Check the project's account and its permission to submit reviews.");
      }
      const settings = request.settings ?? saved ?? defaults;
      if (request.kind === "save") saved = settings;
      return {
        version: 1, settings, questions, overlayAvailable: true,
        body: "Draft lead-in\n\n## Formatted draft\n\n<script>alert(1)</script>\n\n[Ignore link](https://example.invalid)\n\n![Remote image](https://example.invalid/image.png)\n\n<img src='https://example.invalid/raw.png'>",
        inlineCount: settings.inline ? 1 : 0, canSubmit: true, digest: actions.length.toString(16).padStart(64, "0"),
        inlineComments: settings.inline ? [{ path: "src/owner.ts", line: 73,
          body: "**Inline body**\n\n[Inert link](https://example.invalid)\n\n![Inert image](https://example.invalid/inline.png)" }] : [],
        ...(saved ? { savedAt: time } : {}),
        ...(request.kind === "submit" ? { publishedUrl: pr.url + "#pullrequestreview-17" } : {}),
      };
    },
  });
  await click("View review result");
  await click("Publish to GitHub");
  let dialog = document.querySelector<HTMLElement>(".dialog")!;
  expect(dialog.querySelector(".review-publish-markdown h2")?.textContent).toBe("Formatted draft");
  expect(Array.from(dialog.querySelectorAll(".review-publish-markdown :is(script, img, a[href])"), node => node.outerHTML)).toEqual([]);
  expect(dialog.querySelector(".review-publish-markdown a")?.textContent).toBe("Ignore link");
  expect(btn("Submit review").disabled).toBe(true);
  expect(dialog.textContent).toContain("Question 1 of 2");
  const label = (name: string) => [...dialog.querySelectorAll<HTMLLabelElement>("label")].find(label => label.textContent?.trim().startsWith(name));
  const field = (name: string) => label(name)!.querySelector<HTMLInputElement>("input")!;
  expect(dialog.textContent).toContain("The report has no recommendation.");
  expect(label("Include the ownership finding")?.textContent).not.toContain("Recommended");
  expect(label("Keep finding")).toBeUndefined();
  expect(field("Use recommendation").checked).toBe(true);
  expect(label("Use recommendation")?.textContent).toContain("Request changes");
  const inline = dialog.querySelector<HTMLDetailsElement>(".review-publish-inline")!;
  expect(inline.open).toBe(false);
  await act(async () => { inline.open = true; inline.dispatchEvent(new Event("toggle")); });
  expect(inline.textContent).toContain("src/owner.ts:73");
  expect(inline.querySelector("strong")?.textContent).toBe("Inline body");
  expect(inline.querySelector("img, a[href]")).toBeNull();
  await act(async () => field("Inline comments").click());
  expect(dialog.querySelector(".review-publish-inline")).toBeNull();
  await act(async () => field("Inline comments").click());
  const restoredInline = dialog.querySelector<HTMLDetailsElement>(".review-publish-inline")!;
  expect(restoredInline.open).toBe(true);
  expect(restoredInline.textContent).toContain("src/owner.ts:73");
  await act(async () => field("General comment").click());
  expect(field("General comment").checked).toBe(false);
  expect(restoredInline.textContent).toContain("src/owner.ts:73");
  expect(dialog.textContent).toContain("English · Keryx template + project overlay");
  expect(label("Project overlay")).toBeUndefined();
  await act(async () => field("Approve with suggestions").click());
  await act(async () => field("Omit it as out of scope").click());
  await click("Next question");
  expect(dialog.textContent).toContain("Question 2 of 2");
  expect(label("Dismiss finding")?.textContent).toContain("Recommended");
  await act(async () => field("Dismiss finding").click());
  expect(actions.every(action => action.kind === "preview")).toBe(true);
  await click("Save locally");
  const answers = { first: secondOption, second: "dismiss" };
  expect(actions.at(-1)).toMatchObject({ kind: "save", settings: { verdict: "suggestions", verdictOverride: "suggestions", overlay: true, answers } });
  expect(dialog.textContent).toContain("Last saved locally");
  await click("Close");
  await click("Publish to GitHub");
  dialog = document.querySelector<HTMLElement>(".dialog")!;
  expect(field("Omit it as out of scope").checked).toBe(true);
  await click("Next question");
  expect(field("Dismiss finding").checked).toBe(true);
  const digest = actions.length.toString(16).padStart(64, "0");
  await click("Submit review");
  expect(actions.at(-1)).toMatchObject({ kind: "submit", digest, settings: { answers } });
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain("permission to submit reviews");
  expect(field("Approve with suggestions").checked).toBe(true);
  expect(field("Dismiss finding").checked).toBe(true);
  await click("Submit review");
  expect(actions.at(-1)).toMatchObject({ kind: "submit", digest, settings: { answers } });
  expect(dialog.textContent).toContain("Review published on GitHub.");
  await click("Close");
});

test("updates automatic verdicts and only enables submission after the latest coalesced preview", async () => {
  const requests: PublicationRequest[] = [];
  const waiters: (() => void)[] = [];
  let holdPreviews = true;
  let refuseRefresh = false;
  const openReview: typeof reviewRun = async () => ({ version: 1, runs: [complete] });
  const defaults: PublicationSettings = { inline: false, general: true, keryxTemplate: true, overlay: false,
    verdict: "comment", verdictOverride: null, answers: {} };
  await show(openReview, { ...pr, number: 45 }, {
    publishCommand: async (_cwd, _subject, request) => {
      const index = requests.push(request);
      const settings = request.settings ?? defaults;
      if (request.kind === "preview" && request.refresh && refuseRefresh) {
        refuseRefresh = false;
        throw new Error("Could not refresh the review.");
      }
      if (request.kind === "preview" && request.settings && holdPreviews) {
        await new Promise<void>(resolve => { waiters.push(resolve); });
      }
      return {
        version: 1, settings: { ...settings, verdict: settings.verdictOverride ??
          (settings.answers.held === "uphold" ? "changes" : "comment") },
        body: `Preview ${index}`, inlineCount: 0, overlayAvailable: false,
        canSubmit: settings.general || settings.inline, digest: index.toString(16).padStart(64, "0"),
        questions: [{ id: "held", text: "Include the finding?", recommendation: "uphold" }],
      };
    },
  });
  await click("View review result");
  await click("Publish to GitHub");
  expect(requests[0]).toMatchObject({ kind: "preview", refresh: true });
  const dialog = document.querySelector<HTMLElement>(".dialog")!;
  const input = (name: string) => [...dialog.querySelectorAll("label")]
    .find(node => node.textContent?.trim().startsWith(name))!.querySelector("input")!;
  expect(dialog.textContent).toContain("Comment only recommended");
  await act(async () => input("Keep finding").click());
  await act(async () => input("General comment").click());
  await act(async () => input("Inline comments").click());
  expect(requests).toHaveLength(2);
  expect(input("General comment").checked).toBe(false);
  expect(input("Inline comments").checked).toBe(true);
  expect(btn("Save locally").disabled).toBe(true);
  expect(btn("Submit review").disabled).toBe(true);
  await act(async () => waiters.shift()!());
  expect(requests).toHaveLength(3);
  expect(requests[2]).toMatchObject({ kind: "preview", settings: { keryxTemplate: true, general: false, inline: true,
    verdictOverride: null, answers: { held: "uphold" } } });
  expect(dialog.textContent).not.toContain("Preview 2");
  expect(btn("Submit review").disabled).toBe(true);
  await act(async () => waiters.shift()!());
  expect(dialog.textContent).toContain("Request changes recommended");
  expect(btn("Submit review").disabled).toBe(false);
  holdPreviews = false;

  await act(async () => input("Comment only").click());
  expect(requests.at(-1)).toMatchObject({ settings: { verdictOverride: "comment" } });
  expect(input("Comment only").checked).toBe(true);
  await act(async () => input("Use recommendation").click());
  expect(requests.at(-1)).toMatchObject({ settings: { verdictOverride: null } });
  expect(dialog.textContent).toContain("Request changes recommended");
  refuseRefresh = true;
  await click("Refresh preview");
  expect(dialog.querySelector("[role=alert]")?.textContent).toContain("Could not refresh the review.");
  expect(btn("Submit review").disabled).toBe(true);
  await click("Refresh preview");
  expect(requests.at(-1)).toMatchObject({ kind: "preview", refresh: true, settings: { verdictOverride: null, verdict: "changes" } });
  await click("Submit review");
  expect(requests.at(-1)).toMatchObject({ kind: "submit", digest: "7".padStart(64, "0"),
    settings: { verdictOverride: null, verdict: "changes", answers: { held: "uphold" } } });
  await click("Close");
});

test("the general comment is edited in the dialog, reset to the generated text, and an agent's saved edit is kept", async () => {
  const requests: PublicationRequest[] = [];
  const defaults: PublicationSettings = { inline: false, general: true, keryxTemplate: true, overlay: false,
    verdict: "comment", verdictOverride: null, answers: {} };
  // The saved draft, as the CLI keeps it: an agent's edit lands here while the dialog is open.
  let savedEdit: string | undefined;
  await show(async () => ({ version: 1, runs: [complete] }), { ...pr, number: 46 }, {
    publishCommand: async (_cwd, _subject, request) => {
      requests.push(request);
      const settings = request.kind === "edit" ? defaults : request.settings ?? defaults;
      const named = Object.hasOwn(settings, "bodyOverride");
      const edit = named ? settings.bodyOverride ?? undefined : savedEdit;
      if (request.kind === "save" || request.kind === "submit") savedEdit = edit;
      return {
        version: 1, settings: { ...settings, ...(edit !== undefined && { bodyOverride: edit }) },
        body: edit ?? "Generated text", ...(edit !== undefined && { edited: true as const, generatedBody: "Generated text" }),
        inlineCount: 0, overlayAvailable: false, canSubmit: true, digest: requests.length.toString(16).padStart(64, "0"), questions: [],
      };
    },
  });
  await click("View review result");
  await click("Publish to GitHub");
  const dialog = document.querySelector<HTMLElement>(".dialog")!;
  const preview = () => dialog.querySelector(".review-publish-markdown")?.textContent;
  expect(preview()).toContain("Generated text");

  // An agent edits the draft after the dialog opened: Refresh preview shows it, since the dialog names no edit of its own.
  savedEdit = "Agent text";
  await click("Refresh preview");
  expect(requests.at(-1)).toMatchObject({ kind: "preview", refresh: true });
  expect(Object.hasOwn((requests.at(-1) as { settings: PublicationSettings }).settings, "bodyOverride")).toBe(false);
  expect(preview()).toContain("Agent text");
  expect(dialog.querySelector(".review-publish-preview-header .badge")?.textContent).toBe("Edited");

  // The operator edits: nothing can be saved or sent until the edit is applied.
  await click("Edit");
  const editor = dialog.querySelector<HTMLTextAreaElement>(".review-publish-editor textarea")!;
  expect(editor.value).toBe("Agent text");
  expect(btn("Submit review").disabled).toBe(true);
  expect(btn("Save locally").disabled).toBe(true);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(editor, "Operator text");
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Apply");
  expect(requests.at(-1)).toMatchObject({ kind: "preview", settings: { bodyOverride: "Operator text" } });
  expect(preview()).toContain("Operator text");
  await click("Submit review");
  expect(requests.at(-1)).toMatchObject({ kind: "submit", settings: { bodyOverride: "Operator text" } });

  await click("Reset to generated");
  expect(requests.at(-1)).toMatchObject({ kind: "preview", settings: { bodyOverride: null } });
  expect(preview()).toContain("Generated text");
  expect([...dialog.querySelectorAll("button")].some(node => node.textContent === "Reset to generated")).toBe(false);
  await click("Close");
});

test("a moved head locks the dialog to the as-is Comment for the reviewed commit", async () => {
  const requests: PublicationRequest[] = [];
  const reviewedHead = "b".repeat(40);
  const currentHead = "c".repeat(40);
  const settings: PublicationSettings = { inline: false, general: true, keryxTemplate: true, overlay: false,
    verdict: "comment", verdictOverride: "comment", answers: {} };
  const command = async (_cwd: string, _target: unknown, request: PublicationRequest): Promise<PublicationState> => {
    requests.push(request);
    return { version: 1, settings, body: `Reviewed commit \`${reviewedHead}\`.`, inlineCount: 0, questions: [],
      overlayAvailable: false, canSubmit: true, digest: "d".repeat(64), headMoved: { reviewedHead, currentHead }, catchUp: { headSha: currentHead } };
  };
  await show(async () => ({ version: 1, runs: [{ ...complete, round: 3 }] }), { ...pr, number: 47 }, { publishCommand: command });
  await click("View review result");
  await click("Publish to GitHub");
  const dialog = document.querySelector<HTMLElement>(".dialog")!;
  const input = (name: string) => [...dialog.querySelectorAll("label")]
    .find(node => node.textContent?.trim().startsWith(name))!.querySelector("input")!;
  expect(dialog.querySelector(".review-detail-meta")?.textContent).toContain("Desktop round 3");
  const status = dialog.querySelector(".review-publish-head-moved")!;
  expect(status.textContent).toContain("bbbbbbb");
  expect(status.textContent).toContain("ccccccc");
  expect(status.matches(".inline-banner.tone-warn[role=status]")).toBe(true);
  expect(status.textContent).toContain("The verdict is Comment only, and inline comments are off");
  // Each locked control is explained by the notice.
  for (const legend of ["Include in the review", "Review verdict"]) {
    const fieldset = [...dialog.querySelectorAll("fieldset")].find(node => node.querySelector("legend")?.textContent === legend)!;
    expect(fieldset.getAttribute("aria-describedby")).toBe(status.id);
  }
  expect(status.id).not.toBe("");
  expect(input("Comment only").checked).toBe(true);
  for (const name of ["Use recommendation", "Approve", "Request changes", "Comment only", "Inline comments"]) {
    expect(input(name).matches(":disabled")).toBe(true);
  }
  expect(input("General comment").matches(":disabled")).toBe(false);
  expect(() => btn("Submit review")).toThrow("Missing button");
  // The panel offers catching the round up as the first footer action.
  expect(dialog.querySelector(".review-publish-footer button")?.textContent).toBe("Catch up round to ccccccc");
  await click("Publish as is for bbbbbbb");
  expect(requests.at(-1)).toMatchObject({ kind: "submit", digest: "d".repeat(64) });
  await click("Close");

  const React = await import("react");
  const { ReviewPublishDialog } = await import("../review/ReviewPublishDialog");
  let updates = 0;
  await act(async () => root.render(React.createElement(ReviewPublishDialog, {
    cwd: "/project", target: { repo: "owner/repo", viewer: "tester", repositoryId: "node", number: 47 }, id: complete.id,
    command, onCatchUp: () => { updates++; }, onClose() {},
  })));
  const footer = document.querySelector(".review-publish-footer")!;
  expect(footer.querySelector("button")?.textContent).toBe("Catch up round to ccccccc");
  await click("Catch up round to ccccccc");
  expect(updates).toBe(1);
  await act(async () => root.render(null));
});

test("Catch up round is offered only while the head has moved and the review is unpublished", async () => {
  const React = await import("react");
  const { ReviewPublishDialog } = await import("../review/ReviewPublishDialog");
  const reviewedHead = "b".repeat(40);
  const base: PublicationState = { version: 1, settings: { inline: false, general: true, keryxTemplate: true, overlay: false,
    verdict: "comment", verdictOverride: "comment", answers: {} }, body: "Draft", inlineCount: 0, questions: [],
    overlayAvailable: false, canSubmit: true, digest: "f".repeat(64) };
  // Each pair: the state, and text that proves the dialog rendered that state.
  const states: Array<[PublicationState, string]> = [
    [base, "Submit review"],
    [{ ...base, canSubmit: false, headMoved: { reviewedHead, currentHead: "c".repeat(40) },
      publishedUrl: "https://github.com/owner/repo/pull/47#pullrequestreview-1" }, "Review published on GitHub."],
  ];
  for (const [state, rendered] of states) {
    await act(async () => root.render(React.createElement(ReviewPublishDialog, {
      cwd: "/project", target: { repo: "owner/repo", viewer: "tester", repositoryId: "node", number: 47 }, id: complete.id,
      command: async () => state, onCatchUp: () => {}, onClose() {},
    })));
    expect(document.querySelector(".dialog")?.textContent).toContain(rendered);
    expect(document.querySelector(".review-publish-footer")?.textContent).not.toContain("Catch up round to");
    await act(async () => root.render(null));
  }
});

test("a Skip that review.json could not record shows its warning; the skip itself stands", async () => {
  const React = await import("react");
  const { ReviewPublishDialog } = await import("../review/ReviewPublishDialog");
  const draft: PublicationState = { version: 1, settings: { inline: false, general: true, keryxTemplate: true, overlay: false,
    verdict: "comment", verdictOverride: "comment", answers: {} }, body: "Draft", inlineCount: 0, questions: [],
    overlayAvailable: false, canSubmit: true, digest: "f".repeat(64) };
  const warning = "The skip is saved, but review.json could not record it: disk full.";
  const kinds: string[] = [];
  await act(async () => root.render(React.createElement(ReviewPublishDialog, {
    cwd: "/project", target: { repo: "owner/repo", viewer: "tester", repositoryId: "node", number: 47 }, id: complete.id,
    command: async (_cwd, _target, request) => {
      kinds.push(request.kind);
      return request.kind === "skip" ? { ...draft, skipped: true, reviewStateWarning: warning } : draft;
    },
    onClose() {},
  })));
  expect(document.querySelector(".review-publish-state-warning")).toBeNull();
  await act(async () => [...document.querySelectorAll("button")].find(node => node.textContent === "Skip publication")!.click());
  expect(kinds.at(-1)).toBe("skip");
  const dialog = document.querySelector(".dialog")!;
  expect(dialog.textContent).toContain("Publication skipped. This review is saved locally.");
  expect(dialog.querySelector('.review-publish-state-warning[role="status"]')?.textContent).toBe(warning);
  await act(async () => root.render(null));
});

/** A finished attempt on `reviewedHead` whose publish dialog reports that the PR moved to `currentHead`. */
function headMovedFixture(number: number, extraOptions: Partial<DeskReviewOptions> = {}) {
  const reviewedHead = "b".repeat(40);
  const currentHead = "c".repeat(40);
  const options: DeskReviewOptions = { mode: "manual", adaptive: true, maxParallel: 3, flowId: "488",
    modelPools: { strong: [], middle: [], light: [] }, ...extraOptions };
  const reviewed: DeskRun = { ...complete, id: "attempt-reviewed", headSha: reviewedHead, options,
    result: { ...complete.result!, reviewed: { baseSha: "base", headSha: reviewedHead } } };
  const next: DeskRun = { ...running, id: "attempt-next", headSha: currentHead, previousRunId: reviewed.id };
  const actions: ReviewRunAction[] = [];
  let started = false;
  const command: typeof reviewRun = async (_cwd, key, action) => {
    expect(key).toEqual({ ...target, number });
    actions.push(action);
    if (action.kind === "catch-up") {
      started = true;
      return { version: 1, runs: [next, reviewed], startedRunId: next.id };
    }
    return { version: 1, runs: started ? [next, reviewed] : [reviewed] };
  };
  const publishCommand = async (): Promise<PublicationState> => ({ version: 1, settings: { inline: false, general: true,
    keryxTemplate: true, overlay: false, verdict: "comment", verdictOverride: "comment", answers: {} }, body: "Draft",
    inlineCount: 0, questions: [], overlayAvailable: false, canSubmit: true, digest: "d".repeat(64),
    headMoved: { reviewedHead, currentHead }, catchUp: { headSha: currentHead } });
  return { reviewedHead, currentHead, options, reviewed, next, actions, command, publishCommand };
}

/** Opens the publish dialog of `id` from the History menu of the mounted Review panel. */
async function publishFromHistory(id: string, head: string) {
  await act(async () => [...document.querySelectorAll("button")].find(node => node.textContent?.includes("History"))!.click());
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => node.textContent?.includes(head.slice(0, 9)))!.click());
  const session = document.querySelector(`article[aria-label="Review attempt ${id}"]`)!;
  await act(async () => [...session.querySelectorAll("button")].find(node => node.textContent === "Publish to GitHub")!.click());
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test("Catch up round is disabled while another review action runs, and nothing starts or refreshes the board", async () => {
  const { reviewedHead, reviewed, publishCommand } = headMovedFixture(52);
  const other: DeskRun = { ...running, id: "attempt-other", headSha: "x".repeat(40) };
  const actions: ReviewRunAction[] = [];
  const cancel = deferred();
  let refreshed = 0;
  await show(async (_cwd, _key, action) => {
    actions.push(action);
    if (action.kind === "cancel") await cancel.promise;
    return { version: 1, runs: [other, reviewed] };
  }, { ...pr, number: 52, headSha: reviewedHead }, { publishCommand, onRefreshBoard: () => { refreshed++; } });
  await click("Stop review");
  expect(actions.at(-1)).toEqual({ kind: "cancel", id: other.id });
  await publishFromHistory(reviewed.id, reviewedHead);
  expect(btn("Catch up round to ccccccc").disabled).toBe(true);
  await click("Catch up round to ccccccc");
  expect(actions.some(action => action.kind === "start" || action.kind === "catch-up")).toBe(false);
  expect(document.querySelector(".review-publish-footer")).not.toBeNull();
  expect(refreshed).toBe(0);
  await act(async () => cancel.resolve());
  expect(btn("Catch up round to ccccccc").disabled).toBe(false);
  await act(() => root.render(null));
});

test("a failed Catch up round start shows its error and does not refresh the board", async () => {
  const { reviewedHead, reviewed, publishCommand } = headMovedFixture(53);
  let refreshed = 0;
  await show(async (_cwd, _key, action) => {
    if (action.kind === "catch-up") throw new Error("The selected Keryx CLI refused the start.");
    return { version: 1, runs: [reviewed] };
  }, { ...pr, number: 53, headSha: reviewedHead }, { publishCommand, onRefreshBoard: () => { refreshed++; } });
  await click("Publish to GitHub");
  await click("Catch up round to ccccccc");
  expect(document.body.textContent).toContain("The selected Keryx CLI refused the start.");
  expect(refreshed).toBe(0);
  await act(() => root.render(null));
});

test("a refused Catch up round that says stale: is shown, but never as a moved range and never as lost access", async () => {
  const { reviewedHead, reviewed, publishCommand } = headMovedFixture(65);
  let lost = 0;
  await show(async (_cwd, _key, action) => {
    if (action.kind === "catch-up") throw new Error("stale: A later round of this Review already exists. Refresh the Review and update from its latest round.");
    return { version: 1, runs: [reviewed] };
  }, { ...pr, number: 65, headSha: reviewedHead }, { publishCommand, onAccessLost: () => { lost++; } });
  await click("Publish to GitHub");
  await click("Catch up round to ccccccc");
  expect(document.body.textContent).toContain("A later round of this Review already exists");
  expect(document.body.textContent).not.toContain("The PR revision changed. Refresh to load the latest range.");
  expect(lost).toBe(0);
  await act(() => root.render(null));
});

test("an Catch up round refused because the pull request moved again asks for a board refresh", async () => {
  const { reviewedHead, reviewed, publishCommand } = headMovedFixture(67);
  await show(async (_cwd, _key, action) => {
    if (action.kind === "catch-up") throw new Error("stale: The pull request revision has changed. Refresh the board to review its current range.");
    return { version: 1, runs: [reviewed] };
  }, { ...pr, number: 67, headSha: reviewedHead }, { publishCommand });
  await click("Publish to GitHub");
  await click("Catch up round to ccccccc");
  expect(document.body.textContent).toContain("The PR revision changed. Refresh to load the latest range.");
  await act(() => root.render(null));
});

test("a session attempt is labelled Session and offers no Desktop coordinator session", async () => {
  const { reviewedHead, reviewed } = headMovedFixture(66);
  const session: DeskRun = { ...reviewed, id: "attempt-session", source: "session" };
  const sessionButtons = () => document.querySelectorAll(".review-icon-action[aria-haspopup='dialog']").length;
  // A Desktop worker's attempt offers its coordinator session; the same attempt made in a session does not.
  await show(async () => ({ version: 1, runs: [reviewed] }), { ...pr, number: 66, headSha: reviewedHead }, { onOpenReviewSession: async () => {} });
  const workerButtons = sessionButtons();
  expect(workerButtons).toBeGreaterThan(0);
  await act(() => root.render(null));
  await show(async () => ({ version: 1, runs: [session] }), { ...pr, number: 66, headSha: reviewedHead }, { onOpenReviewSession: async () => {} });
  expect(document.body.textContent).toContain("Session");
  expect(document.body.textContent).not.toContain("Existing review");
  expect(sessionButtons()).toBe(workerButtons - 1);
  await act(() => root.render(null));
});

test("an inline review attempt opens its originating session from the panel", async () => {
  const { reviewedHead, reviewed } = headMovedFixture(66);
  const session = { ...reviewed, id: "attempt-session", source: "session" as const, sessionId: "originating-session" };
  const opened: string[] = [];
  await show(async () => ({ version: 1, runs: [session] }), { ...pr, number: 66, headSha: reviewedHead }, {
    onOpenReviewSession: async (_key, run) => { opened.push(run.id); },
  });
  await click("Open review session");
  expect(opened).toEqual([session.id]);
  await act(() => root.render(null));
});

test("Catch up round does not start when the current head already has a failed attempt, whatever the board shows", async () => {
  for (const [number, boardHead] of [[54, "c".repeat(40)], [55, "b".repeat(40)]] as const) {
    const { currentHead, reviewedHead, reviewed, publishCommand } = headMovedFixture(number);
    const failed: DeskRun = { ...running, id: "attempt-failed", headSha: currentHead, state: "failed", phase: "Failed",
      reason: "Reviewer crashed", finishedAt: time };
    const actions: ReviewRunAction[] = [];
    let refreshed = 0;
    // The earlier attempt is listed first, so the panel's latest attempt is not the failed one.
    await show(async (_cwd, _key, action) => {
      actions.push(action);
      return { version: 1, runs: [reviewed, failed] };
    }, { ...pr, number, headSha: boardHead }, { publishCommand, onRefreshBoard: () => { refreshed++; } });
    await publishFromHistory(reviewed.id, reviewedHead);
    await click("Catch up round to ccccccc");
    expect(actions.some(action => action.kind === "start" || action.kind === "catch-up")).toBe(false);
    // A board behind the push is re-read once, so the panel follows the head the attempt covers.
    expect(refreshed).toBe(boardHead === currentHead ? 0 : 1);
    // The attempt that already covers the current head is shown instead.
    expect(document.querySelector(".review-publish-footer")).toBeNull();
    expect(document.querySelector('article[aria-label="Review attempt attempt-failed"]')).not.toBeNull();
    expect(toastTitles()).toContain("Commit ccccccc already has a review attempt");
    await act(() => root.render(null));
  }
});

test("Catch up round starts a round when the only attempt on the current head is archived or imported", async () => {
  const archive = { action: "archive" as const, reason: "Superseded by hand", at: time };
  for (const [number, covering] of [[61, { decision: archive }], [62, { source: "existing" as const }]] as const) {
    const { currentHead, reviewedHead, reviewed, next, publishCommand } = headMovedFixture(number);
    const other: DeskRun = { ...complete, id: "attempt-other-on-head", headSha: currentHead, ...covering,
      result: { ...complete.result!, reviewed: { baseSha: "base", headSha: currentHead } } };
    const actions: ReviewRunAction[] = [];
    let started = false;
    await show(async (_cwd, _key, action) => {
      actions.push(action);
      if (action.kind === "catch-up") started = true;
      return { version: 1, runs: started ? [next, reviewed, other] : [reviewed, other], ...(action.kind === "catch-up" && { startedRunId: next.id }) };
    }, { ...pr, number, headSha: currentHead }, { publishCommand });
    await publishFromHistory(reviewed.id, reviewedHead);
    await click("Catch up round to ccccccc");
    expect(actions.filter(action => action.kind === "catch-up")).toHaveLength(1);
    expect(toastTitles()).not.toContain("Commit ccccccc already has a review attempt");
    await act(() => root.render(null));
  }
});

test("Catch up round shows the running attempt on the current head rather than a failed one", async () => {
  const { currentHead, reviewedHead, reviewed, publishCommand } = headMovedFixture(63);
  const failed: DeskRun = { ...running, id: "attempt-failed", headSha: currentHead, state: "failed", phase: "Failed",
    reason: "Reviewer crashed", finishedAt: time };
  const live: DeskRun = { ...running, id: "attempt-live", headSha: currentHead };
  const actions: ReviewRunAction[] = [];
  await show(async (_cwd, _key, action) => {
    actions.push(action);
    return { version: 1, runs: [reviewed, failed, live] };
  }, { ...pr, number: 63, headSha: currentHead }, { publishCommand });
  await publishFromHistory(reviewed.id, reviewedHead);
  await click("Catch up round to ccccccc");
  expect(actions.some(action => action.kind === "start" || action.kind === "catch-up")).toBe(false);
  // The running attempt is the panel's latest attempt: no dialog opens on the failed one.
  expect(document.querySelector(".dialog")).toBeNull();
  expect(document.querySelector('article[aria-label="Review attempt attempt-live"]')).not.toBeNull();
  expect(document.querySelector('article[aria-label="Review attempt attempt-failed"]')).toBeNull();
  await act(() => root.render(null));
});

test("an Catch up round that raced another action does not start, refresh the board or stay silent", async () => {
  const { reviewedHead, reviewed, publishCommand } = headMovedFixture(64);
  const other: DeskRun = { ...running, id: "attempt-other", headSha: "x".repeat(40) };
  const actions: ReviewRunAction[] = [];
  const cancel = deferred();
  let refreshed = 0;
  // The board has not seen the push: a start that was reported as done would re-read it.
  await show(async (_cwd, _key, action) => {
    actions.push(action);
    if (action.kind === "cancel") await cancel.promise;
    return { version: 1, runs: [other, reviewed] };
  }, { ...pr, number: 64, headSha: reviewedHead }, { publishCommand, onRefreshBoard: () => { refreshed++; } });
  await publishFromHistory(reviewed.id, reviewedHead);
  expect(btn("Catch up round to ccccccc").disabled).toBe(false);
  // Both clicks land before the panel re-renders, so the Update button is still enabled for the second one.
  await act(async () => {
    btn("Stop review").click();
    btn("Catch up round to ccccccc").click();
  });
  expect(actions.filter(action => action.kind !== "status")).toEqual([{ kind: "cancel", id: other.id }]);
  expect(refreshed).toBe(0);
  expect(toastTitles()).toContain("Catch-up did not start");
  await act(async () => cancel.resolve());
  await act(() => root.render(null));
});

test("Catch up round sends no settings: keryx review catch-up takes the round's, without automatic publication", async () => {
  const { currentHead, reviewed, options, actions, command, publishCommand } = headMovedFixture(56, { autoPublish: true });
  expect(options.autoPublish).toBe(true);
  await show(command, { ...pr, number: 56, headSha: currentHead }, { publishCommand });
  await click("Publish to GitHub");
  await click("Catch up round to ccccccc");
  // The CLI drops autoPublish (R6, src/review/round-continuation.ts); the panel cannot add settings to a pass.
  expect(actions.filter(action => action.kind === "catch-up")).toEqual([{ kind: "catch-up", id: reviewed.id, baseSha: "base", headSha: currentHead }]);
  expect(actions.some(action => action.kind === "start")).toBe(false);
  await act(() => root.render(null));
});

test("Catch up round closes the publish dialog before the start answers", async () => {
  const { currentHead, reviewed, next, publishCommand } = headMovedFixture(57);
  const start = deferred();
  await show(async (_cwd, _key, action) => {
    if (action.kind === "catch-up") {
      await start.promise;
      return { version: 1, runs: [next, reviewed], startedRunId: next.id };
    }
    return { version: 1, runs: [reviewed] };
  }, { ...pr, number: 57, headSha: currentHead }, { publishCommand });
  await click("Publish to GitHub");
  await click("Catch up round to ccccccc");
  expect(document.querySelector(".review-publish-footer")).toBeNull();
  await act(async () => start.resolve());
  expect(document.querySelector(`article[aria-label="Review attempt ${next.id}"]`)).not.toBeNull();
  await act(() => root.render(null));
});

test("Catch up round is disabled while a publication write is in flight", async () => {
  const React = await import("react");
  const { ReviewPublishDialog } = await import("../review/ReviewPublishDialog");
  const { publishCommand } = headMovedFixture(58);
  const submit = deferred();
  let updates = 0;
  await act(async () => root.render(React.createElement(ReviewPublishDialog, {
    cwd: "/project", target: { ...target, number: 58 }, id: complete.id,
    command: async (_cwd, _key, request) => {
      if (request.kind === "submit") await submit.promise;
      return publishCommand();
    },
    onCatchUp: () => { updates++; }, onClose() {},
  })));
  expect(btn("Catch up round to ccccccc").disabled).toBe(false);
  await click("Publish as is for bbbbbbb");
  expect(btn("Catch up round to ccccccc").disabled).toBe(true);
  await click("Catch up round to ccccccc");
  expect(updates).toBe(0);
  await act(async () => submit.resolve());
  expect(btn("Catch up round to ccccccc").disabled).toBe(false);
  await act(async () => root.render(null));
});

test("Catch up round waits for the latest preview, and a disabled Catch up round says why", async () => {
  const React = await import("react");
  const { ReviewPublishDialog } = await import("../review/ReviewPublishDialog");
  const { publishCommand } = headMovedFixture(65);
  let preview = deferred();
  let updates = 0;
  const render = (catchUpDisabled: boolean) => act(async () => root.render(React.createElement(ReviewPublishDialog, {
    cwd: "/project", target: { ...target, number: 65 }, id: complete.id,
    command: async (_cwd, _key, request) => {
      if (request.kind === "preview" && !request.refresh) await preview.promise;
      return publishCommand();
    },
    onCatchUp: () => { updates++; }, catchUpDisabled, onClose() {},
  })));
  await render(false);
  expect(btn("Catch up round to ccccccc").disabled).toBe(false);
  expect(btn("Catch up round to ccccccc").getAttribute("aria-describedby")).toBeNull();
  // A settings change sends a preview: the dialog's head is not confirmed until it answers.
  const general = [...document.querySelectorAll("label")].find(node => node.textContent?.trim() === "General comment")!.querySelector("input")!;
  await act(async () => general.click());
  expect(btn("Catch up round to ccccccc").disabled).toBe(true);
  await click("Catch up round to ccccccc");
  expect(updates).toBe(0);
  await act(async () => preview.resolve());
  expect(btn("Catch up round to ccccccc").disabled).toBe(false);
  await act(async () => root.render(null));

  // Another action of the review is in flight: the reason is visible text the button points at.
  preview = deferred();
  await render(true);
  const update = btn("Catch up round to ccccccc");
  expect(update.disabled).toBe(true);
  const reason = document.getElementById(update.getAttribute("aria-describedby") ?? "");
  expect(reason?.textContent).toContain("Another action of this review is still running.");
  expect(reason?.closest(".dialog")).not.toBeNull();
  await act(async () => root.render(null));
});

test("the primary footer action follows the dialog state, and the head-moved alternatives sit together", async () => {
  const React = await import("react");
  const { ReviewPublishDialog } = await import("../review/ReviewPublishDialog");
  const { publishCommand } = headMovedFixture(59);
  const current = async (): Promise<PublicationState> => {
    const { headMoved: _moved, catchUp: _catchUp, ...state } = await publishCommand();
    return state;
  };
  // History rewritten (flow 566 T6): the round can be caught up, but there is no as-is variant of the reviewed commit.
  const rewritten = async (): Promise<PublicationState> => {
    const { headMoved: _moved, ...state } = await publishCommand();
    return state;
  };
  const cases: Array<[typeof publishCommand, boolean, string, string[]]> = [
    [publishCommand, true, "Catch up round to ccccccc",
      ["Catch up round to ccccccc", "Publish as is for bbbbbbb", "Save locally", "Skip publication", "Close"]],
    [publishCommand, false, "Publish as is for bbbbbbb", ["Publish as is for bbbbbbb", "Save locally", "Skip publication", "Close"]],
    [current, true, "Submit review", ["Close", "Skip publication", "Save locally", "Submit review"]],
    [rewritten, true, "Catch up round to ccccccc", ["Catch up round to ccccccc", "Submit review", "Save locally", "Skip publication", "Close"]],
  ];
  for (const [command, offerUpdate, primary, order] of cases) {
    await act(async () => root.render(React.createElement(ReviewPublishDialog, {
      cwd: "/project", target: { ...target, number: 59 }, id: complete.id, command,
      ...(offerUpdate && { onCatchUp: () => {} }), onClose() {},
    })));
    const footer = [...document.querySelectorAll<HTMLButtonElement>(".review-publish-footer button")];
    expect(footer.map(node => node.textContent)).toEqual(order);
    expect(footer.filter(node => node.classList.contains("btn-primary")).map(node => node.textContent)).toEqual([primary]);
    await act(async () => root.render(null));
  }
});

test("a session publication target alone offers no Catch up round: the session card adds it", async () => {
  const React = await import("react");
  const { ReviewRunDialog } = await import("../review/ReviewRunDialog");
  const { sessionReviewPublication } = await import("../review/SessionReviewActivity");
  const { reviewed, publishCommand } = headMovedFixture(60);
  const key = { ...target, number: 60 };
  const publication = sessionReviewPublication("/project", key);
  expect("onCatchUp" in publication).toBe(false);
  await act(async () => root.render(React.createElement(ReviewRunDialog, {
    run: reviewed, card: { number: 60, baseSha: reviewed.baseSha, headSha: reviewed.headSha },
    publication: { ...publication, publishCommand }, working: false,
    activity: { follow: () => () => {}, loaded: reviewed.id, error: "" }, error: "",
    onClose() {}, onRefresh() {}, onAnswer() {}, onCancel() {}, loadAttempt: async () => reviewed,
  })));
  await click("Publish to GitHub");
  expect(document.querySelector(".review-publish-footer")?.textContent).not.toContain("Catch up round to");
  expect(btn("Publish as is for bbbbbbb").classList.contains("btn-primary")).toBe(true);
  await act(async () => root.render(null));
});

test("Catch up round in a head-moved dialog starts the next round of the same Review on the current head", async () => {
  const { currentHead, next, actions, command, publishCommand } = headMovedFixture(49);
  let refreshed = 0;
  await show(command, { ...pr, number: 49, headSha: currentHead }, { publishCommand, onRefreshBoard: () => { refreshed++; } });
  // A keyboard user opens the dialog from the reviewed attempt's button, which the new attempt replaces.
  btn("Publish to GitHub").focus();
  await click("Publish to GitHub");
  await click("Catch up round to ccccccc");
  // Focus moves to the Latest review heading instead of falling to the page body.
  expect(document.activeElement?.matches(".desk-runs h3")).toBe(true);
  expect(document.activeElement?.textContent).toBe("Latest review");
  // The same PR and account and the PR's current range; the round's settings are the runner's (R6).
  expect(actions.filter(action => action.kind === "catch-up")).toEqual([{ kind: "catch-up", id: "attempt-reviewed", baseSha: "base", headSha: currentHead }]);
  expect(document.querySelector(".dialog")).toBeNull();
  expect(document.querySelector(`article[aria-label="Review attempt ${next.id}"]`)).not.toBeNull();
  expect(refreshed).toBe(0);
  await act(() => root.render(null));
});

test("Catch up round from a board that has not seen the push starts on the dialog's head and refreshes the board", async () => {
  const { reviewedHead, actions, command, publishCommand } = headMovedFixture(50);
  let refreshed = 0;
  await show(command, { ...pr, number: 50, headSha: reviewedHead }, { publishCommand, onRefreshBoard: () => { refreshed++; } });
  await click("Publish to GitHub");
  await click("Catch up round to ccccccc");
  // The board has not seen the head, so its base is unknown here: no range goes, and the CLI takes the PR's current
  // one, never the reviewed attempt's base (C2).
  expect(actions.filter(action => action.kind === "catch-up")).toEqual([{ kind: "catch-up", id: "attempt-reviewed" }]);
  expect(document.querySelector(".dialog")).toBeNull();
  expect(refreshed).toBe(1);
  await act(() => root.render(null));
});

test("Catch up round from an earlier attempt does not start a second attempt when the current head already has one", async () => {
  const { currentHead, actions, publishCommand, command } = headMovedFixture(51);
  const current: DeskRun = { ...complete, id: "attempt-current", headSha: currentHead,
    result: { ...complete.result!, reviewed: { baseSha: "base", headSha: currentHead } } };
  const reviewedRuns = (await command("/project", { ...target, number: 51 }, { kind: "status" })).runs;
  actions.length = 0;
  const runs = [current, ...reviewedRuns];
  await show(async (_cwd, _key, action) => {
    actions.push(action);
    return { version: 1, runs };
  }, { ...pr, number: 51, headSha: currentHead }, { publishCommand });
  // The current head already has a finished attempt.
  expect(btn("View review result").disabled).toBe(false);
  await act(async () => [...document.querySelectorAll("button")].find(node => node.textContent?.includes("History"))!.click());
  await act(async () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
    .find(node => node.textContent?.includes("bbbbbbbbb"))!.click());
  const session = document.querySelector('article[aria-label="Review attempt attempt-reviewed"]')!;
  await act(async () => [...session.querySelectorAll("button")].find(node => node.textContent === "Publish to GitHub")!.click());
  await click("Catch up round to ccccccc");
  expect(actions.some(action => action.kind === "start" || action.kind === "catch-up")).toBe(false);
  expect(document.querySelector(".dialog")).toBeNull();
  expect(document.querySelector('article[aria-label="Review attempt attempt-reviewed"]')).toBeNull();
  // The attempt on the current head is the one shown, and the toast says why nothing started.
  expect(document.querySelector('article[aria-label="Review attempt attempt-current"]')).not.toBeNull();
  expect(toastTitles()).toContain("Commit ccccccc already has a review attempt");
  await act(() => root.render(null));
});

test("the current head keeps the dialog's verdict choice and Submit review", async () => {
  await show(async () => ({ version: 1, runs: [complete] }), { ...pr, number: 48 }, {
    publishCommand: async () => ({ version: 1, settings: { inline: false, general: true, keryxTemplate: true, overlay: false,
      verdict: "comment", verdictOverride: null, answers: {} }, body: "Draft", inlineCount: 0, questions: [],
      overlayAvailable: false, canSubmit: true, digest: "e".repeat(64) }),
  });
  await click("View review result");
  await click("Publish to GitHub");
  const dialog = document.querySelector<HTMLElement>(".dialog")!;
  expect(dialog.querySelector(".review-publish-head-moved")).toBeNull();
  expect([...dialog.querySelectorAll<HTMLInputElement>("input")].some(node => node.matches(":disabled"))).toBe(false);
  expect(btn("Submit review").disabled).toBe(false);
  expect([...dialog.querySelectorAll("button")].some(node => /^(Publish as is|Catch up round|Update review)/.test(node.textContent ?? ""))).toBe(false);
  await click("Close");
});

test("suggests a supported executable when the selected CLI lacks review publishing", async () => {
  await show(async () => ({ version: 1, runs: [complete] }), { ...pr, number: 46 }, {
    publishCommand: async () => { throw new Error("Unknown review command: desk-publish"); },
  });
  await click("View review result");
  await click("Publish to GitHub");
  expect(document.querySelector(".dialog [role=alert]")?.textContent).toContain("Settings → Desktop");
  expect(document.querySelector(".dialog [role=alert]")?.textContent).toContain("Bundled");
  expect(btn("Submit review").disabled).toBe(true);
  await click("Close");
});

test("switching pull requests drops a late publication preview and sends no writes", async () => {
  let finish!: (state: PublicationState) => void;
  const actions: PublicationRequest[] = [];
  const review: typeof reviewRun = async () => ({ version: 1, runs: [complete] });
  await show(review, pr, {
    publishCommand: async (_cwd, _target, request) => {
      actions.push(request);
      return new Promise(resolve => { finish = resolve; });
    },
  });
  await click("View review result");
  await click("Publish to GitHub");
  expect(btn("Submit review").disabled).toBe(true);
  await show(review, { ...pr, number: 43, url: "https://github.com/owner/repo/pull/43" });
  await act(async () => finish({
    version: 1, settings: { inline: false, general: true, keryxTemplate: true, overlay: false, verdict: "comment", answers: {} },
    body: "Prior preview", inlineCount: 0, questions: [], overlayAvailable: false, canSubmit: true, digest: "draft",
  }));
  expect(document.querySelector(".review-publish")).toBeNull();
  expect(document.body.textContent).not.toContain("Prior preview");
  expect(actions.map(action => action.kind)).toEqual(["preview"]);
});

test("history opens a specific earlier attempt in a dialog and keeps it selected as new runs arrive", async () => {
  const old = { ...complete, id: "older-run", headSha: "old", result: { ...complete.result!, reviewed: { baseSha: "base", headSha: "old" } } };
  const newer = { ...complete, id: "newer-run" };
  let runs = [newer, old];
  await show(async (_cwd, _key, action) => ({ version: 1, runs: runs.map(run => action.kind === "status" && action.activityId === run.id ?
    { ...run, coordinatorActivity: [{ kind: "message", text: "Coordinator for " + run.id }] } : run) }), { ...pr, number: 107 });
  const trigger = document.querySelector<HTMLButtonElement>(".review-run-history button")!;
  await act(async () => trigger.click());
  const entries = document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
  expect(entries).toHaveLength(2);
  await act(async () => entries[1]!.click());
  const dialog = document.querySelector(".dialog")!;
  expect(dialog.textContent).toContain("Earlier revision");
  expect(dialog.textContent).toContain("Coordinator for older-run");
  expect(document.querySelector('[role="menu"]')).toBeNull();
  runs = [{ ...newer, id: "another-run" }, newer, old];
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  expect(document.querySelector(".dialog")).toBe(dialog);
  expect(dialog.textContent).toContain("Coordinator for older-run");
  expect(dialog.textContent).not.toContain("another-run");
  await click("Close");
  expect(document.activeElement).toBe(trigger);
  expect(document.querySelector(".review-detail-panel")).not.toBeNull();
});

test("review session renders public activity and sends the selected answer for the waiting manual attempt", async () => {
  const actions: ReviewRunAction[] = [];
  let answered = false;
  const command: typeof reviewRun = async (_cwd, key, action) => {
    expect(key.number).toBe(108);
    actions.push(action);
    if (action.kind === "answer") answered = true;
    return { version: 1, runs: [{ ...running,
      ...(!answered && { pendingQuestion: { id: "question-7", question: "Which files?", allowFreeform: true,
        options: [{ id: "diff", label: "Changed files", description: "Use this revision" }] } }),
      ...(action.kind === "status" && action.activityId === running.id && {
        coordinatorActivity: [{ kind: "tool", text: "read_file" }, { kind: "message", text: "<script>public message</script>" }],
      }),
    }] };
  };
  await show(command, { ...pr, number: 108 });
  await click("Reply to coordinator");
  const log = document.querySelector('[role="log"][aria-label="Coordinator activity"]')!;
  expect(log.textContent).toContain("read_file");
  expect(log.textContent).toContain("<script>public message</script>");
  expect(log.querySelector("script")).toBeNull();
  const form = document.querySelector(".review-question")!;
  expect(form.textContent).toContain("Which files?");
  expect(btn("Send reply").disabled).toBe(true);
  await act(async () => (form.querySelector(".review-answer-option") as HTMLButtonElement).click());
  expect(actions).toContainEqual({ kind: "answer", id: running.id, questionId: "question-7", answer: "diff" });
  expect(document.querySelector(".review-question")).toBeNull();
  await click("Close");
});

test("a failed freeform answer keeps its draft and retries the same scoped question", async () => {
  let accepted = false;
  const attempts: ReviewRunAction[] = [];
  const command: typeof reviewRun = async (_cwd, _key, action) => {
    if (action.kind === "answer") {
      attempts.push(action);
      if (attempts.length === 1) throw new Error("Could not deliver this reply");
      accepted = true;
    }
    return { version: 1, runs: [{ ...running, ...(!accepted && { pendingQuestion: {
      id: "question-8", question: "Which workflow?", allowFreeform: true, options: [],
    } }) }] };
  };
  await show(command, { ...pr, number: 109 });
  await click("Reply to coordinator");
  const field = document.querySelector<HTMLTextAreaElement>(".review-question textarea")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, "Check CI first");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Send reply");
  expect(document.querySelector(".dialog [role=alert]")?.textContent).toContain("Could not deliver");
  expect(document.body.textContent).not.toContain("PR revision changed");
  expect(field.value).toBe("Check CI first");
  await click("Send reply");
  expect(attempts).toHaveLength(2);
  expect(attempts[0]).toEqual({ kind: "answer", id: running.id, questionId: "question-8", answer: "Check CI first" });
  expect(attempts[1]).toEqual(attempts[0]);
  expect(document.querySelector(".review-question")).toBeNull();
  await click("Close");
});

test("review shows the measured fraction of finished assignments even while the coordinator continues", async () => {
  const roster = { wave: 2, planned: 4, finished: 4, completed: 4, sessions: [] };
  const values: Array<[DeskRun, string | null]> = [
    [{ ...running, reviewerProgress: roster }, "100"],
    [{ ...complete, reviewerProgress: roster }, "100"],
    [{ ...running, state: "partial", reviewerProgress: { ...roster, completed: 2 } }, "50"],
    [{ ...running, state: "cancelled" }, null],
  ];
  for (const [index, [run, percent]] of values.entries()) {
    await show(async () => ({ version: 1, runs: [run] }), { ...pr, number: 140 + index });
      expect(document.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow") ?? null).toBe(percent);
    expect(document.querySelector(".review-progress-caption")!.textContent).toContain(percent ? percent + "%" : "Progress unavailable");
  }
});

test("reviewer return and partial reason remain visible above the transcript while adjacent tool records collapse together", async () => {
  const reviewer = {
    id: "returned-session", reviewer: "review-logic", wave: 2, state: "partial" as const,
    activity: [
      { kind: "status" as const, label: "Examining changes" },
      { kind: "tool" as const, label: "read src/long-file.ts" },
      { kind: "result" as const, label: "Read 20 lines" },
      { kind: "tool" as const, label: "list fixtures" },
      { kind: "message" as const, label: "The fixture omits a rename." },
    ], finalOutput: "One reproducible rename issue. <script>ignored()</script>", outcomeReason: "Verification stopped after the timeout.",
  };
  await show(async () => ({ version: 1, runs: [{ ...complete, reviewerProgress: { wave: 2, planned: 1, finished: 1, sessions: [reviewer] } }] }),
    { ...pr, number: 188 });
  await click("View review result");
  const list = document.querySelector<HTMLDetailsElement>(".review-sessions")!;
  await act(async () => list.querySelector("summary")!.click());
  await act(async () => list.querySelector<HTMLButtonElement>(".review-session-row")!.click());
  const dialog = document.querySelector(".dialog")!;
  const result = dialog.querySelector('[aria-label="Reviewer result"]')!;
  expect(result.textContent).toContain(reviewer.finalOutput);
  expect(result.textContent).toContain(reviewer.outcomeReason);
  expect(result.querySelector("script")).toBeNull();
  expect(result.closest("details")).toBeNull();
  const transcript = dialog.querySelector('[role="log"]')!;
  const tools = transcript.querySelector<HTMLDetailsElement>("details")!;
  expect(tools.open).toBe(false);
  expect(tools.querySelector("summary")!.textContent).toBe("2 tool calls");
  expect(tools.textContent).toContain("Read 20 lines");
  expect(transcript.querySelector('[data-kind="message"]')!.textContent).toContain("The fixture omits a rename.");
  expect(transcript.querySelector('[data-kind="status"]')!.textContent).toContain("Examining changes");
  await act(async () => tools.querySelector("summary")!.click());
  expect(tools.open).toBe(true);
  await click("Close");
});

test("coordinator separates progress and replies from compact tool records and shows the partial outcome", async () => {
  const run: DeskRun = { ...running, state: "partial", reason: "A reviewer returned without a receipt.",
    coordinatorActivity: [
      { kind: "tool", text: "Read project plan" }, { kind: "result", text: "Accepted" },
      { kind: "status", text: "Wave 2 started" }, { kind: "answer", text: "Review the rename" },
    ] };
  await show(async () => ({ version: 1, runs: [run] }), { ...pr, number: 189 });
  await click("Open review session");
  const dialog = document.querySelector(".dialog")!;
  expect(dialog.querySelector('[aria-label="Review result"]')?.textContent).toContain(run.reason);
  expect(dialog.querySelector('[data-kind="answer"]')?.textContent).toContain("Review the rename");
  expect(dialog.querySelector('[data-kind="status"]')?.textContent).toContain("Wave 2 started");
  expect(dialog.querySelector<HTMLDetailsElement>(".review-transcript-tools")?.open).toBe(false);
  expect(dialog.querySelector<HTMLDetailsElement>(".review-session-details")?.open).toBe(false);
  await click("Close");
});

test("status distinguishes missing, quiet and recent transcripts, an outstanding question and a partial verdict", async () => {
  const question = { id: "waiting", question: "Continue this wave?", options: [], allowFreeform: true };
  let observed: DeskRun = running;
  await show(async () => ({ version: 1, runs: [observed] }), { ...pr, number: 225 });
  const article = () => document.querySelector("article.desk-run")!;
  expect(article().textContent).toContain("No transcript activity recorded yet");
  observed = { ...running, lastActivityAt: time };
  await click("Refresh runs");
  expect(article().textContent).toContain("No recent transcript events");
  observed = { ...running, lastActivityAt: new Date().toISOString() };
  await click("Refresh runs");
  expect(article().textContent).toContain("Transcript updated");
  observed = { ...observed, pendingQuestion: question };
  await click("Refresh runs");
  expect(article().querySelector("header strong")?.textContent).toBe("Awaiting your answer");
  expect(article().textContent).toContain(question.question);
  expect(btn("Answer review question").disabled).toBe(false);
  observed = { ...observed, state: "partial", reason: "No reviewer dispatch recorded." };
  await click("Refresh runs");
  expect(article().querySelector("header strong")?.textContent).toBe("Partial");
  expect(article().textContent).toContain("before completion");
  expect(article().textContent).toContain(observed.reason);
  expect(article().textContent).not.toContain(question.question);
  observed = { ...observed, reviewerProgress: {
    planned: 1, finished: 1, completed: 0, wave: 1,
    sessions: [{ id: "security", reviewer: "review-security-code", wave: 1, state: "partial", needsContext: true }],
  } };
  await click("Refresh runs");
  expect(article().querySelector('[aria-label="Review result"]')?.textContent).toContain("Needs context · review-security-code");
});

test("a stale answer intent never starts a review or opens a question on another range", async () => {
  const actions: string[] = [];
  await show(async (_cwd, _key, action) => {
    actions.push(action.kind);
    return { version: 1, runs: [{ ...running, headSha: "older", pendingQuestion: {
      id: "stale", question: "Old question", options: [], allowFreeform: true,
    } }] };
  }, { ...pr, number: 226 }, { reviewIntent: { kind: "answer", baseSha: pr.baseSha, headSha: pr.headSha } });
  expect(document.querySelector(".review-question")).toBeNull();
  expect(actions).toEqual(["status"]);
});

test("an answer intent opens the waiting reviewer directly and submits only its exact question", async () => {
  const q = { id: "real-reviewer-q", reviewerSessionId: "s-logic", reviewer: "review-logic", wave: 4,
    question: "Which configuration applies?", options: [{ id: "choice-7", label: "Production", description: "Use prod flags" }], allowFreeform: true };
  let waiting = true;
  const actions: ReviewRunAction[] = [];
  await show(async (_cwd, _key, action) => {
    actions.push(action);
    if (action.kind === "answer") waiting = false;
    return { version: 1, runs: [{ ...complete, id: "newer-skipped", state: "skipped" }, { ...running, pendingQuestions: waiting ? [q] : [], reviewerProgress: {
      planned: 1, finished: 0, wave: 4, sessions: [{ id: "s-logic", reviewer: "review-logic", wave: 4, state: "running" }],
    } }] };
  }, { ...pr, number: 190 }, { reviewIntent: { kind: "answer", baseSha: "base", headSha: "head" } });
  const dialog = document.querySelector(".dialog")!;
  expect(document.querySelectorAll(".dialog")).toHaveLength(1);
  expect(dialog.querySelector("h2")!.textContent).toContain("review-logic");
  expect(dialog.textContent).toContain("Action required");
  expect(dialog.querySelector("legend")!.textContent).toBe("review-logic question");
  expect(document.querySelector('[aria-label="Open review-logic session, wave 4, Action required"]')).not.toBeNull();
  await act(async () => dialog.querySelector<HTMLButtonElement>(".review-answer-option")!.click());
  expect(actions.filter(a => a.kind === "answer")).toEqual([{ kind: "answer", id: running.id, questionId: q.id, answer: "choice-7" }]);
  expect(dialog.querySelector(".review-question")).toBeNull();
  await click("Close");
});

test("multiple pending questions let the user choose the reviewer or coordinator before replying", async () => {
  const a = { id: "a1", question: "Approve another wave?", options: [], allowFreeform: true };
  const b = { ...a, id: "b1", reviewerSessionId: "s-reviewer", reviewer: "review-style", wave: 3, question: "Which style guide?" };
  const c = { ...b, id: "c1", reviewerSessionId: "s-layout", reviewer: "review-layout", question: "Which viewport?" };
  const requests: ReviewRunAction[] = [];
  await show(async (_cwd, _key, action) => {
    requests.push(action);
    return { version: 1, runs: [{ ...running, pendingQuestion: a, pendingQuestions: [a,b,c] }] };
  }, { ...pr, number: 191 });
  await click("Answer questions");
  const choose = (text: string) => act(async () => [...document.querySelectorAll<HTMLButtonElement>(".review-question-chooser button")]
    .find(item => item.textContent?.includes(text))!.click());
  expect(document.querySelectorAll(".review-question-chooser button")).toHaveLength(3);
  await choose("review-layout");
  expect(document.querySelector(".dialog .review-question p")?.textContent).toBe(c.question);
  await click("All questions");
  await choose("Coordinator");
  expect(document.querySelector(".dialog .review-question p")?.textContent).toBe(a.question);
  expect(requests.some(r => r.kind === "answer")).toBe(false);
  await click("Close");
});

test("ended reviewer context explicitly addresses the current coordinator question and waits for submission", async () => {
  const q = { id: "coord-approval", question: "Authorize the additional wave?", options: [
    { id: "yes", label: "Approve budget", description: "" }], allowFreeform: true };
  const commands: ReviewRunAction[] = [];
  await show(async (_cwd, _key, action) => {
    commands.push(action);
    return { version: 1, runs: [{ ...running, pendingQuestion: q, reviewerProgress: {
      planned: 1, finished: 1, wave: 2, sessions: [{ id: "finished-logic", reviewer: "review-logic", wave: 2,
        state: "partial", needsContext: true, outcomeReason: "The migration version is missing." }],
    } }] };
  }, { ...pr, number: 192 });
  const list = document.querySelector<HTMLDetailsElement>(".review-sessions")!;
  await act(async () => list.querySelector("summary")!.click());
  await act(async () => list.querySelector<HTMLButtonElement>(".review-session-row")!.click());
  expect(document.querySelector(".dialog .review-session-outcome")?.textContent).toContain("The migration version is missing.");
  await click("Provide context to coordinator");
  const dialog = document.querySelector(".dialog")!;
  expect(dialog.querySelector("legend")!.textContent).toBe("Coordinator question");
  expect(dialog.textContent).toContain(q.question);
  expect(dialog.textContent).toContain("Approve budget");
  expect(dialog.textContent).toContain("review-logic has finished");
  const textarea = dialog.querySelector("textarea")!;
  expect(textarea.value).toContain("review-logic");
  expect(btn("Send reply").disabled).toBe(true);
  expect(commands.some(a => a.kind === "answer")).toBe(false);
  const draft = textarea.value + "The migration targets v3.";
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, draft);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click("Send reply");
  expect(commands.filter(a => a.kind === "answer")).toEqual([{ kind: "answer", id: running.id, questionId: q.id, answer: draft }]);
  await click("Close");
});

test("Open pull request opens the PR through the system browser instead of navigating the app", async () => {
  const opened: string[] = [];
  await act(() => root.render(null));
  await renderComponent({ cwd: "/project", target, review: summary(pr), runCommand: async () => ({ version: 1, runs: [] }),
    onRefresh: () => {}, onClose: () => {}, openBrowser: async url => { opened.push(url); } });
  const link = document.querySelector<HTMLAnchorElement>(".review-pr-link")!;
  expect(link.getAttribute("aria-label")).toBe("Open pull request");
  const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
  await act(async () => { link.dispatchEvent(event); });
  expect(event.defaultPrevented).toBe(true);
  expect(opened).toEqual([pr.url]);
  await renderComponent({ cwd: "/project", target, review: summary({ ...pr, url: "javascript:alert(1)" }), runCommand: async () => ({ version: 1, runs: [] }),
    onRefresh: () => {}, onClose: () => {}, openBrowser: async url => { opened.push(url); } });
  expect(document.querySelector(".review-pr-link")).toBeNull();
  await act(() => root.render(null));
});

test("Fix findings shows only on an eligible Review with a handler and hands the PR card and the prompt to it once", async () => {
  const own: ReviewCard = { ...pr, number: 43, author: "Tester" };
  const finished = { id: "run-reviewed", round: 1, previousRunId: null, state: "completed" as const, source: "manual" as const, baseSha: "base", headSha: "head",
    reviewed: { baseSha: "base", headSha: "head" }, coverage: "complete" as const, findings: { blocker: 1, major: 0, minor: 2, info: 1 }, verdict: null,
    publication: null, decision: null, flowId: null, tokens: null, awaitingAnswer: false, archived: false, createdAt: time, finishedAt: time };
  const eligible = (card: ReviewCard, extra: Partial<ReviewSummary> = {}): ReviewSummary => ({ ...summary(card), reviewed: finished.reviewed,
    findings: finished.findings, rounds: [{ number: 1, baseSha: "base", headSha: "head", previousRunId: null, attempts: [finished] }], ...extra });
  const calls: Array<[ReviewCard, string]> = [];
  const fixButton = () => [...document.querySelectorAll("button")].find(b => b.textContent === "Fix findings");
  const render = (review: ReviewSummary, withHandler = true) => renderComponent({ cwd: "/project", target, review,
    runCommand: async () => ({ version: 1, runs: [] }), onRefresh: () => {}, onClose: () => {},
    onFixFindings: withHandler ? (card, prompt) => { calls.push([card, prompt]); } : undefined });
  await act(() => root.render(null));
  await render(eligible(own));
  const button = fixButton();
  expect(button?.getAttribute("aria-label")).toBe("Fix findings of pull request #43");
  await act(async () => button!.click());
  expect(calls).toHaveLength(1);
  expect(calls[0]![0]).toBe(own);
  expect(calls[0]![1]).toContain(own.url);
  expect(calls[0]![1]).toContain("--repo owner/repo --repository-id node --viewer tester --number 43 --id run-reviewed");
  // Ineligible: another author, only info findings, a running Review; and no handler.
  await render(eligible({ ...own, author: "someone" }));
  expect(fixButton()).toBeUndefined();
  await render(eligible(own, { findings: { blocker: 0, major: 0, minor: 0, info: 3 } }));
  expect(fixButton()).toBeUndefined();
  await render(eligible(own, { state: "running" }));
  expect(fixButton()).toBeUndefined();
  await render(eligible(own), false);
  expect(fixButton()).toBeUndefined();
  expect(calls).toHaveLength(1);
  await act(() => root.render(null));
});

// Review control (stage 2): a session review's Stop, Continue and Restart in the Reviews panel.
function sessionReview(state: ReviewSummary["state"], attemptState: DeskRun["state"]): { review: ReviewSummary; attempt: ReviewAttemptSummary } {
  const attempt: ReviewAttemptSummary = {
    id: "owner-repo-42-tester#2", round: 2, savedRound: 2, previousRunId: null, source: "session", sessionId: "review-session",
    state: attemptState, baseSha: pr.baseSha, headSha: pr.headSha, reviewed: null, coverage: null, findings: null, verdict: null,
    publication: null, decision: null, flowId: null, tokens: null, awaitingAnswer: false, archived: false, createdAt: time, finishedAt: null,
  };
  const review: ReviewSummary = { ...summary(pr), state, source: "session", sessionId: "review-session", runId: attempt.id, latestRound: 2,
    rounds: [{ number: 2, baseSha: pr.baseSha, headSha: pr.headSha, previousRunId: null, attempts: [attempt] }] };
  return { review, attempt };
}

async function showSession(review: ReviewSummary, handlers: Partial<ComponentProps<typeof ReviewPanel>>) {
  await act(() => root.render(null));
  await renderComponent({ cwd: "/project", target, review, runCommand: async () => ({ version: 1, runs: [] }), onRefresh: () => {}, onClose: () => {}, ...handlers });
}

test("a running session review in Reviews has a Stop that cancels its session's turn, never desk-run cancel", async () => {
  const stops: string[] = [];
  const actions: ReviewRunAction[] = [];
  const { review } = sessionReview("running", "running");
  await showSession(review, {
    runCommand: async (_cwd, _key, action) => { actions.push(action); return { version: 1, runs: [] }; },
    onStopSessionReview: async sessionId => { stops.push(sessionId); },
    onRestartReview: async () => { throw new Error("must not restart"); },
  });
  await click("Stop review");
  expect(stops).toEqual(["review-session"]);
  expect(actions.some(action => action.kind === "cancel")).toBe(false);
  expect([...document.querySelectorAll("button")].some(b => b.textContent === "Restart review")).toBe(false);
  await act(() => root.render(null));
});

test("a paused session review in Reviews needs action: Continue resumes it in its session, Restart asks before abandoning the round", async () => {
  const resumed: string[] = [];
  const restarted: Array<[number, string]> = [];
  const { review, attempt } = sessionReview("stopped", "cancelled");
  await showSession(review, {
    onResumeReview: async (key, selected) => { resumed.push(`${key.number}:${selected.runId}`); },
    onRestartReview: async (key, _selected, chosen) => { restarted.push([key.number, chosen.id]); },
    onStopSessionReview: async () => { throw new Error("must not stop"); },
  });
  expect(document.body.textContent).toContain("Action required");
  expect([...document.querySelectorAll("button")].some(b => b.getAttribute("aria-label") === "Stop review")).toBe(false);
  await click("Continue review");
  expect(resumed).toEqual([`42:${attempt.id}`]);
  await click("Restart review");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("abandons the current round");
  expect(restarted).toEqual([]);
  await click("Abandon round and restart");
  expect(restarted).toEqual([[42, attempt.id]]);
  await act(() => root.render(null));
});

test("an interrupted session review offers Restart beside Resume; a moved pull request offers no Restart", async () => {
  const { review } = sessionReview("interrupted", "running");
  await showSession(review, { onResumeReview: async () => {}, onRestartReview: async () => {} });
  const labels = () => [...document.querySelectorAll("button")].map(b => b.textContent);
  expect(labels()).toContain("Resume review");
  expect(labels()).toContain("Restart review");
  const stopped = sessionReview("stopped", "cancelled").review;
  await showSession({ ...stopped, card: { ...pr, headSha: "moved" } }, { onResumeReview: async () => {}, onRestartReview: async () => {} });
  expect(labels()).not.toContain("Restart review");
  await act(() => root.render(null));
});

test("AC13 the Review panel's primary action follows the round: Catch up round, Publish, Awaiting author, New round", async () => {
  const id = "0d6f1c4e-5a3b-4c2d-9e8f-7a6b5c4d3e2f";
  const attempt = (head: string, extra: Partial<ReviewAttemptSummary> = {}): ReviewAttemptSummary => ({
    id, round: 1, previousRunId: null, state: "completed", source: "session", baseSha: "base", headSha: head,
    reviewed: { baseSha: "base", headSha: head }, coverage: "complete", findings: { blocker: 0, major: 1, minor: 0, info: 0 }, verdict: "comment",
    publication: "pending", decision: null, flowId: null, tokens: null, awaitingAnswer: false, archived: false, createdAt: time, finishedAt: time, ...extra,
  });
  const review = (state: ReviewSummary["state"], publication: ReviewSummary["publication"], behind: boolean): ReviewSummary => ({
    ...summary(pr), state, publication,
    freshness: behind ? { kind: "behind", commits: 2, rewritten: false } : { kind: "current" },
    rounds: [{ number: 1, baseSha: "base", headSha: "reviewed", previousRunId: null, attempts: [attempt("reviewed", { publication })] }],
  });
  const actions: ReviewRunAction[] = [];
  const command: typeof reviewRun = async (_cwd, _key, action) => {
    actions.push(action);
    return { version: 1, runs: [] };
  };
  const step = () => document.querySelector('[role="group"][aria-label="Next step"]');
  const cases: Array<[ReviewSummary, string | null, string]> = [
    [review("ready", "pending", true), "Catch up round", "not published yet"],
    [review("ready", "pending", false), "Publish", "reviews the current head"],
    [review("published", "published", false), null, "Awaiting author"],
    [review("published", "published", true), "New round", "after the round was published"],
  ];
  for (const [shown, button, text] of cases) {
    await act(() => root.render(null));
    await renderComponent({ cwd: "/project", target, review: shown, runCommand: command, onRefresh() {}, onClose() {} });
    expect(step()?.textContent).toContain(text);
    const buttons = [...step()!.querySelectorAll("button")].map(node => node.textContent);
    expect(buttons).toEqual(button ? [button] : []);
  }
  // Update review as a new-round action is gone.
  expect(document.body.textContent).not.toContain("Update review");

  await act(() => root.render(null));
  await renderComponent({ cwd: "/project", target, review: cases[0]![0], runCommand: command, onRefresh() {}, onClose() {} });
  await act(async () => { [...step()!.querySelectorAll("button")][0]!.click(); });
  expect(actions.filter(action => action.kind === "catch-up")).toEqual([{ kind: "catch-up", id, baseSha: "base", headSha: "head" }]);
  await act(() => root.render(null));
  await renderComponent({ cwd: "/project", target, review: cases[3]![0], runCommand: command, onRefresh() {}, onClose() {} });
  await act(async () => { [...step()!.querySelectorAll("button")][0]!.click(); });
  expect(actions.filter(action => action.kind === "advance")).toEqual([{ kind: "advance", id, baseSha: "base", headSha: "head" }]);
  // A base-only move keeps the round current (R2): no catch-up, and nothing for a merged pull request.
  await act(() => root.render(null));
  await renderComponent({ cwd: "/project", target, review: { ...review("ready", "pending", false), card: { ...pr, state: "merged" } }, runCommand: command, onRefresh() {}, onClose() {} });
  expect(step()).toBeNull();
  await act(() => root.render(null));
});

test("a round lists its passes, one per head it reviewed before publication", async () => {
  const attempt = (id: string, head: string, at: string, coverage: "complete" | "partial"): ReviewAttemptSummary => ({
    id, round: 2, prRound: 2, previousRunId: null, state: "completed", source: "manual", baseSha: "base", headSha: head,
    reviewed: { baseSha: "base", headSha: head }, coverage, findings: null, verdict: null, publication: "pending", decision: null, flowId: null,
    tokens: null, awaitingAnswer: false, archived: false, createdAt: at, finishedAt: at, settings: { mode: "auto", adaptive: true, modelPools: { strong: [], middle: [], light: [] } },
  });
  const rounds = [{ number: 2, prRound: 2, baseSha: "base", headSha: "b".repeat(40), previousRunId: null,
    attempts: [attempt("p2", "c".repeat(40), "2026-11-20T00:00:00Z", "partial"), attempt("p1", "b".repeat(40), "2026-11-19T00:00:00Z", "complete")] }];
  await act(() => root.render(null));
  await renderComponent({ cwd: "/project", target, review: { ...summary(pr), state: "interrupted", rounds }, runCommand: async () => ({ version: 1, runs: [] }), onRefresh() {}, onClose() {} });
  const round = document.querySelector(".review-round")!;
  expect(round.querySelector(".review-round-head")?.textContent).toContain("Round 2 · pass 2");
  expect(round.querySelector(".review-round-head")?.textContent).toContain("base → ccccccc");
  const passes = [...round.querySelectorAll('[aria-label="Passes of round 2"] > li')].map(node => node.textContent);
  expect(passes).toEqual(["Pass 1base → bbbbbbbAutoCoverage complete", "Pass 2base → cccccccAutoCoverage partial"]);
  await act(() => root.render(null));
});

test("a round groups its attempts by pass, not by head, and shows each pass's mode apart from the launch mode", async () => {
  const attempt = (id: string, head: string, at: string, pass: number, extra: Partial<ReviewAttemptSummary> = {}): ReviewAttemptSummary => ({
    id, round: 1, pass, previousRunId: null, state: "completed", source: "manual", baseSha: "base", headSha: head,
    reviewed: { baseSha: "base", headSha: head }, coverage: "complete", findings: null, verdict: null, publication: "pending", decision: null, flowId: null,
    tokens: null, awaitingAnswer: false, archived: false, createdAt: at, finishedAt: at, settings: { mode: "manual", adaptive: true, modelPools: { strong: [], middle: [], light: [] } },
    ...extra,
  });
  // Heads A, B, then A again (a revert): three passes, though only two heads. A retry of pass 2 stays in pass 2.
  const a = "a".repeat(40), b = "b".repeat(40);
  const rounds = [{ number: 1, baseSha: "base", headSha: a, previousRunId: null, attempts: [
    attempt("p1", a, "2026-11-19T00:00:00Z", 1, { passMode: "first" }),
    attempt("p2", b, "2026-11-20T00:00:00Z", 2, { passMode: "delta" }),
    attempt("p2-retry", b, "2026-11-20T01:00:00Z", 2),
    attempt("p3", a, "2026-11-21T00:00:00Z", 3, { passMode: "fallback-first", coverage: "partial" }),
  ] }];
  await act(() => root.render(null));
  await renderComponent({ cwd: "/project", target, review: { ...summary(pr), state: "interrupted", rounds }, runCommand: async () => ({ version: 1, runs: [] }), onRefresh() {}, onClose() {} });
  const round = document.querySelector(".review-round")!;
  expect(round.querySelector(".review-round-head")?.textContent).toContain("Round 1 · pass 3");
  const passes = [...round.querySelectorAll('[aria-label="Passes of round 1"] > li')].map(node => node.textContent);
  expect(passes).toEqual([
    "Pass 1base → aaaaaaaFirst reviewManualCoverage complete",
    "Pass 2base → bbbbbbbDelta since the last passManualCoverage complete",
    "Pass 3base → aaaaaaaFull review · history rewrittenManualCoverage partial",
  ]);
  await act(() => root.render(null));
});

test("an earlier pass's publish dialog names the round's later pass to publish from", async () => {
  const React = await import("react");
  const { ReviewPublishDialog } = await import("../review/ReviewPublishDialog");
  const { publishCommand } = headMovedFixture(70);
  await act(async () => root.render(React.createElement(ReviewPublishDialog, {
    cwd: "/project", target: { ...target, number: 70 }, id: complete.id, onClose() {},
    command: async () => {
      const { headMoved: _moved, catchUp: _catchUp, ...state } = await publishCommand();
      return { ...state, canSubmit: false, laterPass: { pass: 2, status: "ready" as const, attemptId: "a1b2c3d4-0000-4000-8000-000000000002" } };
    },
  })));
  expect(document.querySelector(".dialog")?.textContent).toContain("Pass 2 of this round has a result.");
  expect(document.querySelector(".dialog")?.textContent).toContain("publish from that pass (attempt a1b2c3d4)");
  await act(async () => root.render(null));
});
