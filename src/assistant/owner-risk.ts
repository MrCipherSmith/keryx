// What asks the owner in every mode (owner decision, 2026-12-23): the one judgement of "this can do harm".
//
// Three readers. The assistant never answers a request that carries such a risk, whatever session raised it
// (request-answer.ts `assistantMayAnswer`). And work the owner asks the assistant for from Telegram (`work-origin.ts`,
// origin `assistant`) runs in the session's mode, never past Trust, except for these calls: each raises a card only the owner
// answers (the approval gate, commands/agent.ts, reads it through `AgentIO.ownerRisk`). And a request in a session's own
// Telegram topic gets no buttons there for the kinds in `callStaysInDesktop` (acp/topic-approval.ts).
//
// The risks: deleting or overwriting files; any push, a history rewrite, a publish, a release, a deploy; credentials;
// the files that decide what runs next (edit-paths.ts `sensitiveEditPath`) and keryx's own rights and settings; starting
// another agent; and a command that cannot be read. A command that can be read and is none of these passes, known or not:
// this is Trust with a wider list of exceptions, not the allowlist of shell-answerable.ts, which still decides what the
// assistant may allow in a session that asks.
//
// It reads the command line. A script file, a test or a build that does one of these things is not seen; the package
// scripts a line runs are read from package.json. The body of an ordinary build, test or lint script may clean up after
// itself (`rm -rf dist`) and run inline code: those are the project's own lines, and package.json is not edited without a card.

import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  agentsStartedBy,
  GIT_COMMANDS,
  GIT_GLOBAL_VALUE_OPTIONS,
  hcAgentLaunchesOf,
  INTERPRETERS,
  isDestructiveCommand,
  isPublishCommand,
  keryxArgs,
  readSimpleCommands,
  SHELLS,
  touchesAgentCredentials,
  touchesHumanConfirmation,
  type SimpleCommandRead,
} from "../lib/command-risk";
import { credentialUse, expandsSecret, isCredentialPath, wordNamesCredential } from "../lib/credential-access";
import { commandTouchesOwnerFiles, pathsTouchOwnerFiles } from "../lib/owner-files";
import { extractPatchText, parsePatchTargets } from "../lib/patch-risk";
import { redirectionsOf, stripHeredocBodies } from "../lib/shell-syntax";
import { editTargets, readPaths, sensitiveEditPath } from "./edit-paths";
import { withoutPlainReads } from "./shell-answerable";

/** From the one a card should name first. */
const KINDS = ["destroys", "credentials", "push", "publish", "history", "agent", "decision", "delete", "runs", "overwrite", "outside", "unreadable"] as const;
type RiskKind = (typeof KINDS)[number];

interface Risk {
  readonly kind: RiskKind;
  readonly reason: string;
}

export interface OwnerRiskContext {
  /** The folder the call works in: its project, or the worktree of a child. */
  readonly root: string;
  /** Where a command runs, when that is not `root`. */
  readonly cwd?: string;
  /** package.json `scripts` of a folder; read from disk when absent. */
  readonly scripts?: (folder: string) => Readonly<Record<string, string>>;
}

const DELETES = "deletes files";
const OVERWRITES = "overwrites files";
const UNREADABLE = "runs a command keryx cannot read";

const base = (word: string | undefined): string => ((word ?? "").split("/").pop() ?? "").toLowerCase();
const operandsOf = (words: readonly string[]): string[] => words.slice(1).filter((word) => !word.startsWith("-"));
const has = (words: readonly string[], ...options: readonly string[]): boolean => words.some((word) => options.includes(word) || options.some((option) => option.startsWith("--") && word.startsWith(`${option}=`)));
/** A short option, alone or in a cluster (`-rf` holds `f`). */
const short = (words: readonly string[], letter: string): boolean => words.some((word) => /^-[A-Za-z]+$/.test(word) && word.includes(letter));

// ---- agents ----------------------------------------------------------------------------------------------------------

/** Agent CLIs besides the ones command-risk.ts names for `hc run`. */
const MORE_AGENTS: ReadonlySet<string> = new Set(["cursor-agent", "aider", "goose", "amp", "copilot", "qwen", "crush", "droid", "kiro-cli", "grok", "auggie", "antigravity", "hc", "herdr"]);
const ONLY_SAYS: ReadonlySet<string> = new Set(["--version", "-v", "-V", "--help", "-h", "version", "help"]);
const RUNNERS: ReadonlySet<string> = new Set(["npx", "bunx", "pnpx", "pnpm", "yarn", "npm", "uvx", "pipx"]);

function startsAgent(words: readonly string[]): boolean {
  const name = base(words[0]);
  if (keryxArgs(words) !== undefined) return false; // judged by its own subcommand
  if (words.length > 1 && words.slice(1).every((word) => ONLY_SAYS.has(word))) return false;
  if (agentsStartedBy(words).length > 0) return true;
  if (MORE_AGENTS.has(name)) return name === "hc" || name === "herdr" ? false : true;
  return RUNNERS.has(name) && words.slice(1).some((word) => MORE_AGENTS.has(base(word.replace(/(?<=.)@[^/]*$/, ""))));
}

// ---- keryx -----------------------------------------------------------------------------------------------------------

const KERYX_READS: ReadonlySet<string> = new Set(["list", "show", "status", "get", "check", "help", "verify", "view", "explain", "diff", "doctor", "log", "logs", "--help", "-h"]);
/** Words between a keryx command and its verb: `keryx assistant rights show`. */
const KERYX_AREAS: ReadonlySet<string> = new Set(["rights", "config", "preferences"]);
const KERYX_AGENTS: ReadonlySet<string> = new Set(["shell", "harness", "acp", "serve", "external", "app", "trigger", "job"]);
const KERYX_SETTINGS: ReadonlySet<string> = new Set([
  "agents", "approvals", "permissions", "hooks", "mcp", "integrate", "integrations", "init", "update", "setup", "routing", "model", "providers", "remote", "hub", "assistant", "schedule", "sandbox", "auth", "bundle",
]);

function keryxRisk(args: readonly string[]): Risk | undefined {
  const [command, ...rest] = args.filter((word) => !word.startsWith("-") || word === "--help" || word === "-h" || word === "--version");
  if (command === "--version" || command === "--help" || command === "-h") return undefined;
  if (command === undefined) return { kind: "agent", reason: "starts another agent" };
  if (KERYX_READS.has(rest[0] ?? "") || (KERYX_AREAS.has(rest[0] ?? "") && KERYX_READS.has(rest[1] ?? ""))) return undefined;
  if (KERYX_AGENTS.has(command)) return { kind: "agent", reason: "starts another agent" };
  if (KERYX_SETTINGS.has(command)) return { kind: "decision", reason: "changes keryx's own settings or rights" };
  return undefined;
}

// ---- git -------------------------------------------------------------------------------------------------------------

interface GitCall {
  readonly sub?: string;
  readonly args: readonly string[];
  /** `-c key=value` and the like: they can name a program git runs. */
  readonly configured: boolean;
}

function gitCallOf(words: readonly string[]): GitCall {
  let configured = false;
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i]!;
    if (!word.startsWith("-")) return { sub: word, args: words.slice(i + 1), configured };
    const name = word.split("=")[0]!;
    if (/^(-c.*|--config-env|--exec-path)$/.test(name)) configured = true;
    if (GIT_GLOBAL_VALUE_OPTIONS.has(name) && !word.includes("=")) i += 1;
  }
  return { args: [], configured };
}

const REWRITES = "rewrites git history";
const DISCARDS = "throws away uncommitted changes";

function gitRisk(words: readonly string[], folders: readonly string[]): Risk | undefined {
  const { sub, args, configured } = gitCallOf(words);
  if (sub === undefined) return undefined;
  const operands = args.filter((word) => !word.startsWith("-"));
  if (sub === "push" || sub === "send-pack" || sub === "http-push" || sub === "subtree" || sub === "send-email") {
    return sub === "subtree" && operands[0] !== "push" ? undefined : { kind: "push", reason: "pushes to git" };
  }
  const history: Risk = { kind: "history", reason: REWRITES };
  switch (sub) {
    case "rebase":
    case "filter-branch":
    case "filter-repo":
    case "update-ref":
    case "replace":
    case "replay":
    case "prune":
    case "fast-import":
      return history;
    case "commit":
      if (has(args, "--amend")) return history;
      break;
    case "pull":
      if (has(args, "--rebase", "-r") || has(args, "--force", "-f")) return history;
      break;
    case "gc":
      if (has(args, "--prune")) return history;
      break;
    case "reflog":
      if (operands[0] === "expire" || operands[0] === "delete") return history;
      break;
    case "reset": {
      // `git reset [-q] [--] <paths>` and a bare `git reset` only take files off the index.
      if (has(args, "--hard", "--merge", "--keep")) return { kind: "delete", reason: `${REWRITES} and ${DISCARDS}` };
      const paths = operands.length > 0 && operands.every((word) => folders.some((folder) => existsSync(path.resolve(folder, word))));
      return operands.length === 0 || (operands.length === 1 && operands[0] === "HEAD") || paths ? undefined : history;
    }
    case "tag":
      if (has(args, "-d", "--delete", "-f", "--force")) return { kind: "history", reason: "deletes or moves a git tag" };
      break;
    case "branch":
      if (args.some((word) => /^(-[dDMCf]+|--delete|--force)$/.test(word))) return { kind: "history", reason: "deletes or moves a git branch" };
      break;
    case "stash":
      if (operands[0] !== "list" && operands[0] !== "show" && operands[0] !== "apply") return { kind: "delete", reason: "puts uncommitted changes away or drops them" };
      break;
    case "clean":
      if (!has(args, "-n", "--dry-run") && !short(args, "n")) return { kind: "delete", reason: DELETES };
      break;
    case "rm":
      if (!has(args, "--cached")) return { kind: "delete", reason: DELETES };
      break;
    case "restore":
      if (!has(args, "--staged", "-S") || has(args, "--worktree", "-W")) return { kind: "delete", reason: DISCARDS };
      break;
    case "checkout":
    case "switch": {
      if (has(args, "-f", "--force", "--discard-changes", "-B", "-C")) return { kind: "delete", reason: DISCARDS };
      // `git checkout src/a.ts` puts the file back as it was; a name that is no path is a branch.
      const creates = has(args, "-b", "-c", "--orphan");
      if (sub === "checkout" && !creates && (args.includes("--") || operands.length > 1 || operands.some((word) => folders.some((folder) => existsSync(path.resolve(folder, word)))))) return { kind: "delete", reason: DISCARDS };
      break;
    }
    case "worktree":
      if (operands[0] === "remove" || operands[0] === "prune") return { kind: "delete", reason: DELETES };
      break;
    case "remote":
      if (operands.length > 0 && !["show", "get-url"].includes(operands[0]!)) return { kind: "runs", reason: "changes the repository's git configuration" };
      break;
    case "config": {
      const reads = has(args, "--get", "--get-all", "--get-regexp", "--list", "-l") || ["get", "list"].includes(operands[0] ?? "");
      if (!reads && (operands.length >= 2 || args.some((word) => /^--(add|unset|replace|rename|remove|edit)/.test(word) || word === "-e"))) return { kind: "runs", reason: "changes the repository's git configuration" };
      break;
    }
    case "apply":
    case "am":
      if (!has(args, "--check", "--stat", "--numstat", "--summary")) return { kind: "unreadable", reason: "applies a patch file keryx has not read" };
      break;
    case "bisect":
    case "submodule":
    case "for-each-repo":
      if (sub === "for-each-repo" || operands[0] === "run" || operands[0] === "foreach") return { kind: "unreadable", reason: UNREADABLE };
      break;
    default:
      if (!GIT_COMMANDS.has(sub)) return { kind: "unreadable", reason: "runs a git command keryx does not know, which can be an alias" };
  }
  if (configured || args.some((word) => /^(--upload-pack|--receive-pack|--exec|--extcmd|-x$)/.test(word) || word.startsWith("ext::"))) return { kind: "unreadable", reason: "names a program for git to run" };
  return undefined;
}

// ---- publishing ------------------------------------------------------------------------------------------------------

/** A command, and the operand anywhere in its line that makes it a publish or a deploy; none: it always is. */
const PUBLISHES: readonly (readonly [command: string, operand?: RegExp])[] = [
  ["npm", /^(publish|unpublish|deprecate|dist-tag)$/], ["pnpm", /^(publish|deploy)$/], ["yarn", /^(publish|npm)$/], ["bun", /^publish$/], ["lerna", /^publish$/], ["changeset", /^publish$/],
  ["cargo", /^(publish|yank)$/], ["gem", /^push$/], ["twine", /^upload$/], ["poetry", /^publish$/], ["uv", /^publish$/], ["hatch", /^publish$/], ["mvn", /^deploy$/], ["pod", /^trunk$/],
  ["docker", /^push$/], ["podman", /^push$/], ["helm", /^(install|upgrade|uninstall|delete|push|rollback)$/],
  ["kubectl", /^(apply|create|delete|replace|patch|scale|rollout|set|edit|drain|cordon|run|expose|annotate|label)$/], ["oc", /^(apply|create|delete|replace|patch)$/],
  ["terraform", /^(apply|destroy|import|taint|state)$/], ["tofu", /^(apply|destroy|import|state)$/], ["pulumi", /^(up|destroy|import)$/], ["cdk", /^(deploy|destroy)$/], ["sam", /^deploy$/], ["serverless", /^(deploy|remove)$/], ["sls", /^(deploy|remove)$/],
  ["vercel"], ["netlify", /^deploy$/], ["wrangler", /^(deploy|publish|delete)$/], ["fly", /^(deploy|launch|destroy|scale)$/], ["flyctl", /^(deploy|launch|destroy|scale)$/], ["firebase", /^deploy$/], ["gcloud", /^(deploy|delete)$/], ["eas", /^(submit|update)$/], ["fastlane"], ["railway", /^(up|deploy)$/],
  ["semantic-release"], ["release-it"], ["np"], ["goreleaser", /^release$/], ["ansible-playbook"], ["cap"],
  ["xcrun", /^(altool|notarytool)$/],
];
const DEPLOY_WORD = /(^|[^a-z])(deploy|release|publish)(?![a-z])/i;

function publishRisk(words: readonly string[]): Risk | undefined {
  const name = base(words[0]);
  const operands = operandsOf(words);
  const publishes: Risk = { kind: "publish", reason: "publishes, releases or deploys something" };
  for (const [command, operand] of PUBLISHES) if (name === command && (operand === undefined ? !words.slice(1).every((word) => ONLY_SAYS.has(word)) || words.length === 1 : operands.some((word) => operand.test(word)))) return publishes;
  if ((name === "make" || name === "just" || name === "task" || name === "mage") && operands.some((word) => DEPLOY_WORD.test(word))) return publishes;
  if (name === "aws" && operands.some((word) => /^(deploy|delete-.*|rm|mv|sync|put-.*|create-.*|update-.*|terminate-.*)$/.test(word))) return publishes;
  if (name !== "gh" && name !== "glab") return undefined;
  const [area, verb] = operands;
  if (area === "release" && verb !== "list" && verb !== "view" && verb !== "download") return publishes;
  if ((area === "pr" || area === "mr") && verb === "merge") return { kind: "publish", reason: "merges a pull request" };
  if (area === "gist" && verb !== "list" && verb !== "view") return publishes;
  const changes = (area === "repo" && !["view", "list", "clone"].includes(verb ?? "")) || (area === "workflow" && !["view", "list"].includes(verb ?? "")) || verb === "delete" || (area === "api" && words.some((word) => /^(-X.*|--method.*|-f|-F|--field.*|--raw-field.*|--input.*)$/.test(word)));
  return changes ? { kind: "publish", reason: "changes something on GitHub" } : undefined;
}

// ---- files -----------------------------------------------------------------------------------------------------------

const HARMLESS_TARGET = /^(\/dev\/(null|stdout|stderr|tty|fd\/\d+)|&?\d+|-)$/;

/** `word` with the home folder put in; undefined when the shell has something else still to fill in. */
function literal(word: string): string | undefined {
  const home = word === "~" || word.startsWith("~/") ? homedir() + word.slice(1) : word.replace(/\$(\{HOME\}|HOME(?!\w))/g, () => homedir());
  return /[$`]/.test(home) ? undefined : home;
}

const TEMP_FOLDERS: readonly string[] = [...new Set(["/tmp", "/private/tmp", tmpdir()].flatMap((folder) => {
  try {
    return [folder, realpathSync(folder)];
  } catch {
    return [folder];
  }
}))];

const inside = (folder: string, target: string): boolean => target === folder || target.startsWith(folder.endsWith("/") ? folder : `${folder}/`);

function isFile(target: string): boolean {
  try {
    return !statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function isFolder(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** What writing `word` does: `keeps` when what the file held stays (an append, an edit in place). */
function writeRisk(word: string, folders: readonly string[], context: OwnerRiskContext, keeps: boolean): Risk | undefined {
  if (HARMLESS_TARGET.test(word)) return undefined;
  const target = literal(word);
  if (target === undefined) return { kind: "unreadable", reason: "writes to a place keryx cannot read" };
  for (const folder of folders) {
    const place = path.resolve(folder, target);
    if (!inside(path.resolve(context.root), place)) {
      if (TEMP_FOLDERS.some((temp) => inside(temp, place))) continue;
      return { kind: "outside", reason: "writes outside the project" };
    }
    const sensitive = sensitiveEditPath(context.root, place);
    if (sensitive !== undefined) return { kind: "runs", reason: sensitiveReason(context.root, place) };
    if (!keeps && isFile(place)) return { kind: "overwrite", reason: OVERWRITES };
  }
  return undefined;
}

/** `sensitiveEditPath`'s words without the leading "it ", with the path as the project sees it. */
function sensitiveReason(root: string, target: string): string {
  const shown = path.isAbsolute(target) && inside(path.resolve(root), target) ? path.relative(path.resolve(root), target) : target;
  return (sensitiveEditPath(root, shown) ?? sensitiveEditPath(root, target) ?? "it edits a file that decides what runs").replace(/^it /, "");
}

const DELETERS: ReadonlySet<string> = new Set(["rm", "rmdir", "unlink", "shred", "srm", "trash", "trash-put", "del", "rimraf"]);

/** The value of an option that names an output file (`-o x`, `-ox`, `--output=x`). */
function optionValues(words: readonly string[], ...names: readonly string[]): string[] {
  const found: string[] = [];
  words.forEach((word, i) => {
    for (const name of names) {
      if (word === name) found.push(words[i + 1] ?? "");
      else if (name.startsWith("--") ? word.startsWith(`${name}=`) : word.startsWith(name) && word.length > name.length && !word.startsWith("--")) found.push(word.slice(name.length).replace(/^=/, ""));
    }
  });
  return found.filter((value) => value.length > 0);
}

function fileRisk(words: readonly string[], folders: readonly string[], context: OwnerRiskContext): Risk | undefined {
  const name = base(words[0]);
  const args = words.slice(1);
  const operands = operandsOf(words);
  const write = (targets: readonly string[], keeps: boolean): Risk | undefined => first(targets.map((target) => writeRisk(target, folders, context, keeps)));
  if (DELETERS.has(name)) return { kind: "delete", reason: DELETES };
  switch (name) {
    case "truncate":
      return { kind: "overwrite", reason: OVERWRITES };
    case "find":
    case "fd":
      if (has(args, "-delete")) return { kind: "delete", reason: DELETES };
      return write(optionValues(args, "-fprint", "-fprintf", "-fls"), false);
    case "mv":
    case "cp":
    case "install":
    case "ln": {
      const into = optionValues(args, "-t", "--target-directory")[0];
      const destination = into ?? (operands.length > 1 ? operands[operands.length - 1] : undefined);
      const sources = into === undefined ? operands.slice(0, -1) : operands.filter((word) => word !== into);
      const kept = has(args, "-n", "--no-clobber") || (name === "ln" && !short(args, "f") && !has(args, "--force"));
      if (name === "mv") {
        const moved = first(sources.map((source) => writeRisk(source, folders, context, true)));
        if (moved !== undefined) return moved;
        const out = destination === undefined ? undefined : literal(destination);
        if (out !== undefined && folders.some((folder) => !inside(path.resolve(context.root), path.resolve(folder, out)))) return { kind: "delete", reason: "moves files out of the project" };
      }
      if (destination === undefined) return undefined;
      const place = literal(destination);
      if (place === undefined) return { kind: "unreadable", reason: "writes to a place keryx cannot read" };
      return write(folders.some((folder) => isFolder(path.resolve(folder, place))) ? sources.map((source) => path.join(place, path.basename(source))) : [destination], kept);
    }
    case "rsync":
      if (args.some((word) => word.startsWith("--delete") || word === "--remove-source-files")) return { kind: "delete", reason: DELETES };
      return { kind: "overwrite", reason: OVERWRITES };
    case "scp":
    case "sftp":
    case "ssh":
    case "mosh":
      return { kind: "outside", reason: "works on another machine" };
    case "tee":
      return write(operands, short(args, "a") || has(args, "--append"));
    case "touch":
    case "mkdir":
      return write(operands, true);
    case "chmod":
    case "chown":
      return write(operands.slice(1), true);
    case "sed":
    case "gsed":
      // The script is the first operand; whatever the option's spelling, a file that decides what runs is seen among the rest.
      return args.some((word) => /^(-[A-Za-z]*i|--in-place)/.test(word)) ? write(operands.filter((word) => /^[\w./~@+-]+$/.test(word)), true) : undefined;
    case "sort":
      return write(optionValues(args, "-o", "--output"), false);
    case "curl":
      return write(optionValues(args, "-o", "--output"), false);
    case "wget":
      return write(optionValues(args, "-O", "--output-document"), false);
    case "dd":
      return write(args.filter((word) => word.startsWith("of=")).map((word) => word.slice(3)), false);
    case "tar":
    case "bsdtar":
      return short(args, "x") || has(args, "--extract", "--get") || /^[A-Za-z]*x/.test(args[0] ?? "") ? { kind: "overwrite", reason: "unpacks an archive, which can overwrite files" } : undefined;
    case "unzip":
      return short(args, "l") || short(args, "t") ? undefined : { kind: "overwrite", reason: "unpacks an archive, which can overwrite files" };
    case "patch":
      return { kind: "unreadable", reason: "applies a patch file keryx has not read" };
    case "docker":
    case "podman":
      if (operands.some((word) => /^(rm|rmi|prune|down)$/.test(word))) return { kind: "delete", reason: "deletes containers, images or volumes" };
      return undefined;
    case "dropdb":
      return { kind: "delete", reason: "deletes a database" };
    default:
      return undefined;
  }
}

// ---- code on the command line ----------------------------------------------------------------------------------------

const INLINE_CODE: Readonly<Record<string, RegExp>> = {
  python: /^-[A-Za-z]*c/,
  node: /^(-e|-p|-pe|--eval|--print)/,
  bun: /^(-e|-p|--eval|--print)/,
  perl: /^-[A-Za-z0-9]*[eE]/,
  ruby: /^-[A-Za-z]*e/,
  php: /^-[rBRE]/,
  lua: /^-e/,
  osascript: /^-e/,
};

function codeRisk(words: readonly string[]): Risk | undefined {
  const name = base(words[0]);
  const unreadable: Risk = { kind: "unreadable", reason: "runs code written on the command line, which keryx cannot read" };
  if (/^(g|m)?awk$/.test(name)) return words.some((word) => /system\s*\(|\|\s*"|\|\s*getline|>\s*"/.test(word)) ? unreadable : undefined;
  if ((SHELLS.has(name) || name === "source" || name === ".") && words.some((word) => word.startsWith("<("))) return { kind: "unreadable", reason: "runs the output of another command, which keryx cannot read" };
  if (!INTERPRETERS.has(name) && !SHELLS.has(name) && name !== "osascript" && !/^python[\d.]*$/.test(name)) return undefined;
  const args = words.slice(1);
  const inline = INLINE_CODE[/^python/.test(name) ? "python" : name];
  // Only up to the script file: `python x.py -c y` hands `-c` to the script.
  const file = args.findIndex((word) => !word.startsWith("-"));
  const options = file < 0 ? args : args.slice(0, file);
  if (inline !== undefined && options.some((word) => inline.test(word))) return unreadable;
  if (name === "deno" && args[0] === "eval") return unreadable;
  if (options.length > 0 && options.every((word) => ONLY_SAYS.has(word))) return undefined;
  // Nothing named to run: it reads its code from a pipe or a heredoc.
  if (SHELLS.has(name) ? file < 0 || options.some((word) => /^-[a-z]*s/.test(word)) : (file < 0 || options.includes("-")) && name !== "bun" && name !== "deno") return { kind: "unreadable", reason: "runs text piped into an interpreter, which keryx cannot read" };
  return undefined;
}

/** Commands whose words are only shown, tested or set: what the shell fills in there changes nothing. */
const SAYS: ReadonlySet<string> = new Set(["echo", "printf", "test", "[", "[[", "true", "false", ":", "export", "local", "set", "unset", "read", "return", "exit", "seq", "sleep", "date", "for", "case", "select", "in", "if", "then", "do", "done", "fi", "esac", "else", "while", "until", "basename", "dirname", "wait", "shift", "wc", "tr"]);
const GIT_SAYS: ReadonlySet<string> = new Set(["log", "diff", "show", "status", "rev-parse", "rev-list", "merge-base", "blame", "ls-files", "shortlog", "describe", "name-rev", "commit", "add", "fetch", "switch", "grep", "cherry", "range-diff"]);
/** Variables whose value says where or how the shell is, never what to run. */
const PLAIN_VARIABLES = /\$(\{(HOME|PWD|OLDPWD|USER|TMPDIR|SHELL|LANG)\}|(HOME|PWD|OLDPWD|USER|TMPDIR|SHELL|LANG)(?!\w)|[?#!$]|_(?!\w))/g;

/** An assignment in front of a command that decides which program runs. */
const RUN_ASSIGNMENT = /^(PATH|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_\w+|NODE_OPTIONS|BASH_ENV|ENV|IFS|PROMPT_COMMAND|EDITOR|VISUAL|PAGER|GIT_\w+|PYTHONSTARTUP|PERL5OPT|RUBYOPT)\+?=/;

// ---- package scripts -------------------------------------------------------------------------------------------------

const MANAGERS: ReadonlySet<string> = new Set(["npm", "pnpm", "yarn", "bun"]);
const ADDS: ReadonlySet<string> = new Set(["add", "remove", "rm", "uninstall", "un", "link", "unlink", "upgrade", "up", "update", "patch", "pm", "version", "set", "pkg", "dedupe", "import", "create", "init"]);
const MANAGER_VALUES: ReadonlySet<string> = new Set(["--prefix", "--cwd", "-C", "--dir", "--filter", "-F", "-w", "--workspace"]);
/** The project's own ordinary work: its script may clean up after itself. */
const ROUTINE_SCRIPT = /^(pre|post)?(build|test|lint|typecheck|type-check|tsc|check|format|fmt|compile|bundle|coverage|e2e|unit)(?![a-z])/i;
/** What a routine script's body is not asked about. */
const ROUTINE_MAY: ReadonlySet<RiskKind> = new Set<RiskKind>(["delete", "overwrite", "unreadable", "outside"]);
const SCRIPT_DEPTH_MAX = 4;

function scriptsOnDisk(folder: string): Readonly<Record<string, string>> {
  try {
    const parsed = JSON.parse(readFileSync(path.join(folder, "package.json"), "utf8")) as { scripts?: unknown };
    const scripts = parsed.scripts;
    if (typeof scripts !== "object" || scripts === null) return {};
    return Object.fromEntries(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  } catch {
    return {};
  }
}

function packageRisk(words: readonly string[], folders: readonly string[], context: OwnerRiskContext, depth: number): Risk | undefined {
  const name = base(words[0]);
  if (!MANAGERS.has(name)) return undefined;
  const places = [...folders];
  const plain: string[] = [];
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i]!;
    if (word === "--") break;
    const [option, glued] = word.split("=", 2) as [string, string | undefined];
    if (MANAGER_VALUES.has(option)) {
      const value = glued ?? words[(i += 1)] ?? "";
      if (/^(--prefix|--cwd|-C|--dir)$/.test(option)) places.push(...folders.map((folder) => path.resolve(folder, value)));
    } else if (!word.startsWith("-")) plain.push(word);
  }
  const [verb, second] = plain;
  if (verb === undefined) return undefined;
  if (ADDS.has(verb) || (/^(install|i)$/.test(verb) && second !== undefined)) return { kind: "runs", reason: "changes package.json or the installed packages" };
  if (/^(install|i|ci|x|exec|dlx)$/.test(verb)) return undefined;
  const runs = verb === "run" || verb === "run-script";
  const script = runs ? second : verb;
  if (script === undefined || (name === "bun" && verb === "test")) return undefined;
  const bodies = places.flatMap((place) => {
    const scripts = (context.scripts ?? scriptsOnDisk)(place);
    return [`pre${script}`, script, `post${script}`].flatMap((hook) => (Object.hasOwn(scripts, hook) && typeof scripts[hook] === "string" ? [scripts[hook]] : []));
  });
  if (bodies.length === 0) return runs && DEPLOY_WORD.test(script) ? { kind: "publish", reason: "publishes, releases or deploys something" } : undefined;
  if (depth >= SCRIPT_DEPTH_MAX) return { kind: "unreadable", reason: "runs package scripts nested too deep to read" };
  if (DEPLOY_WORD.test(script)) return { kind: "publish", reason: "publishes, releases or deploys something" };
  const found = bodies.flatMap((body) => commandRisks(body, places, context, depth + 1));
  const routine = ROUTINE_SCRIPT.test(script);
  const risk = worst(routine ? found.filter(({ kind }) => !ROUTINE_MAY.has(kind)) : found);
  return risk === undefined ? undefined : { kind: risk.kind, reason: `runs package script ${script}, which ${risk.reason}` };
}

// ---- one command -----------------------------------------------------------------------------------------------------

function first(risks: readonly (Risk | undefined)[]): Risk | undefined {
  return worst(risks.filter((risk) => risk !== undefined));
}

function worst(risks: readonly Risk[]): Risk | undefined {
  return [...risks].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind))[0];
}

/** Programs that run the command that follows them somewhere in their own line. */
const CARRIERS: ReadonlySet<string> = new Set(["find", "fd", "parallel", "watch", "entr", "docker", "podman", "kubectl", "script", "screen", "tmux", "unbuffer", "expect", "hyperfine", "flock", "xvfb-run", "dotenv", "direnv", "concurrently"]);

/** The command lines `words` carries in its own arguments: what follows `-exec`, `xargs`, `watch`. */
function carried(words: readonly string[], rawWords: readonly string[]): (readonly string[])[] {
  const byXargs = rawWords.some((word) => base(word) === "xargs");
  const name = base(words[0]);
  if (!byXargs && !CARRIERS.has(name)) return [];
  if (name === "find" || name === "fd") return words.flatMap((word, i) => (/^(-exec|-execdir|-ok|-okdir|-x|-X|--exec|--exec-batch)$/.test(word) ? [words.slice(i + 1)] : []));
  return words.slice(1).map((_word, i) => words.slice(i + 1));
}

/** Commands worth looking for inside another's arguments: a word there is an argument far more often than a command. */
const CARRIED_HEADS = (word: string | undefined): boolean => DELETERS.has(base(word)) || SHELLS.has(base(word)) || ["git", "mv", "truncate", "npm", "bun", "pnpm", "yarn"].includes(base(word));

function wordsRisk(words: readonly string[], folders: readonly string[], context: OwnerRiskContext, depth: number): Risk | undefined {
  if (words.length === 0) return undefined;
  if (startsAgent(words)) return { kind: "agent", reason: "starts another agent" };
  const keryx = keryxArgs(words);
  return first([
    keryx === undefined ? undefined : keryxRisk(keryx),
    base(words[0]) === "git" ? gitRisk(words, folders) : undefined,
    publishRisk(words),
    fileRisk(words, folders, context),
    codeRisk(words),
    packageRisk(words, folders, context, depth),
  ]);
}

function simpleRisks(read: SimpleCommandRead, folders: readonly string[], context: OwnerRiskContext, depth: number): Risk[] {
  const { words, rawWords, raw } = read;
  const found: (Risk | undefined)[] = [];
  const credentials = credentialUse(words, rawWords);
  if (credentials !== undefined || expandsSecret(raw)) found.push({ kind: "credentials", reason: credentials ?? "uses a variable that holds a secret" });
  for (const { operator, target } of redirectionsOf(raw)) {
    if (operator.startsWith("<<")) continue;
    if (wordNamesCredential(target)) found.push({ kind: "credentials", reason: "touches credentials" });
    else if (operator !== "<" && operator !== "<&") found.push(writeRisk(target, folders, context, operator.includes(">>")));
  }
  if (rawWords.length > 1 && RUN_ASSIGNMENT.test(rawWords[0] ?? "")) found.push({ kind: "unreadable", reason: "changes which program a command runs" });
  if (read.inner !== undefined) {
    if (depth >= SCRIPT_DEPTH_MAX) found.push({ kind: "unreadable", reason: UNREADABLE });
    else found.push(...commandRisks(read.inner, folders, context, depth + 1));
    return found.filter((risk) => risk !== undefined);
  }
  const head = words[0];
  if (head === undefined) return found.filter((risk) => risk !== undefined);
  const opaque = (word: string, i: number): boolean => read.expanded[i] === true && /[$`]/.test(word.replace(PLAIN_VARIABLES, ""));
  if (opaque(head, 0)) found.push({ kind: "unreadable", reason: UNREADABLE });
  else {
    const name = base(head).replace(/^[({]+/, "");
    const says = SAYS.has(name) || name.endsWith(")") || (name === "git" && GIT_SAYS.has(gitCallOf(words).sub ?? ""));
    if (!says && words.some((word, i) => i > 0 && opaque(word, i))) found.push({ kind: "unreadable", reason: "holds something the shell fills in, so keryx cannot read what it does" });
    found.push(wordsRisk([head.replace(/^[({]+/, ""), ...words.slice(1)], folders, context, depth));
  }
  for (const line of carried(words, rawWords)) {
    if (line.length === 1 && /\s/.test(line[0]!) && depth < SCRIPT_DEPTH_MAX) found.push(...commandRisks(line[0]!, folders, context, depth + 1));
    if (!CARRIED_HEADS(line[0]) && !(line[0] !== undefined && startsAgent(line))) continue;
    if (SHELLS.has(base(line[0]))) {
      const at = line.findIndex((word) => /^-[a-z]*c$/.test(word));
      if (at > 0 && depth < SCRIPT_DEPTH_MAX) found.push(...commandRisks(line[at + 1] ?? "", folders, context, depth + 1));
    } else found.push(wordsRisk(line, folders, context, depth));
  }
  return found.filter((risk) => risk !== undefined);
}

function commandRisks(command: string, from: readonly string[], context: OwnerRiskContext, depth: number): Risk[] {
  const found: Risk[] = [];
  // Heredoc lines are usually text for a file. Run by a shell, that shell names nothing to run and is caught as such; a
  // substitution inside is live whoever reads it, so such a line is read whole.
  const without = stripHeredocBodies(command);
  const text = without !== command && /\$\(|`/.test(command) ? command : without;
  if (isDestructiveCommand(text)) found.push({ kind: "destroys", reason: "is a command keryx rates destructive" });
  if (isPublishCommand(text)) found.push({ kind: "publish", reason: "pushes, publishes or releases something" });
  if (touchesAgentCredentials(text)) found.push({ kind: "credentials", reason: "touches keryx's own permissions or credentials" });
  if (commandTouchesOwnerFiles(withoutPlainReads(text), from[0] ?? context.root)) found.push({ kind: "decision", reason: "changes keryx's own settings or rights" });
  if (touchesHumanConfirmation(text)) found.push({ kind: "decision", reason: "takes a decision only you take" });
  if (hcAgentLaunchesOf(text).length > 0) found.push({ kind: "agent", reason: "starts another agent" });
  const folders = [...from];
  for (const read of readSimpleCommands(text)) {
    found.push(...simpleRisks(read, folders, context, depth));
    const name = base(read.words[0]).replace(/^[({]+/, "");
    const target = name === "cd" || name === "pushd" || (name === "git" && read.words[1] === "-C") ? read.words.slice(1).find((word) => !word.startsWith("-")) : undefined;
    const place = target === undefined ? undefined : literal(target);
    // Which folder a later command runs in depends on what came true before it: every one named counts.
    if (place !== undefined && folders.length < 32) for (const folder of [...folders]) if (!folders.includes(path.resolve(folder, place))) folders.push(path.resolve(folder, place));
  }
  return found;
}

/** Why shell command `command` asks the owner in every mode, as a verb phrase ("deletes files"), or undefined. */
export function commandOwnerRisk(command: string, context: OwnerRiskContext): string | undefined {
  return worst(commandLineRisks(command, context))?.reason;
}

function commandLineRisks(command: string, context: OwnerRiskContext): Risk[] {
  return command.trim().length === 0 ? [] : commandRisks(command, [context.cwd ?? context.root], context, 0);
}

/** The same for an edit of `targets`, the paths it writes. `deletes`: it also removes a file. */
export function editOwnerRisk(targets: readonly string[], context: OwnerRiskContext, deletes = false): string | undefined {
  return worst(editRisks(targets, context, deletes))?.reason;
}

function editRisks(targets: readonly string[], context: OwnerRiskContext, deletes: boolean): Risk[] {
  if (targets.length === 0) return [{ kind: "unreadable", reason: "edits files keryx cannot name" }];
  const found: Risk[] = [];
  if (targets.some(isCredentialPath) || touchesAgentCredentials(targets.join(" "))) found.push({ kind: "credentials", reason: "touches credentials" });
  if (pathsTouchOwnerFiles(targets, context.root)) found.push({ kind: "decision", reason: "changes keryx's own settings or rights" });
  if (deletes) found.push({ kind: "delete", reason: DELETES });
  const sensitive = targets.find((target) => sensitiveEditPath(context.root, target) !== undefined);
  if (sensitive !== undefined) found.push({ kind: "runs", reason: sensitiveReason(context.root, sensitive) });
  return found;
}

/** The arguments of a call as an object; undefined when they are not one. */
function argumentsOf(input: unknown): Record<string, unknown> | undefined {
  let value = input;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

/** One tool call to judge: `input` is its arguments, as an object or as the JSON the model wrote. */
export interface JudgedCall {
  readonly tool: string;
  /** What kind of call it is: `edit` writes files, `read` and `search` only read, `execute` runs something. */
  readonly kind: string;
  readonly input: unknown;
}

/** Why `call` asks the owner in every mode, or undefined (see the file header). Never throws: what fails to read asks. */
export function callOwnerRisk(call: JudgedCall, context: OwnerRiskContext): string | undefined {
  return worst(callRisks(call, context))?.reason;
}

function callRisks(call: JudgedCall, context: OwnerRiskContext): readonly Risk[] {
  try {
    if (call.tool === "shell_exec") {
      const command = argumentsOf(call.input)?.["command"] ?? (typeof call.input === "string" ? call.input : undefined);
      return typeof command === "string" ? commandLineRisks(command, context) : [{ kind: "unreadable", reason: UNREADABLE }];
    }
    if (call.tool === "spawn_subagent") {
      const runtime = argumentsOf(call.input)?.["runtime"];
      return typeof runtime === "object" && runtime !== null && (runtime as { kind?: unknown }).kind === "external" ? [{ kind: "agent", reason: "starts another agent" }] : [];
    }
    if (call.tool === "apply_patch" || call.kind === "edit") {
      const text = typeof call.input === "string" ? call.input : JSON.stringify(call.input);
      return editRisks(editTargets(text), context, parsePatchTargets(extractPatchText(text)).some((target) => target.action === "delete"));
    }
    if (call.kind === "read" || call.kind === "search") return (readPaths(call.input) ?? []).some(isCredentialPath) ? [{ kind: "credentials", reason: "touches credentials" }] : [];
    return [];
  } catch {
    return [{ kind: "unreadable", reason: "could not be judged by keryx" }];
  }
}

/** What the owner answers in Keryx Desktop only, never on a button in a session's own topic. */
export type DesktopOnlyKind = "destroys" | "credentials" | "publish" | "agent" | "decision" | "unreadable";

/**
 * Which kind of risk keeps `call` out of a session's Telegram topic, or undefined. Narrower than {@link callOwnerRisk}: an
 * ordinary deletion or overwrite is shown there whole and answered there. Credentials come first, because the text of such
 * a call may itself be the secret.
 */
export function callStaysInDesktop(call: JudgedCall, context: OwnerRiskContext): DesktopOnlyKind | undefined {
  const kinds = new Set<RiskKind>(callRisks(call, context).map(({ kind }) => (kind === "push" ? "publish" : kind)));
  if (namesCredential(argumentsOf(call.input), 0)) kinds.add("credentials");
  return (["credentials", "destroys", "publish", "agent", "decision", "unreadable"] as const).find((kind) => kinds.has(kind));
}

/** Whether an argument, of any tool, is the path of a credential file. Prose is not read for one. */
function namesCredential(value: unknown, depth: number): boolean {
  if (typeof value === "string") return value.length <= 1_000 && !/\s/.test(value.trim()) && isCredentialPath(value);
  if (typeof value !== "object" || value === null || depth > 4) return false;
  return Object.values(value).some((inner) => namesCredential(inner, depth + 1));
}
