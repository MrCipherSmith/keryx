import { readFile } from "node:fs/promises";
import path from "node:path";
import { REVIEW_GATE_CONFIG_PATH } from "./review-gate";

const DEFAULT_MAX_TASK_WORKERS = 3;

/**
 * `flow.max_task_workers` from `.metaproject/tasks.config.json`: how many task
 * workers may run at once. A whole number above zero is taken as written;
 * anything else, including a missing or unparsable file, is the default.
 */
export async function readMaxTaskWorkers(cwd: string): Promise<number> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(cwd, REVIEW_GATE_CONFIG_PATH), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_MAX_TASK_WORKERS;
    const flow = (parsed as Record<string, unknown>)["flow"];
    if (typeof flow !== "object" || flow === null) return DEFAULT_MAX_TASK_WORKERS;
    const value = (flow as Record<string, unknown>)["max_task_workers"];
    return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_TASK_WORKERS;
  } catch {
    // The setting only advises how many workers to run, so a file that cannot
    // be read gets the default instead of stopping `flow next`.
    return DEFAULT_MAX_TASK_WORKERS;
  }
}
