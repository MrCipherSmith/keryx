// Data contracts of the change review (docs/requirements/keryx-desktop-change-review/specification.md §6).
// The Rust side is src-tauri/src/gitcompare/; a field changed here changes there too.

export type BaseKind = "local" | "branch" | "pr";

/** The revision name of the working copy (uncommitted state) on the new side of a base. */
export const WORKTREE = "WORKTREE";

export interface BaseRef {
  kind: BaseKind;
  /** Old side: HEAD for local, the merge-base for branch and pr. */
  fromRev: string;
  /** New side: `WORKTREE` for local and branch, the PR head commit for pr. */
  toRev: string;
}

export interface CompareBases {
  /** The choice of rule R2: local → branch → pr → null. */
  suggested: BaseKind | null;
  local: { available: boolean; changed: number };
  branch: {
    available: boolean;
    /** The ref compared against: the upstream, or `origin/HEAD` without one (D2). */
    upstream: string | null;
    ahead: number;
    mergeBase: string | null;
    /** Why the base is unavailable, when it is (beyond spec §6; additive). */
    reason?: string;
  };
  pr: {
    available: boolean;
    number?: number;
    headRev?: string;
    baseRef?: string;
    /** The merge-base of `origin/<baseRef>` and the head commit: the old side of the PR diff.
     *  Absent while the head is missing locally (beyond spec §6; additive). */
    mergeBase?: string;
    /** The PR head commit is not in the local repository: no diff, a fetch is offered. */
    headMissingLocally?: boolean;
    /** The commit is present but the local HEAD differs: the diff is shown with a divergence mark. */
    differsFromLocalHead?: boolean;
    /** `true`: the base tip `gh` reports is not local, so `mergeBase` comes from a possibly outdated
     *  `origin/<baseRef>` and the diff may list base-branch commits as PR changes (additive). */
    baseStale?: boolean;
    /** Why the base is unavailable, e.g. `gh` missing or signed out (beyond spec §6; additive). */
    reason?: string;
  };
}

/** `?` is untracked. */
export type ChangeStatus = "M" | "A" | "D" | "R" | "?";

export interface CompareFile {
  path: string;
  /** The old path of a rename. */
  origPath?: string;
  status: ChangeStatus;
  added: number;
  removed: number;
  binary: boolean;
  /** The lines of this untracked file were not counted (a size, count or time bound), so `added` is unknown, not 0. */
  uncounted?: boolean;
}

export interface CompareChanges {
  /** The base this listing was made for. */
  base: BaseRef;
  files: CompareFile[];
  /** The host stopped at its file cap. */
  truncated: boolean;
}

export interface BlameLine {
  author: string;
  date: string;
  commit: string;
  /** `false`: not committed yet. */
  committed: boolean;
}

export interface BlameLines {
  /** The side blamed: `fromRev` for the old side, `toRev` (a revision or `WORKTREE`) for the new one. */
  rev: string;
  /** By line number of that side. */
  lines: Record<number, BlameLine>;
  timedOut: boolean;
}

/** The answer of `git_fetch_pr_head`: a failure carries its reason as text, shown inline. */
export interface FetchPrHead {
  ok: boolean;
  message?: string;
}

/** Hunk navigation (R3): one flat list of hunks in tree order. */
export interface HunkCursor {
  /** Index of the file in tree order (0-based). */
  fileIndex: number;
  /** Index of the hunk within that file (0-based). */
  hunkIndex: number;
  /** Hunks across all files. */
  total: number;
  /** 1-based position in the flat list, shown as "position of total". */
  position: number;
}
