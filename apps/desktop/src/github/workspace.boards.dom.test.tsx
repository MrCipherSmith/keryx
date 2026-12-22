import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { IssueSummary, IssueViewer } from "../../../../src/integrations/issues-contract";
import type { ProjectGitHubAccount } from "../platform/githubAccounts";
import type { IssuesAction, requestIssues } from "../platform/issues";
import type { reviewRules } from "../platform/reviewRules";
import type { ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import { EMPTY_FILTERS } from "../review/model";
import { reviewFilterKey, saveReviewFilters } from "../review/reviewFilterStorage";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import { registerDom, unregisterDom } from "../test/dom";
import type { GitHubWorkspace, GitHubWorkspaceDeps } from "./workspace";

// The Pull requests and Issues boards as production renders them: inside the window's GitHub layer.

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let Provider: typeof import("./workspace").GitHubWorkspaceProvider;
let useGitHubWorkspace: typeof import("./workspace").useGitHubWorkspace;
let ReviewBoard: typeof import("../review/ReviewBoard").ReviewBoard;
let IssuesBoard: typeof import("../issues/IssuesBoard").IssuesBoard;
let providerKey = 0;
let seen: GitHubWorkspace[] = [];
const layer = () => seen.at(-1)!;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ({ GitHubWorkspaceProvider: Provider, useGitHubWorkspace } = await import("./workspace"));
  ({ ReviewBoard } = await import("../review/ReviewBoard"));
  ({ IssuesBoard } = await import("../issues/IssuesBoard"));
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

beforeEach(async () => {
  await act(() => root.render(null));
  localStorage.clear();
  seen = [];
  providerKey++;
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
async function waitFor(what: string, ok: () => boolean) {
  for (let i = 0; i < 50 && !ok(); i++) await settle();
  if (!ok()) throw new Error("Timed out waiting for " + what);
}
const text = () => document.body.textContent ?? "";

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

const pr: ReviewCard = {
  number: 101, title: "Lee's change", state: "open", draft: false, url: "https://github.com/org/repo/pull/101",
  author: "lee", assignees: [], reviewers: [], ci: "passed", decision: "REVIEW_REQUIRED",
  updatedAt: "2026-11-10T01:00:00Z", headSha: "b", baseSha: "a",
};
const bobs: ReviewCard = { ...pr, number: 102, title: "Bob's change", author: "bob" };
const watcherOff: ReviewWatcherSnapshot = { version: 1, state: "disabled", installed: false, intervalMinutes: 5,
  lastAttemptAt: null, lastSuccessAt: null, lastError: null, events: [] };

function backend() {
  const state = { project: { eligible: true, configured: true, login: "ann" } as ProjectGitHubAccount };
  const boardReads: string[] = [];
  const deps: GitHubWorkspaceDeps = {
    projectRegister: async () => {},
    getProjectGitHubAccount: async () => ({ ...state.project }),
    listGitHubAccounts: async () => ({ accounts: [] }),
    readGitHubAccounts: async () => ({ accounts: [] }),
    listSshGitHubAccounts: async () => ({ accounts: [] }),
    discoverSshGitHubRepositories: async () => [],
    fetchReviewBoard: async (_cwd, prState, _repo, _signal, viewer): Promise<ReviewBoardSnapshot> => {
      boardReads.push(prState);
      return { version: 1, repo: "org/repo", repositories: ["org/repo"], repositoryId: "repo1", viewer: viewer ?? "ann",
        fetchedAt: pr.updatedAt, cards: [pr, bobs], warnings: [] };
    },
    fetchReviewDetail: async (_cwd, _repo, number, viewer) => ({ version: 1, repositoryId: "repo1", viewer: viewer ?? "ann", number,
      headSha: pr.headSha, fetchedAt: pr.updatedAt, threads: [], reviews: [], comments: [], checks: [], warnings: [] }),
    fetchReviewRepositories: async () => [],
    reviewWatcher: async () => watcherOff,
    subscribeSessionReview: () => () => {},
  };
  return { state, boardReads, deps };
}

const viewerOf = (login: string): IssueViewer => ({ host: "github.com", login, nodeId: "U_" + login });
const issue = (source: string): IssueSummary => ({
  ref: { host: "github.com", nodeId: "I_" + source, repositoryId: "R_a", owner: "org", repo: "sample", number: source === "repository" ? 3 : 4,
    url: "https://github.com/org/sample/issues/" + (source === "repository" ? 3 : 4) },
  title: source + " issue", state: "open", author: "sam", assignees: [], labels: [], createdAt: "2026-11-01", updatedAt: "2026-11-02",
});
/** Issues for any account: each source lists one issue titled after it. List reads are recorded and can be held. */
function issueBackend() {
  const reads: string[] = [];
  const hold = gate();
  const request: typeof requestIssues = async <T,>(_cwd: string, login: string, action: IssuesAction, args: object) => {
    if (action === "viewer") return { viewer: viewerOf(login) } as T;
    if (action !== "list") throw new Error("Unexpected " + action);
    const source = "source" in args && typeof args.source === "string" ? args.source : "";
    reads.push(source);
    await hold.wait();
    return { viewer: viewerOf(login), items: [issue(source)], nextCursor: null, incomplete: false } as T;
  };
  return { reads, hold, request };
}

const noRules: typeof reviewRules = async () => { throw new Error("unavailable: no rules in this test"); };

interface HarnessProps {
  review?: boolean;
  issues?: { request: typeof requestIssues; generation: number } | null;
}
function Harness({ review, issues }: HarnessProps) {
  seen.push(useGitHubWorkspace());
  return createElement("div", null,
    review ? createElement(ReviewBoard, { cwd: "/layer", flows: [], onOpenFlow() {}, rulesCommand: noRules, listRepositories: async () => [] }) : null,
    issues ? createElement(IssuesBoard, { key: issues.generation, cwd: "/layer", login: "ann", request: issues.request,
      onSettings() {}, onWork: async () => {} }) : null);
}
function render(deps: GitHubWorkspaceDeps, props: HarnessProps) {
  return act(async () => {
    root.render(createElement(Provider, { key: providerKey, identity: "/layer", cwd: "/layer", deps, children: createElement(Harness, props) }));
  });
}
const layerReady = () => layer().viewers.board === "ann" && layer().pulls.snapshot !== null;

test("a Pull requests board attached after the layer loaded takes the loaded step and reads nothing more", async () => {
  saveReviewFilters(reviewFilterKey("/layer", "repo1", "ann"), { ...EMPTY_FILTERS, author: ["lee"] });
  const github = backend();
  await render(github.deps, {});
  await waitFor("the layer's snapshot", layerReady);
  const reads = github.boardReads.length;

  await render(github.deps, { review: true });
  // The loaded step ran on attach: the saved filters of this account and repository are in place and editable.
  expect(text()).toContain("Author · lee");
  expect(text()).toContain(pr.title);
  expect(text()).not.toContain(bobs.title);
  const filters = [...document.body.querySelectorAll("button")].find(button => button.getAttribute("aria-label") === "Filters (1)");
  expect(filters?.disabled).toBe(false);
  await settle();
  expect(github.boardReads.length).toBe(reads);
});

test("a board attached after the layer loaded, with nothing saved for its key, has Filters and the quick filters enabled at once", async () => {
  const github = backend();
  await render(github.deps, {});
  await waitFor("the layer's snapshot", layerReady);

  await render(github.deps, { review: true });
  const buttons = [...document.body.querySelectorAll("button")];
  expect(buttons.find(button => button.getAttribute("aria-label") === "Filters")?.disabled).toBe(false);
  expect(buttons.find(button => button.getAttribute("aria-label") === "Mine")?.disabled).toBe(false);
  expect(text()).toContain(bobs.title);
});

test("a board that leaves a closed-only scope behind returns the layer to the default scope when it detaches", async () => {
  saveReviewFilters(reviewFilterKey("/layer", "repo1", "ann"), { ...EMPTY_FILTERS, state: ["merged"] });
  const github = backend();
  await render(github.deps, {});
  await waitFor("the layer's snapshot", layerReady);
  const reads = github.boardReads.length;

  await render(github.deps, { review: true });
  await waitFor("the merged scope's read", () => layer().pulls.board.read.scope === "merged/" && !layer().pulls.board.read.loading);
  expect(github.boardReads.slice(reads)).toEqual(["merged"]);

  await render(github.deps, {});
  await waitFor("the default scope's read", () => layer().pulls.board.read.scope === "open/" && !layer().pulls.board.read.loading);
  expect(github.boardReads.slice(reads)).toEqual(["merged", "open"]);
  expect(layer().pulls.snapshot?.cards).toHaveLength(2);
});

test("inside the layer the Issues board reads through it, reads fresh on each show and never shows another collection's rows", async () => {
  const github = backend();
  const issues = issueBackend();
  await render(github.deps, { issues: { request: issues.request, generation: 0 } });
  await waitFor("the repository's issues", () => text().includes("repository issue"));
  expect(issues.reads).toEqual(["repository"]);

  // Leave: the layer keeps the snapshot.
  await render(github.deps, { issues: null });
  expect(layer().issues.snapshot?.rows.map(row => row.issue.title)).toEqual(["repository issue"]);

  // Show again: the board starts fresh, as its remount did, while the layer reads the collection again.
  issues.hold.close();
  await render(github.deps, { issues: { request: issues.request, generation: 0 } });
  await waitFor("the re-show's read", () => issues.reads.length === 2);
  expect(text()).not.toContain("repository issue");
  expect(text()).toContain("Loading issues…");
  await act(async () => { issues.hold.open(); });
  await waitFor("the re-read issues", () => text().includes("repository issue"));

  // Another source: nothing of the repository's rows while its own read is pending.
  issues.hold.close();
  const select = document.body.querySelector<HTMLSelectElement>('select[aria-label="Issue source"]')!;
  await act(async () => { select.value = "assigned"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await waitFor("the assigned read", () => issues.reads.length === 3);
  expect(issues.reads.at(-1)).toBe("assigned");
  expect(text()).not.toContain("repository issue");
  await act(async () => { issues.hold.open(); });
  await waitFor("the assigned issues", () => text().includes("assigned issue"));
  expect(text()).not.toContain("repository issue");
});

const prefsKey = "keryx.issues." + JSON.stringify(["github.com", "U_ann"]) + ".filters." + JSON.stringify(["repository", null]);
const savedText = () => {
  const raw: unknown = JSON.parse(localStorage.getItem(prefsKey) ?? "null");
  return raw && typeof raw === "object" && "filters" in raw && raw.filters && typeof raw.filters === "object" && "text" in raw.filters
    ? raw.filters.text : undefined;
};
async function searchIssues(value: string) {
  const search = document.body.querySelector<HTMLInputElement>('input[aria-label="Search issues"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, value);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

for (const inLayer of [true, false]) {
  test(`a filter change that starts a new read is saved before that read returns (${inLayer ? "inside the layer" : "on its own"})`, async () => {
    const issues = issueBackend();
    const board = { cwd: "/layer", login: "ann", request: issues.request, onSettings() {}, onWork: async () => {} };
    if (inLayer) await render(backend().deps, { issues: { request: issues.request, generation: 0 } });
    else await act(async () => { root.render(createElement(IssuesBoard, board)); });
    await waitFor("the first issues", () => text().includes("repository issue"));
    issues.hold.close();
    // An exact number is a new GitHub query (read after a short pause); the search text is saved with the filters.
    await searchIssues("#3");
    expect(savedText()).toBe("#3");
    expect(issues.reads).toEqual(["repository"]);
    issues.hold.open();
  });
}

test("a binding change while the Issues board stays mounted reads nothing until the board is shown again: one read, as before", async () => {
  const github = backend();
  const issues = issueBackend();
  await render(github.deps, { issues: { request: issues.request, generation: 0 } });
  await waitFor("ann's issues", () => text().includes("repository issue"));
  expect(issues.reads).toEqual(["repository"]);

  github.state.project = { eligible: true, configured: true, login: "bob" };
  await act(async () => { layer().account.reload(); });
  await waitFor("bob's binding", () => layer().viewers.board === "bob");
  await settle();
  expect(issues.reads).toEqual(["repository"]);

  // The Issues view remounts its board on an account change: that show reads once.
  await render(github.deps, { issues: { request: issues.request, generation: 1 } });
  await waitFor("the remount's read", () => issues.reads.length === 2);
  await settle();
  expect(issues.reads).toEqual(["repository", "repository"]);
});
