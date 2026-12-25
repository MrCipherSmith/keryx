// Flow 566 (R1, R6, R7): `keryx review catch-up`, a new pass of the latest unpublished round on the pull request's head.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runReviewCatchUp } from "../commands/review-catch-up";
import { PUBLICATION_SKIPPED } from "./desk-publication-types";
import type { DeskReviewOptions } from "./desk-run-options";
import { DeskRunStore } from "./desk-run-store";
import type { DeskFinish, DeskRevision, DeskRun, DeskRunKey } from "./desk-run-types";
import { findPreviousRound } from "./prior-round";
import { catchUpReview } from "./review-catch-up";
import { openReviewRound, readReviewState, type ReviewRecord } from "./review-state";
import { RoundRefusal } from "./round-continuation";
import { earlierRoundAttempts, previousRunInputs } from "./update-round";

const key: DeskRunKey = { repo: "org/repo", repositoryId: "R_1", viewer: "me", number: 7 };
const A = "a".repeat(40), B = "b".repeat(40), C = "c".repeat(40), D = "d".repeat(40);
const SESSION = "7e3d06ec-76b0-4a08-8110-188a51944032";
const settings: DeskReviewOptions = {
  mode: "auto", adaptive: true, autoPublish: true,
  modelPools: { strong: [{ provider: "anthropic", model: "opus" }], middle: [{ provider: "openai", model: "gpt" }], light: [{ provider: "openai", model: "mini" }] },
};
const withoutAutoPublish: DeskReviewOptions = { mode: "auto", adaptive: true, modelPools: settings.modelPools };
let root: string;
let store: DeskRunStore;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-catch-up-"));
  mkdirSync(path.join(root, ".metaproject"));
  store = new DeskRunStore(path.join(root, "store"));
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

const finish = (revision: DeskRevision): DeskFinish => ({
  state: "completed", phase: "Done", reason: "Reviewed.",
  result: { reviewed: revision, verdict: null, coverage: "complete", findingsKnown: true, findings: { blocker: 0, major: 1, minor: 0, info: 0 }, report: "r" },
});

/** The Desktop dispatch path, as advance uses it, against this test's store. */
function deps(head: string, records: () => Promise<ReviewRecord[]> = async () => [], state = "OPEN") {
  const starts: { revision: DeskRevision; options?: DeskReviewOptions; id: string }[] = [];
  return {
    starts,
    deps: {
      resolve: async () => ({ key, pr: { state, baseRefOid: A, headRefOid: head } }),
      history: (k: DeskRunKey) => store.history(k).runs,
      records: async () => records(),
      start: async (k: DeskRunKey, revision: DeskRevision, options?: DeskReviewOptions) => {
        const id = store.atomic(() => store.requestAttempt("/project", k, revision, undefined, options))!.id;
        starts.push({ revision, ...(options && { options }), id });
        return { version: 1 as const, runs: store.history(k).runs, startedRunId: id };
      },
    },
  };
}

function firstPass(options?: DeskReviewOptions): DeskRun {
  const id = store.atomic(() => store.requestAttempt("/project", key, { baseSha: A, headSha: B }, undefined, options))!.id;
  store.end(store.byId(id)!, finish({ baseSha: A, headSha: B }));
  return store.byId(id)!.run;
}

async function refusal(promise: Promise<unknown>): Promise<RoundRefusal> {
  const error = await promise.then(() => undefined, (e: unknown) => e);
  expect(error).toBeInstanceOf(RoundRefusal);
  return error as RoundRefusal;
}

describe("keryx review catch-up", () => {
  test("AC1: a new head before publication is pass 2 of the same round in the store and in review.json; the delta starts at pass 1's head", async () => {
    const pass1 = firstPass(settings);
    await openReviewRound(root, { pr: { repo: key.repo, number: 7, url: "https://github.com/org/repo/pull/7" }, viewer: "me", baseSha: A, headSha: B, sessionId: SESSION });
    const { starts, deps: d } = deps(C);
    const result = await catchUpReview({ repo: key.repo, number: 7 }, d);
    expect(result).toMatchObject({ ok: true, action: "started", round: 1, pass: 2, from: { headSha: B }, to: { baseSha: A, headSha: C } });
    const pass2 = store.byId(starts[0]!.id)!.run;
    expect(pass2).toMatchObject({ round: 1, pass: 2, reviewId: pass1.reviewId });
    // The executor hands pass 1 on as this pass's prior package: the delta range is pass 1's head..the new head.
    const runs = store.history(key).runs;
    expect(previousRunInputs(runs, pass2, (id) => `/runs/${id}`)).toEqual([{ runDir: `/runs/${pass1.id}`, partial: false, baseSha: A, headSha: B, samePass: true }]);
    // review.json: the session records the same pass; the round number does not move.
    const passed = await openReviewRound(root, { pr: { repo: key.repo, number: 7, url: "https://github.com/org/repo/pull/7" }, viewer: "me", baseSha: A, headSha: C, sessionId: SESSION });
    expect(passed).toMatchObject({ action: "passed", round: { number: 1, headSha: C } });
    expect((await readReviewState(root, passed.review.id))?.rounds.map((round) => [round.number, round.passes?.length])).toEqual([[1, 2]]);
  });

  test("AC2: the answers and findings of pass 1 stay reachable from pass 2 by attempt (carried by finding id), never as a newer round", async () => {
    const pass1 = firstPass();
    const { starts, deps: d } = deps(C);
    await catchUpReview({ repo: key.repo, number: 7 }, d);
    const pass2 = store.byId(starts[0]!.id)!.run;
    expect(earlierRoundAttempts(store.history(key).runs, pass2).map((run) => run.id)).toEqual([pass1.id]);
    expect(earlierRoundAttempts(store.history(key).runs, pass1)).toEqual([]);
  });

  test("AC7: a round whose attempt has no options takes review.json's settings key: mode and model pools, never the manual defaults, no automatic publication", async () => {
    firstPass();
    await openReviewRound(root, { pr: { repo: key.repo, number: 7, url: "https://github.com/org/repo/pull/7" }, viewer: "me", baseSha: A, headSha: B, settingsKey: JSON.stringify(settings), sessionId: SESSION });
    const { listReviewStates } = await import("./review-state");
    const { starts, deps: d } = deps(C, async () => (await listReviewStates(root)).reviews);
    const result = await catchUpReview({ repo: key.repo, number: 7 }, d);
    expect(starts[0]?.options).toEqual(withoutAutoPublish);
    expect(starts[0]?.options?.mode).toBe("auto");
    expect(starts[0]?.options?.modelPools).toEqual(settings.modelPools);
    expect(result).toMatchObject({ options: withoutAutoPublish });
    expect(store.byId(starts[0]!.id)?.run.options).toEqual(withoutAutoPublish);
  });

  test("AC7: the attempt's own options win, minus automatic publication", async () => {
    firstPass(settings);
    const { starts, deps: d } = deps(C);
    await catchUpReview({ repo: key.repo, number: 7 }, d);
    expect(starts[0]?.options).toEqual(withoutAutoPublish);
  });

  test("refuses round-published (closed by a skip, D-C1), head-current (also a base-only move, R2), pass-exists and pr-closed", async () => {
    const pass1 = firstPass();
    expect((await refusal(catchUpReview({ repo: key.repo, number: 7 }, deps(B).deps))).code).toBe("head-current");
    const based = deps(B);
    based.deps.resolve = async () => ({ key, pr: { state: "OPEN", baseRefOid: D, headRefOid: B } });
    expect((await refusal(catchUpReview({ repo: key.repo, number: 7 }, based.deps))).message).toMatch(/only the base moved/);
    expect((await refusal(catchUpReview({ repo: key.repo, number: 7 }, deps(C, undefined, "MERGED").deps))).code).toBe("pr-closed");
    const { deps: d } = deps(C);
    await catchUpReview({ repo: key.repo, number: 7 }, d);
    expect((await refusal(catchUpReview({ repo: key.repo, number: 7, id: pass1.id }, deps(D).deps))).code).toBe("pass-exists");
    mkdirSync(store.directory(pass1.id), { recursive: true });
    writeFileSync(path.join(store.directory(pass1.id), PUBLICATION_SKIPPED), "true");
    const closed = await refusal(catchUpReview({ repo: key.repo, number: 7 }, deps(D).deps));
    expect(closed.code).toBe("round-published");
    expect(closed.message).toMatch(/keryx review advance/);
  });

  test("R7: --session returns the continuation turn for the round's own session and starts nothing", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    store.recordSession("/project", key, {
      id, source: "session", sessionId: SESSION, scope: "review-autonomous/fixed-pr/v2", baseSha: A, headSha: B, state: "completed", phase: "Session review",
      reason: "Reviewed.", createdAt: "2026-12-22T09:00:00.000Z", startedAt: null, finishedAt: "2026-12-22T09:30:00.000Z", result: finish({ baseSha: A, headSha: B }).result,
    });
    const { starts, deps: d } = deps(C);
    const result = await catchUpReview({ repo: key.repo, number: 7, session: true }, d);
    expect(starts).toHaveLength(0);
    expect(result).toMatchObject({
      action: "session-turn", sessionId: SESSION, round: 1, pass: 2,
      commands: {
        state: `keryx review state round --review org-repo-7-me --pass --base ${A} --head ${C}`,
        plan: `keryx review plan --target https://github.com/org/repo/pull/7 --ref ${A} --head ${C} --pass`,
      },
    });
    // Pass 2 opened by the session and not finished: the turn for the next head names pass 3, from pass 2's head.
    const pr = { repo: key.repo, number: 7, url: "https://github.com/org/repo/pull/7" };
    await openReviewRound(root, { pr, viewer: "me", baseSha: A, headSha: B, sessionId: SESSION });
    await openReviewRound(root, { pr, viewer: "me", baseSha: A, headSha: C, sessionId: SESSION });
    const { listReviewStates } = await import("./review-state");
    const records = async () => (await listReviewStates(root)).reviews;
    const third = await catchUpReview({ repo: key.repo, number: 7, session: true }, deps(D, records).deps);
    expect(third).toMatchObject({ action: "session-turn", pass: 3, from: { headSha: C } });
    expect((third as { prompt: string }).prompt).toContain(`this is pass 3 of the same round, a delta from ${C.slice(0, 12)}`);
    // The head did not move past pass 2: it is still pass 2.
    expect(await catchUpReview({ repo: key.repo, number: 7, session: true }, deps(C, records).deps)).toMatchObject({ pass: 2, from: { headSha: B } });
    // A round no session owns has no turn to send.
    store.close();
    rmSync(path.join(root, "store"), { recursive: true, force: true });
    store = new DeskRunStore(path.join(root, "store"));
    firstPass();
    expect((await refusal(catchUpReview({ repo: key.repo, number: 7, session: true }, deps(C).deps))).code).toBe("no-session");
  });

  test("the command refuses malformed arguments before it reads GitHub or the store", async () => {
    for (const args of [
      ["--repo", "org", "--number", "7"],
      ["--repo", "org/repo", "--number", "0"],
      ["--repo", "org/repo", "--number", "7", "--id", "../x"],
      ["--repo", "org/repo", "--number", "7", "--base", A],
    ]) await expect(runReviewCatchUp(args, "/nonexistent")).rejects.toThrow(/^keryx review catch-up --repo/);
  });
});

describe("AC3: rewritten history", () => {
  test("a previous pass whose head is not an ancestor gives a fallback-first pass of the same round with the round's findings in context", async () => {
    const repo = path.join(root, "repo");
    mkdirSync(repo);
    const git = (...args: string[]): string => {
      const result = Bun.spawnSync(["git", "-c", "commit.gpgsign=false", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: repo });
      if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
      return result.stdout.toString().trim();
    };
    const commit = (message: string, file: string, content: string): string => {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), content);
      git("add", "--", file);
      git("commit", "-q", "-m", message);
      return git("rev-parse", "HEAD");
    };
    git("init", "-q", "-b", "main");
    const base = commit("base", "src/a.ts", "one\ntwo\nthree\n");
    git("checkout", "-q", "-b", "before-rebase");
    const old = commit("work", "src/a.ts", "one\nTWO\nthree\n");
    git("checkout", "-q", "-b", "feature", base);
    const head = commit("rebased work", "src/a.ts", "one\nTWO!\nthree\n");
    const pkg = path.join(repo, ".metaproject", "reviews", "pass1");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(path.join(pkg, "manifest.json"), JSON.stringify({ schemaVersion: 1, reviewId: "pass1", mode: "review-flow", status: "closed",
      target: { kind: "pr", ref: "https://github.com/org/repo/pull/7", head: old }, createdAt: "2026-12-22T09:00:00.000Z" }));
    writeFileSync(path.join(pkg, "findings.json"), JSON.stringify([{ id: "F-1", reviewer: "review-logic", severity: "major", problem: "p", file: "src/a.ts", line: 2 }]));
    writeFileSync(path.join(pkg, "round.json"), JSON.stringify({ v: 1, round: 1 }));
    const { round, priorFindings } = await findPreviousRound({ kind: "pr", ref: "https://github.com/org/repo/pull/7" }, head,
      { cwd: repo, github: async () => ({ status: "not-consulted", detail: "offline (test)" }), pass: true });
    expect(round).toMatchObject({ round: 1, mode: "fallback-first", previous: { reviewId: "pass1", reviewedHead: old } });
    expect(priorFindings.map((finding) => [finding.id, finding.status])).toEqual([["F-1", "open"]]);
  });
});
