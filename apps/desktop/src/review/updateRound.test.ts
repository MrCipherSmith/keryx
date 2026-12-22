import { describe, expect, test } from "bun:test";
import type { DeskRun } from "../../../../src/review/desk-run-types";
import { catchUpPlan, updateRoundTurn } from "./updateRound";

const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), D = "d".repeat(40);
const key = { repo: "org/project", repositoryId: "RID", viewer: "me", number: 12 };
const run = (id: string, round: number, head: string, extra: Partial<DeskRun> = {}): DeskRun => ({
  id, source: "manual", scope: "pr", baseSha: A, headSha: head, state: "completed", phase: "Done", reason: "",
  createdAt: `2026-11-2${round}T00:00:00Z`, startedAt: null, finishedAt: null, reviewId: "rev", round,
  result: { reviewed: { baseSha: A, headSha: head }, verdict: "comment", coverage: "complete", findings: { blocker: 0, major: 0, minor: 0, info: 0 } },
  ...extra,
} as DeskRun);
const moved = { baseSha: A, headSha: C };
const published = { publication: "published", publicationAt: "2026-11-21T12:00:00Z" } as const;

describe("New round (R4) as a session turn", () => {
  test("after publication and an author response: the round's settings without automatic publication, its review mode, reopened", () => {
    const options = { mode: "manual", autoPublish: true, flowId: "488" } as NonNullable<DeskRun["options"]>;
    expect(updateRoundTurn([run("r1", 1, B, { options, ...published })], "r1", moved))
      .toEqual({ options: { mode: "manual", flowId: "488" }, mode: "trust", reopen: true, reviewedHead: B });
    const auto = { mode: "auto" } as NonNullable<DeskRun["options"]>;
    expect(updateRoundTurn([run("r1", 1, B, { options: auto, ...published })], "r1", moved).mode).toBe("auto");
    expect(updateRoundTurn([run("r1", 1, B, published)], "r1", moved)).toEqual({ mode: "trust", reopen: true, reviewedHead: B });
  });

  test("a review re-request after publication on the same head opens the new round and carries its time; a new head needs none", () => {
    const at = "2026-11-22T00:00:00.000Z";
    const same = { baseSha: A, headSha: B };
    expect(updateRoundTurn([run("r1", 1, B, published)], "r1", same, at)).toMatchObject({ reviewedHead: B, requestedAt: at });
    // A request older than the publication is no answer.
    expect(() => updateRoundTurn([run("r1", 1, B, published)], "r1", same, "2026-11-20T00:00:00.000Z")).toThrow(/^awaiting-author: /);
    expect(updateRoundTurn([run("r1", 1, B, published)], "r1", moved, at).requestedAt).toBeUndefined();
  });

  test("refuses like keryx review advance: unpublished round, no author response, a later round, a withdrawn attempt", () => {
    // A new head before publication is a pass of the same round, never a new round.
    expect(() => updateRoundTurn([run("r1", 1, B)], "r1", moved)).toThrow(/^round-unpublished: .*keryx review catch-up/);
    expect(() => updateRoundTurn([run("r1", 1, C, published)], "r1", moved)).toThrow(/^awaiting-author: /);
    const later = run("s2", 2, C, { source: "session", state: "partial" });
    expect(() => updateRoundTurn([run("r1", 1, B, published), later], "r1", moved)).toThrow(/^pass-exists: A later round of this Review already exists/);
    const archived = run("r1", 1, B, { ...published, decision: { action: "archive", reason: "x", at: "t" } });
    expect(() => updateRoundTurn([archived], "r1", moved)).toThrow(/^stale: This attempt was archived/);
  });
});

describe("Catch up round (R1, R7)", () => {
  const options = { mode: "auto", adaptive: true, autoPublish: true, modelPools: { strong: [], middle: [], light: [] } } as NonNullable<DeskRun["options"]>;

  test("a session round is caught up by a continuation turn in its own session, as the next pass of the same round", () => {
    const session = run("s1", 1, B, { source: "session", sessionId: "session-1", options, prRound: 3 });
    const plan = catchUpPlan(key, [session], moved, "OPEN", "s1");
    expect(plan).toMatchObject({ round: 1, pass: 2, prRound: 3, from: { baseSha: A, headSha: B }, to: moved });
    // R6: the round's settings, never automatic publication.
    expect(plan.options).toEqual({ mode: "auto", adaptive: true, modelPools: { strong: [], middle: [], light: [] } });
    expect(plan.session?.id).toBe("session-1");
    expect(plan.session?.target).toEqual({ reviewId: "org-project-12-me", ...moved });
    const prompt = plan.session!.prompt;
    expect(prompt.split("\n")[0]).toBe(`Continue the Desktop review of https://github.com/org/project/pull/12 in this session (review org-project-12-me): catch round 3 up to ${C}.`);
    expect(prompt).toContain(`keryx review state round --review org-project-12-me --pass --base ${A} --head ${C}`);
    expect(prompt).toContain(`keryx review plan --target https://github.com/org/project/pull/12 --ref ${A} --head ${C} --pass`);
    expect(prompt).toContain(`keryx review catch-up --session --json --repo org/project --number 12 --base ${A} --head ${C}`);
    expect(prompt).toContain("pass 2 of the same round");
  });

  test("a round no session owns is caught up in the background with the round's settings", () => {
    const plan = catchUpPlan(key, [run("r1", 1, B, { options })], moved, "OPEN");
    expect(plan.session).toBeUndefined();
    expect(plan).toMatchObject({ round: 1, pass: 2, to: moved });
    expect(plan.options?.autoPublish).toBeUndefined();
  });

  test("a later pass is caught up from that pass, and the pass number keeps counting in the same round", () => {
    const runs = [run("p1", 1, B, { sessionId: "session-1", source: "session" }), run("p2", 1, C, { sessionId: "session-1", source: "session", pass: 2 })];
    const plan = catchUpPlan(key, runs, { baseSha: A, headSha: D }, "OPEN", "p2");
    expect(plan).toMatchObject({ round: 1, pass: 3, from: { headSha: C }, to: { headSha: D } });
    // The card of the earlier pass no longer follows the round's last pass.
    expect(() => catchUpPlan(key, runs, { baseSha: A, headSha: D }, "OPEN", "p1")).toThrow(/^pass-exists: /);
  });

  test("refuses like keryx review catch-up: base-only move, published or skipped round, closed pull request", () => {
    expect(() => catchUpPlan(key, [run("r1", 1, B)], { baseSha: D, headSha: B }, "OPEN")).toThrow(/^head-current: .*only the base moved/);
    expect(() => catchUpPlan(key, [run("r1", 1, B, published)], moved, "OPEN")).toThrow(/^round-published: /);
    expect(() => catchUpPlan(key, [run("r1", 1, B, { publication: "skipped" })], moved, "OPEN")).toThrow(/^round-published: /);
    expect(() => catchUpPlan(key, [run("r1", 1, B)], moved, "MERGED")).toThrow(/^pr-closed: /);
    expect(() => catchUpPlan(key, [], moved, "OPEN")).toThrow(/^no-review: /);
  });
});
