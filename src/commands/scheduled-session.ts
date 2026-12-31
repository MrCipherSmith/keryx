// A keryx session started by a schedule (`action.session`): what it may not do although it runs in auto mode, what it
// is told, and how the dispatcher (`./trigger-session.ts`) hands both over to the `keryx shell --print` it starts.
//
// The session has the operator's credentials and the network, and nobody watches it. Whatever auto mode would still
// ask is denied, because there is nobody to answer. On top of that this floor keeps it from sending anything to GitHub
// that the operator did not allow for this schedule (owner decision 2026-12-30), and from merging, releasing or
// publishing at all.
//
// HONEST LIMIT: like `../lib/command-risk.ts` this reads the command text. A script that pushes, a program that talks
// to GitHub by itself or an MCP server with its own token is not seen. The confirmation card and the docs say so.

import { parsePatchTargets } from "../lib/patch-risk";
import { baseName, GIT_COMMANDS, SHELLS, parseGitInvocation, parsePushArgs, readSimpleCommands, touchesFolioSharing, touchesReviewPublish } from "../lib/command-risk";
import { publishRisk } from "../assistant/owner-risk";
import { SESSION_PERMISSIONS, type SessionPermission } from "../trigger/session-config";
import { unattendedPatchRefusal } from "../trigger/unattended";
import { RUN_REPORT_PROMPT } from "../trigger/run-report";
import type { AgentIO, ApprovalMeta } from "./agent";
import { isReasoningEffortLevel, type ReasoningEffortLevel } from "../lib/reasoning-effort";

/** Carries {@link ScheduledSession} to the session's process, as JSON. */
export const ENV_SCHEDULED_SESSION = "KERYX_SCHEDULED_SESSION";

export interface ScheduledSession {
  readonly schedule: string;
  readonly allow: readonly SessionPermission[];
  /** Branches a push may never name besides the usual default ones: the repository's own default branch. */
  readonly defaultBranch?: string;
  readonly effort?: ReasoningEffortLevel;
}

/**
 * The schedule this process works for, or undefined for a session nobody scheduled. A value that cannot be read is
 * still a scheduled session, with nothing allowed.
 */
export function scheduledSessionFromEnv(env: Readonly<Record<string, string | undefined>>): ScheduledSession | undefined {
  const raw = env[ENV_SCHEDULED_SESSION];
  if (raw === undefined || raw.length === 0) return undefined;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const allow = Array.isArray(value["allow"]) ? value["allow"] : [];
    const effort = value["effort"];
    return {
      schedule: String(value["schedule"] ?? ""),
      allow: SESSION_PERMISSIONS.filter((permission) => allow.includes(permission)),
      ...(typeof value["defaultBranch"] === "string" ? { defaultBranch: value["defaultBranch"] } : {}),
      ...(typeof effort === "string" && isReasoningEffortLevel(effort) ? { effort } : {}),
    };
  } catch {
    return { schedule: "", allow: [] };
  }
}

const PUSH = "this task may not push or open pull requests: the operator did not allow it (`push-branches`). Leave the work on a local branch and say so in the report";
const COMMENT = "this task may not post to GitHub: the operator did not allow it (`post-comments`). Put the text in the report";
const NEVER = "a scheduled task never does this, whatever it is allowed";

const DEFAULT_BRANCHES: ReadonlySet<string> = new Set(["main", "master", "trunk"]);
/** Areas and actions of `gh` that only read. An area with an empty list only reads. */
const GH_READS: Readonly<Record<string, readonly string[]>> = {
  pr: ["list", "view", "checks", "diff", "status", "checkout"],
  issue: ["list", "view", "status"],
  run: ["list", "view", "watch", "download"],
  workflow: ["list", "view"],
  release: ["list", "view", "download"],
  repo: ["view", "list", "clone"],
  label: ["list"],
  gist: ["list", "view", "clone"],
  cache: ["list"],
  ruleset: ["list", "view", "check"],
  variable: ["list", "get"],
  secret: ["list"],
  org: ["list"],
  auth: ["status"],
  config: ["get", "list"],
  extension: ["list"],
  alias: ["list"],
  search: [],
  status: [],
  browse: [],
  help: [],
  version: [],
  completion: [],
};
/** Options of `gh api` whose value never changes what is sent: an expansion there is harmless. */
const GH_API_TEXT_OPTIONS: ReadonlySet<string> = new Set(["-q", "--jq", "-t", "--template", "-H", "--header", "--hostname", "--cache", "-p", "--preview"]);
/** Settings that rename a command or change where a remote points. */
const REDIRECTING_SETTINGS = /^(alias|remote|url|include|includeif)\./i;
const HTTP_CLIENTS: ReadonlySet<string> = new Set(["curl", "wget", "http", "https", "xh"]);

function pushRefusal(args: readonly string[], defaultBranch: string | undefined): string | undefined {
  const push = parsePushArgs(args);
  if (push.force || push.del || push.mirror || push.all || push.prune || push.unknown || args.some((arg) => arg === "--tags" || arg === "--follow-tags")) {
    return `this push forces, deletes or sends more than one named branch; ${NEVER}`;
  }
  const [remote, ...refspecs] = push.positionals;
  const how = "name the remote and the branch: `git push origin HEAD:<branch>`";
  if (remote === undefined || refspecs.length === 0) return `a scheduled task says where it pushes; ${how}`;
  if (!/^[\w.-]+$/.test(remote)) return `a scheduled task pushes only to a remote of this checkout; ${how}`;
  for (const spec of refspecs) {
    const to = (spec.includes(":") ? spec.slice(spec.indexOf(":") + 1) : spec).replace(/^refs\/heads\//, "");
    if (spec.startsWith("+") || spec.startsWith(":")) return `this push forces or deletes a branch; ${NEVER}`;
    if (!/^[\w][\w./-]*$/.test(to) || to === "HEAD" || to.startsWith("refs/")) return `a scheduled task names the branch it pushes to; ${how}`;
    if (DEFAULT_BRANCHES.has(to.toLowerCase()) || to === defaultBranch) return `this pushes to the default branch \`${to}\`; ${NEVER}`;
  }
  return undefined;
}

function gitRefusal(words: readonly string[], expanded: readonly boolean[], session: ScheduledSession): string | undefined {
  const git = parseGitInvocation(words);
  if (git.shellAlias !== undefined || git.config.some((entry) => /^(alias|remote|url|branch|push)\./i.test(entry.key ?? ""))) return "settings given on this git command change what it does or where it sends; write the command without them";
  if (git.opaqueSub) return "the git command is held in a variable or an alias, so it cannot be checked; write it out";
  if (git.sub === "send-email" || git.sub === "send-pack" || git.sub === "http-push") return `\`git ${git.sub}\`: ${NEVER}`;
  if (git.sub === "config") return gitConfigRefusal(git.args);
  if (git.sub === "remote" && (git.args[0] === "add" || git.args[0] === "set-url")) return "adding a remote or changing its address changes where a push goes; fetch the address itself: `git fetch <url> <branch>`";
  if (git.sub === "lfs" && git.args[0] !== "push") return undefined;
  if (git.sub !== undefined && !GIT_COMMANDS.has(git.sub)) return `\`git ${git.sub}\` is no command of git itself, so it may be an alias for anything; write the command out`;
  if (git.sub !== "push") return undefined;
  if (!session.allow.includes("push-branches")) return PUSH;
  if (git.envConfig || git.unknownGlobal || (git.args.length > 0 && expanded.slice(-git.args.length).some(Boolean))) return "where this pushes cannot be read from the command; write the remote and the branch name out";
  return pushRefusal(git.args, session.defaultBranch);
}

/** `git config` that writes an alias or a remote's address: the push that follows would not show it. */
function gitConfigRefusal(args: readonly string[]): string | undefined {
  const refusal = "this changes git's settings for aliases or remotes, so a later command would not show where it sends; write the command itself";
  if (args.some((arg) => arg === "-e" || arg === "--edit") || args[0] === "edit") return refusal;
  const key = args.findIndex((arg) => REDIRECTING_SETTINGS.test(arg));
  if (key < 0) return undefined;
  const reads = args.slice(0, key).some((arg) => /^--(get|list)/.test(arg)) || args[0] === "get" || args[0] === "list";
  const bareRead = key === args.length - 1 && !["set", "unset"].includes(args[0]!) && !args.some((arg) => /^--(add|replace|unset|rename|remove)/.test(arg));
  return reads || bareRead ? undefined : refusal;
}

function ghApiRefusal(words: readonly string[], expanded: readonly boolean[]): string | undefined {
  const args = words.slice(2);
  // An argument that starts with a variable can turn out to be `-X DELETE` or a body.
  if (args.some((arg, i) => expanded[i + 2] === true && /^[$`]/.test(arg) && !GH_API_TEXT_OPTIONS.has(args[i - 1] ?? "") && !/^(-X|--method)$/.test(args[i - 1] ?? ""))) return "an argument of `gh api` is held in a variable, so what it sends cannot be checked; write the path and the options out";
  // Every method counts: gh takes the last one. `-i` (no value) may be bundled in front of a short option.
  const methods = args.flatMap((arg, i) => {
    const value = /^(-i*X|--method)$/.test(arg) ? args[i + 1] ?? "" : /^(?:-i*X=?|--method=)(.+)$/.exec(arg)?.[1];
    return value === undefined ? [] : [value.toUpperCase()];
  });
  if (args.includes("graphql")) {
    const text = args.join(" ");
    // The query of a file or of stdin is not here to be read.
    return /\bmutation\b/i.test(text) || /(^|[\s=])@/.test(text) || args.some((arg, i) => arg.startsWith("--input") || (expanded[i + 2] === true && /^(-i*[fF]=?|--(raw-)?field=)?query=/.test(arg))) ? `this changes something on GitHub, or its query cannot be read; write a query that only reads out in the command, and to send use \`gh pr\` or \`gh issue\`` : undefined;
  }
  const body = args.some((arg) => /^(-i*[fF]|--field|--raw-field|--input)/.test(arg));
  return (methods.length > 0 ? methods.every((method) => method === "GET" || method === "HEAD") : !body) ? undefined : "`gh api` with a method other than GET, or with a body, changes something on GitHub; use `gh pr` or `gh issue`";
}

/** `gh pr merge --help`: only with no other option, because `-b --help` makes the word a comment's text. */
function asksForHelp(words: readonly string[]): boolean {
  return words.at(-1) === "--help" && words.slice(0, -1).every((word) => !word.startsWith("-"));
}

function ghRefusal(words: readonly string[], expanded: readonly boolean[], session: ScheduledSession): string | undefined {
  // `gh -R owner/repo pr list`: the repository is no part of the command.
  const rest = words.map((word, i) => ({ word, expanded: expanded[i] === true })).filter(({ word }, i) => i > 0 && !/^(-R|--repo)$/.test(word) && !/^(-R|--repo)$/.test(words[i - 1]!));
  const operands = rest.filter(({ word }) => !word.startsWith("-"));
  const [area, action = ""] = operands.map(({ word }) => word);
  if (area === undefined) return undefined;
  if (area === "api") return ghApiRefusal(words, expanded);
  const reads = Object.hasOwn(GH_READS, area) ? GH_READS[area]! : undefined;
  if (operands[0]!.expanded || (operands[1]?.expanded === true && reads?.length !== 0)) return "the gh command is held in a variable, so it cannot be checked; write it out";
  if (reads !== undefined && (reads.length === 0 || action === "" || reads.includes(action) || asksForHelp(words))) return undefined;
  if (area === "pr" && ["create", "new", "edit", "ready"].includes(action)) return session.allow.includes("push-branches") ? undefined : PUSH;
  if ((area === "pr" || area === "issue") && action === "comment") return session.allow.includes("post-comments") ? undefined : COMMENT;
  if (area === "pr" && action === "review") {
    if (!session.allow.includes("post-comments")) return COMMENT;
    // Bundled short flags count too: `-ab text` approves.
    const decides = words.some((word) => /^--(approve|request-changes)/.test(word) || /^-[A-Za-z]*[ar]/.test(word));
    return decides ? `a scheduled task reviews only as a comment (\`gh pr review --comment\`); approving or requesting changes: ${NEVER}` : undefined;
  }
  return `\`gh ${area} ${action}\` changes something on GitHub; ${NEVER}`;
}

/** `line` is the whole command line: the address may stand in a variable set earlier in it. */
function httpRefusal(words: readonly string[], line: string): string | undefined {
  if (!/github\.com/i.test(line)) return undefined;
  const sends = words.some((word, i) =>
    /^(-d|--data|-F|--form|-T|--upload-file|--json|--post-|--body-)/.test(word) || /^(-X|--request|--method)=?(?!GET$|HEAD$)[A-Z]+$/i.test(word) ||
    (/^(-X|--request|--method)$/.test(word) && !/^(GET|HEAD)$/i.test(words[i + 1] ?? "")) || /^(POST|PUT|PATCH|DELETE)$/.test(word));
  return sends ? "this sends something to GitHub past `gh`; use `gh pr` or `gh issue`" : undefined;
}

/** Whether the shell only decides at run time which program this is (`$G`, `"$(echo git)"`, `{git,push}`); `$HOME/bin/tool` names one. */
function programIsHidden(word: string, expanded: boolean): boolean {
  if (!expanded) return false;
  // `$(echo git) push` is cut at the space here; the reader hands the whole line back once more as `$_ push`.
  if (/^\$\([^)]*$/.test(word) || /^`[^`]*$/.test(word)) return false;
  const name = /\/[^/)`}]+$/.test(word) ? baseName(word) : word;
  return /[$`]|\{.*,/.test(name);
}

/** The command lines `find -exec`, `fd -x`, `parallel` and `watch` run, written as commands of their own. */
function launchedCommands(name: string, words: readonly string[], expanded: readonly boolean[]): string[] {
  const line = (from: number): string => {
    const end = words.findIndex((word, i) => i > from && /^(;|\+|:::.*)$/.test(word));
    const until = end < 0 ? words.length : end;
    return words.slice(from, until).map((word, i) => expanded[from + i] === true && /[$`]/.test(word) ? `"${word.replace(/["\\]/g, "\\$&")}"` : `'${word.replaceAll("'", `'\\''`)}'`).join(" ");
  };
  const starts = (test: (word: string, i: number) => boolean): number[] => words.flatMap((word, i) => (i > 0 && test(word, i) ? [i] : []));
  if (name === "find") return starts((_word, i) => /^-(exec|ok)(dir)?$/.test(words[i - 1]!)).map(line);
  if (name === "fd" || name === "fdfind") return starts((_word, i) => /^(-[xX]|--exec|--exec-batch)$/.test(words[i - 1]!)).map(line);
  if (name !== "parallel" && name !== "watch") return [];
  return [
    ...starts((word) => ["git", "gh"].includes(baseName(word)) || HTTP_CLIENTS.has(baseName(word)) || SHELLS.has(baseName(word))).map(line),
    ...words.slice(1).filter((word) => /\s/.test(word)),
  ];
}

/** Why a scheduled session may not run `command`, or undefined. */
export function scheduledShellRefusal(command: string, session: ScheduledSession, depth = 0): string | undefined {
  if (command.trim().length === 0) return undefined;
  if (depth > 4) return "the command is nested too deep to be checked";
  if (depth === 0 && touchesFolioSharing(command)) return `sharing a folio: ${NEVER}`;
  if (depth === 0 && touchesReviewPublish(command)) return `publishing a review package needs the operator; ${session.allow.includes("post-comments") ? "post the review with `gh pr review --comment`" : COMMENT}`;
  for (const { words, expanded, rawWords, inner } of readSimpleCommands(command)) {
    const env = rawWords.findIndex((word) => baseName(word) === "env");
    if (env >= 0 && rawWords.slice(env + 1).some((word) => /^(-[iv0]*S|--split-string)/.test(word))) return "`env -S` hides the command it runs in one word; write the command out";
    if (inner !== undefined) {
      const refused = scheduledShellRefusal(inner, session, depth + 1);
      if (refused !== undefined) return refused;
    }
    if (words.length === 0) continue;
    // `command -v gh git` only prints where the programs are.
    if (rawWords[0] === "command" && /^-p?[vV]$/.test(rawWords[1] ?? "")) continue;
    if (programIsHidden(words[0]!, expanded[0] === true)) return "the program is held in a variable, so the command cannot be checked; write its name out";
    const name = baseName(words[0]);
    for (const launched of launchedCommands(name, words, expanded)) {
      const refusedLaunch = scheduledShellRefusal(launched, session, depth + 1);
      if (refusedLaunch !== undefined) return refusedLaunch;
    }
    const refused =
      name === "git" ? gitRefusal(words, expanded, session)
        : name === "gh" ? ghRefusal(words, expanded, session)
          : HTTP_CLIENTS.has(name) ? httpRefusal(words, command)
            : undefined;
    if (refused !== undefined) return refused;
    if (name !== "gh" && name !== "git") {
      const publishes = publishRisk(words);
      if (publishes?.kind === "publish") return `the command ${publishes.reason}; ${NEVER}`;
    }
  }
  return undefined;
}

/** An MCP tool of a GitHub server that does more than read, by its name. */
function mcpRefusal(input: Readonly<Record<string, unknown>>): string | undefined {
  const name = typeof input["tool_name"] === "string" ? input["tool_name"] : "";
  if (!/github|gitlab/i.test(name)) return undefined;
  const tool = name.split(/__|[/:.]/).at(-1) ?? name;
  return /^(get|list|search|read|fetch|view|find|download)(_|-|$|[A-Z])/.test(tool) ? undefined : "this MCP tool changes something on GitHub; a scheduled task sends only with `git` and `gh`, when it is allowed to";
}

/** The floor, per tool call: `AgentDeps.hardDeny` of a scheduled session, and `AgentIO.ownerRisk` for its subagents. */
export function scheduledRefusal(tool: string, input: Readonly<Record<string, unknown>>, session: ScheduledSession): string | undefined {
  if (tool === "use_tool") return mcpRefusal(input);
  if (tool === "apply_patch") return unattendedPatchRefusal(typeof input["patch"] === "string" ? input["patch"] : "");
  return typeof input["command"] === "string" ? scheduledShellRefusal(input["command"], session) : undefined;
}

/**
 * A write that waits for an answer only because the turn read text from the web: allowed when every file is a folio.
 * A folio is shown in a frame without network or access to the app, so what it holds can do nothing.
 */
export function writesOnlyFolios(tool: string, rawInput: string): boolean {
  if (tool !== "apply_patch") return false;
  try {
    const patch = (JSON.parse(rawInput) as { patch?: unknown }).patch;
    const targets = typeof patch === "string" ? parsePatchTargets(patch) : [];
    return targets.length > 0 && targets.every(({ path }) => /^\.keryx\/folios\/[\w-]+\.html$/.test(path));
  } catch {
    return false;
  }
}

/**
 * Makes `io` the one of a session nobody watches: a question is answered no at once, with its reason recorded, and the
 * floor above is what its subagents are held to as well (they take `ownerRisk` from their parent, not `hardDeny`).
 */
export function bindScheduledSession(io: AgentIO, session: ScheduledSession, denied: (tool: string, reason: string) => void): void {
  io.onUnattendedDenial = denied;
  io.ownerRisk = (tool, input) => scheduledRefusal(tool, input, session);
  io.requestApproval = async (tool, input, meta) => {
    const webOnly = meta?.untrustedOrigin === true && meta.destructive !== true && meta.credentials !== true && meta.hookAsk !== true && meta.alwaysAsk !== true && meta.ownerRisk === undefined;
    if (webOnly && writesOnlyFolios(tool, input)) return meta.fingerprint !== undefined ? { approved: true, fingerprint: meta.fingerprint } : true;
    denied(tool, denialReason(meta));
    return false;
  };
}

function denialReason(meta: ApprovalMeta | undefined): string {
  if (meta?.ownerRisk !== undefined) return meta.ownerRisk;
  const why =
    meta?.alwaysAsk === true || meta?.publishLease === true ? "it needs the operator's own confirmation"
      : meta?.credentials === true ? "it touches credentials or keryx's own permissions"
        : meta?.hcLaunch !== undefined ? "it starts another agent"
          : meta?.hookAsk === true ? "a hook of this project asks about it"
            : meta?.untrustedOrigin === true ? "it follows text from the web or an MCP server, which may not decide what runs"
              : "it would ask the operator";
  return `${why}, and nobody answers a scheduled task`;
}

/** What the dispatcher found out about GitHub before the session started. */
export interface GithubAccess {
  readonly state: "ok" | "denied" | "unknown" | "none";
  readonly repo?: string;
  /** The account selected for the project; absent when the project has none selected. */
  readonly login?: string;
  readonly reason?: string;
}

function githubLines(access: GithubAccess, session: ScheduledSession): string[] {
  const who = access.login !== undefined ? `the project's GitHub account @${access.login}` : "the GitHub account `gh` is signed in with";
  if (access.state === "none") return [`GitHub: ${access.reason ?? "this project has no GitHub remote"}.`];
  const sends = session.allow.length === 0
    ? "This task may not send anything to GitHub: no push, pull request, comment or review."
    : `The operator allowed this task to send: ${[
        ...(session.allow.includes("push-branches") ? ["pushes to branches other than the default one (`git push origin HEAD:<branch>`) and pull requests"] : []),
        ...(session.allow.includes("post-comments") ? ["comments, and reviews as comments"] : []),
      ].join("; ")}. Nothing else.`;
  if (access.state === "denied") {
    return [
      `GitHub: keryx checked before this run that ${who} CANNOT see ${access.repo} (${access.reason ?? "no access"}). An empty list from GitHub then means "no access", not "nothing there". If the task needs GitHub, set blocked to true and name this reason.`,
      sends,
    ];
  }
  return [
    access.state === "ok"
      ? `GitHub: \`gh\` works as ${who} and can see ${access.repo}.`
      : `GitHub: \`gh\` works as ${who}, but keryx could not check access to ${access.repo} (${access.reason ?? "no answer"}). Check it before you report that something is not there.`,
    sends,
  ];
}

/** The first and only message of a scheduled session. Its first line becomes the session's title. */
export function scheduledSessionPrompt(schedule: string, task: string, session: ScheduledSession, access: GithubAccess, gateBlock = ""): string {
  return [
    `Scheduled task "${schedule}"`,
    "",
    "keryx started this session of the project by itself, in auto mode. Nobody is present: a question gets no answer, and an action that would need one is denied. The operator's task, in their words:",
    "",
    task,
    ...(gateBlock.length > 0 ? [gateBlock] : []),
    "",
    "What you should know about this run:",
    "- You work in the project itself, with its rules, skills and tools. The operator may have unfinished work here: do not commit, reset or discard changes that are not yours. Make code changes in a separate git worktree.",
    "- What keryx did in this project (reviews and their runs, flows, schedules and their reports) is recorded on this computer: use the `keryx` commands (`keryx review --help`, `keryx flow --help`, `keryx schedule --help`) and `.metaproject/data/`. It is not in GitHub Actions.",
    "- Folios, the project's HTML pages, are the files `.keryx/folios/<name>.html`. Update the page the task names instead of making a second one; load the `folio` skill first if the project has it. There is no app here to show a page in: writing the file is enough.",
    ...githubLines(access, session).map((line) => `- ${line}`),
    "- Report only what you looked at. When a source could not be read, or a result is empty and you did not verify that you have access, say that instead of reporting that there is nothing.",
    "",
    "Your FINAL message is the report the operator reads later: a concise summary of what was done and what needs their attention.",
    RUN_REPORT_PROMPT,
  ].join("\n");
}
