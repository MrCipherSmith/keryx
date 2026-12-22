import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { IssueRef } from "../../../../src/integrations/issues-contract";
import type { ProjectGitHubAccount } from "../platform/githubAccounts";
import type { ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import { registerDom, unregisterDom } from "../test/dom";
import type { GitHubWorkspace, GitHubWorkspaceDeps } from "./workspace";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let Provider: typeof import("./workspace").GitHubWorkspaceProvider;
let useGitHubWorkspace: typeof import("./workspace").useGitHubWorkspace;
let GitHubItemModal: typeof import("./GitHubItemModal").GitHubItemModal;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let seen: GitHubWorkspace[] = [];
const layer = () => seen.at(-1)!;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ({ GitHubWorkspaceProvider: Provider, useGitHubWorkspace } = await import("./workspace"));
  ({ GitHubItemModal } = await import("./GitHubItemModal"));
  ({ ToastProvider } = await import("../components/Toasts"));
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

const pr2: ReviewCard = { ...pr, number: 102, title: "Second change", url: "https://github.com/org/repo/pull/102" };

function board(viewer: string, cards: ReviewCard[]): ReviewBoardSnapshot {
  return { version: 1, repo: "org/repo", repositories: ["org/repo"], repositoryId: "repo1", viewer, fetchedAt: pr.updatedAt, cards, warnings: [] };
}

const watcherOff: ReviewWatcherSnapshot = { version: 1, state: "disabled", installed: false, intervalMinutes: 5,
  lastAttemptAt: null, lastSuccessAt: null, lastError: null, events: [] };

function backend(cards: ReviewCard[] = [pr]) {
  const state = {
    project: { eligible: true, configured: true, login: "ann" } as ProjectGitHubAccount,
    cards,
    watcher: watcherOff,
  };
  const deps: GitHubWorkspaceDeps = {
    projectRegister: async () => {},
    getProjectGitHubAccount: async () => ({ ...state.project }),
    listGitHubAccounts: async () => ({ accounts: [{ login: "ann", active: true }] }),
    readGitHubAccounts: async () => ({ accounts: [{ login: "ann", active: true }] }),
    listSshGitHubAccounts: async () => ({ accounts: [] }),
    discoverSshGitHubRepositories: async () => [],
    fetchReviewBoard: async (_cwd, _state, _repo, _signal, viewer) => board(viewer ?? "ann", state.cards),
    fetchReviewDetail: async (_cwd, _repo, number, viewer) => ({
      version: 1, repositoryId: "repo1", viewer: viewer ?? "ann", number, headSha: pr.headSha, fetchedAt: pr.updatedAt,
      threads: [], reviews: [], comments: [], checks: [], warnings: [],
    }),
    fetchReviewRepositories: async () => ["org/repo"],
    reviewWatcher: async () => state.watcher,
    subscribeSessionReview: () => () => {},
  };
  return { state, deps };
}

function Probe() {
  const value = useGitHubWorkspace();
  seen.push(value);
  return null;
}

async function mount(deps: GitHubWorkspaceDeps, props: Partial<Parameters<typeof GitHubItemModal>[0]> = {}) {
  const mentions: string[] = [];
  await act(() => {
    root.render(createElement(ToastProvider, {
      children: createElement(Provider, {
        identity: "local:/tmp/p",
        cwd: "/tmp/p",
        deps,
        children: createElement("div", null,
          createElement(Probe),
          createElement(GitHubItemModal, {
            cwd: "/tmp/p",
            hasSession: true,
            onMention: (url: string) => { mentions.push(url); },
            onChooseAccount: () => {},
            onIssueWork: async () => {},
            issueLogin: "ann",
            ...props,
          }),
        ),
      }),
    }));
  });
  return { mentions };
}

async function waitFor(what: string, ok: () => boolean) {
  const start = Date.now();
  while (!ok()) {
    if (Date.now() - start > 2000) throw new Error(`timed out waiting for ${what}`);
    await act(async () => { await new Promise(r => setTimeout(r, 10)); });
  }
}

test("AC19: opening a PR missing from the snapshot shows a notice and Open on GitHub", async () => {
  const github = backend([pr]);
  await mount(github.deps);
  await waitFor("snapshot", () => layer().pulls.snapshot?.cards.length === 1);
  await act(() => { layer().open({ kind: "pr", repo: "org/repo", number: 999 }); });
  await waitFor("modal", () => !!document.querySelector('.overlay[data-size="wide"]'));
  const notice = document.querySelector(".review-focus-notice");
  expect(notice?.textContent).toContain("#999 is not in the current list");
  expect([...document.querySelectorAll("button")].some(b => b.textContent === "Open on GitHub")).toBe(true);
  expect(document.querySelector('[aria-label="Previous in list"]')).toBeNull();
});

test("AC11: a PR opened without a list has no ↑/↓; Esc closes and restores focus", async () => {
  const github = backend();
  await mount(github.deps);
  await waitFor("snapshot", () => !!layer().pulls.snapshot);
  const opener = document.createElement("button");
  opener.textContent = "Open PR";
  document.body.append(opener);
  opener.focus();
  await act(() => { layer().open({ kind: "pr", repo: "org/repo", number: 101 }); });
  await waitFor("modal", () => !!document.querySelector('.overlay[data-size="wide"]'));
  expect(document.querySelector('[aria-label="Previous in list"]')).toBeNull();
  expect(document.querySelector('[aria-label="Next in list"]')).toBeNull();
  await act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await waitFor("closed", () => !document.querySelector('.overlay[data-size="wide"]'));
  expect(layer().opened).toBeNull();
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

test("AC17: Mention in chat inserts the URL and closes; without a session the button is disabled", async () => {
  const github = backend();
  const { mentions } = await mount(github.deps, { hasSession: true });
  await waitFor("snapshot", () => !!layer().pulls.snapshot);
  await act(() => { layer().open({ kind: "pr", repo: "org/repo", number: 101 }); });
  await waitFor("modal", () => !!document.querySelector('.overlay[data-size="wide"]'));
  const mention = [...document.querySelectorAll("button")].find(b => b.textContent === "Mention in chat")!;
  expect(mention.disabled).toBe(false);
  await act(() => { mention.click(); });
  expect(mentions).toEqual(["https://github.com/org/repo/pull/101"]);
  expect(layer().opened).toBeNull();

  await mount(github.deps, { hasSession: false });
  await waitFor("snapshot again", () => !!layer().pulls.snapshot);
  await act(() => { layer().open({ kind: "pr", repo: "org/repo", number: 101 }); });
  await waitFor("modal again", () => !!document.querySelector('.overlay[data-size="wide"]'));
  const disabled = [...document.querySelectorAll("button")].find(b => b.textContent === "Mention in chat")!;
  expect(disabled.disabled).toBe(true);
  expect(disabled.getAttribute("title")).toBe("Open a session first");
});

test("AC12: issue-origin opens IssueOriginDetail inside the wide dialog", async () => {
  const github = backend();
  const originCalls: unknown[] = [];
  const request = async (_cwd: string, _login: string, action: string, input: unknown) => {
    originCalls.push([action, input]);
    if (action !== "origin") throw new Error(`unexpected ${action}`);
    const ref: IssueRef = { host: "github.com", nodeId: "I_1", repositoryId: "R_1", owner: "org", repo: "repo", number: 7, url: "https://github.com/org/repo/issues/7" };
    return {
      viewer: { login: "ann", host: "github.com", nodeId: "U_ann" },
      issue: {
        ref, title: "From a Flow", state: "open" as const, author: "ann", assignees: [], labels: [],
        createdAt: pr.updatedAt, updatedAt: pr.updatedAt, body: "Body",
      },
    };
  };
  await mount(github.deps, { requestIssues: request as never });
  await waitFor("ready", () => layer().account.state === "ready");
  await act(() => { layer().open({ kind: "issue-origin", origin: { flowDir: "505-review" } }); });
  await waitFor("modal", () => !!document.querySelector('.overlay[data-size="wide"]'));
  await waitFor("origin load", () => originCalls.length > 0);
  expect(originCalls[0]).toEqual(["origin", { flowDir: "505-review" }]);
  await waitFor("issue title", () => !!document.body.textContent?.includes("From a Flow"));
  expect(document.querySelector('.overlay[data-size="wide"]')).not.toBeNull();
});

const list = { kind: "pulls" as const, items: [
  { kind: "pr" as const, repo: "org/repo", number: 101 },
  { kind: "pr" as const, repo: "org/repo", number: 102 },
] };
const modalOpen = () => !!document.querySelector('.overlay[data-size="wide"]');

test("AC11: stepping with the list keeps the dialog mounted and Esc returns focus to the original opener", async () => {
  const github = backend([pr, pr2]);
  await mount(github.deps);
  await waitFor("snapshot", () => layer().pulls.snapshot?.cards.length === 2);
  const opener = document.createElement("button");
  opener.textContent = "Open PR";
  document.body.append(opener);
  opener.focus();
  await act(() => { layer().open({ kind: "pr", repo: "org/repo", number: 101 }, list); });
  await waitFor("modal", modalOpen);
  const dialog = document.querySelector('.overlay[data-size="wide"] [role="dialog"]');
  const next = document.querySelector<HTMLButtonElement>('[aria-label="Next in list"]')!;
  next.focus();
  await act(() => { next.click(); });
  expect(layer().opened?.item).toEqual({ kind: "pr", repo: "org/repo", number: 102 });
  expect(document.querySelector('.overlay[data-size="wide"] [role="dialog"]')).toBe(dialog);
  await act(() => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  await waitFor("closed", () => !modalOpen());
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

test("AC11: ArrowDown steps the list, but not from an input or a nested dialog", async () => {
  const github = backend([pr, pr2]);
  await mount(github.deps);
  await waitFor("snapshot", () => layer().pulls.snapshot?.cards.length === 2);
  await act(() => { layer().open({ kind: "pr", repo: "org/repo", number: 101 }, list); });
  await waitFor("modal", modalOpen);
  const body = document.querySelector<HTMLElement>(".github-item-modal-body")!;
  const press = (target: Element) => act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
  });
  const input = document.createElement("input");
  const nested = document.createElement("div");
  nested.setAttribute("role", "dialog");
  const nestedButton = document.createElement("button");
  nested.append(nestedButton);
  body.append(input, nested);
  await press(input);
  await press(nestedButton);
  expect(layer().opened?.item).toEqual({ kind: "pr", repo: "org/repo", number: 101 });
  await press(document.querySelector('[aria-label="Next in list"]')!);
  expect(layer().opened?.item).toEqual({ kind: "pr", repo: "org/repo", number: 102 });
});

test("AC12: an issue opens as IssueDetail with the issue's own data, never a placeholder", async () => {
  const github = backend();
  const ref: IssueRef = { host: "github.com", nodeId: "I_9", repositoryId: "R_1", owner: "org", repo: "repo", number: 9, url: "https://github.com/org/repo/issues/9" };
  const viewer = { login: "ann", host: "github.com", nodeId: "U_ann" };
  const request = async (_cwd: string, _login: string, action: string) => {
    if (action === "detail") {
      return { viewer, issue: { ref, title: "Crash on start", state: "open" as const, author: "ann", assignees: [], labels: [],
        createdAt: "2026-11-01T00:00:00Z", updatedAt: "2026-11-02T00:00:00Z", body: "Body" } };
    }
    if (action === "comments") return { viewer, items: [], nextCursor: null };
    throw new Error(`unexpected ${action}`);
  };
  await mount(github.deps, { requestIssues: request as never });
  await waitFor("ready", () => layer().account.state === "ready");
  await act(() => { layer().open({ kind: "issue", ref }); });
  await waitFor("modal", modalOpen);
  await waitFor("issue", () => !!document.querySelector(".issue-detail-embedded"));
  const text = document.querySelector('.overlay[data-size="wide"]')!.textContent ?? "";
  expect(text).toContain("Crash on start");
  expect(text).not.toContain("1970");
  expect(text).not.toContain("1/1/70");
});

test("AC17: Mention in chat is disabled for an issue-origin item that has no link yet", async () => {
  const github = backend();
  await mount(github.deps, { requestIssues: (() => new Promise(() => {})) as never });
  await waitFor("ready", () => layer().account.state === "ready");
  await act(() => { layer().open({ kind: "issue-origin", origin: { flowDir: "505-review" } }); });
  await waitFor("modal", modalOpen);
  const mention = [...document.querySelectorAll("button")].find(b => b.textContent === "Mention in chat")!;
  expect(mention.disabled).toBe(true);
});
