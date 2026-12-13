import { describe, expect, test } from "bun:test";
import type { IssueSummary } from "../../../../src/integrations/issues-contract";
import type { Row } from "../issues/model";
import type { ReviewBoardSnapshot, ReviewCard } from "../review/types";
import { issueSectionList, issueSections, pullSectionList, pullSections, subjectCard, subjectRow, toggleSection } from "./sections";

const pr = (number: number, fields: Partial<ReviewCard> = {}): ReviewCard => ({
  number, title: `PR ${number}`, state: "open", draft: false, url: `https://github.com/org/repo/pull/${number}`,
  author: "lee", assignees: [], reviewers: [], ci: "passed", decision: "REVIEW_REQUIRED",
  updatedAt: "2026-11-10T01:00:00Z", headSha: "b", baseSha: "a", ...fields,
});
const numbers = (cards: readonly ReviewCard[]) => cards.map(card => card.number);

const issue = (number: number, assignees: string[] = [], repo = "sample"): Row => ({
  issue: {
    ref: { host: "github.com", nodeId: `I_${number}`, repositoryId: "R_a", owner: "org", repo, number, url: `https://github.com/org/${repo}/issues/${number}` },
    title: `Issue ${number}`, state: "open", author: "sam", assignees, labels: [], createdAt: "2026-11-01", updatedAt: "2026-11-02",
  } satisfies IssueSummary,
});
const issueNumbers = (rows: readonly Row[]) => rows.map(row => row.issue.ref.number);

describe("Pull requests sections (spec §7.6)", () => {
  test("a PR lands in exactly one section, by GitHub fields only, in the snapshot's order", () => {
    const cards = [
      pr(1, { author: "ann" }),                                     // yours
      pr(2, { reviewers: ["ann"] }),                                // waiting: review requested from the viewer
      pr(3),                                                        // others
      pr(4, { author: "ann", decision: "CHANGES_REQUESTED" }),      // waiting: the viewer's own PR with changes requested
      pr(5, { author: "ann", localReview: { active: true, ready: false } }), // yours: a Keryx review never moves a PR
      pr(6, { reviewers: ["org/team"] }),                           // others: team requests are not the viewer
    ];
    const sections = pullSections(cards, "ann");
    expect(numbers(sections.waiting)).toEqual([2, 4]);
    expect(numbers(sections.yours)).toEqual([1, 5]);
    expect(numbers(sections.others)).toEqual([3, 6]);
    const all = [...sections.waiting, ...sections.yours, ...sections.others];
    expect(all).toHaveLength(cards.length);
    expect(new Set(numbers(all)).size).toBe(cards.length);
  });

  test("an unread reply does not move a PR into Waiting on you", () => {
    const replied = pr(7, { addressedReplyIds: ["reply-1"] });
    const own = pr(8, { author: "ann", addressedReplyIds: ["reply-2"] });
    const sections = pullSections([replied, own], "ann");
    expect(sections.waiting).toEqual([]);
    expect(numbers(sections.others)).toEqual([7]);
    expect(numbers(sections.yours)).toEqual([8]);
  });

  test("the first matching section wins: the viewer's own PR that also requests their review is waiting, not yours", () => {
    const both = pr(9, { author: "ann", reviewers: ["ann"] });
    expect(numbers(pullSections([both], "ann").waiting)).toEqual([9]);
    expect(pullSections([both], "ann").yours).toEqual([]);
  });

  test("logins compare without case", () => {
    const sections = pullSections([pr(1, { author: "Ann" }), pr(2, { reviewers: ["ANN"] }), pr(3, { author: "ANN", decision: "CHANGES_REQUESTED" })], "ann");
    expect(numbers(sections.waiting)).toEqual([2, 3]);
    expect(numbers(sections.yours)).toEqual([1]);
  });

  test("a closed or merged PR is never waiting on the viewer", () => {
    const sections = pullSections([pr(1, { state: "merged", reviewers: ["ann"] }), pr(2, { state: "closed", author: "ann", decision: "CHANGES_REQUESTED" })], "ann");
    expect(sections.waiting).toEqual([]);
    expect(numbers(sections.others)).toEqual([1]);
    expect(numbers(sections.yours)).toEqual([2]);
  });

  test("with no viewer every PR is in Others", () => {
    expect(numbers(pullSections([pr(1, { author: "" }), pr(2, { reviewers: [""] })], "").others)).toEqual([1, 2]);
  });

  test("the drawn list leaves empty sections out and keeps the section order and ids", () => {
    expect(pullSectionList([pr(3), pr(1, { author: "ann" })], "ann").map(section => [section.id, section.label, numbers(section.items)]))
      .toEqual([["pulls:yours", "Yours", [1]], ["pulls:others", "Others", [3]]]);
    expect(pullSectionList([pr(2, { reviewers: ["ann"] })], "ann").map(section => section.id)).toEqual(["pulls:waiting"]);
    expect(pullSectionList([], "ann")).toEqual([]);
  });
});

describe("Issues sections (spec §7.6)", () => {
  test("assigned to the viewer (logins without case), then the rest, in the snapshot's order", () => {
    const rows = [issue(1, ["lee"]), issue(2, ["Ann"]), issue(3), issue(4, ["lee", "ANN"])];
    const sections = issueSections(rows, "ann");
    expect(issueNumbers(sections.assigned)).toEqual([2, 4]);
    expect(issueNumbers(sections.others)).toEqual([1, 3]);
  });

  test("the drawn list leaves empty sections out", () => {
    expect(issueSectionList([issue(1)], "ann").map(section => [section.id, section.label])).toEqual([["issues:others", "Others"]]);
    expect(issueSectionList([issue(1, ["ann"])], "ann").map(section => section.id)).toEqual(["issues:assigned"]);
    expect(issueSectionList([], "ann")).toEqual([]);
  });
});

describe("the pinned This session row (D12)", () => {
  const snapshot: ReviewBoardSnapshot = {
    version: 1, repo: "Org/Repo", repositories: ["Org/Repo"], repositoryId: "repo1", viewer: "ann", fetchedAt: "2026-11-10T01:00:00Z",
    cards: [pr(1), pr(2)], warnings: [],
  };

  test("a PR subject finds its card by repository without case and number", () => {
    expect(subjectCard(snapshot, { kind: "pr", repo: "org/repo", number: 2, url: "" })?.number).toBe(2);
    expect(subjectCard(snapshot, { kind: "pr", repo: "org/other", number: 2, url: "" })).toBeNull();
    expect(subjectCard(snapshot, { kind: "pr", repo: "org/repo", number: 9, url: "" })).toBeNull();
    expect(subjectCard(snapshot, { kind: "issue", repo: "org/repo", number: 2, url: "" })).toBeNull();
    expect(subjectCard(snapshot, null)).toBeNull();
    expect(subjectCard(null, { kind: "pr", repo: "org/repo", number: 2, url: "" })).toBeNull();
  });

  test("an issue subject finds its row by repository without case and number", () => {
    // The other repository's #2 comes first: only the repository comparison skips it.
    const rows = [issue(2, [], "other"), issue(1), issue(2)];
    expect(subjectRow(rows, { kind: "issue", repo: "ORG/sample", number: 2, url: "" })).toBe(rows[2]!);
    expect(subjectRow(rows, { kind: "issue", repo: "org/OTHER", number: 2, url: "" })).toBe(rows[0]!);
    expect(subjectRow(rows, { kind: "pr", repo: "org/sample", number: 2, url: "" })).toBeNull();
    expect(subjectRow(rows, undefined)).toBeNull();
  });
});

test("toggleSection folds and unfolds one section id and leaves the others", () => {
  expect(toggleSection(["pulls:others", "issues:others"], "pulls:yours")).toEqual(["pulls:others", "issues:others", "pulls:yours"]);
  expect(toggleSection(["pulls:others", "issues:others"], "pulls:others")).toEqual(["issues:others"]);
});
