/** Flow 571: `keryx flow next <id> --ready [--json]`. */
import { heading, note, style, symbols } from "../lib/ui";
import { closedFlowNextText, readMaxTaskWorkers, readyDecision, type HeldTask } from "../flow/service";
import type { FlowService } from "../flow/types";

export const FLOW_READY_HELP =
  "keryx flow next <id> --ready [--json]   (every task that can start now: dependencies done, no open attempt, no file shared with work in flight; a task without recorded files is listed alone; states the worker limit flow.max_task_workers and does not cut the list to it)";

function heldText(entry: HeldTask): string {
  const others = entry.with.join(", ");
  switch (entry.reason) {
    case "waiting-on-dependencies":
      return `waiting on ${others}`;
    case "attempt-open":
      return "an attempt has no recorded end";
    case "lane-open":
      return "its lane is open";
    case "files-held":
      return `may share a file with work in flight: ${others}`;
    case "runs-alone":
      // The task held is not always the one without files: behind a first task that records none, every other
      // candidate waits, its own files recorded or not.
      return (entry.task.files ?? []).some((file) => file.trim() !== "")
        ? `waits for ${others}, which records no files and so starts alone`
        : `records no files, so it starts alone, not beside ${others}`;
  }
}

export async function runReady(service: FlowService, id: string, json: boolean): Promise<void> {
  const cwd = process.cwd();
  const [flow, maxWorkers] = await Promise.all([service.get({ cwd, id }), readMaxTaskWorkers(cwd)]);
  const decision = readyDecision(flow);
  if (decision.kind === "blocked") process.exitCode = 1;
  if (json) {
    console.log(JSON.stringify({ ...decision, maxWorkers }, null, 2));
    return;
  }
  const limit = `  ${style.dim(`${symbols.bullet} worker limit: ${maxWorkers} (flow.max_task_workers)`)}`;
  if (decision.kind === "closed") {
    const text = closedFlowNextText(id);
    console.log(`  ${style.yellow("!")} ${text.charAt(0).toUpperCase()}${text.slice(1)}`);
    console.log(limit);
    return;
  }
  if (decision.kind === "none") {
    console.log(`  ${style.green(symbols.ok)} Every task is done.`);
    console.log(limit);
    return;
  }

  if (decision.kind === "ready") {
    heading(`${decision.ready.length} task(s) can start now`);
    for (const { task, overlaps } of decision.ready) {
      const shared = overlaps.length === 0 ? "" : ` ${style.yellow(`shares files with ${overlaps.join(", ")}: start one of them`)}`;
      console.log(`  ${style.cyan(symbols.arrow)} ${style.bold(task.id)} ${task.title} ${style.dim(`(${task.kind})`)}${shared}`);
    }
  } else if (decision.kind === "waiting") {
    heading(`${style.yellow("!")} Nothing can start until work in flight ends`);
  } else {
    heading(`${style.red(symbols.cross)} Blocked: ${decision.held.length} task(s) remain and none can start`);
  }
  console.log(limit);
  if (decision.cycle.length > 0) {
    console.log(`  ${style.red(symbols.cross)} Blocked by a dependency cycle: ${decision.cycle.join(", ")}`);
  }
  for (const entry of decision.held) {
    console.log(`  ${style.dim(symbols.bullet)} ${style.bold(entry.task.id)} ${entry.task.title} ${style.dim(heldText(entry))}`);
  }
  if (decision.kind === "blocked") note("`keryx flow check` names what is wrong with the dependencies.");
}
