// Which shell commands the assistant chat may allow for a project session it drives (owner decisions 2026-12-18,
// reviews of PR #1633: B1, N1-N4).
//
// Fail-closed: a command is answerable only when it reads plainly and every simple command in it is ordinary project
// work. Each allowed program has an allowlist of OPTIONS as well as verbs: options are how an allowed program runs or
// writes something else (`rg --pre`, `git fetch --upload-pack`, `git log --output`, `sort -o`), so an option not on the
// program's list sends the command to the operator. A false refusal only means the operator answers it.
//
// A command reads plainly when it has no expansion the shell would rewrite (`$…`, backslashes, braces, globs, a
// word-initial `~`; `hasUnquotedExpansion`), no redirection, subshell, background or substitution outside quotes, and
// each command word is a bare unquoted name (no path, no assignment prefix, no wrapper such as `env`, `command`,
// `nice`, `xargs`, `sudo`). No word may name an absolute path, a home directory (`~` anywhere but a git revision such
// as `HEAD~2`) or a path that climbs out with `..`, nor (with `ShellContext.pathInside`) a path that leaves the project
// through a link (review SEC-01); no option may force. keryx's own floors are kept too: publishing,
// destructive commands, credentials and every human-confirmation family (`command-risk.ts`).
//
// Package scripts: `bun|npm|pnpm|yarn run <name>` (and `test`, and `pnpm|yarn <name>`) is answerable only when
// `<name>` is a script in the project's package.json whose body (and its `pre`/`post` scripts) is itself answerable,
// to a small depth. Installs only as bare `install`/`ci`. Running tests or a build still runs the project's own code:
// that is the owner's choice (the assistant may run tests and builds); edits to what runs it (package.json, hooks,
// build scripts) stay the operator's (request-answer.ts `sensitiveEditPath`).
//
// Pure: the project's scripts and git remotes come in through `ShellContext`.

import { staysInProject } from "./project-path";
import {
  isDestructiveCommand,
  isPublishCommand,
  touchesAgentCredentials,
  touchesHumanConfirmation,
} from "../lib/command-risk";
import path from "node:path";
import { hasUnquotedExpansion, splitSegments, type Segment } from "../lib/shell-syntax";

export type ShellVerdict = { ok: true } | { ok: false; reason: string };

/** What the rule reads of the project. Absent parts are treated as empty: a script or remote it cannot see is refused. */
export interface ShellContext {
  /** package.json `scripts`, by name. */
  readonly scripts?: Readonly<Record<string, string>>;
  /** The names `git remote` lists. */
  readonly remotes?: readonly string[];
  /** Whether folder `relative` (to the project root) exists and resolves inside the project, links followed. */
  readonly folderInside?: (relative: string) => boolean;
  /**
   * Whether `relative` (to the project root) lands inside the project once links are followed, its nearest existing
   * parent when it is not there yet (project-path.ts `staysInProject`). Every word of the command is put to it (review
   * SEC-01: a link `notes -> ~/.ssh` makes `cat notes/id_rsa` read outside). Absent: words are checked lexically only.
   */
  readonly pathInside?: (relative: string) => boolean;
  /**
   * The wider list applies: reads of GitHub, more build and test tools, programs that only print (`gh pr list`, `go test`;
   * owner decision 2026-12-28, `widerListRefusal`). For a command `callOwnerRisk` (owner-risk.ts) already found
   * harmless. Any other program, and any option not listed for the program, is still refused.
   */
  readonly widerList?: boolean;
}

/** Where the command stands as its simple commands run: the folder `cd` moved to, relative to the project root. */
interface Place {
  folder: string;
}

const refuse = (reason: string): ShellVerdict => ({ ok: false, reason });

/** How deep a package script may call another before the rule stops reading and refuses. */
const SCRIPT_DEPTH_MAX = 3;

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

/** A git revision that uses `~` (`HEAD~2`, `main~`, `HEAD~1..HEAD`): the only place a `~` is let through. */
const GIT_REVISION = /^[A-Za-z0-9_./^-]*[A-Za-z0-9_^](~\d*|\^\d*)*$/;

function isRevisionWithTilde(word: string): boolean {
  if (word.startsWith("-") || word.includes("/~") || word.startsWith("~")) return false;
  return word.split(/\.{2,3}/).every((part) => part.length === 0 || GIT_REVISION.test(part));
}

/**
 * A word that leaves the project: an absolute path, a home directory, or a `..` step (also after `=`, `:` or `,`).
 * A `~` anywhere counts (a quoted value an option hands to another shell expands it there), except in a git revision
 * given to git.
 */
function leavesProject(word: string, git: boolean): boolean {
  if (word.includes("~") && !(git && isRevisionWithTilde(word))) return true;
  if (/\$HOME|\$\{HOME\}/.test(word)) return true;
  for (const part of word.split(/[=:,]/)) {
    if (part.startsWith("/")) return true;
    if (part.split(/[\\/]/).includes("..")) return true;
  }
  return false;
}

/**
 * A word (or a value after `=`, `:` or `,`) that names a path landing outside the project once links are followed,
 * read from the folder `cd` moved to. Option names are skipped; anything else is put to `pathInside`, so a pattern or
 * message that happens to name a link out of the project is refused too (a false refusal only means the operator
 * answers it).
 */
function linksOutOfProject(word: string, place: Place, context: ShellContext): boolean {
  const inside = context.pathInside;
  if (inside === undefined) return false;
  for (const part of word.split(/[=:,]/)) {
    if (part.length === 0 || part.startsWith("-")) continue;
    if (!inside(path.posix.join(place.folder, part))) return true;
  }
  return false;
}

/** An option that forces: `-f`, `--force*`, or a short-option cluster holding `f` (`-fd`). */
function forces(word: string): boolean {
  if (word === "-f" || word.startsWith("--force")) return true;
  return /^-[A-Za-z]*f[A-Za-z]*$/.test(word) && !word.startsWith("--");
}

// ---- options -------------------------------------------------------------------------------------------------------

/**
 * A program's allowed options: `flags` take no value, `valued` take one (`--opt value`, `--opt=value`, `-n5`).
 * `attached` take an optional value, so they are accepted only with it attached (`--pretty=x`, `-U5`): bare, the
 * program reads the next word as an option of its own, which the walk would wrongly skip as a value.
 * `numeric` lets `-5` stand for a count (git log). Anything else that starts with `-` is refused.
 */
interface OptionSpec {
  readonly flags?: readonly string[];
  readonly valued?: readonly string[];
  readonly attached?: readonly string[];
  readonly numeric?: boolean;
}

/** The operands of `args` once every option checked out, or the option that did not. */
function operandsOf(args: readonly string[], spec: OptionSpec): { ok: true; operands: string[] } | { ok: false; option: string } {
  const flags = new Set(spec.flags ?? []);
  const valued = new Set(spec.valued ?? []);
  const attached = new Set(spec.attached ?? []);
  const operands: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      operands.push(...args.slice(i + 1));
      break;
    }
    if (arg === "-") return { ok: false, option: arg };
    if (!arg.startsWith("-")) {
      operands.push(arg);
      continue;
    }
    if (spec.numeric === true && /^-\d+$/.test(arg)) continue;
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = eq < 0 ? arg : arg.slice(0, eq);
      if (flags.has(name) && eq < 0) continue;
      if (attached.has(name)) {
        if (eq < 0) return { ok: false, option: arg };
        continue;
      }
      if (valued.has(name)) {
        if (eq < 0) i++;
        continue;
      }
      return { ok: false, option: arg };
    }
    // Short options: `-x`, a cluster of value-less flags (`-nw`), or a valued one with a number attached (`-n5`, `-C3`).
    // Other attached values are refused: programs parse those clusters differently.
    if (flags.has(arg)) continue;
    if (valued.has(arg)) {
      i++;
      continue;
    }
    const letters = arg.slice(1);
    if ((valued.has(`-${letters[0]}`) || attached.has(`-${letters[0]}`)) && /^\d+$/.test(letters.slice(1))) continue;
    if ([...letters].every((letter) => flags.has(`-${letter}`))) continue;
    return { ok: false, option: arg };
  }
  return { ok: true, operands };
}

const RG_OPTIONS: OptionSpec = {
  flags: ["-n", "-N", "-i", "-S", "-s", "-l", "-c", "-w", "-v", "-F", "-x", "-o", "-u", "--hidden", "--no-ignore", "--files",
    "--files-with-matches", "--count", "--line-number", "--ignore-case", "--smart-case", "--word-regexp", "--fixed-strings",
    "--only-matching", "--invert-match", "--no-heading", "--with-filename", "-H", "--json", "--vimgrep", "--column"],
  valued: ["-e", "--regexp", "-g", "--glob", "-t", "--type", "-T", "--type-not", "-A", "-B", "-C", "--after-context",
    "--before-context", "--context", "-m", "--max-count", "--max-depth", "--sort"],
};

/** `keryx ctx rg` takes ripgrep's options and its own `--all`. */
const KERYX_CTX_RG_OPTIONS: OptionSpec = { flags: [...(RG_OPTIONS.flags ?? []), "--all"], valued: RG_OPTIONS.valued ?? [] };

/** `-R` (follow every link while recursing) is left out: a link inside a searched folder may point out of the project. */
const GREP_OPTIONS: OptionSpec = {
  flags: ["-n", "-i", "-l", "-L", "-c", "-w", "-v", "-r", "-E", "-F", "-o", "-h", "-H", "-s", "-q", "-x", "-I"],
  valued: ["-e", "--include", "--exclude", "--exclude-dir", "-A", "-B", "-C", "-m"],
};

/** Programs that only read, search or print, with their options. */
const READERS: ReadonlyMap<string, OptionSpec> = new Map<string, OptionSpec>([
  ["ls", { flags: ["-l", "-a", "-A", "-h", "-R", "-1", "-t", "-r", "-S", "-d", "-F", "-G"] }],
  ["cat", { flags: ["-n", "-b", "-A", "-v", "-e", "-t"] }],
  ["head", { valued: ["-n", "-c"], flags: ["-q", "-v"], numeric: true }],
  ["tail", { valued: ["-n", "-c"], flags: ["-q", "-v"], numeric: true }],
  ["wc", { flags: ["-l", "-w", "-c", "-m", "-L"] }],
  ["grep", GREP_OPTIONS],
  ["rg", RG_OPTIONS],
  ["pwd", {}],
  ["echo", { flags: ["-n", "-e", "-E"] }],
  ["printf", {}],
  ["which", { flags: ["-a"] }],
  ["sort", { flags: ["-n", "-r", "-u", "-h", "-V", "-b"], valued: ["-k", "-t"] }],
  // No `-r`: a recursive diff follows links found inside the folders it compares.
  ["diff", { flags: ["-u", "-q", "-N", "-w", "-b", "-B"], valued: ["-U"] }],
  ["file", { flags: ["-b"] }],
  ["stat", {}],
  ["du", { flags: ["-s", "-h", "-a", "-c"], valued: ["-d"] }],
  ["tree", { flags: ["-a", "-d", "--gitignore"], valued: ["-L", "-I"] }],
  ["true", {}],
  ["false", {}],
  ["basename", {}],
  ["dirname", {}],
  ["realpath", {}],
  ["cut", { valued: ["-d", "-f", "-c", "-b"] }],
  ["tr", { flags: ["-d", "-s", "-c"] }],
  ["mkdir", { flags: ["-p", "-v"] }],
  ["touch", {}],
]);

const UNIQ_OPTIONS: OptionSpec = { flags: ["-c", "-d", "-u", "-i"] };

/** `find`'s allowed tests and options (single-dash words); `-exec`, `-delete`, `-fprint`, `-ok` and the rest are refused. */
const FIND_WORDS: ReadonlySet<string> = new Set([
  "-name", "-iname", "-path", "-ipath", "-type", "-maxdepth", "-mindepth", "-newer", "-size", "-mtime", "-mmin", "-empty",
  "-print", "-print0", "-not", "-o", "-a", "-or", "-and", "-prune", "-regex", "-iregex",
]);

// ---- git -----------------------------------------------------------------------------------------------------------

const GIT_LOG_LIKE: OptionSpec = {
  flags: ["--oneline", "--stat", "--shortstat", "--numstat", "--graph", "--decorate", "--all", "-p", "--patch", "--name-only",
    "--name-status", "--reverse", "--first-parent", "--no-merges", "--follow", "--abbrev-commit", "--no-color", "--no-patch",
    "-s", "--no-ext-diff", "--summary"],
  attached: ["--format", "--pretty"],
  valued: ["-n", "--max-count", "--since", "--until", "--after", "--before", "--author", "--grep",
    "-S", "-G", "--date", "--skip"],
  numeric: true,
};

const GIT_VERBS: ReadonlyMap<string, OptionSpec> = new Map<string, OptionSpec>([
  ["status", { flags: ["-s", "--short", "-b", "--branch", "--porcelain", "--long", "-u", "--ignored"] }],
  ["diff", {
    flags: ["--stat", "--shortstat", "--numstat", "--name-only", "--name-status", "--cached", "--staged", "-w", "--no-color",
      "--word-diff", "--check", "--patch", "-p", "--no-ext-diff", "--summary", "--ignore-all-space"],
    attached: ["-U", "--unified"],
    valued: ["--diff-filter"],
  }],
  ["log", GIT_LOG_LIKE],
  ["show", GIT_LOG_LIKE],
  ["add", {}],
  ["commit", { valued: ["-m", "--message"] }],
  ["fetch", { flags: ["-q", "--quiet", "--prune", "-p", "--tags", "--all"] }],
  ["pull", { flags: ["-q", "--quiet", "--ff-only", "--no-rebase", "--prune"] }],
  ["rev-parse", { flags: ["--show-toplevel", "--abbrev-ref", "--short", "--verify", "--git-dir", "--is-inside-work-tree"] }],
  ["ls-files", { flags: ["-m", "-o", "-d", "-c", "--others", "--modified", "--deleted", "--cached", "--exclude-standard", "-z"] }],
  ["blame", { flags: ["-w", "-e", "-s"], valued: ["-L"] }],
  ["grep", { flags: ["-n", "-i", "-l", "-c", "-w", "-v", "-E", "-F", "--cached", "-I"], valued: ["-e"] }],
  ["shortlog", { flags: ["-s", "-n", "-e", "--summary", "--numbered"] }],
  ["describe", { flags: ["--tags", "--always", "--dirty"], attached: ["--abbrev"] }],
  ["branch", { flags: ["--list", "-a", "--all", "-v", "-vv", "--show-current", "-r", "--remotes"] }],
]);

/** A remote or branch name `git fetch|pull` may be given: a plain name, no URL, no `user@host:`, no refspec. */
const GIT_REF_NAME = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

function gitRefusal(args: readonly string[], context: ShellContext): string | undefined {
  const verb = args[0];
  if (verb === undefined) return undefined;
  if (verb.startsWith("-")) return "git with global options";
  const spec = GIT_VERBS.get(verb);
  if (spec === undefined) return `git ${verb}`;
  const parsed = operandsOf(args.slice(1), spec);
  if (!parsed.ok) return `git ${verb} ${parsed.option}`;
  const { operands } = parsed;
  if (verb === "branch" && operands.length > 0) return "git branch changes branches";
  if (verb === "fetch" || verb === "pull") {
    const [remote, ...refs] = operands;
    if (remote === undefined) return undefined;
    if (!(context.remotes ?? []).includes(remote)) return `git ${verb} from \`${remote}\`, which is not a remote of this repository`;
    const bad = refs.find((ref) => !GIT_REF_NAME.test(ref) || ref.includes(":"));
    if (bad !== undefined) return `git ${verb} ${bad}`;
  }
  return undefined;
}

// ---- package managers ----------------------------------------------------------------------------------------------

const PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["bun", "npm", "pnpm", "yarn"]);
const INSTALL_VERBS: ReadonlySet<string> = new Set(["install", "i", "ci"]);
const INSTALL_OPTIONS: OptionSpec = { flags: ["--frozen-lockfile", "--ignore-scripts", "--prefer-offline", "--no-audit", "--no-fund", "--silent", "--immutable"] };
const BUN_TEST_OPTIONS: OptionSpec = { flags: ["--bail", "--only"], valued: ["-t", "--test-name-pattern", "--timeout"] };
/** Scripts a package manager runs on an install of the project itself. */
const INSTALL_LIFECYCLE = ["preinstall", "install", "postinstall", "prepublish", "preprepare", "prepare", "postprepare"];
/** Names `pnpm` and `yarn` run as a package script when given alone (`yarn build`). */
const SCRIPT_SHORTHANDS: ReadonlySet<string> = new Set(["build", "lint", "typecheck", "format", "check"]);

/** Why package script `name` is not answerable, judging its body (and its pre/post scripts) at `depth`. */
function scriptRefusal(name: string, context: ShellContext, depth: number): string | undefined {
  const scripts = context.scripts ?? {};
  if (!Object.prototype.hasOwnProperty.call(scripts, name)) return `\`${name}\` is not a script in the project's package.json`;
  if (depth >= SCRIPT_DEPTH_MAX) return `package script \`${name}\` calls scripts too deep to read`;
  for (const hook of [`pre${name}`, name, `post${name}`]) {
    if (!Object.prototype.hasOwnProperty.call(scripts, hook)) continue;
    const text = scripts[hook];
    if (typeof text !== "string") return `package script \`${hook}\` cannot be read`;
    const verdict = answerableAt(text, context, depth + 1);
    if (!verdict.ok) return `package script \`${hook}\` (${verdict.reason})`;
  }
  return undefined;
}

function packageRefusal(head: string, args: readonly string[], context: ShellContext, depth: number, place: Place): string | undefined {
  const verb = args[0];
  if (verb === undefined) return head;
  const rest = args.slice(1);
  // After a `cd`, the package scripts are another folder's package.json, which this rule has not read.
  const moved = place.folder !== ".";
  if (INSTALL_VERBS.has(verb)) {
    const parsed = operandsOf(rest, INSTALL_OPTIONS);
    if (!parsed.ok) return `${head} ${verb} ${parsed.option}`;
    if (parsed.operands.length > 0) return `${head} ${verb} with packages`;
    if (rest.includes("--ignore-scripts")) return undefined;
    if (moved) return `${head} ${verb} in another folder runs that folder's install scripts`;
    for (const hook of INSTALL_LIFECYCLE) {
      if (!Object.prototype.hasOwnProperty.call(context.scripts ?? {}, hook)) continue;
      const why = scriptRefusal(hook, context, depth);
      if (why !== undefined) return why;
    }
    return undefined;
  }
  if (verb === "test" || verb === "t") {
    if (head === "bun") {
      // bun's own test runner, whatever package.json says.
      const parsed = operandsOf(rest, BUN_TEST_OPTIONS);
      return parsed.ok ? undefined : `bun test ${parsed.option}`;
    }
    if (rest.length > 0) return `${head} test with arguments`;
    return moved ? `${head} test in another folder` : scriptRefusal("test", context, depth);
  }
  if (verb === "run" || verb === "run-script") {
    const [name, ...extra] = rest;
    if (name === undefined || name.startsWith("-")) return `${head} run ${name ?? ""}`.trim();
    if (extra.length > 0) return `${head} run ${name} with arguments`;
    if (/[/\\]/.test(name) || /\.[cm]?[jt]sx?$/.test(name)) return `${head} run ${name} runs a file`;
    return moved ? `${head} run in another folder` : scriptRefusal(name, context, depth);
  }
  if ((head === "pnpm" || head === "yarn") && SCRIPT_SHORTHANDS.has(verb) && rest.length === 0) {
    return moved ? `${head} ${verb} in another folder` : scriptRefusal(verb, context, depth);
  }
  return `${head} ${verb}`;
}

// ---- tools ---------------------------------------------------------------------------------------------------------

const CARGO_VERBS: ReadonlySet<string> = new Set(["build", "check", "test", "fmt", "clippy"]);
const CARGO_OPTIONS: OptionSpec = { flags: ["--release", "--all", "--workspace", "--lib", "--bins", "--tests", "--all-targets", "-q", "--quiet", "--check", "--locked"], valued: ["-p", "--package"] };

const KERYX_OPTIONS: OptionSpec = {
  flags: ["--json", "--help", "-h", "--quiet", "-q", "--verbose", "--skip-runtime", "--dry-run", "--changed", "--all"],
  valued: ["--since", "--source", "--mode"],
};

/**
 * keryx commands the assistant may allow (review SEC-03): the verbs that only read, plus the contracted actions that
 * refresh the project's own indexes and reports (`gdgraph build`, `wiki index`, `health run`). Each command lists its
 * verbs explicitly; `bare` says whether it may run with no verb, and `operands` whether words other than options may
 * follow (a topic for `help`). A command with any writing subcommand never takes an open verb: `keryx orient` alone
 * prints the orientation, `keryx orient install-hook` writes agent settings, so `orient` takes no operand at all.
 * Everything else (its own controls, `update`, `ctx run`, `test analyze|run|init`, `harness exec`, agents, the hub,
 * triggers, review runs, worktrees) goes to the operator. `keryx update` rewrites the project's Keryx files, so it
 * always asks the operator (owner decision 2026-12-18).
 */
interface KeryxRule {
  readonly verbs: ReadonlySet<string>;
  readonly bare?: boolean;
  readonly operands?: boolean;
}

const NO_VERBS: ReadonlySet<string> = new Set();

const KERYX_ANSWERABLE: ReadonlyMap<string, KeryxRule> = new Map<string, KeryxRule>([
  ["status", { verbs: NO_VERBS, bare: true }],
  ["doctor", { verbs: NO_VERBS, bare: true }],
  ["version", { verbs: NO_VERBS, bare: true }],
  ["help", { verbs: NO_VERBS, bare: true, operands: true }],
  ["orient", { verbs: NO_VERBS, bare: true }],
  ["gdgraph", { verbs: new Set(["build", "context", "query", "affected"]), operands: true }],
  ["wiki", { verbs: new Set(["status", "index"]) }],
  ["health", { verbs: new Set(["run", "status"]) }],
  ["ctx", { verbs: new Set(["rg", "read", "diff"]), operands: true }],
  ["flow", { verbs: new Set(["status", "list"]), operands: true }],
  ["test", { verbs: new Set(["context"]) }],
]);

function keryxRefusal(args: readonly string[]): string | undefined {
  const command = args[0];
  if (command === undefined) return "keryx with no command";
  const rule = KERYX_ANSWERABLE.get(command);
  if (rule === undefined) return `keryx ${command}`;
  let rest = args.slice(1);
  const verb = rest[0];
  if (verb !== undefined && rule.verbs.has(verb)) {
    rest = rest.slice(1);
    // `keryx ctx rg` forwards ripgrep's options: held to ripgrep's list.
    if (command === "ctx" && verb === "rg") {
      const parsed = operandsOf(rest, KERYX_CTX_RG_OPTIONS);
      return parsed.ok ? undefined : `keryx ctx rg ${parsed.option}`;
    }
  } else if (rule.bare !== true || (verb !== undefined && !verb.startsWith("-") && rule.operands !== true)) {
    return `keryx ${command} ${verb ?? ""}`.trim();
  }
  const parsed = operandsOf(rest, KERYX_OPTIONS);
  if (!parsed.ok) return `keryx ${command} ${parsed.option}`;
  if (rule.operands !== true && parsed.operands.length > 0) return `keryx ${command} ${parsed.operands[0]}`;
  return undefined;
}

/** Why simple command `head args` (its head checked plain) is not answerable, or undefined when it is. */
function simpleCommandRefusal(head: string, args: readonly string[], context: ShellContext, depth: number, place: Place): string | undefined {
  const reader = READERS.get(head);
  if (reader !== undefined) {
    const parsed = operandsOf(args, reader);
    return parsed.ok ? undefined : `${head} ${parsed.option}`;
  }
  if (head === "uniq") {
    const parsed = operandsOf(args, UNIQ_OPTIONS);
    if (!parsed.ok) return `uniq ${parsed.option}`;
    return parsed.operands.length > 1 ? "uniq with an output file" : undefined;
  }
  if (head === "cd") {
    // Exactly one relative folder that resolves inside the project (`leavesProject` already refused `..`, `/`, `~`).
    const target = args.length === 1 ? args[0]! : undefined;
    if (target === undefined || target.startsWith("-")) return "cd without exactly one folder inside the project";
    const folder = path.posix.join(place.folder, target);
    if (context.folderInside?.(folder) !== true) return `cd ${target}, a folder keryx cannot place inside the project`;
    place.folder = folder;
    return undefined;
  }
  if (head === "find") {
    const bad = args.find((arg) => arg.startsWith("-") && !FIND_WORDS.has(arg));
    return bad === undefined ? undefined : `find ${bad}`;
  }
  if (head === "git") return gitRefusal(args, context);
  if (head === "keryx") return keryxRefusal(args);
  if (PACKAGE_MANAGERS.has(head)) return packageRefusal(head, args, context, depth, place);
  if (head === "cargo") {
    const verb = args[0];
    if (verb === undefined || !CARGO_VERBS.has(verb)) return `cargo ${verb ?? ""}`.trim();
    const parsed = operandsOf(args.slice(1), CARGO_OPTIONS);
    return parsed.ok ? undefined : `cargo ${verb} ${parsed.option}`;
  }
  if (head === "tsc") {
    // Where tsc writes comes from the project's tsconfig; options that move it (`--outFile`, `--outDir`) are refused.
    const parsed = operandsOf(args, { flags: ["--noEmit", "--pretty", "-b", "--build"], valued: ["-p", "--project"] });
    return parsed.ok ? undefined : `tsc ${parsed.option}`;
  }
  if (head === "vitest" || head === "jest") {
    const parsed = operandsOf(args, {});
    return parsed.ok ? undefined : `${head} ${parsed.option}`;
  }
  if (head === "eslint") {
    const parsed = operandsOf(args, { flags: ["--quiet", "--no-warn-ignored"], valued: ["--max-warnings", "--ext"] });
    return parsed.ok ? undefined : `eslint ${parsed.option}`;
  }
  if (head === "prettier") {
    const parsed = operandsOf(args, { flags: ["--check", "-c", "--list-different", "-l"] });
    return parsed.ok ? undefined : `prettier ${parsed.option}`;
  }
  return context.widerList === true ? widerListRefusal(head, args) : head;
}

// ---- the wider list ------------------------------------------------------------------------------------------------

/** What a program of the wider list may be given: options, the verb it starts with, and what every operand must match. */
interface WiderRule extends OptionSpec {
  readonly verbs?: readonly string[];
  readonly operand?: RegExp;
}

/** `gh` areas and their verbs that only read. Others (an extension, an alias, `variable`, whose values may be secret) are refused. */
const GH_AREAS: ReadonlyMap<string, readonly string[]> = new Map([
  ["pr", ["list", "view", "diff", "checks", "status"]],
  ["issue", ["list", "view", "status"]],
  ["run", ["list", "view"]],
  ["repo", ["list", "view"]],
  ["workflow", ["list", "view"]],
  ["release", ["list", "view"]],
  ["label", ["list"]],
  ["search", ["prs", "issues", "repos", "code", "commits"]],
]);
const GLAB_AREAS: ReadonlyMap<string, readonly string[]> = new Map([
  ["mr", ["list", "view", "diff"]],
  ["issue", ["list", "view"]],
  ["ci", ["list", "status"]],
  ["repo", ["list", "view"]],
  ["release", ["list", "view"]],
  ["label", ["list"]],
]);
/** A short option is listed only when it means the same for every verb above, or takes a value wherever it exists. */
const GH_OPTIONS: OptionSpec = {
  flags: ["--comments", "--log", "--log-failed", "--verbose", "--exit-status", "--all", "--draft", "--name-only", "--patch", "--required"],
  valued: [
    "-R", "--repo", "-L", "--limit", "--json", "-q", "--jq", "-s", "--state", "-S", "--search", "-A", "--author", "--assignee", "-l", "--label", "-B", "--base", "-H", "--head",
    "-b", "--branch", "--status", "--workflow", "-j", "--job", "-u", "--user", "--event", "--commit", "--mention", "--milestone", "--owner", "--language", "--sort", "--order", "--created", "--updated",
  ],
};
const GLAB_OPTIONS: OptionSpec = {
  flags: ["--all", "--closed", "--merged", "--draft", "--comments"],
  valued: ["-R", "--repo", "--page", "--per-page", "--author", "--assignee", "--reviewer", "--label", "--milestone", "--search", "--source-branch", "--target-branch"],
};
/** No option that sends a field, picks a method or a host: what is left is a GET to the host the user signed in to. */
const API_OPTIONS: OptionSpec = { flags: ["--paginate", "--slurp"], valued: ["-q", "--jq"] };
/** Addresses whose answer may hold secret values. */
const SECRET_ENDPOINT = /variables|secrets|hooks|tokens|keys|graphql/i;

/** Programs that only print, and the builds, tests and checks of a project. */
const WIDER_TOOLS: ReadonlyMap<string, WiderRule> = new Map<string, WiderRule>([
  // An operand of `date` that is no format sets the clock.
  ["whoami", {}],
  ["date", { flags: ["-u"], operand: /^\+/ }],
  ["uname", { flags: ["-a", "-m", "-r", "-s"] }],
  ["df", { flags: ["-h", "-k"] }],
  // Written with two dashes here; go reads `-run` and `--run` alike.
  ["go", {
    verbs: ["test", "build", "vet", "list", "version"],
    flags: ["-v", "-m", "--race", "--short", "--cover", "--failfast", "--json", "--benchmem"],
    valued: ["--count", "--run", "--skip", "--timeout", "--bench", "--parallel", "--cpu", "--tags", "--covermode", "--shuffle"],
  }],
  ["make", { flags: ["-k", "-s", "-n", "--keep-going", "--silent", "--dry-run"], attached: ["-j"], operand: /^(build|test|check|lint|typecheck)$/ }],
  ["swift", { verbs: ["build", "test"], flags: ["-v", "--verbose", "--parallel", "--enable-code-coverage"], valued: ["-c", "--configuration", "--filter", "--skip", "--target", "--product"] }],
  ["dotnet", { verbs: ["build", "test"], flags: ["--no-restore", "--no-build", "--nologo"], valued: ["-c", "--configuration", "-v", "--verbosity", "-f", "--framework", "--filter"] }],
  ["gradle", { flags: ["-q", "--quiet", "--info", "--offline", "--continue", "--no-daemon", "--stacktrace"], valued: ["--tests"], operand: /^(build|test|check)$/ }],
  ["mvn", { flags: ["-q", "-B", "-o", "-e", "--quiet", "--batch-mode", "--offline"], operand: /^(compile|test|verify)$/ }],
  ["ruff", { verbs: ["check"], flags: ["-q", "--quiet", "--no-cache", "--statistics"], valued: ["--select", "--extend-select", "--ignore", "--output-format"] }],
  ["pytest", { flags: ["-q", "-v", "-x", "-s", "-l", "--quiet", "--verbose", "--exitfirst", "--lf", "--last-failed", "--ff", "--failed-first", "--no-header", "--no-summary", "--collect-only"], valued: ["-k", "-m", "--maxfail", "--tb", "--durations"] }],
  ["mypy", { flags: ["--strict", "--ignore-missing-imports", "--pretty", "--show-error-codes", "--no-error-summary", "--no-incremental"] }],
  ["docker", { verbs: ["ps", "images", "logs", "version"], flags: ["-a", "-q", "-t", "--all", "--quiet", "--no-trunc", "--timestamps"], valued: ["-n", "--last", "--tail", "--since", "--until"] }],
]);

/**
 * `operandsOf`, refusing also a valued option followed by another option: programs differ on whether that word is its
 * value, and the walk would skip it unread.
 */
function strictOperandsOf(args: readonly string[], spec: OptionSpec): ReturnType<typeof operandsOf> {
  const swallowed = args.find((arg, i) => arg.startsWith("-") && i > 0 && spec.valued?.includes(args[i - 1]!) === true);
  return swallowed !== undefined ? { ok: false, option: swallowed } : operandsOf(args, spec);
}

/** Why `gh args` or `glab args` is more than a read of the signed-in host, or undefined when it is not. */
function forgeRefusal(head: string, args: readonly string[]): string | undefined {
  // `--jq env` prints the environment, tokens included.
  if (args.some((arg) => /env/i.test(arg))) return `${head} reading the environment`;
  const [area = "", verb = ""] = args;
  if (area === "api") {
    const parsed = strictOperandsOf(args.slice(1), API_OPTIONS);
    if (!parsed.ok) return `${head} api ${parsed.option}`;
    const endpoint = parsed.operands.length === 1 ? parsed.operands[0]! : undefined;
    return endpoint === undefined || endpoint.includes(":") || endpoint.includes("%") || SECRET_ENDPOINT.test(endpoint) ? `${head} api ${endpoint ?? "without one address"}` : undefined;
  }
  if ((head === "gh" ? GH_AREAS : GLAB_AREAS).get(area)?.includes(verb) !== true) return `${head} ${area} ${verb}`.trim();
  const rest = args.slice(2);
  const parsed = strictOperandsOf(rest, head === "gh" ? GH_OPTIONS : GLAB_OPTIONS);
  if (!parsed.ok) return `${head} ${area} ${verb} ${parsed.option}`;
  // A repository may be written with a host in front, and an operand may be an address on any host.
  const repos = [
    ...rest.filter((_arg, i) => rest[i - 1] === "-R" || rest[i - 1] === "--repo"),
    ...rest.filter((arg) => arg.startsWith("--repo=")).map((arg) => arg.slice("--repo=".length)),
    ...(area === "repo" ? parsed.operands : []),
  ];
  const elsewhere = repos.find((repo) => !/^[\w.-]+(\/[\w.-]+)?$/.test(repo)) ?? parsed.operands.find((operand) => operand.includes("://") && !(head === "gh" && operand.startsWith("https://github.com/")));
  return elsewhere === undefined ? undefined : `${head} ${area} ${verb} ${elsewhere}`;
}

/** Why `head args`, which is on none of the lists above, stays the operator's with `widerList`, or undefined when it does not. */
function widerListRefusal(head: string, args: readonly string[]): string | undefined {
  if (head === "gh" || head === "glab") return forgeRefusal(head, args);
  const rule = WIDER_TOOLS.get(head);
  if (rule === undefined) return head;
  if (rule.verbs !== undefined && !rule.verbs.includes(args[0] ?? "")) return `${head} ${args[0] ?? ""}`.trim();
  const rest = args.slice(rule.verbs === undefined ? 0 : 1);
  const parsed = strictOperandsOf(head === "go" ? rest.map((arg) => (/^-[a-z]{2}/.test(arg) ? `-${arg}` : arg)) : rest, rule);
  if (!parsed.ok) return `${head} ${parsed.option}`;
  // `@file` makes several of these read more options from a file.
  const bad = parsed.operands.find((operand) => operand.startsWith("@") || rule.operand?.test(operand) === false);
  return bad === undefined ? undefined : `${head} ${bad}`;
}

function answerableAt(command: string, context: ShellContext, depth: number): ShellVerdict {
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
  const place: Place = { folder: "." };
  for (const segment of segments) {
    const head = plainHead(segment);
    if (head === undefined) return refuse(`\`${segment.words[0] ?? ""}\` is not a plain command name (quoted, escaped, a path or an assignment)`);
    const args = segment.words.slice(1);
    const outside = args.find((arg) => leavesProject(arg, head === "git"));
    if (outside !== undefined) return refuse(`\`${outside}\` reaches outside the project`);
    const linked = args.find((arg) => linksOutOfProject(arg, place, context));
    if (linked !== undefined) return refuse(`\`${linked}\` reaches outside the project through a link`);
    const forced = args.find(forces);
    if (forced !== undefined) return refuse(`\`${forced}\` forces something`);
    const why = simpleCommandRefusal(head, args, context, depth, place);
    if (why !== undefined) return refuse(`not on the list of ordinary project commands the assistant may allow (${why})`);
  }
  return { ok: true };
}

/**
 * Whether the assistant may allow shell command `command` for a session of the project it drives (see the file
 * header). `ok: false` names why the operator answers it.
 */
export function shellAnswerable(command: string, context: ShellContext = {}): ShellVerdict {
  return answerableAt(command, context, 0);
}

// ---- read-only -----------------------------------------------------------------------------------------------------

/** git verbs that only read the repository (no fetch, pull, add or commit). */
const READ_ONLY_GIT: ReadonlySet<string> = new Set(["status", "diff", "log", "show", "rev-parse", "ls-files", "blame", "grep", "shortlog", "describe", "branch"]);

/** keryx subcommands, and their verbs, that only read (no build, index, run or analyze). */
const READ_ONLY_KERYX: ReadonlyMap<string, ReadonlySet<string> | null> = new Map<string, ReadonlySet<string> | null>([
  ["status", null],
  ["version", null],
  ["help", null],
  ["gdgraph", new Set(["context", "query", "status", "affected", "impact"])],
  ["wiki", new Set(["status", "show", "search", "list"])],
  ["health", new Set(["status", "show", "report"])],
  ["ctx", new Set(["rg", "read", "diff"])],
  ["flow", new Set(["status", "show", "list"])],
  ["test", new Set(["context"])],
]);

function readOnlyHead(head: string, args: readonly string[]): boolean {
  // `mkdir` and `touch` are on the readers' list of ordinary project work, but they write.
  if (head === "mkdir" || head === "touch") return false;
  if (READERS.has(head) || head === "uniq" || head === "find") return true;
  if (head === "git") return args[0] !== undefined && READ_ONLY_GIT.has(args[0]);
  if (head === "keryx") {
    const command = args[0];
    if (command === undefined || !READ_ONLY_KERYX.has(command)) return false;
    const verbs = READ_ONLY_KERYX.get(command);
    return verbs === null || verbs === undefined || (args[1] !== undefined && verbs.has(args[1]));
  }
  return false;
}

/** A path the shell may expand without making an option of it: it starts with `~/`, `/`, `./` or `../`. */
const EXPANDABLE_PATH = /(^|\s)(?:~|\.{1,2})?\/[A-Za-z0-9_./*?~-]*(?=\s|$)|(^|\s)~(?=\s|$)/g;
/** Output thrown away or joined to the other stream: it writes no file. */
const DISCARDED_OUTPUT = /(^|\s)(?:[12]?>\s?\/dev\/null|2>&1)(?=\s|$)/g;

/** A simple command that changes no file whatever its operands name: a plain read, or `git commit -m` (`-am`) with no pathspec. */
function onlyReadsOrMentions(segment: Segment): boolean {
  const head = plainHead(segment);
  if (head === undefined) return false;
  const args = segment.words.slice(1);
  if (head === "git" && args[0] === "commit") {
    const parsed = operandsOf(args.slice(1).filter((arg) => arg !== "-a").map((arg) => (arg === "-am" ? "-m" : arg)), GIT_VERBS.get("commit") ?? {});
    return parsed.ok && parsed.operands.length === 0;
  }
  return readOnlyHead(head, args) && simpleCommandRefusal(head, args, {}, 0, { folder: "." }) === undefined;
}

/**
 * `command` without the simple commands that plainly only read or only mention a path, wherever that path is: what is
 * left may write (`lib/owner-files.ts`). The same tables as `shellReadOnly`, without its rule that a path stays in the
 * project. Fail-closed: a command with a redirect to a file, a substitution, a variable, a brace or a background job
 * comes back whole, and so does a read whose pipe ends in anything but another read (`ls … | xargs rm`).
 */
export function withoutPlainReads(command: string): string {
  const judged = command.replace(DISCARDED_OUTPUT, "$1");
  if (structuralOutsideQuotes(judged) !== undefined || hasUnquotedExpansion(judged.replace(EXPANDABLE_PATH, "$1$2p"))) return command;
  const segments = splitSegments(judged);
  const kept: Segment[] = [];
  let pipeKept = false;
  for (let i = segments.length - 1; i >= 0; i--) {
    const segment = segments[i] as Segment;
    const harmless: boolean = onlyReadsOrMentions(segment) && !(pipeKept && segments[i + 1]?.precededBy === "|");
    pipeKept = !harmless;
    if (!harmless) kept.unshift(segment);
  }
  // A `cd` matters only to what runs after it.
  if (kept.every((segment) => plainHead(segment) === "cd")) return "";
  return kept.map((segment) => segment.raw).join(" ; ");
}

/**
 * Whether `command` only reads (owner decision 2026-12-18: the assistant chat's request turn may run it without the
 * operator). Fail-closed and stricter than `shellAnswerable`, which it applies first with no project context (so no
 * package script, install, remote fetch or `cd`): every simple command must also be a reader (cat, ls, rg, find, …),
 * a read-only git verb, or a read-only keryx command. Builds, tests, installs, fetches and commits are not read-only.
 */
export function shellReadOnly(command: string, root?: string): ShellVerdict {
  // With the folder the command runs in, every path operand is also placed on disk, so a link cannot carry a read
  // out of that folder; without it the check stays lexical.
  const verdict = shellAnswerable(command, root === undefined ? {} : { pathInside: (relative) => staysInProject(root, relative) });
  if (!verdict.ok) return verdict;
  for (const segment of splitSegments(command)) {
    const head = plainHead(segment);
    if (head === undefined || !readOnlyHead(head, segment.words.slice(1))) {
      return refuse(`\`${segment.words.slice(0, 2).join(" ")}\` is not a read-only command`);
    }
  }
  return { ok: true };
}
