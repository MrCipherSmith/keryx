// The name of a step. Every name returned here is assembled from the lists in
// this file and the CLI's own subcommand table, so no text from a transcript can reach the output: an unknown tool,
// program or subcommand becomes a fixed generic name.

import { GROUP_SUBCOMMANDS } from "../../lib/group-subcommands";
import { editsInPlace, invocationOf, parseCommandLine, ASSIGNMENT, type Pipeline, type Stage } from "./shell-commands";
import { verdictFor, type Verdict } from "./verdicts";

const TOOLS = new Set([
  "Agent", "AskUserQuestion", "Edit", "EnterPlanMode", "EnterWorktree", "ExitPlanMode", "ExitWorktree", "Glob", "Grep",
  "Monitor", "NotebookEdit", "Read", "ScheduleWakeup", "SendMessage", "Skill", "SubagentHandback", "TaskCreate",
  "TaskGet", "TaskList", "TaskOutput", "TaskStop", "TaskUpdate", "TodoWrite", "ToolSearch", "WebFetch", "WebSearch",
  "Workflow", "Write",
]);

/** keryx commands that take no subcommand, so the CLI's subcommand table has no entry for them. */
export const KERYX_PLAIN: ReadonlySet<string> = new Set(["doctor", "init", "update"]);

const GH_AREAS = new Set(["api", "auth", "issue", "label", "pr", "release", "repo", "run", "search", "workflow"]);
const GH_ACTIONS = new Set([
  "checkout", "checks", "close", "comment", "create", "diff", "download", "edit", "list", "merge", "ready", "reopen",
  "rerun", "review", "status", "switch", "token", "view", "watch",
]);
const GIT_SUBCOMMANDS = new Set([
  "add", "apply", "blame", "branch", "checkout", "cherry-pick", "clone", "commit", "config", "diff", "fetch", "grep",
  "init", "log", "ls-files", "ls-remote", "ls-tree", "merge", "merge-base", "mv", "pull", "push", "rebase", "reflog",
  "remote", "reset", "restore", "rev-list", "rev-parse", "rm", "show", "show-ref", "stash", "status", "switch",
  "symbolic-ref", "tag", "worktree",
]);
const PROGRAMS = new Set([
  "awk", "bash", "bun", "bunx", "cargo", "cat", "chmod", "cp", "curl", "diff", "docker", "find", "grep", "head", "jq",
  "ls", "make", "mkdir", "mv", "node", "npm", "npx", "open", "pnpm", "python", "python3", "rg", "rm", "sed", "sh",
  "sleep", "tail", "tar", "touch", "tsc", "wc", "yarn",
]);

/** Commands that only set the scene for the next one. */
const SCENERY = new Set([".", ":", "[", "[[", "cd", "echo", "exit", "export", "local", "printf", "pwd", "return", "set", "source", "test", "true", "unset"]);
/** Preparation or waiting for another command: it names the step only when nothing else does. */
const SETUP = new Set(["mkdir", "sleep", "touch"]);
/** First stages that only feed a pipe; a later stage that is more than a filter is the command. */
const PRINTERS = new Set(["cat", "echo", "printf"]);
/** Stages that only reshape what the command before them printed. `sed` counts unless it edits a file. */
const FILTERS = new Set(["awk", "cat", "cut", "grep", "head", "jq", "less", "sed", "sort", "tail", "tr", "uniq", "wc"]);
/** Segments that start with these carry no command of their own. */
const HEADERS = new Set(["case", "done", "esac", "fi", "for", "}", ")"]);

export const OTHER_TOOL = "other tool";
export const MCP_TOOL = "mcp tool";
/** Host tools an orchestrator calls on every step: worth their own row. */
const HOST_TOOLS: ReadonlyMap<string, string> = new Map([
  ["mcp__ccd_turn__update_plan", "task list update"],
  ["mcp__ccd_turn__wrap_up", "turn wrap-up"],
]);
/** Programs that run code written on the spot. */
const SCRIPTS = new Set(["sh: awk", "sh: node", "sh: python", "sh: python3"]);
const OTHER_SHELL = "sh: other";

export function stepName(tool: string, input: Readonly<Record<string, unknown>>): string {
  if (tool === "Bash") return shellStep(typeof input.command === "string" ? input.command : "");
  if (tool === "Task") return "Agent";
  if (TOOLS.has(tool)) return tool;
  const host = HOST_TOOLS.get(tool);
  if (host !== undefined) return host;
  return tool.startsWith("mcp__") ? MCP_TOOL : OTHER_TOOL;
}

/** Which command names a line: one that needs the model, else the mechanical one over the look-around. */
const RANK: Record<Verdict, number> = { batch: 0, code: 1, ai: 2 };

/**
 * One name for a command line: the first command that needs the model, else the
 * first mechanical one, else the first. So `git status && python3 x.py` is not a
 * `git` step. A script next to a keryx review, keryx flow or gh command is named
 * after both: it is glue around that command, not work of its own.
 */
export function shellStep(command: string): string {
  let chosen: string | undefined;
  let setup: string | undefined;
  let glued: string | undefined;
  for (const pipeline of parseCommandLine(command)) {
    const { stage, step } = namingStage(pipeline);
    if (step === undefined) continue;
    const { words } = stage;
    glued ??= /^(?:keryx review|keryx flow|gh(?! auth))(?= |$)/.exec(step)?.[0];
    // `ROOT=$(git rev-parse …)` only fetches a value for what follows.
    const fetches = words.every((word) => ASSIGNMENT.test(word)) && verdictFor(step) !== "ai";
    if (fetches || SETUP.has(step.slice("sh: ".length))) setup ??= step;
    else if (chosen === undefined || RANK[verdictFor(step)] > RANK[verdictFor(chosen)]) chosen = step;
  }
  if (chosen !== undefined && glued !== undefined && SCRIPTS.has(chosen)) return `${glued} + script`;
  return chosen ?? setup ?? OTHER_SHELL;
}

/** The stage a pipeline is named after, with its step. */
function namingStage(pipeline: Pipeline): { stage: Stage; step: string | undefined } {
  const first = pipeline[0] as Stage;
  if (PRINTERS.has(invocationOf(first.words).program) && !first.writes) {
    for (const stage of pipeline.slice(1)) {
      const { program, args } = invocationOf(stage.words);
      if (FILTERS.has(program) && !(program === "sed" && editsInPlace(args))) continue;
      const step = stepOfStage(stage);
      if (step !== undefined) return { stage, step };
    }
  }
  return { stage: first, step: stepOfStage(first) };
}

function stepOfStage({ words, writes }: Stage): string | undefined {
  const { program, args, captured } = invocationOf(words);
  // `ID=$(keryx …)` on its own still runs that command.
  if (program === "") {
    const inner = words.map((word) => /^\w+=\$\(([\s\S]*)\)$/.exec(word)?.[1]).find((found) => found !== undefined);
    if (inner !== undefined) return shellStep(inner);
    return writes ? "sh: write file" : undefined;
  }
  const step = stepOfInvocation(program, args, writes);
  // `ctx run -- <cmd>` only captures the output: the step is the command it runs.
  return captured ? (step ?? "keryx ctx run") : step;
}

function stepOfInvocation(program: string, args: readonly string[], writes: boolean): string | undefined {
  if (HEADERS.has(program)) return undefined;
  if (SCENERY.has(program)) return writes ? "sh: write file" : undefined;
  if (program === "keryx") return keryxStep(args);
  if (program === "git") return gitStep(args);
  if (program === "gh") return ghStep(args);
  if (program === "cat" && writes) return "sh: write file";
  if (program === "sed" && editsInPlace(args)) return "sh: sed -i";
  if (program === "find" && args.some((arg) => arg === "-exec" || arg === "-delete")) return "sh: find -exec";
  return PROGRAMS.has(program) ? `sh: ${program}` : OTHER_SHELL;
}

function keryxStep(words: readonly string[]): string {
  const [group, sub] = words.filter((word) => !word.startsWith("-"));
  const subcommands = group === undefined ? undefined : GROUP_SUBCOMMANDS.get(group);
  if (group === undefined || (subcommands === undefined && !KERYX_PLAIN.has(group))) return "keryx (other)";
  if (sub === undefined) return `keryx ${group}`;
  return subcommands?.includes(sub) ? `keryx ${group} ${sub}` : `keryx ${group} (other)`;
}

function gitStep(words: readonly string[]): string {
  let at = 0;
  while (at < words.length && (words[at] as string).startsWith("-")) {
    at += words[at] === "-C" || words[at] === "-c" ? 2 : 1;
  }
  const sub = words[at];
  if (sub === undefined) return "git";
  return GIT_SUBCOMMANDS.has(sub) ? `git ${sub}` : "git (other)";
}

function ghStep(words: readonly string[]): string {
  const [area, action] = words;
  if (area === undefined || !GH_AREAS.has(area)) return "gh (other)";
  return action !== undefined && GH_ACTIONS.has(action) && area !== "api" ? `gh ${area} ${action}` : `gh ${area}`;
}
