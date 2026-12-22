import { expect, test } from "bun:test";
import { deskOptionsKey, type DeskReviewOptions } from "../../../../src/review/desk-run-options";
import { assertReviewLaunch, attemptPrRound, describeLaunchSettings, describeRoundLimit, restartLaunchOptions, restartRoundLimit, sessionDefaultReviewOptions, withRoundLimit, REVIEW_SKILL_PATH, reviewContinueTurn, reviewLaunchReceipt, REVIEW_POOLS_RULE, reviewStartTurn, reviewStateOpenCommand } from "./reviewTurn";
import type { DeskRunSnapshot } from "../../../../src/review/desk-run-types";

const key = { repo: "Org/Project", repositoryId: "RID", viewer: "Me", number: 12 };
const revision = { baseSha: "b".repeat(40), headSha: "a".repeat(40) };
const url = "https://github.com/Org/Project/pull/12";
const options: DeskReviewOptions = {
  mode: "auto", adaptive: true, maxParallel: 4, maxMinutes: 30, maxTokens: 200000, flowId: "524",
  modelPools: { strong: [{ provider: "anthropic", model: "opus" }], middle: [], light: [{ provider: "openai", model: "mini" }] },
};

test("launch rechecks access-verified state and the exact GitHub range", () => {
  const review = { ...revision, number: key.number, open: true };
  const snapshot: DeskRunSnapshot = { version: 1, runs: [], review };
  expect(() => assertReviewLaunch(snapshot, revision, false)).not.toThrow();
  expect(() => assertReviewLaunch(snapshot, { ...revision, headSha: "c".repeat(40) }, false)).toThrow("stale:");
  expect(() => assertReviewLaunch({ ...snapshot, review: { ...review, open: false } }, revision, false)).toThrow("stale:");
  const withBadge = (localReview: NonNullable<DeskRunSnapshot["review"]>["localReview"]): DeskRunSnapshot => ({
    ...snapshot, review: { ...review, localReview },
  });
  expect(() => assertReviewLaunch(withBadge({ active: true, ready: false }), revision, false)).toThrow("already running");
  expect(() => assertReviewLaunch(withBadge({ active: false, ready: false, runState: "interrupted" }), revision, true)).toThrow("Resume");
  const ready = withBadge({ active: false, ready: true, source: "session" });
  expect(() => assertReviewLaunch(ready, revision, false)).toThrow("already has a result");
  expect(() => assertReviewLaunch(ready, revision, true)).not.toThrow();
  expect(() => assertReviewLaunch(withBadge({ active: false, ready: false, outdated: { headSha: revision.headSha, state: "completed" } }), revision, false)).not.toThrow();
});

test("a fresh restart is not refused for an interrupted round or an existing result, but still is while a review runs", () => {
  const review = { ...revision, number: key.number, open: true };
  const withBadge = (localReview: NonNullable<DeskRunSnapshot["review"]>["localReview"]): DeskRunSnapshot => ({
    version: 1, runs: [], review: { ...review, localReview },
  });
  expect(() => assertReviewLaunch(withBadge({ active: false, ready: false, runState: "interrupted" }), revision, true, true)).not.toThrow();
  expect(() => assertReviewLaunch(withBadge({ active: false, ready: true, source: "session" }), revision, false, true)).not.toThrow();
  expect(() => assertReviewLaunch(withBadge({ active: true, ready: false }), revision, true, true)).toThrow("already running");
  expect(() => assertReviewLaunch({ version: 1, runs: [], review: { ...review, headSha: "c".repeat(40) } }, revision, true, true)).toThrow("stale:");
});

test("a restart's state open command carries --fresh; other starts do not", () => {
  expect(reviewStateOpenCommand({ key, revision, sessionId: "s1", fresh: true })).toMatch(/ --source desktop --fresh$/);
  expect(reviewStartTurn({ key, revision, sessionId: "s1", fresh: true })).toContain("--fresh");
  expect(reviewStateOpenCommand({ key, revision, sessionId: "s1" })).not.toContain("--fresh");
  // The transcript receipt still reads a restart's turn.
  expect(reviewLaunchReceipt(reviewStartTurn({ key, revision, sessionId: "s1", options, fresh: true }))?.headSha).toBe(revision.headSha);
});

test("AC5 the start turn names the skill, the PR, the reviewed range and the exact state open command", () => {
  const text = reviewStartTurn({ key, revision, sessionId: "nav-session", options });
  const settings = deskOptionsKey(options);
  expect(text.split("\n")).toEqual([
    `Review pull request ${url} with the review-orchestrator skill (${REVIEW_SKILL_PATH}).`,
    "This is a Desktop review: keep its state with `keryx review state` as the skill's \"Desktop review state\" section says (a copy of the skill without that section is older than this keryx: follow `keryx review state --help` instead). " + REVIEW_POOLS_RULE,
    `Review this revision: base ${revision.baseSha}, head ${revision.headSha}.`,
    `First run: keryx review state open --pr ${url} --base ${revision.baseSha} --head ${revision.headSha} --viewer Me --session nav-session --settings '${settings}' --source desktop`,
    "Launch settings: mode auto; adaptive on; max parallel 4; round limit 5; limits 30 min, 200000 tokens; models strong anthropic/opus / light openai/mini; Flow 524.",
  ]);
  expect(REVIEW_SKILL_PATH).toBe(".metaproject/skills/gdskills/review/review-orchestrator/SKILL.md");
});

test("the pools rule is said only when the launch has pools, so a stale skill copy cannot drop them", () => {
  expect(REVIEW_POOLS_RULE).toContain("`expected_model`");
  const none = { ...options, modelPools: { strong: [], middle: [], light: [] } };
  expect(reviewStartTurn({ key, revision, sessionId: "s1", options: none })).not.toContain(REVIEW_POOLS_RULE);
  expect(reviewStartTurn({ key, revision, sessionId: "s1" })).not.toContain(REVIEW_POOLS_RULE);
  expect(reviewStartTurn({ key, revision, sessionId: "s1", options: { ...options, orchestrator: false } })).not.toContain(REVIEW_POOLS_RULE);
});

test("single reviewer runs the review directly and still records the managed round", () => {
  const text = reviewStartTurn({ key, revision, sessionId: "s1", options: { ...options, orchestrator: false } });
  expect(text).toContain("as the single reviewer");
  expect(text).not.toContain("review-orchestrator");
  expect(text).toContain("keryx review state open");
});

test("the generated request shows exact launch facts immediately, including the raw revision and original request", () => {
  const request = "Review this migration.\nCheck the generated schema as well.";
  const team = reviewStartTurn({ key, revision, sessionId: "s1", options, request });
  expect(reviewLaunchReceipt(team)).toEqual({
    pr: "Org/Project #12", ...revision, mode: "Auto", reviewers: "Up to 4 in parallel · total set by the plan",
    limits: `30 min · ${(200000).toLocaleString()} tokens · Round limit 5`, publication: "Automatic publication off", request,
  });
  expect(reviewLaunchReceipt(reviewStartTurn({ key, revision, sessionId: "s1", options: { ...options, maxRounds: 0 } }))?.limits).toContain("No round limit");
  const solo = reviewStartTurn({ key, revision, sessionId: "s2", options: { ...options, mode: "manual", orchestrator: false } });
  expect(reviewLaunchReceipt(solo)).toMatchObject({ mode: "Manual", reviewers: "1 reviewer" });
  expect(reviewLaunchReceipt(`Review pull request ${url} for me`)).toBeUndefined();
});

test("the start turn carries the user's request and is never truncated", () => {
  const request = "Сделай адаптивное ревью ".repeat(200).trim();
  const text = reviewStartTurn({ key, revision, sessionId: "s1", options, request: `  ${request}  ` });
  expect(text.endsWith(`\nRequest: ${request}`)).toBe(true);
  expect(text).toContain(reviewStateOpenCommand({ key, revision, sessionId: "s1", options }));
});

test("no options and no viewer: defaults, no --settings and no --viewer", () => {
  const bare = { ...key, viewer: "" };
  const text = reviewStartTurn({ key: bare, revision, sessionId: "s1" });
  expect(text).toContain(`First run: keryx review state open --pr ${url} --base ${revision.baseSha} --head ${revision.headSha} --session s1 --source desktop\n`);
  expect(text).toContain("Launch settings: defaults.");
  expect(text).not.toContain("Request:");
});

test("an explicit settings key wins and a quote in it stays one shell word", () => {
  expect(reviewStateOpenCommand({ key, revision, sessionId: "s1", settingsKey: "it's" })).toContain(`--settings 'it'\\''s' --source desktop`);
});

test("launch settings describe a single-reviewer run without limits or models", () => {
  expect(describeLaunchSettings({ mode: "manual", orchestrator: false, adaptive: false, autoPublish: true, modelPools: { strong: [], middle: [], light: [] } }))
    .toBe("mode manual; single reviewer; no limits; models: session default; publish automatically; no Flow");
});

test("launch settings name the round limit: the default 5, a raised one, or none", () => {
  expect(describeLaunchSettings(options)).toContain("; round limit 5;");
  expect(describeLaunchSettings({ ...options, maxRounds: 8 })).toContain("; round limit 8;");
  expect(describeLaunchSettings({ ...options, maxRounds: 0 })).toContain("; no round limit;");
  expect(describeRoundLimit(undefined)).toBe("round limit 5");
});

test("Restart starts from the saved round limit, and allows one more round once the PR round has reached it", () => {
  expect(attemptPrRound({ prRound: 6 })).toBe(6);
  for (const absent of [{}, { prRound: "6" }, { prRound: 0 }, null, undefined]) expect(attemptPrRound(absent)).toBeUndefined();
  // No PR round known (an older CLI): the saved limit, for the operator to edit.
  expect(restartRoundLimit(options, undefined)).toEqual({ saved: 5, initial: 5, reached: false });
  expect(restartRoundLimit(undefined, 3)).toEqual({ saved: 5, initial: 5, reached: false });
  // Reached: round + 1, so the restarted round is allowed.
  expect(restartRoundLimit(options, 5)).toEqual({ saved: 5, initial: 6, reached: true });
  expect(restartRoundLimit({ ...options, maxRounds: 3 }, 6)).toEqual({ saved: 3, initial: 7, reached: true });
  // No limit is never reached.
  expect(restartRoundLimit({ ...options, maxRounds: 0 }, 40)).toEqual({ saved: 0, initial: 0, reached: false });
  // The default stays out of the settings, so the settings key of an unchanged restart is unchanged.
  expect(withRoundLimit({ ...options, maxRounds: 8 }, 5)).toEqual(options);
  expect(deskOptionsKey(withRoundLimit(options, 5))).toBe(deskOptionsKey(options));
  expect(withRoundLimit(options, 6).maxRounds).toBe(6);
  expect(withRoundLimit(options, 0).maxRounds).toBe(0);
});

test("Restart without saved settings builds them from the launch defaults plus the round limit", () => {
  expect(restartLaunchOptions(undefined, 5)).toBeUndefined();
  const raised = restartLaunchOptions(undefined, 6);
  expect(raised).toEqual({ mode: "auto", adaptive: true, modelPools: { strong: [], middle: [], light: [] }, maxRounds: 6 });
  expect(restartLaunchOptions(undefined, 0)?.maxRounds).toBe(0);
  expect(raised).toEqual(withRoundLimit(sessionDefaultReviewOptions(), 6));
  // Saved settings keep everything else, and the default stays out.
  expect(restartLaunchOptions({ ...options, maxRounds: 8 }, 5)).toEqual(options);
  expect(restartLaunchOptions(options, 7)).toEqual({ ...options, maxRounds: 7 });
});

test("AC7 the continue turn names the review id and state show, with the user's note", () => {
  expect(reviewContinueTurn({ key, note: "  Look at the migration again.  " }).split("\n")).toEqual([
    `Continue the Desktop review of ${url} in this session (review org-project-12-me).`,
    "Run `keryx review state show --review org-project-12-me`, take the round's package and carry on from the step its state names; do not start a new package for the same head.",
    "Look at the migration again.",
  ]);
});

test("the continue turn of a link names the attempt and its revision and falls back to opening the round", () => {
  const attemptId = "0b9f6c1e-4a2d-4c6b-9e1f-3a5d7c9e1b2a";
  const lines = reviewContinueTurn({ key, note: "Go on.", attemptId, revision, sessionId: "nav-session" }).split("\n");
  expect(lines).toEqual([
    `Continue the Desktop review of ${url} in this session (review org-project-12-me).`,
    `Attempt ${attemptId} revision: base ${revision.baseSha}, head ${revision.headSha}.`,
    "Run `keryx review state show --review org-project-12-me`, take the round's package and carry on from the step its state names; do not start a new package for the same head.",
    `If \`state show\` reports no review, run \`${reviewStateOpenCommand({ key, revision, sessionId: "nav-session" })}\` and continue the earlier Desktop attempt ${attemptId} (its findings: \`keryx review desk-run status --json --repo Org/Project --repository-id RID --viewer Me --number 12 --id ${attemptId}\`).`,
    "Go on.",
  ]);
  expect(lines[3]).toContain(`keryx review state open --pr ${url} --base ${revision.baseSha} --head ${revision.headSha} --viewer Me --session nav-session --source desktop`);
});

test("the continue turn of a viewer-less key uses the id without an account and no note line", () => {
  const text = reviewContinueTurn({ key: { ...key, viewer: "" } });
  expect(text).toContain("(review org-project-12)");
  expect(text).toContain("keryx review state show --review org-project-12`");
  expect(text.split("\n")).toHaveLength(2);
});

test("an update round's state open reopens a closed Review; a start does not", () => {
  expect(reviewStateOpenCommand({ key, revision, sessionId: "s1", reopen: true })).toMatch(/ --source desktop --reopen$/);
  expect(reviewStateOpenCommand({ key, revision, sessionId: "s1" })).not.toContain("--reopen");
  expect(reviewStartTurn({ key, revision, sessionId: "s1", reopen: true })).toContain("--reopen");
});

test("a new round opened by a review re-request on an unchanged head carries the request time to state open", () => {
  const at = "2026-12-22T10:00:00.000Z";
  const command = reviewStateOpenCommand({ key, revision, sessionId: "s1", reopen: true, requestedAt: at });
  expect(command).toMatch(new RegExp(` --source desktop --reopen --requested-at ${at}$`));
  expect(reviewStateOpenCommand({ key, revision, sessionId: "s1", reopen: true })).not.toContain("--requested-at");
  const text = reviewStartTurn({ key, revision, sessionId: "s1", reopen: true, requestedAt: at });
  expect(text).toContain(`--requested-at ${at}`);
  expect(reviewLaunchReceipt(text)).toMatchObject({ headSha: revision.headSha });
});

test("an update round's turn says it updates the same Review as a delta from the reviewed head; a start says nothing of it", () => {
  const reviewed = "c".repeat(40);
  const text = reviewStartTurn({ key, revision, sessionId: "s1", options, reopen: true, updateFrom: reviewed });
  const lines = text.split("\n");
  expect(lines).toHaveLength(6);
  expect(lines[4]).toMatch(/^Launch settings: /);
  const rule = lines[5]!;
  expect(rule).toMatch(/^Update: /);
  expect(rule).toContain(`the Review that read ${reviewed}`);
  expect(rule).toContain(`keryx review plan --target ${url} --head ${revision.headSha}`);
  expect(rule).toContain("never `--target branch`, never `--no-prior-round`");
  expect(rule).toContain("fixed since the last round, still open, new");
  // The receipt still reads the launch, and the rule is not shown as the user's request.
  expect(reviewLaunchReceipt(text)).toMatchObject({ pr: "Org/Project #12", headSha: revision.headSha, request: "" });
  const asked = reviewStartTurn({ key, revision, sessionId: "s1", options, updateFrom: reviewed, request: "look at the store\nand the form" });
  expect(reviewLaunchReceipt(asked)?.request).toBe("look at the store\nand the form");

  expect(reviewStartTurn({ key, revision, sessionId: "s1", options })).not.toContain("Update: ");
  // The same head is not an update: there is no delta to plan.
  expect(reviewStartTurn({ key, revision, sessionId: "s1", options, updateFrom: revision.headSha })).not.toContain("Update: ");
});
