// Hunk navigation (R3, spec §5.1): one flat list of hunks across the changed files in tree order. No DOM.
//
// A hunk is a git hunk: one `@@ -a,b +c,d @@` section of a file's unified diff, i.e. a `kind: "hunk"` line of
// `numberedDiffLines`. Runs of add/del lines inside one section are not split further, so "next change" lands
// on what the reader sees as one block under one header. Binary or unchanged files have no header and no hunks.
import type { DiffLineKind } from "../components/unifiedDiff";
import type { HunkCursor } from "./types";

/** Hunks of one file's diff: its `@@` header lines. */
export function countHunks(lines: readonly { kind: DiffLineKind }[]): number {
  let n = 0;
  for (const l of lines) if (l.kind === "hunk") n += 1;
  return n;
}

/** Every hunk as a cursor, in tree order; `counts[i]` is the hunk count of file `i`. */
export function buildCursors(counts: readonly number[]): HunkCursor[] {
  const total = counts.reduce((a, c) => a + Math.max(0, c), 0);
  const out: HunkCursor[] = [];
  counts.forEach((count, fileIndex) => {
    for (let hunkIndex = 0; hunkIndex < count; hunkIndex += 1) out.push({ fileIndex, hunkIndex, total, position: out.length + 1 });
  });
  return out;
}

/** Change 1, or null when nothing changed. Also the reset on a base switch. */
export function firstCursor(counts: readonly number[]): HunkCursor | null {
  return buildCursors(counts)[0] ?? null;
}

/** Where the cursor stands in the list: matched by file and hunk index; a stale one is clamped into range. */
function indexOf(list: readonly HunkCursor[], cur: HunkCursor): number {
  const hit = list.findIndex((c) => c.fileIndex === cur.fileIndex && c.hunkIndex === cur.hunkIndex);
  if (hit >= 0) return hit;
  return Math.min(Math.max(cur.position - 1, 0), list.length - 1);
}

/** The next hunk, crossing file boundaries; on the last one it stays there. From no cursor it is change 1. */
export function nextCursor(counts: readonly number[], cur: HunkCursor | null): HunkCursor | null {
  const list = buildCursors(counts);
  if (!list.length) return null;
  if (!cur) return list[0]!;
  return list[Math.min(indexOf(list, cur) + 1, list.length - 1)]!;
}

/** The previous hunk, crossing file boundaries; on the first one it stays there. From no cursor it is the last. */
export function previousCursor(counts: readonly number[], cur: HunkCursor | null): HunkCursor | null {
  const list = buildCursors(counts);
  if (!list.length) return null;
  if (!cur) return list[list.length - 1]!;
  return list[Math.max(indexOf(list, cur) - 1, 0)]!;
}

/** "k of n", shown beside the navigation keys. */
export function cursorLabel(cur: HunkCursor | null): string {
  return cur ? `${cur.position} of ${cur.total}` : "";
}

export type HunkStep = "next" | "previous";

type KeyLike = Pick<KeyboardEvent, "key" | "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">;

/** F7 / Shift+F7 and Alt+Cmd+Down / Alt+Cmd+Up; anything else (or extra modifiers) is not a hunk key. */
export function hunkKeyStep(e: KeyLike): HunkStep | null {
  if (e.key === "F7" || e.code === "F7") {
    if (e.altKey || e.ctrlKey || e.metaKey) return null;
    return e.shiftKey ? "previous" : "next";
  }
  if (e.altKey && e.metaKey && !e.ctrlKey && !e.shiftKey) {
    if (e.key === "ArrowDown" || e.code === "ArrowDown") return "next";
    if (e.key === "ArrowUp" || e.code === "ArrowUp") return "previous";
  }
  return null;
}
