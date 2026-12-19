// The assistant chat's per-turn budget on what its read tools return (keryx_query, projects_list, sessions_list,
// project_requests_list). Each call's own output is bounded already; this bounds their sum within one turn, so a
// model that re-runs variants of a query to see a cut remainder cannot pour a million tokens into one turn. Past the
// budget a call returns a short note that says to answer with what was shown. The turn is the call's abort signal: the
// agent loop hands every call of one turn the same one (`server.ts`, `turn.controller.signal`).

import type { InteractiveTool, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";

/** The env variable that sets the budget, in KB. */
export const TURN_OUTPUT_ENV = "KERYX_ASSISTANT_TURN_OUTPUT_KB";
export const DEFAULT_TURN_OUTPUT_KB = 120;
/** The bounds the env value is held to: below one capped keryx_query run, or into the megabytes, is no useful budget. */
export const TURN_OUTPUT_MIN_KB = 16;
export const TURN_OUTPUT_MAX_KB = 1024;

/** The budget in bytes: `KERYX_ASSISTANT_TURN_OUTPUT_KB` held to [16, 1024] KB, else 120 KB. */
export function turnOutputBudgetBytes(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const raw = env[TURN_OUTPUT_ENV]?.trim();
  const kb = raw === undefined || raw === "" ? Number.NaN : Number(raw);
  const held = Number.isFinite(kb) && kb > 0 ? Math.min(TURN_OUTPUT_MAX_KB, Math.max(TURN_OUTPUT_MIN_KB, kb)) : DEFAULT_TURN_OUTPUT_KB;
  return Math.round(held * 1024);
}

/** Bytes returned so far in each turn, by the turn's signal; a finished turn's entry goes with its signal. */
const spentByTurn = new WeakMap<AbortSignal, number>();

/** What a call gets once the turn's budget is spent. */
export function turnOutputSpentNote(tool: string, budgetBytes: number): string {
  return (
    `${tool}: this turn's tool output budget (${Math.round(budgetBytes / 1024)} KB) is spent; nothing was read. ` +
    "Answer the operator with what you have already, and say what is left to check; do not call more read tools in this turn."
  );
}

/**
 * `tool` with its output counted against the turn's budget. A call made once the budget is spent returns the note
 * instead of running; a call whose output crosses the budget is cut there, with a note saying the rest is not
 * retrievable in this turn. A call without a signal (no turn to count against) is passed through.
 */
export function withTurnOutputBudget(tool: InteractiveTool, budgetBytes: number | (() => number) = turnOutputBudgetBytes): InteractiveTool {
  const budgetOf = typeof budgetBytes === "number" ? () => budgetBytes : budgetBytes;
  const name = tool.definition.name;
  return {
    ...tool,
    invoke: async (input, ctx) => {
      const turn = ctx?.signal;
      if (turn === undefined) return tool.invoke(input, ctx);
      const budget = budgetOf();
      const spent = spentByTurn.get(turn) ?? 0;
      if (spent >= budget) return { output: turnOutputSpentNote(name, budget), isError: true };
      const result = await tool.invoke(input, ctx);
      return charge(turn, spent, budget, name, result);
    },
  };
}

function charge(turn: AbortSignal, spentBefore: number, budget: number, name: string, result: InteractiveToolResult): InteractiveToolResult {
  // Read again: another call of the same turn may have finished meanwhile.
  const spent = Math.max(spentBefore, spentByTurn.get(turn) ?? 0);
  const size = Buffer.byteLength(result.output);
  const room = budget - spent;
  if (size <= room) {
    spentByTurn.set(turn, spent + size);
    return result;
  }
  const kept = room > 0 ? Buffer.from(result.output).subarray(0, room).toString("utf8").replace(/\uFFFD$/, "") : "";
  spentByTurn.set(turn, budget);
  const note =
    `\n…[${name}: cut at this turn's tool output budget (${Math.round(budget / 1024)} KB): ${size - Buffer.byteLength(kept)} more bytes not shown, ` +
    "and not retrievable in this turn. Do not re-run it; answer with what is shown.]";
  // The whole output is not kept elsewhere either: a spill would hand the model the remainder this cut withholds.
  const { spill: _withheld, ...rest } = result;
  return { ...rest, output: `${kept}${note}` };
}
