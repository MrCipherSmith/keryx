// A line comment made in the review view (AC8): an old-side comment on a "Branch" or "PR" base names the revision
// the line belongs to, because the old side is then neither the working copy nor HEAD; a new-side comment on a "PR"
// base names the pull request head.

import type { LineComment } from "../session/lineComments";
import type { BaseRef } from "./types";

/** The short revision id a comment on `side` carries; undefined when the side is the working copy or HEAD. */
export function commentRev(base: BaseRef | null, side: "new" | "old"): string | undefined {
  if (!base) return undefined;
  if (side === "old") return base.kind === "branch" || base.kind === "pr" ? base.fromRev.slice(0, 7) : undefined;
  // The new side of a pull request is its head, not the working copy.
  return base.kind === "pr" ? base.toRev.slice(0, 7) : undefined;
}

export function buildReviewComment(
  base: BaseRef | null,
  c: { path: string; startLine: number; endLine: number; side: "new" | "old"; text: string },
): LineComment {
  const rev = commentRev(base, c.side);
  return rev === undefined ? { ...c } : { ...c, rev };
}
