import { taskAttemptCount } from "../../../src/flow/machine";

/**
 * The number of tries `keryx flow status` shows for a task of a raw `flow.json`. Same rule as `attempt_count`
 * in src-tauri/src/flows/parse.rs; both are tested on src-tauri/tests/fixtures/flows/attempt-counts.json.
 */
export function flowTaskAttempts(schemaVersion: unknown, task: Record<string, unknown>): number {
  // A version 1 package may have no attempt records: keryx reads a task that left `todo` as one try.
  if (schemaVersion === 1 && task.attempts === undefined) return task.status === "todo" ? 0 : 1;
  // keryx's own reader takes a damaged record as it is, so the bridge passes it through untouched.
  return taskAttemptCount({ attempts: task.attempts } as Parameters<typeof taskAttemptCount>[0]);
}
