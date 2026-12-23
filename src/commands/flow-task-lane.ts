/** Flow 571: `keryx flow task lane`. */
import { parseArgs } from "node:util";
import { style, symbols } from "../lib/ui";
import type { FlowService } from "../flow/types";

const USAGE = "Usage: keryx flow task lane <id> <taskId> --branch <branch> [--pr <url>]";

export const FLOW_TASK_LANE_HELP =
  "keryx flow task lane <id> <taskId> --branch <branch> [--pr <url>]   (task-prs flows: the task's own branch and its pull request into the flow branch; `task done` then waits for that merge)";

/** `args` starts after `lane`. Anything unexpected is a usage error, never dropped. */
function parse(args: string[]): { id: string; taskId: string; branch: string; pr: string | undefined } {
  const parsed = (() => {
    try {
      return parseArgs({
        args,
        allowPositionals: true,
        options: { branch: { type: "string", multiple: true }, pr: { type: "string", multiple: true } },
      });
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`, { cause: error });
    }
  })();
  const [id, taskId, ...extra] = parsed.positionals;
  const [branch, ...moreBranches] = parsed.values.branch ?? [];
  const [pr, ...morePrs] = parsed.values.pr ?? [];
  if (!id || !taskId || !branch?.trim() || pr?.trim() === "" || extra.length + moreBranches.length + morePrs.length > 0) {
    throw new Error(USAGE);
  }
  return { id, taskId, branch, pr };
}

export async function runTaskLane(service: FlowService, args: string[]): Promise<void> {
  const { id, taskId, branch, pr } = parse(args);
  const flow = await service.taskLane({ cwd: process.cwd(), id, taskId, branch, pr });
  const task = flow.tasks.find((item) => item.id.toUpperCase() === taskId.toUpperCase());
  console.log(
    `  ${style.green(symbols.ok)} ${style.bold(task?.id ?? taskId)} lane: ${task?.lane?.branch} ` +
      `${style.dim(symbols.arrow)} ${task?.lane?.pr ? style.cyan(task.lane.pr) : style.dim("no pull request yet")}`,
  );
}
