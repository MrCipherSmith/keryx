// The name of a step. Every name returned here is assembled from the lists in
// this file and the CLI's own subcommand table, so no text from a transcript can reach the output: an unknown tool,
// program or subcommand becomes a fixed generic name.

import { GROUP_SUBCOMMANDS } from "../../lib/group-subcommands";
import { verdictFor, type Verdict } from "./verdicts";

const TOOLS = new Set([
  "Agent", "AskUserQuestion", "Edit", "EnterPlanMode", "EnterWorktree", "ExitPlanMode", "ExitWorktree", "Glob", "Grep",
  "Monitor", "NotebookEdit", "Read", "ScheduleWakeup", "SendMessage", "Skill", "SubagentHandback", "TaskCreate",
  "TaskGet", "TaskList", "TaskOutput", "TaskStop", "TaskUpdate", "TodoWrite", "ToolSearch", "WebFetch", "WebSearch",
  "Workflow", "Write",
]);

/** keryx commands that have no subcommand table of their own. */
const KERYX_PLAIN = new Set(["doctor", "gdwiki", "init", "update"]);
const KERYX_UNLISTED: ReadonlyMap<string, readonly string[]> = new Map([["worktree", ["create", "list", "prepare", "remove", "status"]]]);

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
/** Words that precede the real command. */
const PREFIXES = new Set(["!", "(", "{", "command", "do", "elif", "else", "env", "exec", "if", "nohup", "then", "time", "until", "while"]);
const ASSIGNMENT = /^[A-Za-z_]\w*\+?=/;
/** Preparation for another command: it names the step only when nothing else does. */
const SETUP = new Set(["mkdir", "touch"]);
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
  for (const words of commands(withoutHeredocs(command))) {
    const step = stepOfWords(words);
    if (step === undefined) continue;
    glued ??= /^(?:keryx review|keryx flow|gh(?! auth))(?= |$)/.exec(step)?.[0];
    // `ROOT=$(git rev-parse …)` only fetches a value for what follows.
    const fetches = words.every((word) => ASSIGNMENT.test(word)) && verdictFor(step) !== "ai";
    if (fetches || SETUP.has(step.slice("sh: ".length))) setup ??= step;
    else if (chosen === undefined || RANK[verdictFor(step)] > RANK[verdictFor(chosen)]) chosen = step;
  }
  if (chosen !== undefined && glued !== undefined && SCRIPTS.has(chosen)) return `${glued} + script`;
  return chosen ?? setup ?? OTHER_SHELL;
}

function withoutHeredocs(command: string): string {
  const out: string[] = [];
  let until: string | undefined;
  for (const line of command.split("\n")) {
    if (until !== undefined) {
      if (line.trim() === until) until = undefined;
      continue;
    }
    out.push(line);
    until = /(?<!<)<<-?\s*['"]?([A-Za-z_]\w*)['"]?/.exec(line)?.[1];
  }
  return out.join("\n");
}

/**
 * The words of the first stage of each pipeline, split at `;`, `&&`, `||`, `&`
 * and line ends outside quotes and parentheses. Later pipe stages only filter.
 */
function commands(text: string): string[][] {
  const out: string[][] = [];
  let words: string[] = [];
  let word = "";
  let quote = "";
  let depth = 0;
  let piped = false;
  const endWord = () => {
    if (word !== "" && !piped) words.push(word);
    word = "";
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) out.push(words);
    words = [];
    piped = false;
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] as string;
    if (char === "\\" && quote !== "'") {
      word += text[i + 1] === "\n" ? "" : (text[i + 1] ?? "");
      i += 1;
    } else if (quote !== "") {
      if (char === quote) quote = "";
      else word += char;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "(" && word.endsWith("$")) {
      depth += 1;
      word += char;
    } else if (depth > 0) {
      if (char === "(") depth += 1;
      if (char === ")") depth -= 1;
      word += char;
    } else if (char === "#" && word === "") {
      while (i + 1 < text.length && text[i + 1] !== "\n") i += 1;
    } else if (char === "\n" || char === ";") {
      endCommand();
    } else if (char === "&" && !word.endsWith(">") && text[i + 1] !== ">") {
      endCommand();
    } else if (char === "|") {
      if (text[i + 1] === "|") {
        endCommand();
        i += 1;
      } else {
        endWord();
        piped = true;
      }
    } else if (char === " " || char === "\t") {
      endWord();
    } else {
      word += char;
    }
  }
  endCommand();
  return out;
}

/** True when the words redirect output into a file other than `/dev/null`. */
function writesFile(words: readonly string[]): boolean {
  return words.some((word, at) => {
    const match = /^(?:1|&)?>>?(.*)$/.exec(word);
    if (!match) return false;
    const target = match[1] !== "" ? match[1] : words[at + 1];
    return target !== "/dev/null" && !(target ?? "").startsWith("&");
  });
}

function stepOfWords(all: readonly string[]): string | undefined {
  let at = 0;
  while (at < all.length) {
    const word = all[at] as string;
    if (ASSIGNMENT.test(word) || PREFIXES.has(word)) at += 1;
    else if (word === "timeout") at += 2;
    else break;
  }
  const words = all.slice(at);
  // `ID=$(keryx …)` on its own still runs that command.
  if (words.length === 0) {
    const inner = all.map((word) => /^\w+=\$\(([\s\S]*)\)$/.exec(word)?.[1]).find((found) => found !== undefined);
    return inner === undefined ? undefined : shellStep(inner);
  }
  const head = words[0];
  if (head === undefined || HEADERS.has(head)) return undefined;
  const program = head.slice(head.lastIndexOf("/") + 1);
  if (SCENERY.has(program)) return writesFile(words) ? "sh: write file" : undefined;
  const rest = words.slice(1);

  if (program === "keryx") return keryxStep(rest);
  // This repository runs its own CLI from source as often as the installed one.
  if (program === "bun" || program === "bunx") {
    const entry = rest[0] === "run" ? 1 : 0;
    const target = rest[entry] ?? "";
    if (target === "keryx" || /(^|\/)src\/cli\.ts$/.test(target)) return keryxStep(rest.slice(entry + 1));
  }
  if (program === "git") return gitStep(rest);
  if (program === "gh") return ghStep(rest);
  if (program === "cat" && writesFile(words)) return "sh: write file";
  if (program === "sed" && rest.some((word) => /^-[a-zA-Z]*i/.test(word))) return "sh: sed -i";
  if (program === "find" && rest.some((word) => word === "-exec" || word === "-delete")) return "sh: find -exec";
  return PROGRAMS.has(program) ? `sh: ${program}` : OTHER_SHELL;
}

function keryxStep(words: readonly string[]): string {
  const [group, sub] = words.filter((word) => !word.startsWith("-"));
  const subcommands = group === undefined ? undefined : (GROUP_SUBCOMMANDS.get(group) ?? KERYX_UNLISTED.get(group));
  if (group === undefined || (subcommands === undefined && !KERYX_PLAIN.has(group))) return "keryx (other)";
  if (group === "ctx" && sub === "run") {
    // `ctx run -- <cmd>` only captures the output: the step is the command it runs.
    const separator = words.indexOf("--");
    const inner = separator === -1 ? undefined : stepOfWords(words.slice(separator + 1));
    return inner ?? "keryx ctx run";
  }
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
