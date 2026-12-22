import { expect, test } from "bun:test";
import type { FileDiff } from "../platform/commands";
import type { LineComment } from "../session/lineComments";
import {
  DETACHED_REVIEW_GLOBAL,
  commentHandler,
  decodeCommentResult,
  decodeLineComment,
  decodeReviewPlace,
  hunkPositionOf,
  isDetachedReviewLabel,
  reattachHandler,
  readDetachedPlace,
  type ReviewPlace,
} from "./reviewDetach";
import { closeReview, openReview, openReviewAt, reviewOpenState } from "./reviewOpen";
import { initialReviewState, reviewReducer, type ReviewAction, type ReviewState } from "./reviewState";
import { WORKTREE, type CompareBases, type CompareChanges } from "./types";

const PLACE: ReviewPlace = { cwd: "/work/app", baseKind: "branch", path: "src/b.ts", hunkPosition: 3 };

test("review_detach: a place round-trips through the window arguments as the host writes them", () => {
  // The host's initialization script sets the global to the JSON of the place (review_window.rs `init_script`).
  const scope = { [DETACHED_REVIEW_GLOBAL]: JSON.parse(JSON.stringify(PLACE)) };
  expect(readDetachedPlace(scope)).toEqual(PLACE);
  expect(readDetachedPlace({})).toBeNull();
  expect(decodeReviewPlace({ cwd: "/p", baseKind: null, path: null, hunkPosition: 1 })).toEqual({ cwd: "/p", baseKind: null, path: null, hunkPosition: 1 });
});

test("review_detach: a payload that is not a place is refused, loose fields are normalized", () => {
  expect(decodeReviewPlace(null)).toBeNull();
  expect(decodeReviewPlace("/p")).toBeNull();
  expect(decodeReviewPlace({ cwd: "", hunkPosition: 1 })).toBeNull();
  expect(decodeReviewPlace({ cwd: "/p", baseKind: "tag", hunkPosition: 1 })).toBeNull();
  expect(decodeReviewPlace({ cwd: "/p", path: 4, hunkPosition: 1 })).toBeNull();
  expect(decodeReviewPlace({ cwd: "/p", path: "", hunkPosition: 2.7 })).toEqual({ cwd: "/p", baseKind: null, path: null, hunkPosition: 2 });
  expect(decodeReviewPlace({ cwd: "/p" })).toMatchObject({ hunkPosition: 1 });
  expect(hunkPositionOf(0)).toBe(1);
  expect(hunkPositionOf(Number.NaN)).toBe(1);
  expect(hunkPositionOf(4)).toBe(4);
});

test("review_detach: only review-<n> labels are detached review windows", () => {
  expect(isDetachedReviewLabel("review-1")).toBeTrue();
  expect(isDetachedReviewLabel("review-42")).toBeTrue();
  for (const other of ["review-", "review-x", "project-1", "window-2", "decision-1", "main", ""]) {
    expect(isDetachedReviewLabel(other)).toBeFalse();
  }
});

test("review_detach: the reattach handler reopens this project's review at the place and ignores others", () => {
  const opened: ReviewPlace[] = [];
  const handle = reattachHandler("/work/app", (p) => opened.push(p));
  handle({ ...PLACE, cwd: "/work/other" });
  handle({ nonsense: true });
  handle(PLACE);
  expect(opened).toEqual([PLACE]);
});

test("review_detach: reattaching opens the window's view at the place, and remounts a view already open", () => {
  closeReview();
  openReview("/work/app", "src/a.ts");
  const before = reviewOpenState().seq;
  const request = reviewOpenState().req;
  expect(reviewOpenState()).toMatchObject({ open: true, path: "src/a.ts", baseKind: null, hunkPosition: null });
  const handle = reattachHandler("/work/app", openReviewAt);
  handle(PLACE);
  expect(reviewOpenState()).toEqual({ open: true, cwd: "/work/app", path: "src/b.ts", baseKind: "branch", hunkPosition: 3, seq: before + 1, req: request + 1 });
  closeReview();
  expect(reviewOpenState()).toMatchObject({ open: false, cwd: null, baseKind: null, hunkPosition: null });
  // A plain open (palette, shortcut) does not remount: the sequence only moves on an open at a place.
  openReview("/work/app");
  expect(reviewOpenState().seq).toBe(before + 1);
  closeReview();
});

// ---- the detached window's comments reach the owner's composer ----

const COMMENT: LineComment = { path: "src/a.ts", startLine: 2, endLine: 4, side: "old", text: "why?", rev: "1a2b3c4" };

test("review_detach: a line comment round-trips as the host forwards it, and what is not one is refused", () => {
  expect(decodeLineComment(JSON.parse(JSON.stringify(COMMENT)))).toEqual(COMMENT);
  const noRev: LineComment = { path: "src/a.ts", startLine: 2, endLine: 4, side: "old", text: "why?" };
  expect(decodeLineComment({ ...noRev, rev: "" })).toEqual(noRev);
  expect(decodeLineComment(noRev)).toEqual(noRev);
  expect(decodeLineComment(null)).toBeNull();
  expect(decodeLineComment({ ...COMMENT, path: "" })).toBeNull();
  expect(decodeLineComment({ ...COMMENT, text: "  " })).toBeNull();
  expect(decodeLineComment({ ...COMMENT, startLine: 0 })).toBeNull();
  expect(decodeLineComment({ ...COMMENT, startLine: 5 })).toBeNull();
  expect(decodeLineComment({ ...COMMENT, endLine: 2.5 })).toBeNull();
  expect(decodeLineComment({ ...COMMENT, side: "both" })).toBeNull();
  expect(decodeLineComment({ ...COMMENT, rev: 7 })).toBeNull();
});

test("review_detach: the owner adds a forwarded comment of its own project only", () => {
  const added: LineComment[] = [];
  const handle = commentHandler("/work/app", (c) => void added.push(c));
  handle({ cwd: "/work/other", comment: COMMENT });
  handle({ cwd: "/work/app", comment: { nonsense: true } });
  handle(COMMENT);
  handle(null);
  handle({ cwd: "/work/app", comment: COMMENT });
  expect(added).toEqual([COMMENT]);
});

test("review_detach: a comment id already added is not added again, and is answered again", () => {
  const added: Array<[string, string | null]> = [];
  const answered: string[] = [];
  const handle = commentHandler("/work/app", (c, id) => void added.push([c.text, id]), (id) => answered.push(id));
  handle({ cwd: "/work/app", comment: COMMENT, id: "r-1" });
  handle({ cwd: "/work/app", comment: COMMENT, id: "r-1" });
  handle({ cwd: "/work/app", comment: COMMENT, id: "r-2" });
  expect(added).toEqual([[COMMENT.text, "r-1"], [COMMENT.text, "r-2"]]);
  expect(answered).toEqual(["r-1"]);
});

test("review_detach: a refused comment id is tried again on a retry", () => {
  let takes = 0;
  const handle = commentHandler("/work/app", () => ++takes > 1);
  handle({ cwd: "/work/app", comment: COMMENT, id: "r-1" });
  handle({ cwd: "/work/app", comment: COMMENT, id: "r-1" });
  expect(takes).toBe(2);
});

test("review_detach: an answer carries the id of its request", () => {
  expect(decodeCommentResult({ accepted: true, id: "r-1" })).toEqual({ accepted: true, reason: null, id: "r-1" });
  expect(decodeCommentResult({ accepted: false, reason: "busy" })).toEqual({ accepted: false, reason: "busy", id: null });
  expect(decodeCommentResult(null)).toEqual({ accepted: false, reason: null, id: null });
});

// ---- the reducer reopens at the place ----

const BASES: CompareBases = {
  suggested: "local",
  local: { available: true, changed: 2 },
  branch: { available: true, upstream: "origin/main", ahead: 1, mergeBase: "1a2b3c4d5e6f7a8b9c0d" },
  pr: { available: false, reason: "gh is not installed" },
};
const changes = (paths: string[]): CompareChanges => ({
  base: { kind: "branch", fromRev: "1a2b3c4d5e6f7a8b9c0d", toRev: WORKTREE },
  files: paths.map((path) => ({ path, status: "M", added: 1, removed: 0, binary: false })),
  truncated: false,
});
const diff = (path: string): FileDiff => ({ path, status: "M", binary: false, tooLarge: false, text: "@@ -1 +1 @@\n-a\n+b" });
const run = (s: ReviewState, ...actions: ReviewAction[]): ReviewState => actions.reduce(reviewReducer, s);

function openedAt(): ReviewState {
  const s = reviewReducer(initialReviewState(), { type: "open", path: "src/b.ts", kind: "branch", cursor: 3 });
  return reviewReducer(s, { type: "basesLoaded", req: s.basesReq, value: BASES });
}

test("review_detach: a view opened at a place compares its base and lands on its file and change", () => {
  let s = openedAt();
  expect(s.baseKind).toBe("branch");
  expect(s.base).toEqual({ kind: "branch", fromRev: "1a2b3c4d5e6f7a8b9c0d", toRev: WORKTREE });
  s = run(s, { type: "listLoaded", req: s.listReq, value: changes(["src/a.ts", "src/b.ts"]) });
  expect(s.selectedFile).toBe("src/b.ts");
  expect(s.cursor).toBe(3);
  expect(s.restoreCursor).toBeNull();
  s = run(s, { type: "diffLoaded", req: s.diffReq, path: "src/b.ts", value: diff("src/b.ts") });
  expect(s.cursor).toBe(3);
  // A later re-read keeps the position the user is at, not the place the view opened at.
  s = run(s, { type: "setCursor", cursor: 1 }, { type: "refresh" });
  s = run(s, { type: "listLoaded", req: s.listReq, value: changes(["src/a.ts", "src/b.ts"]) });
  expect(s.cursor).toBe(1);
});

test("review_detach: the place is dropped when its file is gone or the user picks first", () => {
  const gone = run(openedAt(), { type: "listLoaded", req: openedAt().listReq, value: changes(["src/a.ts"]) });
  expect(gone.selectedFile).toBe("src/a.ts");
  expect(gone.cursor).toBe(1);

  let picked = openedAt();
  picked = run(picked, { type: "selectBase", kind: "local" });
  picked = run(picked, { type: "listLoaded", req: picked.listReq, value: changes(["src/b.ts"]) });
  expect(picked.cursor).toBe(1);

  const queued = run(reviewReducer(initialReviewState(), { type: "open", path: "src/b.ts", kind: "branch", cursor: 3 }), { type: "selectBase", kind: "local" });
  expect(queued.pendingKind).toBe("local");
  expect(queued.restoreCursor).toBeNull();

  const plain = reviewReducer(initialReviewState(), { type: "open", path: "src/b.ts" });
  expect(plain.pendingKind).toBeNull();
  expect(plain.restoreCursor).toBeNull();
});
