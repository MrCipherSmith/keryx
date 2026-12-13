import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { IssueRef, IssueViewer } from "../../../../src/integrations/issues-contract";
import { defaultFilters } from "../issues/model";
import type { IssueCollectionParams } from "../issues/useIssueCollection";
import type { GitHubAccount, ProjectGitHubAccount } from "../platform/githubAccounts";
import type { IssuesAction, requestIssues } from "../platform/issues";
import type { ReviewWatcherAction, ReviewWatcherKey, ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import { markRepliesRead } from "../review/reviewReadState";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import { registerDom, unregisterDom } from "../test/dom";
import type { GitHubNavigation, GitHubWorkspace, GitHubWorkspaceDeps } from "./workspace";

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
    /** What `gh` lists for the D7 read (`readGitHubAccounts`). */
    ghAccounts: [{ login: "ann", active: true }],
    ghFailure: "",
    /** This computer's accounts as the shared list (`listGitHubAccounts`) answers, for an SSH project. */
    desktopAccounts: [{ login: "mac", active: true }],
    desktopFailure: "",
    /** The SSH host's accounts (`listSshGitHubAccounts`). */
    hostAccounts: [{ login: "remote", active: true, state: "success" }] as GitHubAccount[],
    hostFailure: "",
    repositories: ["remote/project"],
    discoveryFailure: "",
    boardFailure: "",
    cards: [pr] as ReviewCard[],
    watcher: watcherOff,
    watcherFailure: "",
    /** The failure refuses only reads for a target; a target-less read is local and answers, as on a real host. */
    watcherFailureTargetsOnly: false,
  };
  const calls = {
    board: [] as Array<{ state: string; viewer: string | undefined }>,
    watcher: [] as Array<{ target: ReviewWatcherKey | null; action: ReviewWatcherAction["kind"] }>,
    projectReads: 0,
    ghLists: 0,
    ghReads: 0,
    details: [] as Array<{ repo: string; number: number; viewer: string | undefined; localGitHub: unknown }>,
    repositoryLists: 0,
  };
  // Held calls wait here until the test releases them.
  const holds = { gh: gate(), sharedList: gate(), discovery: gate(), actions: gate() };
  const deps: GitHubWorkspaceDeps = {
    projectRegister: async () => {},
    getProjectGitHubAccount: async () => {
      calls.projectReads++;
      if (state.projectFailure) throw new Error(state.projectFailure);
      return { ...state.project };
    },
    listGitHubAccounts: async () => {
      calls.ghLists++;
      await holds.sharedList.wait();
      if (state.desktopFailure) throw new Error(state.desktopFailure);
      return { accounts: state.desktopAccounts };
    },
    readGitHubAccounts: async () => {
      calls.ghReads++;
      await holds.gh.wait();
      if (state.ghFailure) throw new Error(state.ghFailure);
      return { accounts: state.ghAccounts };
    },
    listSshGitHubAccounts: async () => {
      if (state.hostFailure) throw new Error(state.hostFailure);
      return { accounts: state.hostAccounts };
    },
    discoverSshGitHubRepositories: async () => {
      await holds.discovery.wait();
      if (state.discoveryFailure) throw new Error(state.discoveryFailure);
      return state.repositories;
    },
    fetchReviewBoard: async (_cwd, prState, _repo, _signal, viewer) => {
      calls.board.push({ state: prState, viewer });
      if (state.boardFailure) throw new Error(state.boardFailure);
      return board(viewer ?? "ann", state.cards);
    },
    fetchReviewDetail: async (_cwd, repo, number, viewer, localGitHub) => {
      calls.details.push({ repo, number, viewer, localGitHub: localGitHub ?? null });
      return { version: 1, repositoryId: "repo1", viewer: viewer ?? "ann", number, headSha: pr.headSha, fetchedAt: pr.updatedAt,
        threads: [], reviews: [], comments: [], checks: [], warnings: [] };
    },
    fetchReviewRepositories: async () => {
      calls.repositoryLists++;
      return ["org/repo", "org/fork"];
    },
    reviewWatcher: async (_cwd, target, action) => {
      calls.watcher.push({ target, action: action.kind });
      if (action.kind !== "status") await holds.actions.wait();
      if (state.watcherFailure && (target !== null || !state.watcherFailureTargetsOnly)) throw new Error(state.watcherFailure);
      return state.watcher;
    },
    subscribeSessionReview: () => () => {},
  };
  return { state, calls, deps, holds };
}

/** A switch for a fake call: closed, calls wait until `open`; open (the default), they go through. */
function gate() {
  let closed: Promise<void> | undefined;
  let release = () => {};
  return {
    wait: () => closed ?? Promise.resolve(),
    close: () => { closed = new Promise<void>(resolve => { release = () => { closed = undefined; resolve(); }; }); },
    open: () => release(),
  };
}

function Probe() {
  seen.push(useGitHubWorkspace());
  return null;
}

async function mount(deps: GitHubWorkspaceDeps, options: { host?: string; identity?: string; cwd?: string; navigation?: { current: GitHubNavigation | null } } = {}) {
  const { host, identity = "/layer", cwd = "/layer", navigation } = options;
  await act(async () => {
    root.render(createElement(Provider, { key: ++renderKey, identity, cwd, host, deps, navigation, children: createElement(Probe) }));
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
  github.state.watcher = { ...watching, lastAttemptAt: "2026-11-20T12:00:00Z", lastSuccessAt: "2026-11-20T12:00:00Z" };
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

test("a watcher read refused with access: clears the PR snapshot and the indicator; the target-less read that follows answers", async () => {
  const github = backend();
  github.state.cards = [requested("ann")];
  github.state.watcher = watching;
  await mount(github.deps);
  await waitFor("the attention", () => readyForAnn() && layer().pullsIndicator === "attention");
  const before = github.calls.watcher.length;
  // The host refuses the revoked account's target. Its target-less read lists the local schedule and is not refused.
  github.state.watcherFailure = "access: Grant revoked";
  github.state.watcherFailureTargetsOnly = true;
  await focusWindow();
  await waitFor("access lost", () => layer().pulls.snapshot === null);
  expect(layer().pulls.error).toBe("access: Grant revoked");
  expect(layer().pullsIndicator).toBeNull();
  expect(layer().watcher.error).toBeNull();
  expect(github.calls.watcher.slice(before)).toContainEqual({ target: null, action: "status" });
  await settle();
  expect(layer().watcher.error).toBeNull();
  expect(layer().pullsIndicator).toBeNull();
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
  unbound.holds.gh.close();
  await mount(unbound.deps);
  await waitFor("the project read", () => layer().account.project !== null && unbound.calls.ghReads === 1);
  expect(layer().account.state).toBe("loading");
  expect(layer()).toMatchObject({ connected: false, reason: null, reviewConnected: false, reviewReason: null });
  await act(async () => { unbound.holds.gh.open(); });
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

const unbound: ProjectGitHubAccount = { eligible: true, configured: false, login: null };

test("D7: a failed re-read keeps the held answer and connected, and reports in ghError, never in account.error", async () => {
  const github = backend();
  github.state.project = unbound;
  await mount(github.deps);
  await waitFor("gh's answer", () => layer().account.state === "ready");
  expect(layer()).toMatchObject({ connected: true, reason: null, reviewConnected: true, reviewReason: null });

  github.state.ghFailure = "unavailable: gh did not answer";
  await act(async () => { layer().account.reload(); });
  await waitFor("the failed re-read", () => layer().account.ghError !== "");
  expect(github.calls.ghReads).toBe(2);
  expect(layer().account.ghError).toBe("unavailable: gh did not answer");
  expect(layer().account.error).toBe("");
  expect(layer().account.state).toBe("ready");
  expect(layer()).toMatchObject({ connected: true, reason: null, reviewConnected: true, reviewReason: null });
});

test("D7: a failed first read with no answer held gives account.state error, both gates closed without reasons", async () => {
  const github = backend();
  github.state.project = unbound;
  github.state.ghFailure = "unavailable: gh did not answer";
  await mount(github.deps);
  await waitFor("the failed first read", () => layer().account.state === "error");
  expect(layer()).toMatchObject({ connected: false, reason: null, reviewConnected: false, reviewReason: null });
  expect(layer().account.project).toEqual(unbound);
  expect(layer().account.error).toBe("");
  expect(layer().account.ghError).toBe("unavailable: gh did not answer");
});

test("D7: a window focus does not read gh again while an answer is held; an explicit reload does", async () => {
  const github = backend();
  github.state.project = unbound;
  await mount(github.deps);
  await waitFor("gh's answer", () => layer().account.state === "ready");
  expect(github.calls.ghReads).toBe(1);
  const projectReads = github.calls.projectReads;
  await focusWindow();
  await waitFor("the focus's project read", () => github.calls.projectReads === projectReads + 1);
  await settle();
  expect(github.calls.ghReads).toBe(1);
  await act(async () => { layer().account.reload(); });
  await waitFor("the reload's gh read", () => github.calls.ghReads === 2);
});

test("D7: a bound project makes no gh call; one that loses its binding decision reads gh once on entering that case", async () => {
  const github = backend();
  await mount(github.deps);
  await waitFor("ann's snapshot", readyForAnn);
  await focusWindow();
  await act(async () => { layer().account.reload(); });
  await waitFor("the reload's project read", () => github.calls.projectReads >= 3);
  await settle();
  expect(github.calls.ghReads).toBe(0);

  github.state.project = unbound;
  const projectReads = github.calls.projectReads;
  await focusWindow();
  await waitFor("the unbound project read", () => github.calls.projectReads === projectReads + 1 && layer().account.project?.configured === false);
  await waitFor("gh's answer", () => github.calls.ghReads === 1 && layer().account.state === "ready");
  await focusWindow();
  await waitFor("the next project read", () => github.calls.projectReads === projectReads + 2);
  await settle();
  expect(github.calls.ghReads).toBe(1);
});

test("D7: gh with no active account gives no-account", async () => {
  const github = backend();
  github.state.project = unbound;
  github.state.ghAccounts = [{ login: "ann", active: false }, { login: "bob", active: false }];
  await mount(github.deps);
  await waitFor("gh's answer", () => layer().account.state === "ready");
  expect(layer()).toMatchObject({ connected: false, reason: "no-account", reviewConnected: false, reviewReason: "no-account" });
});

test("D7: once the project is bound, a failed D7 re-read's ghError goes, and a D7 read still in flight cannot set it again", async () => {
  const bound: ProjectGitHubAccount = { eligible: true, configured: true, login: "ann" };
  const github = backend();
  github.state.project = unbound;
  await mount(github.deps);
  await waitFor("gh's answer", () => layer().account.state === "ready" && layer().connected);
  github.state.ghFailure = "unavailable: gh did not answer";
  await act(async () => { layer().account.reload(); });
  await waitFor("the failed re-read", () => layer().account.ghError !== "");

  // The user binds an account in Project Settings: D7 no longer applies, so its error goes with it.
  github.state.project = bound;
  await act(async () => { layer().account.applySaved(bound); });
  await settle();
  expect(layer().account.ghError).toBe("");
  expect(layer()).toMatchObject({ connected: true, viewers: { board: "ann" } });
  // A window focus reads the bound project again; nothing brings the old error back.
  await focusWindow();
  await settle();
  expect(layer().account.ghError).toBe("");

  // The binding is cleared (D7 applies again and reads gh), and bound again before that read fails.
  github.holds.gh.close();
  const ghReads = github.calls.ghReads;
  github.state.project = unbound;
  await act(async () => { layer().account.applySaved(unbound); });
  await waitFor("the D7 read in flight", () => github.calls.ghReads === ghReads + 1);
  github.state.project = bound;
  await act(async () => { layer().account.applySaved(bound); });
  await act(async () => { github.holds.gh.open(); });
  await settle();
  expect(layer().account.ghError).toBe("");
});

test("the pull request store reads only while connected: nothing while the account loads, without an account, or after a failed first read", async () => {
  // Loading: a local project with no binding decision waits for gh's answer (D7); then it is connected and reads.
  const waiting = backend();
  waiting.state.project = unbound;
  waiting.holds.gh.close();
  await mount(waiting.deps);
  await waitFor("the project read", () => layer().account.project !== null && waiting.calls.ghReads === 1);
  await settle();
  expect(layer().account.state).toBe("loading");
  expect(waiting.calls.board).toEqual([]);
  expect(waiting.calls.watcher).toEqual([]);
  expect(layer().pulls.loading).toBe(false);
  await act(async () => { waiting.holds.gh.open(); });
  await waitFor("the connected read", () => layer().connected && layer().pulls.snapshot !== null);
  // D7 reads with gh's active account: no login is asked for, and the layer reports that login.
  expect(waiting.calls.board).toEqual([{ state: "open", viewer: undefined }]);
  expect(layer().account.ghLogin).toBe("ann");

  // No active gh account: no-account, nothing read.
  const noAccount = backend();
  noAccount.state.project = unbound;
  noAccount.state.ghAccounts = [{ login: "ann", active: false }];
  await mount(noAccount.deps);
  await waitFor("gh's answer", () => layer().account.state === "ready");
  await settle();
  expect(layer().reason).toBe("no-account");
  expect(layer().account.ghLogin).toBeNull();
  expect(noAccount.calls.board).toEqual([]);

  // A failed first read of the project's account: state error, nothing read.
  const failing = backend();
  failing.state.projectFailure = "unavailable: keryx did not answer";
  await mount(failing.deps);
  await waitFor("the failed read", () => layer().account.state === "error");
  await settle();
  expect(failing.calls.board).toEqual([]);
  expect(layer().pullsIndicator).toBeNull();
});

test("D7 reads gh with its own request: another reader's list in flight neither answers it nor holds it", async () => {
  const github = backend();
  github.state.project = unbound;
  github.holds.sharedList.close();
  // Another reader of this computer's accounts (Settings → Integrations, Issues) has a list in flight.
  const other = github.deps.listGitHubAccounts();
  await mount(github.deps);
  await waitFor("gh's answer", () => layer().account.state === "ready");
  expect(github.calls.ghLists).toBe(1);
  expect(github.calls.ghReads).toBe(1);
  expect(layer().connected).toBe(true);
  github.holds.sharedList.open();
  await act(async () => { await other; });
});

test("applyResult drops an action in flight and settles it, and a new poll it carries refetches once", async () => {
  const github = backend();
  github.state.watcher = watching;
  await mount(github.deps);
  await waitFor("ann's snapshot and watcher state", readyForAnn);
  const reads = github.calls.board.length;
  const events: string[] = [];
  const observer = {
    started: () => { events.push("started"); }, succeeded: () => { events.push("succeeded"); },
    failed: (message: string) => { events.push("failed " + message); }, settled: () => { events.push("settled"); },
  };
  github.holds.actions.close();
  let action: Promise<void> = Promise.resolve();
  await act(async () => { action = layer().watcher.request({ kind: "pause" }, observer); });
  expect(events).toEqual(["started"]);

  const applied: ReviewWatcherSnapshot = { ...watching, lastAttemptAt: "2026-11-20T12:00:00Z", lastSuccessAt: "2026-11-20T12:00:00Z" };
  await act(async () => { layer().watcher.applyResult(applied); });
  expect(events).toEqual(["started", "settled"]);
  expect(layer().watcher.status).toEqual(applied);
  await waitFor("the poll's refetch", () => github.calls.board.length === reads + 1);
  expect(layer().watcher.polls).toBe(1);

  // The dropped action's late answer changes nothing and settles nothing again.
  github.state.watcher = { ...watching, state: "paused", installed: false };
  await act(async () => { github.holds.actions.open(); await action; });
  await settle();
  expect(events).toEqual(["started", "settled"]);
  expect(layer().watcher.status).toEqual(applied);
  expect(layer().watcher.polls).toBe(1);
});

const T0 = "2026-11-20T11:00:00Z";
const T1 = "2026-11-20T12:00:00Z";

test("a target's first status read that already carries the host's last poll refetches nothing; a later poll refetches once", async () => {
  const github = backend();
  github.state.watcher = { ...watching, lastAttemptAt: T0, lastSuccessAt: T0 };
  await mount(github.deps);
  await waitFor("ann's snapshot and watcher state", readyForAnn);
  await settle();
  expect(layer().watcher.polls).toBe(0);
  const reads = github.calls.board.length;

  github.state.project = { eligible: true, configured: true, login: "bob" };
  await act(async () => { layer().account.reload(); });
  await waitFor("bob's watcher state", () => layer().viewers.board === "bob" && layer().watcher.status !== null
    && github.calls.watcher.at(-1)?.target?.viewer === "bob");
  await settle();
  expect(layer().watcher.polls).toBe(0);
  expect(github.calls.board.slice(reads)).toEqual([{ state: "open", viewer: "bob" }]);

  github.state.watcher = { ...watching, lastAttemptAt: T1, lastSuccessAt: T1 };
  await focusWindow();
  await waitFor("the refetch", () => layer().watcher.polls === 1);
  await settle();
  expect(github.calls.board.slice(reads)).toEqual([{ state: "open", viewer: "bob" }, { state: "open", viewer: "bob" }]);
});

test("status reads without a target, or with the system timer unloaded, never refetch", async () => {
  const statusRead = async (github: ReturnType<typeof backend>) => {
    const before = github.calls.watcher.length;
    await focusWindow();
    await waitFor("the status read", () => github.calls.watcher.length === before + 1);
    await settle();
  };

  const offline = backend();
  offline.state.boardFailure = "unavailable: offline";
  offline.state.watcher = { ...watching, lastAttemptAt: T0, lastSuccessAt: T0 };
  await mount(offline.deps);
  await waitFor("the failed read and the watcher state", () => layer().viewers.board === "ann" && layer().pulls.error !== null
    && layer().watcher.status !== null);
  const offlineReads = offline.calls.board.length;
  offline.state.watcher = { ...watching, lastAttemptAt: T1, lastSuccessAt: T1 };
  await statusRead(offline);
  expect(offline.calls.watcher.at(-1)?.target).toBeNull();
  expect(layer().watcher.polls).toBe(0);
  expect(offline.calls.board.length).toBe(offlineReads);

  const unloaded = backend();
  unloaded.state.watcher = { ...watching, installed: false, lastAttemptAt: T0, lastSuccessAt: T0 };
  await mount(unloaded.deps);
  await waitFor("ann's snapshot and watcher state", readyForAnn);
  const unloadedReads = unloaded.calls.board.length;
  unloaded.state.watcher = { ...watching, installed: false, lastAttemptAt: T1, lastSuccessAt: T1 };
  await statusRead(unloaded);
  expect(unloaded.calls.watcher.at(-1)?.target?.viewer).toBe("ann");
  expect(layer().watcher.polls).toBe(0);
  expect(unloaded.calls.board.length).toBe(unloadedReads);
});

test("take after an account change reads nothing: the board's remount hands the collection back with show, one read", async () => {
  const github = backend();
  await mount(github.deps);
  await waitFor("ann's snapshot", readyForAnn);
  const issues = issueBackend();
  await act(async () => { layer().issues.board.show(issues.params("ann")); });
  await waitFor("the issues", () => layer().issues.board.snapshot !== null);
  expect(issues.reads).toEqual(["ann"]);

  github.state.project = { eligible: true, configured: true, login: "bob" };
  await act(async () => { layer().account.reload(); });
  await waitFor("bob's account", () => layer().viewers.board === "bob");
  // The board still mounted for that commit hands over what it reads: nothing is read.
  await act(async () => { layer().issues.board.take(issues.params("ann")); });
  await settle();
  expect(issues.reads).toEqual(["ann"]);
  // Its remount shows the collection: one read.
  await act(async () => { layer().issues.board.show(issues.params("ann")); });
  await waitFor("the remount's issues", () => layer().issues.board.snapshot !== null);
  expect(issues.reads).toEqual(["ann", "ann"]);
});

const sshIdentity = "ssh:qa-host:/srv/project";
const hostBinding: ProjectGitHubAccount = { eligible: false, configured: true, login: "remote" };
async function mountSsh(github: ReturnType<typeof backend>, source?: "local" | "remote") {
  if (source) localStorage.setItem("keryx.desktop.sshGitHub." + sshIdentity, JSON.stringify({ source }));
  github.state.project = hostBinding;
  await mount(github.deps, { host: "qa-host", identity: sshIdentity, cwd: "/srv/project" });
}

test("SSH through this computer: account.state waits for this computer's accounts and the repository discovery", async () => {
  const github = backend();
  github.holds.discovery.close();
  await mountSsh(github);
  await waitFor("the project and this computer's accounts", () => layer().account.project !== null
    && layer().account.browsing?.accounts !== null && github.calls.ghLists === 1);
  expect(layer().account.state).toBe("loading");
  expect(layer()).toMatchObject({ connected: false, reason: null, reviewConnected: false, reviewReason: null });
  await act(async () => { github.holds.discovery.open(); });
  await waitFor("ready", () => layer().account.state === "ready");
  expect(layer()).toMatchObject({
    source: "this-computer", viewers: { board: "mac", review: "remote" },
    connected: true, reason: null, reviewConnected: true, reviewReason: null,
  });
  expect(layer().account.localGitHub).toEqual({ login: "mac", repository: "remote/project" });
  expect(github.calls.ghReads).toBe(0);

  // The board reads through this computer: read-only, its one repository, and PR details with its account.
  const board = layer().pulls.board;
  expect(board.viewOnly).toBe(true);
  expect(await board.listRepositories("/srv/project")).toEqual(["remote/project"]);
  expect(github.calls.repositoryLists).toBe(0);
  await board.loadDetail("/srv/project", "remote/project", 7, "mac");
  expect(github.calls.details.at(-1)).toEqual({ repo: "remote/project", number: 7, viewer: "mac",
    localGitHub: { login: "mac", repository: "remote/project" } });
});

test("a local project's board reads PR details and repositories as before the layer, with no this-computer account", async () => {
  const github = backend();
  await mount(github.deps);
  await waitFor("ann's snapshot", readyForAnn);
  const board = layer().pulls.board;
  expect(board.viewOnly).toBe(false);
  expect(await board.listRepositories("/layer")).toEqual(["org/repo", "org/fork"]);
  expect(github.calls.repositoryLists).toBe(1);
  await board.loadDetail("/layer", "org/repo", 7, "ann");
  expect(github.calls.details.at(-1)).toEqual({ repo: "org/repo", number: 7, viewer: "ann", localGitHub: null });
});

test("SSH through this computer: the two gates differ without the host account or without this computer's repository", async () => {
  const noHost = backend();
  noHost.state.hostAccounts = [];
  await mountSsh(noHost);
  await waitFor("ready", () => layer().account.state === "ready");
  expect(layer()).toMatchObject({
    source: "this-computer", viewers: { board: "mac", review: null },
    connected: true, reason: null, reviewConnected: false, reviewReason: "ssh-host-unavailable",
  });

  const noRepository = backend();
  noRepository.state.repositories = [];
  await mountSsh(noRepository);
  await waitFor("ready", () => layer().account.state === "ready");
  expect(layer()).toMatchObject({
    source: "this-computer", viewers: { board: "mac", review: "remote" },
    connected: false, reason: "ssh-browsing-unavailable", reviewConnected: true, reviewReason: null,
  });
  expect(layer().account.localGitHub).toBeUndefined();
});

test("SSH with the host account as source: both logins are the host's, and both gates close together without it", async () => {
  const github = backend();
  await mountSsh(github, "remote");
  await waitFor("ready", () => layer().account.state === "ready");
  expect(layer()).toMatchObject({
    source: "ssh-host", viewers: { board: "remote", review: "remote" },
    connected: true, reason: null, reviewConnected: true, reviewReason: null,
  });

  const noHost = backend();
  noHost.state.hostAccounts = [];
  await mountSsh(noHost, "remote");
  await waitFor("ready", () => layer().account.state === "ready");
  expect(layer()).toMatchObject({
    source: "ssh-host", viewers: { board: null, review: null },
    connected: false, reason: "ssh-host-unavailable", reviewConnected: false, reviewReason: "ssh-host-unavailable",
  });
});

// Spec §7.2 :228: a re-read that fails while GitHub is connected does not hide the group. On an SSH project the window
// reads the accounts again on every focus; a failed read keeps the last good answer and reports only the error.
test("SSH with the host account as source: a failed re-read keeps the host list and connected, and reports in ssh.error", async () => {
  const github = backend();
  await mountSsh(github, "remote");
  await waitFor("connected", () => layer().connected);
  const connectedAsRemote = { source: "ssh-host", connected: true, reason: null, reviewConnected: true, reviewReason: null,
    viewers: { board: "remote", review: "remote" } };

  // The host's account list fails (SSH reconnecting after sleep, gh timing out on the host).
  github.state.hostFailure = "unavailable: qa-host did not answer";
  await focusWindow();
  await waitFor("the failed host list read", () => layer().account.ssh?.error === "unavailable: qa-host did not answer");
  expect(layer()).toMatchObject(connectedAsRemote);
  expect(layer().account.state).toBe("ready");
  expect(layer().account.ssh?.list?.accounts.map(account => account.login)).toEqual(["remote"]);

  // The project read itself fails: the host list is kept as well.
  github.state.hostFailure = "";
  github.state.projectFailure = "unavailable: keryx did not answer";
  await focusWindow();
  await waitFor("the failed project read", () => layer().account.error === "unavailable: keryx did not answer");
  expect(layer()).toMatchObject(connectedAsRemote);
  expect(layer().account.ssh?.error).toBe("unavailable: keryx did not answer");

  // The next good read clears the errors.
  github.state.projectFailure = "";
  await focusWindow();
  await waitFor("the good read", () => layer().account.error === "" && layer().account.ssh?.error === "");
  expect(layer()).toMatchObject(connectedAsRemote);
});

test("SSH through this computer: a failed re-read of this computer's accounts or of the repositories keeps localGitHub and connected", async () => {
  const github = backend();
  await mountSsh(github);
  await waitFor("connected", () => layer().connected);
  const throughMac = { source: "this-computer", connected: true, reason: null, reviewConnected: true,
    viewers: { board: "mac", review: "remote" } };
  const localGitHub = { login: "mac", repository: "remote/project" };

  github.state.desktopFailure = "unavailable: gh did not answer";
  await focusWindow();
  await waitFor("the failed accounts read", () => layer().account.browsing?.accountError === "unavailable: gh did not answer");
  expect(layer()).toMatchObject(throughMac);
  expect(layer().account.localGitHub).toEqual(localGitHub);
  expect(layer().account.browsing?.accounts?.map(account => account.login)).toEqual(["mac"]);

  github.state.desktopFailure = "";
  github.state.discoveryFailure = "unavailable: qa-host did not answer";
  await focusWindow();
  await waitFor("the failed discovery", () => layer().account.browsing?.repositoryError === "unavailable: qa-host did not answer"
    && layer().account.browsing?.accountError === "");
  expect(layer()).toMatchObject(throughMac);
  expect(layer().account.localGitHub).toEqual(localGitHub);
  expect(layer().account.browsing?.repositories).toEqual(["remote/project"]);

  github.state.discoveryFailure = "";
  await focusWindow();
  await waitFor("the good read", () => layer().account.browsing?.repositoryError === "");
  expect(layer()).toMatchObject(throughMac);
});

test("SSH: a read that answers with the account unusable still disconnects; a failed first read leaves nothing to keep", async () => {
  const github = backend();
  await mountSsh(github, "remote");
  await waitFor("connected", () => layer().connected);
  // The host answers, and the bound account is unusable there: a real disconnect, not a failed read.
  github.state.hostAccounts = [{ login: "remote", active: true, state: "timeout" }];
  await focusWindow();
  await waitFor("the disconnect", () => !layer().connected);
  expect(layer()).toMatchObject({ reason: "ssh-host-unavailable", reviewConnected: false, reviewReason: "ssh-host-unavailable" });
  expect(layer().account.ssh?.error).toBe("");

  const first = backend();
  first.state.hostFailure = "unavailable: qa-host did not answer";
  await mountSsh(first, "remote");
  await waitFor("the first read", () => layer().account.state === "ready" && layer().account.ssh?.error !== "");
  expect(layer()).toMatchObject({ connected: false, reason: "ssh-host-unavailable" });
  expect(layer().account.ssh?.list).toBeNull();

  const firstThroughMac = backend();
  firstThroughMac.state.desktopFailure = "unavailable: gh did not answer";
  await mountSsh(firstThroughMac, "local");
  await waitFor("the first read", () => layer().account.state === "ready");
  expect(layer()).toMatchObject({ source: "this-computer", connected: false, reason: "ssh-browsing-unavailable" });
  expect(layer().account.browsing?.accounts).toBeNull();
});

test("open sets the item modal target; openBoard still reaches the window's navigation", async () => {
  const calls: unknown[] = [];
  const navigation: { current: GitHubNavigation | null } = { current: {
    openBoard: kind => { calls.push(["board", kind]); },
    openLocalIntegrations: () => { calls.push(["integrations"]); },
  } };
  await mount(backend().deps, { navigation });
  const ref: IssueRef = { host: "github.com", nodeId: "I_a", repositoryId: "R_a", owner: "org", repo: "repo", number: 3, url: "https://github.com/org/repo/issues/3" };
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  await act(() => { layer().open({ kind: "pr", repo: "org/repo", number: 12 }); });
  expect(layer().opened).toMatchObject({ item: { kind: "pr", repo: "org/repo", number: 12 }, opener });
  await act(() => { layer().open({ kind: "issue", ref }); });
  expect(layer().opened?.item).toEqual({ kind: "issue", ref });
  await act(() => { layer().open({ kind: "issue-origin", origin: { sessionId: "session-1" } }); });
  expect(layer().opened?.item).toEqual({ kind: "issue-origin", origin: { sessionId: "session-1" } });
  await act(() => { layer().closeItem(); });
  expect(layer().opened).toBeNull();
  layer().openBoard("pulls");
  layer().openBoard("issues");
  expect(calls).toEqual([["board", "pulls"], ["board", "issues"]]);
  opener.remove();
});

test("a change of the board account closes the item modal (AC15)", async () => {
  const github = backend();
  await mount(github.deps);
  await waitFor("ann's snapshot", readyForAnn);
  await act(() => { layer().open({ kind: "pr", repo: "org/repo", number: 101 }); });
  expect(layer().opened?.item).toMatchObject({ kind: "pr", number: 101 });
  github.state.project = { eligible: true, configured: true, login: "bob" };
  await act(async () => { layer().account.reload(); });
  await waitFor("bob's account and a closed modal", () => layer().viewers.board === "bob" && layer().opened === null);
});
