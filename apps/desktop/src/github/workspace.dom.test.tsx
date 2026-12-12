import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { IssueViewer } from "../../../../src/integrations/issues-contract";
import { defaultFilters } from "../issues/model";
import type { IssueCollectionParams } from "../issues/useIssueCollection";
import type { ProjectGitHubAccount } from "../platform/githubAccounts";
import type { IssuesAction, requestIssues } from "../platform/issues";
import type { ReviewWatcherAction, ReviewWatcherKey, ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import { markRepliesRead } from "../review/reviewReadState";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import { registerDom, unregisterDom } from "../test/dom";
import type { GitHubWorkspace, GitHubWorkspaceDeps } from "./workspace";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let Provider: typeof import("./workspace").GitHubWorkspaceProvider;
let useGitHubWorkspace: typeof import("./workspace").useGitHubWorkspace;
let renderKey = 0;
/** Every value the probe saw, one per render of the layer, newest last. */
let seen: GitHubWorkspace[] = [];
const layer = () => seen.at(-1)!;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  // Imported after registerDom, like the boards' tests: the platform modules read the DOM globals at load time.
  ({ GitHubWorkspaceProvider: Provider, useGitHubWorkspace } = await import("./workspace"));
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

beforeEach(async () => {
  await act(() => root.render(null));
  localStorage.clear();
  seen = [];
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const pr: ReviewCard = {
  number: 101, title: "Update from colleague", state: "open", draft: false, url: "https://github.com/org/repo/pull/101",
  author: "lee", assignees: [], reviewers: [], ci: "passed", decision: "REVIEW_REQUIRED",
  updatedAt: "2026-11-10T01:00:00Z", headSha: "b", baseSha: "a",
};
/** A PR that needs the viewer: their review is requested. */
const requested = (viewer: string): ReviewCard => ({ ...pr, number: 102, reviewers: [viewer] });

function board(viewer: string, cards: ReviewCard[]): ReviewBoardSnapshot {
  return { version: 1, repo: "org/repo", repositories: ["org/repo"], repositoryId: "repo1", viewer, fetchedAt: pr.updatedAt, cards, warnings: [] };
}

const watcherOff: ReviewWatcherSnapshot = { version: 1, state: "disabled", installed: false, intervalMinutes: 5,
  lastAttemptAt: null, lastSuccessAt: null, lastError: null, events: [] };
const watching: ReviewWatcherSnapshot = { ...watcherOff, state: "enabled", installed: true };

/** A project, its GitHub and its PR watcher as the layer's platform calls see them. Every call is recorded. */
function backend() {
  const state = {
    project: { eligible: true, configured: true, login: "ann" } as ProjectGitHubAccount,
    projectFailure: "",
    ghAccounts: [{ login: "ann", active: true }],
    cards: [pr] as ReviewCard[],
    watcher: watcherOff,
    watcherFailure: "",
  };
  const calls = {
    board: [] as Array<{ state: string; viewer: string | undefined }>,
    watcher: [] as Array<{ target: ReviewWatcherKey | null; action: ReviewWatcherAction["kind"] }>,
    ghLists: 0,
  };
  let releaseList: (() => void) | undefined;
  let holdList = false;
  const deps: GitHubWorkspaceDeps = {
    projectRegister: async () => {},
    getProjectGitHubAccount: async () => {
      if (state.projectFailure) throw new Error(state.projectFailure);
      return { ...state.project };
    },
    listGitHubAccounts: async () => {
      calls.ghLists++;
      if (holdList) await new Promise<void>(resolve => { releaseList = resolve; });
      return { accounts: state.ghAccounts };
    },
    listSshGitHubAccounts: async () => ({ accounts: [] }),
    discoverSshGitHubRepositories: async () => [],
    fetchReviewBoard: async (_cwd, prState, _repo, _signal, viewer) => {
      calls.board.push({ state: prState, viewer });
      return board(viewer ?? "ann", state.cards);
    },
    reviewWatcher: async (_cwd, target, action) => {
      calls.watcher.push({ target, action: action.kind });
      if (state.watcherFailure) throw new Error(state.watcherFailure);
      return state.watcher;
    },
    subscribeSessionReview: () => () => {},
  };
  return { state, calls, deps, holdGhList: () => { holdList = true; }, releaseGhList: () => { holdList = false; releaseList?.(); } };
}

function Probe() {
  seen.push(useGitHubWorkspace());
  return null;
}

async function mount(deps: GitHubWorkspaceDeps) {
  await act(async () => {
    root.render(createElement(Provider, { key: ++renderKey, identity: "/layer", cwd: "/layer", deps, children: createElement(Probe) }));
  });
}

/** One turn of the event loop inside act: answers already given and the read receipts' zero-delay notice land. */
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

/** Lets the layer's reads settle until `ok` holds; fails naming `what` otherwise. */
async function waitFor(what: string, ok: () => boolean) {
  for (let i = 0; i < 50 && !ok(); i++) await settle();
  if (!ok()) throw new Error("Timed out waiting for " + what);
}

const focusWindow = () => act(async () => { window.dispatchEvent(new Event("focus")); });
/** The layer has read the project account (ann) and the PR snapshot for it, and the watcher state for its target. */
const readyForAnn = () => layer().viewers.board === "ann" && layer().pulls.snapshot !== null && layer().watcher.status !== null;

interface FakeInterval { id: number; ms: number; run: () => void; cleared: boolean }
/** Replaces the window's interval timer, so a test runs the layer's ticks itself instead of waiting for them. */
function spyIntervals() {
  const realSet = window.setInterval;
  const realClear = window.clearInterval;
  const intervals: FakeInterval[] = [];
  window.setInterval = ((handler: () => void, ms?: number) => {
    const id = 90_000 + intervals.length;
    intervals.push({ id, ms: ms ?? 0, run: handler, cleared: false });
    return id;
  }) as unknown as typeof window.setInterval;
  window.clearInterval = ((id?: number) => {
    const interval = intervals.find(item => item.id === id);
    if (interval) interval.cleared = true;
  }) as typeof window.clearInterval;
  return {
    live: () => intervals.filter(item => !item.cleared),
    restore: () => { window.setInterval = realSet; window.clearInterval = realClear; },
  };
}

/** Lets a test hide and show the document: `document.hidden` answers from here until `restore`. */
function controlVisibility() {
  let hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  return {
    set: (value: boolean) => act(async () => { hidden = value; document.dispatchEvent(new Event("visibilitychange")); }),
    restore: () => { Reflect.deleteProperty(document, "hidden"); },
  };
}

test("with no board mounted, a watcher read with a new lastSuccessAt re-reads the PR snapshot and lights the indicator", async () => {
  const github = backend();
  github.state.watcher = watching;
  await mount(github.deps);
  await waitFor("ann's snapshot and watcher state", readyForAnn);
  expect(layer().pullsIndicator).toBe("watching");
  const reads = github.calls.board.length;

  github.state.cards = [pr, requested("ann")];
  github.state.watcher = { ...watching, lastSuccessAt: "2026-11-20T12:00:00Z" };
  await focusWindow();
  await waitFor("the refetched snapshot", () => layer().pullsIndicator === "attention");
  expect(github.calls.board.slice(reads)).toEqual([{ state: "open", viewer: "ann" }]);
  expect(layer().watcher.polls).toBe(1);

  // The same poll seen again reads nothing more.
  const statusReads = github.calls.watcher.length;
  await focusWindow();
  await waitFor("the next status read", () => github.calls.watcher.length === statusReads + 1);
  await settle();
  expect(github.calls.board.length).toBe(reads + 1);
});

test("the layer reads the watcher state every 60 s, every 15 s while its dialog is open, on focus and on visibility return, and nothing else", async () => {
  const timers = spyIntervals();
  const visibility = controlVisibility();
  try {
    const github = backend();
    github.state.watcher = watching;
    await mount(github.deps);
    await waitFor("ann's snapshot and watcher state", readyForAnn);
    expect(layer().pullsIndicator).toBe("watching");
    const boardReads = github.calls.board.length;
    const statusReads = () => github.calls.watcher.length;
    const tick = async () => {
      const live = timers.live();
      expect(live).toHaveLength(1);
      await act(async () => { live[0]!.run(); });
      await settle();
    };
    expect(timers.live().map(item => item.ms)).toEqual([60_000]);

    let before = statusReads();
    await tick();
    expect(statusReads()).toBe(before + 1);

    await act(async () => { layer().watcher.setDialogOpen(true); });
    expect(timers.live().map(item => item.ms)).toEqual([15_000]);
    before = statusReads();
    await tick();
    expect(statusReads()).toBe(before + 1);
    await act(async () => { layer().watcher.setDialogOpen(false); });
    expect(timers.live().map(item => item.ms)).toEqual([60_000]);

    before = statusReads();
    await focusWindow();
    await waitFor("the focus read", () => statusReads() === before + 1);
    await settle();

    // Hidden: neither the visibility change nor a tick reads; the return does.
    before = statusReads();
    await visibility.set(true);
    await tick();
    expect(statusReads()).toBe(before);
    await visibility.set(false);
    await waitFor("the visibility read", () => statusReads() === before + 1);
    await settle();

    expect(github.calls.watcher.every(call => call.action === "status")).toBe(true);
    expect(github.calls.board.length).toBe(boardReads);
  } finally {
    visibility.restore();
    timers.restore();
  }
});

const viewerOf = (login: string): IssueViewer => ({ host: "github.com", login, nodeId: "U_" + login });
/** An issue list for any account (one page, no rows), counting the list reads; `params` is what a board hands over. */
function issueBackend() {
  const reads: string[] = [];
  let hold: Promise<void> | undefined;
  const request: typeof requestIssues = async <T,>(_cwd: string, login: string, action: IssuesAction) => {
    if (action === "list") {
      reads.push(login);
      await hold;
    }
    return (action === "list" ? { viewer: viewerOf(login), items: [], nextCursor: null, incomplete: false } : { viewer: viewerOf(login) }) as T;
  };
  const params = (login: string): IssueCollectionParams => ({
    cwd: "/layer", login, source: "assigned", target: null, filters: defaultFilters, viewer: viewerOf(login), request,
  });
  let release = () => {};
  const holdReads = () => { hold = new Promise<void>(resolve => { release = () => { hold = undefined; resolve(); }; }); };
  return { reads, params, holdReads, release: () => release() };
}

test("a change of the board account resets the pull request and issue snapshots, and pulls read again for the new account", async () => {
  const github = backend();
  await mount(github.deps);
  await waitFor("ann's snapshot", readyForAnn);
  const issues = issueBackend();
  await act(async () => { layer().issues.board.show(issues.params("ann")); });
  await waitFor("ann's issues", () => layer().issues.snapshot?.viewer.login === "ann");

  const before = seen.length;
  github.state.project = { eligible: true, configured: true, login: "bob" };
  await act(async () => { layer().account.reload(); });
  await waitFor("bob's snapshot", () => layer().pulls.snapshot?.viewer === "bob");

  const afterChange = seen.slice(before).filter(value => value.viewers.board === "bob");
  expect(afterChange.length).toBeGreaterThan(0);
  expect(afterChange.some(value => value.pulls.snapshot?.viewer === "ann")).toBe(false);
  expect(afterChange.some(value => value.issues.snapshot?.viewer.login === "ann")).toBe(false);
  expect(layer().issues.snapshot).toBeNull();
  expect(github.calls.board.at(-1)).toEqual({ state: "open", viewer: "bob" });
});

test("marking the addressed replies read clears the attention indicator with no board mounted", async () => {
  const github = backend();
  github.state.cards = [{ ...pr, addressedReplyIds: ["reply-1"] }];
  await mount(github.deps);
  await waitFor("the unread reply's attention", () => readyForAnn() && layer().pullsIndicator === "attention");
  await act(async () => { markRepliesRead("ann", "repo1", pr.number, ["reply-1"]); });
  await waitFor("the receipt to reach the layer", () => layer().pullsIndicator === null);
  expect(layer().pulls.snapshot?.cards).toHaveLength(1);
});

test("a watcher read refused with access: clears the PR snapshot and the indicator", async () => {
  const github = backend();
  github.state.cards = [requested("ann")];
  github.state.watcher = watching;
  await mount(github.deps);
  await waitFor("the attention", () => readyForAnn() && layer().pullsIndicator === "attention");
  github.state.watcherFailure = "access: Grant revoked";
  await focusWindow();
  await waitFor("access lost", () => layer().pulls.snapshot === null && layer().watcher.error !== null);
  expect(layer().pullsIndicator).toBeNull();
  expect(layer().pulls.error).toBe("access: Grant revoked");
  expect(layer().watcher.error).toBe("access: Grant revoked");
  expect(layer().watcher.status).toBeNull();
});

test("a watcher read failing without access: keeps the PR snapshot and shows the read error on the watcher", async () => {
  const github = backend();
  github.state.cards = [requested("ann")];
  github.state.watcher = watching;
  await mount(github.deps);
  await waitFor("the attention", () => readyForAnn() && layer().pullsIndicator === "attention");
  github.state.watcherFailure = "unavailable: The project host is asleep.";
  await focusWindow();
  await waitFor("the read error", () => layer().watcher.error !== null);
  expect(layer().watcher.error).toBe("unavailable: The project host is asleep.");
  expect(layer().watcher.status).toBeNull();
  expect(layer().pulls.snapshot?.cards.map(card => card.number)).toEqual([102]);
  expect(layer().pullsIndicator).toBe("attention");
});

test("account.state is loading until the first read and error after a failed first read; both gates stay closed without reasons", async () => {
  const failing = backend();
  failing.state.projectFailure = "unavailable: keryx did not answer";
  await mount(failing.deps);
  expect(seen[0]?.account.state).toBe("loading");
  expect(seen[0]).toMatchObject({ connected: false, reason: null, reviewConnected: false, reviewReason: null });
  await waitFor("the failed read", () => layer().account.state === "error");
  expect(layer()).toMatchObject({ connected: false, reason: null, reviewConnected: false, reviewReason: null });
  expect(layer().account.error).toBe("unavailable: keryx did not answer");

  // A local project with no binding decision is ready once gh answered whether it has an active account (D7).
  seen = [];
  const unbound = backend();
  unbound.state.project = { eligible: true, configured: false, login: null };
  unbound.holdGhList();
  await mount(unbound.deps);
  await waitFor("the project read", () => layer().account.project !== null && unbound.calls.ghLists === 1);
  expect(layer().account.state).toBe("loading");
  expect(layer()).toMatchObject({ connected: false, reason: null, reviewConnected: false, reviewReason: null });
  await act(async () => { unbound.releaseGhList(); });
  await waitFor("gh's answer", () => layer().account.state === "ready");
  expect(layer()).toMatchObject({ connected: true, reason: null, reviewConnected: true, reviewReason: null, source: "project" });
});

test("the issues snapshot is kept between visits and read again on each show, the board reading it fresh as on a remount", async () => {
  const github = backend();
  await mount(github.deps);
  await waitFor("ann's snapshot", readyForAnn);
  const issues = issueBackend();
  await act(async () => { layer().issues.board.show(issues.params("ann")); });
  await waitFor("the first visit's issues", () => layer().issues.board.snapshot !== null);
  expect(issues.reads).toEqual(["ann"]);
  const firstVisit = layer().issues.snapshot;

  // The board leaves (nothing to do: the layer keeps the collection) and is shown again with the same collection.
  issues.holdReads();
  await act(async () => { layer().issues.board.show(issues.params("ann")); });
  expect(issues.reads).toEqual(["ann", "ann"]);
  expect(layer().issues.snapshot).toBe(firstVisit);
  expect(layer().issues.board.snapshot).toBeNull();
  expect(layer().issues.board.loading).toBe(true);
  await act(async () => { issues.release(); });
  await waitFor("the second visit's issues", () => layer().issues.board.snapshot !== null);
  expect(layer().issues.snapshot).toBe(layer().issues.board.snapshot);
  expect(layer().issues.snapshot).not.toBe(firstVisit);
});
