// Flow 567 (T5): `review_dispatch` — keryx builds and spawns a whole review wave itself.
//
// The model used to hand-write one reviewer-input payload per reviewer and spawn the reviewers one at a time, and
// sometimes spawned helper subagents only to prepare those payloads. This tool takes the review package, asks
// `review next` what is left, and runs `dispatchWave` (src/review/dispatch-wave.ts): every input is built from the
// driver and the slice manifest, validated, written to `<package>/inputs/`, and every reviewer is spawned through this
// session's own `spawn_subagent` — the same child path, budget, wave pool and result file a hand-made call gets.

import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isModelClass } from "../../../lib/model-class";
import {
  DispatchWaveRefused,
  dispatchWave,
  reviewTierResolver,
  type DispatchWaveDeps,
  type ReviewerSpawn,
  type SpawnReply,
} from "../../../review/dispatch-wave";
import type { PrLookup } from "../../../review/complete-head-gate";
import { mergedNotice } from "../../../review/merged-notice";
import { runBounded } from "../../parallel/bounded-run";
import type { JobRegistry } from "./background-job-registry";
import type { InteractiveTool, InteractiveToolContext } from "./interactive-tools";
import { keryxSelfCommand } from "./metaproject-tools";

export const REVIEW_DISPATCH_TOOL = "review_dispatch";

/** Model rounds each reviewer gets: the skill's floor (a reviewer that spends its rounds reading returns nothing). */
const REVIEWER_MAX_ROUNDS = 40;
/** The longest a `review tier` lookup may take before it is no answer. */
const TIER_TIMEOUT_MS = 120_000;

export type ReviewDispatchToolDeps = {
  cwd: string;
  /** This session's `spawn_subagent`: every reviewer is one call of it. */
  spawnTool: InteractiveTool;
  /**
   * The session's shell-task registry. `review tier` runs through it when present, so it sees the environment the
   * session's own commands see (the ACP host binds the session's model there); otherwise it runs with this process's.
   */
  jobRegistry?: JobRegistry | undefined;
  /** Reads the pull request's state, for the notice that it is merged. */
  prLookup?: PrLookup | undefined;
  /** Test seams; the defaults are the real ones. */
  resolveModel?: DispatchWaveDeps["resolveModel"];
  wait?: DispatchWaveDeps["wait"];
  next?: DispatchWaveDeps["next"];
};

const RATE_LIMIT = /\b(rate[- ]?limit(?:ed)?|too many requests|overloaded|429)\b/i;

/** `'…'` for a POSIX shell: the argv below is fixed by keryx, but a path may hold a space. */
const shellWord = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

type StepResult = { stdout: string; stderr: string; exitCode: number };

/** Runs `keryx review <args>` as this keryx, through the session's task registry when it has one. */
export function keryxReviewRunner(cwd: string, jobRegistry: JobRegistry | undefined): (args: string[]) => Promise<StepResult> {
  const argv = (args: string[]): string[] => [...keryxSelfCommand(), "review", ...args];
  if (jobRegistry !== undefined) {
    return async (args) => {
      const started = await jobRegistry.start(argv(args).map(shellWord).join(" "), { visibility: "private", phase: "foreground", description: "keryx review tier", idleTimeoutMs: 0 });
      if (!started.ok) return { stdout: "", stderr: started.error, exitCode: 1 };
      const ended = await jobRegistry.waitForExit(started.jobId, TIER_TIMEOUT_MS);
      if (ended !== "exited") {
        await jobRegistry.kill(started.jobId, "hold-timeout", { includePrivate: true });
        return { stdout: "", stderr: `keryx review ${args[0] ?? ""} did not finish in ${TIER_TIMEOUT_MS} ms`, exitCode: 1 };
      }
      const transcript = jobRegistry.takeTranscript?.(started.jobId)?.full;
      const read = jobRegistry.readOutput(started.jobId, { includePrivate: true });
      const output = transcript ?? (read.ok ? read.output : "");
      const info = jobRegistry.get(started.jobId, { includePrivate: true });
      return { stdout: output, stderr: info?.status === "completed" ? "" : output, exitCode: info?.exitCode ?? (info?.status === "completed" ? 0 : 1) };
    };
  }
  return async (args) => {
    const proc = Bun.spawn(argv(args), { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: TIER_TIMEOUT_MS, killSignal: "SIGKILL" });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    return { stdout, stderr, exitCode };
  };
}

const mtimeOf = (file: string): number | undefined => {
  try { return statSync(file).mtimeMs; } catch { return undefined; }
};

/** The `spawn_subagent` input for one reviewer: read-only, its slices and input as context files, its reply saved by the host. */
export function reviewerSpawnInput(request: ReviewerSpawn): Record<string, unknown> {
  const { model } = request;
  return {
    task: request.task,
    mode: "read_only",
    label: request.reviewer,
    context_files: [...request.sliceFiles, request.inputFile],
    save_result_to: request.resultFile,
    review_wave: request.reviewWave,
    max_rounds: REVIEWER_MAX_ROUNDS,
    model_tier: model.tier,
    ...(isModelClass(request.modelClass) ? { model_class: request.modelClass } : {}),
    // Only a routed pick is a target the dispatcher must match; a discovered model is evidence, not an exact target.
    ...(model.routed === true && model.provider !== undefined && model.model !== undefined ? { expected_model: { provider: model.provider, model: model.model } } : {}),
  };
}

/** A spawner over the session's `spawn_subagent`: the reply is the file the host saved, else the tool's output. */
export function spawnToolSpawner(spawnTool: InteractiveTool, ctx: InteractiveToolContext | undefined): DispatchWaveDeps["spawn"] {
  return async (request): Promise<SpawnReply> => {
    const before = mtimeOf(request.resultPath);
    const result = await spawnTool.invoke(reviewerSpawnInput(request), ctx);
    const after = mtimeOf(request.resultPath);
    const saved = after !== undefined && after !== before;
    if (saved) return { text: await readFile(request.resultPath, "utf8"), saved: true };
    if (!result.isError) return { text: result.output };
    if (RATE_LIMIT.test(result.output)) return { text: `STATUS: RATE_LIMITED\n${result.output}` };
    throw new Error(result.output.slice(0, 600));
  };
}

/**
 * Point every `review_dispatch` in `tools` at the `spawn_subagent` in the same list. A host that wraps `spawn_subagent`
 * after the roster is built (the ACP server adds the host tool-call id and the subagent audit observer) calls this, so
 * reviewers spawned by `review_dispatch` go through the same wrapped tool as a direct spawn. The spawner travels in the
 * call's context, so whatever the host wrapped `review_dispatch` itself in (the assistant chat's spend limit and
 * outside-text mark) stays on it. A list with no `spawn_subagent`, or no `review_dispatch`, comes back unchanged.
 */
export function rebindReviewDispatch(tools: InteractiveTool[]): InteractiveTool[] {
  const spawnTool = tools.find((tool) => tool.definition.name === "spawn_subagent");
  if (spawnTool === undefined) return tools;
  return tools.map((tool) =>
    tool.definition.name === REVIEW_DISPATCH_TOOL
      ? { ...tool, invoke: (input, ctx) => tool.invoke(input, { ...ctx, reviewerSpawnTool: spawnTool }) }
      : tool,
  );
}

export function reviewDispatchTool(deps: ReviewDispatchToolDeps): InteractiveTool {
  return {
    definition: {
      name: REVIEW_DISPATCH_TOOL,
      description:
        "Dispatch the whole next wave of a review package in one call. keryx runs `review next`, builds every reviewer's " +
        "input from its driver and the slice manifest, validates it against reviewer-input.schema.json, writes it to " +
        "<package>/inputs/, fills each driver's model from `review tier`, spawns all reviewers read-only through " +
        "spawn_subagent (at most the review's maxParallel at once), saves each reply to its driver's result, retries an " +
        "empty or rate-limited reviewer once, and returns {results:[{reviewer,status}], notRun, next}. Call it once per " +
        "wave instead of writing payloads or spawning reviewers yourself; call it again while `next` lists dispatches.",
      inputSchema: {
        type: "object",
        properties: {
          package: { type: "string", description: "The review package directory (inside the project), as `keryx review start` printed it." },
          reviewers: { type: "array", items: { type: "string" }, description: "Limit the wave to these reviewers. Default: every reviewer `review next` names." },
          after_merge: { type: "boolean", description: "Run the wave although the pull request is merged or closed. Only after the operator chose to go on, or in an unattended run. Without it such a wave is refused before any reviewer is spawned." },
        },
        required: ["package"],
        additionalProperties: false,
      },
      risk: "delegate",
    },
    async invoke(input, hostCtx) {
      const { reviewerSpawnTool: spawnTool = deps.spawnTool, ...ctx } = hostCtx ?? {};
      const raw = typeof input.package === "string" ? input.package.trim() : "";
      if (raw === "") return { output: "review_dispatch needs `package`: the review package directory.", isError: true };
      const root = path.resolve(deps.cwd);
      const packageDir = path.resolve(root, raw);
      if (packageDir !== root && !packageDir.startsWith(root + path.sep)) {
        return { output: `review_dispatch package ${raw} is outside the project root.`, isError: true };
      }
      if (!existsSync(path.join(packageDir, "slices", "manifest.json"))) {
        return { output: `review_dispatch: ${raw} has no slices/manifest.json; run \`keryx review plan\` (or \`review slice --package\`) first.`, isError: true };
      }
      const reviewers = Array.isArray(input.reviewers)
        ? input.reviewers.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "").map((entry) => entry.trim())
        : undefined;
      const prLookup = input.after_merge === true ? undefined : deps.prLookup;
      try {
        const result = await dispatchWave(
          { packageDir, ...(reviewers === undefined || reviewers.length === 0 ? {} : { reviewers }) },
          {
            spawn: spawnToolSpawner(spawnTool, ctx),
            runWave: runBounded,
            blocked: async () => {
              const notice = prLookup === undefined ? undefined : await mergedNotice(packageDir, prLookup);
              return notice === undefined ? undefined : `${notice} (call again with after_merge: true)`;
            },
            resolveModel: deps.resolveModel ?? reviewTierResolver(keryxReviewRunner(root, deps.jobRegistry)),
            ...(deps.wait === undefined ? {} : { wait: deps.wait }),
            ...(deps.next === undefined ? {} : { next: deps.next }),
          },
        );
        const notice = prLookup === undefined || result.next.dispatches.length === 0 ? undefined : await mergedNotice(packageDir, prLookup);
        const next = notice === undefined ? result.next : { ...result.next, continue: false, notice };
        return { output: JSON.stringify({ ...result, next, package: path.relative(root, result.package) || "." }, null, 2), isError: false };
      } catch (error) {
        if (error instanceof DispatchWaveRefused) return { output: `review_dispatch refused: ${error.message}`, isError: true };
        return { output: `review_dispatch failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
      }
    },
  };
}
