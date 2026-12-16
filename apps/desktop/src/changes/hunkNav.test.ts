import { expect, test } from "bun:test";
import { numberedDiffLines } from "../components/unifiedDiff";
import { buildCursors, countHunks, cursorLabel, firstCursor, hunkKeyStep, nextCursor, previousCursor } from "./hunkNav";
import type { HunkCursor } from "./types";

const counts = [2, 1, 3];
const keys = { key: "", code: "", altKey: false, ctrlKey: false, metaKey: false, shiftKey: false };

function walk(step: (c: HunkCursor | null) => HunkCursor | null, from: HunkCursor | null, n: number): HunkCursor[] {
  const out: HunkCursor[] = [];
  let cur = from;
  for (let i = 0; i < n; i += 1) {
    cur = step(cur);
    if (cur) out.push(cur);
  }
  return out;
}

test("hunks are the @@ sections of a file's diff", () => {
  const diff = "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -10,1 +10,2 @@\n x\n+y\n";
  expect(countHunks(numberedDiffLines(diff))).toBe(2);
  expect(countHunks(numberedDiffLines("Binary files a/x and b/x differ"))).toBe(0);
});

test("the flat list runs through files in tree order", () => {
  const list = buildCursors(counts);
  expect(list.map((c) => [c.fileIndex, c.hunkIndex, c.position, c.total])).toEqual([
    [0, 0, 1, 6], [0, 1, 2, 6], [1, 0, 3, 6], [2, 0, 4, 6], [2, 1, 5, 6], [2, 2, 6, 6],
  ]);
});

test("next walks 1 to 6 across file boundaries and stays on the last, showing 6 of 6", () => {
  const first = firstCursor(counts);
  expect(cursorLabel(first)).toBe("1 of 6");
  const path = walk((c) => nextCursor(counts, c), first, 5);
  expect(path.map((c) => c.position)).toEqual([2, 3, 4, 5, 6]);
  expect(path[2]).toMatchObject({ fileIndex: 2, hunkIndex: 0 });
  const stay = nextCursor(counts, path[4]!);
  expect(stay?.position).toBe(6);
  expect(cursorLabel(stay)).toBe("6 of 6");
});

test("previous walks 6 back to 1 and stays on the first", () => {
  const last = buildCursors(counts)[5]!;
  const path = walk((c) => previousCursor(counts, c), last, 5);
  expect(path.map((c) => c.position)).toEqual([5, 4, 3, 2, 1]);
  expect(previousCursor(counts, path[4]!)?.position).toBe(1);
});

test("without a cursor next is change 1 and previous the last; with no hunks both are null", () => {
  expect(nextCursor(counts, null)?.position).toBe(1);
  expect(previousCursor(counts, null)?.position).toBe(6);
  expect(nextCursor([0, 0], null)).toBeNull();
  expect(firstCursor([])).toBeNull();
  expect(cursorLabel(null)).toBe("");
});

test("files without hunks are skipped", () => {
  const c = [0, 2, 0, 1];
  expect(nextCursor(c, buildCursors(c)[1]!)).toMatchObject({ fileIndex: 3, hunkIndex: 0, position: 3 });
});

test("a base switch resets to change 1 of the new list", () => {
  expect(firstCursor([4, 1])).toMatchObject({ fileIndex: 0, hunkIndex: 0, position: 1, total: 5 });
});

test("a stale cursor is clamped into the new list", () => {
  const stale: HunkCursor = { fileIndex: 9, hunkIndex: 0, total: 20, position: 20 };
  expect(nextCursor(counts, stale)?.position).toBe(6);
});

test("F7 and Alt+Cmd+Down step forward; Shift+F7 and Alt+Cmd+Up step back; other chords are not hunk keys", () => {
  expect(hunkKeyStep({ ...keys, key: "F7", code: "F7" })).toBe("next");
  expect(hunkKeyStep({ ...keys, key: "F7", code: "F7", shiftKey: true })).toBe("previous");
  expect(hunkKeyStep({ ...keys, key: "ArrowDown", code: "ArrowDown", altKey: true, metaKey: true })).toBe("next");
  expect(hunkKeyStep({ ...keys, key: "ArrowUp", code: "ArrowUp", altKey: true, metaKey: true })).toBe("previous");
  expect(hunkKeyStep({ ...keys, key: "ArrowDown", code: "ArrowDown" })).toBeNull();
  expect(hunkKeyStep({ ...keys, key: "ArrowDown", code: "ArrowDown", metaKey: true })).toBeNull();
  expect(hunkKeyStep({ ...keys, key: "F7", code: "F7", metaKey: true })).toBeNull();
  expect(hunkKeyStep({ ...keys, key: "F8", code: "F8" })).toBeNull();
});
