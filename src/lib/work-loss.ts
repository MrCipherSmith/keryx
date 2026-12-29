// Commands that lose work or release something, and that `trust` mode therefore asks about.
//
// `command-risk.ts` rates a command `destructive` when it can damage the machine or shared history (`rm -rf /`, a forced
// push to main, sudo). Such a command is never remembered and is the operator's alone in every surface. The commands here
// are ordinary in a project (`rm -rf ./dist`, `git reset --hard`, `npm publish`), so they are not in that class: `ask`
// offers to remember one exactly as written. But they cannot be taken back, so `trust` must not run them unasked.
//
// Like the classifier, this only ever adds a prompt (ADR-0009). It reads the command line: a script file, a make target or
// inline code that does the same is not seen. Ending a process, a plain `rm file` and a normal push are left out on
// purpose: agents do them all the time, and a prompt nobody reads protects nothing.

import { baseName, parseGitInvocation, parsePushArgs, readSimpleCommands, SHELLS } from "./command-risk";
import { databaseRisk, isSqlClient, losesData } from "./inline-code-risk";
import { heredocsAreClosed, stripHeredocBodies } from "./shell-syntax";

const MAX_NESTING = 4;

const RECURSIVE = /^(?:-[a-z]*r[a-z]*|--recursive)$/i;
const isOption = (word: string): boolean => word.startsWith("-");
const operandsOf = (words: readonly string[]): string[] => words.filter((word) => !isOption(word));
/** A short option, alone or in a cluster (`-fd` holds `f`). */
const short = (args: readonly string[], letter: string): boolean => args.some((word) => /^-[A-Za-z]+$/.test(word) && word.includes(letter));
/** A long option, or an abbreviation of it git accepts (`--har`); `least` is the shortest one read. */
const long = (args: readonly string[], option: string, least = option.length): boolean =>
  args.some((word) => word.length >= least && option.startsWith(word));
const DRY = ["--dry-run", "--dry"];

/** Whether an operand of `git checkout` can only be a path, never a branch. */
const isPathOnly = (word: string): boolean => /^(?:\.|:)/.test(word) || word.endsWith("/");

function gitLosesWork(words: readonly string[], depth: number): boolean {
  const git = parseGitInvocation(words);
  if (git.shellAlias !== undefined) return losesWorkAt(git.shellAlias, depth + 1);
  const all = git.args;
  const end = all.indexOf("--");
  const args = end < 0 ? all : all.slice(0, end);
  const operands = operandsOf(args);
  const forced = short(args, "f") || long(args, "--force", 5);
  switch (git.sub) {
    case "reset":
      return long(args, "--hard", 4) || long(args, "--merge", 4);
    case "clean":
      return !short(args, "n") && !long(args, "--dry-run", 4);
    case "checkout": {
      if (forced) return true;
      if (short(args, "b") || short(args, "B") || long(args, "--orphan", 5)) return false;
      return (end >= 0 && all.length > end + 1) || operands.length > 1 || operands.some(isPathOnly);
    }
    case "switch":
      return forced || long(args, "--discard-changes", 5);
    case "restore":
      return !(short(args, "S") || long(args, "--staged", 5)) || short(args, "W") || long(args, "--worktree", 4);
    case "stash":
      return operands[0] === "drop" || operands[0] === "clear";
    case "branch":
      return short(args, "D") || (forced && (short(args, "d") || long(args, "--delete", 5)));
    case "worktree":
      return operands[0] === "remove" && forced;
    case "rm":
      return forced && !long(args, "--cached", 4);
    case "push": {
      const push = parsePushArgs(all);
      if (short(args, "n") || long(args, "--dry-run", 4)) return false;
      return push.force || push.del || push.mirror || push.prune || push.positionals.slice(1).some((spec) => /^(?:\+|:.)/.test(spec));
    }
    default:
      return false;
  }
}

/** Package managers whose `publish` puts a package in a registry, where a version can never be reused. */
const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun", "cargo", "poetry", "uv"]);
/** Subcommands whose operands are names, so a `publish` after one is not the command. */
const TAKES_NAMES: ReadonlySet<string> = new Set([
  "test", "t", "add", "install", "i", "remove", "uninstall", "view", "info", "search", "help", "why", "explain",
]);

function publishes(name: string, args: readonly string[]): boolean {
  if (args.some((word) => DRY.includes(word) || word === "--help" || word === "-h")) return false;
  const operands = operandsOf(args);
  if (PACKAGE_MANAGERS.has(name)) {
    return !TAKES_NAMES.has(operands[0] ?? "") && (operands.includes("publish") || (name === "npm" && operands.includes("unpublish")));
  }
  if (name === "twine") return operands[0] === "upload";
  if (name === "gem") return operands[0] === "push" || operands[0] === "yank";
  if (name !== "gh") return false;
  // `gh -R owner/repo release create v1`: the repository is no part of the command.
  const [area, action] = operandsOf(args.filter((_word, i) => !/^(?:-R|--repo)$/.test(args[i - 1] ?? "")));
  if (area === "release") return ["create", "new", "edit", "upload", "delete", "delete-asset"].includes(action ?? "");
  return (area === "pr" && action === "merge") || (area === "repo" && action === "delete");
}

/** `npx rimraf x`, `pnpm exec prisma …`: the program the runner starts, as a command of its own. */
function withoutRunner(words: readonly string[]): readonly string[] {
  const name = baseName(words[0]);
  let at = 1;
  if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") {
    if (!["exec", "dlx", "x"].includes(words[1] ?? "")) return words;
    at = 2;
  } else if (name !== "npx" && name !== "bunx" && name !== "pnpx") {
    return words;
  }
  while (at < words.length && isOption(words[at]!)) at += 1;
  return at < words.length ? words.slice(at) : words;
}

function commandLosesWork(input: readonly string[], rawWords: readonly string[], depth: number): boolean {
  const words = withoutRunner(input);
  const name = baseName(words[0]);
  const args = words.slice(1);
  if (name === "rm") return args.some((word) => RECURSIVE.test(word)) || rawWords.some((word) => baseName(word) === "xargs");
  if (name === "rimraf" || name === "shred") return true;
  if (name === "find") {
    if (args.includes("-delete")) return true;
    return args.some((word, i) => /^-(?:exec|execdir|ok|okdir)$/.test(word) && ["rm", "shred", "unlink"].includes(baseName(args[i + 1])));
  }
  if (name === "git") return gitLosesWork(words, depth);
  return publishes(name, args) || databaseRisk(words) !== undefined;
}

/**
 * `command` without its heredoc bodies, which are text: a file being written or a commit message may well say `rm -rf`.
 * A body a shell reads stays, because it is commands. Undefined when a body a database client reads loses data.
 */
function withoutHeredocText(command: string): string | undefined {
  if (!command.includes("<<") || !heredocsAreClosed(command)) return command;
  const stripped = stripHeredocBodies(command);
  const readers = readSimpleCommands(stripped).filter((read) => read.raw.includes("<<")).map((read) => baseName(read.words[0]));
  if (readers.some(isSqlClient) && losesData(command)) return undefined;
  return readers.some((name) => SHELLS.has(name) || name === "ssh") ? command : stripped;
}

function losesWorkAt(command: string, depth: number): boolean {
  if (depth > MAX_NESTING) return false;
  const text = withoutHeredocText(command);
  if (text === undefined) return true;
  return readSimpleCommands(text).some((read) =>
    read.inner !== undefined ? losesWorkAt(read.inner, depth + 1) : commandLosesWork(read.words, read.rawWords, depth),
  );
}

/**
 * True when `command` deletes a folder with everything in it, throws away uncommitted changes, a stash or a branch,
 * overwrites or deletes a remote branch, publishes or releases something, or empties a database. Pure.
 */
export function losesWork(command: string): boolean {
  return command.trim().length > 0 && losesWorkAt(command, 0);
}
