/** Flow 571: `keryx flow task lane`. */
import { parseArgs } from "node:util";
import { style, symbols } from "../lib/ui";
import type { FlowService } from "../flow/types";

const USAGE =
  "Usage: keryx flow task lane <id> <taskId> --branch <branch> [--pr <url>]\n" +
  '       keryx flow task lane <id> <taskId> --clear --reason "<why>"';

export const FLOW_TASK_LANE_HELP: readonly string[] = [
  "keryx flow task lane <id> <taskId> --branch <branch> [--pr <url>]   (task-prs flows: the task's own branch and its pull request into the flow branch; `task done` then waits for that merge)",
  'keryx flow task lane <id> <taskId> --clear --reason "<why>"   (take off a lane recorded by mistake; journaled)',
];

type Parsed = { id: string; taskId: string } & ({ branch: string; pr: string | undefined } | { clear: string });

/** `args` starts after `lane`. Anything unexpected is a usage error, never dropped. */
function parse(args: string[]): Parsed {
  const parsed = (() => {
    try {
      return parseArgs({
        args,
        allowPositionals: true,
        options: {
          branch: { type: "string", multiple: true },
          pr: { type: "string", multiple: true },
          clear: { type: "boolean" },
          reason: { type: "string", multiple: true },
        },
      });
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`, { cause: error });
    }
  })();
  const { clear, branch = [], pr = [], reason = [] } = parsed.values;
  const [id, taskId, ...extra] = parsed.positionals;
  const given = [...branch, ...pr, ...reason];
  const counts = clear
    ? branch.length === 0 && pr.length === 0 && reason.length === 1
    : branch.length === 1 && pr.length <= 1 && reason.length === 0;
  if (!id || !taskId || extra.length > 0 || !counts || given.some((value) => value.trim() === "")) {
    throw new Error(USAGE);
  }
  return clear ? { id, taskId, clear: reason[0] as string } : { id, taskId, branch: branch[0] as string, pr: pr[0] };
}

export async function runTaskLane(service: FlowService, args: string[]): Promise<void> {
  const input = parse(args);
  const flow = await service.taskLane({ cwd: process.cwd(), ...input });
  const task = flow.tasks.find((item) => item.id.toUpperCase() === input.taskId.toUpperCase());
  const lane = task?.lane;
  console.log(
    `  ${style.green(symbols.ok)} ${style.bold(task?.id ?? input.taskId)} lane: ` +
      (lane
        ? `${lane.branch} ${style.dim(symbols.arrow)} ${lane.pr ? style.cyan(lane.pr) : style.dim("no pull request yet")}`
        : style.dim("cleared")),
  );
}
