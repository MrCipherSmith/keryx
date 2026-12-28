import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { GitHubAccountState, GitHubGates } from "../github/gates";
import type { GitHubWorkspace, GitHubWorkspaceDeps, ReviewTabIndicator } from "../github/workspace";
import type { ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import { registerDom, unregisterDom } from "../test/dom";

// The GitHub group on the rail (spec §3.3, §7.2, §7.9): the button exists exactly while GitHub is connected, carries the
// Pull requests indicator in its name and as a drawn dot, and the group closes when GitHub stops being connected.

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let SideRail: typeof import("./SideRail").SideRail;
let SidePanel: typeof import("./SidePanel").SidePanel;
let WorkspaceContext: typeof import("../github/workspace").GitHubWorkspaceContext;
let Provider: typeof import("../github/workspace").GitHubWorkspaceProvider;
let useGitHubWorkspace: typeof import("../github/workspace").useGitHubWorkspace;
let prefs: typeof import("../lib/prefs");
let seen: GitHubWorkspace[] = [];

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  ({ SideRail } = await import("./SideRail"));
  ({ SidePanel } = await import("./SidePanel"));
  ({ GitHubWorkspaceContext: WorkspaceContext, GitHubWorkspaceProvider: Provider, useGitHubWorkspace } = await import("../github/workspace"));
  prefs = await import("../lib/prefs");
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

beforeEach(async () => {
  await act(() => root.render(null));
  localStorage.clear();
  seen = [];
  prefs.setPrefs({ sidePanel: null, sidePanelSub: { session: "overview", code: "changes", github: "pulls" } });
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

/**
 * A layer value for the rail. SideRail reads `connected`, `account.state` and `pullsIndicator` only, so the rest of the
 * workspace is left out; the cast says so instead of building a whole layer.
 */
function workspace(state: GitHubAccountState, gates: Partial<GitHubGates>, pullsIndicator: ReviewTabIndicator = null): GitHubWorkspace {
  const value = { connected: false, reason: null, reviewConnected: false, reviewReason: null, ...gates, account: { state }, pullsIndicator };
  return value as unknown as GitHubWorkspace;
}

const panelProps = { cwd: "/p", minWidth: 320, maxWidth: 1200 };
function renderIn(value: GitHubWorkspace | null, children: ReactNode) {
  return act(() => root.render(value ? <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider> : <>{children}</>));
}
const renderRail = (value: GitHubWorkspace | null) => renderIn(value, <SideRail />);
const githubButton = () => document.querySelector<HTMLButtonElement>('.side-group-rail button[aria-label^="GitHub"]');
const railNames = () => Array.from(document.querySelectorAll(".side-group-rail button")).map(button => button.getAttribute("aria-label"));

describe("AC4: the GitHub rail button follows connected, not reviewConnected (§3.3, §7.2)", () => {
  test("connected without reviewConnected: GitHub comes last, after one separator", async () => {
    await renderRail(workspace("ready", { connected: true, reviewConnected: false }));
    expect(githubButton()).not.toBeNull();
    expect(railNames()).toEqual(["Session", "Code", "Terminal", "Browser", "Folios", "GitHub"]);
    expect(document.querySelectorAll('.side-group-rail [role="separator"]')).toHaveLength(1);
  });

  test("reviewConnected without connected: no GitHub button and no separator", async () => {
    await renderRail(workspace("ready", { connected: false, reviewConnected: true }));
    expect(githubButton()).toBeNull();
    expect(railNames()).toEqual(["Session", "Code", "Terminal", "Browser", "Folios"]);
    expect(document.querySelectorAll('.side-group-rail [role="separator"]')).toHaveLength(0);
  });
});

describe("AC4: the GitHub group follows connected (§7.9)", () => {
  test("the GitHub button toggles the group and says so with aria-pressed", async () => {
    await renderRail(workspace("ready", { connected: true }));
    await act(async () => { githubButton()!.click(); });
    expect(prefs.getPrefs().sidePanel).toBe("github");
    expect(githubButton()!.getAttribute("aria-pressed")).toBe("true");
    await act(async () => { githubButton()!.click(); });
    expect(prefs.getPrefs().sidePanel).toBeNull();
    expect(githubButton()!.getAttribute("aria-pressed")).toBe("false");
  });

  test("with the GitHub group open, connected turning false closes the panel", async () => {
    prefs.setPrefs({ sidePanel: "github" });
    await renderRail(workspace("ready", { connected: true }));
    expect(prefs.getPrefs().sidePanel).toBe("github");
    await renderRail(workspace("ready", { connected: false, reason: "skipped", reviewReason: "skipped" }));
    expect(prefs.getPrefs().sidePanel).toBeNull();
    expect(githubButton()).toBeNull();
  });

  test("another open group is left alone when GitHub is not connected", async () => {
    prefs.setPrefs({ sidePanel: "terminal" });
    await renderRail(workspace("ready", { connected: false, reason: "no-account" }));
    expect(prefs.getPrefs().sidePanel).toBe("terminal");
  });

  test("while the account is loading a remembered GitHub group is kept and not drawn; once connected it is drawn", async () => {
    prefs.setPrefs({ sidePanel: "github" });
    // The window passes the GitHub group to the panel only while connected (W2's wiring); without it nothing is drawn.
    await renderIn(workspace("loading", {}), <><SidePanel {...panelProps} /><SideRail /></>);
    expect(prefs.getPrefs().sidePanel).toBe("github");
    expect(githubButton()).toBeNull();
    expect(document.querySelector(".side-panel")).toBeNull();

    await renderIn(workspace("ready", { connected: true }),
      <><SidePanel {...panelProps} github={{ head: "@ann", content: "Pull request rows" }} /><SideRail /></>);
    expect(prefs.getPrefs().sidePanel).toBe("github");
    expect(githubButton()!.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".side-panel .side-group-title")?.textContent).toBe("GitHub");
  });

  test("after a failed first account read (state error) a remembered GitHub group is closed", async () => {
    prefs.setPrefs({ sidePanel: "github" });
    await renderRail(workspace("error", {}));
    expect(prefs.getPrefs().sidePanel).toBeNull();
  });

  test("without a GitHub layer the rail has no GitHub button and leaves a remembered group alone", async () => {
    prefs.setPrefs({ sidePanel: "github" });
    await renderRail(null);
    expect(githubButton()).toBeNull();
    expect(prefs.getPrefs().sidePanel).toBe("github");
  });
});

describe("AC7: the Pull requests indicator on the GitHub button", () => {
  for (const [indicator, notice] of [["attention", "Review or changes requested"], ["watching", "PR watcher is on"]] as const) {
    test(`${indicator}: a drawn dot and the accessible name "GitHub, ${notice}"`, async () => {
      await renderRail(workspace("ready", { connected: true }, indicator));
      const button = githubButton()!;
      expect(button.getAttribute("aria-label")).toBe(`GitHub, ${notice}`);
      expect(button.getAttribute("title")).toContain(notice);
      const dot = button.querySelector(".side-group-dot")!;
      expect(dot.getAttribute("data-indicator")).toBe(indicator);
      expect(dot.getAttribute("aria-hidden")).toBe("true");
    });
  }

  test("no indicator: the name is GitHub and no dot is drawn", async () => {
    await renderRail(workspace("ready", { connected: true }, null));
    expect(githubButton()!.getAttribute("aria-label")).toBe("GitHub");
    expect(githubButton()!.querySelector(".side-group-dot")).toBeNull();
  });
});

describe("the SidePanel's GitHub group", () => {
  test("draws the title, the head, the Pull requests · Issues tabs and the content in the chosen tab's panel", async () => {
    prefs.setPrefs({ sidePanel: "github" });
    const group = { head: <span className="probe-head">@ann</span>, content: <p className="probe-content">Rows</p> };
    await renderIn(null, <SidePanel {...panelProps} github={group} />);
    const panel = document.querySelector(".side-panel")!;
    expect(panel.querySelector(".side-group-title")?.textContent).toBe("GitHub");
    expect(panel.querySelector(".side-group-head .probe-head")?.textContent).toBe("@ann");
    const tabs = Array.from(panel.querySelectorAll('[role="tablist"] [role="tab"]'));
    expect(tabs.map(tab => tab.textContent)).toEqual(["Pull requests", "Issues"]);
    expect(panel.querySelector('[role="tablist"]')?.getAttribute("aria-label")).toBe("GitHub sections");
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    const pane = panel.querySelector('[role="tabpanel"]')!;
    expect(pane.id).toBe("side-github-panel-pulls");
    expect(pane.getAttribute("aria-labelledby")).toBe("side-github-tab-pulls");
    expect(pane.querySelector(".probe-content")?.textContent).toBe("Rows");

    await act(async () => { (tabs[1] as HTMLButtonElement).click(); });
    expect(prefs.getPrefs().sidePanelSub.github).toBe("issues");
    expect(prefs.getPrefs().sidePanel).toBe("github");
    expect(document.querySelector('.side-panel [role="tabpanel"]')?.id).toBe("side-github-panel-issues");
  });

  test("without the GitHub group the panel draws nothing for it", async () => {
    prefs.setPrefs({ sidePanel: "github" });
    await renderIn(null, <SidePanel {...panelProps} />);
    expect(document.querySelector(".side-panel")).toBeNull();
  });
});

// The layer end to end, as a project window runs it (spec AC14): the watcher's state is read with the panel closed.
const pr: ReviewCard = {
  number: 101, title: "Update from colleague", state: "open", draft: false, url: "https://github.com/org/repo/pull/101",
  author: "lee", assignees: [], reviewers: [], ci: "passed", decision: "REVIEW_REQUIRED",
  updatedAt: "2026-11-10T01:00:00Z", headSha: "b", baseSha: "a",
};
const watching: ReviewWatcherSnapshot = { version: 1, state: "enabled", installed: true, intervalMinutes: 5,
  lastAttemptAt: null, lastSuccessAt: null, lastError: null, events: [] };

function backend() {
  const state = { cards: [pr], watcher: watching };
  const boardReads: Array<{ state: string; viewer: string | undefined }> = [];
  const deps: GitHubWorkspaceDeps = {
    projectRegister: async () => {},
    getProjectGitHubAccount: async () => ({ eligible: true, configured: true, login: "ann" }),
    listGitHubAccounts: async () => ({ accounts: [] }),
    readGitHubAccounts: async () => ({ accounts: [] }),
    listSshGitHubAccounts: async () => ({ accounts: [] }),
    discoverSshGitHubRepositories: async () => [],
    fetchReviewBoard: async (_cwd, prState, _repo, _signal, viewer): Promise<ReviewBoardSnapshot> => {
      boardReads.push({ state: prState, viewer });
      return { version: 1, repo: "org/repo", repositories: ["org/repo"], repositoryId: "repo1", viewer: viewer ?? "ann",
        fetchedAt: pr.updatedAt, cards: state.cards, warnings: [] };
    },
    fetchReviewDetail: async (_cwd, _repo, number, viewer) => ({ version: 1, repositoryId: "repo1", viewer: viewer ?? "ann", number,
      headSha: pr.headSha, fetchedAt: pr.updatedAt, threads: [], reviews: [], comments: [], checks: [], warnings: [] }),
    fetchReviewRepositories: async () => ["org/repo"],
    reviewWatcher: async () => state.watcher,
    subscribeSessionReview: () => () => {},
  };
  return { state, boardReads, deps };
}

function Probe() {
  seen.push(useGitHubWorkspace());
  return null;
}
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
async function waitFor(what: string, ok: () => boolean) {
  for (let i = 0; i < 50 && !ok(); i++) await settle();
  if (!ok()) throw new Error("Timed out waiting for " + what);
}

test("AC7: panel closed, group never opened: a watcher read with a new lastSuccessAt re-reads the PRs and the GitHub button lights up", async () => {
  const github = backend();
  await act(() => root.render(<Provider identity="/rail" cwd="/rail" deps={github.deps}><SideRail /><Probe /></Provider>));
  await waitFor("the watcher state and the first PR read", () => githubButton()?.getAttribute("aria-label") === "GitHub, PR watcher is on"
    && seen.at(-1)?.watcher.status !== null);
  expect(prefs.getPrefs().sidePanel).toBeNull();
  const reads = github.boardReads.length;

  // The host's watcher polled GitHub and found a review requested from ann.
  github.state.cards = [pr, { ...pr, number: 102, reviewers: ["ann"] }];
  github.state.watcher = { ...watching, lastAttemptAt: "2026-11-20T12:00:00Z", lastSuccessAt: "2026-11-20T12:00:00Z" };
  await act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor("the indicator", () => githubButton()?.getAttribute("aria-label") === "GitHub, Review or changes requested");
  expect(github.boardReads.slice(reads)).toEqual([{ state: "open", viewer: "ann" }]);
  expect(githubButton()!.querySelector(".side-group-dot")?.getAttribute("data-indicator")).toBe("attention");
  expect(prefs.getPrefs().sidePanel).toBeNull();
  expect(document.querySelector(".side-panel")).toBeNull();
});
