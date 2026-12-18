// Which shell commands the assistant chat may allow for a project session it drives (owner decisions 2026-12-18,
// review of PR #1633 B1).
//
// Fail-closed: a command is answerable only when it reads plainly and every simple command in it is on a short list of
// ordinary project work (`keryx …`, `bun test`, `bun install`, `git status|diff|log|add|commit|fetch|pull`, read-only
// file tools, the package managers' test/install/run). Anything else goes to the operator, which is the point: a false
// refusal only means the operator answers it.
//
// A command reads plainly when it has no expansion the shell would rewrite (`$…`, backslashes, braces, globs, `~`;
// `hasUnquotedExpansion`), no redirection, subshell, background or substitution outside quotes, and each command word
// is a bare unquoted name (no path, no assignment prefix, no wrapper such as `env`, `command`, `nice`, `xargs`, `sudo`).
// No argument may name an absolute path, a home directory or a path that climbs out with `..`; no option may force.
// keryx's own floors are kept too: publishing, destructive commands, credentials and every human-confirmation family
// (`command-risk.ts`), and `keryx assistant` itself.
//
// Pure: no filesystem, clock or environment.

import {
  isDestructiveCommand,
  isPublishCommand,
  touchesAgentCredentials,
  touchesHumanConfirmation,
} from "../lib/command-risk";
import { hasUnquotedExpansion, splitSegments, type Segment } from "../lib/shell-syntax";

export type ShellVerdict = { ok: true } | { ok: false; reason: string };

const refuse = (reason: string): ShellVerdict => ({ ok: false, reason });

/** Unquoted characters that redirect, substitute, group or background. `&&` and `||` are separators, not these. */
function structuralOutsideQuotes(command: string): string | undefined {
  let quote: '"' | "'" | undefined;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      else if (quote === '"' && (ch === "`" || ch === "$")) return ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === ">" || ch === "<" || ch === "`" || ch === "(" || ch === ")" || ch === "\r") return ch;
    if (ch === "&") {
      if (command[i + 1] === "&") {
        i++;
        continue;
      }
      return ch;
    }
    if (ch === "|" && command[i + 1] === "&") return "|&";
  }
  return undefined;
}

/** A bare command name: letters, digits and `._+-`, no path, no assignment. */
const BARE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

/** The command word is written as itself (not quoted, escaped or built). */
function plainHead(segment: Segment): string | undefined {
  const head = segment.words[0];
  if (head === undefined || !BARE_NAME.test(head)) return undefined;
  const raw = segment.raw;
  if (!raw.startsWith(head)) return undefined;
  const after = raw[head.length];
  return after === undefined || /\s/.test(after) ? head : undefined;
}

/** An argument that leaves the project: an absolute path, a home directory, or a `..` step (also after `=` or `:`). */
function leavesProject(word: string): boolean {
  for (const part of word.split(/[=:,]/)) {
    if (part.startsWith("/") || part.startsWith("~")) return true;
    if (part.split(/[\\/]/).includes("..")) return true;
  }
  return /\$HOME|\$\{HOME\}/.test(word);
}

/** An option that forces: `-f`, `--force*`, or a short-option cluster holding `f` (`-fd`). */
function forces(word: string): boolean {
  if (word === "-f" || word.startsWith("--force")) return true;
  return /^-[A-Za-z]*f[A-Za-z]*$/.test(word) && !word.startsWith("--");
}

/** Programs that only read, search or print, whatever their arguments (within the project). */
const READERS: ReadonlySet<string> = new Set([
  "ls", "cat", "head", "tail", "wc", "grep", "rg", "pwd", "echo", "printf", "which", "sort", "uniq", "diff", "file",
  "stat", "du", "tree", "true", "false", "date", "basename", "dirname", "realpath", "cut", "tr", "jq",
]);

/** Programs that create files or folders and never remove or overwrite one. */
const CREATORS: ReadonlySet<string> = new Set(["mkdir", "touch"]);

const GIT_PLAIN: ReadonlySet<string> = new Set(["status", "diff", "log", "show", "add", "commit", "fetch", "pull", "rev-parse", "ls-files", "blame", "grep", "shortlog", "describe"]);
const GIT_BRANCH_LISTING: ReadonlySet<string> = new Set(["--list", "-a", "--all", "-v", "-vv", "--show-current", "-r", "--remotes"]);
const FIND_ACTIONS = /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/;

const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["bun", "npm", "pnpm", "yarn"]);
const PACKAGE_VERBS: ReadonlySet<string> = new Set(["test", "install", "i", "ci", "run", "typecheck", "lint", "build"]);
const CARGO_VERBS: ReadonlySet<string> = new Set(["build", "check", "test", "fmt", "clippy", "metadata", "tree"]);
const TOOLS: ReadonlySet<string> = new Set(["tsc", "eslint", "prettier", "biome", "vitest", "jest"]);

/**
 * keryx subcommands the assistant may allow, and for some only these verbs (`null`: any verb). Everything else (its
 * own controls, `ctx run`, `harness exec`, agents, the hub, triggers, review runs, worktrees) goes to the operator.
 */
const KERYX_ANSWERABLE: ReadonlyMap<string, ReadonlySet<string> | null> = new Map<string, ReadonlySet<string> | null>([
  ["update", null],
  ["status", null],
  ["doctor", null],
  ["version", null],
  ["help", null],
  ["orient", null],
  ["gdgraph", null],
  ["wiki", new Set(["status", "show", "search", "list", "index", "check"])],
  ["health", new Set(["run", "status", "show", "report"])],
  ["ctx", new Set(["rg", "read", "diff", "grep", "glob"])],
  ["flow", new Set(["status", "show", "list"])],
  ["test", new Set(["analyze", "context"])],
]);

/** Why the simple command `words` (its head checked plain) is not answerable, or undefined when it is. */
function simpleCommandRefusal(head: string, args: readonly string[]): string | undefined {
  if (READERS.has(head) || CREATORS.has(head)) return undefined;
  if (head === "find") return args.some((arg) => FIND_ACTIONS.test(arg)) ? "find runs or deletes something" : undefined;
  if (head === "git") {
    const verb = args[0];
    if (verb === undefined) return undefined;
    if (verb.startsWith("-")) return "git with global options";
    if (verb === "branch") return args.slice(1).every((arg) => GIT_BRANCH_LISTING.has(arg)) ? undefined : "git branch changes branches";
    if (!GIT_PLAIN.has(verb)) return `git ${verb}`;
    if (verb === "commit" && args.includes("--amend")) return "git commit --amend rewrites history";
    if (verb === "pull" && args.some((arg) => arg === "--rebase" || arg.startsWith("--rebase="))) return "git pull --rebase rewrites history";
    return undefined;
  }
  if (head === "keryx") {
    const command = args[0];
    if (command === undefined) return "keryx with no command";
    if (!KERYX_ANSWERABLE.has(command)) return `keryx ${command}`;
    const verbs = KERYX_ANSWERABLE.get(command);
    if (verbs === null || verbs === undefined) return undefined;
    const verb = args[1];
    return verb !== undefined && verbs.has(verb) ? undefined : `keryx ${command} ${verb ?? ""}`.trim();
  }
  if (PACKAGE_MANAGERS.has(head)) {
    const verb = args[0];
    if (verb === undefined || !PACKAGE_VERBS.has(verb)) return `${head} ${verb ?? ""}`.trim();
    return undefined;
  }
  if (head === "cargo") {
    const verb = args[0];
    return verb !== undefined && CARGO_VERBS.has(verb) ? undefined : `cargo ${verb ?? ""}`.trim();
  }
  if (TOOLS.has(head)) return undefined;
  if (head === "cd") return undefined;
  return head;
}

/**
 * Whether the assistant may allow shell command `command` for a session of the project it drives (see the file
 * header). `ok: false` names why the operator answers it.
 */
export function shellAnswerable(command: string): ShellVerdict {
  if (command.trim().length === 0) return refuse("the command is empty");
  if (command.includes("\n")) return refuse("the command spans several lines");
  if (hasUnquotedExpansion(command)) return refuse("the command holds something the shell expands ($, \\, braces, a glob or ~)");
  const structural = structuralOutsideQuotes(command);
  if (structural !== undefined) return refuse(`the command redirects, substitutes or backgrounds (\`${structural}\`)`);
  if (isPublishCommand(command)) return refuse("the command publishes (git push, a release or a package publish)");
  if (isDestructiveCommand(command)) return refuse("keryx rates the command destructive");
  if (touchesAgentCredentials(command)) return refuse("the command touches keryx's own permissions or credentials");
  if (touchesHumanConfirmation(command)) return refuse("the command takes a decision only the operator takes");
  const segments = splitSegments(command);
  if (segments.length === 0) return refuse("the command cannot be read");
  for (const segment of segments) {
    const head = plainHead(segment);
    if (head === undefined) return refuse(`\`${segment.words[0] ?? ""}\` is not a plain command name (quoted, escaped, a path or an assignment)`);
    const args = segment.words.slice(1);
    const outside = args.find(leavesProject);
    if (outside !== undefined) return refuse(`\`${outside}\` reaches outside the project`);
    const forced = args.find(forces);
    if (forced !== undefined) return refuse(`\`${forced}\` forces something`);
    const why = simpleCommandRefusal(head, args);
    if (why !== undefined) return refuse(`\`${why}\` is not on the list of ordinary project commands the assistant may allow`);
  }
  return { ok: true };
}
