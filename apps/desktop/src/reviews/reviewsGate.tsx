// What the Reviews module draws (navigation Stage 4, spec §3.2): nothing while the project's GitHub account is read, a
// screen naming the reason while reviews have no GitHub account, and the Reviews list otherwise.

import type { ReactNode } from "react";
import { displayReason } from "../../../../src/integrations/issues-contract";
import { Button } from "../components/Button";
import { EmptyState } from "../components/ui";
import type { GitHubAccountState, GitHubReason } from "../github/gates";
import { openSideGroup } from "../panels/sideGroups";
import {
  browseGitHubLogin, browseGitHubRepository, chooseGitHubAccount, type ProjectGitHubAccount, type SshGitHubAccounts,
} from "../platform/githubAccounts";
import { SshGitHubUnavailable, type SshGitHubBrowsing } from "../project/GitHubSettings";
import type { PullRequestsUnavailable } from "./ReviewsView";

export type ReviewsScreen =
  /** The account is being read: the gates are not known yet (§7.2). */
  | { kind: "nothing" }
  /** The first account read failed: Reviews renders as before Stage 4 (owner decision 2026-12-13, the D7 case). */
  | { kind: "legacy" }
  /** Reviews has its GitHub account (`reviewConnected`). */
  | { kind: "reviews" }
  /** Reviews has no GitHub account: a screen names why (§3.2). */
  | { kind: "empty"; reason: GitHubReason };

const NOTHING: ReviewsScreen = { kind: "nothing" };
const LEGACY: ReviewsScreen = { kind: "legacy" };
const REVIEWS: ReviewsScreen = { kind: "reviews" };

/**
 * The Reviews screen for the layer's account read state and review gate. A ready read that is not connected always has a
 * reason (`githubGates`); without one there is nothing to explain, so nothing is drawn.
 */
export function reviewsScreen(state: GitHubAccountState, reviewConnected: boolean, reviewReason: GitHubReason | null): ReviewsScreen {
  if (state === "loading") return NOTHING;
  if (state === "error") return LEGACY;
  if (reviewConnected) return REVIEWS;
  return reviewReason ? { kind: "empty", reason: reviewReason } : NOTHING;
}

const showPullRequests = () => openSideGroup("github", "pulls");

/**
 * Reviews' "Choose a pull request" (§7.4): the GitHub group on Pull requests, while the module stays Reviews. The group
 * exists only while GitHub is connected, so the action is offered only then.
 */
export function choosePullRequest(connected: boolean): (() => void) | undefined {
  return connected ? showPullRequests : undefined;
}

export interface PullRequestsUnavailableInput {
  state: GitHubAccountState;
  connected: boolean;
  reason: GitHubReason | null;
  /** Why the first account read failed: the project account's read error, else the D7 read's (`ghError`). */
  error: string;
  /** This computer's accounts and repositories for an SSH project (`account.browsing`), which say why it gives no read. */
  browsing?: SshGitHubBrowsing | undefined;
  /** Opens Project Settings. */
  onAction(): void;
}

/**
 * Why this computer gives the project no GitHub read when a read failed or its chosen account is unusable, or "" when it
 * simply has no account or repository. A failure counts only for what is missing: the account list or the chosen
 * account while there is no login, the repository discovery while there is no repository to read. Account and repository
 * are the layer's own choices (`browseGitHubLogin`, `browseGitHubRepository`); a read's error is shown without the CLI's
 * category prefix, as the GitHub panel shows it.
 */
function browsingFailure(browsing: SshGitHubBrowsing | undefined): string {
  if (!browsing) return "";
  const { accounts, accountError, repositories, repositoryError, preference } = browsing;
  if (!browseGitHubLogin(accounts, preference.login)) {
    // The account `browseGitHubLogin` chose, which it refuses while GitHub reports it in error or timed out.
    const chosen = chooseGitHubAccount(accounts, preference.login);
    if (chosen?.state === "error") return `@${chosen.login} needs to sign in again.`;
    if (chosen?.state === "timeout") return `verifying @${chosen.login} timed out.`;
    if (accountError) return displayReason(accountError);
  }
  if (!browseGitHubRepository(preference, repositories) && repositoryError) return displayReason(repositoryError);
  return "";
}

/**
 * Why Reviews' empty list has no "Choose a pull request" while the Reviews list is drawn and GitHub is not connected
 * (the GitHub group, its palette items and the boards are all absent then):
 * - an SSH project reading through this computer, which has no account or repository for it (or whose read of them
 *   failed, or whose chosen account is unusable: the text names that), while Reviews works with the host account;
 * - the first account read failed (the D7 case, owner decision 2026-12-13: Reviews renders as before Stage 4).
 * Every other closed gate draws `ReviewsEmpty` instead of the list, so it needs no reason here.
 */
export function pullRequestsUnavailable({ state, connected, reason, error, browsing, onAction }: PullRequestsUnavailableInput): PullRequestsUnavailable | undefined {
  if (connected) return undefined;
  if (state === "error") return { text: `GitHub could not be read for this project: ${displayReason(error)}`, actionLabel: "Choose an account", onAction };
  if (state === "ready" && reason === "ssh-browsing-unavailable") {
    const failure = browsingFailure(browsing);
    return {
      text: failure ? `GitHub could not be read through this computer: ${failure}`
        : "Pull requests are read through this computer, which has no GitHub account or repository for this project yet.",
      actionLabel: "Project Settings",
      onAction,
    };
  }
  return undefined;
}

export interface ReviewsEmptyProps {
  reason: GitHubReason;
  /** The SSH host's accounts, for `ssh-host-unavailable`. */
  ssh?: SshGitHubAccounts | undefined;
  account: ProjectGitHubAccount | null;
  /** Opens Project Settings, where the project's GitHub account is chosen. */
  onChooseAccount(): void;
}

/** Reviews without a GitHub account (§3.2). */
export function ReviewsEmpty({ reason, ssh, account, onChooseAccount }: ReviewsEmptyProps) {
  switch (reason) {
    case "no-repository":
      // No account would help here, so none is offered (D4).
      return (
        <EmptyState title="Reviews work on GitHub pull requests" icon="checklist">
          This project has no GitHub repository.
        </EmptyState>
      );
    case "skipped":
    case "no-account":
      // The action sits in `actions`, as on every other "GitHub is not connected" screen.
      return <EmptyState title="GitHub is not connected" icon="checklist" actions={<Button onClick={onChooseAccount}>Choose an account</Button>} />;
    case "ssh-host-unavailable":
      return ssh ? <SshGitHubUnavailable ssh={ssh} account={account} onSettings={onChooseAccount} /> : null;
    case "ssh-browsing-unavailable":
      // A local read through this computer is not what Reviews uses (§7.2): never a review reason.
      return null;
  }
}

export interface ReviewsGateProps extends Omit<ReviewsEmptyProps, "reason"> {
  state: GitHubAccountState;
  reviewConnected: boolean;
  reviewReason: GitHubReason | null;
  /** What Reviews drew before Stage 4, kept for a failed first account read. */
  legacy: ReactNode;
  /** The Reviews list. */
  children: ReactNode;
}

/** The Reviews module per `reviewsScreen`. */
export function ReviewsGate({ state, reviewConnected, reviewReason, legacy, children, ...empty }: ReviewsGateProps) {
  const screen = reviewsScreen(state, reviewConnected, reviewReason);
  switch (screen.kind) {
    case "nothing":
      return null;
    case "legacy":
      return <>{legacy}</>;
    case "reviews":
      return <>{children}</>;
    case "empty":
      return <ReviewsEmpty reason={screen.reason} {...empty} />;
  }
}
