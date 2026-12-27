import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { AGENT_CONDUCT_DISPATCH_CONSTRAINT } from "../lib/agent-conduct";
import { writeFileAtomic } from "../lib/fs";
import { terminalSafeLines } from "../lib/terminal-safe";
import { deskReviewOptions, sessionReviewOptions } from "./autonomous-profile";
import { MAX_RETRY_AFTER_SECONDS, nextAfterRateLimit, rateLimitState } from "./caps";
import { PR_CONTEXT_MD } from "./context-collect";
import { packageScopeFiles, projectRootOfPackage } from "./coverage";
import { scopeBFiles } from "./coverage-complete";
import { checkDispatch } from "./dispatch-check";
import { parseReviewResult } from "./ledger";
import { reviewNext, type NextDispatch, type NextResult } from "./review-next";
import { BATCH_LOOKUPS } from "./reviewer-brief";
import { type PriorFinding, priorFindingsRound, readPriorFindings, readRoundNumber } from "./round-record";
import type { SliceManifest } from "./slice";
import { DRIVERS_DIR } from "./wave-drivers";
import { DEFAULT_REVIEW_PARALLEL } from "./wave-limits";

/**
 * Flow 567 (T5): one wave of reviewers, dispatched by keryx instead of hand-written payloads.
 *
 * `review next` hands out every reviewer's next dispatch at once; this builds each reviewer's input from its driver and
 * the slice manifest, validates it against `reviewer-input.schema.json`, writes it to `<package>/inputs/` (never
 * `drivers/`), fills the driver's `model` from the `review tier` resolver, spawns the whole wave through the injected
 * wave runner bounded by `maxParallel`, saves each reply to the driver's `result`, and asks `review next` again.
 *
 * The spawner, the model resolver and the wave runner are injected: the `review_dispatch` agent tool spawns through the session's own
 * `spawn_subagent`, `keryx review next --run` through a headless `keryx shell`, and a test through a fake.
 */

export const INPUTS_DIR = "inputs";
export const DISPATCH_WAVE_SCHEMA_VERSION = 1;
/** Wait before the one retry of an empty reply. */
export const DEFAULT_EMPTY_BACKOFF_MS = 15_000;
/** Wait before each retry of a rate-limited reply when it names no `retry-after`. */
export const DEFAULT_RATE_LIMIT_BACKOFF_MS = 30_000;
/** The longest `retry-after` honoured. */
export const MAX_RETRY_AFTER_MS = MAX_RETRY_AFTER_SECONDS * 1000;
/** The largest finding set the reviewer contract can carry. */
const MAX_FINDINGS = 100;

export type ReviewerStatus = "ok" | "empty" | "rate_limited" | "failed";

/** The `model` block `keryx review tier --json` prints under its own `model` key (reviewer-input.schema.json `model`). */
export type ReviewerModelBlock = {
  tier: "light" | "standard" | "deep";
  tier_reasons: string[];
  tier_resolution: string;
  model_discovery: Record<string, unknown>;
  provider?: string;
  model?: string;
  inherit?: boolean;
  routed?: boolean;
  dispatchable?: boolean;
};

export type ResolvedModel = { model: ReviewerModelBlock; modelClass?: string | undefined };

/** Everything a spawner needs for one reviewer; paths come both absolute and project-relative. */
export type ReviewerSpawn = {
  reviewer: string;
  projectRoot: string;
  /** The child's task text: pointers to its definition, its input and its slices. */
  task: string;
  inputPath: string;
  inputFile: string;
  resultPath: string;
  resultFile: string;
  /** This wave's slice ids, and their files absolute and project-relative, in the same order. */
  slices: string[];
  sliceFiles: string[];
  model: ReviewerModelBlock;
  modelClass?: string | undefined;
  reviewWave: { package: string; pass: string };
};

/** What a spawner hands back: the reply text, and whether the host already wrote it to `resultPath` itself. */
export type SpawnReply = { text: string; saved?: boolean };

export type DispatchWaveDeps = {
  /** Runs one reviewer to its end. A throw is that reviewer's failure, never its siblings'. */
  spawn: (request: ReviewerSpawn) => Promise<SpawnReply>;
  /** The `review tier` answer for one dispatch. */
  resolveModel: (dispatch: NextDispatch) => Promise<ResolvedModel>;
  /** Runs every item, at most `maxParallel` in flight, and answers by id (both front ends pass the wave scheduler's). */
  runWave: <T, R>(items: readonly { id: string; value: T }[], maxParallel: number, run: (value: T) => Promise<R>) => Promise<Map<string, R>>;
  /** Asked once, when there is something to dispatch and before any input is built: why no reviewer could run, if so. */
  blocked?: () => string | undefined | Promise<string | undefined>;
  /** Injected wait for the backoff before a retry. Default: a timer. */
  wait?: (ms: number) => Promise<void>;
  /** Default: the real `reviewNext`. */
  next?: typeof reviewNext;
};

export type DispatchWaveOptions = {
  packageDir: string;
  reviewers?: readonly string[] | undefined;
  /** Default: {@link reviewMaxParallel}. */
  maxParallel?: number | undefined;
  /** Default: {@link DEFAULT_EMPTY_BACKOFF_MS}. */
  emptyBackoffMs?: number | undefined;
  /** Default: {@link DEFAULT_RATE_LIMIT_BACKOFF_MS}, or the reply's own `retry-after` (at most {@link MAX_RETRY_AFTER_MS}). */
  rateLimitBackoffMs?: number | undefined;
};

export type DispatchWaveEntry = {
  reviewer: string;
  status: ReviewerStatus;
  wave: number;
  attempts: number;
  /** Project-relative paths of the reviewer's input and reply. */
  input?: string;
  result?: string;
  detail?: string;
};

export type DispatchWaveResult = {
  schemaVersion: typeof DISPATCH_WAVE_SCHEMA_VERSION;
  package: string;
  maxParallel: number;
  results: DispatchWaveEntry[];
  /** Reviewers still empty after their one retry or rate-limited after two halvings of the wave, then the ones `review next` lists. */
  notRun: Array<{ reviewer: string; reason: string }>;
  /** `review next` after the wave; when nothing was dispatched, the answer that said so. */
  next: NextResult;
};

/** Raised when the wave may not start (the operator's plan does not cover it, or no reviewer could run): nothing is spawned. */
export class DispatchWaveRefused extends Error {
  constructor(message: string, readonly next: NextResult, readonly outcome: "plan-unconfirmed" | "blocked" = "plan-unconfirmed") {
    super(message);
    this.name = "DispatchWaveRefused";
  }
}

const positiveInteger = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 ? value : undefined;

/**
 * How many reviewers run at once: the review's launch settings recorded in `plan.json`, else the Desktop launch
 * settings or the session's review options the host bound, else {@link DEFAULT_REVIEW_PARALLEL}.
 */
export async function reviewMaxParallel(packageDir: string, env: NodeJS.ProcessEnv = process.env): Promise<number> {
  let planned: number | undefined;
  try {
    const plan = JSON.parse(await readFile(path.join(packageDir, "plan.json"), "utf8")) as { launchOptions?: { maxParallel?: unknown } };
    planned = positiveInteger(plan.launchOptions?.maxParallel);
  } catch {
    planned = undefined; // no plan.json (a package cut by `review slice` alone): the launch settings decide
  }
  return planned ?? positiveInteger(deskReviewOptions(env)?.maxParallel) ?? positiveInteger(sessionReviewOptions(env)?.maxParallel) ?? DEFAULT_REVIEW_PARALLEL;
}

const RATE_LIMIT_STATUS = /(?<![^\n])[ \t>*_#-]*STATUS[*_]*:[*_ \t]*RATE_LIMITED\b/;
const RATE_LIMIT_TEXT = /\b(rate[- ]?limit(?:ed)?|too many requests|overloaded|429)\b/i;

/** One reply as the wave sees it: a reviewer result, nothing, or a rate limit. */
export function classifyReply(text: string): Exclude<ReviewerStatus, "failed"> {
  // The harness signal wins; a finished result that merely mentions a rate limit in its findings is still a result.
  if (RATE_LIMIT_STATUS.test(text)) return "rate_limited";
  if (parseReviewResult(text) !== undefined) return "ok";
  return RATE_LIMIT_TEXT.test(text) ? "rate_limited" : "empty";
}

/** The `retry-after` a rate-limited reply names, in ms, capped; undefined when it names none. */
export function retryAfterMs(text: string): number | undefined {
  const match = /retry[- _]after["']?\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|s|seconds?)?/i.exec(text);
  if (match === null) return undefined;
  const value = Number(match[1]);
  const ms = match[2]?.toLowerCase() === "ms" ? value : value * 1000;
  return Number.isFinite(ms) ? Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS) : undefined;
}

const toPosix = (file: string): string => file.split(path.sep).join("/");

type DriverJson = Record<string, unknown> & { reviewer?: unknown; definition?: unknown; slices?: unknown };

type Prepared = {
  dispatch: NextDispatch;
  spawn: ReviewerSpawn;
};

type Outcome = { status: ReviewerStatus; detail?: string; text?: string };

/** One wave: build, validate and write every input, spawn them all bounded by `maxParallel`, retry the empty and rate-limited ones, ask `next` again. */
export async function dispatchWave(options: DispatchWaveOptions, deps: DispatchWaveDeps): Promise<DispatchWaveResult> {
  const packageDir = path.resolve(options.packageDir);
  const next = deps.next ?? reviewNext;
  const maxParallel = positiveInteger(options.maxParallel) ?? (await reviewMaxParallel(packageDir));
  // `--apply`'s answer: a re-cut slice a stalled reviewer is handed exists on disk before it is spawned.
  const before = await next({ packageDir, reviewers: options.reviewers, apply: true });
  if (before.planAuthorized === false) {
    throw new DispatchWaveRefused(
      "the operator's plan does not cover this wave: confirm the plan (card review_confirm_plan, or `keryx review confirm-plan`) and dispatch again; nothing was spawned",
      before,
    );
  }
  if (before.dispatches.length === 0) {
    return { schemaVersion: DISPATCH_WAVE_SCHEMA_VERSION, package: packageDir, maxParallel, results: [], notRun: [...before.notRun], next: before };
  }

  const blocked = await deps.blocked?.();
  if (blocked !== undefined) throw new DispatchWaveRefused(`${blocked}; nothing was spawned`, before, "blocked");

  const projectRoot = projectRootOfPackage(packageDir);
  const manifest = JSON.parse(await readFile(path.join(packageDir, "slices", "manifest.json"), "utf8")) as SliceManifest;
  const round = readRoundNumber(packageDir) ?? 1;
  const reviewers = [...new Set(before.dispatches.map((entry) => entry.reviewer))].sort();
  const results = new Map<string, DispatchWaveEntry>();
  const ready: Prepared[] = [];
  for (const dispatch of before.dispatches) {
    const key = taskKey(dispatch);
    try {
      const prepared = await prepareReviewer({ dispatch, packageDir, projectRoot, manifest, round, reviewers, resolveModel: deps.resolveModel });
      if ("refused" in prepared) {
        results.set(key, { reviewer: dispatch.reviewer, status: "failed", wave: dispatch.wave, attempts: 0, detail: prepared.refused });
        continue;
      }
      ready.push(prepared);
    } catch (error) {
      results.set(key, { reviewer: dispatch.reviewer, status: "failed", wave: dispatch.wave, attempts: 0, detail: `input not built: ${messageOf(error)}` });
    }
  }

  const notRun = await runWithRetries(ready, maxParallel, options, deps, results);

  const after = await next({ packageDir, reviewers: options.reviewers });
  const listed = new Set(notRun.map((entry) => entry.reviewer));
  for (const entry of after.notRun) if (!listed.has(entry.reviewer)) notRun.push(entry);
  const ordered = before.dispatches.map((dispatch) => results.get(taskKey(dispatch))).filter((entry): entry is DispatchWaveEntry => entry !== undefined);
  return { schemaVersion: DISPATCH_WAVE_SCHEMA_VERSION, package: packageDir, maxParallel, results: ordered, notRun, next: after };
}

const taskKey = (dispatch: Pick<NextDispatch, "reviewer" | "wave">): string => `${dispatch.reviewer}-w${dispatch.wave}`;

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function entryOf(prepared: Prepared, outcome: Outcome, attempts: number): DispatchWaveEntry {
  return {
    reviewer: prepared.dispatch.reviewer,
    status: outcome.status,
    wave: prepared.dispatch.wave,
    attempts,
    input: prepared.spawn.inputFile,
    result: prepared.spawn.resultFile,
    ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
  };
}

/**
 * Runs `ready` and retries what did not answer, filling `results` and returning who never did. An empty reply gets one
 * retry. A rate-limited one is retried with the wave halved after the longest `retry-after` of its round; a rate limit
 * after the second halving stops the retries, so the provider is not asked again ({@link nextAfterRateLimit}).
 */
async function runWithRetries(
  ready: readonly Prepared[],
  maxParallel: number,
  options: DispatchWaveOptions,
  deps: DispatchWaveDeps,
  results: Map<string, DispatchWaveEntry>,
): Promise<DispatchWaveResult["notRun"]> {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const notRun: DispatchWaveResult["notRun"] = [];
  const emptyOnce = new Set<string>();
  // What really runs at once: halving a limit the wave never reached would slow nothing down.
  let state = rateLimitState(Math.max(1, Math.min(maxParallel, ready.length)));
  let round = [...ready];
  for (let attempt = 1; round.length > 0; attempt += 1) {
    const outcomes = await runReviewers(round, state.waveSize, deps);
    const limited: Prepared[] = [];
    const empty: Prepared[] = [];
    let backoff = 0;
    for (const prepared of round) {
      const key = taskKey(prepared.dispatch);
      const outcome = outcomes.get(key) ?? { status: "failed" as const, detail: "the spawner returned no outcome" };
      results.set(key, entryOf(prepared, outcome, attempt));
      let wanted = 0;
      if (outcome.status === "rate_limited") {
        limited.push(prepared);
        wanted = retryAfterMs(outcome.text ?? "") ?? options.rateLimitBackoffMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS;
      } else if (outcome.status === "empty") {
        if (emptyOnce.has(key)) {
          notRun.push({ reviewer: prepared.dispatch.reviewer, reason: "empty reply after one retry" });
          continue;
        }
        emptyOnce.add(key);
        empty.push(prepared);
        wanted = options.emptyBackoffMs ?? DEFAULT_EMPTY_BACKOFF_MS;
      }
      backoff = Math.max(backoff, Math.min(wanted, MAX_RETRY_AFTER_MS));
    }
    if (limited.length > 0) {
      const decision = nextAfterRateLimit(state, limited.map((prepared) => taskKey(prepared.dispatch)), empty.map((prepared) => taskKey(prepared.dispatch)));
      if (decision.action === "blocked") {
        for (const { dispatch } of limited) notRun.push({ reviewer: dispatch.reviewer, reason: `rate limited after ${state.halvings} halvings of the wave` });
        for (const { dispatch } of empty) notRun.push({ reviewer: dispatch.reviewer, reason: "empty reply, not retried: the provider is still rate-limiting" });
        return notRun;
      }
      state = decision.state;
    }
    round = [...limited, ...empty];
    if (round.length > 0) await wait(backoff);
  }
  return notRun;
}

/**
 * The list through the injected bounded runner. A spawn that throws is that reviewer's `failed`, so no wave ever rejects
 * and a failure never stops its siblings or the waves after it.
 */
function runReviewers(list: readonly Prepared[], maxParallel: number, deps: DispatchWaveDeps): Promise<Map<string, Outcome>> {
  const items = list.map((prepared) => ({ id: taskKey(prepared.dispatch), value: prepared }));
  return deps.runWave(items, maxParallel, (prepared) => runOne(prepared, deps.spawn));
}

async function runOne(prepared: Prepared, spawn: DispatchWaveDeps["spawn"]): Promise<Outcome> {
  let reply: SpawnReply;
  try {
    reply = await spawn(prepared.spawn);
  } catch (error) {
    return { status: "failed", detail: `spawn failed: ${messageOf(error)}` };
  }
  const text = typeof reply.text === "string" ? reply.text : "";
  try {
    if (reply.saved !== true) await writeFileAtomic(prepared.spawn.resultPath, text);
  } catch (error) {
    return { status: "failed", detail: `reply not saved to ${prepared.spawn.resultFile}: ${messageOf(error)}` };
  }
  const status = classifyReply(text);
  return { status, text, ...(status === "ok" ? {} : { detail: status === "empty" ? "no reviewer result in the reply" : "rate limited" }) };
}

type PrepareInput = {
  dispatch: NextDispatch;
  packageDir: string;
  projectRoot: string;
  manifest: SliceManifest;
  round: number;
  reviewers: readonly string[];
  resolveModel: DispatchWaveDeps["resolveModel"];
};

/** What a reviewer with no slice reads: the changed files and the dependents in the blast radius. */
async function outsideSlices(packageDir: string): Promise<string[]> {
  return [...new Set([...(await packageScopeFiles(packageDir) ?? []), ...(await scopeBFiles(packageDir) ?? [])])].sort();
}

/** The reviewer's input, validated and written, its driver's `model` filled, and the spawn request; or why not. */
async function prepareReviewer(input: PrepareInput): Promise<Prepared | { refused: string }> {
  const { dispatch, packageDir, projectRoot, manifest, round } = input;
  const rel = (file: string): string => toPosix(path.relative(projectRoot, file));
  const name = `${dispatch.reviewer}-w${dispatch.wave}`;
  const driverPath = dispatch.driver === undefined ? path.join(packageDir, DRIVERS_DIR, `${name}.json`) : path.resolve(packageDir, dispatch.driver);
  const driver: DriverJson = existsSync(driverPath) ? (JSON.parse(await readFile(driverPath, "utf8")) as DriverJson) : {};
  const definition = typeof driver.definition === "string" && driver.definition.trim() !== "" ? driver.definition : undefined;
  const definitionPath = definition === undefined ? undefined : path.resolve(projectRoot, definition);

  const resolved = await input.resolveModel(dispatch);
  if (resolved.model.dispatchable === false) {
    return { refused: "routing did not authorize a model for this reviewer (review tier: dispatchable false)" };
  }

  const slices = manifest.slices.filter((entry) => dispatch.slices.includes(entry.id));
  const fix = slices.length > 0 && slices.every((entry) => entry.kind === "fix");
  const files = dispatch.slices.length === 0 ? await outsideSlices(packageDir) : [...new Set(slices.flatMap((entry) => entry.files))].sort();
  const findingIds = [...new Set(slices.flatMap((entry) => entry.findingIds ?? []))];
  // Any package with a previous one carries its findings (prior_findings.json), a later pass of round 1 included
  // (flow 566, R1): the round number alone does not say whether there is an earlier review to answer.
  const prior = new Map<string, PriorFinding>(fix ? readPriorFindings(packageDir).map((entry) => [entry.id, entry] as const) : []);
  const priorRound = prior.size > 0 ? priorFindingsRound(packageDir, projectRoot, round) : round;
  const priorFindings = findingIds.flatMap((id) => {
    const entry = prior.get(id);
    return entry?.finding === undefined ? [] : [{ round: priorRound, finding: entry.finding, claimed_disposition: "unreported" }];
  });
  const prContext = path.join(packageDir, PR_CONTEXT_MD);
  const budget = { max_findings: MAX_FINDINGS };
  const reviewerInput: Record<string, unknown> = {
    review_context: {
      request: { mode: "package", package: rel(packageDir), round, reason: dispatch.reason, detail: dispatch.detail },
      scope: { mode: dispatch.slices.length > 0 ? "diff" : "path", files },
      routing: { selected_reviewers: [...input.reviewers], wave: `${name}.json`, slice_ids: dispatch.slices },
      token_policy: {
        context_mode: "light",
        budget,
        omissions: manifest.omissions.map((entry) => (typeof entry === "string" ? entry : `${entry.path}: ${entry.reason}`)),
      },
    },
    reviewer: dispatch.reviewer,
    ...(definitionPath !== undefined && existsSync(definitionPath) ? { skill_path: definitionPath } : {}),
    conduct: AGENT_CONDUCT_DISPATCH_CONSTRAINT,
    scope_mode: dispatch.slices.length > 0 ? "diff" : "path",
    slices: dispatch.slices,
    model: resolved.model,
    budget,
    round,
    // A fix round carries the findings it answers and the metaproject block (the schema's `if is_fix_round` rule).
    is_fix_round: fix && priorFindings.length > 0,
    ...(fix && priorFindings.length > 0 ? { prior_findings: priorFindings, metaproject: { memory: [] } } : {}),
    ...(existsSync(prContext) ? { pr_context: rel(prContext) } : {}),
    ...(dispatch.needsContext === undefined ? {} : { needs_context_answers: dispatch.needsContext }),
    allowed_tools: "read-only",
    exec_budget_s: 0,
  };

  const inputPath = path.join(packageDir, INPUTS_DIR, `${name}.json`);
  const check = await checkDispatch([reviewerInput], { manifest, pathExists: (file) => existsSync(path.resolve(projectRoot, file)) });
  if (!check.ok) {
    return { refused: `reviewer input refused by dispatch-check: ${check.errors.map((error) => `${error.code}${error.path === undefined ? "" : ` ${error.path}`}: ${error.message}`).join("; ")}` };
  }
  await writeFileAtomic(inputPath, `${JSON.stringify(reviewerInput, null, 2)}\n`);

  const resultPath = path.resolve(packageDir, dispatch.result);
  // The driver records the model this dispatch runs on (Reviewer brief, line S); a dispatch with no driver gets one.
  await writeFileAtomic(driverPath, `${JSON.stringify({
    ...driver,
    reviewer: dispatch.reviewer,
    wave: dispatch.wave,
    slices: dispatch.slices,
    result: toPosix(path.relative(packageDir, resultPath)),
    ...(driver.slicePaths === undefined ? { slicePaths: dispatch.slices.map((id, at) => ({ id, path: dispatch.paths[at] })) } : {}),
    model: resolved.model,
    ...(resolved.modelClass === undefined ? {} : { modelClass: resolved.modelClass }),
  }, null, 2)}\n`);

  const sliceFiles = dispatch.paths.map(rel);
  const reviewWave = dispatch.reviewWave ?? { package: packageDir, pass: "round" };
  const spawn: ReviewerSpawn = {
    reviewer: dispatch.reviewer,
    projectRoot,
    task: reviewerTask({ dispatch, inputFile: rel(inputPath), resultFile: rel(resultPath), sliceFiles, definition, model: resolved.model }),
    inputPath,
    inputFile: rel(inputPath),
    resultPath,
    resultFile: rel(resultPath),
    slices: [...dispatch.slices],
    sliceFiles,
    model: resolved.model,
    ...(resolved.modelClass === undefined ? {} : { modelClass: resolved.modelClass }),
    reviewWave: { package: rel(path.resolve(reviewWave.package)), pass: reviewWave.pass },
  };
  return { dispatch, spawn };
}

/** The reviewer's task: pointers, never pasted contracts (Reviewer brief, lines U, Y, Z). */
export function reviewerTask(input: { dispatch: NextDispatch; inputFile: string; resultFile: string; sliceFiles: readonly string[]; definition?: string | undefined; model: ReviewerModelBlock }): string {
  const { dispatch } = input;
  const slices = input.sliceFiles.length > 0
    ? `Read every assigned slice in full: ${input.sliceFiles.join(", ")} (ids ${dispatch.slices.join(", ")}).`
    : "No slice is assigned: review the files the input names.";
  return [
    `Review as ${dispatch.reviewer}, wave ${dispatch.wave} (${dispatch.reason}).`,
    `Read your reviewer instructions at ${input.definition ?? `your installed ${dispatch.reviewer} definition`} and the validated reviewer input at ${input.inputFile}.`,
    slices,
    BATCH_LOOKUPS,
    ...(dispatch.needsContext?.length ? [`Answers to your earlier questions are in the input's needs_context_answers.`] : []),
    "Use only read-only tools. Severity follows `## Severity (canonical)` in .metaproject/skills/gdskills/review/review-orchestrator/SKILL.md.",
    "Start your reply with a STATUS: line and return a REVIEW_RESULT matching reviewer-finding.schema.json with the same status inside it, listing as \"slices\" only the ids you read in full.",
    `The host saves your whole reply to ${input.resultFile}.`,
    `Model block: ${JSON.stringify(input.model)}`,
  ].join("\n");
}

/** The argv tail of `keryx review tier --json` for one dispatch: the plan's model class and the signals the dispatch carries. */
export function reviewTierArgs(dispatch: NextDispatch): string[] {
  return [
    "tier",
    "--json",
    "--model-class",
    dispatch.modelClass,
    "--input-tokens",
    String(Math.max(2_048, Math.ceil(dispatch.bytes / 3))),
    ...(dispatch.reviewer === "review-security-code" ? ["--security"] : []),
    ...(dispatch.reviewer === "review-premise" ? ["--premise"] : []),
  ];
}

/**
 * A `resolveModel` over a runner of `keryx review <args>`: it runs `review tier --json` for the dispatch and reads its
 * `model` block and `model_class`. A failed or unparseable run is a throw, so that reviewer is `failed` and the
 * others go on.
 */
export function reviewTierResolver(run: (args: string[]) => Promise<{ stdout: string; stderr: string; exitCode: number }>): DispatchWaveDeps["resolveModel"] {
  return async (dispatch) => {
    const result = await run(reviewTierArgs(dispatch));
    if (result.exitCode !== 0) throw new Error(`review tier failed (exit ${result.exitCode}): ${(result.stderr.trim() || result.stdout.trim()).slice(0, 600)}`);
    const parsed = parseTierJson(result.stdout);
    if (parsed === undefined) throw new Error("review tier --json printed no model block");
    return parsed;
  };
}

/** The `{ model, model_class }` object `review tier --json` printed, read from the first `{` to the last `}`. */
export function parseTierJson(stdout: string): ResolvedModel | undefined {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start === -1 || end <= start) return undefined;
  let value: unknown;
  try { value = JSON.parse(stdout.slice(start, end + 1)); } catch { return undefined; }
  if (value === null || typeof value !== "object") return undefined;
  const record = value as { model?: unknown; model_class?: unknown };
  const model = record.model;
  if (model === null || typeof model !== "object" || typeof (model as { tier?: unknown }).tier !== "string") return undefined;
  return { model: model as ReviewerModelBlock, ...(typeof record.model_class === "string" ? { modelClass: record.model_class } : {}) };
}

/** The lines `review next --run` prints without `--json`. */
export function renderDispatchWave(result: Pick<DispatchWaveResult, "maxParallel" | "results" | "notRun">): string {
  const lines = [`review dispatch: ${result.results.length} reviewer(s), at most ${result.maxParallel} at once`];
  for (const entry of result.results) {
    lines.push(`- ${entry.reviewer} wave ${entry.wave}: ${entry.status}${entry.attempts > 1 ? ` (attempt ${entry.attempts})` : ""}${entry.detail === undefined ? "" : ` — ${entry.detail}`}${entry.result === undefined ? "" : `  result: ${entry.result}`}`);
  }
  for (const entry of result.notRun) lines.push(`- **Not run:** ${entry.reviewer} — ${entry.reason}; never counted as a clean pass`);
  return terminalSafeLines(lines);
}
