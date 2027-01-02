/** Flow 571: `flow task plan` and the per-task plan lines of `flow status`. */
import { style, symbols } from "../lib/ui";
import type { FlowService, FlowTask } from "../flow/types";
import type { ModelTier } from "../gdskills/model-tier";
import type { TaskTierModel } from "../gdskills/task-tier-model";
import { loadRoutingProviders } from "./routing-providers";
import { discoverSessionCatalogue } from "./session-catalogue";
import { taskTierModelHere, type TaskTierModelHereInput } from "./skills-tier-model";

const PLAN_ARGS =
  'keryx flow task plan <id> <taskId> --files <a,b,…> [--ac AC1,AC2] [--security] [--tier light|standard|deep|auto --reason "<why>"]';
const PLAN_USAGE = `Usage: ${PLAN_ARGS}`;

export const FLOW_TASK_PLAN_HELP =
  `${PLAN_ARGS}   (record the task's files and compute its tier; --tier overrides it, \`auto\` drops the override)`;

const VALUE_FLAGS: readonly string[] = ["--files", "--ac", "--tier", "--reason"];

/** Exactly two positionals and no flag but these: anything else is a usage error, not silently dropped. */
function parsePlan(args: string[]): { positionals: string[]; values: Map<string, string>; security: boolean } {
  const positionals: string[] = [];
  const values = new Map<string, string>();
  let security = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] as string;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    if (token === "--security") {
      security = true;
      continue;
    }
    const equals = token.indexOf("=");
    const name = equals > 0 ? token.slice(0, equals) : token;
    const value = equals > 0 ? token.slice(equals + 1) : args[index + 1];
    if (equals <= 0) index += 1;
    if (!VALUE_FLAGS.includes(name) || value === undefined || value.startsWith("--") || values.has(name)) {
      throw new Error(PLAN_USAGE);
    }
    values.set(name, value);
  }
  if (positionals.length !== 2 || !values.has("--files")) throw new Error(PLAN_USAGE);
  return { positionals, values, security };
}

/**
 * The resolver `flow task plan` runs with: every tier for this session and host,
 * reading the provider catalogue once, and at most once more when its rows are
 * too old. A caller inside the keryx shell process
 * passes `host: "keryx-shell"`; commands the shell runs are detected.
 */
export async function taskModelsHere(
  cwd: string,
  options: Omit<TaskTierModelHereInput, "tier" | "cwd"> = {},
): Promise<Record<ModelTier, TaskTierModel>> {
  const read =
    options.discover ??
    ((session) => discoverSessionCatalogue(session, { env: options.env ?? process.env, configDir: options.configDir }));
  let catalogue: ReturnType<typeof read> | undefined;
  const readAgain = options.reload ?? (() => loadRoutingProviders(false));
  let reloaded: ReturnType<typeof readAgain> | undefined;
  const at = (tier: ModelTier) =>
    taskTierModelHere({
      ...options,
      tier,
      cwd,
      discover: (session) => (catalogue ??= read(session)),
      reload: () => (reloaded ??= readAgain()),
    });
  const light = await at("light");
  const standard = await at("standard");
  const deep = await at("deep");
  // The notes are about the host's settings, so they are the same for every tier.
  for (const note of light.notes) console.error(`note: ${note}`);
  return { light: light.record, standard: standard.record, deep: deep.record };
}

/** `args` is what follows `flow task plan`. */
export async function runTaskPlan(service: FlowService, args: string[]): Promise<void> {
  const { positionals, values, security } = parsePlan(args);
  const taskId = positionals[1] as string;
  const flow = await service.taskPlan({
    cwd: process.cwd(),
    id: positionals[0] as string,
    taskId,
    files: (values.get("--files") as string).split(","),
    acRefs: values.get("--ac")?.split(","),
    security,
    tier: values.get("--tier"),
    reason: values.get("--reason"),
  });
  const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase()) as FlowTask;
  console.log(`  ${style.green(symbols.ok)} ${style.bold(task.id)} planned: tier ${style.bold(task.tier?.value ?? "")}`);
  console.log(`  ${style.dim(symbols.bullet)} files: ${(task.files ?? []).join(", ")}`);
  console.log(`  ${style.dim(symbols.bullet)} reasons: ${(task.tier?.reasons ?? []).join("; ")}`);
  if (task.tier?.override) {
    console.log(`  ${style.dim(symbols.bullet)} operator override: ${task.tier.override.reason}`);
  }
  console.log(`  ${style.dim(symbols.bullet)} model: ${task.model ? modelLabel(task.model) : "not resolved"}`);
}

function modelLabel(model: NonNullable<FlowTask["model"]>): string {
  // Named by nobody and not inherited: the shell's routing refuses the dispatch, so no model will do the work.
  if (!model.inherit && model.model === null) return `none (${model.reason})`;
  if (model.inherit || model.model === null) return `session's model (${model.reason})`;
  return model.provider === null ? model.model : `${model.model} (${model.provider})`;
}

/** The rows under a task in `flow status`; none for a task with no recorded plan or lane. */
export function taskPlanLines(task: Pick<FlowTask, "files" | "tier" | "model" | "lane" | "check">): string[] {
  const parts = [
    ...(task.tier ? [`tier: ${task.tier.value}${task.tier.override ? " (override)" : ""}`] : []),
    ...(task.model ? [`model: ${modelLabel(task.model)}`] : []),
    ...(task.lane?.pr ? [`PR: ${task.lane.pr}`] : []),
  ];
  return [
    ...(parts.length > 0 ? [`      ${parts.join(" · ")}`] : []),
    ...(task.files?.length ? [`      files: ${task.files.join(", ")}`] : []),
    ...(task.check ? [`      check: ${task.check}`] : []),
  ];
}
