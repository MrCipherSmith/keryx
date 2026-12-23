/**
 * Flow 571: the plan of one task — the files it may touch and the tier of the
 * worker it needs.
 *
 * The tier comes from recorded signals only (the task's kind, its files, how
 * many files depend on them in the code graph, the criteria it addresses,
 * `--security`, its attempt log), so the same input always gives the same tier.
 * No model is called.
 */
import { stat } from "node:fs/promises";
import path from "node:path";
import { checkGraphStaleness, createGdgraphService } from "../gdgraph/service";
import { assignTier, MODEL_TIERS, type ModelTier } from "../gdskills/model-tier";
import { resolveTaskTierModel, type TaskTierModel } from "../gdskills/task-tier-model";
import { parseAcKinds } from "./ac-kinds";
import type { FlowTask, TaskKind } from "./types";

export type TaskTierRecord = {
  value: ModelTier;
  /** The signals that were read, then the rules that fired. Stable ids, read back on a re-plan. */
  reasons: string[];
  /** Present when the operator set the tier; `reasons` then ends with what was computed. */
  override?: { reason: string } | undefined;
};

/** The model resolution record stored on a task, as the resolver returned it. */
export type TaskModelRecord = TaskTierModel;

/**
 * The model each tier means here. Injected: the resolver reads the session, the
 * host and the provider catalogue, which live in the command layer.
 */
export type TaskModelResolver = (cwd: string) => Promise<Readonly<Record<ModelTier, TaskModelRecord>>>;

/** A task of a light kind with at most this many files may take `light`. */
export const LIGHT_MAX_TASK_FILES = 3;
/** This many files or more make a task `deep`. */
export const DEEP_MIN_TASK_FILES = 8;
/** This many files depending on the task's files, or more, make it `deep`. */
export const DEEP_MIN_DEPENDANTS = 20;

/** Kinds that write no product code. */
const LIGHT_KINDS: ReadonlySet<TaskKind> = new Set<TaskKind>(["context", "docs", "verify"]);
/** Written into `reasons`, and read back so a re-plan does not forget the flag. */
const SECURITY_REASON = "security:flag";

export type DependantsSignal =
  | { known: true; count: number; unindexed: number }
  | { known: false; why: "missing" | "stale" | "unverified" | "unreadable" };

export type TaskTierSignals = {
  kind: TaskKind;
  fileCount: number;
  dependants: DependantsSignal;
  acRefCount: number;
  /** The refs that are `sensitive:` or failure-scenario criteria. */
  sensitive: readonly string[];
  security: boolean;
  /** Which try the next dispatch is, 1 for the first. */
  attempt: number;
};

/**
 * Which try the next dispatch is. `started` and the `failed`/`blocked` that ends
 * it are two log entries for one try, so they are not added together.
 */
export function nextAttempt(task: Pick<FlowTask, "attempts">): number {
  const log = task.attempts?.log ?? [];
  const started = log.filter((entry) => entry.outcome === "started").length;
  const ended = log.filter((entry) => entry.outcome === "failed" || entry.outcome === "blocked").length;
  return Math.max(started, ended + 1);
}

/** The tier the signals give, with the signals and then the rules that fired. */
export function computeTaskTier(signals: TaskTierSignals): { tier: ModelTier; reasons: string[] } {
  const { dependants } = signals;
  const manyDependants = dependants.known && dependants.count >= DEEP_MIN_DEPENDANTS;
  const manyFiles = signals.fileCount >= DEEP_MIN_TASK_FILES;
  // Simple: a small task that writes no code, or one indexed file nothing depends on.
  // Without the graph, or for a file it does not hold, "nothing depends on it" is not known.
  const small = LIGHT_KINDS.has(signals.kind)
    ? signals.fileCount <= LIGHT_MAX_TASK_FILES
    : signals.kind !== "review" &&
      signals.fileCount === 1 &&
      dependants.known &&
      dependants.count === 0 &&
      dependants.unindexed === 0;

  const assigned = assignTier({
    // `assignTier` allows `light` for a small scope, which is what zero findings in zero lines says.
    ...(small ? { findingCount: 0, diffLines: 0 } : {}),
    ...(manyDependants || manyFiles ? { scope: "blast-radius" } : {}),
    fixAttempt: signals.attempt,
    hasSecurityFinding: signals.security,
  });

  const reasons = [
    `kind:${signals.kind}`,
    `files:${signals.fileCount}`,
    dependants.known
      ? `dependants:${dependants.count}${dependants.unindexed > 0 ? ` (${dependants.unindexed} file(s) not in the graph)` : ""}`
      : `dependants:absent (code graph ${dependants.why})`,
    signals.acRefCount === 0
      ? "criteria:no-ac-refs"
      : signals.sensitive.length > 0
        ? `criteria:sensitive ${signals.sensitive.join(",")}`
        : "criteria:none-sensitive",
    ...(signals.security ? [SECURITY_REASON] : []),
    `attempt:${signals.attempt}`,
    ...assigned.reasons,
  ];
  if (signals.sensitive.length > 0) {
    reasons.push("floor:sensitive-criterion");
    return { tier: "deep", reasons };
  }
  return { tier: assigned.tier, reasons };
}

/** The refs among `acRefs` whose criterion says it is sensitive or a failure scenario, outside inline code. */
export function sensitiveRefs(criteria: string, acRefs: readonly string[]): string[] {
  const wanted = new Set(acRefs.map((ref) => ref.toUpperCase()));
  const found = parseAcKinds(criteria)
    .criteria.filter((criterion) => {
      if (!wanted.has(criterion.id)) return false;
      if ("sensitivity" in criterion.record && criterion.record.sensitivity !== undefined) return true;
      const prose = criterion.rawText.replace(/`[^`]*`/g, " ");
      return /\bsensitive\s*:|\bfailure[- ]scenario\s*:/i.test(prose);
    })
    .map((criterion) => criterion.id);
  return [...new Set(found)];
}

/**
 * How many other files import one of `files`, or why that cannot be said.
 *
 * The graph is read again after the freshness check: a build running beside this
 * command rewrites it in place, and a half-written one must not pass as fresh.
 */
export async function readDependants(
  cwd: string,
  files: readonly string[],
  load = (root: string) => createGdgraphService().loadGraph(root),
): Promise<DependantsSignal> {
  try {
    const graph = await load(cwd);
    if (graph.nodes.length === 0) return { known: false, why: "missing" };
    const { status } = await checkGraphStaleness(cwd);
    if (status !== "fresh") return { known: false, why: status === "stale" ? "stale" : "unverified" };
    const again = await load(cwd);
    if (JSON.stringify([again.nodes, again.edges]) !== JSON.stringify([graph.nodes, graph.edges])) {
      return { known: false, why: "unverified" };
    }
    const own = new Set(files);
    const from = new Set(
      graph.edges
        .filter((edge) => edge.kind !== "unresolved" && own.has(edge.to) && !own.has(edge.from))
        .map((edge) => edge.from),
    );
    const indexed = new Set(graph.nodes.map((node) => node.path));
    return { known: true, count: from.size, unindexed: files.filter((file) => !indexed.has(file)).length };
  } catch {
    return { known: false, why: "unreadable" };
  }
}

/**
 * The task's files as stored: project-relative, `/`-separated, sorted, without
 * duplicates. Directories and globs are refused, because the file-overlap rule
 * between lanes compares these strings.
 */
export async function normalizeTaskFiles(cwd: string, raw: readonly string[]): Promise<string[]> {
  const files = new Set<string>();
  for (const entry of raw.map((value) => value.trim()).filter(Boolean)) {
    const relative = path.relative(cwd, path.resolve(cwd, entry));
    if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
      throw new Error(`flow task plan: "${entry}" is not a file inside the project.`);
    }
    const isDirectory = await stat(path.join(cwd, relative)).then(
      (found) => found.isDirectory(),
      () => false,
    );
    if (isDirectory || /[/\\]$/.test(entry) || /[*?{}]/.test(entry)) {
      throw new Error(`flow task plan: "${entry}" names a directory or a pattern; list the files one by one.`);
    }
    files.add(relative.split(path.sep).join("/"));
  }
  if (files.size === 0) {
    throw new Error("flow task plan requires --files <a,b,…> with at least one file.");
  }
  return [...files].sort();
}

/** `--tier`: one of the three tiers, or `auto` to drop an earlier override. */
export function parseTierChoice(raw: string): ModelTier | "auto" {
  const value = raw.trim().toLowerCase();
  if (value === "auto" || (MODEL_TIERS as readonly string[]).includes(value)) return value as ModelTier | "auto";
  throw new Error(`--tier must be one of: ${MODEL_TIERS.join(", ")}, auto (got "${raw}").`);
}

/**
 * Every tier's model, because the task's tier is only known under the flow lock.
 * A resolver that throws does not refuse the plan: each tier keeps the session's
 * model and says why.
 */
async function resolveTaskModels(
  cwd: string,
  resolve: TaskModelResolver,
): Promise<Readonly<Record<ModelTier, TaskModelRecord>>> {
  try {
    return await resolve(cwd);
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    const fallback = (tier: ModelTier): TaskModelRecord => ({
      ...resolveTaskTierModel({ tier, session: { providerId: "", modelId: "" }, host: "other" }),
      reason_id: "resolver-failed",
      reason: `model resolution failed (${why}); the task keeps the session's model`,
    });
    return { light: fallback("light"), standard: fallback("standard"), deep: fallback("deep") };
  }
}

export type TaskPlanRequest = {
  files: readonly string[];
  /** Criteria the task addresses; replaces the recorded `acRefs` when given. */
  acRefs?: readonly string[] | undefined;
  security?: boolean | undefined;
  tier?: string | undefined;
  reason?: string | undefined;
};

/** The override flags, checked before anything is read or written. */
export function checkTierFlags(request: Pick<TaskPlanRequest, "tier" | "reason">): ModelTier | "auto" | undefined {
  if (request.tier === undefined) {
    if (request.reason !== undefined) throw new Error("flow task plan: --reason goes with --tier.");
    return undefined;
  }
  const choice = parseTierChoice(request.tier);
  if (!request.reason?.trim()) {
    throw new Error('flow task plan: --tier is the operator\'s override and requires --reason "<why>".');
  }
  return choice;
}

/** What a plan needs from the file system and the code graph. */
export type PreparedTaskPlan = {
  files: string[];
  dependants: DependantsSignal;
  /** Absent when no resolver was given; the task then records no model. */
  models?: Readonly<Record<ModelTier, TaskModelRecord>> | undefined;
};

/**
 * Read before the flow lock is taken: the graph, git and model discovery can be
 * slow, and other writers wait only seconds.
 */
export async function prepareTaskPlan(
  cwd: string,
  request: TaskPlanRequest,
  resolve?: TaskModelResolver,
): Promise<PreparedTaskPlan> {
  const files = await normalizeTaskFiles(cwd, request.files);
  const dependants = await readDependants(cwd, files);
  return { files, dependants, ...(resolve ? { models: await resolveTaskModels(cwd, resolve) } : {}) };
}

/**
 * Write `files`, `tier` and `model` onto `task`, returning the history line.
 * `criteria` is the text of `acceptance-criteria.md`. The caller holds the flow
 * lock and saves.
 */
export function applyTaskPlan(
  task: FlowTask,
  criteria: string,
  request: TaskPlanRequest,
  prepared: PreparedTaskPlan,
): string {
  const choice = checkTierFlags(request);
  const { files, dependants } = prepared;

  if (request.acRefs !== undefined) {
    const known = new Set(parseAcKinds(criteria).criteria.map((criterion) => criterion.id));
    const refs = [...new Set(request.acRefs.map((ref) => ref.trim().toUpperCase()).filter(Boolean))];
    const unknown = refs.filter((ref) => !known.has(ref));
    if (refs.length === 0 || unknown.length > 0) {
      throw new Error(
        `flow task plan: --ac names ${unknown.length > 0 ? `unknown criteria ${unknown.join(", ")}` : "no criterion"}. ` +
          `Known: ${[...known].join(", ")}.`,
      );
    }
    task.acRefs = refs;
  }

  const acRefs = task.acRefs ?? [];
  const computed = computeTaskTier({
    kind: task.kind,
    fileCount: files.length,
    dependants,
    acRefCount: acRefs.length,
    sensitive: sensitiveRefs(criteria, acRefs),
    security: request.security === true || task.tier?.reasons.includes(SECURITY_REASON) === true,
    attempt: nextAttempt(task),
  });

  // An override stands until another `--tier`: a re-plan must not undo the operator's choice unasked.
  const override =
    choice === undefined
      ? task.tier?.override && { value: task.tier.value, reason: task.tier.override.reason }
      : choice === "auto"
        ? undefined
        : { value: choice, reason: (request.reason as string).trim() };

  task.files = files;
  task.tier = override
    ? {
        value: override.value,
        reasons: [...computed.reasons, `computed:${computed.tier}`],
        override: { reason: override.reason },
      }
    : { value: computed.tier, reasons: computed.reasons };

  const model = prepared.models?.[task.tier.value];
  // Never keep a model that was resolved for an earlier tier.
  if (model) task.model = model;
  else delete task.model;

  const how = override ? ` (override: ${override.reason})` : choice === "auto" ? ` (override dropped: ${request.reason})` : "";
  return `${task.id}: tier ${task.tier.value}${how}, ${files.length} file(s)`;
}
