import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import type { IssueRef } from "../../../../src/integrations/issues-contract";
import type { IssueOriginRequest } from "../issues/IssueOriginDetail";
import {
  discoverSshGitHubRepositories, getProjectGitHubAccount, listGitHubAccounts, listSshGitHubAccounts, readGitHubAccounts,
  type LocalGitHubRead, type ProjectGitHubAccount, type SshGitHubAccounts,
} from "../platform/githubAccounts";
import { projectRegister } from "../platform/projects";
import { fetchReviewBoard, fetchReviewDetail, fetchReviewRepositories } from "../platform/review";
import { subscribeSessionReview } from "../platform/reviewRuns";
import { reviewWatcher, type ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import type { SshGitHubBrowsing } from "../project/GitHubSettings";
import { useGitHubAccountState, type GitHubAccountDeps } from "./account";
import { githubGates, type GitHubAccountState, type GitHubReason, type GitHubSource } from "./gates";
import { useIssuesStore, type GitHubIssues } from "./issues";
import { usePullRequestsLayer, type GitHubPulls, type GitHubWatcher, type ReviewTabIndicator } from "./pulls";

export type { GitHubReason } from "./gates";
export type { IssuesSnapshot } from "../issues/useIssueCollection";
export type { ReviewTabIndicator } from "./pulls";
/** The watcher state Desktop reads from the project host (`reviewWatcher` `status`). */
export type WatcherStatus = ReviewWatcherSnapshot;

export type GitHubItemRef =
  | { kind: "pr"; repo: string; number: number }
  | { kind: "issue"; ref: IssueRef }
  | { kind: "issue-origin"; origin: IssueOriginRequest };

/**
 * The list an item was opened from, for ↑/↓ in the item modal (spec §7.7). Stage 2's session and Flow call sites omit
 * it; a list row (stage 4) passes it.
 */
export interface GitHubListContext {
  kind: "pulls" | "issues";
  items: readonly GitHubItemRef[];
}

/** What `open` left on the layer for the item modal (extra beyond §7.3). */
export interface GitHubOpenedItem {
  item: GitHubItemRef;
  list?: GitHubListContext;
  /** The control that opened the modal; Esc restores focus here when it is still connected. */
  opener: HTMLElement | null;
}

/** The project's GitHub account (spec §7.3 `account`), as `ProjectWindow` held it, with extras for today's callers. */
export interface GitHubAccount {
  state: GitHubAccountState;
  project: ProjectGitHubAccount | null;
  error: string;
  ssh?: SshGitHubAccounts;
  browsing?: SshGitHubBrowsing;
  reload(): void;
  /** Extra: Project Settings saved a binding (`onSaved`); it replaces the read in flight. */
  applySaved(account: ProjectGitHubAccount): void;
  /** Extra: an SSH project reads PRs and issues through this computer. */
  localBrowsing: boolean;
  /** Extra: this computer's login and repository when reading through it (`localGitHub`). */
  localGitHub?: LocalGitHubRead;
  /** Extra: this computer's login for an SSH project (the title's account button). */
  desktopLogin?: string;
  /** Extra: why the last D7 read of `gh`'s accounts failed ("" when it did not). Never shown as `error`. */
  ghError: string;
  /**
   * Extra: `gh`'s active login from the D7 read (null before an answer, or when none is active). A local project with no
   * binding reads with it: `viewers.board` is null there, so the GitHub group's Issues and the item modal fall back to it.
   */
  ghLogin: string | null;
}

/** Spec §7.3. Fields marked "Extra" in the nested types are beyond the spec, for today's screens. */
export interface GitHubWorkspace {
  connected: boolean;
  reason: GitHubReason | null;
  reviewConnected: boolean;
  reviewReason: GitHubReason | null;
  account: GitHubAccount;
  viewers: { board: string | null; review: string | null };
  source: GitHubSource;
  /** Extra beyond §7.3: `pulls.board`, the Pull requests board's handle. */
  pulls: GitHubPulls;
  /** Extra beyond §7.3: `error`, `watching`, `polls`, `request` (see `GitHubWatcher`). */
  watcher: GitHubWatcher;
  pullsIndicator: ReviewTabIndicator | null;
  /** Extra beyond §7.3: `issues.board`, the Issues board's handle. */
  issues: GitHubIssues;
  /** Extra beyond §7.3: the item modal's current target, or null when it is closed. */
  opened: GitHubOpenedItem | null;
  open(item: GitHubItemRef, list?: GitHubListContext): void;
  /** Extra beyond §7.3: closes the item modal and restores focus to its opener when still connected. */
  closeItem(): void;
  openBoard(kind: "pulls" | "issues"): void;
}

/**
 * The platform calls the layer makes itself; tests inject fakes (bun module mocks would outlive a test file). The issue
 * reads are not here: the Issues board hands the layer the request it reads with (`IssueCollectionParams.request`).
 */
export interface GitHubWorkspaceDeps extends GitHubAccountDeps {
  fetchReviewBoard: typeof fetchReviewBoard;
  fetchReviewDetail: typeof fetchReviewDetail;
  fetchReviewRepositories: typeof fetchReviewRepositories;
  reviewWatcher: typeof reviewWatcher;
  subscribeSessionReview: typeof subscribeSessionReview;
}

export const GITHUB_WORKSPACE_DEPS: GitHubWorkspaceDeps = {
  projectRegister, getProjectGitHubAccount, listGitHubAccounts, readGitHubAccounts, listSshGitHubAccounts, discoverSshGitHubRepositories,
  fetchReviewBoard, fetchReviewDetail, fetchReviewRepositories, reviewWatcher, subscribeSessionReview,
};

/**
 * The window's navigation for `openBoard` and Project Settings' link to this computer's accounts. `open` owns the item
 * modal on the layer; `openBoard` is the window's board modal (`GitHubBoardModal`, spec §7.8) since Stage 4.
 */
export interface GitHubNavigation {
  openBoard(kind: "pulls" | "issues"): void;
  openLocalIntegrations(): void;
}

export interface GitHubWorkspaceOptions {
  identity: string;
  cwd: string;
  host?: string | undefined;
  /** Stable across renders: a new object reads everything again. */
  deps?: GitHubWorkspaceDeps;
  /** Read at call time, so the window can define its handlers after the layer. */
  navigation?: RefObject<GitHubNavigation | null>;
}

export const GitHubWorkspaceContext = createContext<GitHubWorkspace | null>(null);

export function useGitHubWorkspace(): GitHubWorkspace {
  const workspace = useContext(GitHubWorkspaceContext);
  if (!workspace) throw new Error("useGitHubWorkspace is called outside a GitHubWorkspaceProvider (a project window).");
  return workspace;
}

/** The layer when inside a project window; the boards fall back to their own reads outside one (their tests). */
export function useOptionalGitHubWorkspace(): GitHubWorkspace | null {
  return useContext(GitHubWorkspaceContext);
}

/**
 * The GitHub data layer of one project window (spec §7.3): the account state moved from `ProjectWindow`, the §7.2
 * gates, the pull request snapshot with the watcher state read and the indicator, and the issue collection.
 */
export function useGitHubWorkspaceState({ identity, cwd, host, deps = GITHUB_WORKSPACE_DEPS, navigation }: GitHubWorkspaceOptions): GitHubWorkspace {
  const routes = useRef(navigation);
  routes.current = navigation;
  const openLocalIntegrations = useCallback(() => routes.current?.current?.openLocalIntegrations(), []);
  const account = useGitHubAccountState({ identity, cwd, host, deps, onLocalIntegrations: openLocalIntegrations });
  const { localGitHub, localBrowsing, project } = account;
  const board = account.boardViewer ?? null;
  const review = account.reviewViewer ?? null;
  const viewers = useMemo(() => ({ board, review }), [board, review]);
  const { connected, reason, reviewConnected, reviewReason } = githubGates({
    state: account.state, source: account.source, project, ghActive: account.ghActive, reviewViewer: review, localGitHub: !!localGitHub,
  });
  // Stage 4: the pull request store reads only while GitHub is connected (§7.2), so nothing is read while the account
  // loads, without a repository or an account, or after a failed first read.
  const pullsEnabled = connected;
  // Reading through this computer: the list, the detail and the repositories all go through its account and repository.
  const { fetchReviewBoard: readBoard, fetchReviewDetail: readDetail, fetchReviewRepositories: readRepositories } = deps;
  const load = useCallback<typeof fetchReviewBoard>((cwd, state, repo, signal, viewer, period) =>
    readBoard(cwd, state, repo, signal, viewer, period, localGitHub), [readBoard, localGitHub]);
  const loadDetail = useCallback<typeof fetchReviewDetail>((cwd, repo, number, viewer) =>
    readDetail(cwd, repo, number, viewer, localGitHub), [readDetail, localGitHub]);
  const listRepositories = useCallback<typeof fetchReviewRepositories>(async cwd => localBrowsing
    ? localGitHub ? [localGitHub.repository] : [] : readRepositories(cwd), [localBrowsing, localGitHub, readRepositories]);
  const layer = usePullRequestsLayer({
    cwd, expectedViewer: account.boardViewer, localGitHub, load, loadDetail, listRepositories, viewOnly: localBrowsing, enabled: pullsEnabled,
    watcherCommand: deps.reviewWatcher, subscribeSessionReview: deps.subscribeSessionReview,
  });
  // Keyed like the pull request store: a change of account or of the repository read through this computer drops it.
  const accountKey = JSON.stringify([cwd, board, localGitHub ?? null]);
  const issues = useIssuesStore(accountKey);
  const [opened, setOpened] = useState<GitHubOpenedItem | null>(null);
  // Spec AC15: a change of the project's account closes the item modal (and the stores already drop their snapshots).
  useEffect(() => { setOpened(null); }, [accountKey]);
  const closeItem = useCallback(() => {
    setOpened(current => {
      const opener = current?.opener;
      queueMicrotask(() => { if (opener?.isConnected) opener.focus(); });
      return null;
    });
  }, []);
  const open = useCallback((item: GitHubItemRef, list?: GitHubListContext) => {
    const active = document.activeElement;
    const current = active instanceof HTMLElement ? active : null;
    // Already open (stepping, or another item opened from inside the modal): keep the control that first opened it, not the
    // modal's own button, so Esc returns focus where the user started.
    setOpened(held => ({ item, ...(list ? { list } : {}), opener: held ? held.opener : current }));
  }, []);
  const openBoard = useCallback((kind: "pulls" | "issues") => routes.current?.current?.openBoard(kind), []);

  const { state, error, ssh, browsing, reload, applySaved, desktopLogin, ghError, ghLogin, source } = account;
  const accountValue = useMemo<GitHubAccount>(() => ({
    state, project, error, ssh, browsing, reload, applySaved, localBrowsing, localGitHub, desktopLogin, ghError, ghLogin,
  }), [state, project, error, ssh, browsing, reload, applySaved, localBrowsing, localGitHub, desktopLogin, ghError, ghLogin]);
  const { pulls, watcher, pullsIndicator } = layer;
  return useMemo<GitHubWorkspace>(() => ({
    connected, reason, reviewConnected, reviewReason, account: accountValue, viewers, source, pulls, watcher, pullsIndicator, issues,
    opened, open, closeItem, openBoard,
  }), [connected, reason, reviewConnected, reviewReason, accountValue, viewers, source, pulls, watcher, pullsIndicator, issues,
    opened, open, closeItem, openBoard]);
}

/** Provides one window's layer to `children`. `ProjectWindow` calls the hook itself, as it reads the account too. */
export function GitHubWorkspaceProvider({ children, ...options }: GitHubWorkspaceOptions & { children: ReactNode }) {
  const workspace = useGitHubWorkspaceState(options);
  return <GitHubWorkspaceContext.Provider value={workspace}>{children}</GitHubWorkspaceContext.Provider>;
}
