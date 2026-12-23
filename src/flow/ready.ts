/**
 * Flow 571: `flow next --ready` — every task that can start now, for a flow
 * that runs tasks side by side in lanes.
 *
 * `nextTask` answers with one task. This answers with all of them, and says for
 * each task it holds back what holds it. Pure over a loaded task list: it reads
 * `files` and `lane`, and writes nothing.
 */
import { taskResumeState, tasksInCycles, type TaskResumeState } from "./machine";
import type { FlowState, FlowTask } from "./types";

/** Why a task that is not done cannot start now. `with` names the tasks behind it. */
export type HeldTask = { task: FlowTask; with: string[] } & (
  /** A `dependsOn` task is not done, or does not exist. */
  | { reason: "waiting-on-dependencies" }
  /** An attempt is open, or the attempt log cannot say it ended. */
  | { reason: "attempt-open"; resume: TaskResumeState }
  /** Its own lane is open: it has already started. */
  | { reason: "lane-open" }
  /** It may share a file with work in flight: an open lane, or an open attempt. */
  | { reason: "files-held" }
  /** It records no files, so it starts only alone; `with` is what it would run beside. */
  | { reason: "runs-alone" }
  /** It records files, but the first task in line records none and so starts alone; `with` names that task. */
  | { reason: "waits-for-lone-task" }
);

/** A startable task, and the other listed tasks that share a file with it. */
export type ReadyTask = { task: FlowTask; overlaps: string[] };

/**
 * `ready` — something can start. `waiting` — nothing can until work in flight
 * ends. `blocked` — nothing can, and nothing in flight will change that, or a
 * dependency cycle is part of the reason. `none` — every task is done.
 */
export type ReadyDecision =
  | { kind: "ready" | "waiting" | "blocked"; ready: ReadyTask[]; held: HeldTask[]; cycle: string[] }
  | { kind: "none"; ready: []; held: []; cycle: [] }
  | { kind: "closed"; unresolved: [] };

/** One spelling per path, so `./src/a.ts` and `src/a.ts` are one file. */
function normalized(file: string): string {
  const parts: string[] = [];
  for (const part of file.trim().replaceAll("\\", "/").split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts[parts.length - 1] !== "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

/** The same path, or one a directory holding the other. `""` is the repository root. */
function pathsOverlap(a: string, b: string): boolean {
  return a === b || a === "" || b === "" || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function recordedFiles(task: FlowTask): string[] {
  return (task.files ?? []).filter((file) => file.trim() !== "").map(normalized);
}

/** Whether two tasks may touch one file. A task with no recorded files may touch any. */
function mayShareFiles(a: FlowTask, b: FlowTask): boolean {
  const left = recordedFiles(a);
  const right = recordedFiles(b);
  if (left.length === 0 || right.length === 0) return true;
  return left.some((x) => right.some((y) => pathsOverlap(x, y)));
}

export function readyTasks(tasks: readonly FlowTask[]): Exclude<ReadyDecision, { kind: "closed" }> {
  const open = tasks.filter((task) => task.status !== "done");
  if (open.length === 0) return { kind: "none", ready: [], held: [], cycle: [] };

  const byId = new Map(tasks.map((task) => [task.id.toUpperCase(), task]));
  // Work in flight holds its files: an open lane, or an open attempt, since a
  // worker is dispatched before its lane is recorded.
  const busy = open.filter((task) => task.lane !== undefined || taskResumeState(task).kind === "unresolved");
  const held: HeldTask[] = [];
  const candidates: FlowTask[] = [];
  for (const task of open) {
    const waitingOn = (task.dependsOn ?? [])
      .map((dependency) => dependency.toUpperCase())
      .filter((dependency) => byId.get(dependency)?.status !== "done");
    const resume = taskResumeState(task);
    const holders = busy.filter((other) => other !== task && mayShareFiles(task, other)).map((other) => other.id);
    if (waitingOn.length > 0) held.push({ task, reason: "waiting-on-dependencies", with: waitingOn });
    else if (resume.kind === "unresolved") held.push({ task, reason: "attempt-open", with: [], resume });
    else if (task.lane !== undefined) held.push({ task, reason: "lane-open", with: [] });
    else if (holders.length > 0) held.push({ task, reason: "files-held", with: holders });
    else candidates.push(task);
  }

  // A task with no recorded files starts alone. Task order decides: first in line
  // it is the whole list; behind a task with files it waits for those to finish.
  let startable = candidates;
  const [first] = candidates;
  if (first !== undefined) {
    const alone = recordedFiles(first).length === 0;
    startable = alone ? [first] : candidates.filter((task) => recordedFiles(task).length > 0);
    for (const task of candidates) {
      if (!startable.includes(task)) {
        const reason = recordedFiles(task).length === 0 ? "runs-alone" : "waits-for-lone-task";
        held.push({ task, reason, with: startable.map((other) => other.id) });
      }
    }
  }

  const ready = startable.map((task) => ({
    task,
    overlaps: startable.filter((other) => other !== task && mayShareFiles(task, other)).map((other) => other.id),
  }));
  // Over unfinished tasks only: a done task orders nothing, so it closes no
  // loop. A task depending on itself is a cycle the peel does not report.
  const selfDependent = open
    .filter((task) => (task.dependsOn ?? []).some((dependency) => dependency.toUpperCase() === task.id.toUpperCase()))
    .map((task) => task.id.toUpperCase());
  const cycle = [...new Set([...tasksInCycles(open), ...selfDependent])].sort();
  // Whatever holds files is in flight, also a task held for its dependencies.
  const kind = ready.length > 0 ? "ready" : cycle.length === 0 && busy.length > 0 ? "waiting" : "blocked";
  return { kind, ready, held, cycle };
}

/** `flow next --ready` for one flow. A closed flow answers as `flow next` does. */
export function readyDecision(flow: Pick<FlowState, "status" | "tasks">): ReadyDecision {
  if (flow.status === "closed") return { kind: "closed", unresolved: [] };
  return readyTasks(flow.tasks);
}
