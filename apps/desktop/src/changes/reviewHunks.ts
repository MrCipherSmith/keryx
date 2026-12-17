// How the review view steps through hunks across files (R3, AC7, AC14). Pure; the cursor arithmetic is `hunkNav.ts`.
//
// Hunk counts are loaded lazily: a file's count is known once its diff has been read (the open file's diff is
// always read). A file whose count is not known yet counts as one hunk for the position text and for the first
// step into it; when its diff arrives the true count replaces the guess, and an empty file is stepped over.

import { buildTree, type FileNode } from "../panels/fileTree";
import { buildCursors, nextCursor, previousCursor, type HunkStep } from "./hunkNav";
import type { CompareFile, HunkCursor } from "./types";

/** Hunk counts by path, for the files whose diff was read. */
export type KnownCounts = Readonly<Record<string, number>>;

/** The changed files in the order the tree shows them (folders first, then files, sorted by name). */
export function treeOrder(files: readonly Pick<CompareFile, "path">[]): string[] {
  const out: string[] = [];
  const walk = (nodes: readonly FileNode[]) => {
    for (const n of nodes) {
      if (n.dir) walk(n.children);
      else out.push(n.path);
    }
  };
  walk(buildTree(files.map((f) => f.path)));
  return out;
}

/** `counts[i]` for `paths[i]`: the known count, or 1 for a file not read yet. */
export function countsFor(paths: readonly string[], known: KnownCounts): number[] {
  return paths.map((p) => known[p] ?? 1);
}

/** True while some file's diff has not been read, so the total is a lower bound. */
export function hasUnknown(paths: readonly string[], known: KnownCounts): boolean {
  return paths.some((p) => known[p] === undefined);
}

/** Where the cursor stands: the hunk `cursor` (1-based) of the selected file. Null when the file has no hunk. */
export function locateCursor(paths: readonly string[], known: KnownCounts, selected: string | null, cursor: number): HunkCursor | null {
  if (!selected) return null;
  const fileIndex = paths.indexOf(selected);
  if (fileIndex < 0) return null;
  const counts = countsFor(paths, known);
  const count = counts[fileIndex] ?? 0;
  if (count <= 0) return null;
  const hunkIndex = Math.min(Math.max(cursor, 1), count) - 1;
  return buildCursors(counts).find((c) => c.fileIndex === fileIndex && c.hunkIndex === hunkIndex) ?? null;
}

/** "k of n", or "k of n+" while the total is only a lower bound; empty when there is no hunk. */
export function positionText(cur: HunkCursor | null, unknown: boolean): string {
  return cur ? `${cur.position} of ${cur.total}${unknown ? "+" : ""}` : "";
}

export interface StepTarget {
  path: string;
  /** The 1-based hunk to land on; null when the file's count is unknown: first for "next", last for "previous". */
  cursor: number | null;
}

/**
 * Where a step goes, or null at the first or last hunk. An open file with no hunk (or a failed read) steps to the
 * nearest hunk of the files after (or before) it.
 */
export function stepTarget(paths: readonly string[], known: KnownCounts, selected: string | null, cursor: number, step: HunkStep): StepTarget | null {
  const counts = countsFor(paths, known);
  const list = buildCursors(counts);
  if (list.length === 0) return null;
  const fileIndex = selected ? paths.indexOf(selected) : -1;
  const cur = locateCursor(paths, known, selected, cursor);
  let next: HunkCursor | null;
  if (cur) next = step === "next" ? nextCursor(counts, cur) : previousCursor(counts, cur);
  else if (fileIndex < 0) next = step === "next" ? list[0] ?? null : list[list.length - 1] ?? null;
  else if (step === "next") next = list.find((c) => c.fileIndex > fileIndex) ?? null;
  else next = [...list].reverse().find((c) => c.fileIndex < fileIndex) ?? null;
  if (!next) return null;
  // At either end of the list the step stays on the same hunk: nothing to do.
  if (cur && next.fileIndex === cur.fileIndex && next.hunkIndex === cur.hunkIndex) return null;
  const path = paths[next.fileIndex];
  if (path === undefined) return null;
  return { path, cursor: path === selected || known[path] !== undefined ? next.hunkIndex + 1 : null };
}
