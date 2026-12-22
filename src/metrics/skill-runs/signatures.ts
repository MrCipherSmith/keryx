// The name of a step. Every name returned here is assembled from the lists in
// this file and the CLI's own subcommand table, so no text from a transcript can reach the output: an unknown tool,
// program or subcommand becomes a fixed generic name.

import { GROUP_SUBCOMMANDS } from "../../lib/group-subcommands";
import { editsInPlace, invocationOf, keryxCommandOf, parseCommandLine, ASSIGNMENT, type Pipeline, type Stage } from "./shell-commands";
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
  "ls", "make", "mkdir", "mv", "node", "npm", "npx", "open", "perl", "pnpm", "python", "python3", "rg", "rm", "sed", "sh",
  "sleep", "tail", "tar", "touch", "tsc", "wc", "yarn",
]);

/** Commands that only set the scene for the next one. */
const SCENERY = new Set([
  ".", ":", "[", "[[", "cd", "command", "echo", "exit", "export", "local", "printf", "pwd", "read", "return", "set", "source",
  "test", "true", "unset",
]);
/** Preparation or waiting for another command: it names the step only when nothing else does. */
const SETUP = new Set(["mkdir", "sleep", "touch"]);
/** First stages that only feed a pipe: a later stage with a step of its own is the command. */
const PRINTERS = new Set(["cat", "echo", "printf"]);
/** Later stages that only reshape what the command before them printed. `sed` counts unless it edits a file. */
const FILTERS = new Set([
  "awk", "base64", "basename", "cat", "cksum", "cmp", "column", "comm", "cut", "dirname", "expand", "fmt", "fold", "grep",
  "head", "iconv", "jq", "less", "md5", "md5sum", "more", "nl", "od", "paste", "rev", "sed", "sha1sum", "sha256sum",
  "shasum", "sort", "strings", "tac", "tail", "tee", "tr", "unexpand", "uniq", "wc", "xargs", "xxd",
]);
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
const SCRIPTS = new Set(["sh: awk", "sh: node", "sh: perl", "sh: python", "sh: python3"]);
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

/** An assignment whose whole value is one substitution, `$(…)` or backticks; `$((…))` is arithmetic. */
const SUBSTITUTED = /^[A-Za-z_]\w*\+?=(?:\$\((?!\()([\s\S]*)\)|`([^`]*)`)$/;
/** How many substitutions inside one another are still named. */
const MAX_NAMED_DEPTH = 8;

/**
 * One name for a command line: the first command that needs the model, else the
 * first mechanical one, else the first. So `git status && python3 x.py` is not a
 * `git` step. Every stage of a pipeline counts, filters after the first one
 * apart. A script next to a keryx review, keryx flow or gh command is named
 * after both: it is glue around that command, not work of its own.
 */
export function shellStep(command: string): string {
  return namedStep(command, 0) ?? OTHER_SHELL;
}

/** {@link shellStep}, or `undefined` when no command on the line has a step. */
function namedStep(command: string, depth: number): string | undefined {
  let chosen: string | undefined;
  let setup: string | undefined;
  let glued: string | undefined;
  for (const { words, step } of parseCommandLine(command).flatMap((pipeline) => namingStages(pipeline, depth))) {
    glued ??= /^(?:keryx review|keryx flow|gh(?! auth))(?= |$)/.exec(step)?.[0];
    // `ROOT=$(git rev-parse …)` only fetches a value for what follows.
    const fetches = words.every((word) => ASSIGNMENT.test(word)) && verdictFor(step) !== "ai";
    if (fetches || SETUP.has(step.slice("sh: ".length))) setup ??= step;
    else if (chosen === undefined || RANK[verdictFor(step)] > RANK[verdictFor(chosen)]) chosen = step;
  }
  if (chosen !== undefined && glued !== undefined && SCRIPTS.has(chosen)) return `${glued} + script`;
  return chosen ?? setup;
}

interface Named {
  readonly words: readonly string[];
  readonly step: string;
}

function isFilter({ words }: Stage): boolean {
  const { program, args, captured } = invocationOf(words);
  // `| keryx ctx run -- true` only stores what it is given.
  if (captured && (program === "" || SCENERY.has(program))) return true;
  return FILTERS.has(program) && !(program === "sed" && editsInPlace(args));
}

/** A redirect of standard output, or `tee` into a file. */
function writesFile({ words, writes }: Stage): boolean {
  if (writes) return true;
  const { program, args } = invocationOf(words);
  return program === "tee" && args.some((arg) => !arg.startsWith("-") && arg !== "/dev/null");
}

/** The stages a pipeline can be named after, with their steps. */
function namingStages({ stages }: Pipeline, depth: number): Named[] {
  const named = (stage: Stage): Named[] => {
    const step = stepOfStage(stage, depth);
    return step === undefined ? [] : [{ words: stage.words, step }];
  };
  const [first, ...rest] = stages as readonly [Stage, ...Stage[]];
  const later = rest.filter((stage) => !isFilter(stage)).flatMap(named);
  if (PRINTERS.has(invocationOf(first.words).program)) {
    if (later.length > 0 && !first.writes) return later;
    if (later.length === 0 && stages.some(writesFile)) return [{ words: first.words, step: "sh: write file" }];
  }
  return [...named(first), ...later];
}

function stepOfStage({ words, writes }: Stage, depth: number): string | undefined {
  const { program, args, captured } = invocationOf(words);
  // `ID=$(keryx …)` on its own still runs that command.
  if (program === "") {
    const inner = words.map((word) => SUBSTITUTED.exec(word)).find((found) => found !== null);
    // `D=$(pwd)` or `N=$(echo "$x" | cut -c1)` runs nothing that has a step.
    const step = inner && depth < MAX_NAMED_DEPTH ? namedStep((inner[1] ?? inner[2]) as string, depth + 1) : undefined;
    return step ?? (writes ? "sh: write file" : undefined);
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
  const { group, sub } = keryxCommandOf(words);
  const subcommands = group === undefined ? undefined : GROUP_SUBCOMMANDS.get(group);
  if (group === undefined || (subcommands === undefined && !KERYX_PLAIN.has(group))) return "keryx (other)";
  if (sub === undefined) return `keryx ${group}`;
  // `--run` starts the reviewers that plain `next` only lists: its own step.
  if (group === "review" && sub === "next" && words.includes("--run")) return "keryx review next --run";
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
