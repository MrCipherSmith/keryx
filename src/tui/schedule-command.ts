// Flow 295 (AC6): `/schedule` in `keryx shell`. It creates a scheduled
// background task from the shell with the same draft, card and confirmation as
// `keryx schedule add` and the agent's `schedule_create`.
//
//   /schedule --name check-github --every "every 4 hours" --rates 3,15 --ceiling 0.5 \
//             --tool gh.pr.list --repo owner/name -- Check my open PRs and summarise
//
// Everything after a bare `--` is the prompt, kept exactly as written: its quotes,
// apostrophes and line breaks are the task's own text. The provider and
// model default to the session's. It collects the cadence, prompt and grants,
// shows ONE confirmation card through `confirm`, and only on a yes stores the entry
// and installs the timer. Declining writes nothing and installs nothing.
//
// A plain function behind injected `print`/`confirm`, so the handler is tested
// without a terminal. `tui-shell.ts` passes its transcript and card dialog.

import { editedRequest, requestFromArgs, storedScheduleRequest } from "../commands/schedule";
import { defaultCheckCredential, defaultCheckEffort } from "../commands/schedule-checks";
import type { ScheduleHost } from "../trigger/install";
import {
  confirmSchedule,
  confirmScheduleEdit,
  draftSchedule,
  draftScheduleEdit,
  editResultLine,
  nestedAgentScheduleRefusal,
  type DraftContext,
  type DraftResult,
} from "../trigger/schedules";

/** The dialog's question for an edit; a creation keeps the surface's own wording. */
export const scheduleEditQuestion = (name: string): string => `Change schedule ${name}?`;

export const SCHEDULE_SLASH_USAGE = [
  "usage: /schedule --name <name> --every \"<cadence>\" [--allow push-branches,post-comments] [--rates <in>,<out>] [--ceiling <usd>]",
  "       [--max-seconds N] [--provider P --model M] [--effort <level>] [--fallback-model M [--fallback-provider P]] -- <what the agent should do, kept exactly as written>",
  "it runs in a new session of this project, in auto mode, with the project's settings, tools, folios and GitHub account; without --allow it sends nothing to GitHub",
  "read-only instead: --sandbox [--mode ask|trust|auto] [--network off|full] [--tool <id>]... [--repo owner/name]...",
  "change one: /schedule edit <name> [the same flags] [-- <new task>]  (the card shows only what changes; the run history stays)",
  'cadence: cron, "every N hours", "every N minutes", "every 10 minutes from 09:00 to 21:00 on weekdays", "daily at HH:MM", "every monday and friday at HH:MM"; one run: "tomorrow at HH:MM", "in 2 hours", "YYYY-MM-DD HH:MM"; tools: gh.pr.list, gh.pr.view, gh.pr.checks, gh.issue.list, gh.issue.view, gh.run.list, gh.pr.review-requested, gh.run.failed',
  "digest: /schedule --digest --name <name> --every \"daily at 08:00\" [--rates <in>,<out>] [--ceiling <usd>] [--repo owner/name]... [--topic <name>]  (read-only GitHub + board digest, run by `keryx serve`)",
  "or just ask the agent: \"schedule a task every 4 hours to check my open PRs\" — it proposes one, you confirm the same card.",
];

/** Split a slash-command argument string like a shell would (quotes, no expansion). */
export function tokenizeArgs(raw: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: '"' | "'" | undefined;
  let has = false;
  for (const ch of raw) {
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (has || current.length > 0) out.push(current);
      current = "";
      has = false;
      continue;
    }
    current += ch;
  }
  if (has || current.length > 0) out.push(current);
  return out;
}

/** The index in `raw` where the prompt starts (a bare `--` outside quotes), or -1. */
export function promptStart(raw: string): number {
  let quote: string | undefined;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote !== undefined) {
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "-" && raw[i + 1] === "-" && (i === 0 || /\s/.test(raw[i - 1]!)) && (i + 2 >= raw.length || /\s/.test(raw[i + 2]!))) return i;
  }
  return -1;
}

/** The flags of a `/schedule` line, split like a shell would, and the prompt after the bare `--`, verbatim. */
export function splitScheduleLine(raw: string): { readonly flags: string[]; readonly prompt?: string } {
  const cut = promptStart(raw);
  if (cut < 0) return { flags: tokenizeArgs(raw) };
  const tail = raw.slice(cut + 2).trim();
  // `-- "do it"`: one pair of quotes around the whole prompt is the shell habit, not part of the task.
  const wrapped = /^(["'])([\s\S]*)\1$/.exec(tail);
  const prompt = wrapped !== null && !wrapped[2]!.includes(wrapped[1]!) ? wrapped[2]! : tail;
  return { flags: tokenizeArgs(raw.slice(0, cut)), ...(prompt.length > 0 ? { prompt } : {}) };
}

export interface ScheduleSlashDeps {
  readonly cwd: string;
  readonly defaults: () => { readonly provider: string; readonly model: string };
  readonly print: (line: string, tone?: "ok" | "error" | "dim") => void;
  /** Show the card; resolve true only on the operator's explicit yes. `question` replaces the creation wording on an edit. */
  readonly confirm: (card: readonly string[], question?: string) => Promise<boolean>;
  readonly host?: ScheduleHost;
  readonly now?: () => Date;
  readonly resolveProgram?: DraftContext["resolveProgram"];
  readonly accountOf?: DraftContext["accountOf"];
  /** Default: `providerHasUsableCredential` (`../commands/trigger-dispatch`) — the same construction the dispatcher uses at run time. */
  readonly checkCredential?: DraftContext["checkCredential"];
  /** Default: the model's capability profile (`../commands/schedule-checks`). */
  readonly checkEffort?: DraftContext["checkEffort"];
  /** M3a: the process environment (default `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/** Run `/schedule <raw>`. Returns whether a schedule was created or changed. */
export async function runScheduleSlashCommand(raw: string, deps: ScheduleSlashDeps): Promise<boolean> {
  const nested = nestedAgentScheduleRefusal(deps.env);
  if (nested !== undefined) {
    deps.print(`/schedule: ${nested}`, "error");
    return false;
  }
  const { flags, prompt } = splitScheduleLine(raw);
  if ((flags.length === 0 && prompt === undefined) || flags[0] === "--help" || flags[0] === "-h") {
    for (const line of SCHEDULE_SLASH_USAGE) deps.print(line, "dim");
    return false;
  }
  const refused = (error: unknown): false => {
    deps.print(`/schedule: ${error instanceof Error ? error.message.replace("keryx schedule --help", "/schedule --help") : String(error)}`, "error");
    return false;
  };
  const ctx: DraftContext = {
    projectRoot: deps.cwd,
    checkCredential: deps.checkCredential ?? defaultCheckCredential,
    checkEffort: deps.checkEffort ?? defaultCheckEffort,
    ...(deps.host !== undefined ? { host: deps.host } : {}),
    ...(deps.now !== undefined ? { now: deps.now } : {}),
    ...(deps.resolveProgram !== undefined ? { resolveProgram: deps.resolveProgram } : {}),
    ...(deps.accountOf !== undefined ? { accountOf: deps.accountOf } : {}),
  };
  const draftedOrTold = (result: DraftResult): result is Extract<DraftResult, { ok: true }> => {
    if (result.ok) return true;
    deps.print("/schedule: refused —", "error");
    for (const problem of result.problems) deps.print(`  - ${problem}`, "error");
    return false;
  };
  if (flags[0] === "edit") {
    const name = flags[1];
    if (name === undefined || name.startsWith("-")) return refused("usage: /schedule edit <name> [flags to change] [-- <new task>]");
    try {
      const edited = await draftScheduleEdit(name, editedRequest(storedScheduleRequest(deps.cwd, name), flags.slice(2), prompt), ctx);
      if (!draftedOrTold(edited)) return false;
      if (!(await deps.confirm(edited.draft.card, scheduleEditQuestion(name)))) {
        deps.print("/schedule: not confirmed — nothing was changed.", "dim");
        return false;
      }
      deps.print(`/schedule: ${editResultLine(await confirmScheduleEdit(deps.cwd, edited.draft, deps.host ?? {}, deps.now?.()))}`, "ok");
      return true;
    } catch (error) {
      return refused(error);
    }
  }
  const defaults = deps.defaults();
  const args = [
    ...flags,
    ...(flags.includes("--provider") ? [] : ["--provider", defaults.provider]),
    ...(flags.includes("--model") ? [] : ["--model", defaults.model]),
  ];
  let request;
  try {
    request = requestFromArgs(args, prompt);
  } catch (error) {
    return refused(error);
  }
  const drafted = await draftSchedule(request, ctx);
  if (!draftedOrTold(drafted)) return false;
  if (!(await deps.confirm(drafted.draft.card))) {
    deps.print("/schedule: not confirmed — nothing was written or installed.", "dim");
    return false;
  }
  try {
    const created = await confirmSchedule(deps.cwd, drafted.draft, deps.host ?? {}, deps.now?.());
    deps.print(
      request.digest !== undefined
        ? `/schedule: digest "${created.name}" stored. \`keryx serve\` runs it on its schedule (no OS timer); the first run is a baseline.`
        : `/schedule: "${created.name}" stored and installed (${created.backend}: ${created.unit}).`,
      "ok",
    );
    return true;
  } catch (error) {
    deps.print(`/schedule: failed — nothing is scheduled: ${error instanceof Error ? error.message : String(error)}`, "error");
    return false;
  }
}
