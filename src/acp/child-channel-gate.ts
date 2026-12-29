// The gate of the external child channel (keryx-external-child-channel
// specification §2.4, D-07, D-08, D-17; phase P3, lane 3A).
//
// A `gated` child's adapter hands every permission request of the vendor CLI
// here and waits. The request is normalized by the adapter into a
// `ChildPermissionRequest` (what the vendor said it wants to do: a command, the
// paths it touches, where it runs); this module decides it:
//
//   1. The floors, in every permission mode and without a prompt:
//        - a publish command (`isPublishCommand`: git push, gh release, gh pr
//          merge, npm/bun publish) is denied (D-08, AC18);
//        - a request to write git history (commit, amend, merge, rebase, reset,
//          stash, tag, cherry-pick, revert, am, pull, create/switch/delete a
//          branch, a worktree, update-ref…) is denied (D-17, AC39);
//        - a request for a path outside the child's worktree, or a command that
//          runs outside it, is denied (AC18);
//        - a network request (a fetch or a web search tool) is denied, as the
//          parent's own network-risk tools are (`agent.ts`).
//   2. Everything else is classified into a real risk class and decided by
//      `resolveApprovalDecision` with the session's current permission mode,
//      as a command of the parent would be (AC17). Its own hard floors
//      (credentials, the human-confirmation family, `hc run`) apply unchanged.
//   3. A decision that needs a human is sent to the client as
//      `session/request_permission`, titled with the child's name, with
//      `rawInput = { child, agent, request }` (§7.2). No answer within
//      `approvalTimeoutMs` is a denial; so is a client that cannot be asked, a
//      withdrawn request (the child was stopped) and anything but an explicit
//      `allow_once`.
//
// What the vendor says it will do is self-reported. The command parser below is
// the shell-word analysis of `src/lib/shell-syntax.ts`, not a shell: it reads
// through `sh -c`, `eval` and the usual wrappers (`env`, `sudo`, `nohup`,
// `timeout`, `xargs`…) and every simple command of a chain, and it errs towards
// denial (an unreadable git subcommand is a history write; a path-shaped word
// outside the worktree is outside). A false denial costs the child one refused
// call it is told about; a false allow would cost the floor.

import path from "node:path";
import { resolveApprovalDecision, type ApprovalGateDecision, type GatedToolRisk, type PermissionMode } from "../commands/permission-mode";
import { confineToRoot } from "../harness/tool/builtin/interactive-tools";
import { commandTouchesAgentCredentials, hcAgentLaunchesOf, isDestructiveCommand, isPublishCommand, touchesAgentCredentials, touchesHumanConfirmation } from "../lib/command-risk";
import { losesWork } from "../lib/work-loss";
import { commandTouchesOwnerFiles, pathsTouchOwnerFiles } from "../lib/owner-files";
import { withoutPlainReads } from "../assistant/shell-answerable";
import type { JudgedCall } from "../assistant/owner-risk";
import type { WorkOrigin } from "../harness/tool/builtin/work-origin";
import { splitWords, stripAssignments, structuralCommands, withoutRedirections } from "../lib/shell-syntax";
import { ACP_PERMISSION_OPTION_IDS, approvalFromPermissionResponse, startedFromReason } from "./permission";
import type { AcpPermissionOption, AcpRequestPermissionRequest, AcpRequestPermissionResponse, AcpToolKind } from "./protocol";

// ---------------------------------------------------------------------------
// The request, the verdict and the ports
// ---------------------------------------------------------------------------

/** What kind of action a request is, as the adapter read it from the vendor's own description. */
export type ChildRequestKind = "execute" | "edit" | "read" | "fetch" | "other";

/** One file of an edit request, for a vendor that lists its changes. */
export interface ChildEditChange {
  readonly path: string;
  /** The vendor's word for it (`add`, `delete`, `update`). */
  readonly kind: string;
  /** The vendor's text of the change. */
  readonly diff?: string;
  readonly movedTo?: string;
}

/** One permission request of a child, normalized by its adapter. */
export interface ChildPermissionRequest {
  /** The vendor's own tool name (`Bash`, `Edit`, `commandExecution`, `fileChange`…), for the prompt and the record. */
  readonly tool: string;
  readonly kind: ChildRequestKind;
  /** The shell command, for an `execute` request. */
  readonly command?: string;
  /** Every path the request names (absolute, or relative to `cwd`). */
  readonly paths: readonly string[];
  /** What an `edit` request changes, when the vendor lists it (codex). */
  readonly changes?: readonly ChildEditChange[];
  /** Where the command runs, when the vendor says (codex); the worktree otherwise. */
  readonly cwd?: string;
  /** The vendor's input as it came, shown to the human as `rawInput.request`. */
  readonly input: unknown;
}

/** Who decided a request. */
export type ChildVerdictSource = "floor" | "policy" | "human" | "timeout" | "unanswerable" | "withdrawn";

/** The gate's answer to one request. `message` goes back to the vendor CLI with a denial. */
export interface ChildGateVerdict {
  readonly allow: boolean;
  readonly by: ChildVerdictSource;
  readonly message: string;
}

/** What the channel tells the gate about the child that asks (bound by the channel per turn). */
export interface ChildGateContext {
  readonly name: string;
  readonly runId: string;
  readonly agent: string;
  /** The child's worktree: every path must stay under it. */
  readonly worktree: string;
  /** The session's permission mode, read when the request arrives (§2.4); `ask` in a turn whose origin always asks. */
  readonly mode: PermissionMode;
  /** Where the child's running turn began: how the question is asked follows it. Absent: the session's own app. */
  readonly origin?: WorkOrigin;
  /** How long a question waits: `externalAgents.managed.approvalTimeoutMs`, or the wait a remote turn's own questions have. */
  readonly approvalTimeoutMs: number;
  /** Aborted when the child is stopped or the session released: a pending question is withdrawn. */
  readonly signal: AbortSignal;
  /** Called with `true` when a human is asked and `false` when the question is settled (the `approval` state, §2.3). */
  readonly onHumanWait?: (waiting: boolean) => void;
}

/** The channel's seam (`ChildChannelDeps.permissions`): decides one request of one child. */
export interface ChildPermissionGate {
  decide(request: ChildPermissionRequest, context: ChildGateContext): Promise<ChildGateVerdict>;
}

/** What one question to a human is about. */
export interface ChildAsked {
  readonly request: ChildPermissionRequest;
  readonly classification: ChildRequestClassification;
  readonly context: ChildGateContext;
}

/** How the gate reaches the client: the server's `session/request_permission` and its withdrawal. */
export interface ChildGateClientPort {
  readonly sessionId: string;
  /**
   * Sends one request; `onSent` gets its id. `undefined` = the client could not be asked; `"expired"` = a port that keeps
   * the time itself ({@link keepsTime}) got no answer in it.
   */
  ask(request: AcpRequestPermissionRequest, onSent: (requestId: string) => void, asked: ChildAsked): Promise<AcpRequestPermissionResponse | "expired" | undefined>;
  /** What `call` risks, for a turn the owner asked the assistant for (`assistant/owner-risk.ts`); `folder` is the worktree. */
  ownerRisk?(call: JudgedCall, folder: string, cwd?: string): string | undefined;
  /** The port ends this question itself, after `approvalTimeoutMs` and when `signal` aborts, everywhere it was shown. */
  keepsTime?(context: ChildGateContext): boolean;
  /** Withdraws a request still open on the client. */
  withdraw(requestId: string, reason: string): void;
}

// ---------------------------------------------------------------------------
// Command analysis
// ---------------------------------------------------------------------------

/** Command words that run the rest of their words as another command. */
const WRAPPERS: ReadonlySet<string> = new Set([
  "env", "sudo", "doas", "nice", "nohup", "command", "exec", "time", "timeout", "stdbuf", "ionice", "setsid", "chrt", "caffeinate", "xargs", "builtin", "gtimeout",
]);
/** Wrapper flags that consume the next word. */
const WRAPPER_VALUE_FLAGS: ReadonlySet<string> = new Set(["-u", "-g", "-n", "-C", "-p", "-U", "-h", "--unset", "--user", "--group", "--chdir", "-s", "-k", "-o", "-e", "-i0", "-I", "-L", "-P"]);
/** Shells whose `-c '<script>'` is another command line. */
const SHELLS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "busybox"]);
const MAX_NESTING = 6;

function baseName(word: string | undefined): string {
  return ((word ?? "").split("/").pop() ?? "").toLowerCase();
}

/** One simple command as words, with what was peeled off it. */
interface SimpleCommand {
  /** The real command's words (wrappers and assignments removed). */
  readonly words: readonly string[];
  /** Every word of the segment as written, redirection targets included (for the path check). */
  readonly raw: readonly string[];
}

/**
 * Every simple command a command line runs, through chains, groups,
 * substitutions, `sh -c '…'`, `eval` and wrappers. Pure.
 */
export function simpleCommandsOf(command: string, nesting = 0): SimpleCommand[] {
  if (nesting > MAX_NESTING || command.trim().length === 0) return [];
  const out: SimpleCommand[] = [];
  for (const piece of structuralCommands(command)) {
    const raw = splitWords(piece);
    let words = stripAssignments(splitWords(withoutRedirections(piece)));
    for (let guard = 0; guard < 16 && words.length > 0; guard += 1) {
      const cmd = baseName(words[0]);
      if (SHELLS.has(cmd)) {
        const at = words.findIndex((w, i) => i > 0 && /^-[a-z]*c[a-z]*$/i.test(w));
        const script = at > 0 ? words[at + 1] : undefined;
        if (script !== undefined) {
          out.push({ words: words.slice(0, at), raw: [] });
          out.push(...simpleCommandsOf(script, nesting + 1));
          words = [];
        }
        break;
      }
      if (cmd === "eval") {
        out.push(...simpleCommandsOf(words.slice(1).join(" "), nesting + 1));
        words = [];
        break;
      }
      if (!WRAPPERS.has(cmd)) break;
      let i = 1;
      while (i < words.length) {
        const w = words[i]!;
        if (w === "--") {
          i += 1;
          break;
        }
        if (w.startsWith("-")) {
          i += WRAPPER_VALUE_FLAGS.has(w) ? 2 : 1;
          continue;
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) {
          i += 1;
          continue;
        }
        if ((cmd === "timeout" || cmd === "gtimeout" || cmd === "nice") && /^[0-9.]+[smhd]?$/.test(w)) {
          i += 1;
          continue;
        }
        break;
      }
      words = stripAssignments(words.slice(i));
    }
    if (words.length > 0) out.push({ words, raw });
  }
  return out;
}

/** git's own options that take a value before the subcommand. */
const GIT_VALUE_OPTIONS: ReadonlySet<string> = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--config-env", "--exec-path", "--attr-source"]);

/** Subcommands that always write history or refs (D-17, §2.4). */
const GIT_HISTORY_WRITERS: ReadonlySet<string> = new Set([
  "commit", "merge", "rebase", "reset", "cherry-pick", "revert", "am", "pull", "switch", "update-ref", "replace",
  "filter-branch", "filter-repo", "commit-tree", "fast-import",
]);

/** The words after the git subcommand that are not flags. */
function gitPositionals(args: readonly string[]): string[] {
  return args.filter((a) => !a.startsWith("-"));
}

/**
 * Why a git invocation writes history, or undefined when it does not (§2.4:
 * commit, amend, merge, rebase, reset, stash, tag, create or switch a branch or
 * a worktree). Reading git (`status`, `diff`, `log`, `show`, listing branches,
 * tags, stashes or worktrees) is not a history write.
 */
function gitHistoryWriteOf(words: readonly string[]): string | undefined {
  let i = 1;
  for (; i < words.length; i += 1) {
    const w = words[i]!;
    if (!w.startsWith("-")) break;
    const name = w.includes("=") ? w.slice(0, w.indexOf("=")) : w;
    if (name === "-c" || name === "--config-env") {
      const value = w.includes("=") && name !== "-c" ? w.slice(w.indexOf("=") + 1) : words[i + 1] ?? "";
      if (/^alias\./i.test(value)) return "git with an alias defined on its command line";
    }
    if (GIT_VALUE_OPTIONS.has(name) && !w.includes("=")) i += 1;
  }
  const sub = words[i];
  const args = words.slice(i + 1);
  if (sub === undefined) return undefined;
  if (/[$`]/.test(sub)) return "git with a subcommand the shell has yet to expand";
  const pos = gitPositionals(args);
  switch (sub) {
    case "stash":
      return pos.length === 0 || !["list", "show"].includes(pos[0]!) ? "git stash" : undefined;
    case "tag":
      return pos.length === 0 && args.every((a) => /^(-l|--list|-n\d*|--contains|--merged|--no-merged|--points-at|--sort=.*|--format=.*|--column.*|-v|--verify)$/.test(a)) ? undefined : "git tag";
    case "branch": {
      const listing = args.some((a) => ["-l", "--list", "-a", "--all", "-r", "--remotes", "--show-current", "--contains", "--merged", "--no-merged", "--points-at"].includes(a));
      const writes = args.some((a) => /^(-[dDmMcCfu]|--delete|--move|--copy|--force|--set-upstream-to.*|--unset-upstream|--edit-description|--track|--no-track)$/.test(a));
      if (writes) return "git branch (create, delete, move or copy a branch)";
      return pos.length === 0 || listing ? undefined : "git branch (create a branch)";
    }
    case "checkout": {
      // `git checkout -- <paths>` restores files; anything else may switch or create a branch.
      if (args.includes("--")) return args.some((a) => /^-[bB]$|^--orphan$/.test(a)) ? "git checkout (create a branch)" : undefined;
      return "git checkout (switch or create a branch)";
    }
    case "worktree":
      return pos[0] === "list" ? undefined : "git worktree";
    case "notes":
      return pos.length === 0 || ["list", "show"].includes(pos[0]!) ? undefined : "git notes";
    case "remote":
      return pos.length === 0 || ["show", "get-url"].includes(pos[0]!) ? undefined : "git remote (change a remote)";
    case "config": {
      // A config write can point `core.hooksPath` or an alias at code keryx's own turn commit would run.
      const writes = args.some((a) => /^(--add|--unset|--unset-all|--replace-all|--rename-section|--remove-section|-e|--edit)$/.test(a)) || ["set", "unset", "rename-section", "remove-section", "edit"].includes(pos[0] ?? "");
      const reads = ["get", "list"].includes(pos[0] ?? "") || args.some((a) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(a));
      return writes || (!reads && pos.length >= 2) ? "git config (change the repository's configuration)" : undefined;
    }
    case "symbolic-ref":
      return pos.length >= 2 || args.some((a) => a === "-d" || a === "--delete") ? "git symbolic-ref (move a ref)" : undefined;
    case "reflog":
      return ["expire", "delete"].includes(pos[0] ?? "") ? "git reflog (rewrite the reflog)" : undefined;
    default:
      return GIT_HISTORY_WRITERS.has(sub) ? `git ${sub}` : undefined;
  }
}

/** Why a command writes git history, or undefined (AC39). Pure. */
export function gitHistoryWrite(command: string): string | undefined {
  for (const { words } of simpleCommandsOf(command)) {
    if (baseName(words[0]) !== "git") continue;
    const why = gitHistoryWriteOf(words);
    if (why !== undefined) return why;
  }
  return undefined;
}

/** Shell-quote one word so a re-joined simple command parses back to the same words. */
function quoteWord(word: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(word) ? word : `'${word.replace(/'/g, `'\\''`)}'`;
}

/**
 * Whether a command publishes (D-08, AC18): `isPublishCommand` on the line as
 * written and on every simple command found through `sh -c`, `eval` and the
 * wrappers, which `isPublishCommand` itself does not open. Pure.
 */
export function childPublishes(command: string): boolean {
  if (isPublishCommand(command)) return true;
  return simpleCommandsOf(command).some(({ words }) => isPublishCommand(words.map(quoteWord).join(" ")));
}

/** Paths a command names: path-shaped words and redirection targets, never the command word itself. */
export function commandPaths(command: string): string[] {
  const out: string[] = [];
  for (const { words, raw } of simpleCommandsOf(command)) {
    const candidates = new Set<string>();
    const consider = (w: string): void => {
      const value = w.startsWith("-") && w.includes("=") ? w.slice(w.indexOf("=") + 1) : w;
      if (isPathShaped(value)) candidates.add(value);
    };
    for (const w of words.slice(1)) consider(w);
    // Redirection targets (`> /tmp/x`, `2>/x`): the raw words of the segment.
    for (let i = 0; i < raw.length; i += 1) {
      const w = raw[i]!;
      if (/^\d*(?:>>?|<|&>>?|>\|)$/.test(w)) {
        if (raw[i + 1] !== undefined) consider(raw[i + 1]!);
        continue;
      }
      const attached = /(?:>>?|<|>\|)([^<>|]+)$/.exec(w);
      if (attached !== null) consider(attached[1]!);
    }
    // `cd <dir>`: the directory the rest of the chain runs in.
    if (baseName(words[0]) === "cd" && words[1] !== undefined && !words[1].startsWith("-")) candidates.add(words[1]);
    out.push(...candidates);
  }
  return out;
}

/** Device files a command may name without leaving the worktree. */
const HARMLESS_DEVICES: ReadonlySet<string> = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/stdin", "/dev/tty", "/dev/zero", "/dev/random", "/dev/urandom"]);

function isPathShaped(word: string): boolean {
  if (word.length === 0 || /^[a-z][a-z0-9+.-]*:\/\//i.test(word)) return false;
  if (word.startsWith("/") || word.startsWith("~") || /^\$\{?HOME\}?(\/|$)/.test(word)) return true;
  return word === ".." || word.startsWith("../") || word.includes("/../") || word.endsWith("/..");
}

/** The paths among `paths` that resolve outside `worktree` (relative ones against `cwd`). Uses real paths. */
export function pathsOutside(worktree: string, paths: readonly string[], cwd: string = worktree): string[] {
  const outside: string[] = [];
  for (const p of paths) {
    if (HARMLESS_DEVICES.has(p)) continue;
    if (p.startsWith("~") || /^\$\{?HOME\}?(\/|$)/.test(p) || /[$`]/.test(p)) {
      outside.push(p);
      continue;
    }
    const absolute = path.isAbsolute(p) ? p : path.resolve(cwd, p);
    if (confineToRoot(worktree, absolute) === null) outside.push(p);
  }
  return outside;
}

// ---------------------------------------------------------------------------
// Classification and decision
// ---------------------------------------------------------------------------

/** keryx's reading of one child request. */
export interface ChildRequestClassification {
  /** A floor that denies the request in every mode, or undefined. */
  readonly floor?: string;
  readonly risk: GatedToolRisk;
  readonly destructive: boolean;
  readonly credentials: boolean;
  readonly sacReviewConfirmation: boolean;
  readonly hcAgentLaunch: boolean;
  /** What it risks, for work the owner asked the assistant for: asked in every mode (`ApprovalMeta.ownerRisk`). */
  /** The command loses work or releases something (`losesWork`): `trust` asks. */
  readonly losesWork?: boolean;
  readonly ownerRisk?: string;
  /** Why, in operator words, for the prompt and the record. */
  readonly reasons: readonly string[];
}

/** Classify one request against the child's worktree. Pure apart from the real-path lookups of the path check. */
export function classifyChildRequest(request: ChildPermissionRequest, worktree: string): ChildRequestClassification {
  const command = request.kind === "execute" ? (request.command ?? "") : "";
  const cwd = request.cwd ?? worktree;
  const base = { destructive: false, credentials: false, sacReviewConfirmation: false, hcAgentLaunch: false };
  const deny = (floor: string): ChildRequestClassification => ({ ...base, risk: "destructive", destructive: true, floor, reasons: [floor] });

  if (command.length > 0 && childPublishes(command)) return deny("a child never publishes (D-08): publishing is the parent's act, under the parent's gate");
  const history = command.length > 0 ? gitHistoryWrite(command) : undefined;
  if (history !== undefined) return deny(`a child never writes git history (D-17): ${history}; keryx commits the child's work after each turn`);
  if (request.cwd !== undefined && confineToRoot(worktree, path.resolve(worktree, request.cwd)) === null) {
    return deny(`the command runs outside the child's worktree (${request.cwd})`);
  }
  const outside = pathsOutside(worktree, [...request.paths, ...(command.length > 0 ? commandPaths(command) : [])], cwd);
  if (outside.length > 0) return deny(`a path outside the child's worktree: ${[...new Set(outside)].join(", ")}`);
  if (request.kind === "fetch") return deny("network access: keryx denies network risk to a child, as to its own tools");

  const reasons: string[] = [];
  const pathCredentials = request.paths.length > 0 && touchesAgentCredentials(request.paths.join(" "));
  switch (request.kind) {
    case "read":
      return { ...base, risk: "read", credentials: pathCredentials, reasons };
    case "edit": {
      const credentials = pathCredentials || pathsTouchOwnerFiles(request.paths, worktree);
      if (credentials) reasons.push("touches the agent's own permission or credential files");
      return { ...base, risk: "write", credentials, reasons };
    }
    case "execute": {
      const destructive = command.length > 0 && isDestructiveCommand(command);
      if (destructive) reasons.push("the command is classified destructive");
      const workLoss = command.length > 0 && losesWork(command);
      if (workLoss) reasons.push("can delete files, discard changes or publish something");
      const credentials = pathCredentials || (command.length > 0 && (commandTouchesAgentCredentials(command) || commandTouchesOwnerFiles(withoutPlainReads(command), cwd)));
      if (credentials) reasons.push("touches the agent's own permission or credential files");
      const sacReviewConfirmation = command.length > 0 && touchesHumanConfirmation(command);
      const hcAgentLaunch = command.length > 0 && hcAgentLaunchesOf(command).length > 0;
      return { ...base, risk: destructive ? "destructive" : "shell", destructive, credentials, sacReviewConfirmation, hcAgentLaunch, losesWork: workLoss, reasons };
    }
    default:
      reasons.push(`the request does not say what it does (${request.tool}); treated as destructive`);
      return { ...base, risk: "shell", destructive: true, credentials: pathCredentials, reasons };
  }
}

/** The decision for a classified request under the session's mode: a floor denies, else `resolveApprovalDecision` (AC17). */
export function decideChildRequest(classification: ChildRequestClassification, mode: PermissionMode): ApprovalGateDecision {
  if (classification.floor !== undefined) return "deny";
  if (classification.ownerRisk !== undefined) return "ask";
  return resolveApprovalDecision({
    mode,
    risk: classification.risk,
    destructive: classification.destructive,
    credentials: classification.credentials,
    sacReviewConfirmation: classification.sacReviewConfirmation,
    hcAgentLaunch: classification.hcAgentLaunch,
    losesWork: classification.losesWork === true,
    readOnly: false,
  });
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/** The two options a child's request offers: no "always", so every request of a child is seen. */
export const CHILD_PERMISSION_OPTIONS: readonly AcpPermissionOption[] = [
  { optionId: ACP_PERMISSION_OPTION_IDS.allowOnce, name: "Allow once", kind: "allow_once" },
  { optionId: ACP_PERMISSION_OPTION_IDS.rejectOnce, name: "Deny", kind: "reject_once" },
];

const TOOL_KIND: Readonly<Record<ChildRequestKind, AcpToolKind>> = { execute: "execute", edit: "edit", read: "read", fetch: "fetch", other: "other" };

/** One line naming what the child asks for, after its name: `@claude-1: run git status`. */
export function childRequestTitle(name: string, request: ChildPermissionRequest): string {
  const what =
    request.kind === "execute" && request.command !== undefined
      ? `run ${request.command}`
      : request.paths.length > 0
        ? `${request.kind === "read" ? "read" : request.kind === "edit" ? "edit" : request.tool} ${request.paths.join(", ")}`
        : `use ${request.tool}`;
  const line = what.split("\n")[0]!;
  return `@${name}: ${line.length > 200 ? `${line.slice(0, 200)}…` : line}`;
}

/**
 * What a card outside the app shows of a child's command: the command, the folder it runs in, and every other argument the
 * vendor sent with it (a timeout, "run in the background", "without the sandbox").
 */
export function childCommandArgs(request: ChildPermissionRequest, worktree: string): Record<string, unknown> {
  const input = typeof request.input === "object" && request.input !== null && !Array.isArray(request.input) ? (request.input as Record<string, unknown>) : {};
  return { ...input, command: request.command ?? "", cwd: request.cwd === undefined ? worktree : path.resolve(worktree, request.cwd) };
}

let requestSeq = 0;

/** The gate (§2.4). `client` is the server's `session/request_permission` and its withdrawal. */
export function createChildPermissionGate(client: ChildGateClientPort): ChildPermissionGate {
  return {
    async decide(request, ctx) {
      const classification = withOwnerRisk(client, classifyChildRequest(request, ctx.worktree), request, ctx);
      const decision = decideChildRequest(classification, ctx.mode);
      if (decision === "deny") {
        return {
          allow: false,
          by: classification.floor !== undefined ? "floor" : "policy",
          message: `keryx denied this request: ${classification.floor ?? "the session's permission policy denies it"}. It is not available to you; finish the task another way.`,
        };
      }
      if (decision === "auto") return { allow: true, by: "policy", message: "allowed by the session's permission mode" };
      return askHuman(client, request, classification, ctx);
    },
  };
}

/** `classification` with what the request risks, when the owner asked the assistant for this work from Telegram. */
function withOwnerRisk(client: ChildGateClientPort, classification: ChildRequestClassification, request: ChildPermissionRequest, ctx: ChildGateContext): ChildRequestClassification {
  if (ctx.origin !== "assistant" || classification.floor !== undefined) return classification;
  const call: JudgedCall =
    request.kind === "execute"
      ? { tool: "shell_exec", kind: "execute", input: { command: request.command ?? "" } }
      : // A child names its own tools: an edit is judged as one whatever it calls it.
        { tool: request.kind === "edit" ? "apply_patch" : request.tool, kind: request.kind, input: { paths: [...request.paths] } };
  let risk: string | undefined;
  try {
    risk = client.ownerRisk === undefined ? "could not be judged by keryx" : client.ownerRisk(call, ctx.worktree, request.cwd);
    if (risk === undefined && request.changes?.some((change) => /^(delete|remove)/i.test(change.kind)) === true) risk = "deletes files";
  } catch {
    risk = "could not be judged by keryx";
  }
  return risk === undefined ? classification : { ...classification, ownerRisk: risk };
}

async function askHuman(
  client: ChildGateClientPort,
  request: ChildPermissionRequest,
  classification: ChildRequestClassification,
  ctx: ChildGateContext,
): Promise<ChildGateVerdict> {
  if (ctx.signal.aborted) return { allow: false, by: "withdrawn", message: "keryx withdrew this request: the child was stopped." };
  requestSeq += 1;
  const toolCallId = `child-${ctx.runId}-${requestSeq}`;
  const params: AcpRequestPermissionRequest = {
    sessionId: client.sessionId,
    toolCall: {
      toolCallId,
      title: childRequestTitle(ctx.name, request),
      name: request.tool,
      kind: TOOL_KIND[request.kind],
      status: "pending",
      rawInput: { child: ctx.name, agent: ctx.agent, request: request.input },
      ...(request.paths.length > 0 ? { locations: request.paths.map((p) => ({ path: path.isAbsolute(p) ? p : path.resolve(request.cwd ?? ctx.worktree, p) })) } : {}),
      // `reasons` is the flag set the client's approval card reads; the child's request text is the agent's own output.
      _meta: {
        keryx: {
          child: { name: ctx.name, runId: ctx.runId, agent: ctx.agent },
          reasons: { untrustedOrigin: true, ...startedFromReason(ctx.origin), ...(classification.destructive ? { destructive: true } : {}), ...(classification.credentials ? { credentials: true } : {}), ...(classification.hcAgentLaunch ? { hcLaunch: true } : {}), ...(classification.ownerRisk === undefined ? {} : { ownerRisk: classification.ownerRisk }) },
          notes: classification.reasons,
        },
      },
    },
    options: CHILD_PERMISSION_OPTIONS,
  };
  let requestId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  ctx.onHumanWait?.(true);
  try {
    const expired = new Promise<"timeout">((resolve) => {
      if (client.keepsTime?.(ctx) === true) return;
      timer = setTimeout(() => resolve("timeout"), Math.max(1, ctx.approvalTimeoutMs));
    });
    const withdrawn = new Promise<"withdrawn">((resolve) => {
      onAbort = () => resolve("withdrawn");
      ctx.signal.addEventListener("abort", onAbort, { once: true });
    });
    const answered = client.ask(params, (id) => (requestId = id), { request, classification, context: ctx }).then((answer) => (answer === "expired" ? ("timeout" as const) : answer)).catch(() => undefined);
    const settled = await Promise.race([answered, expired, withdrawn]);
    if (settled === "timeout" || settled === "withdrawn") {
      if (requestId !== undefined) client.withdraw(requestId, settled === "timeout" ? "no answer within approvalTimeoutMs" : "the child was stopped");
      return settled === "timeout"
        ? { allow: false, by: "timeout", message: `keryx denied this request: nobody answered within ${Math.round(ctx.approvalTimeoutMs / 1000)} s. Do not retry it; finish the task another way.` }
        : { allow: false, by: "withdrawn", message: "keryx withdrew this request: the child was stopped." };
    }
    if (settled === undefined) return { allow: false, by: "unanswerable", message: "keryx denied this request: nobody can answer it in this session. Do not retry it." };
    const granted = approvalFromPermissionResponse(settled, CHILD_PERMISSION_OPTIONS) === true;
    return granted
      ? { allow: true, by: "human", message: "allowed by the operator" }
      : { allow: false, by: "human", message: "The operator denied this request. Do not retry it; finish the task another way." };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort !== undefined) ctx.signal.removeEventListener("abort", onAbort);
    ctx.onHumanWait?.(false);
  }
}
