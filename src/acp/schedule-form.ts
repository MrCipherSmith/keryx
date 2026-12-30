// The desktop `/schedule` form (Keryx Desktop Client M2a, specification §3.9.1 "Views").
//
// The shell's `/schedule` takes free text (`--every "<cadence>"`, `--rates in,out`, the session's
// provider) and refuses what it cannot parse or price. A form must not let a person type its way
// into those refusals, so this file builds the form from the shell's own rules and converts what
// the form submits back to the shell's flags:
//
//   - cadence: the allowed minute and hour steps are read FROM `parseCadence` (every N that it
//     accepts), never listed here;
//   - provider: every connected provider. A provider that reports no token usage is allowed: its
//     runs report "cost unknown" (owner decision 2026-11-18: cost is reported, never a gate);
//   - permission mode: ask / trust / auto, with a one-line hint per option (an unattended "ask" denies);
//   - rates: two optional numbers, composed to `in,out`; they only price the report. The ceiling is
//     optional and informational.
//
// The form-friendly flags (`--repeat --minutes --hours --at --when --cron --rate-in --rate-out`) exist only
// on this surface; `toShellScheduleLine` turns them into the shell's `--every` and `--rates`
// before the shell's own parser sees the line, so the shell's CLI flags are unchanged.

import { loadModelProfiles, profileKey } from "../harness/routing/model-profile";
import { parseCadence } from "../commands/schedule-cadence";
import { scheduleEffortLevels } from "../commands/schedule-checks";
import { storedScheduleRequest } from "../commands/schedule";
import { promptStart, tokenizeArgs, SCHEDULE_SLASH_USAGE } from "../tui/schedule-command";
import { SESSION_PERMISSIONS } from "../trigger/session-config";
import type { AcpModelChoice } from "./models";
import type { ShellCommandHost } from "./shell-command-runners";
import type { ShellView, ShellViewField } from "./shell-views";

/** Every N (within `range`) that the shell's cadence parser accepts for `unit`. */
function acceptedSteps(unit: "minutes" | "hours", max: number): number[] {
  const out: number[] = [];
  for (let n = 1; n <= max; n += 1) if (parseCadence(`every ${n} ${unit}`).ok) out.push(n);
  return out;
}

export const SCHEDULE_MINUTE_STEPS: readonly number[] = acceptedSteps("minutes", 59);
export const SCHEDULE_HOUR_STEPS: readonly number[] = acceptedSteps("hours", 23);

const REPEAT_OPTIONS = [
  { value: "minutes", label: "every N minutes" },
  { value: "hours", label: "every N hours" },
  { value: "daily", label: "daily" },
  { value: "weekdays", label: "weekdays (Mon-Fri)" },
  { value: "once", label: "once" },
  { value: "cron", label: "cron (advanced)" },
] as const;

const TIME_NOTE = "HH:MM, 00:00-23:59";

/** The permission modes a schedule may use, each with the one-line hint the form shows beside it. */
export const SCHEDULE_MODE_OPTIONS = [
  { value: "ask", label: "sandbox, ask - read-only: commands that need approval are denied (nobody answers an unattended run)" },
  { value: "trust", label: "sandbox, trust - runs non-destructive commands; destructive ones are denied" },
  { value: "auto", label: "sandbox, auto - runs every command except credential-touching ones" },
] as const;

/** An ordinary task may also run in a session of the project; work on code always has its own sandbox. */
const SESSION_OPTION = { value: "session", label: "project session - auto mode with the project's settings, tools, folios and GitHub account" } as const;

const SESSION_ALLOW_OPTIONS = [
  { value: "", label: "nothing" },
  { value: "push-branches", label: "pushes to branches (not the default one) and pull requests" },
  { value: "post-comments", label: "comments, and reviews as comments" },
  { value: "push-branches,post-comments", label: "both" },
] as const;

/** The session model's "<in>,<out>" USD per million tokens when keryx knows the price (stored or curated profile). */
export function knownRatePair(host: ShellCommandHost, providerId: string, modelId: string): { input: number; output: number } | undefined {
  try {
    const profile = loadModelProfiles(host.configDir)[profileKey(providerId, modelId)];
    const input = profile?.priceInputPerMillion.value;
    const output = profile?.priceOutputPerMillion.value;
    return typeof input === "number" && typeof output === "number" ? { input, output } : undefined;
  } catch {
    return undefined;
  }
}

interface ProviderModels {
  readonly provider: string;
  readonly models: readonly string[];
}

/** Connected providers (the model picker's own detection) with their models, the session's model always among them. */
async function connectedProviders(host: ShellCommandHost, session: { providerId: string; modelId: string }): Promise<ProviderModels[]> {
  const choices: readonly AcpModelChoice[] = await Promise.resolve(host.modelChoices?.()).then(
    (listed) => listed ?? [],
    () => [],
  );
  const order: string[] = [];
  const byProvider = new Map<string, string[]>();
  const add = (provider: string, model: string): void => {
    let list = byProvider.get(provider);
    if (list === undefined) {
      list = [];
      byProvider.set(provider, list);
      order.push(provider);
    }
    if (!list.includes(model)) list.push(model);
  };
  add(session.providerId, session.modelId);
  for (const choice of choices) add(choice.providerId, choice.modelId);
  return order.map((provider) => ({ provider, models: byProvider.get(provider) ?? [] }));
}

const numberOf = (value: number): string => String(value);

/** The Repeat choice, and the value it needs, that say the same as a stored cadence; anything richer is edited as cron. */
function repeatOf(cron: string): { readonly repeat: string; readonly values: Readonly<Record<string, string>> } {
  // One time is stored as `2027-01-05T10:00`.
  if (/^\d{4}-/.test(cron)) return { repeat: "once", values: { when: cron.replace("T", " ") } };
  const [minute = "", hour = "", ...rest] = cron.split(" ");
  const everyDay = rest.join(" ") === "* * *";
  const minutes = /^\*\/(\d+)$/.exec(minute)?.[1];
  if (everyDay && hour === "*" && minutes !== undefined && SCHEDULE_MINUTE_STEPS.includes(Number(minutes))) return { repeat: "minutes", values: { minutes } };
  const hours = hour === "*" ? "1" : /^\*\/(\d+)$/.exec(hour)?.[1];
  if (everyDay && minute === "0" && hours !== undefined && SCHEDULE_HOUR_STEPS.includes(Number(hours))) return { repeat: "hours", values: { hours } };
  if (/^\d+$/.test(minute) && /^\d+$/.test(hour) && (everyDay || rest.join(" ") === "* * 1-5")) {
    return { repeat: everyDay ? "daily" : "weekdays", values: { at: `${hour.padStart(2, "0")}:${minute.padStart(2, "0")}` } };
  }
  return { repeat: "cron", values: { cron } };
}

/** One Effort field per provider and set of levels, shown for the models that accept exactly those. A model with no known levels gets none. */
function effortFields(host: ShellCommandHost, allowed: readonly ProviderModels[], current: { readonly model: string; readonly effort?: string }): ShellViewField[] {
  return allowed.flatMap(({ provider, models }) => {
    const byLevels = new Map<string, string[]>();
    for (const model of models) {
      const levels = scheduleEffortLevels(provider, model, host.configDir).join(",");
      if (levels.length > 0) byLevels.set(levels, [...(byLevels.get(levels) ?? []), model]);
    }
    return [...byLevels].map(([levels, accepted], index): ShellViewField => ({
      id: `effort:${provider}:${index}`,
      label: "Reasoning effort",
      kind: "choice",
      options: [{ value: "", label: "the model's own default" }, ...levels.split(",")],
      ...(current.effort !== undefined && accepted.includes(current.model) ? { value: current.effort } : {}),
      showWhen: { field: `model:${provider}`, equals: accepted },
    }));
  });
}

/**
 * The form `/schedule` opens with: every selectable value is one the shell accepts. With `edit`, the name
 * of a stored schedule, it opens filled in with that schedule's settings and changes it instead.
 */
export async function scheduleFormView(host: ShellCommandHost, edit?: string): Promise<ShellView> {
  const stored = edit !== undefined ? storedScheduleRequest(host.cwd, edit) : undefined;
  // A digest and a review have no task text, mode or effort of their own.
  const freeForm = stored === undefined || (stored.digest === undefined && stored.review === undefined);
  const session = stored !== undefined ? { providerId: stored.provider, modelId: stored.model } : host.session.modelIds();
  const cadence = stored !== undefined ? repeatOf(stored.cadence) : { repeat: "hours", values: {} as Readonly<Record<string, string>> };
  // Every connected provider is selectable: cost is reported, never a gate.
  const allowed = await connectedProviders(host, session);
  const usage = SCHEDULE_SLASH_USAGE.join("\n");
  const chosen = allowed.find((entry) => entry.provider === session.providerId) ?? allowed[0]!;
  const defaultModel = chosen.provider === session.providerId && chosen.models.includes(session.modelId) ? session.modelId : (chosen.models[0] ?? session.modelId);
  const rates = knownRatePair(host, chosen.provider, defaultModel);
  const minutesDefault = SCHEDULE_MINUTE_STEPS.includes(30) ? "30" : numberOf(SCHEDULE_MINUTE_STEPS[0] ?? 30);
  const hoursDefault = SCHEDULE_HOUR_STEPS.includes(4) ? "4" : numberOf(SCHEDULE_HOUR_STEPS[0] ?? 1);
  const modelFields: ShellViewField[] = allowed.map((entry) => ({
    id: `model:${entry.provider}`,
    label: "Model",
    kind: "choice",
    required: true,
    options: entry.models.length > 0 ? [...entry.models] : [session.modelId],
    ...(entry.provider === chosen.provider ? { value: defaultModel } : {}),
    showWhen: { field: "provider", equals: [entry.provider] },
  }));
  const efforts = freeForm ? effortFields(host, allowed, { model: defaultModel, ...(stored?.effort !== undefined ? { effort: stored.effort } : {}) }) : [];
  // Not on an edit: stored rates belong to the stored model, and follow it (`withScheduleChanges`).
  const rateFields: ShellViewField[] = [
    {
      id: "rateIn",
      label: "Input $/1M (optional)",
      kind: "number",
      min: 0,
      step: 0.01,
      ...(rates !== undefined ? { value: numberOf(rates.input) } : {}),
      placeholder: "USD per million input tokens; prices the report only",
      error: "Enter the price as a number, 0 or more",
    },
    {
      id: "rateOut",
      label: "Output $/1M (optional)",
      kind: "number",
      min: 0,
      step: 0.01,
      ...(rates !== undefined ? { value: numberOf(rates.output) } : {}),
      placeholder: "USD per million output tokens; prices the report only",
      error: "Enter the price as a number, 0 or more",
    },
  ];
  const fields: ShellViewField[] = [
    // An edit keeps the name: the timer and the run history go by it.
    ...(stored === undefined ? [{ id: "name", label: "Name", kind: "text", required: true, placeholder: "e.g. nightly-review" } as const] : []),
    { id: "repeat", label: "Repeat", kind: "choice", required: true, options: REPEAT_OPTIONS.filter((option) => option.value !== "once" || stored?.digest === undefined), value: cadence.repeat },
    {
      id: "minutes",
      label: "Every (minutes)",
      kind: "choice",
      required: true,
      options: SCHEDULE_MINUTE_STEPS.map(numberOf),
      value: cadence.values["minutes"] ?? minutesDefault,
      showWhen: { field: "repeat", equals: ["minutes"] },
    },
    {
      id: "hours",
      label: "Every (hours)",
      kind: "choice",
      required: true,
      options: SCHEDULE_HOUR_STEPS.map(numberOf),
      value: cadence.values["hours"] ?? hoursDefault,
      showWhen: { field: "repeat", equals: ["hours"] },
    },
    {
      id: "at",
      label: "At (HH:MM)",
      kind: "time",
      required: true,
      value: cadence.values["at"] ?? "09:00",
      placeholder: "09:00",
      error: `Use ${TIME_NOTE}`,
      showWhen: { field: "repeat", equals: ["daily", "weekdays"] },
    },
    {
      id: "when",
      label: "When",
      kind: "text",
      required: true,
      ...(cadence.values["when"] !== undefined ? { value: cadence.values["when"] } : {}),
      placeholder: "e.g. 2027-01-05 10:00, tomorrow at 10:00, in 2 hours",
      showWhen: { field: "repeat", equals: ["once"] },
    },
    {
      id: "cron",
      label: "Cron expression",
      kind: "text",
      required: true,
      ...(cadence.values["cron"] !== undefined ? { value: cadence.values["cron"] } : {}),
      placeholder: "e.g. */10 9-20 * * 1-5 (every 10 minutes, 09:00 to 21:00, weekdays)",
      pattern: "^[0-9*/,a-zA-Z -]+$",
      error: "Five space-separated cron fields, for example 0 9 * * 1-5",
      showWhen: { field: "repeat", equals: ["cron"] },
    },
    { id: "provider", label: "Provider", kind: "choice", required: true, options: allowed.map((entry) => entry.provider), value: chosen.provider },
    ...modelFields,
    ...efforts,
    ...(!freeForm
      ? []
      : stored?.work !== undefined
        ? [{ id: "mode", label: "Permission mode", kind: "choice", required: true, options: SCHEDULE_MODE_OPTIONS.filter((option) => option.value !== "ask"), value: stored.permissionMode ?? "trust" } as const]
        : [
            { id: "mode", label: "Where it runs", kind: "choice", required: true, options: [SESSION_OPTION, ...SCHEDULE_MODE_OPTIONS], value: stored === undefined || stored.session !== undefined ? "session" : (stored.permissionMode ?? "ask") } as const,
            { id: "allow", label: "May send to GitHub without asking", kind: "choice", options: [...SESSION_ALLOW_OPTIONS], value: SESSION_PERMISSIONS.filter((permission) => stored?.session?.allow?.includes(permission)).join(","), showWhen: { field: "mode", equals: ["session"] } } as const,
          ]),
    ...(stored === undefined ? rateFields : []),
    { id: "ceiling", label: "Ceiling per run, USD (optional, informational)", kind: "number", min: 0.01, step: 0.01, ...(stored?.ceilingUsd !== undefined ? { value: numberOf(stored.ceilingUsd) } : {}), placeholder: "a run over it is reported, never stopped", error: "Enter an amount above 0" },
    ...(freeForm
      ? [{ id: "prompt", label: stored?.work !== undefined ? "Notes for the agent (optional)" : "What the agent should do", kind: "multiline", required: stored?.work === undefined, ...(stored !== undefined ? { value: stored.prompt } : {}), placeholder: "e.g. Review yesterday's commits and report risks" } as const]
      : []),
  ];
  const modelFlags = allowed.map((entry) => `--model {model:${entry.provider}}`).join(" ");
  const effortFlags = efforts.map((field) => ` --effort {${field.id}}`).join("");
  const target = edit !== undefined ? `edit ${edit}` : "--name {name}";
  return {
    title: edit !== undefined ? `Edit schedule ${edit}` : "Schedule",
    rows: [],
    ...(edit === undefined ? { body: usage } : {}),
    form: {
      fields,
      submitLabel: edit !== undefined ? "Review changes" : "Create",
      submit: `/schedule ${target} --repeat {repeat} --minutes {minutes} --hours {hours} --at {at} --when "{when}" --cron "{cron}" --provider {provider} ${modelFlags}${effortFlags}${freeForm ? (stored?.work !== undefined ? " --mode {mode}" : " --run-in {mode} --allow {allow}") : ""}${stored === undefined ? " --rate-in {rateIn} --rate-out {rateOut}" : ""} --ceiling {ceiling}${freeForm ? " -- {prompt}" : ""}`,
    },
  };
}

// ---------------------------------------------------------------------------
// The form's flags -> the shell's flags
// ---------------------------------------------------------------------------

const FORM_FLAGS = new Set(["--repeat", "--minutes", "--hours", "--at", "--when", "--cron", "--rate-in", "--rate-out", "--run-in", "--allow"]);

const quoted = (token: string): string => (/[\s"']/.test(token) || token === "" ? `"${token.replace(/"/g, "")}"` : token);

/** The shell's cadence phrase for the form's Repeat choice and its dependent value. */
function cadenceFor(repeat: string, flags: Map<string, string>): { phrase: string } | { error: string } {
  const need = (flag: string, what: string): string | { error: string } => {
    const value = flags.get(flag);
    return value === undefined || value.trim() === "" ? { error: `${what} is required` } : value.trim();
  };
  if (repeat === "minutes" || repeat === "hours") {
    const n = need(repeat === "minutes" ? "--minutes" : "--hours", repeat === "minutes" ? "Every (minutes)" : "Every (hours)");
    return typeof n === "string" ? { phrase: `every ${n} ${repeat}` } : n;
  }
  if (repeat === "daily" || repeat === "weekdays") {
    const at = need("--at", "At (HH:MM)");
    return typeof at === "string" ? { phrase: `${repeat} at ${at}` } : at;
  }
  if (repeat === "once") {
    const when = need("--when", "When");
    // "once" in front makes a bare day or time one run instead of a weekly one.
    return typeof when === "string" ? { phrase: /^once\b/i.test(when) ? when : `once ${when}` } : when;
  }
  if (repeat === "cron") {
    const cron = need("--cron", "Cron expression");
    return typeof cron === "string" ? { phrase: cron } : cron;
  }
  return { error: `Repeat must be one of ${REPEAT_OPTIONS.map((o) => o.value).join(", ")}, not "${repeat}"` };
}

/**
 * Turns a line written by the form into the shell's own `/schedule` arguments: `--repeat` and its
 * parts become `--every "<cadence>"`, `--rate-in/--rate-out` become `--rates in,out`. A line
 * without the form's flags (a hand-typed `/schedule --every ...`) is returned as it is. Nothing is
 * validated here beyond what is missing: the shell's parser is still the one that accepts or refuses.
 */
export function toShellScheduleLine(raw: string): { readonly line: string } | { readonly error: string } {
  const cut = promptStart(raw);
  const head = cut >= 0 ? raw.slice(0, cut) : raw;
  const tail = cut >= 0 ? raw.slice(cut) : "";
  const tokens = tokenizeArgs(head);
  // `--cron` is also a flag of the shell itself: only a line with the form's own flags is rewritten.
  if (!tokens.some((token) => token === "--repeat" || token === "--rate-in" || token === "--rate-out")) return { line: raw };
  const flags = new Map<string, string>();
  const kept: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    // An optional field left empty leaves its flag with no value (the next token is another flag, or nothing):
    // the flag is dropped and the next flag is not swallowed as its value.
    const next = tokens[i + 1];
    const hasValue = next !== undefined && !next.startsWith("--");
    if (FORM_FLAGS.has(token)) {
      flags.set(token, hasValue ? next : "");
      if (hasValue) i += 1;
    } else if ((token === "--ceiling" || token === "--effort") && !hasValue) {
      // Optional: left empty, it is not sent. On an edit an emptied field clears what is stored.
      if (tokens[0] === "edit") kept.push(token === "--ceiling" ? "--no-ceiling" : "--no-effort");
    } else kept.push(token);
  }
  const runIn = flags.get("--run-in");
  const allow = flags.get("--allow");
  if (runIn === "session") kept.push("--session", ...(allow ? ["--allow", allow] : tokens[0] === "edit" ? ["--no-allow"] : []));
  else if (runIn) kept.push("--sandbox", "--mode", runIn);
  else if (allow) kept.push("--allow", allow);
  if (flags.has("--repeat")) {
    const cadence = cadenceFor(flags.get("--repeat") ?? "", flags);
    if ("error" in cadence) return cadence;
    kept.push("--every", cadence.phrase);
  }
  if (flags.has("--rate-in") || flags.has("--rate-out")) {
    const input = flags.get("--rate-in")?.trim() ?? "";
    const output = flags.get("--rate-out")?.trim() ?? "";
    if ((input === "") !== (output === "")) return { error: "Give both Input $/1M and Output $/1M, or leave both empty (the cost then reads \"cost unknown\")" };
    if (input !== "") kept.push("--rates", `${input},${output}`);
  }
  return { line: `${kept.map(quoted).join(" ")}${tail.length > 0 ? ` ${tail}` : ""}` };
}
