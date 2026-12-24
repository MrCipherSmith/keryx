import { taskAttemptCount } from "../../../src/flow/machine";

/**
 * The number of tries `keryx flow status` shows for a task of a raw `flow.json`. Same rule as `attempt_count`
 * in src-tauri/src/flows/parse.rs; both are tested on src-tauri/tests/fixtures/flows/attempt-counts.json.
 */
export function flowTaskAttempts(schemaVersion: unknown, task: Record<string, unknown>): number {
  // A version 1 package may have no attempt records: keryx reads a task that left `todo` as one try.
  if (schemaVersion === 1 && task.attempts === undefined) return task.status === "todo" ? 0 : 1;
  const raw = (task.attempts ?? {}) as { count?: unknown; log?: unknown };
  return taskAttemptCount({
    attempts: { count: typeof raw.count === "number" ? raw.count : 0, log: Array.isArray(raw.log) ? raw.log : [] },
  });
}
