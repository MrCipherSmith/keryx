import { describe, expect, test } from "bun:test";
import type { IssueRef } from "../../../../src/integrations/issues-contract";
import type { DeskRevision, DeskRunKey, DeskRunSnapshot } from "../../../../src/review/desk-run-types";
import type { IssueOriginRequest } from "../issues/IssueOriginDetail";
import type { ProjectGitHubAccount, SshGitHubAccounts } from "../platform/githubAccounts";
import type { SshGitHubBrowsing } from "../project/GitHubSettings";
import type { ReviewDetailSnapshot } from "../review/ReviewDetailTypes";
import type { ReviewBoardSnapshot } from "../review/types";
import { githubGates, type GitHubGateInput, type GitHubGates } from "./gates";
import type { GitHubItemRef, GitHubListContext, GitHubReason, GitHubWorkspace, IssuesSnapshot, ReviewTabIndicator, WatcherStatus } from "./workspace";

const ready = (input: Partial<GitHubGateInput>): GitHubGateInput => ({
  state: "ready", source: "project", project: null, ghActive: false, reviewViewer: null, localGitHub: false, ...input,
});
const open: Pick<GitHubGates, "connected" | "reason"> = { connected: true, reason: null };
const gates = (board: Pick<GitHubGates, "connected" | "reason">, review: Pick<GitHubGates, "connected" | "reason">): GitHubGates =>
  ({ connected: board.connected, reason: board.reason, reviewConnected: review.connected, reviewReason: review.reason });
const closed = (reason: GitHubGates["reason"]) => ({ connected: false, reason });

// Spec §7.2, one entry per row of the table, in its order: the project, the account state, and both gates.
const rows: Array<{ row: string; input: GitHubGateInput; expected: GitHubGates }> = [
  {
    row: "no GitHub repository (eligible false)",
    input: ready({ project: { eligible: false, configured: true, login: "me" }, reviewViewer: "me", ghActive: true }),
    expected: gates(closed("no-repository"), closed("no-repository")),
  },
  {
    row: "local, account bound (configured && login)",
    input: ready({ project: { eligible: true, configured: true, login: "me" }, reviewViewer: "me" }),
    expected: gates(open, open),
  },
  {
    row: "local, binding explicitly skipped (configured && !login)",
    input: ready({ project: { eligible: true, configured: true, login: null }, ghActive: true }),
    expected: gates(closed("skipped"), closed("skipped")),
  },
  {
    row: "local, no binding decision, gh reports an active account (D7)",
    input: ready({ project: { eligible: true, configured: false, login: null }, ghActive: true }),
    expected: gates(open, open),
  },
  {
    row: "local, no binding decision, no active gh account",
    input: ready({ project: { eligible: true, configured: false, login: null }, ghActive: false }),
    expected: gates(closed("no-account"), closed("no-account")),
  },
  {
    row: "SSH, host account source, reviewViewer known",
    input: ready({ source: "ssh-host", project: { eligible: true, configured: true, login: "remote" }, reviewViewer: "remote" }),
    expected: gates(open, open),
  },
  {
    row: "SSH, host account source, reviewViewer unknown",
    input: ready({ source: "ssh-host", project: { eligible: true, configured: true, login: "remote" }, reviewViewer: null }),
    expected: gates(closed("ssh-host-unavailable"), closed("ssh-host-unavailable")),
  },
  {
    row: "SSH, this computer, localGitHub and reviewViewer",
    input: ready({ source: "this-computer", project: { eligible: true, configured: true, login: "remote" }, reviewViewer: "remote", localGitHub: true }),
    expected: gates(open, open),
  },
  {
    row: "SSH, this computer, localGitHub without reviewViewer",
    input: ready({ source: "this-computer", project: { eligible: true, configured: true, login: "remote" }, reviewViewer: null, localGitHub: true }),
    expected: gates(open, closed("ssh-host-unavailable")),
  },
  {
    row: "SSH, this computer, reviewViewer without localGitHub",
    input: ready({ source: "this-computer", project: { eligible: true, configured: true, login: "remote" }, reviewViewer: "remote", localGitHub: false }),
    expected: gates(closed("ssh-browsing-unavailable"), open),
  },
];

describe("GitHub gates (spec §7.2 table)", () => {
  for (const { row, input, expected } of rows) {
    test(row, () => {
      expect(githubGates(input)).toEqual(expected);
    });
  }

  test("the two SSH 'this computer' rows are the only ones where the gates differ", () => {
    const differing = rows.filter(({ input }) => {
      const computed = githubGates(input);
      return computed.connected !== computed.reviewConnected;
    }).map(({ row }) => row);
    expect(differing).toEqual([
      "SSH, this computer, localGitHub without reviewViewer",
      "SSH, this computer, reviewViewer without localGitHub",
    ]);
  });

  test("SSH rows do not read eligible: an ineligible SSH checkout still reads with the host account", () => {
    const ineligible = { eligible: false, configured: true, login: "remote" };
    expect(githubGates(ready({ source: "ssh-host", project: ineligible, reviewViewer: "remote" }))).toEqual(gates(open, open));
    expect(githubGates(ready({ source: "this-computer", project: ineligible, reviewViewer: "remote", localGitHub: true }))).toEqual(gates(open, open));
  });

  test("D7 only opens a project with no binding decision: a skipped binding stays closed whatever gh reports", () => {
    expect(githubGates(ready({ project: { eligible: true, configured: true, login: null }, ghActive: true }))).toEqual(gates(closed("skipped"), closed("skipped")));
  });

  test("a local project whose account was not read yet has both gates closed without a reason", () => {
    expect(githubGates(ready({ project: null, ghActive: true }))).toEqual(gates(closed(null), closed(null)));
  });
});

describe("GitHub gates while the account is not ready (spec §7.2 account.state)", () => {
  for (const state of ["loading", "error"] as const) {
    test(`${state}: every row gives both gates false with no reason`, () => {
      for (const { input } of rows) {
        expect(githubGates({ ...input, state })).toEqual({ connected: false, reason: null, reviewConnected: false, reviewReason: null });
      }
    });
  }
});

/**
 * Spec §7.3, field for field. `GitHubWorkspace` must be assignable to it, so the typecheck fails when a field is missing
 * or its type no longer fits; extra fields of the layer are allowed.
 */
interface SpecGitHubWorkspace {
  connected: boolean;
  reason: GitHubReason | null;
  reviewConnected: boolean;
  reviewReason: GitHubReason | null;
  account: {
    state: "loading" | "ready" | "error";
    project: ProjectGitHubAccount | null;
    error: string;
    ssh?: SshGitHubAccounts;
    browsing?: SshGitHubBrowsing;
    reload(): void;
  };
  viewers: { board: string | null; review: string | null };
  source: "project" | "ssh-host" | "this-computer";
  pulls: {
    snapshot: ReviewBoardSnapshot | null; loading: boolean; error: string | null;
    refresh(): void;
    noteDiscussion(detail: ReviewDetailSnapshot): void;
    noteRunSnapshot(key: DeskRunKey, revision: DeskRevision, snapshot: DeskRunSnapshot): void;
  };
  watcher: {
    status: WatcherStatus | null;
    reload(): void;
    setDialogOpen(open: boolean): void;
    applyResult(status: WatcherStatus): void;
  };
  pullsIndicator: ReviewTabIndicator | null;
  issues: { snapshot: IssuesSnapshot | null; loading: boolean; error: string | null; refresh(): void; loadMore(): void };
  open(item: GitHubItemRef, list?: GitHubListContext): void;
  openBoard(kind: "pulls" | "issues"): void;
}
type SpecItemRef =
  | { kind: "pr"; repo: string; number: number }
  | { kind: "issue"; ref: IssueRef }
  | { kind: "issue-origin"; origin: IssueOriginRequest };
type SpecReason = "no-repository" | "skipped" | "no-account" | "ssh-host-unavailable" | "ssh-browsing-unavailable";

// Compile-time checks: each line fails the typecheck when the layer's type drifts from the spec.
export const workspaceHasSpecShape = (workspace: GitHubWorkspace): SpecGitHubWorkspace => workspace;
export const itemRefMatchesSpec = (item: GitHubItemRef): SpecItemRef => item;
export const specItemRefIsAccepted = (item: SpecItemRef): GitHubItemRef => item;
export const reasonMatchesSpec = (reason: GitHubReason): SpecReason => reason;
export const specReasonIsAccepted = (reason: SpecReason): GitHubReason => reason;

test("the §7.3 shape checks are compiled in (the typecheck is what fails on a drift)", () => {
  expect(typeof workspaceHasSpecShape).toBe("function");
  expect(typeof itemRefMatchesSpec).toBe("function");
});
