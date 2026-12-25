// A round with many findings must still fit GitHub's review body: the report shortens itself in steps instead of
// leaving publication refused (a 79-finding post-merge review on 2026-12-22 could not be published at all).
import { describe, expect, test } from "bun:test";
import { REPORT_COMPACTIONS, deskReportRecommendation, onlyMinorsOpen, renderDeskFinding, renderDeskReviewReport, type DeskReportFinding, type ReportCompaction } from "./desk-review-report";

const long = (label: string) => `${label} `.repeat(120).trim();
const finding = (id: string, severity: DeskReportFinding["severity"], over: Partial<DeskReportFinding> = {}): DeskReportFinding => ({
  id, severity, problem: `Problem of ${id}`, file: "src/a.ts", line: 3, locationClass: "in-diff",
  evidence: long(`evidence-${id}`), impact: `impact-${id}`, suggested_fix: `fix-${id}`, ...over,
});

const findings = [
  finding("MAJ-1", "major"),
  finding("MIN-1", "minor"),
  finding("MIN-2", "minor"),
  finding("PRE-1", "major", { locationClass: "pre-existing" }),
];

const render = (compaction: ReportCompaction) => renderDeskReviewReport({
  repo: "o/r", head: "b".repeat(40), base: "a".repeat(40), round: 1, verdict: "comment", findings,
  evidenceLevel: "static only", howRun: "Review orchestrator · Auto.", compaction,
});

describe("renderDeskReviewReport compaction", () => {
  test("level 0 is the full report and says nothing about shortening", () => {
    const body = render(0);
    expect(body).toContain("Evidence: evidence-MIN-1");
    expect(body).toContain("Evidence: evidence-MAJ-1");
    expect(body).not.toContain("Shortened to fit");
  });

  test("level 1 keeps minor and pre-existing claims only, and major details", () => {
    const body = render(1);
    expect(body).toContain("MIN-1. Problem of MIN-1");
    expect(body).not.toContain("evidence-MIN-1");
    expect(body).not.toContain("evidence-PRE-1");
    expect(body).toContain("Evidence: evidence-MAJ-1");
    expect(body).toContain("Shortened to fit GitHub's review size limit");
  });

  test("level 2 drops major evidence but keeps its impact and fix", () => {
    const body = render(2);
    expect(body).not.toContain("evidence-MAJ-1");
    expect(body).toContain("Impact: impact-MAJ-1");
    expect(body).toContain("Fix: fix-MAJ-1");
  });

  test("level 3 counts minor findings instead of listing them", () => {
    const body = render(3);
    expect(body).toContain("2 minor finding(s) are not listed here.");
    expect(body).not.toContain("MIN-1");
    expect(body).toContain("MAJ-1. Problem of MAJ-1");
  });

  test("level 3 says that pre-existing and scope findings show their claim only", () => {
    expect(render(3)).toContain("pre-existing and scope findings show their claim only");
  });

  test("every level is shorter than the one before", () => {
    const lengths = REPORT_COMPACTIONS.map(level => render(level).length);
    for (let index = 1; index < lengths.length; index++) expect(lengths[index]!).toBeLessThan(lengths[index - 1]!);
  });
});

describe("deskReportRecommendation", () => {
  const minor = finding("MIN-1", "minor");
  const question = finding("Q-1", "info", { question: true });

  test("an open minor in the changed code is a comment, not an approval", () => {
    expect(deskReportRecommendation(true, [minor])).toBe("comment");
    expect(deskReportRecommendation(true, [minor, question])).toBe("comment");
    expect(onlyMinorsOpen(true, [minor])).toBe(true);
  });

  test("a major outranks the minors", () => {
    expect(deskReportRecommendation(true, [finding("MAJ-1", "major"), minor])).toBe("changes");
    expect(onlyMinorsOpen(true, [finding("MAJ-1", "major"), minor])).toBe(false);
  });

  test("without an open minor in the changed code a complete review approves", () => {
    expect(deskReportRecommendation(true, [])).toBe("approve");
    expect(deskReportRecommendation(true, [question])).toBe("suggestions");
    expect(deskReportRecommendation(true, [finding("PRE-1", "minor", { locationClass: "pre-existing" })])).toBe("approve");
  });

  test("an incomplete review is a comment for its coverage, not for its minors", () => {
    expect(deskReportRecommendation(false, [minor])).toBe("comment");
    expect(onlyMinorsOpen(false, [minor])).toBe(false);
  });

  test("the report says how to close the minors only when they are all that is left", () => {
    const report = (minorsOnly: boolean) => renderDeskReviewReport({
      repo: "o/r", head: "b".repeat(40), base: "a".repeat(40), round: 1, verdict: "comment", findings: [minor],
      evidenceLevel: "static only", howRun: "Review orchestrator · Auto.", minorsOnly,
    });
    expect(report(true)).toStartWith("**No blockers — 1 Minor.** Before approval, close each minor:");
    expect(report(true)).not.toContain("merge-ready");
    expect(report(false)).toStartWith("**Review comments — 1 Minor.**\n");
  });
});

describe("renderDeskFinding with a code block in a detail", () => {
  const revision = { repo: "o/r", head: "b".repeat(40) };

  test("a detail that opens with a fence starts on its own line", () => {
    const body = renderDeskFinding(finding("MAJ-1", "major", { evidence: "```ts\nconst a = 1;\n```", suggested_fix: "~~~\nb\n~~~" }), revision);
    expect(body).toContain("Evidence:\n\n```ts\nconst a = 1;\n```");
    expect(body).toContain("Fix:\n\n~~~\nb\n~~~");
  });

  test("an unclosed fence is closed, and inline code stays on the label's line", () => {
    expect(renderDeskFinding(finding("MAJ-1", "major", { evidence: "```ts\nconst a = 1;" }), revision))
      .toContain("Evidence:\n\n```ts\nconst a = 1;\n```\n\nImpact:");
    expect(renderDeskFinding(finding("MAJ-1", "major", { evidence: "See:\n````\n```\nx" }), revision))
      .toContain("Evidence: See:\n````\n```\nx\n````\n\n");
    expect(renderDeskFinding(finding("MAJ-1", "major", { evidence: "```x``` is wrong" }), revision))
      .toContain("Evidence: ```x``` is wrong\n\n");
  });
});
