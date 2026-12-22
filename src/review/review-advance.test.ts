// Flow 521 T8 / flow 566 R4: `keryx review advance` opens the next round only after the round was published (or skipped)
// and the author answered it; Desktop's update shares its checks.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { DeskRun, DeskRunKey } from "./desk-run-types";
import { advanceReview, reviewedAttempt, updateRoundOptions } from "./review-advance";
import { runReviewAdvance } from "../commands/review-advance";
import { canContinueDeskRun, hasDeskWorker } from "./desk-run-types";
import type { ReviewRecord } from "./review-state";
import { RoundRefusal } from "./round-continuation";

const key: DeskRunKey = { repo: "org/repo", repositoryId: "R_1", viewer: "me", number: 7 };
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40);
const PUBLISHED_AT = "2026-12-22T10:00:00.000Z";
const run = (id: string, round: number, head: string, extra: Partial<DeskRun> = {}): DeskRun => ({
  id, source: "manual", scope: "pr", baseSha: A, headSha: head, state: "completed", phase: "Done", reason: "",
  createdAt: `2026-11-2${round}T00:00:00Z`, startedAt: null, finishedAt: null, result: null, reviewId: "rev", round, ...extra,
} as DeskRun);
const published = (extra: Partial<DeskRun> = {}): Partial<DeskRun> => ({ publication: "published", publicationAt: PUBLISHED_AT, ...extra });

function deps(runs: DeskRun[], pr = { state: "OPEN", baseRefOid: A, headRefOid: C }, records: ReviewRecord[] = []) {
  const starts: unknown[] = [];
  return {
    starts,
    deps: {
      resolve: async () => ({ key, pr }),
      history: () => runs,
      records: async () => records,
      start: async (_key: DeskRunKey, revision: unknown, options?: unknown) => {
        starts.push({ revision, options });
        return { version: 1 as const, runs: [] };
      },
    },
  };
}

async function refusal(promise: Promise<unknown>): Promise<RoundRefusal> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(RoundRefusal);
  return error as RoundRefusal;
}

describe("keryx review advance", () => {
  test("after publication and a new head it starts round N+1 on the PR's current range with the reviewed attempt's settings, minus automatic publication", async () => {
    const reviewed = run("r1", 1, B, published({ options: { mode: "auto", autoPublish: true, flowId: "488" } as NonNullable<DeskRun["options"]> }));
    const { starts, deps: d } = deps([reviewed]);
    await advanceReview({ repo: key.repo, number: 7 }, d);
    expect(starts).toEqual([{ revision: { baseSha: A, headSha: C, authorRequested: true }, options: { mode: "auto", flowId: "488" } }]);
    expect(updateRoundOptions(undefined)).toBeUndefined();
  });

  test("AC5: an unpublished round refuses with round-unpublished and names catch-up", async () => {
    const { starts, deps: d } = deps([run("r1", 1, B)]);
    const error = await refusal(advanceReview({ repo: key.repo, number: 7 }, d));
    expect(error.code).toBe("round-unpublished");
    expect(error.message).toMatch(/^round-unpublished: .*keryx review catch-up/);
    expect(starts).toHaveLength(0);
  });

  test("AC5: after publication with no author response it refuses with awaiting-author; a later review request opens the round", async () => {
    const runs = [run("r1", 1, B, published())];
    const same = deps(runs, { state: "OPEN", baseRefOid: A, headRefOid: B });
    expect((await refusal(advanceReview({ repo: key.repo, number: 7 }, same.deps))).code).toBe("awaiting-author");
    // A discussion comment is no answer (D-C2); a review request after the publication is.
    expect((await refusal(advanceReview({ repo: key.repo, number: 7, events: [{ kind: "comment", at: "2026-12-22T11:00:00.000Z" }] }, same.deps))).code).toBe("awaiting-author");
    await advanceReview({ repo: key.repo, number: 7, events: [{ kind: "review_requested", at: "2026-12-22T11:00:00.000Z" }] }, same.deps);
    expect(same.starts).toEqual([{ revision: { baseSha: A, headSha: B, authorRequested: true }, options: undefined }]);
  });

  test("AC5: a skipped round (D-C1) also waits for the author, then opens round N+1 on a new head", async () => {
    const skipped = [run("r1", 1, B, { publication: "skipped", publicationAt: PUBLISHED_AT })];
    expect((await refusal(advanceReview({ repo: key.repo, number: 7 }, deps(skipped, { state: "OPEN", baseRefOid: A, headRefOid: B }).deps))).code).toBe("awaiting-author");
    const { starts, deps: d } = deps(skipped);
    await advanceReview({ repo: key.repo, number: 7 }, d);
    expect(starts).toHaveLength(1);
  });

  test("AC5: a closed or merged pull request refuses with pr-closed", async () => {
    for (const state of ["CLOSED", "MERGED"]) {
      expect((await refusal(advanceReview({ repo: key.repo, number: 7 }, deps([run("r1", 1, B, published())], { state, baseRefOid: A, headRefOid: C }).deps))).code).toBe("pr-closed");
    }
  });

  test("updates from the Review's latest round by default; an imported or withdrawn attempt is never one", () => {
    const runs = [run("r1", 1, B), run("r2", 2, C), run("old", 3, C, { source: "existing" }), run("gone", 4, C, { decision: { action: "archive", reason: "x", at: "t" } })];
    expect(reviewedAttempt(runs).id).toBe("r2");
    expect(() => reviewedAttempt(runs, "gone")).toThrow(/^stale: This attempt was archived, deleted or imported/);
    expect(() => reviewedAttempt([])).toThrow(/no review to update/);
  });

  test("refuses a round a later round already follows with pass-exists", async () => {
    const runs = [run("r1", 1, B, published()), run("r2", 2, C)];
    expect((await refusal(advanceReview({ repo: key.repo, number: 7, id: "r1" }, deps(runs).deps))).code).toBe("pass-exists");
  });

  test("refuses when the account, the repository or the range the caller saw changed", async () => {
    const runs = [run("r1", 1, B, published())];
    await expect(advanceReview({ repo: key.repo, number: 7, viewer: "other" }, deps(runs).deps)).rejects.toThrow(/^access:/);
    await expect(advanceReview({ repo: key.repo, number: 7, repositoryId: "R_2" }, deps(runs).deps)).rejects.toThrow(/^access:/);
    await expect(advanceReview({ repo: key.repo, number: 7, revision: { baseSha: A, headSha: B } }, deps(runs).deps)).rejects.toThrow(/^stale:/);
    const { starts, deps: d } = deps(runs);
    await advanceReview({ repo: key.repo, number: 7, viewer: "ME", repositoryId: "R_1", revision: { baseSha: A, headSha: C } }, d);
    expect(starts).toHaveLength(1);
  });

  test("AC7: a session Attempt without options takes the round's settings key from review.json (mode and model pools), never the defaults", async () => {
    const settings = { mode: "auto", adaptive: true, autoPublish: true, modelPools: { strong: [{ provider: "anthropic", model: "opus" }], middle: [], light: [{ provider: "openai", model: "mini" }] } };
    const record: ReviewRecord = {
      schema: "keryx.review", version: 1, id: "org-repo-7-me", pr: { repo: "org/repo", number: 7, url: "https://github.com/org/repo/pull/7" },
      viewer: "me", state: "published", onHeadMove: "ask", source: "session", createdAt: PUBLISHED_AT, updatedAt: PUBLISHED_AT,
      rounds: [{ number: 1, baseSha: A, headSha: B, settingsKey: JSON.stringify(settings), state: "ready", previousRound: null, package: null, sessionId: null,
        sessions: [], plan: null, reviewers: [], usage: { tokens: 0, costUsd: null }, findings: null, verdict: "comment", openedAt: PUBLISHED_AT, updatedAt: PUBLISHED_AT }],
      publications: [{ round: 1, headSha: B, verdict: "comment", at: PUBLISHED_AT }],
    };
    const { starts, deps: d } = deps([run("s1", 1, B, { source: "session" })], undefined, [record]);
    await advanceReview({ repo: key.repo, number: 7 }, d);
    expect(starts).toEqual([{ revision: { baseSha: A, headSha: C, authorRequested: true }, options: { mode: "auto", adaptive: true, modelPools: settings.modelPools } }]);
  });

  test("the command refuses malformed arguments before it reads GitHub or the store", async () => {
    const sha = "a".repeat(40);
    for (const args of [
      ["--repo", "org/repo", "--number", "7"],
      ["--json", "--repo", "org", "--number", "7"],
      ["--json", "--repo", "org/repo", "--number", "0"],
      ["--json", "--repo", "org/repo", "--number", "7", "--id", "../x"],
      ["--json", "--repo", "org/repo", "--number", "7", "--base", sha],
      ["--json", "--repo", "org/repo", "--number", "7", "--base", "main", "--head", sha],
      ["--json", "--repo", "org/repo", "--number", "7", "--requested-at", "yesterday"],
    ]) await expect(runReviewAdvance(args, "/nonexistent")).rejects.toThrow(/^keryx review advance --json/);
  });

  test("only a Desktop worker's attempt has a coordinator and can be continued; a session's or an imported one cannot", () => {
    const partial = (source: DeskRun["source"]) => run("x", 1, B, { source, state: "partial", result: { reviewed: { baseSha: A, headSha: B }, verdict: null, coverage: "partial", findings: { blocker: 0, major: 0, minor: 0, info: 0 }, report: "" } });
    expect(["manual", "scheduled", "existing", "session"].map((source) => hasDeskWorker({ source: source as DeskRun["source"] }))).toEqual([true, true, false, false]);
    expect(canContinueDeskRun(partial("session"))).toBe(false);
    expect(canContinueDeskRun(partial("existing"))).toBe(false);
  });
});

describe("--json refusal output", () => {
  const real = { write: process.stdout.write.bind(process.stdout), exitCode: process.exitCode };
  let out: string[];
  beforeEach(() => {
    out = [];
    process.stdout.write = ((chunk: string | Uint8Array, cb?: (error?: Error | null) => void) => { out.push(String(chunk)); cb?.(); return true; }) as typeof process.stdout.write;
  });
  afterEach(() => {
    process.stdout.write = real.write;
    process.exitCode = real.exitCode ?? 0;
  });

  test("a refusal prints its machine code and exits 1", async () => {
    const { printRoundResult } = await import("../commands/review-advance");
    await printRoundResult(true, async () => { throw new RoundRefusal("round-unpublished", "Round 1 is not published yet.", "Use catch-up."); });
    expect(JSON.parse(out.join(""))).toEqual({ version: 1, ok: false, code: "round-unpublished", message: "round-unpublished: Round 1 is not published yet. Use catch-up.", hint: "Use catch-up." });
    expect(process.exitCode).toBe(1);
  });
});
