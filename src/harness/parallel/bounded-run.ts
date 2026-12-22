// Every item of a list at once, at most `maxParallel` in flight, through the same wave scheduler the agent loop's
// concurrent `spawn_subagent` batch uses. Core modules take this as an injected runner (they never import the harness).

import { executeWaves, planWaves, type ChildTask } from "./scheduler";

/** `run` must not throw for an item that may fail on its own: a rejection rejects the whole list. */
export async function runBounded<T, R>(
  items: readonly { id: string; value: T }[],
  maxParallel: number,
  run: (value: T) => Promise<R>,
): Promise<Map<string, R>> {
  if (items.length === 0) return new Map();
  // Nominal runtime: the scheduler is used for its bounded, ordered waves; each item's real deadline is the runner's.
  const nominal = 60_000;
  const tasks: Array<ChildTask & { value: T }> = items.map(({ id, value }) => ({
    taskId: id,
    dependsOn: [],
    budgetRequest: { reservationId: id, maxRuntimeMs: nominal },
    value,
  }));
  const plan = planWaves(tasks, { maxConcurrency: maxParallel, parentRemaining: { maxRuntimeMs: nominal * tasks.length } });
  if (!plan.ok) throw new Error(`the reviewer wave could not be planned: ${plan.reason}`);
  return executeWaves(tasks, plan.waves, { run: (task) => run(task.value) });
}
