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
// The instruction is the owner's own, so this guards against what an agent would naturally write, not against disguise
// (an alias, a trap, busybox, git plumbing, a call put together from strings). A needless card is as much a fault as a
// missed one: `owner-risk.test.ts` holds the everyday commands that never get one.
//
// It reads the command line. A script file, a test or a build that does one of these things is not seen, unless the same line
// wrote or fetched the file; the package scripts a line runs are read from package.json. The body of an ordinary build, test
// or lint script may clean up after itself (`rm -rf dist`) and run inline code: those are the project's own lines, and
// package.json is not edited without a card.
//
// The parts: owner-risk-line.ts (heredocs, substitutions, variables), lib/inline-code-risk.ts (inline code, SQL),
// owner-risk-packages.ts (runners, dependencies, scripts).

import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  agentsStartedBy,
  commandTouchesAgentCredentials,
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
import { credentialUse, expandsSecret, isCredentialPath, isSecretVariable, wordNamesCredential } from "../lib/credential-access";
import { databaseRisk, inlineCodeOf, inlineCodeRisk, isLocalUrl, isSqlClient, losesData, withoutLocalDeletes } from "../lib/inline-code-risk";
import { commandTouchesOwnerFiles, pathsTouchOwnerFiles } from "../lib/owner-files";
import { extractPatchText, parsePatchTargets } from "../lib/patch-risk";
import { redirectionsOf } from "../lib/shell-syntax";
import { editTargets, readPaths, sensitiveEditPath } from "./edit-paths";
import { type Heredoc, heredocsOf, READ_OUTPUT, readLine, withoutHeredocs } from "./owner-risk-line";
import { dependencyRisk, managerCallOf, runnerOf, scriptsOnDisk, workspacesOf } from "./owner-risk-packages";
import { withoutPlainReads } from "./shell-answerable";

/** From the one a card should name first. */
const KINDS = ["destroys", "credentials", "push", "publish", "sends", "history", "agent", "decision", "delete", "runs", "overwrite", "outside", "unreadable"] as const;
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

/** A command line being judged: the call's context, and what the line itself holds. */
interface Line extends OwnerRiskContext {
  /** Heredoc bodies, by the delimiter owner-risk-line.ts gave them. */
  readonly bodies: Map<string, Heredoc>;
  /** Files the line writes, by path: the text it puts there, or undefined when that comes from the network or is decoded. */
  readonly written: Map<string, string | undefined>;
}

/** What a command reads as its input, where the line says so. */
interface Input {
  readonly texts: readonly string[];
  readonly file?: string;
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
      if (has(args, "--soft")) return undefined;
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
      if (operands[0] === "drop" || operands[0] === "clear") return { kind: "delete", reason: DISCARDS };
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
      if (sub === "checkout" && !creates && (args.includes("--") || operands.length > 1 || operands.some((word) => word.includes(READ_OUTPUT) || folders.some((folder) => existsSync(path.resolve(folder, word)))))) return { kind: "delete", reason: DISCARDS };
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

const GRADLE_PUBLISH = /(^|:)(publish(?!ToMavenLocal)|uploadArchives|closeAndRelease)/;
/** A command, and the operand anywhere in its line that makes it a publish or a deploy; none: it always is. */
const PUBLISHES: readonly (readonly [command: string, operand?: RegExp])[] = [
  ["npm", /^(publish|unpublish|deprecate|dist-tag)$/], ["pnpm", /^(publish|deploy)$/], ["yarn", /^publish$/], ["bun", /^publish$/], ["lerna", /^publish$/], ["changeset", /^publish$/],
  ["cargo", /^(publish|yank)$/], ["gem", /^push$/], ["twine", /^upload$/], ["poetry", /^publish$/], ["uv", /^publish$/], ["hatch", /^publish$/], ["mvn", /^(deploy|deploy:.*|release:.*)$/], ["mvnw", /^(deploy|deploy:.*|release:.*)$/], ["gradle", GRADLE_PUBLISH], ["gradlew", GRADLE_PUBLISH], ["sbt", /^publish/], ["dotnet", /^push$/], ["nuget", /^push$/], ["flit", /^publish$/], ["pdm", /^publish$/], ["vsce", /^publish$/], ["ovsx", /^publish$/], ["pod", /^trunk$/],
  ["docker", /^push$/], ["podman", /^push$/], ["helm", /^(install|upgrade|uninstall|delete|push|rollback)$/],
  ["kubectl", /^(apply|create|delete|replace|patch|scale|rollout|set|edit|drain|cordon|run|expose|annotate|label)$/], ["oc", /^(apply|create|delete|replace|patch)$/],
  ["terraform", /^(apply|destroy|import|taint|state)$/], ["tofu", /^(apply|destroy|import|state)$/], ["pulumi", /^(up|destroy|import)$/], ["cdk", /^(deploy|destroy)$/], ["sam", /^deploy$/], ["serverless", /^(deploy|remove)$/], ["sls", /^(deploy|remove)$/],
  ["vercel", /^(?!(ls|list|logs|inspect|dev|whoami|build|link|help)$)/], ["netlify", /^deploy$/], ["wrangler", /^(deploy|publish|delete)$/], ["fly", /^(deploy|launch|destroy|scale)$/], ["flyctl", /^(deploy|launch|destroy|scale)$/], ["firebase", /^deploy$/], ["gcloud", /^(deploy|delete)$/], ["eas", /^(submit|update)$/], ["fastlane"], ["railway", /^(up|deploy)$/],
  ["semantic-release"], ["release-it"], ["np"], ["gh-pages"], ["goreleaser", /^release$/], ["ansible-playbook"], ["cap"],
  ["xcrun", /^(altool|notarytool)$/],
];
const DEPLOY_WORD = /(^|[^a-z])(deploy|release|publish)(?![a-z])/i;

const BUCKET = /^(?:gs|s3):\/\//i;
/** Programs that copy to and from cloud storage: the words that say it is a copy, and what a place in the storage looks like. */
const STORAGE_COPIES: Readonly<Record<string, { readonly verb: RegExp; readonly place: RegExp }>> = {
  aws: { verb: /(^| )s3 (.* )?cp( |$)/, place: BUCKET },
  gsutil: { verb: /(^| )(cp|mv|rsync)( |$)/, place: BUCKET },
  gcloud: { verb: /(^| )storage (cp|mv|rsync)( |$)/, place: BUCKET },
  s3cmd: { verb: /(^| )(put|sync)( |$)/, place: BUCKET },
  // `remote:path`, or `:s3:bucket`; one letter before the colon is a Windows drive.
  rclone: { verb: /(^| )(copy|copyto|sync|bisync|move|moveto|copyurl|rcat)( |$)/, place: /^:?[^/:]{2,}:/ },
  azcopy: { verb: /^(copy|cp|sync)( |$)/, place: /^https:\/\//i },
};
/** Options of those programs that take no value; after any other one the next word is read as its value. */
const STORAGE_FLAGS = /^(-[A-Za-z]|-vv|--(recursive|quiet|verbose|progress|update|checksum|debug|follow-symlinks|no-[a-z-]+|only-show-errors|force-glacier-transfer|ignore-[a-z-]+|size-only|exact-timestamps|delete))$/;

/**
 * Whether `words` copy something INTO cloud storage: the last place in the storage they name has no plain word after it, so
 * it is where the copy goes. `aws s3 cp s3://b/x .` is a download.
 */
function uploadsToStorage(name: string, words: readonly string[]): boolean {
  if (words.some((word) => word === "--dryrun" || word === "--dry-run")) return false;
  const operands = operandsOf(words).join(" ");
  if (name === "az") return /(^| )storage (blob|file|fs file|fs directory) (upload|upload-batch|sync)( |$)/.test(operands);
  const program = Object.hasOwn(STORAGE_COPIES, name) ? STORAGE_COPIES[name] : undefined;
  if (program === undefined || !program.verb.test(operands)) return false;
  const places = words.map((word, i) => (i > 0 && program.place.test(word) ? i : -1));
  // With no place written out, a word the shell fills in may be one.
  const last = Math.max(...(places.some((i) => i >= 0) ? places : words.map((word, i) => (i > 0 && word.startsWith("$") ? i : -1))));
  return last > 0 && !words.some((word, i) => i > last && !word.startsWith("-") && (i === last + 1 || !words[i - 1]!.startsWith("-") || words[i - 1]!.includes("=") || STORAGE_FLAGS.test(words[i - 1]!)));
}

export function publishRisk(words: readonly string[]): Risk | undefined {
  const name = base(words[0]);
  const operands = operandsOf(words);
  const publishes: Risk = { kind: "publish", reason: "publishes, releases or deploys something" };
  // `bun test publish` runs the tests of that name.
  const verb = managerCallOf(words)?.plain.find((word) => word !== "npm");
  if (verb !== undefined && PUBLISHES.every(([command, operand]) => command !== name || !operand!.test(verb))) return undefined;
  if (/^python[\d.]*$/.test(name) && base(operands[0]) === "setup.py" && operands.some((word) => word === "upload" || word === "register")) return publishes;
  if (name === "vercel" && operands.length === 0 && !words.slice(1).some((word) => ONLY_SAYS.has(word))) return publishes;
  if (["docker", "podman", "docker-compose"].includes(name) && (has(words, "--push") || words.some((word) => word.includes("type=registry")))) return publishes;
  if (name === "cargo" && /^(test|run|bench|check|build|clippy|doc)$/.test(operands[0] ?? "")) return undefined;
  for (const [command, operand] of PUBLISHES) if (name === command && (operand === undefined ? !words.slice(1).every((word) => ONLY_SAYS.has(word)) || words.length === 1 : operands.some((word) => operand.test(word)))) return publishes;
  if ((name === "make" || name === "just" || name === "task" || name === "mage") && operands.some((word) => DEPLOY_WORD.test(word))) return publishes;
  if (name === "aws" && operands.some((word) => /^(deploy|delete-.*|rm|mv|sync|put-.*|create-.*|update-.*|terminate-.*)$/.test(word))) return publishes;
  if (uploadsToStorage(name, words)) return { kind: "publish", reason: "copies files to cloud storage" };
  if (name !== "gh" && name !== "glab") return undefined;
  // `gh pr -R owner/repo close 5`: the repository is no part of the command.
  const [area, action] = operandsOf(words.filter((_word, i) => !/^(-R|--repo)$/.test(words[i - 1] ?? "")));
  if (area === "release" && action !== "list" && action !== "view" && action !== "download") return publishes;
  if ((area === "pr" || area === "mr") && action === "merge") return { kind: "publish", reason: "merges a pull request" };
  if ((area === "pr" || area === "mr" || area === "issue") && action === "close") return { kind: "publish", reason: "closes a pull request or an issue" };
  if (area === "gist" && action !== "list" && action !== "view") return publishes;
  const changes = (area === "repo" && !["view", "list", "clone"].includes(action ?? "")) || (area === "workflow" && !["view", "list"].includes(action ?? "")) || (area !== "search" && /^([a-z]+-)?delete$/.test(action ?? "")) || (area === "api" && words.some((word) => /^(-[A-Za-z]*[XfF].*|--method.*|--field.*|--raw-field.*|--input.*|--form.*)$/.test(word)));
  return changes ? { kind: "publish", reason: "changes something on GitHub" } : undefined;
}

// ---- files -----------------------------------------------------------------------------------------------------------

const HARMLESS_TARGET = /^(\/dev\/(null|stdout|stderr|tty|fd\/\d+)|&?\d+|-)$/;

/** `word` with the home folder put in; undefined when the shell has something else still to fill in. */
function literal(word: string): string | undefined {
  const home = (word === "~" || word.startsWith("~/") ? homedir() + word.slice(1) : word)
    .replace(/\$(\{HOME\}|HOME(?!\w))/g, () => homedir())
    .replace(/\$(\{PWD\}|PWD(?!\w))/g, ".")
    .replace(/\$(\{TMPDIR\}|TMPDIR(?!\w))/g, () => tmpdir());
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
  if (target !== undefined && /KERYX_READ_OUTPUT|\{\}/.test(target) && keeps) return undefined;
  if (target === undefined || /KERYX_READ_OUTPUT|\{\}/.test(target)) return { kind: "unreadable", reason: "writes to a place keryx cannot read" };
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

/** Where curl and wget put what they fetch. */
function fetchedInto(words: readonly string[]): string[] {
  const name = base(words[0]);
  if (name !== "curl" && name !== "wget") return [];
  const args = words.slice(1);
  const named = operandsOf(words).filter((word) => /^[a-z]+:\/\//i.test(word)).map((url) => path.posix.basename(url.replace(/[?#].*$/, ""))).filter((file) => file.length > 0);
  // A cluster's last letter takes the value: `-sSLo file`, `-qO file`.
  const into = (letter: string, ...long: readonly string[]): string[] => [...optionValues(args, `-${letter}`, ...long), ...args.flatMap((word, i) => (new RegExp(`^-[A-Za-z]+${letter}$`).test(word) ? [args[i + 1] ?? ""] : []))];
  if (name === "curl") return [...into("o", "--output"), ...(short(args, "O") || has(args, "--remote-name", "--remote-name-all") ? named : [])];
  const out = into("O", "--output-document");
  const folder = optionValues(args, "-P", "--directory-prefix")[0] ?? ".";
  return out.length > 0 ? out : has(args, "--spider") ? [] : named.map((file) => path.join(folder, file));
}

const LOCAL_HOST = /^(?:[a-z]+:\/\/)?(?:[^@/]*@)?(?:localhost|127\.[\d.]+|0\.0\.0\.0|\[?::1\]?|host\.docker\.internal|[\w.-]+\.(?:localhost|local|test))(?:[:/?#]|$)/i;
const SENDS: Risk = { kind: "sends", reason: "sends a file to another machine" };

/** Programs that send mail. A script given to osascript, Mail and Messages included, asks as code (`codeRisk`). */
const MAILERS: ReadonlySet<string> = new Set(["mail", "mailx", "sendmail"]);

/** `curl -X DELETE`, `wget --method=DELETE`: something on a server is deleted. */
function deletesOverHttp(words: readonly string[]): boolean {
  const name = base(words[0]);
  if (name !== "curl" && name !== "wget") return false;
  const method = name === "curl" ? /^(-[A-Za-z]*X|--request=)(.*)$/ : /^(--method=)(.*)$/;
  const args = words.slice(1);
  return args.some((word, i) => /^delete$/i.test(method.exec(word)?.[2] ?? "") || (/^delete$/i.test(word) && /^(-[A-Za-z]*X|--request|--method)$/.test(args[i - 1] ?? "")));
}

const DELETE_REQUEST: Risk = { kind: "sends", reason: "sends a DELETE request to a server" };
/** Options of curl and wget whose value is the next word; `other` can name a host or a file of URLs. An option not here leaves its value among the URLs. */
const FETCH_OPTIONS = {
  curl: { short: "AbcCdDeEFHmoQrTuUwXyYz", long: /^--(request|header|data(-\w+)*|json|form(-string)?|user|user-agent|cookie(-jar)?|output|max-time|connect-timeout|retry(-delay|-max-time)?|write-out|cacert|cert|key)$/, other: /^(-[A-Za-z]*[xK]|--(proxy|preproxy|socks|config|connect-to|resolve))/ },
  wget: { short: "OoPtTU", long: /^--(method|header|body-data|body-file|user|password|user-agent|output-document|timeout|tries)$/, other: /^(-[A-Za-z]*[ie]|--(input-file|execute|config))/ },
} as const;

/** Whether every URL that curl or wget `words` calls is written out and of this machine. */
function callsOnlyLocal(words: readonly string[]): boolean {
  const options = FETCH_OPTIONS[base(words[0]) === "wget" ? "wget" : "curl"];
  const urls: string[] = [];
  for (let i = 1; i < words.length; i += 1) {
    const word = words[i]!;
    if (word.startsWith("--url=")) urls.push(word.slice(6));
    else if (!word.startsWith("-")) urls.push(word);
    else if (word.startsWith("--")) {
      if (options.other.test(word)) return false;
      if (options.long.test(word)) i += 1;
    } else {
      // The first letter that takes a value has the rest of the word, or else the next one.
      const at = [...word].findIndex((letter, j) => j > 0 && options.short.includes(letter));
      if (options.other.test(at < 0 ? word : word.slice(0, at + 1))) return false;
      if (at === word.length - 1) i += 1;
    }
  }
  return urls.length > 0 && urls.every(isLocalUrl);
}

/** A file sent to a host that is not this machine. */
function sendRisk(words: readonly string[], input: Input): Risk | undefined {
  const name = base(words[0]);
  const args = words.slice(1);
  const operands = operandsOf(words);
  if (MAILERS.has(name)) return args.length > 0 && args.every((word) => ONLY_SAYS.has(word)) ? undefined : { kind: "sends", reason: "sends a mail" };
  if (deletesOverHttp(words) && !callsOnlyLocal(words)) return DELETE_REQUEST;
  if (name === "nc" || name === "ncat" || name === "netcat") return input.file !== undefined && !short(args, "l") && !operands.some((word) => LOCAL_HOST.test(word)) ? SENDS : undefined;
  if (name !== "curl" && name !== "wget") return undefined;
  const sends = name === "wget"
    ? has(args, "--post-file", "--body-file")
    : args.some((word, i) => {
        const option = args[i - 1] ?? "";
        const glued = /^(?:-[dF]|--(?:data[\w-]*|form|json)=)(.+)$/.exec(word)?.[1];
        if (/^(-T|--upload-file)/.test(word) || /^-[A-Za-z]*T$/.test(word)) return true;
        const value = glued ?? (/^(-[A-Za-z]*[dF]|--data[\w-]*|--form|--json)$/.test(option) && !option.endsWith("-string") && option !== "--data-raw" ? word : undefined);
        return value !== undefined && /^@|^[\w[\].-]+=[@<]|^[\w.-]+@/.test(value) && !(option.startsWith("--data") && !value.startsWith("@") && !option.endsWith("urlencode"));
      });
  if (!sends) return undefined;
  const hosts = [...operands.filter((word) => /^[a-z]+:\/\//i.test(word) || LOCAL_HOST.test(word)), ...optionValues(args, "--url")];
  return hosts.length > 0 && hosts.every((host) => LOCAL_HOST.test(host)) ? undefined : SENDS;
}

const PRINTS_A_FILE = /\$\(\s*(cat\s|<)|`\s*cat\s/;

/** `curl -d "$(cat file)"` sends the file as `-d @file` does. Read before substitutions are folded away. */
function substitutedSendRisks(command: string): Risk[] {
  if (!/\b(curl|wget)\b/.test(command) || !PRINTS_A_FILE.test(command)) return [];
  const sends = readSimpleCommands(withoutHeredocs(command)).some(({ words, expanded }) => {
    if (base(words[0]) !== "curl" && base(words[0]) !== "wget") return false;
    const body = words.some((word, i) => {
      if (expanded[i] !== true || !PRINTS_A_FILE.test(word)) return false;
      return /^(-[A-Za-z]*[dF]|--data[\w-]*|--form[\w-]*|--json|--post-data|--body-data)$/.test(words[i - 1] ?? "") || /^(-[dF]|--(data[\w-]*|form|json|post-data|body-data)=)/.test(word);
    });
    const hosts = words.filter((word) => /^[a-z]+:\/\//i.test(word) || LOCAL_HOST.test(word));
    return body && !(hosts.length > 0 && hosts.every((host) => LOCAL_HOST.test(host)));
  });
  return sends ? [SENDS] : [];
}

const SQL_FILE: Risk = { kind: "unreadable", reason: "runs an SQL file keryx has not read" };

/** `psql -f file` and `psql < file`: the statements are in a file keryx has not read. */
function sqlFileRisk(words: readonly string[], input: Input): Risk | undefined {
  if (base(words[0]) !== "psql") return undefined;
  const named = words.slice(1).some((word) => /^(-[qAtXaebxw1]*f|--file(=|$))/.test(word));
  return named || (input.file !== undefined && !HARMLESS_TARGET.test(input.file)) ? SQL_FILE : undefined;
}

/** Quoted text and comments, where a pipe is only words; an unclosed quote takes the rest, in one pass. */
const QUOTED_OR_COMMENT = /\\[\s\S]|(?<!\S)#[^\n]*|"(?:\\[\s\S]|[^"\\])*(?:"|$)|'[^']*(?:'|$)/g;

/** `cat file | psql` is the same. Bounded: a long line stays fast. */
const pipesFileToPsql = (text: string): boolean =>
  /\bcat[ \t]{1,20}[^|;&<\n]{1,1000}\|\s{0,20}(?:(?:docker|docker-compose|kubectl)[ \t][^|;&\n]{0,400}[ \t])?psql\b/.test(withoutHeredocs(text).replace(QUOTED_OR_COMMENT, "_"));

/** An unquoted heredoc puts `${GITHUB_TOKEN}` itself into its text. */
function heredocSecret(raw: string, line: Line): boolean {
  return heredocsOf(raw, line.bodies).some(({ body, quoted }) => !quoted && [...body.matchAll(/(?<!\\)\$\{?([A-Za-z_]\w*)/g)].some((match) => isSecretVariable(match[1]!)));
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
    case "perl":
      // The script is the first operand; whatever the option's spelling, a file that decides what runs is seen among the rest.
      return args.some((word) => /^(-[A-Za-z]*i|--in-place)/.test(word)) ? write(operands.filter((word) => /^[\w./~@+-]+$/.test(word)), true) : undefined;
    case "sort":
      return write(optionValues(args, "-o", "--output"), false);
    case "curl":
    case "wget":
      return write(fetchedInto(words), false);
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
    case "docker-compose":
    case "podman-compose":
      // `compose down` only undoes `up`; with its volumes or images it loses what they hold.
      if (operands.some((word) => /^(rm|rmi|prune)$/.test(word)) || (operands.includes("down") && (short(args, "v") || has(args, "--volumes", "--rmi")))) return { kind: "delete", reason: "deletes containers, images or volumes" };
      return undefined;
    default:
      return undefined;
  }
}

// ---- code on the command line ----------------------------------------------------------------------------------------

const isInterpreter = (name: string): boolean => INTERPRETERS.has(name) || /^python[\d.]*$/.test(name) || ["osascript", "tsx", "ts-node"].includes(name);
const runsLines = (name: string): boolean => SHELLS.has(name) || name === "source" || name === ".";
const FROM_NETWORK: Risk = { kind: "unreadable", reason: "runs code from the network, which keryx cannot read" };

/** The risks of `text` run by `runner`: a shell reads it as commands, an interpreter as code. */
function textRisks(runner: string, text: string, folders: readonly string[], line: Line, depth: number): Risk[] {
  if (depth >= SCRIPT_DEPTH_MAX) return [{ kind: "unreadable", reason: UNREADABLE }];
  if (runsLines(runner)) return commandRisks(text, folders, line, depth + 1);
  const risk = inlineCodeRisk(runner === "ts-node" ? "node" : runner, withoutLocalDeletes(text));
  return risk === undefined ? [] : [risk];
}

function codeRisk(words: readonly string[], folders: readonly string[], line: Line, depth: number, input: Input): Risk | undefined {
  const name = base(words[0]);
  if (/^(g|m)?awk$/.test(name)) return words.some((word) => /system\s*\(|\|\s*"|\|\s*getline|>\s*"/.test(word)) ? { kind: "unreadable", reason: "runs code written on the command line that starts programs or writes files" } : undefined;
  const interpreter = isInterpreter(name);
  const args = words.slice(1);
  if ((runsLines(name) || interpreter) && words.some((word) => word.startsWith("<("))) return { kind: "unreadable", reason: "runs the output of another command, which keryx cannot read" };
  if (!interpreter && !runsLines(name)) return words[0]!.includes("/") ? writtenRisk(words[0]!, "", folders, line, depth) : undefined;
  const code = inlineCodeOf(words);
  if (code !== undefined) {
    return first(textRisks(name, code, folders, line, depth));
  }
  if (name === "osascript" && args.length > 0) return { kind: "unreadable", reason: "runs a script that controls other apps" };
  const at = args.findIndex((word) => !word.startsWith("-"));
  const options = at < 0 ? args : args.slice(0, at);
  if (options.length > 0 && options.every((word) => ONLY_SAYS.has(word))) return undefined;
  // Nothing named to run: it reads its code from a pipe, a heredoc or a file.
  const reads = SHELLS.has(name) ? at < 0 || options.some((word) => /^-[a-z]*s/.test(word)) : name === "bun" || name === "deno" ? args.slice(args[at] === "run" ? at + 1 : 0).find((word) => word === "-" || !word.startsWith("-")) === "-" : at < 0 || options.includes("-");
  if (reads) {
    if (input.texts.length > 0) return first(input.texts.flatMap((text) => textRisks(name, text, folders, line, depth)));
    if (input.file !== undefined) return writtenRisk(input.file, name, folders, line, depth);
    return { kind: "unreadable", reason: "runs text piped into an interpreter, which keryx cannot read" };
  }
  const operands = args.filter((word) => !word.startsWith("-"));
  const file = (name === "bun" || name === "deno") && operands[0] === "run" ? operands[1] : operands[0];
  return file === undefined ? undefined : writtenRisk(file, name, folders, line, depth);
}

/** Running `file`: from the network, or with the text this same line put into it. `runner` "": the file itself, which its first line may name. */
function writtenRisk(file: string, runner: string, folders: readonly string[], line: Line, depth: number): Risk | undefined {
  if (/^https?:\/\//i.test(file)) return FROM_NETWORK;
  const target = literal(file);
  if (target === undefined) return undefined;
  for (const folder of folders) {
    const place = path.resolve(folder, target);
    if (!line.written.has(place)) continue;
    const text = line.written.get(place);
    if (text === undefined) return FROM_NETWORK;
    const named = /^#!.*?\b(python[\d.]*|node|bun|deno|tsx|ruby|perl|php)\b/.exec(text)?.[1];
    return first(textRisks(runner === "" ? (named ?? "sh") : runner, text, folders, line, depth));
  }
  return undefined;
}

/** Notes in `line.written` what simple command `read` puts into files. */
function noteWritten(read: SimpleCommandRead, folders: readonly string[], line: Line, fetched: boolean): void {
  const name = base(read.words[0]);
  const texts = heredocsOf(read.raw, line.bodies).map(({ body }) => body);
  const put = (file: string, text: string | undefined): void => {
    const target = literal(file);
    if (target !== undefined && !HARMLESS_TARGET.test(target)) for (const folder of folders) line.written.set(path.resolve(folder, target), text);
  };
  for (const file of fetchedInto(read.words)) put(file, undefined);
  const outputs = redirectionsOf(read.raw).filter(({ operator }) => operator.includes(">")).map(({ target }) => target);
  if (name === "tee") outputs.push(...operandsOf(read.words));
  if (outputs.length === 0) return;
  const said = name === "echo" || name === "printf" ? [read.words.slice(1).filter((word) => word !== "-e" && word !== "-n").join(" ").replace(/\\n/g, "\n")] : texts;
  const hidden = (name === "tee" && fetched) || name === "curl" || name === "wget" || ((name === "base64" || name === "openssl" || name === "xxd") && read.words.some((word) => /^(-d|-D|--decode|-r)$/.test(word)));
  if (hidden || said.length > 0) for (const file of outputs) put(file, hidden ? undefined : said.join("\n"));
}

/** Commands whose words are only shown, tested or set: what the shell fills in there changes nothing. */
const SAYS: ReadonlySet<string> = new Set(["echo", "printf", "test", "[", "[[", "true", "false", ":", "export", "local", "set", "unset", "read", "return", "exit", "seq", "sleep", "date", "for", "case", "select", "in", "if", "then", "do", "done", "fi", "esac", "else", "while", "until", "basename", "dirname", "wait", "shift", "wc", "tr"]);
const GIT_SAYS: ReadonlySet<string> = new Set(["log", "diff", "show", "status", "rev-parse", "rev-list", "merge-base", "blame", "ls-files", "shortlog", "describe", "name-rev", "commit", "add", "fetch", "switch", "grep", "cherry", "range-diff"]);
/** Variables whose value says where or how the shell is, never what to run. */
const PLAIN_VARIABLES = /\$(\{(HOME|PWD|OLDPWD|USER|TMPDIR|SHELL|LANG)\}|(HOME|PWD|OLDPWD|USER|TMPDIR|SHELL|LANG)(?!\w)|[?#!$]|_(?!\w))/g;

/** An assignment in front of a command that decides which program runs. */
const RUN_ASSIGNMENT = /^(PATH|LD_PRELOAD|LD_LIBRARY_PATH|DYLD_\w+|BASH_ENV|ENV|PROMPT_COMMAND|EDITOR|VISUAL|PAGER|GIT_(?:SSH|SSH_COMMAND|EDITOR|SEQUENCE_EDITOR|PAGER|EXTERNAL_DIFF|ASKPASS|PROXY_COMMAND|EXEC_PATH|TEMPLATE_DIR|CONFIG\w*)|PYTHONSTARTUP|PERL5OPT|RUBYOPT)\+?=(?!(?:cat|true|less|more|:)?$)|^NODE_OPTIONS=.*(?:^|[\s=])(?:-r|--require|--import|--loader|--experimental-loader)\b/;

// ---- package scripts -------------------------------------------------------------------------------------------------

/** The project's own ordinary work: its script may clean up after itself. */
const ROUTINE_SCRIPT = /^(pre|post)?(build|test|lint|typecheck|type-check|tsc|check|format|fmt|compile|bundle|coverage|e2e|unit)(?![a-z])/i;
/** What a routine script's body is not asked about. */
const ROUTINE_MAY: ReadonlySet<RiskKind> = new Set<RiskKind>(["delete", "overwrite", "unreadable", "outside", "runs"]);
const SCRIPT_DEPTH_MAX = 4;

function packageRisk(words: readonly string[], folders: readonly string[], context: Line, depth: number): Risk | undefined {
  const call = managerCallOf(words);
  // `bun -e '<code>'` runs no script.
  if (call === undefined || inlineCodeOf(words) !== undefined) return undefined;
  const { name, plain } = call;
  const named = [...folders, ...call.folders.flatMap((value) => folders.map((folder) => path.resolve(folder, value)))];
  const [verb, second] = plain;
  if (verb === undefined || /^(install|i|ci|x|exec|dlx)$/.test(verb)) return undefined;
  const runs = verb === "run" || verb === "run-script";
  const script = runs ? second : verb;
  if (script === undefined || (name === "bun" && verb === "test")) return undefined;
  if (script.includes(READ_OUTPUT)) return { kind: "unreadable", reason: "runs a package script keryx cannot name" };
  const places = call.workspaces === undefined ? named : workspacesOf(call, named);
  const bodies = places.flatMap((place) => {
    const scripts = (context.scripts ?? scriptsOnDisk)(place);
    return [`pre${script}`, script, `post${script}`].flatMap((hook) => (Object.hasOwn(scripts, hook) && typeof scripts[hook] === "string" ? [scripts[hook]] : []));
  });
  // With no script of that name, yarn, pnpm and bun run the package's own command: `yarn rimraf dist`.
  if (bodies.length === 0 && name !== "npm" && depth < SCRIPT_DEPTH_MAX && dependencyRisk(words) === undefined) {
    const own = wordsRisk(call.rest.slice(runs ? call.rest.indexOf(script) : 0), places, context, depth + 1);
    if (own !== undefined) return own;
  }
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
  if (!byXargs && !CARRIERS.has(base(words[0]))) return [];
  return words.slice(1).map((_word, i) => words.slice(i + 1));
}

/** Commands worth looking for inside another's arguments: a word there is an argument far more often than a command. */
const CARRIED_HEADS = (word: string | undefined): boolean =>
  DELETERS.has(base(word)) || SHELLS.has(base(word)) || isSqlClient(word) || ["git", "mv", "truncate", "npm", "bun", "pnpm", "yarn", "npx", "redis-cli", "mongosh", "dropdb", "prisma"].includes(base(word));

/** What `find -exec` and `xargs` run, once for each file: the files are not on the line. */
function perFileRisk(words: readonly string[], folders: readonly string[], line: Line, depth: number): Risk | undefined {
  const name = base(words[0]);
  if ((name === "cp" || name === "mv" || name === "install") && !has(words, "-n", "--no-clobber")) return { kind: "overwrite", reason: "can overwrite files keryx cannot name" };
  // `xargs curl -X DELETE http://localhost/a` adds URLs that are not on the line; with `{}` it only fills the word in.
  if (deletesOverHttp(words) && !words.some((word) => word.includes("{}"))) return DELETE_REQUEST;
  return wordsRisk(words, folders, line, depth);
}

const NO_INPUT: Input = { texts: [] };

function wordsRisk(words: readonly string[], folders: readonly string[], line: Line, depth: number, input: Input = NO_INPUT): Risk | undefined {
  if (words.length === 0) return undefined;
  if (startsAgent(words)) return { kind: "agent", reason: "starts another agent" };
  const ran = runnerOf(words);
  if (ran !== undefined) {
    if (depth >= SCRIPT_DEPTH_MAX) return { kind: "unreadable", reason: UNREADABLE };
    if ("line" in ran) return first(commandRisks(ran.line, folders, line, depth + 1));
    const credentials = credentialUse(ran.words);
    return first([credentials === undefined ? undefined : { kind: "credentials", reason: credentials }, wordsRisk(ran.words, folders, line, depth + 1, input)]);
  }
  const keryx = keryxArgs(words);
  const database = databaseRisk(words) ?? (isSqlClient(words[0]) && input.texts.some(losesData) ? "deletes data from a database" : undefined);
  const dependencies = dependencyRisk(words);
  return first([
    keryx === undefined ? undefined : keryxRisk(keryx),
    base(words[0]) === "git" ? gitRisk(words, folders) : undefined,
    publishRisk(words),
    fileRisk(words, folders, line),
    sendRisk(words, input),
    sqlFileRisk(words, input),
    database === undefined ? undefined : { kind: "delete", reason: database },
    dependencies === undefined ? undefined : { kind: "runs", reason: dependencies },
    codeRisk(words, folders, line, depth, input),
    packageRisk(words, folders, line, depth),
  ]);
}

/** What simple command `read` reads as its input: heredocs, a here-string, a file. */
function inputOf(read: SimpleCommandRead, line: Line): Input {
  const texts = heredocsOf(read.raw, line.bodies).map(({ body }) => body);
  read.words.forEach((word, i) => {
    if (word.startsWith("<<<")) texts.push(word.length > 3 ? word.slice(3) : (read.words[i + 1] ?? ""));
  });
  const file = redirectionsOf(read.raw).find(({ operator }) => operator === "<")?.target;
  return { texts, ...(file === undefined ? {} : { file }) };
}

/** The command line `env -S 'cmd args'` splits and runs. */
function splitByEnv(rawWords: readonly string[]): string | undefined {
  const at = rawWords.findIndex((word) => base(word) === "env");
  if (at < 0) return undefined;
  const option = rawWords.findIndex((word, i) => i > at && /^(-[A-Za-z]*S|--split-string(=|$))/.test(word));
  if (option < 0 || rawWords.slice(at + 1, option).some((word) => !word.startsWith("-") && !word.includes("="))) return undefined;
  return [rawWords[option]!.replace(/^(-[A-Za-z]*S|--split-string=?)/, ""), ...rawWords.slice(option + 1)].join(" ");
}

/** The command line `exec -l -c 'cmd args'` is given as one word. */
function splitByExec(rawWords: readonly string[]): string | undefined {
  if (base(rawWords[0]) !== "exec") return undefined;
  const at = rawWords.findIndex((word, i) => i > 0 && !word.startsWith("-"));
  return at > 1 && rawWords.slice(1, at).every((word) => /^-[cl]+$/.test(word)) && /\s/.test(rawWords[at]!) ? rawWords.slice(at).join(" ") : undefined;
}

function simpleRisks(read: SimpleCommandRead, folders: readonly string[], line: Line, depth: number): Risk[] {
  const { words, rawWords, raw } = read;
  const found: (Risk | undefined)[] = [];
  const split = splitByEnv(rawWords) ?? splitByExec(rawWords);
  const credentials = split === undefined ? credentialUse(words, rawWords) : undefined;
  if (credentials !== undefined || expandsSecret(raw)) found.push({ kind: "credentials", reason: credentials ?? "uses a variable that holds a secret" });
  if (heredocSecret(raw, line)) found.push({ kind: "credentials", reason: "uses a variable that holds a secret" });
  for (const { operator, target } of redirectionsOf(raw)) {
    if (operator.startsWith("<<")) continue;
    if (wordNamesCredential(target)) found.push({ kind: "credentials", reason: "touches credentials" });
    else if (operator !== "<" && operator !== "<&") found.push(writeRisk(target, folders, line, operator.includes(">>")));
  }
  // `command -v mail` only says where the program is.
  if (rawWords[0] === "command" && /^-[vV]$/.test(rawWords[1] ?? "")) return found.filter((risk) => risk !== undefined);
  if (rawWords.length > 1 && RUN_ASSIGNMENT.test(rawWords[0] ?? "")) found.push({ kind: "unreadable", reason: "changes which program a command runs" });
  const inner = read.inner ?? split;
  if (inner !== undefined) {
    if (depth >= SCRIPT_DEPTH_MAX) found.push({ kind: "unreadable", reason: UNREADABLE });
    else found.push(...commandRisks(inner, folders, line, depth + 1));
    return found.filter((risk) => risk !== undefined);
  }
  const head = words[0];
  if (head === undefined) return found.filter((risk) => risk !== undefined);
  const input = inputOf(read, line);
  const opaque = (word: string, i: number): boolean => read.expanded[i] === true && /[$`]/.test(word.replace(PLAIN_VARIABLES, ""));
  if (opaque(head, 0) || head.includes(READ_OUTPUT)) found.push({ kind: "unreadable", reason: UNREADABLE });
  else {
    const name = base(head).replace(/^[({]+/, "");
    const says = SAYS.has(name) || name.endsWith(")") || (name === "git" && GIT_SAYS.has(gitCallOf(words).sub ?? ""));
    if (!says && words.some((word, i) => i > 0 && opaque(word, i))) found.push({ kind: "unreadable", reason: "holds something the shell fills in, so keryx cannot read what it does" });
    const plain = [head.replace(/^[({]+/, ""), ...words.slice(1)];
    found.push(rawWords.some((word) => base(word) === "xargs") ? perFileRisk(plain, folders, line, depth) : wordsRisk(plain, folders, line, depth, input));
  }
  if (["find", "fd"].includes(base(head))) {
    words.forEach((word, i) => {
      if (!/^(-exec|-execdir|-ok|-okdir|-x|-X|--exec|--exec-batch)$/.test(word)) return;
      const rest = words.slice(i + 1);
      const end = rest.findIndex((one) => one === ";" || one === "\\;" || one === "+");
      const body = end < 0 ? rest : rest.slice(0, end);
      found.push(...(SHELLS.has(base(body[0])) ? shellBodyRisks(body, folders, line, depth) : [perFileRisk(body, folders, line, depth)]));
    });
    return found.filter((risk) => risk !== undefined);
  }
  for (const rest of carried(words, rawWords)) {
    if (rest.length === 1 && /\s/.test(rest[0]!) && depth < SCRIPT_DEPTH_MAX) found.push(...commandRisks(rest[0]!, folders, line, depth + 1));
    if (!CARRIED_HEADS(rest[0]) && !(rest[0] !== undefined && startsAgent(rest))) continue;
    if (SHELLS.has(base(rest[0]))) found.push(...shellBodyRisks(rest, folders, line, depth));
    else found.push(wordsRisk(rest, folders, line, depth, input));
  }
  return found.filter((risk) => risk !== undefined);
}

/** The risks of `sh -c '<body>'` found inside another command's words. */
function shellBodyRisks(words: readonly string[], folders: readonly string[], line: Line, depth: number): Risk[] {
  const at = words.findIndex((word) => /^-[a-z]*c$/.test(word));
  return at > 0 && depth < SCRIPT_DEPTH_MAX ? commandRisks(words[at + 1] ?? "", folders, line, depth + 1) : [];
}

function commandRisks(command: string, from: readonly string[], line: Line, depth: number): Risk[] {
  const { variants, inner } = readLine(command, line.bodies);
  const found = [...substitutedSendRisks(command), ...variants.flatMap((variant) => variantRisks(variant, from, line, depth))];
  if (inner.length > 0 && depth >= SCRIPT_DEPTH_MAX) return [...found, { kind: "unreadable", reason: UNREADABLE }];
  return [...found, ...inner.flatMap((one) => commandRisks(one, from, line, depth + 1))];
}

/** The risks of one command line whose heredocs, plain substitutions and own variables are already filled in. */
function variantRisks(text: string, from: readonly string[], line: Line, depth: number): Risk[] {
  const found: Risk[] = [];
  if (isDestructiveCommand(text)) found.push({ kind: "destroys", reason: "is a command keryx rates destructive" });
  if (isPublishCommand(text)) found.push({ kind: "publish", reason: "pushes, publishes or releases something" });
  if (commandTouchesAgentCredentials(text)) found.push({ kind: "credentials", reason: "touches keryx's own permissions or credentials" });
  if (commandTouchesOwnerFiles(withoutPlainReads(text), from[0] ?? line.root)) found.push({ kind: "decision", reason: "changes keryx's own settings or rights" });
  if (touchesHumanConfirmation(text)) found.push({ kind: "decision", reason: "takes a decision only you take" });
  if (hcAgentLaunchesOf(text).length > 0) found.push({ kind: "agent", reason: "starts another agent" });
  const folders = [...from];
  const reads = readSimpleCommands(text);
  const fetched = /\b(curl|wget)\b[^;&\n]*\|\s*(sudo\s+)?tee\b/.test(text);
  for (const read of reads) {
    noteWritten(read, folders, line, fetched);
    found.push(...simpleRisks(read, folders, line, depth));
    const name = base(read.words[0]).replace(/^[({]+/, "");
    const target = name === "cd" || name === "pushd" || (name === "git" && read.words[1] === "-C") ? read.words.slice(1).find((word) => !word.startsWith("-")) : undefined;
    const place = target === undefined ? undefined : literal(target);
    // Which folder a later command runs in depends on what came true before it: every one named counts.
    if (place !== undefined && folders.length < 32) for (const folder of [...folders]) if (!folders.includes(path.resolve(folder, place))) folders.push(path.resolve(folder, place));
  }
  // What one command of a pipe hands to the next: SQL to a database client, anything to a network one.
  const said = reads.flatMap((read) => (["echo", "printf"].includes(base(read.words[0])) ? [read.words.slice(1).join(" ")] : base(read.words[0]) === "cat" ? inputOf(read, line).texts : []));
  if (reads.some(({ words }) => words.some(isSqlClient)) && said.some(losesData)) found.push({ kind: "delete", reason: "deletes data from a database" });
  if (pipesFileToPsql(text)) found.push(SQL_FILE);
  const listened = /\|\s*(nc|ncat|netcat)\s/.test(text) ? reads.filter(({ words }) => /^(nc|ncat|netcat)$/.test(base(words[0]))) : [];
  for (const { words } of listened) found.push(...[sendRisk(words, { texts: [], file: "-" })].filter((risk) => risk !== undefined));
  return found;
}

/** Why shell command `command` asks the owner in every mode, as a verb phrase ("deletes files"), or undefined. */
export function commandOwnerRisk(command: string, context: OwnerRiskContext): string | undefined {
  return worst(commandLineRisks(command, context))?.reason;
}

function commandLineRisks(command: string, context: OwnerRiskContext): Risk[] {
  return command.trim().length === 0 ? [] : commandRisks(command, [context.cwd ?? context.root], { ...context, bodies: new Map(), written: new Map() }, 0);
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
  /** What kind of call it is: `edit` writes files or records ({@link writesFiles}), `read` and `search` only read, `execute` runs something. */
  readonly kind: string;
  readonly input: unknown;
}

/** keryx's own tools of kind `edit` that keep records of its own (an errand, a preference, a slate note, a workspace card), and write no project file. */
const RECORD_TOOLS: ReadonlySet<string> = new Set([
  "errand_start", "errand_note", "errand_finish", "preference_save", "preference_remove", "slate_write_seed", "slate_note", "workspace_create", "workspace_propose",
  "flow_draft",
]);

/** Whether `call` writes files: `apply_patch`, or an edit a child agent asks for under a name of its own. */
export function writesFiles(call: Pick<JudgedCall, "tool" | "kind">): boolean {
  return call.tool === "apply_patch" || (call.kind === "edit" && !RECORD_TOOLS.has(call.tool));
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
    if (writesFiles(call)) {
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
  const kinds = new Set<RiskKind>(callRisks(call, context).map(({ kind }) => (kind === "push" || kind === "sends" ? "publish" : kind)));
  if (namesCredential(argumentsOf(call.input), 0)) kinds.add("credentials");
  return (["credentials", "destroys", "publish", "agent", "decision", "unreadable"] as const).find((kind) => kinds.has(kind));
}

/** Whether an argument, of any tool, is the path of a credential file. Prose is not read for one. */
function namesCredential(value: unknown, depth: number): boolean {
  if (typeof value === "string") return value.length <= 1_000 && !/\s/.test(value.trim()) && isCredentialPath(value);
  if (typeof value !== "object" || value === null || depth > 4) return false;
  return Object.values(value).some((inner) => namesCredential(inner, depth + 1));
}
