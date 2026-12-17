// The state of the full-width review view (spec §5.1): which base is compared, the changed-file list, the selected
// file and its diff. A pure reducer: the component starts a read whenever a request id (`basesReq`, `listReq`,
// `diffReq`) changes and reports the answer with that id; an answer whose id is no longer current, or that arrives
// after the view closed, writes nothing (plan state x event matrix).

import type { FileDiff } from "../platform/commands";
import { WORKTREE, type BaseKind, type BaseRef, type CompareBases, type CompareChanges } from "./types";

/** A read: `value` is the last good answer and `error` the last failure; each stays until the next answer replaces it. */
export interface Async<T> {
  status: "idle" | "loading" | "ready" | "error";
  value?: T;
  /** Set by a failure; cleared only by a success (AC15). */
  error?: string;
}

export interface DiffState extends Async<FileDiff> {
  /** The file the diff (or its error) belongs to. */
  path: string | null;
}

export interface ReviewState {
  open: boolean;
  /** Last issued request id; never reset, so an id is not reused after a close and reopen. */
  next: number;
  /** Current request ids; 0 when no read is current. */
  basesReq: number;
  listReq: number;
  diffReq: number;
  bases: Async<CompareBases>;
  /** The base compared, null until the bases arrive or when none is available. */
  baseKind: BaseKind | null;
  base: BaseRef | null;
  /** A base picked while the bases were still loading; applied when they arrive. */
  pendingKind: BaseKind | null;
  list: Async<CompareChanges>;
  selectedFile: string | null;
  diff: DiffState;
  /** 1-based position of the current change in the open file (the cursor of R3). */
  cursor: number;
  /** A change position to return to (a detached or reattached view, R9): applied when the list first keeps the opened
   *  file; dropped by a base or file the user picks first. */
  restoreCursor: number | null;
}

export type ReviewAction =
  /** `kind` and `cursor` reopen the view at a place (R9): the base is applied when the bases arrive, the position once the
   *  file is listed. */
  | { type: "open"; path?: string | null; kind?: BaseKind | null; cursor?: number | null }
  | { type: "close" }
  | { type: "basesLoaded"; req: number; value: CompareBases }
  | { type: "basesFailed"; req: number; message: string }
  | { type: "selectBase"; kind: BaseKind }
  | { type: "listLoaded"; req: number; value: CompareChanges }
  | { type: "listFailed"; req: number; message: string }
  | { type: "selectFile"; path: string }
  | { type: "diffLoaded"; req: number; path: string; value: FileDiff }
  | { type: "diffFailed"; req: number; path: string; message: string }
  | { type: "setCursor"; cursor: number }
  | { type: "refresh" }
  /** Read the bases again (after a PR head was fetched); the base in use stays unless it is no longer available. */
  | { type: "rereadBases" }
  | { type: "turnEnded" };

const IDLE_DIFF: DiffState = { status: "idle", path: null };

export function initialReviewState(next = 0): ReviewState {
  return {
    open: false,
    next,
    basesReq: 0,
    listReq: 0,
    diffReq: 0,
    bases: { status: "idle" },
    baseKind: null,
    base: null,
    pendingKind: null,
    list: { status: "idle" },
    selectedFile: null,
    diff: IDLE_DIFF,
    cursor: 1,
    restoreCursor: null,
  };
}

/** Why a base cannot be chosen, or null when it can; shown beside the disabled switcher entry. */
export function baseUnavailableReason(bases: CompareBases | undefined, kind: BaseKind): string | null {
  if (!bases) return "Loading…";
  if (kind === "local") return bases.local.available ? null : "No local checkout changes to compare";
  if (kind === "branch") return bases.branch.available ? null : (bases.branch.reason ?? "No upstream or default branch to compare against");
  if (!bases.pr.available) return bases.pr.reason ?? "No pull request linked to this branch";
  if (bases.pr.headMissingLocally) return "The pull request head is not in the local repository";
  return null;
}

/** The revision pair of a base (spec §6); null when the base is unavailable or lacks a revision. */
export function baseRefFor(bases: CompareBases, kind: BaseKind): BaseRef | null {
  if (kind === "local") return bases.local.available ? { kind, fromRev: "HEAD", toRev: WORKTREE } : null;
  if (kind === "branch") {
    return bases.branch.available && bases.branch.mergeBase ? { kind, fromRev: bases.branch.mergeBase, toRev: WORKTREE } : null;
  }
  const { pr } = bases;
  // The old side is the merge-base of the PR's base branch and its head, not the moving base branch itself (AC3).
  if (!pr.available || pr.headMissingLocally || !pr.mergeBase || !pr.headRev) return null;
  return { kind, fromRev: pr.mergeBase, toRev: pr.headRev };
}

/** "abc1234" for a commit, "working tree" for WORKTREE; the header shows `fromRev → toRev` with these. */
export function shortRev(rev: string): string {
  if (rev === WORKTREE) return "working tree";
  return /^[0-9a-f]{12,}$/i.test(rev) ? rev.slice(0, 7) : rev;
}

const ORDER: BaseKind[] = ["local", "branch", "pr"];

function firstUsable(bases: CompareBases, want: BaseKind | null): BaseKind | null {
  for (const k of [want, bases.suggested, ...ORDER]) {
    if (k && baseRefFor(bases, k)) return k;
  }
  return null;
}

function reread<T>(a: Async<T>): Async<T> {
  return { ...a, status: "loading" };
}

/** Issue a list read for the current base; with `keep` its previous value and error stay until the answer. */
function readList(s: ReviewState, keep: boolean): ReviewState {
  const next = s.next + 1;
  return { ...s, next, listReq: next, list: keep ? reread(s.list) : { status: "loading" } };
}

function readDiff(s: ReviewState, path: string, keep: boolean): ReviewState {
  const next = s.next + 1;
  const prev: DiffState = keep && s.diff.path === path ? s.diff : { ...IDLE_DIFF, path };
  return { ...s, next, diffReq: next, diff: { ...prev, path, status: "loading" } };
}

function readBases(s: ReviewState): ReviewState {
  const next = s.next + 1;
  return { ...s, next, basesReq: next, bases: reread(s.bases) };
}

/** Switch to `kind`: the list and diff of the old base go, the cursor returns to change 1, a new list is read. */
function applyBase(s: ReviewState, bases: CompareBases, kind: BaseKind): ReviewState {
  const ref = baseRefFor(bases, kind);
  if (!ref) return s;
  return readList({ ...s, baseKind: kind, base: ref, pendingKind: null, cursor: 1, diff: IDLE_DIFF, diffReq: 0 }, false);
}

export function reviewReducer(s: ReviewState, a: ReviewAction): ReviewState {
  switch (a.type) {
    case "open": {
      if (s.open) return a.path ? { ...s, selectedFile: a.path } : s;
      const path = a.path ?? null;
      const restoreCursor = path && a.cursor ? Math.max(1, Math.floor(a.cursor)) : null;
      return readBases({ ...initialReviewState(s.next), open: true, selectedFile: path, pendingKind: a.kind ?? null, restoreCursor });
    }
    case "close":
      // No read is current any more, so every answer still in flight is stale.
      return initialReviewState(s.next);
    case "basesLoaded": {
      if (!s.open || a.req === 0 || a.req !== s.basesReq) return s;
      const loaded: ReviewState = { ...s, basesReq: 0, bases: { status: "ready", value: a.value } };
      const kind = firstUsable(a.value, s.pendingKind ?? s.baseKind);
      if (!kind) return { ...loaded, baseKind: null, base: null, pendingKind: null, list: { status: "idle" }, listReq: 0, diff: IDLE_DIFF, diffReq: 0 };
      const ref = baseRefFor(a.value, kind);
      // A re-read of the bases that leaves the base as it was only re-reads the list.
      if (ref && kind === s.baseKind && s.base && s.base.fromRev === ref.fromRev && s.base.toRev === ref.toRev) {
        // The queued choice (if any) was answered by this read; it must not apply to a later one.
        return readList({ ...loaded, pendingKind: null }, true);
      }
      return applyBase(loaded, a.value, kind);
    }
    case "basesFailed":
      if (!s.open || a.req === 0 || a.req !== s.basesReq) return s;
    {
      const failed: ReviewState = { ...s, basesReq: 0, bases: { ...s.bases, status: "error", error: a.message } };
      // The base in use still stands: its list is read again (a re-read that fails must not leave the list stale).
      return failed.base ? readList(failed, true) : failed;
    }
    case "selectBase": {
      if (!s.open) return s;
      const bases = s.bases.value;
      // Queued: applied when the bases arrive. A base the user picks replaces the place the view was opened at.
      if (!bases || s.bases.status !== "ready") {
        return { ...s, pendingKind: a.kind, restoreCursor: a.kind === s.pendingKind ? s.restoreCursor : null };
      }
      if (!baseRefFor(bases, a.kind)) return s;
      if (a.kind === s.baseKind && s.list.error === undefined) return s;
      return applyBase({ ...s, restoreCursor: null }, bases, a.kind);
    }
    case "listLoaded": {
      if (!s.open || a.req === 0 || a.req !== s.listReq) return s;
      const files = a.value.files;
      const keptFile = s.selectedFile && files.some((f) => f.path === s.selectedFile) ? s.selectedFile : null;
      const file = keptFile ?? files[0]?.path ?? null;
      // A place the view was opened at holds only while its file is still listed.
      const restore = keptFile ? s.restoreCursor : null;
      const settled: ReviewState = { ...s, listReq: 0, list: { status: "ready", value: a.value }, selectedFile: file, restoreCursor: null };
      if (!file) return { ...settled, diff: IDLE_DIFF, diffReq: 0, cursor: 1 };
      // The old diff stays on screen while the new read is in flight; a different file starts empty at change 1.
      const sameFile = file === s.diff.path;
      return { ...readDiff(settled, file, sameFile), cursor: restore ?? (sameFile ? s.cursor : 1) };
    }
    case "listFailed":
      if (!s.open || a.req === 0 || a.req !== s.listReq) return s;
      return { ...s, listReq: 0, list: { ...s.list, status: "error", error: a.message } };
    case "selectFile": {
      if (!s.open || !s.list.value?.files.some((f) => f.path === a.path)) return s;
      return readDiff({ ...s, selectedFile: a.path, cursor: 1, restoreCursor: null }, a.path, false);
    }
    case "diffLoaded":
      if (!s.open || a.req === 0 || a.req !== s.diffReq || a.path !== s.diff.path) return s;
      return { ...s, diffReq: 0, diff: { path: a.path, status: "ready", value: a.value } };
    case "diffFailed":
      if (!s.open || a.req === 0 || a.req !== s.diffReq || a.path !== s.diff.path) return s;
      // The error belongs to this file only; the stale diff of a re-read is dropped, not shown beside it.
      return { ...s, diffReq: 0, diff: { path: a.path, status: "error", error: a.message } };
    case "setCursor":
      return s.open ? { ...s, cursor: Math.max(1, Math.floor(a.cursor)) } : s;
    case "rereadBases":
      return s.open ? readBases(s) : s;
    case "turnEnded":
      // A turn can move HEAD or the upstream: the bases are read again, which re-reads the list when the base held.
      return s.open ? readBases(s) : s;
    case "refresh": {
      if (!s.open) return s;
      if (!s.base || s.bases.status !== "ready") return readBases(s);
      return readList(s, true);
    }
  }
}
