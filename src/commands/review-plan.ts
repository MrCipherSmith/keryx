// `keryx review plan` (flow 458, AC8): the round plan in one command. It runs start (with round detection), scope,
// blast-radius, slice, required and estimate, writes <package>/plan.json and prints a short summary. It never dispatches.
// Each step is the real subcommand (`run` re-enters the review command, so flags and refusals are the ones the steps have
// on their own); only the plan's own reading of their results lives here.

import { existsSync } from "node:fs";
import { readFile, readdir, rm } from "node:fs/promises";
import path from "node:path";
import { printedPath, shellWord } from "../lib/shell-quote";
import { printText } from "../lib/terminal-print";
import { terminalSafeLines } from "../lib/terminal-safe";
import { optionValue } from "../lib/args";
import { writeFileAtomic } from "../lib/fs";
import { autoConfirmPlan, estimatePackage, planConfirmed, readPlanConfirmation, type RoundEstimate, CONFIRM_PLAN_TOOL } from "../review/estimate";
import { catchUpFiles, readPriorFindings, readRoundRecord, renderRoundLine, type RoundRecord } from "../review/round-record";
import { isDeltaRound } from "../review/round-split";
import { REGRESSION_ROLE } from "../review/slice-routing";
import type { SliceEntry, SliceManifest } from "../review/slice";
import { DESK_REVIEW_RESUME_PACKAGE, DESK_REVIEW_SHELL, deskReviewOptions } from "../review/autonomous-profile";
import { collectDesktopPlanContext, prepareDesktopDispatch } from "./review-plan-desktop";
import { REVIEW_HOSTS } from "../review/host-profile";
import { requiredSlices } from "../review/waves";
import { writeWaveDrivers } from "../review/wave-drivers";
import { isReviewPackageDir, reviewsRoot } from "../review/package-location";
import { reviewNext } from "../review/review-next";
import { readPrContext } from "../review/context-collect";
import type { ManagedReviewManifest } from "../review/types";

export const PLAN_FILE = "plan.json";
export const PLAN_FLAGS = ["--target", "--ref", "--head", "--host", "--memory-query", "--unattended", "--max-rounds", "--pass", "--json", "--help", "-h"] as const;

/** What one re-entered review subcommand did: its stdout, stderr and exit code. */
export type StepResult = { stdout: string; stderr: string; exitCode: number };
export type PlanDeps = {
  rejectUnknownFlags: (args: readonly string[], allowed: readonly string[], usage: string) => void;
  /** Runs `keryx review <args>` and captures what it printed. */
  run: (args: string[]) => Promise<StepResult>;
  /** Where steps run: the project root (cwd). */
  cwd?: string | undefined;
};

export type PlanSlice = { id: string; files: string[]; depth?: string | undefined; roles: string[]; findingIds?: string[] | undefined };

export type ReviewPlan = {
  v: 1;
  package: string;
  target: { kind: "pr" | "branch"; ref: string; base: string | null; head: string | null };
  round: { number: number; mode: string; source: string; previous: string | null; range: { base: string | null; head: string | null }; fixHunks: number; newHunks: number; priorFindings: number; carried: number; line: string };
  slices: { fix: PlanSlice[]; new: PlanSlice[]; secondLook?: PlanSlice[] };
  roster: string[];
  dispatches: number;
  minutes: { min: number; max: number };
  split?: RoundEstimate["split"];
  overThreshold: boolean;
  overReasons: string[];
  planKey: string;
  warnings: string[];
  next: string;
  desktopDispatch?: string;
  launchOptions?: import("../review/desk-run-options").DeskReviewOptions;
};

export function printPlanHelp(): void {
  printText(`keryx review plan --target <pr-url|branch> [--ref <base>] [--head <sha>] [--host ${REVIEW_HOSTS.join("|")}]
                  [--memory-query "<query>"] [--unattended] [--max-rounds <n>] [--pass] [--json]

The round plan in one command; it never dispatches. Runs, in this order: \`review start\` (which finds the previous round
of the target in every source and writes round.json), \`review scope\`, \`review blast-radius --package\`,
\`review slice --package\` (a delta round slices only prevHead..head, each slice tagged fix or new),
\`review required --depth auto --scope --package\` and \`review estimate\`. Writes <package>/${PLAN_FILE}: the round, the fix and new
slices, the roster, dispatches, minutes, whether the plan is over the operator threshold and what comes next:
"dispatch", or "confirm plan (card ${CONFIRM_PLAN_TOOL} / keryx review confirm-plan)".

--target is a pull request (URL, owner/repo#n or number) or a branch. --ref is the base the diff is taken against (a first round;
a delta round uses the previous reviewed head). --head pins the commit the round reviews (scope, blast-radius and slice
read that commit, not the working tree). --host: the agent host. --memory-query and --unattended are passed to
\`review start\` as they are; --unattended is refused there at a terminal, like \`review start --unattended\`.
--max-rounds <n> is passed to \`review start\` too: a pull request round over the limit (default 5, or the Desktop launch
settings' limit; 0 = no limit) is refused there before any package exists, and the plan stops with that line.
--pass (flow 566): the round is a later pass of the previous package's round, caught up to a new head before it was
published (\`keryx review catch-up --session\`): round.json keeps that round's number; the range is still a delta from the
previous pass's head, or fallback-first when that head is not an ancestor.`);
}

/** A pull request reference (URL, `owner/repo#n`, `#n`, number) targets kind `pr`; anything else is a branch. */
export function targetKindOf(value: string): "pr" | "branch" {
  return /^https?:\/\/\S+\/pull\/\d+/.test(value) || /^[\w.-]+\/[\w.-]+#\d+$/.test(value) || /^#?\d+$/.test(value) ? "pr" : "branch";
}

function fail(step: string, result: StepResult): never {
  const detail = (result.stderr.trim() || result.stdout.trim()).split("\n").slice(-6).join("\n");
  throw new Error(`review plan: \`review ${step}\` failed (exit ${result.exitCode}); the plan stops here.\n${detail}`);
}

/** The package directory `review start` printed (`path: <dir>`). */
export function packagePathOf(startOutput: string, cwd: string): string | undefined {
  const line = startOutput.split("\n").find((entry) => entry.startsWith("path: "));
  if (line === undefined) return undefined;
  const value = line.slice("path: ".length).trim();
  return value === "" ? undefined : path.resolve(cwd, value);
}

const toPlanSlice = (entry: SliceEntry): PlanSlice => ({ id: entry.id, files: entry.files, ...(entry.depth === undefined ? {} : { depth: entry.depth }), roles: entry.roles ?? [], ...(entry.findingIds === undefined ? {} : { findingIds: entry.findingIds }) });

/** The slices of a manifest by kind: fix slices, and everything else (a first round's slices are all `new`). */
export function slicesByKind(manifest: Pick<SliceManifest, "slices">): { fix: PlanSlice[]; new: PlanSlice[]; secondLook?: PlanSlice[] } {
  const originals = manifest.slices.filter((entry) => entry.retryOf === undefined);
  const secondLook = originals.filter((entry) => entry.kind === "second-look").map(toPlanSlice);
  return {
    fix: originals.filter((entry) => entry.kind === "fix").map(toPlanSlice),
    new: originals.filter((entry) => entry.kind !== "fix" && entry.kind !== "second-look").map(toPlanSlice),
    ...(secondLook.length === 0 ? {} : { secondLook }),
  };
}

export function nextStepOf(estimate: Pick<RoundEstimate, "overThreshold">, confirmed: boolean): string {
  return estimate.overThreshold && !confirmed ? `confirm plan (card ${CONFIRM_PLAN_TOOL} / keryx review confirm-plan)` : "dispatch";
}

export function renderPlanSummary(plan: ReviewPlan, cwd: string = process.cwd()): string {
  const lines = [
    `plan: ${printedPath(cwd, plan.package)}`,
    plan.round.line,
    `slices: fix ${plan.slices.fix.length}, new ${plan.slices.new.length}${plan.slices.secondLook === undefined ? "" : `, second-look ${plan.slices.secondLook.length}`}`,
    ...(plan.split === undefined || plan.split === null ? [] : [`dispatches: fix: ${plan.split.fix.slices} slices / ${plan.split.fix.dispatches} dispatches, new: ${plan.split.new.slices} slices / ${plan.split.new.dispatches} dispatches${plan.split.secondLook === undefined ? "" : `, second-look: ${plan.split.secondLook.slices} slices / ${plan.split.secondLook.dispatches} dispatches`}`]),
    `roster (${plan.roster.length}): ${plan.roster.join(", ") || "none"}`,
    `estimate: ${plan.dispatches} dispatches, ${plan.minutes.min}-${plan.minutes.max} min${plan.overThreshold ? ` — over threshold (${plan.overReasons.join("; ")})` : ""}`,
    ...plan.warnings.map((warning) => `warning: ${warning}`),
    `next: ${plan.next}`,
    ...(plan.desktopDispatch ? [`Read ${printedPath(cwd, plan.desktopDispatch)} with read_file and pass each path in assignments to spawn_subagent as its sole assignment argument. All payloads passed dispatch-check.`] : []),
    `written: ${printedPath(cwd, path.join(plan.package, PLAN_FILE))}`,
  ];
  return terminalSafeLines(lines);
}

/** Resume from persisted evidence: never recreate the round, scope, slices or prior results. */
async function resumeDesktopPlan(input: { dir: string; cwd: string; target: string; base: string; head: string;
  options: NonNullable<ReturnType<typeof deskReviewOptions>> | undefined; deps: PlanDeps; json: boolean }): Promise<void> {
  const { dir, cwd, target, base, head, options, deps } = input;
  const prior = JSON.parse(await readFile(path.join(dir, PLAN_FILE), "utf8")) as ReviewPlan;
  if (prior.v !== 1 || prior.target?.ref !== target || prior.target.base !== base || prior.target.head !== head || !prior.round) {
    throw new Error("The saved review plan does not match the pinned pull request.");
  }
  const queueExists = existsSync(path.join(dir, "desktop-dispatch.json"));
  const next = await reviewNext({ packageDir: dir, apply: true });
  const manifestPath = path.join(dir, "slices", "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as SliceManifest;
  const estimate = await estimatePackage(dir);
  const roleNames = estimate.perRole.map(entry => entry.role);
  const driverDir = path.join(dir, "drivers");
  const existingDrivers = (await readdir(driverDir).catch(() => [])).filter(name => /-w\d+\.json$/.test(name));
  if (!existingDrivers.length) {
    const raws = await readdir(path.join(dir, "raw")).catch(() => []);
    if (raws.some(name => name.endsWith(".txt"))) throw new Error("Cannot resume a review with raw results but no original drivers; preserve the original package and repair its drivers.");
  }
  // Rebuild drivers only after next reconciled the original evidence; the previous queue remains available for exact reuse.
  const drivers = await writeWaveDrivers({ packageDir: dir, manifest, sliceDir: path.dirname(manifestPath), reviewers: roleNames });
  const warnings = [...(prior.warnings ?? []), ...next.blocked.map(item => `${item.reviewer}: ${item.message}`),
    ...next.notRun.map(item => `${item.reviewer}: ${item.reason}`)];
  const confirmed = planConfirmed(dir, estimate);
  const plan: ReviewPlan = { ...prior, ...(options ? { launchOptions: options } : {}), package: dir,
    slices: slicesByKind(manifest), roster: roleNames, dispatches: estimate.dispatches, minutes: estimate.minutes,
    ...(estimate.split ? { split: estimate.split } : {}), overThreshold: estimate.overThreshold,
    overReasons: estimate.overReasons, planKey: estimate.planKey, warnings, next: nextStepOf(estimate, confirmed) };
  delete plan.desktopDispatch;
  await writeFileAtomic(path.join(dir, PLAN_FILE), `${JSON.stringify(plan, null, 2)}\n`);
  if (plan.next === "dispatch") {
    const context = await readPrContext(dir) ?? await collectDesktopPlanContext(target, head, dir, deps.run);
    if (context.headSha !== head) throw new Error("The preserved PR context does not match the pinned head.");
    plan.desktopDispatch = await prepareDesktopDispatch(cwd, plan, base, manifest, drivers, context, deps.run, options,
      queueExists ? next.dispatches : undefined);
    await writeFileAtomic(path.join(dir, PLAN_FILE), `${JSON.stringify(plan, null, 2)}\n`);
  }
  if (input.json) console.log(JSON.stringify(plan, null, 2));
  else printText(renderPlanSummary(plan, cwd));
}

export async function runPlan(args: string[], deps: PlanDeps): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    printPlanHelp();
    return;
  }
  deps.rejectUnknownFlags(args, PLAN_FLAGS, "plan");
  const deskOptions = deskReviewOptions();
  if (deskOptions?.orchestrator === false) throw new Error("Review planning is unavailable in a Desktop single-reviewer run.");
  const target = optionValue(args, "--target");
  if (target === undefined || target.trim() === "") throw new Error("review plan needs --target <pr-url|branch>. See `keryx review plan --help`.");
  const base = optionValue(args, "--ref");
  const head = optionValue(args, "--head");
  const host = optionValue(args, "--host");
  const cwd = deps.cwd ?? process.cwd();
  const kind = targetKindOf(target);
  const warnings: string[] = [];

  const desktopMode = process.env[DESK_REVIEW_SHELL] === "1" && host === "keryx-shell" && kind === "pr" && head && base;
  const resumeId = desktopMode ? process.env[DESK_REVIEW_RESUME_PACKAGE] : undefined;
  if (resumeId && base && head) {
    const dir = path.join(reviewsRoot(cwd), resumeId);
    if (!/^[\w.-]+$/.test(resumeId) || !isReviewPackageDir(dir, cwd)) throw new Error("The preserved review package is unavailable.");
    const saved = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")) as ManagedReviewManifest;
    if (saved.reviewId !== resumeId || saved.status !== "draft" || saved.target?.ref !== target ||
        saved.target.base !== base || saved.target.head !== head) throw new Error("The preserved review package is for a different revision.");
    await resumeDesktopPlan({ dir, cwd, target, base, head, options: deskOptions, deps, json: args.includes("--json") });
    return;
  }

  // 1. start: finds the previous round and writes round.json beside the package.
  const memoryQuery = optionValue(args, "--memory-query");
  const maxRounds = optionValue(args, "--max-rounds");
  const started = await deps.run([
    "start",
    "--target",
    kind,
    "--target-ref",
    target,
    ...(resumeId ? ["--review-id", resumeId] : []),
    ...(head === undefined ? [] : ["--head", head]),
    ...(base === undefined ? [] : ["--base", base]),
    ...(host === undefined ? [] : ["--host", host]),
    ...(memoryQuery === undefined ? [] : ["--memory-query", memoryQuery]),
    ...(args.includes("--unattended") ? ["--unattended"] : []),
    ...(maxRounds === undefined ? [] : ["--max-rounds", maxRounds]),
    ...(args.includes("--pass") ? ["--pass"] : []),
  ]);
  if (started.exitCode !== 0) fail("start", started);
  const packageDir = packagePathOf(started.stdout, cwd);
  if (packageDir === undefined || !existsSync(packageDir)) throw new Error("review plan: `review start` printed no package path; the plan stops here.");
  const launchOptions = desktopMode ? deskOptions : undefined;
  if (desktopMode) await rm(path.join(packageDir, "desktop-dispatch.json"), { force: true });
  const desktopContext = desktopMode
    ? await collectDesktopPlanContext(target, head, packageDir, deps.run) : undefined;
  const round: RoundRecord | undefined = readRoundRecord(packageDir);
  const delta = isDeltaRound(round) ? round : undefined;
  warnings.push(...(round?.warnings ?? []));
  if (round?.weakPrevious !== undefined) warnings.push(round.weakPrevious);
  const caughtUp = Object.keys(round?.catchUp ?? {}).sort();
  if (caughtUp.length > 0) warnings.push(`the whole change needs ${caughtUp.join(", ")}, which did not read all of it in the earlier passes: this round has them read ${catchUpFiles(round).length} unchanged file(s) too`);
  // Use the round’s resolved comparison base: the target base remains recorded separately for identity. A delta over a
  // weak round is sliced over the whole change (review-slice.ts `deltaSliceDiff`), so its scope and depth are too.
  const wide = delta?.weakPrevious === undefined ? undefined : delta.mergeBase;
  const baseRef = wide ?? round?.range.base ?? base;

  // 2. scope: the changed files of the round, recorded as scope-files.json (what required and estimate read).
  const scoped = await deps.run(["scope", "--json", ...(baseRef === undefined ? [] : ["--ref", baseRef, ...(head === undefined ? [] : ["--head", head])])]);
  if (scoped.exitCode !== 0) fail("scope", scoped);
  const scopeFile = path.join(packageDir, "scope.json");
  await writeFileAtomic(scopeFile, scoped.stdout.endsWith("\n") ? scoped.stdout : `${scoped.stdout}\n`);
  let scopeRecord: { files?: unknown; counts?: { changedLinesRetained?: unknown } } | undefined;
  try {
    scopeRecord = JSON.parse(scoped.stdout) as typeof scopeRecord;
  } catch {
    throw new Error("review plan: `review scope --json` printed no JSON; the plan stops here.");
  }
  const scopeFiles = Array.isArray(scopeRecord?.files) ? scopeRecord.files.filter((file): file is string => typeof file === "string") : [];
  if (!existsSync(path.join(packageDir, "scope-files.json"))) {
    const lines = scopeRecord?.counts?.changedLinesRetained;
    await writeFileAtomic(path.join(packageDir, "scope-files.json"), `${JSON.stringify({ version: 1, files: scopeFiles, ...(typeof lines === "number" ? { changedLines: lines } : {}) }, null, 2)}\n`);
  }

  // 3. blast-radius: scope B. A graph that cannot be read is a warning, not the end of the plan: the regression reviewer
  //    then has no scope B, and the plan says so.
  //    A regression reviewer that catches the earlier passes up needs the consumers of the whole change, not of the delta.
  const radiusRef = delta?.catchUp?.[REGRESSION_ROLE] === undefined ? baseRef : delta.mergeBase ?? baseRef;
  const radius = await deps.run(["blast-radius", "--package", packageDir, "--json", "--out", path.join(packageDir, "blast-radius.json"), ...(radiusRef === undefined ? [] : ["--ref", radiusRef])]);
  if (radius.exitCode !== 0) warnings.push(`blast radius not computed (${(radius.stderr.trim() || radius.stdout.trim()).split("\n").pop() ?? `exit ${radius.exitCode}`})`);

  // 4. slice: a delta round cuts prevHead..head and tags each slice fix or new.
  const sliced = await deps.run(["slice", "--package", packageDir, ...(baseRef === undefined || delta !== undefined ? [] : ["--ref", baseRef]), ...(head === undefined ? [] : ["--head", head]), ...(host === undefined ? [] : ["--host", host]), "--json"]);
  if (sliced.exitCode !== 0) fail("slice", sliced);
  const manifestPath = path.join(packageDir, "slices", "manifest.json");
  let manifest = JSON.parse(await readFile(manifestPath, "utf8")) as SliceManifest;

  // 5. required: the roster, fix-slice authors included.
  const required = await deps.run(["required", "--depth", "auto", "--scope", scopeFile, "--package", packageDir, "--json"]);
  if (required.exitCode !== 0) fail("required", required);
  let roster: string[];
  try {
    const parsed = JSON.parse(required.stdout) as { required?: unknown; depth?: string; fixRoles?: string[] };
    roster = Array.isArray(parsed.required) ? parsed.required.filter((role): role is string => typeof role === "string") : [];
    if (parsed.depth === "light") {
      // The mandatory light roster checks for missing coverage even when no test changed.
      // Preserve the fix/second-look assignments when new slices can carry this additional pass.
      const missing = roster.filter(role => !parsed.fixRoles?.includes(role) && requiredSlices(manifest, role).length === 0);
      if (missing.length) {
        const originals = manifest.slices.filter(slice => !slice.retryOf && slice.roles);
        const newSlices = originals.filter(slice => slice.kind !== "fix" && slice.kind !== "second-look");
        const eligible = new Set(newSlices.length ? newSlices : originals);
        manifest = { ...manifest, slices: manifest.slices.map(slice => eligible.has(slice)
          ? { ...slice, roles: [...new Set([...(slice.roles ?? []), ...missing])].sort() } : slice) };
        await writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
      }
    }
  } catch (error) {
    throw new Error("review plan: `review required --json` produced an invalid roster or its slice assignments could not be written.", { cause: error });
  }

  // 6. estimate: dispatches and minutes of both kinds.
  const estimate = await estimatePackage(packageDir);
  // `slice` wrote its drivers before `required` recorded the round's depth, so they were cut for the full roster. Write
  // them again now, for the roster the estimate counts: one driver per dispatch, so `review next` and plan.json agree.
  const plannedRoles = estimate.perRole.map(entry => entry.role);
  const drivers = await writeWaveDrivers({ packageDir, manifest, sliceDir: path.dirname(manifestPath), reviewers: plannedRoles });
  if (drivers.length !== estimate.dispatches) warnings.push(`${drivers.length} driver(s) written for ${estimate.dispatches} planned dispatch(es); re-run \`keryx review slice --package ${shellWord(printedPath(cwd, packageDir))}\``);
  const confirmed = planConfirmed(packageDir, estimate) || (!desktopMode && await autoConfirmPlan(packageDir, estimate, "project-auto"));
  if (confirmed && readPlanConfirmation(packageDir)?.confirmedVia === "auto-policy") warnings.push("Plan automatically authorized by the bounded review policy; see plan-confirmation.json.");
  const byKind = slicesByKind(manifest);
  const plan: ReviewPlan = {
    v: 1,
    ...(launchOptions ? { launchOptions } : {}),
    package: packageDir,
    target: { kind, ref: target, base: base ?? baseRef ?? null, head: round?.range.head ?? head ?? null },
    round: {
      number: round?.round ?? 1,
      mode: round?.mode ?? "first",
      source: round?.source ?? "none",
      previous: round?.previous?.reviewId ?? null,
      range: round?.range ?? { base: null, head: null },
      fixHunks: round?.fixHunks.length ?? 0,
      newHunks: round?.newHunks.length ?? 0,
      priorFindings: readPriorFindings(packageDir).length,
      carried: round?.carried.length ?? 0,
      line: round === undefined ? "round 1 — no round record" : renderRoundLine(round),
    },
    slices: byKind,
    roster: desktopContext ? plannedRoles : roster,
    dispatches: estimate.dispatches,
    minutes: estimate.minutes,
    ...(estimate.split === undefined ? {} : { split: estimate.split }),
    overThreshold: estimate.overThreshold,
    overReasons: estimate.overReasons,
    planKey: estimate.planKey,
    warnings,
    next: nextStepOf(estimate, confirmed),
  };
  const planFile = path.join(packageDir, PLAN_FILE);
  await writeFileAtomic(planFile, `${JSON.stringify(plan, null, 2)}\n`);
  if (desktopContext && base && plan.next === "dispatch") {
    plan.desktopDispatch = await prepareDesktopDispatch(cwd, plan, base, manifest, drivers, desktopContext, deps.run, launchOptions);
    await writeFileAtomic(planFile, `${JSON.stringify(plan, null, 2)}\n`);
  }
  if (args.includes("--json")) console.log(JSON.stringify(plan, null, 2));
  else printText(renderPlanSummary(plan, cwd));
}
