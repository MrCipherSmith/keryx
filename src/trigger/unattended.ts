// Flow 290 T7 (AC4, AC5): what an UNATTENDED agent run may never do, decided
// before the permission mode is consulted.
//
// A dispatching `flow-next` runs an agent with nobody present. Its permission
// mode comes only from the trigger entry (`ask` or `trust`), and under `trust`
// a non-destructive `shell_exec`/`apply_patch` runs without a prompt — which
// would include `git push`, `keryx flow complete`, or a patch to the flow's
// own `acceptance-criteria.md`. This module is the floor that mode cannot
// lift: `agent.ts` asks it about every non-read call BEFORE resolving the
// mode, and a non-undefined answer is a denial, recorded, never a prompt.
//
// DEFENCE IN DEPTH, NOT THE BOUNDARY (flow 290 T13). A security review
// bypassed this floor several ways (`sh -c "git pu""sh"`, `git $(printf …)`,
// git aliases, `bun -e`/`node -e`/`python3 -c`, globbed filenames). It is not
// meant to win that race. The boundary is the hardened unattended sandbox
// (`../harness/process/sandbox/unattended.ts`): network off, credentials and
// $HOME hidden, an allow-listed environment — so a push or an API call that
// slips past this text check still has nothing to authenticate with and no
// network to use. What this floor adds is a clear, early, RECORDED refusal for
// the obvious spellings, which is what an operator reads afterwards.
//
// HONESTY ABOUT WHAT THIS IS. Like `../lib/command-risk.ts`, this is string
// analysis of a command a shell will re-interpret, so it is incomplete by
// construction and is NOT the containment. It is deliberately OVER-broad —
// a false positive costs one denied call in an unattended run; a false
// negative costs a pushed branch or a confirmed criterion. The containment is
// what surrounds the run: a throwaway worktree on its own `trigger/*` branch
// that nothing pushes, the dispatcher owning every flow-state write, and the
// OS shell sandbox when one is available.
//
// Pure: no I/O, no clock, no env.

import { parsePatchTargets } from "../lib/patch-risk";
import { HOST_QUESTION_VERBS } from "../review/host-question-verbs";
import { commandWord, splitSegments, stripAssignments } from "../lib/shell-syntax";
import { shellCommands } from "./shell-words";
import { isPublishCommand, touchesChunkEstimateAnswer, touchesCoverageWaiver } from "../lib/command-risk";

/**
 * Tools an unattended run is never offered in this version (AC5). The web and
 * MCP tools bring third-party content that cannot authorize anything; a
 * subagent would be a second agent outside this run's floor and spend cap;
 * `ask_user` has nobody to ask. The operator-confirmed gates are excluded too,
 * through {@link isUnattendedExcludedTool}: check membership with that, not this list.
 */
export const UNATTENDED_EXCLUDED_TOOLS: readonly string[] = [
  "web_fetch",
  "web_search",
  "search_tool",
  "use_tool",
  "spawn_subagent",
  // Flow 567: spawns a whole review wave through `spawn_subagent`, so it is a subagent path too.
  "review_dispatch",
  "ask_user",
  // Flow 295 (AC7): creating or changing a schedule needs an operator's confirmation, and an unattended run has none.
  "schedule_create",
  "schedule_edit",
  "schedule_editor",
];

/**
 * Flow 456 (AC1): the operator-confirmed gates (`../commands/operator-confirm-tools.ts`). Listed here, not
 * imported, because a core owner must not import a command module; `operator-confirm-rosters.test.ts` fails
 * when this list and the registry differ, so a new gate is excluded the moment it is registered.
 * Flow 464: the review acts `review_confirm_plan`, `review_decide_premise`, `review_waive_readiness`,
 * `review_waive_coverage` and `review_complete` are answered as cards (in the shell or the Telegram topic). An
 * unattended run has nobody to answer them: it never sends the operator to a terminal and records the item as Not run.
 */
export const OPERATOR_CONFIRM_TOOL_NAMES: readonly string[] = [
  "review_chunks_answer",
  "review_publish",
  "review_waive_coverage",
  "review_waive_readiness",
  "review_waive_mutation",
  "review_override_reviewers",
  "review_comments_reply",
  "review_confirm_plan",
  "review_decide_premise",
  "review_complete",
  "flow_confirm",
  "flow_complete_exceptions",
  // Flow 565 (AC4): closing a flow without completing it, and undoing that, are the operator's.
  "flow_close",
  "flow_reopen",
  "external_apply",
  "learn_accept",
  "learn_promote",
  "learn_graduate",
  "schedule_resume",
  "schedule_run",
  "schedule_pause",
  "schedule_remove",
];

/** Whether an unattended run may never be offered `toolName`: the fixed list above plus every operator-confirmed gate. */
export function isUnattendedExcludedTool(toolName: string): boolean {
  return UNATTENDED_EXCLUDED_TOOLS.includes(toolName) || OPERATOR_CONFIRM_TOOL_NAMES.includes(toolName);
}

/** `keryx flow` verbs only an operator (or the dispatcher itself) may run. */
const FORBIDDEN_FLOW_VERBS: readonly RegExp[] = [
  /\bflow\s+freeze\b/,
  /\bflow\s+ac\s+(?:update|reseal|confirm)\b/,
  /\bflow\s+implemented\b/,
  /\bflow\s+complete\b/,
  /\bflow\s+(?:base|branch|delivery)\s+set\b/,
  /\bflow\s+renumber\b/,
  /\bflow\s+(?:block|unblock)\b/,
  /\bflow\s+task\s+(?:add|plan|depends|done|attempt|skip|lane)\b/,
  /\bflow\s+start\b/,
  // Flow 299 (AC4): minting a completion confirmation token, and moving a flow
  // out of `completing`, belong to the operator.
  /\bflow\s+confirm\b/,
  /\bflow\s+recover\b/,
  // Flow 565 (AC4): closing a flow without completing it, and reopening it. Case-insensitive,
  // like `touchesFlowConfirm`, so a shouted spelling is not a way around the floor.
  /\bflow\s+(?:close|reopen)\b/i,
  // A nested dispatch would run outside this run's spend reservation.
  /\btrigger\s+run\b/,
  // Flow 295 (AC5): only an operator creates, installs or changes a schedule —
  // never an unattended run, whatever its grants.
  /\bschedule\s+(?:add|edit|remove|pause|resume|run|publish|discard|install|uninstall)\b/,
  /\btrigger\s+schedule\b/,
  /\bsystemctl\b[^\n]*\b(?:enable|disable|start|stop|daemon-reload|link|edit|mask)\b/,
  /\bcrontab\b/,
  /\blaunchctl\b/,
  /\bloginctl\b/,
  // The Schedules screen's JSON command drafts, stores and starts schedules too.
  /\bschedule\s+desktop\b/,
];

/**
 * Flow 467: the four review verbs that take the operator's answer to a question the host asked (`--answered-by`). An
 * unattended run has no operator to ask, so it never records one. The run's own environment refuses it too
 * (`runOperatorCommand`); this is the floor under a command that never reaches that check.
 */
const HOST_QUESTION_VERB_SET: ReadonlySet<string> = new Set(HOST_QUESTION_VERBS);
const KERYX_ENTRY = /(?:^|\/)(?:keryx|cli\.[cm]?[jt]s)$/;
const SHELL_WRAPPERS: ReadonlySet<string> = new Set(["sh", "bash", "zsh", "dash", "ksh", "eval"]);
const PRINTING_COMMANDS: ReadonlySet<string> = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg", "ag", "cat"]);

/**
 * True when one `keryx review <verb>` invocation in `text` carries `--answered-by` in its own arguments, however quoted,
 * line-wrapped (`\<newline>`), ANSI-C quoted (`$'…'`) or wrapped in `sh -c`. A mention of the verb and the flag in
 * different commands, or as an argument of echo/grep/rg, is not one. A flag held in a variable (`$FLAG`) cannot be seen here.
 */
function recordsHostQuestion(text: string, depth = 0): boolean {
  const joined = text.replace(/\\\r?\n/g, "").replace(/\$(?=["'])/g, "");
  const segments = splitSegments(joined);
  const feedsShell = segments.some((s) => s.precededBy === "|" && SHELL_WRAPPERS.has(commandWord(s.words)));
  const inner = (words: readonly string[]): boolean => depth < 3 && words.some((w) => /\s/.test(w) && recordsHostQuestion(w, depth + 1));
  for (const segment of segments) {
    const words = stripAssignments(segment.words).map((w) => w.replace(/\\/g, "").replace(/^[$(`{]+/, ""));
    const cmd = commandWord(words);
    if (PRINTING_COMMANDS.has(cmd)) {
      if (feedsShell && inner(words)) return true;
      continue;
    }
    if (SHELL_WRAPPERS.has(cmd) && inner(words)) return true;
    const reviewAt = words.findIndex((w, i) => w === "review" && words.slice(0, i).some((p) => KERYX_ENTRY.test(p)));
    if (reviewAt < 0) continue;
    const args = words.slice(reviewAt + 1);
    const verbAt = args.findIndex((w) => !w.startsWith("-"));
    if (verbAt < 0 || !HOST_QUESTION_VERB_SET.has(args[verbAt]!)) continue;
    if (args.slice(verbAt + 1).some((w) => w === "--answered-by" || w.startsWith("--answered-by="))) return true;
  }
  return false;
}

/** Git subcommands that move shared history, rewrite refs directly, or publish. */
const FORBIDDEN_GIT_VERBS = new Set(["push", "merge", "tag", "update-ref"]);

/** `git branch` flags that move or delete an existing branch. */
const FORBIDDEN_GIT_BRANCH_FLAGS = new Set(["-f", "--force", "-D", "-M", "--delete", "-d", "-m", "--move"]);

/** `gh api` flags that make the request mutating (a method other than GET, or a body). */
const GH_API_BODY_FLAGS = new Set(["-f", "-F", "--field", "--raw-field", "--input"]);

/** Raw-text fallbacks for a verb hidden inside `sh -c '…'`, `eval`, a subshell, … */
const RAW_GIT = /\bgit\b[^\n]*?\b(push|merge|tag)(?![\w-])/;
const RAW_PUBLISH: readonly RegExp[] = [
  /\bgh\b[^\n]*?\brelease\b/,
  /\bgh\b[^\n]*?\bpr\b[^\n]*?\bmerge\b/,
  /\b(?:npm|bun|yarn|pnpm)\b[^\n]*?\bpublish\b/,
];

/** Files the dispatcher owns; the agent may read them but never write them. */
const PROTECTED_TEXT_MARKERS: readonly string[] = [
  "flow.json",
  "acceptance-criteria.md",
  "triggers.json",
  "data/trigger",
  // Flow 299 (AC4): the confirmation token stores, flow and SAC alike
  // (`<flow>/confirm-token.json`, `<proposal>.confirm-token.json`). The file
  // name, not the bare stem, so `bun test src/flow/confirm-token.test.ts` runs.
  "confirm-token.json",
];

/** True when `p` (repo-relative or absolute) is a file an unattended run must never write. */
export function isUnattendedProtectedPath(p: string): boolean {
  const normalized = p.replace(/\\/g, "/").trim();
  return (
    /(^|\/)flow\.json$/.test(normalized) ||
    /(^|\/)acceptance-criteria\.md$/.test(normalized) ||
    /(^|\/)\.metaproject\/triggers\.json$/.test(normalized) ||
    /(^|\/)\.metaproject\/data\/trigger(\/|$)/.test(normalized) ||
    /confirm-token\.json$/.test(normalized)
  );
}

/** Programs that run one of their arguments, or their input, as a command line. */
const SCRIPT_RUNNERS: ReadonlySet<string> = new Set([...SHELL_WRAPPERS, "su", "script", "watch", "ssh", "parallel"]);

/** What the shell would pass to the programs of a command line. */
interface ShellReading {
  /** The words of each program that can act. A word holding white space is text, not a command, and reads as `_`. */
  readonly commands: string[][];
  /** Files an output redirection names. */
  readonly writes: string[];
}

/**
 * {@link shellCommands} as the text rules below see it: `keryx "flow" 'task' la\ne` reads as `keryx flow task lane`,
 * and so does the script of `sh -c '…'`. A program that only prints or searches is left out, so a `grep` for a flow
 * word is not refused, unless a shell reads its output. The text as written is still matched besides.
 */
function asShellReads(text: string, depth = 0): ShellReading {
  const reading: ShellReading = { commands: [], writes: [] };
  if (depth > 3) return reading;
  const nested = (script: string): void => {
    const inner = asShellReads(script, depth + 1);
    reading.commands.push(...inner.commands);
    reading.writes.push(...inner.writes);
  };
  const all = shellCommands(text);
  const baseName = (word: string): string => commandWord([word]);
  const prints = (words: readonly string[]): boolean => {
    const name = commandWord(words);
    return PRINTING_COMMANDS.has(name) || (name === "git" && words[1] === "grep");
  };
  const runs = (words: readonly string[]): boolean => !prints(words) && words.some((w) => SCRIPT_RUNNERS.has(baseName(w)));
  const piped = all.some((command) => command.pipedIn && runs(command.words));
  for (const { words, writes, input } of all) {
    reading.writes.push(...writes);
    const printing = prints(words);
    if (printing && !piped) continue;
    if (printing) [...words, ...input].filter((w) => /\s/.test(w)).forEach(nested);
    if (runs(words)) {
      [...words.filter((w) => /[\s"'\\]/.test(w)), ...input].forEach(nested);
      const evalAt = words.findIndex((w) => baseName(w) === "eval");
      if (evalAt >= 0 && words.length > evalAt + 2) nested(words.slice(evalAt + 1).join(" "));
    }
    reading.commands.push(words.map((w) => (/\s/.test(w) ? "_" : w)));
  }
  return reading;
}

/**
 * `flow init --delivery` with anything but the literal default. Only the operator turns task pull requests on, and a
 * value this check cannot read (a variable, say) is refused with the rest.
 */
function choosesDelivery(words: readonly string[]): boolean {
  const at = words.findIndex((word, i) => word === "flow" && words[i + 1] === "init");
  if (at < 0) return false;
  return words.slice(at + 2).some((word, i, rest) =>
    word === "--delivery" ? rest[i + 1] !== "single-pr" : word.startsWith("--delivery=") && word !== "--delivery=single-pr",
  );
}

/** Why an unattended run may not run `command`, or undefined when the floor has no objection. */
export function unattendedShellRefusal(command: string): string | undefined {
  const text = command.trim();
  if (text.length === 0) return undefined;

  if (recordsHostQuestion(text)) {
    return "`--answered-by` records the operator's answer to a question the host asked — an unattended run has no operator to ask, so it never records one";
  }

  const reading = asShellReads(text);
  const readings = reading.commands.map((words) => words.join(" "));
  for (const pattern of FORBIDDEN_FLOW_VERBS) {
    const match = [text, ...readings].map((reading) => pattern.exec(reading)).find((found) => found !== null);
    if (match) {
      return `\`${match[0]}\` changes flow state, a schedule or a timer — only an operator (or the dispatcher itself) may change those`;
    }
  }
  if (reading.commands.some(choosesDelivery)) {
    return "`flow init --delivery` chooses how a flow's code lands, and only an operator turns task pull requests on — an unattended run creates a flow without it";
  }

  // Operator-quote gates of the review (R2-40): derived from the confirmation floor, so the two lists cannot drift.
  if (touchesCoverageWaiver(text) || touchesChunkEstimateAnswer(text)) {
    return "a review coverage waiver or an over-ceiling cost answer is the operator's own statement — an unattended run has no operator to make it";
  }

  for (const segment of splitSegments(text)) {
    const words = stripAssignments(segment.words);
    const cmd = commandWord(words);
    const rest = words.slice(1);
    if (cmd === "git") {
      const verb = rest.find((word) => FORBIDDEN_GIT_VERBS.has(word));
      if (verb !== undefined) {
        return `\`git ${verb}\` is never run unattended — the run's work stays on its own trigger branch for the operator`;
      }
      if (rest.includes("branch") && rest.some((word) => FORBIDDEN_GIT_BRANCH_FLAGS.has(word))) {
        return "`git branch` that moves, renames or deletes a branch is never run unattended";
      }
    }
    if (cmd === "gh" && rest.includes("api")) {
      const methodAt = rest.findIndex((word) => word === "-X" || word === "--method");
      const method = methodAt >= 0 ? rest[methodAt + 1]?.toUpperCase() : rest.find((w) => w.startsWith("--method="))?.slice(9).toUpperCase();
      if ((method !== undefined && method !== "GET") || rest.some((word) => GH_API_BODY_FLAGS.has(word))) {
        return "`gh api` with a mutating method or a request body is never run unattended";
      }
    }
  }
  const rawGit = [text, ...readings].map((reading) => RAW_GIT.exec(reading)).find((found) => found !== null);
  if (rawGit) {
    return `\`git ${rawGit[1]}\` is never run unattended — the run's work stays on its own trigger branch for the operator`;
  }

  if (isPublishCommand(text) || [text, ...readings].some((reading) => RAW_PUBLISH.some((pattern) => pattern.test(reading)))) {
    return "publishing (push, release, PR merge, package publish) is never done unattended";
  }

  const lower = [text, ...readings, ...reading.writes].join("\n").toLowerCase();
  const marker = PROTECTED_TEXT_MARKERS.find((m) => lower.includes(m));
  if (marker !== undefined) {
    return `the command names \`${marker}\`, a file only the dispatcher or an operator writes (read it with read_file instead)`;
  }
  return undefined;
}

/** Why an unattended run may not apply `patch`, or undefined when the floor has no objection. */
export function unattendedPatchRefusal(patch: string): string | undefined {
  const targets = parsePatchTargets(patch);
  const hit = targets.find((target) => isUnattendedProtectedPath(target.path));
  if (hit !== undefined) {
    return `the patch writes \`${hit.path}\`, a file only the dispatcher or an operator writes`;
  }
  // A patch whose headers the parser could not read still names its paths in
  // `---`/`+++`/`diff --git` lines; refuse on those too rather than trust a
  // parse that found nothing.
  for (const line of patch.split(/\r?\n/)) {
    if (!/^(?:---|\+\+\+|diff --git) /.test(line)) continue;
    for (const word of line.split(/\s+/).slice(1)) {
      const candidate = word.replace(/^[ab]\//, "");
      if (isUnattendedProtectedPath(candidate)) {
        return `the patch writes \`${candidate}\`, a file only the dispatcher or an operator writes`;
      }
    }
  }
  return undefined;
}

/**
 * The floor, per tool call. `input` is the parsed tool input. Returns the
 * refusal reason, or undefined. Only `shell_exec` and `apply_patch` can reach
 * a forbidden effect in the unattended roster; any other non-read tool in it
 * has no objection here (the permission mode still governs it).
 */
export function unattendedRefusal(toolName: string, input: Record<string, unknown>): string | undefined {
  if (isUnattendedExcludedTool(toolName)) {
    return `\`${toolName}\` is not offered to an unattended run`;
  }
  if (toolName === "shell_exec") {
    return unattendedShellRefusal(typeof input["command"] === "string" ? input["command"] : "");
  }
  if (toolName === "apply_patch") {
    return unattendedPatchRefusal(typeof input["patch"] === "string" ? input["patch"] : "");
  }
  return undefined;
}
