/** Push triggers one machine may cause in a row before the rest are dropped. */
export const LIVE_SHELL_TRANSITION_BURST = 30;
/** One more trigger is allowed again after this long, so a machine sustains thirty a minute. */
export const LIVE_SHELL_TRANSITION_REFILL_MS = 2_000;

/**
 * The one allowance of push triggers a machine may cause. A machine reports its own state, so the number of people
 * it can have told is bounded per machine id, on every path that ends in a push (a live shell's transition and a
 * Hub-started session's approval request or end of turn alike): a new shell, run or approval id does not start a
 * new count.
 */
export function createPushAllowance(clock: () => number) {
  /** Per machine: the triggers it may still cause and when that was counted. A machine at its full allowance has no entry. */
  const allowances = new Map<string, { left: number; at: number }>();
  return {
    /**
     * Runs `send` within the machine's allowance. `send` says whether anybody was told: `false` uses nothing up.
     * Returns `dropped` when the machine is over its allowance and `send` was not run.
     */
    take<T>(machineId: string, send: () => { result: T; used: boolean }): { result: T } | "dropped" {
      const now = clock();
      const held = allowances.get(machineId);
      const left = held ? Math.min(LIVE_SHELL_TRANSITION_BURST, held.left + Math.floor((now - held.at) / LIVE_SHELL_TRANSITION_REFILL_MS)) : LIVE_SHELL_TRANSITION_BURST;
      // Whole refill steps only: the remainder of a step stays counted towards the next one.
      const at = held && left < LIVE_SHELL_TRANSITION_BURST ? held.at + Math.floor((now - held.at) / LIVE_SHELL_TRANSITION_REFILL_MS) * LIVE_SHELL_TRANSITION_REFILL_MS : now;
      if (left <= 0) return "dropped";
      const { result, used } = send();
      const remaining = used ? left - 1 : left;
      if (remaining >= LIVE_SHELL_TRANSITION_BURST) allowances.delete(machineId);
      else allowances.set(machineId, { left: remaining, at });
      return { result };
    },
    clear(): void { allowances.clear(); },
  };
}
export type PushAllowance = ReturnType<typeof createPushAllowance>;
