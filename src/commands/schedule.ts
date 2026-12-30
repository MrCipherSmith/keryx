// Flow 295 (AC9): `keryx schedule …` — the operator's CLI over scheduled agent
// tasks. Everything here goes through `../trigger/schedules.ts`, the same
// service `/schedule`, `/schedules` and the `schedule_create` tool use, and every
// run lands in the one trigger ledger (`runs.jsonl`), so `keryx trigger status`
// and `keryx governance report` see scheduled runs with no second bookkeeping.
//
//   add      draft → print the confirmation card → confirm (TTY y/N, or --yes) → store + install
//   edit     the same card for the settings that change → confirm → sign again, keep the run history
//   list     name, cadence, enabled/paused, installed, next run, last outcome + cost, last report
//   show     one schedule: the card-like detail, its last runs, the latest report
//   pause    disable the timer and mark the entry disabled
//   resume   re-enable both
//   run      one pass now (`keryx trigger run <name>`)
//   remove   uninstall the timer (only keryx-written files) and delete the entry, after a confirmation
//   proposals, publish, discard   the results a working schedule prepared (`./schedule-proposals.ts`)

import { createInterface } from "node:readline/promises";
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { discardProposal, proposalsSubcommand, publishProposal, type PublishDeps } from "./schedule-proposals";
import { runTriggerOnce } from "./trigger";
import { scheduleDesktopCommand } from "./schedule-desktop";
import { defaultCheckCredential, defaultCheckEffort } from "./schedule-checks";
import { readTriggerRuns } from "../trigger/record";
import type { ScheduleBackend, ScheduleHost } from "../trigger/install";
import {
  confirmSchedule,
  confirmScheduleEdit,
  draftSchedule,
  draftScheduleEdit,
  editResultLine,
  findSchedule,
  listSchedules,
  pauseStoredSchedule,
  removeSchedule,
  resumeStoredSchedule,
  scheduleRequestOf,
  withScheduleChanges,
  type DraftContext,
  type ScheduleChanges,
  type ScheduleRequest,
  type ScheduleSummary,
  gateCardLines,
} from "../trigger/schedules";
import { GATE_SCRIPT_INTERPRETERS, type GateScriptInterpreter } from "../trigger/config";
import { isReasoningEffortLevel, REASONING_EFFORT_LEVELS } from "../lib/reasoning-effort";
import { cardSafe } from "../lib/card-safe";
import { describeOnce, localTime, ONCE_HINT, ONCE_LATE_LIMIT_DAYS } from "../trigger/once";
import { GRANTED_TOOL_CATALOGUE } from "../trigger/granted-tools";
import { WORK_PERMISSIONS, workCardLines, workPermissionLines, type WorkPermission, type WorkSource } from "../trigger/work-config";
import { sessionCardLines, sessionPermissionLines, type SessionPermission } from "../trigger/session-config";
import { digestStatus, digestStatusLines } from "../scheduler/digest-status";
import { digestEntries } from "../scheduler/digest-ticker";

/** Seams for tests. Production passes none. */
export interface ScheduleCommandDeps {
  readonly host?: ScheduleHost;
  readonly now?: () => Date;
  readonly confirm?: (question: string) => Promise<boolean>;
  readonly resolveProgram?: DraftContext["resolveProgram"];
  readonly accountOf?: DraftContext["accountOf"];
  /** Default: `providerHasUsableCredential` (`./trigger-dispatch`) — the same construction the dispatcher uses at run time. */
  readonly checkCredential?: DraftContext["checkCredential"];
  /** Default: the model's capability profile (`./schedule-checks`). */
  readonly checkEffort?: DraftContext["checkEffort"];
  readonly cwd?: string;
  /** The environment to read the agent-shell marker from (default `process.env`). */
  readonly env?: Record<string, string | undefined>;
  /** Both stdin and stdout are terminals. Default: `process.stdin.isTTY && process.stdout.isTTY` (flow 295 N1). */
  readonly isTerminal?: boolean;
  readonly publish?: PublishDeps;
}

/**
 * Flow 295 (N1): subcommands that ADD to what runs unattended (create, re-enable, run
 * now) need the operator at a real terminal, on both stdin and stdout, the way flow 299's
 * `flow confirm` does. An agent's `shell_exec`, an MCP or ACP client and a pipe have no
 * terminal, so `--yes` from any of them is refused whatever the command text looked
 * like to the approval floor. `remove` and `pause` only reduce what runs, so they need
 * no terminal (the approval floor still asks about them).
 */
const NEEDS_TERMINAL = new Set(["add", "edit", "resume", "run", "publish"]);

/** Subcommands that create, change or run a schedule, or decide what one prepared: never from inside an agent's shell (flow 295 F2). */
const OPERATOR_ONLY = new Set(["add", "edit", "remove", "pause", "resume", "run", "publish", "discard"]);

async function ttyConfirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`${question} [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

const NO_TERMINAL_REASON =
  "needs an interactive terminal on both stdin and stdout, and refuses to run from a pipe, an agent's shell, " +
  "an MCP or ACP client, or an unattended run (--yes included). Inside keryx shell, call the " +
  "schedule_create / schedule_edit / schedule_resume / schedule_run tool: the operator answers it as a card. Outside keryx shell, run this command in a terminal.";

const DECIDE_ELSEWHERE = "Only the operator decides about a result: run this command in your own terminal, or type /schedules proposals in Keryx Desktop.";

function flagValues(args: readonly string[], flag: string): string[] {
  const out: string[] = [];
  args.forEach((arg, i) => {
    if (arg === flag && args[i + 1] !== undefined) out.push(args[i + 1]!);
    else if (arg.startsWith(`${flag}=`)) out.push(arg.slice(flag.length + 1));
  });
  return out;
}

function flag(args: readonly string[], name: string): string | undefined {
  return flagValues(args, name).at(-1);
}

function hostFrom(args: readonly string[], deps: ScheduleCommandDeps): ScheduleHost {
  const backend = flag(args, "--backend");
  if (backend !== undefined && !["systemd", "launchd", "cron"].includes(backend)) {
    throw new Error(`--backend must be systemd, launchd or cron, not "${backend}"`);
  }
  return { ...deps.host, ...(backend !== undefined ? { backend: backend as ScheduleBackend } : {}) };
}

const USAGE = `keryx schedule — scheduled agent tasks that run in the background

Usage:
  keryx schedule add --name <name> --every "<cadence>" (--prompt "<task>" | --prompt-file <file>) \\
      --provider <p> --model <m> [--effort <level>] [--fallback-model <m> [--fallback-provider <p>]] \\
      [--allow push-branches,post-comments] [--rates <in>,<out>] [--ceiling <usd>] [--max-seconds 1800] \\
      [--sandbox] [--mode ask|trust|auto] [--network off|full|allowlist] \\
      [--domain example.com]... [--port 443]... [--tool <id>]... [--repo owner/name]... [--backend systemd|launchd|cron] \\
      [--gate <program> [--gate-arg <arg>]... [--gate-timeout <seconds>] [--gate-fallback-minutes N] [--gate-fail-on <regex>]... [--gate-only-new]] \\
      [--gate-script <file> [--gate-interpreter sh|bash|python3|node]] [--yes]
  keryx schedule add --digest --name <name> --every "<cadence>" \\
      --provider <p> --model <m> [--rates <in>,<out>] [--ceiling <usd>] \\
      [--repo owner/name]... [--topic <name>] [--memory-mb 512] [--max-seconds 600] [--yes]
  keryx schedule add --review-pr <pull request URL> --name <name> --every "<cadence>" \\
      --provider <p> --model <m> [--rates <in>,<out>] [--ceiling <usd>] \\
      [--budget-minutes N] [--budget-tokens N] [--stall-minutes N] [--max-seconds N] [--yes]
  keryx schedule add --work prs,issues,reviews --name <name> --every "<cadence>" \\
      --provider <p> --model <m> [--effort <level>] [--allow push-fixes,publish-reviews] [--repo owner/name] \\
      [--issue-label <label>] [--max-items 3] [--mode trust|auto] [--prompt "<notes>"] [--max-seconds 1800] [--yes]
  keryx schedule edit <name> [any flag of "add" except --name] [--session|--sandbox] [--no-allow] [--no-issue-label] [--no-gate] [--no-tools] [--no-effort] [--no-fallback] [--no-rates] [--no-ceiling] [--yes]
  keryx schedule list
  keryx schedule show <name>
  keryx schedule pause <name>
  keryx schedule resume <name>
  keryx schedule run <name>
  keryx schedule remove <name> [--yes]
  keryx schedule proposals [--all] [--json]
  keryx schedule publish <id>
  keryx schedule discard <id>

"add" prints a confirmation card: the cadence and next runs, the prompt, the runner and its
permission mode, the network mode, every granted tool with the binary and account it acts as, and
exactly what will be installed. Nothing is written until you confirm: y at the prompt, or
--yes. Without a TTY and without --yes it refuses.

"edit" changes a stored schedule: give only the flags to change. A list flag (--tool, --repo,
--domain) replaces the whole list. The card shows the settings that change, before and after;
your yes signs the new version. The run history stays, and so does a pause. Another provider or
model drops the old --rates and --effort, and a fallback that is now the same model. A granted program or gate file that changed on disk is pinned again.

--prompt-file reads the task from a file once; its text is stored, at most 20,000 characters.
--effort sets how much the model reasons, one of the levels this model accepts; without it the
model uses its own default.

Where it runs. By default a task runs in a new session of the project, in auto mode, with everything
your own sessions have there: settings, rules, skills, hooks, MCP servers, folios, subagents, the
network and the GitHub account selected for the project. It can change the project's files. Nobody is
there to answer, so whatever auto mode would still ask about is denied. The session stays in the
project: open it to read what happened or to go on. It sends nothing to GitHub unless --allow names it:
  push-branches   push to branches other than the default one, open and edit pull requests
  post-comments   post comments, and reviews as comments
No permission merges, pushes to the default branch, approves, releases or publishes. keryx reads the
commands to enforce this; a script or an MCP server that sends by itself is not seen.
--sandbox runs the task in a read-only copy of these abilities instead: no changes to the project, and
only the network and tools you grant. --mode, --network, --domain, --port, --tool and --repo belong to
the sandbox and choose it. A schedule created before project sessions existed stays in the sandbox;
"edit <name> --session" moves it, and "edit <name> --sandbox" moves it back.

Permission mode in the sandbox (--mode, default ask): what the unattended run may do. Nobody is there to answer a
prompt, so "ask" means every command that would need approval is DENIED (read-only calls and granted
tools still run); "trust" runs non-destructive commands in the sandbox; "auto" runs every command in
the sandbox except those that touch credentials or hit another hard floor.
Cost is REPORTED, never a limit. --rates (USD per million tokens in,out) only prices each run's report; without
it, or when the provider reports no token usage, the report says "cost unknown". --ceiling is
informational: a run over it is reported "over the ceiling" and is never stopped or refused.

Fallback (--fallback-model, with --fallback-provider when it is another provider): does the run
when the schedule's own model did not answer or its key was not accepted. The report says which
model worked. Without it such a run fails.

A failed run is told once, by a notification on this machine and in Telegram when it is
connected (\`keryx serve\` sends it), and not again until a run succeeds. \`list\` shows FAILING.

Cadence: a 5-field cron expression, "every N hours", "every N minutes", "hourly",
"daily at HH:MM", "weekdays at HH:MM", "every monday and friday at HH:MM", or a part of the
day: "every 10 minutes from 09:00 to 21:00 on weekdays" (last run 20:50; the days are optional).
One run instead of a repeating one: ${ONCE_HINT}
(local time, at most a year ahead). Its timer is removed after the run; the report stays in the
list. If the machine was off, the run may start up to ${ONCE_LATE_LIMIT_DAYS} days late, and never later.
Granted tools (run by keryx OUTSIDE the sandbox with your credentials; the model sees
only redacted output): ${GRANTED_TOOL_CATALOGUE.map((s) => s.id).join(", ")}.
Network: "off" (default), "full" (the host's whole network) or "allowlist" (the agent's
shell reaches only --domain names, through a loopback proxy keryx runs; Linux only).
"allowlist" governs ONLY the agent's own shell_exec commands inside the sandbox — the
model call and every granted tool already run outside the sandbox on your network.
The allowlist restricts host AND port: 443 (CONNECT/HTTPS) and 80 (plain HTTP) by
default, or exactly the --port list when you give one (applies to every --domain).

Gate (--gate): a command keryx runs before each model turn to find work, OUTSIDE the
sandbox, as you, from an empty directory, with no shell (--gate-arg passes each argument
verbatim; write --gate-arg=-x for one that starts with "-"). Its program, and every file an
argument names (/path, --flag=/path, -f/path), are pinned and signed with the schedule:
editing or swapping them refuses the run, and so does a file that appears later at a path
an argument names — a gate may not create or rewrite its argument files. An argument may
not name a directory or device (/dev/null aside), a path inside this project, or a relative
path with "..". Empty output skips the run ("skipped-no-work", no model call); each output
line is a work item handed to the turn, and a "handled: <item>" line removes that item.
Limits: --gate-timeout (default 600 s), 64 KB of output and 1 MB of stderr; a process the
gate leaves behind never extends the wait. A network or credential failure (HTTP 401/403,
ECONNREFUSED, …) starts nothing; any other failure (exit code, timeout, output cap, a
--gate-fail-on match) starts one full run at most once per --gate-fallback-minutes
(default 60).
--gate-script <file> takes the text of a short script instead of a program. keryx copies it
into the signed schedule and prints it in full on the card; the file is not needed afterwards.
--gate-only-new starts a turn only for lines no earlier run finished with. A line the gate
stops printing is forgotten, so a condition that comes back counts as new.

"add --digest" creates a GitHub and board digest instead of a free-form task. It reads open
issues and PRs, reviews waiting for you and failed CI for each --repo (default: this
project's GitHub repository, from its git remote) through read-only gh tools, plus the flow board's product index, and
sends what changed, what is stuck and what needs your decision to Telegram: into this
project's remote session topic, or the "Digest" topic (--topic renames it) when there is
none. It needs no --prompt. \`keryx serve\` runs it; there is no OS timer, so keep serve
running. The first run is a baseline and reports no changes. --max-seconds and --memory-mb are
its per-run limits; --ceiling is informational (it only relates to the optional model summary).

"add --review-pr" schedules an autonomous review of one pull request: each fire runs
\`keryx review run --autonomous\` (profile review-autonomous) with nobody at the keyboard. A
second fire on the same PR head reuses the finished review, and one that finds the first still
running refuses. --budget-minutes and --budget-tokens stop a run at a safe point; --stall-minutes
(default 10) stops one that makes no progress. It needs no --prompt and uses the OS timer.

"add --work" schedules a task that works on code in one repository (default: this project's own).
Each fire asks GitHub what is new, with no model call, and works on at most --max-items of it:
  prs      your open pull requests: merge conflicts, failed CI, review comments from people with write access
  issues   open issues assigned to you (--issue-label narrows them) that no open pull request closes
  reviews  pull requests that ask for your review
A fix is made in its own checkout, inside the sandbox with no network, and kept as a commit on a
local branch. A review is kept as a draft. By default nothing is sent: "proposals" lists what waits,
"publish" shows one result in full, asks, and sends it, and "discard" drops it.
--allow lets this one schedule send without asking: push-fixes (to the branch of your own pull
request) and publish-reviews (as a comment, in your name). Opening a pull request for an issue
always waits for "publish". No permission merges or pushes to the default branch.
"edit" changes any of this: --allow replaces the whole list, and --no-allow takes every permission away.

Keryx runs no daemon for ordinary schedules. The OS scheduler (systemd --user, launchd, or cron) calls
\`keryx trigger run <name>\`. The machine must be on. systemd and launchd catch up one
missed run after a boot or wake; cron does not. Without linger, a systemd --user timer
does not run while you are logged out, and keryx never enables linger for you.
`;

export async function scheduleCommand(args: string[], deps: ScheduleCommandDeps = {}): Promise<void> {
  const sub = args[0];
  const cwd = deps.cwd ?? process.cwd();
  // Flow 295 (F2): `shell_exec` children carry KERYX_TOOL_CALL=1. A schedule is
  // created or changed only by the operator, at a terminal or through the shell's
  // card. `--yes` from an agent's shell would skip that card, so it is refused.
  if (sub !== undefined && OPERATOR_ONLY.has(sub) && (deps.env ?? process.env)["KERYX_TOOL_CALL"] === "1") {
    if (sub === "publish" || sub === "discard") {
      console.error(`keryx schedule ${sub}: refused inside an agent's shell (KERYX_TOOL_CALL=1). ${DECIDE_ELSEWHERE}`);
      process.exitCode = 1;
      return;
    }
    console.error(
      `keryx schedule ${sub}: refused inside an agent's shell (KERYX_TOOL_CALL=1). A schedule is created or changed only by ` +
        "the operator. Inside keryx shell, call the schedule_create / schedule_edit / schedule_resume / schedule_run / schedule_pause / schedule_remove tool: the operator answers it as a card. Outside keryx shell, run this command in a terminal.",
    );
    process.exitCode = 1;
    return;
  }
  if (sub !== undefined && NEEDS_TERMINAL.has(sub) && !args.includes("--help")) {
    const terminal = deps.isTerminal ?? (process.stdin.isTTY === true && process.stdout.isTTY === true);
    if (!terminal) {
      console.error(`keryx schedule ${sub}: ${sub === "publish" ? `needs an interactive terminal on both stdin and stdout. ${DECIDE_ELSEWHERE}` : NO_TERMINAL_REASON}`);
      process.exitCode = 1;
      return;
    }
  }
  try {
    switch (sub) {
      case undefined:
      case "--help":
      case "-h":
        console.log(USAGE);
        return;
      case "desktop":
        return await scheduleDesktopCommand();
      case "add":
        return await addSubcommand(cwd, args.slice(1), deps);
      case "edit":
        return await editSubcommand(cwd, args.slice(1), deps);
      case "list":
        return await listSubcommand(cwd, hostFrom(args, deps), deps);
      case "show":
        return await showSubcommand(cwd, args[1], hostFrom(args, deps), deps);
      case "pause":
        return await simpleAction(cwd, args[1], "pause", async (name) => pauseStoredSchedule(cwd, name, hostFrom(args, deps)));
      case "resume":
        return await simpleAction(cwd, args[1], "resume", async (name) => resumeStoredSchedule(cwd, name, hostFrom(args, deps), deps.now?.()));
      case "run": {
        const name = args[1];
        if (name === undefined) throw new Error("usage: keryx schedule run <name>");
        await runTriggerOnce(cwd, name, {}, { scheduleOnly: true });
        return;
      }
      case "remove":
        return await removeSubcommand(cwd, args.slice(1), deps);
      case "proposals":
        return await proposalsSubcommand(cwd, args.slice(1));
      case "publish":
        return await publishSubcommand(cwd, args[1], deps);
      case "discard": {
        if (args[1] === undefined) throw new Error("usage: keryx schedule discard <id>");
        const { id } = await discardProposal(cwd, args[1]);
        console.log(`keryx schedule discard: ${id} dropped. Nothing was sent.`);
        return;
      }
      default:
        console.error(`Unknown schedule command: ${sub}. See \`keryx schedule --help\`.`);
        process.exitCode = 1;
        return;
    }
  } catch (error) {
    console.error(`keryx schedule ${sub}: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}

function numberFlag(args: readonly string[], name: string): number | undefined {
  const raw = flag(args, name);
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number, not "${raw}"`);
  return value;
}

/** The text of `--prompt` or `--prompt-file`; `given` is a prompt the caller already has verbatim. */
function promptFrom(args: readonly string[], given: string | undefined): string | undefined {
  const file = flag(args, "--prompt-file");
  if (args.includes("--prompt-file") && file === undefined) throw new Error("--prompt-file needs the file to read");
  const inline = given ?? flag(args, "--prompt");
  if (file === undefined) return inline;
  if (inline !== undefined) throw new Error("--prompt-file replaces the prompt text: give one or the other");
  return readFileSync(file, "utf8").replace(/^\uFEFF/, "").trim();
}

const names = (args: readonly string[], name: string): boolean => args.some((arg) => arg === name || arg.startsWith(`${name}=`));

/** The `work` settings `args` name. `--no-allow` and `--no-issue-label` are an empty list and an empty label. `draftSchedule` refuses a name it does not know. */
function workFromArgs(args: readonly string[]): Partial<NonNullable<ScheduleRequest["work"]>> {
  const list = (name: string): string[] | undefined => {
    if (!names(args, name)) return undefined;
    const values = flagValues(args, name).flatMap((t) => t.split(",")).map((t) => t.trim()).filter((t) => t.length > 0);
    if (values.length === 0 || values.some((value) => value.startsWith("--"))) throw new Error(`${name} needs a value${name === "--allow" ? "; to allow nothing, leave it out, or give --no-allow on an edit" : ""}`);
    return values;
  };
  const sources = list("--work");
  const allow = list("--allow");
  const maxItems = numberFlag(args, "--max-items");
  const issueLabel = flag(args, "--issue-label");
  if (allow !== undefined && args.includes("--no-allow")) throw new Error("give either --allow or --no-allow");
  if (issueLabel !== undefined && args.includes("--no-issue-label")) throw new Error("give either --issue-label or --no-issue-label");
  return {
    ...(sources !== undefined ? { sources: sources as WorkSource[] } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
    ...(issueLabel !== undefined ? { issueLabel } : args.includes("--no-issue-label") ? { issueLabel: "" } : {}),
    ...(allow !== undefined ? { allow: allow as WorkPermission[] } : args.includes("--no-allow") ? { allow: [] } : {}),
  };
}

/**
 * The settings `args` name, and nothing they leave out: `add` makes a request of them, `edit` lays them
 * over the stored schedule. `prompt` is the task text when the caller has it apart from the flags;
 * `ownProvider` is the stored provider, which a fallback model without a provider of its own takes.
 */
function settingsFromArgs(args: readonly string[], prompt?: string, ownProvider?: string): ScheduleChanges {
  const isDigest = args.includes("--digest");
  const reviewRef = flag(args, "--review-pr");
  if (args.includes("--review-pr") && reviewRef === undefined) throw new Error("--review-pr needs a pull request URL");
  if (isDigest && reviewRef !== undefined) throw new Error("--digest and --review-pr cannot be combined");
  const work = workFromArgs(args);
  if (work.sources !== undefined && (isDigest || reviewRef !== undefined)) throw new Error("--work cannot be combined with --digest or --review-pr");
  const cadence = flag(args, "--every") ?? flag(args, "--cron");
  const text = promptFrom(args, prompt);
  const provider = flag(args, "--provider");
  const model = flag(args, "--model");
  const effort = flag(args, "--effort");
  if (effort !== undefined && !isReasoningEffortLevel(effort)) throw new Error(`--effort must be one of ${REASONING_EFFORT_LEVELS.join(", ")}`);
  const ratesRaw = flag(args, "--rates");
  const [inRate, outRate] = ratesRaw === undefined ? [undefined, undefined] : ratesRaw.split(",").map(Number);
  if (ratesRaw !== undefined && !(Number.isFinite(inRate) && Number.isFinite(outRate))) throw new Error('--rates must be "<in>,<out>" USD per million tokens');
  const fallbackProvider = flag(args, "--fallback-provider");
  const fallbackModel = flag(args, "--fallback-model");
  if (fallbackProvider !== undefined && fallbackModel === undefined) throw new Error("--fallback-provider needs --fallback-model <model>");
  const mode = flag(args, "--mode");
  if (mode !== undefined && mode !== "ask" && mode !== "trust" && mode !== "auto") throw new Error('--mode must be "ask", "trust" or "auto"');
  const network = flag(args, "--network");
  if (network !== undefined && network !== "off" && network !== "full" && network !== "allowlist") {
    throw new Error('--network must be "off", "full" or "allowlist"');
  }
  const tools = flagValues(args, "--tool").flatMap((t) => t.split(",")).filter((t) => t.length > 0);
  const repos = flagValues(args, "--repo").flatMap((t) => t.split(",")).filter((t) => t.length > 0);
  const domains = flagValues(args, "--domain").flatMap((t) => t.split(",")).filter((t) => t.length > 0);
  const portStrings = flagValues(args, "--port").flatMap((t) => t.split(",")).filter((t) => t.length > 0);
  const ports = portStrings.map((p) => Number(p));
  if (ports.some((p) => !Number.isInteger(p) || p < 1 || p > 65535)) {
    throw new Error("--port must be an integer 1-65535 (repeatable, or comma-separated)");
  }
  const ceilingUsd = numberFlag(args, "--ceiling");
  const maxSeconds = numberFlag(args, "--max-seconds");
  const memoryMb = numberFlag(args, "--memory-mb");
  const topic = flag(args, "--topic");
  const budgetMinutes = numberFlag(args, "--budget-minutes");
  const budgetTokens = numberFlag(args, "--budget-tokens");
  const stallMinutes = numberFlag(args, "--stall-minutes");
  const gateProgram = flag(args, "--gate");
  if (args.includes("--gate") && gateProgram === undefined) throw new Error("--gate needs the program to run");
  // An argument that starts with "-" must be written `--gate-arg=<arg>`: the space form would
  // leave it in argv, where `--gate-arg --yes` would also read as this command's own --yes.
  const dashed = args.findIndex((arg, i) => arg === "--gate-arg" && (args[i + 1] ?? "").startsWith("-"));
  if (dashed >= 0) throw new Error(`write --gate-arg=${args[dashed + 1]} for a gate argument that starts with "-"`);
  const gateArgs = flagValues(args, "--gate-arg");
  const gateTimeout = numberFlag(args, "--gate-timeout");
  const gateFallback = numberFlag(args, "--gate-fallback-minutes");
  const gateFailOn = flagValues(args, "--gate-fail-on");
  const gateScript = flag(args, "--gate-script");
  if (args.includes("--gate-script") && gateScript === undefined) throw new Error("--gate-script needs the script file to read");
  const gateInterpreter = flag(args, "--gate-interpreter");
  if (gateInterpreter !== undefined && !(GATE_SCRIPT_INTERPRETERS as readonly string[]).includes(gateInterpreter)) {
    throw new Error(`--gate-interpreter must be one of ${GATE_SCRIPT_INTERPRETERS.join(", ")}`);
  }
  const gateOnlyNew = args.includes("--gate-only-new");
  if (gateScript !== undefined && (gateProgram !== undefined || gateArgs.length > 0)) throw new Error("--gate-script replaces --gate and --gate-arg: give one or the other");
  if (gateInterpreter !== undefined && gateScript === undefined) throw new Error("--gate-interpreter belongs to --gate-script <file>");
  const gate = {
    ...(gateScript !== undefined ? { script: { text: readFileSync(gateScript, "utf8"), ...(gateInterpreter !== undefined ? { interpreter: gateInterpreter as GateScriptInterpreter } : {}) } } : {}),
    ...(gateProgram !== undefined ? { command: [gateProgram, ...gateArgs] } : {}),
    ...(gateOnlyNew ? { onlyNew: true } : {}),
    ...(gateTimeout !== undefined ? { timeoutSeconds: gateTimeout } : {}),
    ...(gateFallback !== undefined ? { fallbackIntervalMinutes: gateFallback } : {}),
    ...(gateFailOn.length > 0 ? { failOn: gateFailOn } : {}),
  };
  if (gateProgram === undefined && gateArgs.length > 0) throw new Error("--gate-arg belongs to a gate program: add --gate <program>");
  const review = {
    ...(reviewRef !== undefined ? { ref: reviewRef } : {}),
    ...(budgetMinutes !== undefined ? { budgetMinutes } : {}),
    ...(budgetTokens !== undefined ? { budgetTokens } : {}),
    ...(stallMinutes !== undefined ? { stallMinutes } : {}),
  };
  const digest = { ...(topic !== undefined ? { topic } : {}), ...(memoryMb !== undefined ? { memoryLimitMb: memoryMb } : {}) };
  return {
    ...(cadence !== undefined ? { cadence } : {}),
    ...(text !== undefined ? { prompt: text } : {}),
    ...(provider !== undefined ? { provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(fallbackModel !== undefined ? { fallback: { provider: fallbackProvider ?? provider ?? ownProvider ?? "", model: fallbackModel } } : {}),
    ...(inRate !== undefined && outRate !== undefined ? { rates: { inputUsdPerMTok: inRate, outputUsdPerMTok: outRate } } : {}),
    ...(ceilingUsd !== undefined ? { ceilingUsd } : {}),
    ...(maxSeconds !== undefined ? { maxSeconds } : {}),
    ...(mode !== undefined ? { permissionMode: mode } : {}),
    ...(network !== undefined ? { network } : {}),
    ...(tools.length > 0 ? { tools } : {}),
    ...(repos.length > 0 ? { repos } : {}),
    ...(domains.length > 0 ? { domains } : {}),
    ...(ports.length > 0 ? { ports } : {}),
    ...(isDigest || Object.keys(digest).length > 0 ? { digest } : {}),
    // Without a pull request these are only valid laid over a stored review; `add` refuses them.
    ...(Object.keys(review).length > 0 ? { review: review as NonNullable<ScheduleRequest["review"]> } : {}),
    ...(Object.keys(gate).length > 0 ? { gate } : {}),
    // The same for these without `--work`.
    ...(Object.keys(work).length > 0 ? { work: work as NonNullable<ScheduleRequest["work"]> } : {}),
  };
}

const SANDBOX_FLAGS = ["--mode", "--network", "--domain", "--port", "--tool", "--repo"];

/** Takes `--allow` out of `settings.work`, where it is read, when it cannot be meant for work on code. */
function allowOf(settings: ScheduleChanges): { readonly allow?: readonly SessionPermission[]; readonly rest: ScheduleChanges } {
  const { work, ...others } = settings;
  if (work == null) return { rest: settings };
  const { allow, ...otherWork } = work;
  if (allow?.some((entry) => (WORK_PERMISSIONS as readonly string[]).includes(entry))) throw new Error(`${WORK_PERMISSIONS.join(" and ")} belong to a schedule that works on code (add --work prs,issues,reviews), and this schedule is not one`);
  return {
    ...(allow !== undefined ? { allow: allow as unknown as readonly SessionPermission[] } : {}),
    rest: Object.keys(otherWork).length > 0 ? { ...others, work: otherWork as NonNullable<ScheduleRequest["work"]> } : others,
  };
}

/** Which place to run in `args` choose, if any. */
function placeFromArgs(args: readonly string[]): "session" | "sandbox" | undefined {
  if (args.includes("--session") && args.includes("--sandbox")) throw new Error("give either --session or --sandbox");
  const grants = SANDBOX_FLAGS.filter((name) => names(args, name));
  if (args.includes("--session") && grants.length > 0) throw new Error(`${grants.join(", ")} belong to the sandbox: a task in a project session has the project's own tools, network and GitHub account`);
  return args.includes("--session") ? "session" : args.includes("--sandbox") || grants.length > 0 ? "sandbox" : undefined;
}

const ALLOW_NEEDS_SESSION = "--allow belongs to a task in a project session or to one that works on code; a task in the sandbox sends nothing";

/** Parse `keryx schedule add` flags into a request. Missing required flags are reported together. */
export function requestFromArgs(args: readonly string[], prompt?: string): ScheduleRequest {
  const isDigest = args.includes("--digest");
  const isReview = args.includes("--review-pr");
  const isWork = names(args, "--work");
  const ordinary = !isDigest && !isReview && !isWork;
  const given = settingsFromArgs(args, prompt);
  const { allow, rest: settings } = ordinary ? allowOf(given) : { allow: undefined, rest: given };
  if (!ordinary && (args.includes("--session") || args.includes("--sandbox"))) throw new Error("--session and --sandbox belong to an ordinary task, not to --digest, --review-pr or --work");
  const session = ordinary && placeFromArgs(args) !== "sandbox";
  if (ordinary && !session && allow !== undefined) throw new Error(ALLOW_NEEDS_SESSION);
  const missing = [
    ...(flag(args, "--name") === undefined ? ["--name"] : []),
    ...(settings.prompt === undefined && !isDigest && !isReview && !isWork ? ["--prompt (or --prompt-file)"] : []),
    ...(settings.provider === undefined ? ["--provider"] : []),
    ...(settings.model === undefined ? ["--model"] : []),
    ...(settings.cadence === undefined ? ["--every (or --cron)"] : []),
  ];
  if (missing.length > 0) throw new Error(`missing ${missing.join(", ")} — see \`keryx schedule --help\``);
  if (settings.digest !== undefined && !isDigest) throw new Error("--topic and --memory-mb belong to a digest: add --digest");
  if (settings.review !== undefined && !isReview) throw new Error("--budget-minutes, --budget-tokens and --stall-minutes belong to a review: add --review-pr <url>");
  if (settings.work !== undefined && !isWork) throw new Error("--issue-label and --max-items belong to a schedule that works on code: add --work prs,issues,reviews");
  if (settings.gate != null && settings.gate.command === undefined && settings.gate.script === undefined) {
    throw new Error("--gate-arg, --gate-timeout, --gate-fallback-minutes, --gate-fail-on and --gate-only-new belong to a gate: add --gate <program> or --gate-script <file>");
  }
  return { prompt: "", ...(session ? { session: { allow: allow ?? [] } } : { tools: [], repos: [] }), ...settings, name: flag(args, "--name")! } as ScheduleRequest;
}

/** What `--no-<setting>` clears on an edit. */
const CLEARED_BY: Readonly<Record<string, ScheduleChanges>> = {
  "--no-gate": { gate: null },
  "--no-rates": { rates: null },
  "--no-ceiling": { ceilingUsd: null },
  "--no-effort": { effort: null },
  "--no-fallback": { fallback: null },
  "--no-tools": { tools: [], repos: [] },
};

/** The stored schedule `name` as a request: what an edit starts from, and what an editor opens filled in. */
export function storedScheduleRequest(projectRoot: string, name: string): ScheduleRequest {
  return scheduleRequestOf(findSchedule(projectRoot, name));
}

/** What an edit's flags change about where an ordinary task runs and what it may send. */
function sessionChange(current: ScheduleRequest, args: readonly string[], allow: readonly SessionPermission[] | undefined): ScheduleChanges {
  const place = placeFromArgs(args);
  if (current.session !== undefined && place === "sandbox" && !args.includes("--sandbox")) {
    throw new Error("this task runs in a project session, which has the project's own tools, network and GitHub account. Add --sandbox to move it to the read-only sandbox");
  }
  const session = place === "session" || (place === undefined && current.session !== undefined);
  if (!session) {
    if (allow !== undefined) throw new Error(`${ALLOW_NEEDS_SESSION}. Add --session to move this task to a project session`);
    return current.session !== undefined ? { session: null } : {};
  }
  return current.session === undefined || allow !== undefined ? { session: { allow: allow ?? current.session?.allow ?? [] } } : {};
}

/** `keryx schedule edit <name>` flags laid over the stored schedule. */
export function editedRequest(current: ScheduleRequest, args: readonly string[], prompt?: string): ScheduleRequest {
  const ordinary = current.digest === undefined && current.review === undefined && current.work === undefined;
  const given = settingsFromArgs(args, prompt, current.provider);
  const { allow, rest } = ordinary ? allowOf(given) : { allow: undefined, rest: given };
  const settings: ScheduleChanges = ordinary ? { ...rest, ...sessionChange(current, args, allow) } : rest;
  if (!ordinary && (args.includes("--session") || args.includes("--sandbox"))) throw new Error("--session and --sandbox belong to an ordinary task, and this schedule is a digest, a review or work on code");
  if (args.includes("--name")) throw new Error("a schedule cannot be renamed — its timer and run history go by the name");
  if (settings.digest !== undefined && current.digest === undefined) throw new Error("--digest, --topic and --memory-mb belong to a digest, and this schedule is not one");
  if (settings.review !== undefined && current.review === undefined) throw new Error("--review-pr and its budgets belong to a review, and this schedule is not one");
  if (settings.work !== undefined && current.work === undefined) throw new Error("--work, --issue-label and --max-items belong to a schedule that works on code, and this schedule is not one");
  if (settings.gate !== undefined && current.gate === undefined && settings.gate?.command === undefined && settings.gate?.script === undefined) {
    throw new Error("this schedule has no gate: add --gate <program> or --gate-script <file>");
  }
  const cleared = Object.entries(CLEARED_BY).filter(([name]) => args.includes(name)).map(([, change]) => change);
  return withScheduleChanges(current, Object.assign({}, ...cleared, settings) as ScheduleChanges);
}

function draftContext(projectRoot: string, host: ScheduleHost, deps: ScheduleCommandDeps): DraftContext {
  return {
    projectRoot,
    host,
    checkCredential: deps.checkCredential ?? defaultCheckCredential,
    checkEffort: deps.checkEffort ?? defaultCheckEffort,
    ...(deps.now !== undefined ? { now: deps.now } : {}),
    ...(deps.resolveProgram !== undefined ? { resolveProgram: deps.resolveProgram } : {}),
    ...(deps.accountOf !== undefined ? { accountOf: deps.accountOf } : {}),
  };
}

async function addSubcommand(cwd: string, args: string[], deps: ScheduleCommandDeps): Promise<void> {
  const request = requestFromArgs(args);
  const host = hostFrom(args, deps);
  const drafted = await draftSchedule(request, draftContext(cwd, host, deps));
  if (!drafted.ok) {
    console.error("keryx schedule add: refused —");
    for (const problem of drafted.problems) console.error(`  - ${problem}`);
    process.exitCode = 1;
    return;
  }
  for (const line of drafted.draft.card) console.log(line);
  const yes = args.includes("--yes");
  const isDigest = request.digest !== undefined;
  const confirmed = yes || (await (deps.confirm ?? ttyConfirm)(isDigest ? "Create this digest schedule?" : "Create this schedule and install its timer?"));
  if (!confirmed) {
    console.log("keryx schedule add: not confirmed — nothing was written or installed.");
    if (!yes && !process.stdin.isTTY && deps.confirm === undefined) process.exitCode = 1;
    return;
  }
  const created = await confirmSchedule(cwd, drafted.draft, host, deps.now?.());
  console.log(
    isDigest
      ? `keryx schedule add: digest "${created.name}" stored. \`keryx serve\` runs it on its schedule (no OS timer was installed); the first run is a baseline.`
      : `keryx schedule add: "${created.name}" stored and installed (${created.backend}: ${created.unit}).`,
  );
}

function formatSummary(s: ScheduleSummary): string {
  const digest = s.entry.action.digest !== undefined;
  const { review, work } = s.entry.action;
  const last =
    s.last === undefined
      ? "never ran"
      : `${s.last.outcome}${s.last.refusal !== undefined ? ` (${s.last.refusal})` : ""} at ${localTime(new Date(s.last.at))}${s.last.usd !== undefined ? `, $${s.last.usd.toFixed(4)}` : ""}`;
  const once = s.once;
  const timer = digest ? "runs in keryx serve" : s.installed ? "installed" : once !== undefined && once.state !== "waiting" ? "timer removed" : "NOT installed";
  const failing =
    s.failing === undefined ? "" : s.failing.runs > 0 ? `  FAILING since ${localTime(new Date(s.failing.since))} (${s.failing.runs} run(s), ${s.failing.kind})` : `  on its FALLBACK model since ${localTime(new Date(s.failing.since))}`;
  return (
    `  - ${s.name}${digest ? " (digest)" : ""}${review !== undefined ? ` (review ${review.ref})` : ""}${work !== undefined ? ` (work ${work.sources.join(",")})` : ""}  [${s.enabled ? "enabled" : "paused"}]  ${once !== undefined ? `once at ${describeOnce(once.at)}` : `cron "${s.cron}"`}  ${timer}` +
    `  next: ${s.nextRun !== undefined ? localTime(s.nextRun) : (once !== undefined ? once.state : "—")}  last: ${last}${failing}  report: ${s.reportPath ?? "none yet"}`
  );
}

async function listSubcommand(cwd: string, host: ScheduleHost, deps: ScheduleCommandDeps): Promise<void> {
  const rows = await listSchedules(cwd, { host, ...(deps.now !== undefined ? { now: deps.now } : {}) });
  if (rows.length === 0) {
    console.log("keryx schedule list: no schedules. Create one with `keryx schedule add` or /schedule in `keryx shell`.");
    return;
  }
  console.log(`keryx schedule list (${rows.length}):`);
  for (const row of rows) {
    console.log(formatSummary(row));
    const status = await digestStatus(cwd, row);
    if (status !== undefined) for (const line of digestStatusLines(status)) console.log(`      ${line}`);
  }
}

async function showSubcommand(cwd: string, name: string | undefined, host: ScheduleHost, deps: ScheduleCommandDeps): Promise<void> {
  if (name === undefined) throw new Error("usage: keryx schedule show <name>");
  const row = (await listSchedules(cwd, { host, ...(deps.now !== undefined ? { now: deps.now } : {}) })).find((r) => r.name === name);
  if (row === undefined) throw new Error(`no schedule named "${name}"`);
  const a = row.entry.action;
  console.log(formatSummary(row));
  const status = await digestStatus(cwd, row);
  if (status !== undefined) for (const line of digestStatusLines(status)) console.log(`    ${line}`);
  else {
    const [first, ...more] = a.prompt.split("\n");
    console.log(more.length === 0 ? `    prompt: ${cardSafe(first!)}` : ["    prompt:", ...[first!, ...more].map((line) => `      ${cardSafe(line)}`)].join("\n"));
  }
  console.log(`    runner: ${a.dispatch.provider}/${a.dispatch.model}${a.dispatch.effort !== undefined ? `, reasoning effort ${a.dispatch.effort}` : ""}${a.dispatch.fallback !== undefined ? ` (fallback ${a.dispatch.fallback.provider}/${a.dispatch.fallback.model})` : ""}, permission mode ${a.dispatch.permissionMode}, ${a.dispatch.ceilingUsd === undefined ? "no ceiling" : `ceiling $${a.dispatch.ceilingUsd} (informational)`}, max ${a.dispatch.maxSeconds}s`);
  if (a.session !== undefined) for (const line of [...sessionCardLines(), ...sessionPermissionLines(a.session.allow)]) console.log(`    ${cardSafe(line)}`);
  else console.log(
    `    network: ${a.grants.network}${a.grants.network === "allowlist" ? ` [${a.grants.domains.join(", ")}] port ${a.grants.ports !== undefined && a.grants.ports.length > 0 ? a.grants.ports.join("/") : "443/80 default"}` : ""}; ` +
      `granted tools: ${a.grants.tools.join(", ") || "none"}; repos: ${a.grants.repos.join(", ") || "none"}`,
  );
  if (a.work !== undefined) for (const line of [...workCardLines(a.work), ...workPermissionLines(a.work.allow)]) console.log(`    ${cardSafe(line)}`);
  if (a.gate !== undefined) for (const line of gateCardLines(a.gate)) console.log(`    ${cardSafe(line)}`);
  const read = await readTriggerRuns(cwd);
  const runs = read.state === "present" ? read.records.filter((r) => r.trigger === name && r.outcome !== "reserved").slice(-5) : [];
  for (const r of runs) console.log(`    run ${r.at}: ${r.outcome}${r.agentTask?.refusal ? ` (${r.agentTask.refusal})` : ""} — ${r.detail}`);
  if (row.reportPath !== undefined) {
    console.log(`\n--- ${row.reportPath} ---`);
    console.log(await readFile(path.join(cwd, row.reportPath), "utf8").catch(() => "(the report could not be read)"));
  }
}

async function publishSubcommand(cwd: string, id: string | undefined, deps: ScheduleCommandDeps): Promise<void> {
  if (id === undefined) throw new Error("usage: keryx schedule publish <id>");
  const sent = await publishProposal(cwd, id, {
    by: "operator",
    confirm: async (title, lines) => {
      for (const line of lines) console.log(line);
      return (deps.confirm ?? ttyConfirm)(title);
    },
  }, deps.publish);
  console.log(sent === undefined ? "keryx schedule publish: not confirmed — nothing was sent." : `keryx schedule publish: ${sent.id} sent. ${sent.resultUrl ?? ""}`);
}

async function simpleAction(cwd: string, name: string | undefined, verb: string, action: (name: string) => Promise<void>): Promise<void> {
  if (name === undefined) throw new Error(`usage: keryx schedule ${verb} <name>`);
  const digest = digestEntries(cwd).some((e) => e.name === name);
  await action(name);
  console.log(
    digest
      ? `keryx schedule ${verb}: digest "${name}" ${verb === "pause" ? "paused (serve will not run it; a message already queued is still delivered)" : "resumed (serve runs it from the next cron time)"}.`
      : `keryx schedule ${verb}: "${name}" ${verb === "pause" ? "paused (timer disabled, entry disabled)" : "resumed (timer enabled)"}.`,
  );
}

async function editSubcommand(cwd: string, args: string[], deps: ScheduleCommandDeps): Promise<void> {
  const name = args[0];
  if (name === undefined || name.startsWith("-")) throw new Error("usage: keryx schedule edit <name> [the flags of `add` to change] [--yes]");
  const flags = args.slice(1);
  const host = hostFrom(flags, deps);
  const drafted = await draftScheduleEdit(name, editedRequest(storedScheduleRequest(cwd, name), flags), draftContext(cwd, host, deps));
  if (!drafted.ok) {
    console.error("keryx schedule edit: refused —");
    for (const problem of drafted.problems) console.error(`  - ${problem}`);
    process.exitCode = 1;
    return;
  }
  for (const line of drafted.draft.card) console.log(line);
  const yes = flags.includes("--yes");
  if (!yes && !(await (deps.confirm ?? ttyConfirm)(`Change schedule "${name}"?`))) {
    console.log("keryx schedule edit: not confirmed — nothing was changed.");
    return;
  }
  console.log(`keryx schedule edit: ${editResultLine(await confirmScheduleEdit(cwd, drafted.draft, host, deps.now?.()))}`);
}

async function removeSubcommand(cwd: string, args: string[], deps: ScheduleCommandDeps): Promise<void> {
  const name = args[0];
  if (name === undefined) throw new Error("usage: keryx schedule remove <name> [--yes]");
  const yes = args.includes("--yes");
  const confirmed = yes || (await (deps.confirm ?? ttyConfirm)(`Remove schedule "${name}" and uninstall its timer?`));
  if (!confirmed) {
    console.log("keryx schedule remove: not confirmed — nothing was changed.");
    if (!yes && !process.stdin.isTTY && deps.confirm === undefined) process.exitCode = 1;
    return;
  }
  const result = await removeSchedule(cwd, name, hostFrom(args, deps));
  console.log(`keryx schedule remove: "${name}" removed${result.removed.length > 0 ? ` (${result.removed.join(", ")})` : ""}.`);
  if (result.skipped.length > 0) {
    console.log(`  left untouched (not written by keryx for this project): ${result.skipped.join(", ")}`);
  }
}
