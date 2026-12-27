// Flow 567 (T5): keryx builds and spawns a whole review wave itself — inputs, models, concurrency, replies, retries.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { reviewCommand } from "../commands/review";
import { runBounded as runWave } from "../harness/parallel/bounded-run";
import { checkDispatch } from "./dispatch-check";
import {
  classifyReply,
  dispatchWave,
  parseTierJson,
  retryAfterMs,
  reviewTierArgs,
  reviewTierResolver,
  type DispatchWaveDeps,
  type ReviewerModelBlock,
  type ReviewerSpawn,
  renderDispatchWave,
} from "./dispatch-wave";
import { reviewNext, type NextDispatch, type NextResult } from "./review-next";
import type { SliceManifest } from "./slice";

const ORIGINAL_CWD = process.cwd();
const realLog = console.log;
const realError = console.error;
let root = "";
let pkg = "";

const MODEL: ReviewerModelBlock = {
  tier: "standard",
  tier_reasons: ["normal reviewer"],
  tier_resolution: "session-fallback",
  model_discovery: { source: "test" },
  inherit: true,
};

const reply = (reviewer: string, slices: readonly string[]): string =>
  `STATUS: DONE\nReview finished.\n\nREVIEW_RESULT: ${JSON.stringify({ reviewer, status: "DONE", slices, findings: [] })}\n`;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "gd-dispatch-wave-"));
  pkg = path.join(root, ".metaproject", "reviews", "r1");
  await mkdir(path.join(pkg, "raw"), { recursive: true });
  process.chdir(root);
  console.log = () => {};
  console.error = () => {};
  process.exitCode = 0;
  await writeFile(path.join(root, "change.diff"), `diff --git a/src/m/a.ts b/src/m/a.ts\n--- a/src/m/a.ts\n+++ b/src/m/a.ts\n@@ -1,0 +1,2 @@\n+export const a = 1;\n+export const b = 2;\n`, "utf8");
  await reviewCommand(["slice", "--diff", "change.diff", "--max-bytes", "30000", "--package", pkg]);
  expect(process.exitCode).toBe(0);
});

afterEach(async () => {
  console.log = realLog;
  console.error = realError;
  process.exitCode = 0;
  process.chdir(ORIGINAL_CWD);
  await rm(root, { recursive: true, force: true });
});

/** The real first dispatch `review next` hands review-logic, cloned under other reviewer names with no driver of their own. */
async function syntheticWave(names: readonly string[]): Promise<{ next: NonNullable<DispatchWaveDeps["next"]>; calls: Array<{ apply: boolean | undefined }> }> {
  const real = await reviewNext({ packageDir: pkg, reviewers: ["review-logic"] });
  const base = real.dispatches[0];
  if (base === undefined) throw new Error("fixture: review next handed out nothing");
  const dispatches: NextDispatch[] = names.map((reviewer) => {
    const { driver: _driver, ...rest } = base;
    return { ...rest, reviewer, result: `raw/${reviewer}-w1.txt` };
  });
  const calls: Array<{ apply: boolean | undefined }> = [];
  const next = (async (options: Parameters<typeof reviewNext>[0]): Promise<NextResult> => {
    calls.push({ apply: options.apply });
    const first = calls.length === 1;
    return { ...real, dispatches: first ? dispatches : [], done: !first, notRun: [], planAuthorized: true, continue: first };
  }) as NonNullable<DispatchWaveDeps["next"]>;
  return { next, calls };
}

const resolveModel: DispatchWaveDeps["resolveModel"] = async () => ({ model: MODEL, modelClass: "standard" });
const noWait = async (): Promise<void> => {};

describe("AC1: the whole wave is built, validated, written and spawned by keryx", () => {
  test("every input is written under inputs/, never drivers/, and passes the reviewer-input schema", async () => {
    const spawned: ReviewerSpawn[] = [];
    const result = await dispatchWave({ packageDir: pkg, reviewers: ["review-logic"] }, {
      spawn: async (request) => { spawned.push(request); return { text: reply(request.reviewer, request.slices) }; },
      runWave,
      resolveModel,
      wait: noWait,
    });
    expect(spawned).toHaveLength(1);
    const request = spawned[0]!;
    expect(request.inputPath).toBe(path.join(pkg, "inputs", "review-logic-w1.json"));
    expect(request.inputFile).toBe(".metaproject/reviews/r1/inputs/review-logic-w1.json");
    expect(existsSync(request.inputPath)).toBe(true);
    // drivers/ holds drivers only: no input file landed there.
    expect((await readdir(path.join(pkg, "drivers"))).filter((name) => name.includes("input"))).toEqual([]);

    const input = JSON.parse(await readFile(request.inputPath, "utf8")) as Record<string, unknown>;
    const manifest = JSON.parse(await readFile(path.join(pkg, "slices", "manifest.json"), "utf8")) as SliceManifest;
    const check = await checkDispatch([input], { manifest });
    expect(check.errors).toEqual([]);
    expect(input).toMatchObject({ reviewer: "review-logic", scope_mode: "diff", slices: request.slices, model: MODEL, allowed_tools: "read-only", exec_budget_s: 0 });
    expect(result.results[0]).toMatchObject({ reviewer: "review-logic", status: "ok", attempts: 1, input: request.inputFile });
  });

  test("the driver's model is filled from the tier resolver", async () => {
    const asked: string[] = [];
    await dispatchWave({ packageDir: pkg, reviewers: ["review-logic"] }, {
      spawn: async (request) => ({ text: reply(request.reviewer, request.slices) }),
      runWave,
      resolveModel: async (dispatch) => { asked.push(dispatch.reviewer); return { model: { ...MODEL, tier: "deep" }, modelClass: "expert" }; },
      wait: noWait,
    });
    expect(asked).toEqual(["review-logic"]);
    const driver = JSON.parse(await readFile(path.join(pkg, "drivers", "review-logic-w1.json"), "utf8")) as Record<string, unknown>;
    expect(driver.model).toEqual({ ...MODEL, tier: "deep" });
    expect(driver.modelClass).toBe("expert");
    expect(driver.result).toBe("raw/review-logic-w1.txt");
  });

  test("a reviewer-input payload left in drivers/ is not taken for the driver", async () => {
    const manifest = JSON.parse(await readFile(path.join(pkg, "slices", "manifest.json"), "utf8")) as SliceManifest;
    const slices = manifest.slices.map((entry) => entry.id);
    await mkdir(path.join(pkg, "drivers"), { recursive: true });
    const payloadPath = path.join(pkg, "drivers", "review-logic-w1-input.json");
    const payload = JSON.stringify({ reviewer: "review-logic", review_context: {}, scope_mode: "diff", slices });
    await writeFile(payloadPath, payload);
    await writeFile(path.join(pkg, "drivers", "review-logic-w1.json"), JSON.stringify({ reviewer: "review-logic", wave: 1, slices, result: "raw/review-logic-w1.txt" }));
    const { dispatches } = await reviewNext({ packageDir: pkg, reviewers: ["review-logic"] });
    expect(dispatches.map((dispatch) => dispatch.driver)).toEqual(["drivers/review-logic-w1.json"]);

    await dispatchWave({ packageDir: pkg, reviewers: ["review-logic"] }, {
      spawn: async (request) => ({ text: reply(request.reviewer, request.slices) }),
      runWave,
      resolveModel,
      wait: noWait,
    });
    expect(await readFile(payloadPath, "utf8")).toBe(payload);
    const driver = JSON.parse(await readFile(path.join(pkg, "drivers", "review-logic-w1.json"), "utf8")) as Record<string, unknown>;
    expect(driver.model).toEqual(MODEL);
  });

  test("each reply is saved to the driver's result, then `review next` runs and the shape is {results, notRun, next}", async () => {
    const result = await dispatchWave({ packageDir: pkg, reviewers: ["review-logic"] }, {
      spawn: async (request) => ({ text: reply(request.reviewer, request.slices) }),
      runWave,
      resolveModel,
      wait: noWait,
    });
    const saved = await readFile(path.join(pkg, "raw", "review-logic-w1.txt"), "utf8");
    expect(saved).toContain("REVIEW_RESULT");
    expect(Object.keys(result).sort()).toEqual(["maxParallel", "next", "notRun", "package", "results", "schemaVersion"]);
    expect(result.schemaVersion).toBe(1);
    expect(result.results.map(({ reviewer, status }) => ({ reviewer, status }))).toEqual([{ reviewer: "review-logic", status: "ok" }]);
    expect(result.notRun).toEqual([]);
    // The real `review next` after the wave counts the saved reply: nothing is left for review-logic.
    expect(result.next.done).toBe(true);
    expect(result.next.dispatches).toEqual([]);
  });

  test("a spawner that saved the reply itself is not overwritten", async () => {
    await dispatchWave({ packageDir: pkg, reviewers: ["review-logic"] }, {
      spawn: async (request) => {
        await writeFile(request.resultPath, `host copy\n${reply(request.reviewer, request.slices)}KERYX_USAGE {}\n`);
        return { text: reply(request.reviewer, request.slices), saved: true };
      },
      runWave,
      resolveModel,
      wait: noWait,
    });
    expect(await readFile(path.join(pkg, "raw", "review-logic-w1.txt"), "utf8")).toStartWith("host copy");
  });

  test("the whole wave runs concurrently, never more than maxParallel at once", async () => {
    const names = ["review-a", "review-b", "review-c", "review-d", "review-e"];
    const { next } = await syntheticWave(names);
    let inFlight = 0;
    let peak = 0;
    const started: string[] = [];
    const result = await dispatchWave({ packageDir: pkg, maxParallel: 2 }, {
      next,
      runWave,
      resolveModel,
      wait: noWait,
      spawn: async (request) => {
        started.push(request.reviewer);
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        return { text: reply(request.reviewer, request.slices) };
      },
    });
    expect(peak).toBe(2);
    expect(started.sort()).toEqual(names);
    expect(result.maxParallel).toBe(2);
    expect(result.results.map((entry) => entry.status)).toEqual(["ok", "ok", "ok", "ok", "ok"]);
  });

  test("maxParallel comes from plan.json's launch options when no option is given", async () => {
    await writeFile(path.join(pkg, "plan.json"), JSON.stringify({ launchOptions: { maxParallel: 3 } }));
    const { next } = await syntheticWave(["review-a"]);
    const result = await dispatchWave({ packageDir: pkg }, { next, runWave, resolveModel, wait: noWait, spawn: async (request) => ({ text: reply(request.reviewer, request.slices) }) });
    expect(result.maxParallel).toBe(3);
  });

  test("a routing refusal is failed before anything is spawned or written", async () => {
    let spawned = 0;
    const result = await dispatchWave({ packageDir: pkg, reviewers: ["review-logic"] }, {
      spawn: async (request) => { spawned += 1; return { text: reply(request.reviewer, request.slices) }; },
      runWave,
      resolveModel: async () => ({ model: { ...MODEL, dispatchable: false } }),
      wait: noWait,
    });
    expect(spawned).toBe(0);
    expect(result.results[0]).toMatchObject({ reviewer: "review-logic", status: "failed", attempts: 0 });
    expect(existsSync(path.join(pkg, "inputs", "review-logic-w1.json"))).toBe(false);
  });
});

describe("flow 566 R1: a later pass of round 1 carries its prior findings", () => {
  test("a fix slice on round 1 is a fix round whose prior findings are labelled round 1", async () => {
    const manifestFile = path.join(pkg, "slices", "manifest.json");
    const manifest = JSON.parse(await readFile(manifestFile, "utf8")) as SliceManifest;
    for (const entry of manifest.slices) Object.assign(entry, { kind: "fix", findingIds: ["F-001"] });
    await writeFile(manifestFile, JSON.stringify(manifest));
    const finding = { id: "F-001", reviewer: "review-logic", severity: "major", problem: "Unexpected fallback", impact: "Wrong value",
      suggested_fix: "Handle missing input", evidence: "fixture assertion", confidence: "high", class_scope: { sites: ["src/m/a.ts:1"], enumeration_method: "Read the local consumers" } };
    await writeFile(path.join(pkg, "prior_findings.json"), JSON.stringify([{ id: finding.id, finding }]));
    const roundOf = (previous: unknown) => JSON.stringify({ v: 1, round: 1, source: "local-package", sourcesTried: [], previous, mode: "delta",
      range: { base: "1".repeat(40), head: "2".repeat(40) }, fixHunks: [], newHunks: [], carried: [] });
    const previousPackage = ".metaproject/reviews/r0";
    await mkdir(path.join(root, previousPackage), { recursive: true });
    await writeFile(path.join(root, previousPackage, "round.json"), roundOf(null));
    await writeFile(path.join(pkg, "round.json"), roundOf({ reviewId: "r0", reviewedHead: "1".repeat(40), packagePath: previousPackage }));

    const spawned: ReviewerSpawn[] = [];
    const result = await dispatchWave({ packageDir: pkg, reviewers: ["review-logic"] }, {
      spawn: async (request) => { spawned.push(request); return { text: reply(request.reviewer, request.slices) }; },
      runWave,
      resolveModel,
      wait: noWait,
    });
    expect(result.results[0]).toMatchObject({ reviewer: "review-logic", status: "ok" });
    const input = JSON.parse(await readFile(spawned[0]!.inputPath, "utf8")) as Record<string, unknown>;
    expect((await checkDispatch([input], { manifest })).errors).toEqual([]);
    expect(input.is_fix_round).toBe(true);
    expect(input.prior_findings).toEqual([{ round: 1, finding, claimed_disposition: "unreported" }]);
  });
});

describe("AC2: empty and rate-limited reviewers are retried; a failed spawn never stops its siblings", () => {
  test("an empty reviewer is retried exactly once after the backoff, then listed as notRun", async () => {
    const { next } = await syntheticWave(["review-a", "review-b"]);
    const calls = new Map<string, number>();
    const waits: number[] = [];
    const result = await dispatchWave({ packageDir: pkg, emptyBackoffMs: 1234 }, {
      next,
      runWave,
      resolveModel,
      wait: async (ms) => { waits.push(ms); },
      spawn: async (request) => {
        calls.set(request.reviewer, (calls.get(request.reviewer) ?? 0) + 1);
        return { text: request.reviewer === "review-a" ? "" : reply(request.reviewer, request.slices) };
      },
    });
    expect(calls.get("review-a")).toBe(2);
    expect(calls.get("review-b")).toBe(1);
    expect(waits).toEqual([1234]);
    expect(result.results.find((entry) => entry.reviewer === "review-a")).toMatchObject({ status: "empty", attempts: 2 });
    expect(result.notRun).toEqual([{ reviewer: "review-a", reason: "empty reply after one retry" }]);
  });

  test("a wave that stays rate-limited is halved twice, honouring retry-after, then listed as notRun", async () => {
    const names = ["review-a", "review-b", "review-c", "review-d"];
    const { next } = await syntheticWave(names);
    const sizes: number[] = [];
    const waits: number[] = [];
    let calls = 0;
    const result = await dispatchWave({ packageDir: pkg, maxParallel: 10 }, {
      next,
      runWave: async (items, maxParallel, run) => { sizes.push(maxParallel); return await runWave(items, maxParallel, run); },
      resolveModel,
      wait: async (ms) => { waits.push(ms); },
      spawn: async () => { calls += 1; return { text: "STATUS: RATE_LIMITED\nretry-after: 7" }; },
    });
    expect(sizes).toEqual([4, 2, 1]);
    expect(calls).toBe(12);
    expect(waits).toEqual([7000, 7000]);
    expect(result.maxParallel).toBe(10);
    expect(result.results.map(({ status, attempts }) => ({ status, attempts }))).toEqual(names.map(() => ({ status: "rate_limited" as const, attempts: 3 })));
    expect(result.notRun).toEqual(names.map((reviewer) => ({ reviewer, reason: "rate limited after 2 halvings of the wave" })));
  });

  test("only the rate-limited reviewers run again, and one that answers after the second halving is ok", async () => {
    const { next } = await syntheticWave(["review-a", "review-b"]);
    const calls = new Map<string, number>();
    const result = await dispatchWave({ packageDir: pkg }, {
      next,
      runWave,
      resolveModel,
      wait: noWait,
      spawn: async (request) => {
        const count = (calls.get(request.reviewer) ?? 0) + 1;
        calls.set(request.reviewer, count);
        return { text: request.reviewer === "review-a" && count < 3 ? "STATUS: RATE_LIMITED" : reply(request.reviewer, request.slices) };
      },
    });
    expect(Object.fromEntries(calls)).toEqual({ "review-a": 3, "review-b": 1 });
    expect(result.results.map((entry) => entry.status)).toEqual(["ok", "ok"]);
    expect(result.notRun).toEqual([]);
  });

  test("an empty reviewer is not retried once the provider stays rate-limited", async () => {
    const { next } = await syntheticWave(["review-a", "review-b"]);
    let late = 0;
    const result = await dispatchWave({ packageDir: pkg }, {
      next,
      runWave,
      resolveModel,
      wait: noWait,
      spawn: async (request) => {
        if (request.reviewer === "review-a") return { text: "STATUS: RATE_LIMITED" };
        late += 1;
        return { text: late < 3 ? "STATUS: RATE_LIMITED" : "" };
      },
    });
    expect(late).toBe(3);
    expect(result.notRun).toEqual([
      { reviewer: "review-a", reason: "rate limited after 2 halvings of the wave" },
      { reviewer: "review-b", reason: "empty reply, not retried: the provider is still rate-limiting" },
    ]);
  });

  test("a reviewer that answers on its retry is ok and not listed as notRun", async () => {
    const { next } = await syntheticWave(["review-a"]);
    let calls = 0;
    const result = await dispatchWave({ packageDir: pkg }, {
      next,
      runWave,
      resolveModel,
      wait: noWait,
      spawn: async (request) => { calls += 1; return { text: calls === 1 ? "" : reply(request.reviewer, request.slices) }; },
    });
    expect(calls).toBe(2);
    expect(result.results[0]).toMatchObject({ status: "ok", attempts: 2 });
    expect(result.notRun).toEqual([]);
  });

  test("a throwing spawn is failed, never retried, while its siblings complete", async () => {
    const { next } = await syntheticWave(["review-a", "review-b", "review-c"]);
    const calls = new Map<string, number>();
    const result = await dispatchWave({ packageDir: pkg, maxParallel: 3 }, {
      next,
      runWave,
      resolveModel,
      wait: noWait,
      spawn: async (request) => {
        calls.set(request.reviewer, (calls.get(request.reviewer) ?? 0) + 1);
        if (request.reviewer === "review-b") throw new Error("child crashed");
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { text: reply(request.reviewer, request.slices) };
      },
    });
    expect(result.results.map(({ reviewer, status }) => ({ reviewer, status }))).toEqual([
      { reviewer: "review-a", status: "ok" },
      { reviewer: "review-b", status: "failed" },
      { reviewer: "review-c", status: "ok" },
    ]);
    expect(result.results[1]?.detail).toContain("child crashed");
    expect(calls.get("review-b")).toBe(1);
    expect(existsSync(path.join(pkg, "raw", "review-a-w1.txt"))).toBe(true);
    expect(existsSync(path.join(pkg, "raw", "review-c-w1.txt"))).toBe(true);
  });

  test("a wave the operator's plan does not cover is refused before anything is spawned", async () => {
    const real = await reviewNext({ packageDir: pkg, reviewers: ["review-logic"] });
    let spawned = 0;
    await expect(dispatchWave({ packageDir: pkg }, {
      next: (async () => ({ ...real, planAuthorized: false })) as NonNullable<DispatchWaveDeps["next"]>,
      runWave,
      resolveModel,
      wait: noWait,
      spawn: async () => { spawned += 1; return { text: "" }; },
    })).rejects.toThrow(/plan does not cover/);
    expect(spawned).toBe(0);
  });
});

describe("reply classification and the tier resolver", () => {
  test("classifyReply: a result, nothing, or a rate limit", () => {
    expect(classifyReply(reply("review-a", ["slice-01"]))).toBe("ok");
    expect(classifyReply("")).toBe("empty");
    expect(classifyReply("I looked around and stopped.")).toBe("empty");
    expect(classifyReply("STATUS: RATE_LIMITED")).toBe("rate_limited");
    expect(classifyReply("provider error: 429 Too Many Requests")).toBe("rate_limited");
  });

  test("retryAfterMs reads seconds and caps at 300 s", () => {
    expect(retryAfterMs("retry-after: 12")).toBe(12_000);
    expect(retryAfterMs("Retry-After=900")).toBe(300_000);
    expect(retryAfterMs("nothing")).toBeUndefined();
  });

  test("reviewTierResolver runs `review tier --json` with the dispatch's class and signals and reads its model block", async () => {
    const asked: string[][] = [];
    const resolve = reviewTierResolver(async (args) => {
      asked.push(args);
      return { stdout: `notice line\n${JSON.stringify({ model: MODEL, model_class: "expert", routing: {} })}`, stderr: "", exitCode: 0 };
    });
    const dispatch = { reviewer: "review-security-code", modelClass: "expert", bytes: 9000 } as NextDispatch;
    expect(await resolve(dispatch)).toEqual({ model: MODEL, modelClass: "expert" });
    expect(asked[0]).toEqual(reviewTierArgs(dispatch));
    expect(asked[0]).toEqual(["tier", "--json", "--model-class", "expert", "--input-tokens", "3000", "--security"]);
  });

  test("a failed or unreadable `review tier` is a throw, so only that reviewer fails", async () => {
    const dispatch = { reviewer: "review-logic", modelClass: "standard", bytes: 10 } as NextDispatch;
    await expect(reviewTierResolver(async () => ({ stdout: "", stderr: "no session", exitCode: 1 }))(dispatch)).rejects.toThrow(/exit 1/);
    await expect(reviewTierResolver(async () => ({ stdout: "no json", stderr: "", exitCode: 0 }))(dispatch)).rejects.toThrow(/no model block/);
    expect(parseTierJson('{"model": {"inherit": true}}')).toBeUndefined();
  });
});

test("a line break or a control character in a value of the wave starts no line in its text", () => {
  const text = renderDispatchWave({
    maxParallel: 1,
    results: [{ reviewer: "review-x\u001b[2K", status: "failed", wave: 1, attempts: 1, detail: "why\nFORGED" }],
    notRun: [{ reviewer: "review-y", reason: "gone\nFORGED" }],
  });
  expect(text.split("\n")).toHaveLength(3);
  expect(text).toContain("- review-x\\x1b[2K wave 1: failed — why\\x0aFORGED");
  expect(text).toContain("gone\\x0aFORGED");
});
