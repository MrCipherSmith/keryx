// Flow 458 AC8: `keryx review plan` runs the round's planning steps in order, writes plan.json and never dispatches.
// The steps are replaced by a fake that leaves the files the real ones leave; the plan's own reading of them is real.
// The real steps end to end, in a real git repository, are in review-plan.e2e.test.ts.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RoundRecord } from "../review/round-record";
import { PLAN_FILE, PLAN_FLAGS, nextStepOf, packagePathOf, runPlan, slicesByKind, targetKindOf, type ReviewPlan, type StepResult } from "./review-plan";
import { printReviewHelpFor } from "./review";

const realLog = console.log;
let root = "";
let pkg = "";
let out: string[] = [];
let calls: string[][] = [];

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-review-plan-"));
  pkg = path.join(root, ".metaproject", "reviews", "r2");
  await mkdir(pkg, { recursive: true });
  out = [];
  calls = [];
  console.log = (...args: unknown[]) => void out.push(args.map(String).join(" "));
});

afterEach(async () => {
  console.log = realLog;
  await rm(root, { recursive: true, force: true });
});

const BASE = "a".repeat(40);
const HEAD = "b".repeat(40);

const deltaRound = (over: Partial<RoundRecord> = {}): RoundRecord => ({
  v: 1,
  round: 2,
  source: "local-package",
  sourcesTried: [],
  previous: { reviewId: "r1", reviewedHead: BASE },
  mode: "delta",
  range: { base: BASE, head: HEAD },
  fixHunks: [{ file: "src/a/a.ts", startLine: 10, endLine: 10, findingIds: ["F1"] }],
  newHunks: [{ file: "src/c/c.ts", startLine: 1, endLine: 3 }],
  carried: [{ findingId: "F9", disposition: "closed" }],
  ...over,
});

const entry = (id: string, files: string[], extra: Record<string, unknown> = {}) => ({ id, path: `${id}.diff`, bytes: 100, files, domain: "src", split: "domain", ...extra });

type Fake = { round?: RoundRecord | undefined; slices?: unknown[]; failStep?: string; required?: string[] };

function fakeRun(fake: Fake): (args: string[]) => Promise<StepResult> {
  return async (args) => {
    calls.push(args);
    const step = args[0]!;
    if (step === fake.failStep) return { stdout: "", stderr: `${step} broke`, exitCode: 1 };
    if (step === "start") {
      if (fake.round !== undefined) await writeFile(path.join(pkg, "round.json"), `${JSON.stringify(fake.round)}\n`);
      return { stdout: `# managed review: r2\n\nmode: review-flow\npath: ${pkg}\n`, stderr: "", exitCode: 0 };
    }
    if (step === "scope") return { stdout: JSON.stringify({ files: ["src/a/a.ts", "src/c/c.ts"], counts: { changedLinesRetained: 40 } }), stderr: "", exitCode: 0 };
    if (step === "blast-radius") return { stdout: "", stderr: "graph is empty", exitCode: 1 };
    if (step === "slice") {
      await mkdir(path.join(pkg, "slices"), { recursive: true });
      const manifest = { schemaVersion: 1, maxBytes: 18000, waveBytes: 60000, source: "diff", slices: fake.slices ?? [], omissions: [], totals: { slices: 0, bytes: 0, files: 0, omittedFiles: 0, omittedBytes: 0, droppedBlocks: 0 } };
      await writeFile(path.join(pkg, "slices", "manifest.json"), `${JSON.stringify(manifest)}\n`);
      return { stdout: JSON.stringify(manifest), stderr: "", exitCode: 0 };
    }
    if (step === "required") return { stdout: JSON.stringify({ required: fake.required ?? ["review-logic", "review-regression", "review-style"] }), stderr: "", exitCode: 0 };
    throw new Error(`unexpected step ${step}`);
  };
}

const deps = (fake: Fake) => ({
  cwd: root,
  rejectUnknownFlags: (args: readonly string[], allowed: readonly string[]) => {
    const unknown = args.filter((a) => a.startsWith("--") && !allowed.includes(a.split("=")[0]!));
    if (unknown.length > 0) throw new Error(`Unknown option ${unknown.join(", ")}`);
  },
  run: fakeRun(fake),
});

const SPLIT = [
  entry("slice-01", ["src/a/a.ts"], { roles: ["review-logic", "review-regression", "review-security-code"], depth: "deep", kind: "fix", findingIds: ["F1"] }),
  entry("slice-02", ["src/c/c.ts"], { roles: ["review-logic", "review-style"], depth: "light", kind: "new" }),
];

const readPlan = async (): Promise<ReviewPlan> => JSON.parse(await readFile(path.join(pkg, PLAN_FILE), "utf8"));

test("a delta round: the steps run in order, plan.json carries the round, both slice kinds, the roster and the estimate, and nothing is dispatched", async () => {
  await runPlan(["--target", "https://github.com/o/r/pull/7", "--head", HEAD, "--host", "claude-code", "--json"], deps({ round: deltaRound(), slices: SPLIT }));
  expect(calls.map((call) => call[0])).toEqual(["start", "scope", "blast-radius", "slice", "required"]);
  expect(calls[0]).toEqual(["start", "--target", "pr", "--target-ref", "https://github.com/o/r/pull/7", "--head", HEAD, "--host", "claude-code"]);
  // A delta round is scoped and sliced over the previous reviewed head, whatever --ref said; slice reads the range from round.json.
  // --head pins the scope too: the diff ends at that commit, not at the working tree.
  expect(calls[1]).toEqual(["scope", "--json", "--ref", BASE, "--head", HEAD]);
  expect(calls[3]).toEqual(["slice", "--package", pkg, "--head", HEAD, "--host", "claude-code", "--json"]);
  expect(calls[4]).toEqual(["required", "--depth", "auto", "--scope", path.join(pkg, "scope.json"), "--package", pkg, "--json"]);

  const plan = await readPlan();
  expect(plan).toMatchObject({ v: 1, package: pkg, target: { kind: "pr", base: BASE, head: HEAD }, round: { number: 2, mode: "delta", previous: "r1", fixHunks: 1, newHunks: 1, carried: 1 }, next: "dispatch", overThreshold: false });
  expect(plan.slices.fix.map((s) => s.id)).toEqual(["slice-01"]);
  expect(plan.slices.fix[0]).toMatchObject({ findingIds: ["F1"], roles: ["review-logic", "review-regression", "review-security-code"] });
  expect(plan.slices.new.map((s) => s.id)).toEqual(["slice-02"]);
  expect(plan.roster).toEqual(["review-logic", "review-regression", "review-style"]);
  expect(plan.dispatches).toBeGreaterThan(0);
  expect(plan.minutes.max).toBeGreaterThanOrEqual(plan.minutes.min);
  expect(plan.split?.fix.slices).toBe(1);
  expect(plan.split?.new.slices).toBe(1);
  expect(plan.warnings[0]).toContain("blast radius not computed");
  expect(JSON.parse(out.join("\n")).planKey).toBe(plan.planKey);
  expect(existsSync(path.join(pkg, "scope-files.json"))).toBe(true);
});

test("a first round: the resolved merge base drives scope and slice, and the human summary is short", async () => {
  await runPlan(["--target", "feature/x", "--ref", "origin/main"], deps({ round: deltaRound({ mode: "first", round: 1, previous: null, range: { base: "c".repeat(40), head: HEAD }, fixHunks: [], newHunks: [] }), slices: [entry("slice-01", ["src/a/a.ts"], { roles: ["review-logic"], depth: "deep" })] }));
  // --ref is also the base `review start` reads the merge-base from (a merged PR's merge-base with origin/main is its head).
  expect(calls[0]).toEqual(["start", "--target", "branch", "--target-ref", "feature/x", "--base", "origin/main"]);
  expect(calls[1]).toEqual(["scope", "--json", "--ref", "c".repeat(40)]);
  expect(calls[3]).toEqual(["slice", "--package", pkg, "--ref", "c".repeat(40), "--json"]);
  const plan = await readPlan();
  expect(plan.round.mode).toBe("first");
  expect(plan.slices.fix).toEqual([]);
  expect(plan.slices.new.length).toBe(1);
  expect(plan.split).toBeUndefined();
  const text = out.join("\n");
  expect(text).toContain("slices: fix 0, new 1");
  expect(text).toContain("next: dispatch");
  expect(text.split("\n").length).toBeLessThan(14);
});

test("over the operator threshold the next step is the plan confirmation, until it is recorded", async () => {
  await writeFile(path.join(root, "routing.config.json"), `${JSON.stringify({ reviewPlan: { maxDispatches: 1 } })}\n`);
  await runPlan(["--target", "feature/x", "--ref", "origin/main"], deps({ slices: SPLIT.map((s) => ({ ...(s as object), kind: undefined, findingIds: undefined })) }));
  const plan = await readPlan();
  expect(plan.overThreshold).toBe(true);
  expect(plan.next).toBe("confirm plan (card review_confirm_plan / keryx review confirm-plan)");
  expect(nextStepOf({ overThreshold: true }, true)).toBe("dispatch");
  expect(nextStepOf({ overThreshold: false }, false)).toBe("dispatch");
});

test("a failing step stops the plan with the step named; nothing is written and nothing later runs", async () => {
  await expect(runPlan(["--target", "feature/x"], deps({ failStep: "scope" }))).rejects.toThrow(/`review scope` failed \(exit 1\).*scope broke/s);
  expect(calls.map((call) => call[0])).toEqual(["start", "scope"]);
  expect(existsSync(path.join(pkg, PLAN_FILE))).toBe(false);
  calls = [];
  await expect(runPlan(["--target", "feature/x"], deps({ failStep: "start" }))).rejects.toThrow(/`review start` failed/);
});

test("--memory-query and --unattended reach `review start` as given (start keeps its own terminal gate for --unattended)", async () => {
  await runPlan(["--target", "feature/x", "--ref", "origin/main", "--memory-query", "review rounds", "--unattended"], deps({ slices: [] }));
  expect(calls[0]).toEqual(["start", "--target", "branch", "--target-ref", "feature/x", "--base", "origin/main", "--memory-query", "review rounds", "--unattended"]);
  expect(PLAN_FLAGS).toEqual(expect.arrayContaining(["--memory-query", "--unattended"]));
});

test("--max-rounds reaches `review start`, and start's round-limit refusal stops the plan with its line", async () => {
  await runPlan(["--target", "https://github.com/o/r/pull/7", "--head", HEAD, "--max-rounds", "8"], deps({ round: deltaRound(), slices: SPLIT }));
  expect(calls[0]).toEqual(["start", "--target", "pr", "--target-ref", "https://github.com/o/r/pull/7", "--head", HEAD, "--max-rounds", "8"]);
  expect(PLAN_FLAGS).toContain("--max-rounds");
  calls = [];
  // The accepted run above wrote its plan into the shared fixture package; the refused run must be judged on its own.
  await rm(path.join(pkg, PLAN_FILE), { force: true });
  const line = "Round limit reached: https://github.com/o/r/pull/7 would get review round 6, over the limit of 5 (the default); no review package was created.";
  const refused = async (args: string[]): Promise<StepResult> => {
    calls.push(args);
    return { stdout: "", stderr: line, exitCode: 1 };
  };
  await expect(runPlan(["--target", "https://github.com/o/r/pull/7", "--head", HEAD], { ...deps({}), run: refused })).rejects.toThrow(line);
  expect(calls.map((call) => call[0])).toEqual(["start"]);
  expect(existsSync(path.join(pkg, PLAN_FILE))).toBe(false);
});

test("--target is required, unknown flags are refused, --help prints usage and runs nothing", async () => {
  await expect(runPlan([], deps({}))).rejects.toThrow(/needs --target/);
  await expect(runPlan(["--target", "x", "--bogus"], deps({}))).rejects.toThrow(/Unknown option/);
  await runPlan(["--help"], deps({}));
  expect(out.join("\n")).toContain("keryx review plan --target <pr-url|branch>");
  expect(calls).toEqual([]);
  expect(PLAN_FLAGS).toContain("--head");
});

test("small readers: target kind, the package path of start's output, slices by kind", () => {
  expect(targetKindOf("https://github.com/o/r/pull/12")).toBe("pr");
  expect(targetKindOf("o/r#12")).toBe("pr");
  expect(targetKindOf("12")).toBe("pr");
  expect(targetKindOf("feat/review-delta-rounds")).toBe("branch");
  expect(packagePathOf("a\npath: .metaproject/reviews/r2\nb", root)).toBe(path.join(root, ".metaproject/reviews/r2"));
  expect(packagePathOf("nothing", root)).toBeUndefined();
  expect(slicesByKind({ slices: SPLIT as never }).fix.length).toBe(1);
  expect(slicesByKind({ slices: [{ ...(SPLIT[1] as object), retryOf: ["slice-02"] }] as never })).toEqual({ fix: [], new: [] });
});

test("review plan has its own help entry", () => {
  printReviewHelpFor(["plan"]);
  expect(out.join("\n")).toContain("keryx review plan --target");
});

test("Desktop resume keeps the original round and reviewer evidence before reapproval", async () => {
  const envKeys = ["KERYX_DESK_REVIEW_SHELL", "KERYX_DESK_REVIEW_RESUME_PACKAGE", "KERYX_DESK_REVIEW_PROJECT_ROOT", "KERYX_DESK_REVIEW_OPTIONS"] as const;
  const saved = envKeys.map(key => process.env[key]);
  const target = "https://github.com/o/r/pull/7";
  try {
    process.env.KERYX_DESK_REVIEW_SHELL = "1";
    process.env.KERYX_DESK_REVIEW_RESUME_PACKAGE = "r2";
    process.env.KERYX_DESK_REVIEW_PROJECT_ROOT = root;
    delete process.env.KERYX_DESK_REVIEW_OPTIONS;
    await mkdir(path.join(pkg, "slices"), { recursive: true });
    await mkdir(path.join(pkg, "raw"), { recursive: true });
    await mkdir(path.join(pkg, "drivers"), { recursive: true });
    const targetRecord = { kind: "pr", ref: target, base: BASE, head: HEAD };
    await writeFile(path.join(pkg, "manifest.json"), JSON.stringify({ reviewId: "r2", status: "draft", target: targetRecord }));
    const round = deltaRound();
    await writeFile(path.join(pkg, "round.json"), JSON.stringify(round));
    const slices = [entry("slice-01", ["src/a.ts"], { roles: ["review-logic"], depth: "light" }), entry("slice-02", ["src/b.ts"], { roles: ["review-logic"], depth: "light" })];
    const manifest = { schemaVersion: 1, maxBytes: 100, waveBytes: 100, source: "diff", slices, omissions: [], totals: {} };
    await writeFile(path.join(pkg, "slices", "manifest.json"), JSON.stringify(manifest));
    for (const slice of slices) await writeFile(path.join(pkg, "slices", slice.path), `diff --git a/${slice.files[0]} b/${slice.files[0]}\n+added\n`);
    await writeFile(path.join(pkg, "scope-files.json"), JSON.stringify({ files: ["src/a.ts", "src/b.ts"], changedLines: 2 }));
    await writeFile(path.join(pkg, "drivers", "review-logic-w1.json"), JSON.stringify({ reviewer: "review-logic", wave: 1, slices: ["slice-01"], result: "raw/review-logic-w1.txt" }));
    const raw = 'STATUS: DONE\nREVIEW_RESULT: {"reviewer":"review-logic","status":"DONE","slices":["slice-01"],"findings":[]}\n';
    await writeFile(path.join(pkg, "raw", "review-logic-w1.txt"), raw);
    const oldQueue = JSON.stringify({ calls: [], assignments: [] });
    await writeFile(path.join(pkg, "desktop-dispatch.json"), oldQueue);
    await writeFile(path.join(pkg, PLAN_FILE), JSON.stringify({ v: 1, package: pkg, target: targetRecord, round: { number: 2, range: round.range }, warnings: [] }));
    await writeFile(path.join(root, "routing.config.json"), JSON.stringify({ reviewPlan: { maxDispatches: 1 } }));
    await runPlan(["--target", target, "--ref", BASE, "--head", HEAD, "--host", "keryx-shell", "--json"], deps({}));
    expect(calls).toEqual([]);
    expect(await readFile(path.join(pkg, "round.json"), "utf8")).toBe(JSON.stringify(round));
    expect(await readFile(path.join(pkg, "raw", "review-logic-w1.txt"), "utf8")).toBe(raw);
    expect(await readFile(path.join(pkg, "desktop-dispatch.json"), "utf8")).toBe(oldQueue);
    expect((await readPlan()).next).toContain("confirm plan");
  } finally {
    envKeys.forEach((key, index) => { if (saved[index] === undefined) delete process.env[key]; else process.env[key] = saved[index]; });
  }
});

test("standalone plan uses an explicitly configured bounded auto policy for a large pinned review", async () => {
  const target = "https://github.com/o/r/pull/7";
  for (const role of ["review-logic", "review-style", "review-clean-code"]) {
    const dir = path.join(root, ".metaproject", "skills", "gdskills", "review", role);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "SKILL.md"), `---\nname: ${role}\ndescription: fixture\n---\n`);
  }
  await writeFile(path.join(pkg, "round-roles.json"), JSON.stringify({ enabled: ["review-style", "review-clean-code"] }));
  await writeFile(path.join(pkg, "manifest.json"), JSON.stringify({ reviewId: "r2", status: "draft", target: { kind: "pr", ref: target, base: BASE, head: HEAD } }));
  await writeFile(path.join(root, "routing.config.json"), JSON.stringify({ reviewPlan: { autoApprove: true } }));
  const slices = Array.from({ length: 600 }, (_, i) => ({ ...entry(`slice-${i}`, [`src/f${i}.ts`]), bytes: 18000 }));
  await runPlan(["--target", target, "--ref", BASE, "--head", HEAD, "--host", "claude-code", "--json"], deps({ round: deltaRound({ mode: "first", round: 1, previous: null, fixHunks: [], newHunks: [] }), slices }));
  const plan = await readPlan();
  expect(plan.dispatches).toBeGreaterThan(160);
  expect(plan.next).toBe("dispatch");
  const authorization = JSON.parse(await readFile(path.join(pkg, "plan-confirmation.json"), "utf8"));
  expect(authorization).toMatchObject({ confirmedVia: "auto-policy", autoPolicy: "project-auto", target: { ref: target, base: BASE, head: HEAD } });
});
