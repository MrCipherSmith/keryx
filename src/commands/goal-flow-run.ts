// `/goal --flow <id> [--check "<command>"]`: carry out the plan of a flow, one task at a time.
//
// Made for long work with a small local model. `/goal --auto` keeps one conversation for the whole goal and ends
// when the model says it is done. A small model loses the thread in a long conversation and says "done" too early,
// so here each task starts with an empty context that holds only what it needs, a command decides whether the task
// is done, and every step is written to flow.json: after a stop or a crash the same command goes on.

import path from "node:path";
import { readFile } from "node:fs/promises";
import type { AgentDeps, AgentIO, CheckCommandResult, RunAgentTurnOptions, RunAgentTurnResult } from "./agent";
import { runAgentTurn, runCheckCommand } from "./agent";
import type { NormalizedMessage } from "../harness/provider/types";
import { isSlateSessionDetached, type SlateSessionRef } from "../session/slate-lifecycle";
import { redactSensitiveText } from "../security/redact";
import { attemptLog, taskResumeState } from "../flow/machine";
import { acPath, flowsRoot, resolveFlowDir } from "../flow/store";
import type { FlowService, FlowState, FlowTask } from "../flow/types";

/** Tries per task in one run: two in the same context, the last one in a clean context. */
export const TASK_TRIES = 3;
/** Waits after a failed model call. A local server needs a while to load a model again after a restart. */
export const MODEL_RETRY_WAITS_MS: readonly number[] = [30_000, 120_000, 300_000];

const GOAL_CHARS = 2_000;
const CRITERIA_CHARS = 2_000;
const RESULT_CHARS = 400;
const RESULTS_CHARS = 4_000;
const CHECK_OUTPUT_CHARS = 4_000;

export interface FlowRunArgs {
  readonly flowId: string;
  /** For the tasks that have no check of their own. */
  readonly check?: string;
}

const USAGE = '/goal --flow <id> [--check "<command>"]';

/** `undefined`: the line is an ordinary goal. `--flow` counts only as the first word, so prose about it stays prose. */
export function parseFlowRunArgs(raw: string): FlowRunArgs | { error: string } | undefined {
  const line = raw.trim();
  if (!/^--flow(?:\s|$)/.test(line)) return undefined;
  const match = /^--flow\s+([^\s-]\S*)(?:\s+--check\s+(\S.*))?$/.exec(line);
  if (match === null) return { error: `usage: ${USAGE}` };
  const quoted = match[2]?.trim();
  const check = quoted === undefined ? undefined : (/^(["'])(.*)\1$/.exec(quoted)?.[2] ?? quoted).trim();
  if (check === "") return { error: `usage: ${USAGE}` };
  return { flowId: match[1]!, ...(check === undefined ? {} : { check }) };
}

export interface FlowRunParams {
  readonly args: FlowRunArgs;
  readonly cwd: string;
  readonly io: AgentIO;
  readonly deps: AgentDeps;
  readonly history: NormalizedMessage[];
  readonly service: FlowService;
  readonly slateSession: SlateSessionRef | undefined;
  readonly turnOptions?: RunAgentTurnOptions;
  readonly onTurnResult?: (result: RunAgentTurnResult) => void;
  /** Test seams. */
  readonly runTurn?: typeof runAgentTurn;
  readonly runCheck?: typeof runCheckCommand;
  readonly sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
}

export type FlowRunOutcome = "done" | "stopped" | "refused";

/** Never throws: both shells start it without a handler. */
export async function runGoalOverFlow(params: FlowRunParams): Promise<FlowRunOutcome> {
  try {
    return await runTasks(params);
  } catch (error) {
    say(params.io, `stopped: ${error instanceof Error ? error.message : String(error)}. ${resumeHint(params.args)}`);
    return "stopped";
  }
}

async function runTasks(params: FlowRunParams): Promise<FlowRunOutcome> {
  const { args, cwd, io, service, slateSession } = params;
  const signal = params.turnOptions?.signal;
  const id = args.flowId;
  const opening = await service.get({ cwd, id });
  if (opening.status !== "in-progress") {
    say(io, `flow ${opening.id} is "${opening.status}", and only a flow in progress can be carried out. Freeze its criteria and start it with \`keryx flow start ${id}\`.`);
    return "refused";
  }
  const open = opening.tasks.filter((task) => task.status !== "done");
  // Read once, here: a check the model rewrites during the run does not count.
  const checks = new Map<string, string>();
  for (const task of open) {
    const check = task.check ?? args.check;
    if (check !== undefined) checks.set(task.id, check);
  }
  const unchecked = open.filter((task) => !checks.has(task.id));
  if (unchecked.length > 0) {
    say(io, [
      "every open task needs a command that proves it is done. Without one:",
      ...unchecked.map((task) => `  ${task.id}: ${task.title}`),
      `Set it with \`keryx flow task check ${id} <task> --command "<command>"\`, or give one for all of them: /goal --flow ${id} --check "<command>".`,
      `A task the plan does not need: \`keryx flow task done ${id} <task> --disposition skipped --reason "<why>"\`.`,
    ].join("\n"));
    return "refused";
  }
  if (open.length > 0) {
    say(io, [`flow ${opening.id}, ${open.length} of ${opening.tasks.length} tasks to do. Each is closed only when its check passes:`,
      ...open.map((task) => `  ${task.id}: ${task.title} [${checks.get(task.id)}]`)].join("\n"));
  }

  for (;;) {
    if (signal?.aborted === true) return stoppedByOperator(params);
    if (slateSession !== undefined && isSlateSessionDetached(slateSession)) {
      say(io, "stopped: another shell took this session over.");
      return "stopped";
    }
    const flow = await service.get({ cwd, id });
    const next = await service.next({ cwd, id });
    if (next.kind === "none") {
      say(io, `all ${flow.tasks.length} tasks of flow ${flow.id} are done and their checks passed. Its acceptance criteria are yours to confirm: \`keryx flow status ${id}\`.`);
      return "done";
    }
    if (next.kind !== "ready") {
      say(io, next.kind === "blocked"
        ? `stopped: no task can start. ${next.blocked.map(({ task, waitingOn }) => `${task.id} waits for ${waitingOn.join(", ")}`).join("; ")}.`
        : `stopped: flow ${flow.id} is closed.`);
      return "stopped";
    }
    const check = checks.get(next.task.id);
    if (check === undefined) {
      say(io, `stopped: ${next.task.id} was added during the run. Look at it and its check, then start again: /goal --flow ${id}`);
      return "stopped";
    }
    if (!(await carryOut(params, flow, next.task, check))) return "stopped";
  }
}

/** One task, up to {@link TASK_TRIES} tries. Returns whether the plan goes on. */
async function carryOut(params: FlowRunParams, flow: FlowState, task: FlowTask, check: string): Promise<boolean> {
  const { args, cwd, io, deps, history, service } = params;
  const signal = params.turnOptions?.signal;
  const id = args.flowId;
  const turnDeps: AgentDeps = { ...deps, hardDeny: (tool, input) => planRecordRefusal(tool, input) ?? deps.hardDeny?.(tool, input) };
  const verify = params.runCheck ?? runCheckCommand;
  const brief = await taskBrief(cwd, id, flow, task, check);
  const resumed = taskResumeState(task).kind === "unresolved";
  let failure = attemptLog(task).filter((entry) => entry.outcome === "failed").at(-1)?.detail;
  let message = "";

  for (let attempt = 1; attempt <= TASK_TRIES; attempt += 1) {
    const clean = attempt === 1 || attempt === TASK_TRIES;
    if (clean) {
      clearContext(io, deps, history);
      message = [
        brief,
        ...(resumed || attempt > 1 || failure !== undefined ? ["Earlier work on this task may already be in the files. Look at them first and keep what is right."] : []),
        ...(failure === undefined ? [] : [`The last try failed:\n${failure}`]),
      ].join("\n\n");
    }
    say(io, `${task.id}: ${task.title} (try ${attempt} of ${TASK_TRIES})`);
    await service.taskAttempt({ cwd, id, taskId: task.id, outcome: "started", detail: `goal run, check: ${check}` });

    const from = history.length;
    if (!(await runTaskTurn(params, turnDeps, message))) return false;
    const work = history.slice(from);

    let result: CheckCommandResult;
    // A wide check can pass before anything was done, and then it says nothing about this task.
    if (attempt === 1 && !resumed && !work.some((entry) => (entry.toolCalls?.length ?? 0) > 0)) {
      result = { status: "failed", output: "You ended without using any tool, so nothing was done. Do the task now with your tools." };
    } else {
      say(io, `${task.id}: checking with ${check}`);
      result = await verify(io, deps, check, signal === undefined ? {} : { signal });
    }
    if (signal?.aborted === true) {
      stoppedByOperator(params);
      return false;
    }
    if (result.status === "refused") {
      await service.taskAttempt({ cwd, id, taskId: task.id, outcome: "blocked", detail: oneLine(`the check could not run: ${result.output}`, RESULT_CHARS) });
      say(io, `stopped: the check of ${task.id} could not run: ${oneLine(result.output, RESULT_CHARS)}\n${resumeHint(args)}`);
      return false;
    }
    if (result.status === "passed") {
      const summary = workSummary(work);
      await service.taskDone({
        cwd, id, taskId: task.id, disposition: "completed",
        ...(summary === "" ? {} : { reason: summary }),
        evidenceRefs: [...(task.evidenceRefs ?? []), `check passed: ${check}`],
      });
      say(io, `${task.id}: done, the check passed.`);
      return true;
    }
    const tail = checkTail(result.output);
    await service.taskAttempt({ cwd, id, taskId: task.id, outcome: "failed", detail: oneLine(tail, RESULT_CHARS) });
    say(io, `${task.id}: the check failed.`);
    failure = tail;
    message = `The task ${task.id} is not done. The check \`${check}\` failed:\n${tail}\n\nFind the cause and fix it. Do not change the check or weaken a test to make it pass.`;
  }
  say(io, `stopped: ${task.id} "${task.title}" still fails its check after ${TASK_TRIES} tries. Earlier tasks are saved.\n${resumeHint(args)} A stronger model can take this one task: start keryx with it and run the same command.`);
  return false;
}

/** Runs one turn; a failed model call is tried again after a wait. `false`: the run is over, and why was said. */
async function runTaskTurn(params: FlowRunParams, deps: AgentDeps, message: string): Promise<boolean> {
  const { io, history, slateSession, args } = params;
  const signal = params.turnOptions?.signal;
  const options: RunAgentTurnOptions = {
    ...(params.turnOptions ?? {}),
    ...(slateSession === undefined ? {} : { slateSession, skipCloseTrigger: true, pruneArchive: true }),
  };
  const stopped = (): boolean => signal?.aborted === true;
  let text = message;
  for (let failures = 0; ; failures += 1) {
    const result = await (params.runTurn ?? runAgentTurn)(io, deps, history, text, options);
    params.onTurnResult?.(result);
    if (stopped() || (result.finishReason === "interrupted" && result.providerError === undefined)) {
      stoppedByOperator(params);
      return false;
    }
    if (result.providerError === undefined && result.rateLimited === undefined) return true;
    // Too long for the window: waiting changes nothing. The check decides, and the last try starts clean.
    if (result.providerError?.kind === "context_overflow") return true;
    const wait = result.providerError?.kind === "authentication" ? undefined : MODEL_RETRY_WAITS_MS[failures];
    const why = result.providerError?.message ?? "the provider is overloaded";
    if (wait === undefined) {
      say(io, `stopped: the model call fails: ${why}\n${resumeHint(args)}`);
      return false;
    }
    say(io, `the model call failed (${why}); trying again in ${Math.round(wait / 1000)} s.`);
    await (params.sleep ?? sleep)(wait, signal);
    if (stopped()) {
      stoppedByOperator(params);
      return false;
    }
    text = "The model call failed and the connection is back. Go on with the task above from where you stopped.";
  }
}

/** keryx records the progress. A model that closes its own task, or changes its check, would skip the check. */
function planRecordRefusal(tool: string, input: Record<string, unknown>): string | undefined {
  const command = typeof input.command === "string" ? input.command : undefined;
  const closes = command !== undefined && /\bflow\s+(?:task|ac|freeze|start|close|reopen|complete)\b/.test(command) && /keryx|cli\.ts/.test(command);
  const edits = /\.metaproject\/flows\/[^"\s]*flow\.json/.test(command ?? JSON.stringify(input));
  return closes || edits ? `${tool}: keryx records the progress of this plan itself. Do the task; its check is run after you finish.` : undefined;
}

/** Everything a task needs, for a model that remembers nothing of the tasks before it. */
async function taskBrief(cwd: string, id: string, flow: FlowState, task: FlowTask, check: string): Promise<string> {
  const dir = await resolveFlowDir(cwd, id);
  const description = await readText(path.join(flowsRoot(cwd), dir, "description.md"));
  const criteria = (await readText(acPath(cwd, dir))).split("\n").filter((line) => /^\s*- AC\d+:/.test(line));
  const wanted = new Set((task.acRefs ?? []).map((ref) => ref.toUpperCase()));
  const own = criteria.filter((line) => wanted.size === 0 || wanted.has(/AC\d+/.exec(line)![0]));
  const done = flow.tasks.filter((other) => other.status === "done");
  // The latest results matter most when not all of them fit.
  const results: string[] = [];
  let room = RESULTS_CHARS;
  for (const other of [...done].reverse()) {
    const line = `- ${other.id} ${other.title}: ${oneLine(other.dispositionReason ?? other.disposition ?? "done", RESULT_CHARS)}`;
    if (line.length > room) break;
    room -= line.length;
    results.unshift(line);
  }
  const plan = flow.tasks.map((other) => `${other.status === "done" ? "[x]" : other.id === task.id ? "[>]" : "[ ]"} ${other.id}: ${other.title}`);
  return [
    `You carry out one task of a plan. You see only this task's context; what earlier tasks did is in the files of the project.`,
    `Goal: ${flow.title}${section(description, "Problem")}${section(description, "Expected Outcome")}`,
    `Plan:\n${plan.join("\n")}`,
    ...(results.length > 0 ? [`Results of earlier tasks:\n${results.join("\n")}`] : []),
    ...(own.length > 0 ? [`Acceptance criteria:\n${cut(own.join("\n"), CRITERIA_CHARS)}`] : []),
    `Your task now is ${task.id}: ${task.title}${task.files?.length ? `\nFiles: ${task.files.join(", ")}` : ""}`,
    `When you finish, keryx runs \`${check}\`. The task is done only if that command succeeds, so run it yourself before you finish.`,
    `Do only ${task.id}. Do not start other tasks of the plan, and do not change the plan. End with one or two sentences that say what you changed and what the next task must know.`,
  ].join("\n\n");
}

/** A section of description.md that someone filled in; the template's hints say nothing about the goal. */
function section(description: string, title: string): string {
  const body = new RegExp(`^## ${title}\\n+([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, "m").exec(description)?.[1]?.trim() ?? "";
  if (body === "" || /^(?:Describe the problem precisely|What must be true when)/.test(body)) return "";
  return `\n${title}: ${cut(body, GOAL_CHARS)}`;
}

/** The same bookkeeping as a prune: the archive keeps the originals, the session goes on with the shorter context. */
function clearContext(io: AgentIO, deps: AgentDeps, history: NormalizedMessage[]): void {
  if (history.length === 0) return;
  io.onHistoryChange?.("tool");
  const removed = history.length;
  history.splice(0, removed);
  deps.onContextCompaction?.({ kind: "prune", removed, context: [], estimate: 0 });
}

/** What the next tasks are told: the model's last words and the files it edited. Some models leave the reply empty. */
function workSummary(work: readonly NormalizedMessage[]): string {
  const reply = work.filter((entry) => entry.role === "assistant" && (entry.toolCalls?.length ?? 0) === 0 && entry.content.trim() !== "").at(-1);
  const files = new Set<string>();
  for (const call of work.flatMap((entry) => entry.toolCalls ?? [])) {
    for (const file of editedFiles(call.name, parse(call.arguments))) files.add(file);
  }
  const edited = files.size === 0 ? "" : `Edited ${[...files].slice(0, 8).join(", ")}${files.size > 8 ? ` and ${files.size - 8} more` : ""}.`;
  return [edited, oneLine(reply?.content ?? "", RESULT_CHARS)].filter((part) => part !== "").join(" ");
}

function editedFiles(tool: string, input: Record<string, unknown> | undefined): string[] {
  if (input === undefined) return [];
  if (tool === "edit_file" && typeof input.path === "string") return [input.path];
  if (tool === "apply_patch" && typeof input.patch === "string") return [...input.patch.matchAll(/^\+\+\+ b\/(\S+)/gm)].map((match) => match[1]!);
  return [];
}

function parse(raw: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** The end of the output: that is where a test runner says what failed. */
function checkTail(output: string): string {
  const text = redactSensitiveText(output).trim();
  return text.length <= CHECK_OUTPUT_CHARS ? text || "(no output)" : `…${text.slice(-CHECK_OUTPUT_CHARS)}`;
}

function oneLine(text: string, limit: number): string {
  return cut(redactSensitiveText(text).replace(/\s+/g, " ").trim(), limit);
}

function cut(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit - 1)}…`;
}

async function readText(file: string): Promise<string> {
  return readFile(file, "utf8").catch(() => "");
}

function stoppedByOperator(params: FlowRunParams): "stopped" {
  say(params.io, `stopped. ${resumeHint(params.args)}`);
  return "stopped";
}

function resumeHint(args: FlowRunArgs): string {
  return `To go on from the first open task: /goal --flow ${args.flowId}${args.check === undefined ? "" : ` --check "${args.check}"`}`;
}

function say(io: AgentIO, text: string): void {
  const line = `\n/goal --flow: ${text}\n`;
  if (io.onSystem !== undefined) io.onSystem(line);
  else io.write(line);
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done, { once: true });
  });
}
