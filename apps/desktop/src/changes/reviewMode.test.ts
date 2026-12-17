import { expect, test } from "bun:test";
import type { FileDiff } from "../platform/commands";
import {
  baseRefFor,
  baseUnavailableReason,
  initialReviewState,
  reviewReducer,
  shortRev,
  type ReviewAction,
  type ReviewState,
} from "./reviewState";
import { reviewKeyAction } from "./reviewOpen";
import { WORKTREE, type CompareBases, type CompareChanges, type CompareFile } from "./types";

const BASES: CompareBases = {
  suggested: "local",
  local: { available: true, changed: 2 },
  branch: { available: true, upstream: "origin/main", ahead: 1, mergeBase: "1a2b3c4d5e6f7a8b9c0d" },
  pr: { available: false, reason: "gh is not installed" },
};

const file = (path: string): CompareFile => ({ path, status: "M", added: 1, removed: 0, binary: false });
const changes = (paths: string[], kind: "local" | "branch" = "local"): CompareChanges => ({
  base: { kind, fromRev: "HEAD", toRev: WORKTREE },
  files: paths.map(file),
  truncated: false,
});
const diff = (path: string): FileDiff => ({ path, status: "M", binary: false, tooLarge: false, text: "@@ -1 +1 @@\n-a\n+b" });

const run = (s: ReviewState, ...actions: ReviewAction[]): ReviewState => actions.reduce(reviewReducer, s);
/** A turn ended: the bases are read again (F6), and their answer re-reads the list of a base that held. */
const endTurn = (s: ReviewState): ReviewState => {
  const t = reviewReducer(s, { type: "turnEnded" });
  return reviewReducer(t, { type: "basesLoaded", req: t.basesReq, value: BASES });
};

/** Open, load the bases, the list and the diff of the first file. */
function loaded(paths = ["a.ts", "b.ts"], path?: string): ReviewState {
  let s = reviewReducer(initialReviewState(), { type: "open", path: path ?? null });
  s = reviewReducer(s, { type: "basesLoaded", req: s.basesReq, value: BASES });
  s = reviewReducer(s, { type: "listLoaded", req: s.listReq, value: changes(paths) });
  return reviewReducer(s, { type: "diffLoaded", req: s.diffReq, path: s.selectedFile ?? "", value: diff(s.selectedFile ?? "") });
}

test("open reads the bases, then the suggested base's list and the first file's diff", () => {
  let s = reviewReducer(initialReviewState(), { type: "open" });
  expect(s.open).toBeTrue();
  expect(s.bases.status).toBe("loading");
  expect(s.basesReq).not.toBe(0);
  s = reviewReducer(s, { type: "basesLoaded", req: s.basesReq, value: BASES });
  expect(s.baseKind).toBe("local");
  expect(s.base).toEqual({ kind: "local", fromRev: "HEAD", toRev: WORKTREE });
  expect(s.list.status).toBe("loading");
  s = reviewReducer(s, { type: "listLoaded", req: s.listReq, value: changes(["a.ts", "b.ts"]) });
  expect(s.selectedFile).toBe("a.ts");
  expect(s.diff.status).toBe("loading");
  s = reviewReducer(s, { type: "diffLoaded", req: s.diffReq, path: "a.ts", value: diff("a.ts") });
  expect(s.diff.status).toBe("ready");
  expect(s.diff.value?.path).toBe("a.ts");
});

test("open on a file selects it when the list has it", () => {
  const s = loaded(["a.ts", "b.ts"], "b.ts");
  expect(s.selectedFile).toBe("b.ts");
  expect(s.diff.path).toBe("b.ts");
});

test("AC1: close drops every read; the view reopens fresh and an answer from before the close writes nothing", () => {
  let s = reviewReducer(initialReviewState(), { type: "open" });
  const stale = s.basesReq;
  s = reviewReducer(s, { type: "close" });
  expect(s.open).toBeFalse();
  expect(s.basesReq).toBe(0);
  const after = reviewReducer(s, { type: "basesLoaded", req: stale, value: BASES });
  expect(after).toEqual(s);
  const reopened = reviewReducer(s, { type: "open" });
  expect(reopened.basesReq).not.toBe(stale);
  // The old answer must not land in the reopened view either.
  expect(reviewReducer(reopened, { type: "basesLoaded", req: stale, value: BASES })).toEqual(reopened);
});

test("AC1: closing keeps nothing of the view's data, and a close without an open is a no-op", () => {
  const s = run(loaded(), { type: "close" });
  expect(s.list.value).toBeUndefined();
  expect(s.diff.value).toBeUndefined();
  expect(run(initialReviewState(), { type: "close" }).open).toBeFalse();
});

test("AC14: a base switch reloads the list, resets the cursor and keeps the selected file when present", () => {
  let s = loaded(["a.ts", "b.ts"], "b.ts");
  s = run(s, { type: "setCursor", cursor: 4 });
  expect(s.cursor).toBe(4);
  s = run(s, { type: "selectBase", kind: "branch" });
  expect(s.baseKind).toBe("branch");
  expect(s.base).toEqual({ kind: "branch", fromRev: "1a2b3c4d5e6f7a8b9c0d", toRev: WORKTREE });
  expect(s.cursor).toBe(1);
  expect(s.list.status).toBe("loading");
  expect(s.list.value).toBeUndefined();
  expect(s.selectedFile).toBe("b.ts");
  s = run(s, { type: "listLoaded", req: s.listReq, value: changes(["b.ts", "c.ts"], "branch") });
  expect(s.selectedFile).toBe("b.ts");
  expect(s.diff.status).toBe("loading");
  expect(s.cursor).toBe(1);
});

test("AC14: a base switch to a list without the selected file falls back to its first file", () => {
  let s = loaded(["a.ts", "b.ts"], "b.ts");
  s = run(s, { type: "selectBase", kind: "branch" });
  s = run(s, { type: "listLoaded", req: s.listReq, value: changes(["c.ts"], "branch") });
  expect(s.selectedFile).toBe("c.ts");
  expect(s.diff.path).toBe("c.ts");
});

test("AC14: the answer of the base switched away from is ignored", () => {
  let s = loaded();
  s = run(s, { type: "selectBase", kind: "branch" });
  const old = s.listReq;
  s = run(s, { type: "selectBase", kind: "local" });
  expect(s.listReq).not.toBe(old);
  const before = s;
  expect(run(s, { type: "listLoaded", req: old, value: changes(["x.ts"]) })).toEqual(before);
});

test("a base picked while the bases load is applied when they arrive", () => {
  let s = reviewReducer(initialReviewState(), { type: "open" });
  s = run(s, { type: "selectBase", kind: "branch" });
  expect(s.pendingKind).toBe("branch");
  expect(s.list.status).toBe("idle");
  s = run(s, { type: "basesLoaded", req: s.basesReq, value: BASES });
  expect(s.baseKind).toBe("branch");
  expect(s.pendingKind).toBeNull();
});

test("an unavailable base cannot be selected and says why", () => {
  const s = loaded();
  expect(run(s, { type: "selectBase", kind: "pr" })).toEqual(s);
  expect(baseUnavailableReason(BASES, "pr")).toBe("gh is not installed");
  expect(baseUnavailableReason(BASES, "local")).toBeNull();
  expect(baseRefFor(BASES, "pr")).toBeNull();
});

test("no available base: nothing to read and no list", () => {
  const none: CompareBases = { ...BASES, suggested: null, local: { available: false, changed: 0 }, branch: { available: false, upstream: null, ahead: 0, mergeBase: null } };
  let s = reviewReducer(initialReviewState(), { type: "open" });
  s = run(s, { type: "basesLoaded", req: s.basesReq, value: none });
  expect(s.base).toBeNull();
  expect(s.listReq).toBe(0);
  expect(s.bases.status).toBe("ready");
});

test("AC14: a turn end re-reads the list and keeps the old diff on screen until the new one arrives", () => {
  let s = loaded(["a.ts", "b.ts"]);
  s = endTurn(s);
  expect(s.list.status).toBe("loading");
  expect(s.list.value?.files).toHaveLength(2);
  expect(s.diff.value?.path).toBe("a.ts");
  s = run(s, { type: "listLoaded", req: s.listReq, value: changes(["a.ts", "b.ts", "c.ts"]) });
  expect(s.list.value?.files).toHaveLength(3);
  expect(s.diff.status).toBe("loading");
  expect(s.diff.value?.path).toBe("a.ts");
  const cursor = s.cursor;
  const fresh: FileDiff = { ...diff("a.ts"), text: "@@ -1 +1 @@\n-a\n+c" };
  s = run(s, { type: "diffLoaded", req: s.diffReq, path: "a.ts", value: fresh });
  expect(s.diff.status).toBe("ready");
  expect(s.diff.value?.text).toBe(fresh.text);
  expect(s.cursor).toBe(cursor);
});

test("F6: a turn end re-reads the bases first, and the answer re-reads the list keeping the cursor", () => {
  let s = loaded();
  s = run(s, { type: "setCursor", cursor: 3 });
  s = run(s, { type: "turnEnded" });
  expect(s.bases.status).toBe("loading");
  expect(s.basesReq).not.toBe(0);
  s = run(s, { type: "basesLoaded", req: s.basesReq, value: BASES });
  expect(s.list.status).toBe("loading");
  expect(s.cursor).toBe(3);
});
test("a turn end while the bases are loading reads them again and ignores the first answer", () => {
  let s = reviewReducer(initialReviewState(), { type: "open" });
  const first = s.basesReq;
  s = run(s, { type: "turnEnded" });
  expect(s.basesReq).not.toBe(first);
  const before = s;
  expect(run(s, { type: "basesLoaded", req: first, value: BASES })).toEqual(before);
});

test("a turn end that removes the open file moves to the first remaining file", () => {
  let s = loaded(["a.ts", "b.ts"]);
  s = endTurn(s);
  s = run(s, { type: "listLoaded", req: s.listReq, value: changes(["b.ts"]) });
  expect(s.selectedFile).toBe("b.ts");
  expect(s.diff.value).toBeUndefined();
  expect(s.cursor).toBe(1);
});

test("an empty list shows no file and no diff, and later changes appear on a re-read", () => {
  let s = loaded([]);
  expect(s.list.value?.files).toHaveLength(0);
  expect(s.selectedFile).toBeNull();
  expect(s.diffReq).toBe(0);
  s = endTurn(s);
  s = run(s, { type: "listLoaded", req: s.listReq, value: changes(["a.ts"]) });
  expect(s.selectedFile).toBe("a.ts");
});

test("selecting a file reads its diff from change 1; selecting a file not in the list does nothing", () => {
  let s = loaded();
  s = run(s, { type: "setCursor", cursor: 3 });
  const unknown = run(s, { type: "selectFile", path: "zzz.ts" });
  expect(unknown).toEqual(s);
  s = run(s, { type: "selectFile", path: "b.ts" });
  expect(s.selectedFile).toBe("b.ts");
  expect(s.cursor).toBe(1);
  expect(s.diff.path).toBe("b.ts");
  expect(s.diff.value).toBeUndefined();
});

test("a diff answer for a file left or a request replaced writes nothing", () => {
  let s = loaded();
  s = run(s, { type: "selectFile", path: "b.ts" });
  const old = s.diffReq;
  s = run(s, { type: "selectFile", path: "a.ts" });
  const before = s;
  expect(run(s, { type: "diffLoaded", req: old, path: "b.ts", value: diff("b.ts") })).toEqual(before);
  expect(run(s, { type: "diffFailed", req: old, path: "b.ts", message: "x" })).toEqual(before);
});

test("AC15: a failed list shows its error inline, keeps the old list, and Refresh retries; the error clears only on success", () => {
  let s = loaded();
  s = endTurn(s);
  s = run(s, { type: "listFailed", req: s.listReq, message: "git failed" });
  expect(s.list.status).toBe("error");
  expect(s.list.error).toBe("git failed");
  expect(s.list.value?.files).toHaveLength(2);
  s = run(s, { type: "refresh" });
  expect(s.list.status).toBe("loading");
  // The error stays while the retry is in flight.
  expect(s.list.error).toBe("git failed");
  s = run(s, { type: "listFailed", req: s.listReq, message: "still failing" });
  expect(s.list.error).toBe("still failing");
  s = run(s, { type: "refresh" });
  s = run(s, { type: "listLoaded", req: s.listReq, value: changes(["a.ts"]) });
  expect(s.list.status).toBe("ready");
  expect(s.list.error).toBeUndefined();
});

test("AC15: a failed diff shows its error for that file only, and Refresh retries it", () => {
  let s = loaded();
  s = run(s, { type: "selectFile", path: "b.ts" });
  s = run(s, { type: "diffFailed", req: s.diffReq, path: "b.ts", message: "cannot read" });
  expect(s.diff.status).toBe("error");
  expect(s.diff.error).toBe("cannot read");
  expect(s.diff.path).toBe("b.ts");
  s = run(s, { type: "refresh" });
  s = run(s, { type: "listLoaded", req: s.listReq, value: changes(["a.ts", "b.ts"]) });
  expect(s.diff.status).toBe("loading");
  expect(s.diff.error).toBe("cannot read");
  s = run(s, { type: "diffLoaded", req: s.diffReq, path: "b.ts", value: diff("b.ts") });
  expect(s.diff.error).toBeUndefined();
  expect(s.diff.status).toBe("ready");
});

test("AC15: failed bases show an error; Refresh reads them again", () => {
  let s = reviewReducer(initialReviewState(), { type: "open" });
  s = run(s, { type: "basesFailed", req: s.basesReq, message: "no repository" });
  expect(s.bases.error).toBe("no repository");
  s = run(s, { type: "refresh" });
  expect(s.bases.status).toBe("loading");
  s = run(s, { type: "basesLoaded", req: s.basesReq, value: BASES });
  expect(s.bases.error).toBeUndefined();
  expect(s.baseKind).toBe("local");
});

test("F5: a window focus (refresh) re-reads only the list; failed bases under a held base still re-read the list", () => {
  let s = loaded();
  const focus = run(s, { type: "refresh" });
  expect(focus.bases.status).toBe("ready");
  expect(focus.basesReq).toBe(0);
  expect(focus.list.status).toBe("loading");
  s = run(s, { type: "turnEnded" });
  const listReq = s.listReq;
  s = run(s, { type: "basesFailed", req: s.basesReq, message: "gh is not signed in" });
  expect(s.bases.error).toBe("gh is not signed in");
  expect(s.list.status).toBe("loading");
  expect(s.listReq).not.toBe(listReq);
  expect(s.baseKind).toBe("local");
});

test("a base switch clears the old base's list error and loads the new base", () => {
  let s = loaded();
  s = endTurn(s);
  s = run(s, { type: "listFailed", req: s.listReq, message: "boom" });
  s = run(s, { type: "selectBase", kind: "branch" });
  expect(s.list.error).toBeUndefined();
  expect(s.list.status).toBe("loading");
});

test("refresh and turn end do nothing while the view is closed", () => {
  const s = initialReviewState();
  expect(reviewReducer(s, { type: "refresh" })).toEqual(s);
  expect(reviewReducer(s, { type: "turnEnded" })).toEqual(s);
  expect(reviewReducer(s, { type: "selectBase", kind: "local" })).toEqual(s);
});

test("short revisions: a commit is cut to 7 characters, WORKTREE reads as the working tree", () => {
  expect(shortRev("1a2b3c4d5e6f7a8b9c0d")).toBe("1a2b3c4");
  expect(shortRev(WORKTREE)).toBe("working tree");
  expect(shortRev("HEAD")).toBe("HEAD");
  expect(shortRev("origin/main")).toBe("origin/main");
});

test("keys: Cmd+Shift+D toggles, Esc closes only while open, other chords do nothing", () => {
  const key = (code: string, mods: { metaKey?: boolean; shiftKey?: boolean; defaultPrevented?: boolean } = {}) => ({
    code,
    metaKey: mods.metaKey ?? false,
    ctrlKey: false,
    shiftKey: mods.shiftKey ?? false,
    altKey: false,
    defaultPrevented: mods.defaultPrevented ?? false,
  });
  expect(reviewKeyAction(key("KeyD", { metaKey: true, shiftKey: true }), null, false)).toBe("toggle");
  expect(reviewKeyAction(key("KeyD", { metaKey: true, shiftKey: true }), null, true)).toBe("toggle");
  expect(reviewKeyAction(key("KeyD", { metaKey: true }), null, false)).toBeNull();
  expect(reviewKeyAction(key("Escape"), null, true)).toBe("close");
  expect(reviewKeyAction(key("Escape"), null, false)).toBeNull();
  expect(reviewKeyAction(key("Escape", { defaultPrevented: true }), null, true)).toBeNull();
});

test("a base queued during a re-read and answered unavailable does not switch the base on a later read", () => {
  let s = loaded();
  s = run(s, { type: "turnEnded" });
  s = run(s, { type: "selectBase", kind: "pr" });
  expect(s.pendingKind).toBe("pr");
  s = run(s, { type: "basesLoaded", req: s.basesReq, value: BASES });
  expect(s.baseKind).toBe("local");
  expect(s.pendingKind).toBeNull();
  const prReady: CompareBases = {
    ...BASES,
    pr: { available: true, mergeBase: "aaaaaaaaaaaa", headRev: "bbbbbbbbbbbb", headMissingLocally: false } as CompareBases["pr"],
  };
  s = run(s, { type: "turnEnded" });
  s = run(s, { type: "basesLoaded", req: s.basesReq, value: prReady });
  expect(s.baseKind).toBe("local");
  expect(s.base).toEqual({ kind: "local", fromRev: "HEAD", toRev: WORKTREE });
});
