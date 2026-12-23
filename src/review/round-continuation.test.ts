// Flow 566: the round-continuation rules (R1-R4, D-C1, D-C2) that catch-up, advance, the watcher and Desktop share.
import { describe, expect, test } from "bun:test";
import type { DeskReviewOptions } from "./desk-run-options";
import type { DeskRun } from "./desk-run-types";
import type { ReviewRecord, ReviewRound } from "./review-state";
import { authorResponded, nextStep, roundOptions, roundStatus, statusOptions, type RoundClosure } from "./round-continuation";

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), D = "d".repeat(40);
const reviewed = (head: string) => ({ reviewed: { baseSha: A, headSha: head }, verdict: null, coverage: "complete" as const, findingsKnown: true, findings: { blocker: 0, major: 0, minor: 0, info: 0 }, report: "" });
const run = (id: string, round: number, pass: number, head: string, extra: Partial<DeskRun> = {}): DeskRun => ({
  id, source: "manual", scope: "pr", baseSha: A, headSha: head, state: "completed", phase: "Done", reason: "",
  createdAt: `2026-12-2${round}T0${pass}:00:00Z`, startedAt: null, finishedAt: null, result: reviewed(head), reviewId: "rev", round, pass, ...extra,
} as DeskRun);
const open = (headSha: string) => ({ state: "OPEN", baseSha: A, headSha });
const PUBLISHED_AT = "2026-12-22T10:00:00.000Z";

describe("roundStatus", () => {
  test("the latest round's last pass stands for the round; earlier rounds and imported or withdrawn attempts do not", () => {
    const runs = [
      run("r1", 1, 1, B, { publication: "published", publicationAt: "2026-12-20T00:00:00.000Z" }),
      run("p1", 2, 1, C), run("p2", 2, 2, D, { state: "running", result: null }),
      run("imported", 3, 1, D, { source: "existing" }), run("gone", 4, 1, D, { decision: { action: "archive", reason: "x", at: "t" } }),
    ];
    const status = roundStatus(runs)!;
    expect(status).toMatchObject({ source: "store", round: 2, passes: 2, lastPass: { pass: 2, headSha: D, inProgress: true }, closed: null });
    expect(status.lastPass.attempt?.id).toBe("p2");
    expect(roundStatus([])).toBeUndefined();
  });

  test("a skip closes the round like a publication (D-C1), at the time the skip was recorded", () => {
    const status = roundStatus([run("p1", 1, 1, B, { publication: "skipped", publicationAt: PUBLISHED_AT })])!;
    expect(status.closed).toEqual({ kind: "skipped", at: PUBLISHED_AT, headSha: B });
  });

  test("a session round's publication in review.json closes it, matched by the last pass's head", () => {
    const records = [record([{ number: 1, headSha: B }], [{ round: 1, headSha: B, verdict: "approve", at: PUBLISHED_AT }])];
    expect(roundStatus([run("s1", 1, 1, B, { source: "session" })], records)?.closed).toEqual({ kind: "published", at: PUBLISHED_AT, headSha: B, verdict: "approve" });
    // Read from review.json alone when the store has no attempt of the pull request.
    expect(roundStatus([], records)).toMatchObject({ source: "review", round: 1, passes: 1, closed: { kind: "published", headSha: B } });
  });
});

describe("D-C1: a session round's skip recorded in review.json", () => {
  test("closes the round, from the store's session attempt and from review.json alone", () => {
    const records = [{ ...record([{ number: 1, headSha: B }], []), skips: [{ round: 1, headSha: B, at: PUBLISHED_AT }] }];
    const closed: RoundClosure = { kind: "skipped", at: PUBLISHED_AT, headSha: B };
    expect(roundStatus([run("s1", 1, 1, B, { source: "session" })], records)?.closed).toEqual(closed);
    const only = roundStatus([], records)!;
    expect(only).toMatchObject({ source: "review", round: 1, closed });
    expect(nextStep(only, open(B))).toBe("awaiting-author");
    expect(nextStep(only, open(C))).toBe("new-round");
    expect(nextStep(only, open(B), [{ kind: "review_requested", at: "2026-12-22T11:00:00.000Z" }])).toBe("new-round");
  });

  test("the later of a publication and a skip of the round is its closure", () => {
    const records = [{ ...record([{ number: 1, headSha: B }], [{ round: 1, headSha: B, verdict: "comment", at: "2026-12-22T09:00:00.000Z" }]),
      skips: [{ round: 1, headSha: B, at: PUBLISHED_AT }] }];
    expect(roundStatus([], records)?.closed).toEqual({ kind: "skipped", at: PUBLISHED_AT, headSha: B });
  });
});

describe("nextStep (AC5, AC6)", () => {
  test("unpublished: a new head is a catch-up; the same head is current, even after a base-only move (R2)", () => {
    const status = roundStatus([run("p1", 1, 1, B)])!;
    expect(nextStep(status, open(C))).toBe("catch-up");
    expect(nextStep(status, open(B))).toBe("current");
    expect(nextStep(status, { state: "OPEN", baseSha: D, headSha: B })).toBe("current");
  });

  test("a closed or merged pull request opens nothing", () => {
    const status = roundStatus([run("p1", 1, 1, B)])!;
    for (const state of ["CLOSED", "MERGED"]) expect(nextStep(status, { state, baseSha: A, headSha: C })).toBe("pr-closed");
  });

  for (const verdict of ["request-changes", "comment", "approve"] as const) {
    test(`R4 is the same after a ${verdict} publication: awaiting the author until a new head or a new review request`, () => {
      const status = roundStatus([run("p1", 1, 1, B, { publication: "published", publicationAt: PUBLISHED_AT })],
        [record([{ number: 1, headSha: B }], [{ round: 1, headSha: B, verdict, at: PUBLISHED_AT }])])!;
      expect(status.closed?.kind).toBe("published");
      expect(nextStep(status, open(B))).toBe("awaiting-author");
      expect(nextStep(status, open(C))).toBe("new-round");
      expect(nextStep(status, open(B), [{ kind: "review_requested", at: "2026-12-22T11:00:00.000Z" }])).toBe("new-round");
      // A review request from before the publication is no answer to it.
      expect(nextStep(status, open(B), [{ kind: "review_requested", at: "2026-12-22T09:00:00.000Z" }])).toBe("awaiting-author");
    });
  }

  test("D-C1: a skipped round waits for the author like a published one", () => {
    const status = roundStatus([run("p1", 1, 1, B, { publication: "skipped", publicationAt: PUBLISHED_AT })])!;
    expect(nextStep(status, open(B))).toBe("awaiting-author");
    expect(nextStep(status, open(C))).toBe("new-round");
  });

  test("D-C2: an author's discussion comment without a new head or review request does not open a new round", () => {
    const closed: RoundClosure = { kind: "published", at: PUBLISHED_AT, headSha: B };
    expect(authorResponded(closed, { headSha: B }, [{ kind: "comment", at: "2026-12-22T12:00:00.000Z" }])).toBe(false);
    // A head the watcher saw pushed before the publication (published as-is for the older head) is no answer either.
    expect(authorResponded(closed, { headSha: C }, [{ kind: "push", headSha: C, at: "2026-12-22T09:00:00.000Z" }])).toBe(false);
    expect(authorResponded(closed, { headSha: C }, [{ kind: "push", headSha: C, at: "2026-12-22T11:00:00.000Z" }])).toBe(true);
  });
});

describe("roundOptions (R6)", () => {
  const settings = { mode: "auto", adaptive: true, autoPublish: true, modelPools: { strong: [{ provider: "anthropic", model: "opus" }], middle: [], light: [{ provider: "openai", model: "mini" }] } } satisfies DeskReviewOptions;
  test("the attempt's options, else the round's settings key; never automatic publication", () => {
    expect(roundOptions({ options: { ...settings, modelPools: { ...settings.modelPools } } }, null)).toEqual({ mode: "auto", adaptive: true, modelPools: settings.modelPools });
    expect(roundOptions(undefined, JSON.stringify(settings))).toEqual({ mode: "auto", adaptive: true, modelPools: settings.modelPools });
    expect(roundOptions({}, "a historical label")).toBeUndefined();
    const status = roundStatus([run("s1", 1, 1, B, { source: "session" })], [record([{ number: 1, headSha: B, settingsKey: JSON.stringify(settings) }], [])])!;
    expect(statusOptions(status)).toEqual({ mode: "auto", adaptive: true, modelPools: settings.modelPools });
  });
});

function record(rounds: { number: number; headSha: string; settingsKey?: string }[], publications: ReviewRecord["publications"]): ReviewRecord {
  return {
    schema: "keryx.review", version: 1, id: "org-repo-7-me", pr: { repo: "org/repo", number: 7, url: "https://github.com/org/repo/pull/7" },
    viewer: "me", state: "reviewing", onHeadMove: "ask", source: "session", createdAt: "2026-12-20T00:00:00.000Z", updatedAt: "2026-12-20T00:00:00.000Z",
    rounds: rounds.map((round): ReviewRound => ({
      number: round.number, baseSha: A, headSha: round.headSha, settingsKey: round.settingsKey ?? null, state: "ready", previousRound: null, package: null,
      sessionId: "7e3d06ec-76b0-4a08-8110-188a51944032", sessions: [], plan: null, reviewers: [], usage: { tokens: 0, costUsd: null }, findings: null, verdict: null,
      openedAt: `2026-12-2${round.number}T00:00:00.000Z`, updatedAt: "2026-12-20T00:00:00.000Z",
    })),
    publications,
  };
}
