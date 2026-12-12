import { createContext, useCallback, useContext, useRef, type ReactNode, type RefObject } from "react";
import type { IssueRef } from "../../../../src/integrations/issues-contract";
import type { IssueOriginRequest } from "../issues/IssueOriginDetail";
import {
  discoverSshGitHubRepositories, getProjectGitHubAccount, listGitHubAccounts, listSshGitHubAccounts,
  type LocalGitHubRead, type ProjectGitHubAccount, type SshGitHubAccounts,
} from "../platform/githubAccounts";
import { projectRegister } from "../platform/projects";
import { fetchReviewBoard } from "../platform/review";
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
 * The list an item was opened from, for ↑/↓ in the item modal. The spec names it without a shape; this is stage 1's,
 * and `open` does not read it yet (the modal comes with stage 2).
 */
export interface GitHubListContext {
  kind: "pulls" | "issues";
  items: readonly GitHubItemRef[];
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
  open(item: GitHubItemRef, list?: GitHubListContext): void;
  openBoard(kind: "pulls" | "issues"): void;
}

/** Every platform call the layer makes; tests inject fakes (bun module mocks would outlive a test file). */
export interface GitHubWorkspaceDeps extends GitHubAccountDeps {
  fetchReviewBoard: typeof fetchReviewBoard;
  reviewWatcher: typeof reviewWatcher;
  subscribeSessionReview: typeof subscribeSessionReview;
}

export const GITHUB_WORKSPACE_DEPS: GitHubWorkspaceDeps = {
  projectRegister, getProjectGitHubAccount, listGitHubAccounts, listSshGitHubAccounts, discoverSshGitHubRepositories,
  fetchReviewBoard, reviewWatcher, subscribeSessionReview,
};

/** The window's navigation, for `open`, `openBoard` and Project Settings' link to this computer's accounts. */
export interface GitHubNavigation {
  openPullRequest(repo: string, number: number): void;
  openIssue(ref: IssueRef): void;
  openIssueOrigin(origin: IssueOriginRequest): void;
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
  const viewers = { board: account.boardViewer ?? null, review: account.reviewViewer ?? null };
  const gates = githubGates({
    state: account.state, source: account.source, project, ghActive: account.ghActive, reviewViewer: viewers.review, localGitHub: !!localGitHub,
  });
  // Where the Pull requests board is mounted today (App.tsx:1070–1082 at 925cff9fa), and so reads.
  const pullsEnabled = localBrowsing ? !!localGitHub : host ? !!account.reviewViewer : !(project?.configured && !project.login);
  const { fetchReviewBoard: readBoard } = deps;
  const load = useCallback<typeof fetchReviewBoard>((cwd, state, repo, signal, viewer, period) =>
    readBoard(cwd, state, repo, signal, viewer, period, localGitHub), [readBoard, localGitHub]);
  const layer = usePullRequestsLayer({
    cwd, expectedViewer: account.boardViewer, localGitHub, load, viewOnly: localBrowsing, enabled: pullsEnabled,
    watcherCommand: deps.reviewWatcher, subscribeSessionReview: deps.subscribeSessionReview,
  });
  const issues = useIssuesStore(JSON.stringify([cwd, viewers.board]));
  const open = useCallback((item: GitHubItemRef) => {
    const handlers = routes.current?.current;
    if (!handlers) return;
    if (item.kind === "pr") handlers.openPullRequest(item.repo, item.number);
    else if (item.kind === "issue") handlers.openIssue(item.ref);
    else handlers.openIssueOrigin(item.origin);
  }, []);
  const openBoard = useCallback((kind: "pulls" | "issues") => routes.current?.current?.openBoard(kind), []);

  return {
    ...gates,
    account: {
      state: account.state, project, error: account.error, ssh: account.ssh, browsing: account.browsing, reload: account.reload,
      applySaved: account.applySaved, localBrowsing, localGitHub, desktopLogin: account.desktopLogin,
    },
    viewers,
    source: account.source,
    ...layer,
    issues,
    open,
    openBoard,
  };
}

/** Provides one window's layer to `children`. `ProjectWindow` calls the hook itself, as it reads the account too. */
export function GitHubWorkspaceProvider({ children, ...options }: GitHubWorkspaceOptions & { children: ReactNode }) {
  const workspace = useGitHubWorkspaceState(options);
  return <GitHubWorkspaceContext.Provider value={workspace}>{children}</GitHubWorkspaceContext.Provider>;
}
