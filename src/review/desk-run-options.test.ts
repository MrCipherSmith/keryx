import { expect, test } from "bun:test";
import { DEFAULT_REVIEW_MAX_ROUNDS, deskReviewMinutes, DESK_OPTIONS_ENV, deskOptionsKey, parseDeskReviewOptions, readDeskOptionsJson, resolveReviewRoundLimit, ROUND_LIMIT_REFUSAL, roundLimitRefusal } from "./desk-run-options";
import { DESK_REVIEW_PROJECT_ROOT, DESK_REVIEW_SHELL, deskReviewOptions } from "./autonomous-profile";

const first = { provider: "alpha", model: "vendor/one" };
const second = { provider: "beta", model: "two" };
const launch = { mode: "manual" as const, adaptive: false, modelPools: { strong: [first, second], middle: [], light: [] } };

test("launch options validate and canonicalize equivalent choices while preserving pool priority", () => {
  const options = parseDeskReviewOptions({ ...launch, flowId: "7" });
  expect(options.flowId).toBe("007");
  expect(options.maxTokens).toBeUndefined();
  expect(parseDeskReviewOptions({ ...launch, maxParallel: 15 }).maxParallel).toBe(15);
  expect(parseDeskReviewOptions({ ...launch, maxParallel: 32 }).maxParallel).toBe(32);
  expect(deskOptionsKey(parseDeskReviewOptions({ flowId: "007", ...launch }))).toBe(deskOptionsKey(options));
  expect(deskOptionsKey(parseDeskReviewOptions({ ...options, modelPools: { ...options.modelPools, strong: [second, first] } })))
    .not.toBe(deskOptionsKey(options));
  for (const invalid of [null, {}, { ...launch, mode: "scheduled" }, { ...launch, unknown: true },
    { ...launch, maxMinutes: 1201 }, { ...launch, maxMinutes: 0 }, { ...launch, maxParallel: 33 }, { ...launch, maxTokens: 0 }, { ...launch, maxWaves: 1.3 }, { ...launch, flowId: "../001" },
    { ...launch, modelPools: { middle: [] } }, { ...launch, modelPools: { ...launch.modelPools, strong: [first, first] } },
    { ...launch, modelPools: { ...launch.modelPools, strong: [{ provider: "space here", model: "x" }] } }]) {
    expect(() => parseDeskReviewOptions(invalid)).toThrow("configuration:");
  }
  expect(() => readDeskOptionsJson("{")).toThrow("JSON");
});

test("the round limit is a whole number ≥ 0; the default 5 and a single reviewer leave it out of the canonical options and the key", () => {
  expect(parseDeskReviewOptions({ ...launch, maxRounds: 8 }).maxRounds).toBe(8);
  expect(parseDeskReviewOptions({ ...launch, maxRounds: 0 }).maxRounds).toBe(0);
  expect(parseDeskReviewOptions({ ...launch, maxRounds: DEFAULT_REVIEW_MAX_ROUNDS }).maxRounds).toBeUndefined();
  expect(parseDeskReviewOptions({ ...launch, orchestrator: false, maxRounds: 8 }).maxRounds).toBeUndefined();
  // Existing reviews keep matching: omitting the limit, or naming the default, does not change the settings key.
  expect(deskOptionsKey({ ...launch, maxRounds: DEFAULT_REVIEW_MAX_ROUNDS })).toBe(deskOptionsKey(launch));
  expect(deskOptionsKey(launch)).toBe(JSON.stringify(parseDeskReviewOptions(launch)));
  expect(deskOptionsKey({ ...launch, maxRounds: 6 })).not.toBe(deskOptionsKey(launch));
  for (const maxRounds of [-1, 1.5, "6", null]) expect(() => parseDeskReviewOptions({ ...launch, maxRounds })).toThrow("maxRounds");
});

test("--max-rounds wins over the launch settings, which win over the default; the refusal names the round, the limit and its source", () => {
  expect(resolveReviewRoundLimit({})).toEqual({ limit: 5, source: "default" });
  expect(resolveReviewRoundLimit({ launch })).toEqual({ limit: 5, source: "launch" });
  expect(resolveReviewRoundLimit({ launch: { ...launch, maxRounds: 9 } })).toEqual({ limit: 9, source: "launch" });
  expect(resolveReviewRoundLimit({ flag: "7", launch: { ...launch, maxRounds: 9 } })).toEqual({ limit: 7, source: "flag" });
  expect(resolveReviewRoundLimit({ flag: "0" })).toEqual({ limit: 0, source: "flag" });
  for (const flag of ["", "-1", "2.5", "six"]) expect(() => resolveReviewRoundLimit({ flag })).toThrow("--max-rounds");

  const ref = "https://github.com/o/r/pull/9409";
  expect(roundLimitRefusal(5, { limit: 5, source: "default" }, ref)).toBeUndefined();
  expect(roundLimitRefusal(60, { limit: 0, source: "flag" }, ref)).toBeUndefined();
  const line = roundLimitRefusal(6, { limit: 5, source: "launch" }, ref)!;
  expect(line.startsWith(ROUND_LIMIT_REFUSAL)).toBe(true);
  expect(line).not.toContain("\n");
  expect(line).toContain(`${ref} would get review round 6, over the limit of 5 (the review's launch settings)`);
  expect(line).toContain("Restart the review in Desktop with a higher round limit");
  expect(line).toContain("--max-rounds <n>");
  expect(roundLimitRefusal(3, { limit: 2, source: "flag" }, ref)).toContain("(--max-rounds)");
  expect(roundLimitRefusal(6, { limit: 5, source: "default" }, ref)).toContain("(the default)");
});

test("only the isolated native Desktop shell consumes a per-run policy", () => {
  const env = { [DESK_OPTIONS_ENV]: JSON.stringify(launch), [DESK_REVIEW_PROJECT_ROOT]: "/project" };
  expect(deskReviewOptions(env)).toBeUndefined();
  expect(deskReviewOptions({ ...env, [DESK_REVIEW_SHELL]: "1" })).toEqual(launch);
  expect(deskReviewOptions({ ...env, [DESK_REVIEW_SHELL]: "1", [DESK_REVIEW_PROJECT_ROOT]: "relative" })).toBeUndefined();
});

test("the executor uses the most restrictive explicit time budget", () => {
  expect(deskReviewMinutes({ ...launch, mode: "auto" })).toBe(1200);
  expect(deskReviewMinutes({ ...launch, mode: "manual" })).toBe(400);
  expect(deskReviewMinutes({ ...launch, orchestrator: false })).toBe(30);
  expect(deskReviewMinutes({ ...launch, maxMinutes: 180 })).toBe(180);
  expect(deskReviewMinutes({ ...launch, maxMinutes: 180 }, 15)).toBe(15);
  expect(deskReviewMinutes({ ...launch, maxMinutes: 5 }, 15)).toBe(5);
});
