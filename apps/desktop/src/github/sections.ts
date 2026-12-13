// The GitHub group's list sections (spec §7.6): GitHub fields only, so a review, Flow or session event never moves a row.

import type { SessionSubject } from "../acp/types";
import { repoName, type Row } from "../issues/model";
import type { GitHubSection } from "../lib/prefs";
import { needsViewerAttention } from "../review/model";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";

export interface PullSections {
  /** An open PR requesting the viewer's review, or the viewer's own PR with changes requested. */
  waiting: ReviewCard[];
  /** The viewer's own PRs that are not waiting on them. */
  yours: ReviewCard[];
  others: ReviewCard[];
}

export interface IssueSections {
  /** Issues assigned to the viewer. */
  assigned: Row[];
  others: Row[];
}

/** A section as drawn: its `githubCollapsedSections` id, its heading and its rows in the snapshot's order. */
export interface ListSection<T> {
  id: GitHubSection;
  label: string;
  items: readonly T[];
}

/** Logins and repository names compare without case, as GitHub compares them. */
const sameName = (a: string, b: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * The Pull requests sections. Each card lands in the first section it matches, in the snapshot's order. "Waiting on you"
 * is `needsViewerAttention` without unread replies (D8): an unread reply marks the row and lights the indicator, but never
 * moves the PR. Logins compare without case.
 */
export function pullSections(cards: readonly ReviewCard[], viewer: string): PullSections {
  const sections: PullSections = { waiting: [], yours: [], others: [] };
  for (const card of cards) {
    if (viewer && needsViewerAttention(card, viewer, 0)) sections.waiting.push(card);
    else if (sameName(card.author, viewer)) sections.yours.push(card);
    else sections.others.push(card);
  }
  return sections;
}

/** The Issues sections: assigned to the viewer (logins without case), then the rest, each in the snapshot's order. */
export function issueSections(rows: readonly Row[], viewerLogin: string): IssueSections {
  const sections: IssueSections = { assigned: [], others: [] };
  for (const row of rows) {
    if (row.issue.assignees.some(assignee => sameName(assignee, viewerLogin))) sections.assigned.push(row);
    else sections.others.push(row);
  }
  return sections;
}

/** The Pull requests sections to draw, in order, empty ones left out. */
export function pullSectionList(cards: readonly ReviewCard[], viewer: string): ListSection<ReviewCard>[] {
  const { waiting, yours, others } = pullSections(cards, viewer);
  return nonEmpty([
    { id: "pulls:waiting", label: "Waiting on you", items: waiting },
    { id: "pulls:yours", label: "Yours", items: yours },
    { id: "pulls:others", label: "Others", items: others },
  ]);
}

/** The Issues sections to draw, in order, empty ones left out. */
export function issueSectionList(rows: readonly Row[], viewerLogin: string): ListSection<Row>[] {
  const { assigned, others } = issueSections(rows, viewerLogin);
  return nonEmpty([
    { id: "issues:assigned", label: "Assigned to you", items: assigned },
    { id: "issues:others", label: "Others", items: others },
  ]);
}

function nonEmpty<T>(sections: ListSection<T>[]): ListSection<T>[] {
  return sections.filter(section => section.items.length > 0);
}

/** `collapsed` with `id` folded or unfolded: the new `githubCollapsedSections`. */
export function toggleSection(collapsed: readonly string[], id: GitHubSection): string[] {
  return collapsed.includes(id) ? collapsed.filter(section => section !== id) : [...collapsed, id];
}

/** The card of the shown session's subject when it is a PR of the snapshot's repository (D12's "This session" row). */
export function subjectCard(snapshot: ReviewBoardSnapshot | null, subject: SessionSubject | null | undefined): ReviewCard | null {
  if (!snapshot || subject?.kind !== "pr" || !sameName(subject.repo, snapshot.repo)) return null;
  return snapshot.cards.find(card => card.number === subject.number) ?? null;
}

/** The row of the shown session's subject when it is an issue among `rows` (repository without case, number). */
export function subjectRow(rows: readonly Row[], subject: SessionSubject | null | undefined): Row | null {
  if (subject?.kind !== "issue") return null;
  return rows.find(row => row.issue.ref.number === subject.number && sameName(repoName(row.issue), subject.repo)) ?? null;
}
