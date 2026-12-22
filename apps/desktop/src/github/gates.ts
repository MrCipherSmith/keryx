import type { ProjectGitHubAccount } from "../platform/githubAccounts";

/** Why a GitHub gate is closed (spec §7.2). */
export type GitHubReason = "no-repository" | "skipped" | "no-account" | "ssh-host-unavailable" | "ssh-browsing-unavailable";
/** Where the project reads GitHub: a local project, an SSH host's account, or this computer for an SSH project. */
export type GitHubSource = "project" | "ssh-host" | "this-computer";
/** The account read: gates are computed only once it is `ready`. */
export type GitHubAccountState = "loading" | "ready" | "error";

export interface GitHubGateInput {
  state: GitHubAccountState;
  source: GitHubSource;
  /** The project's binding (`eligible`, `configured`, `login`); read for local projects only. */
  project: ProjectGitHubAccount | null;
  /** D7: `gh` reports an active account. Read only for a local project with no binding decision. */
  ghActive: boolean;
  /** Reviews' login (`reviewViewer`): the project account, or the host account for SSH. */
  reviewViewer: string | null;
  /** Reading through this computer has both a login and a repository (`localGitHub`). */
  localGitHub: boolean;
}

export interface GitHubGates {
  connected: boolean;
  reason: GitHubReason | null;
  reviewConnected: boolean;
  reviewReason: GitHubReason | null;
}

const CLOSED: GitHubGates = { connected: false, reason: null, reviewConnected: false, reviewReason: null };
const gate = (reason: GitHubReason | null) => ({ open: reason === null, reason });

function both(reason: GitHubReason | null): GitHubGates {
  return { connected: reason === null, reason, reviewConnected: reason === null, reviewReason: reason };
}

/** A local project's rows, in the table's order; both gates take the same value. */
function localReason(project: ProjectGitHubAccount, ghActive: boolean): GitHubReason | null {
  if (!project.eligible) return "no-repository";
  if (project.configured) return project.login ? null : "skipped";
  return ghActive ? null : "no-account";
}

/**
 * The two "GitHub connected" conditions of spec §7.2, from the account state alone. The SSH rows do not read
 * `eligible`: they coincide with today's `sshGitHubBlocked` (Reviews) and `browseBlocked` (board, Issues).
 */
export function githubGates(input: GitHubGateInput): GitHubGates {
  if (input.state !== "ready") return CLOSED;
  const hostReason: GitHubReason | null = input.reviewViewer ? null : "ssh-host-unavailable";
  switch (input.source) {
    case "project":
      return input.project ? both(localReason(input.project, input.ghActive)) : CLOSED;
    case "ssh-host":
      return both(hostReason);
    case "this-computer": {
      const board = gate(input.localGitHub ? null : "ssh-browsing-unavailable");
      const review = gate(hostReason);
      return { connected: board.open, reason: board.reason, reviewConnected: review.open, reviewReason: review.reason };
    }
  }
}
