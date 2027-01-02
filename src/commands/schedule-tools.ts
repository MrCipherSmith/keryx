// Flow 295 (AC7): the agent tools that let the operator ask for a schedule in plain
// language: "schedule me a task every 4 hours to check GitHub".
//
//   schedule_create (risk `write`, operator-confirmed). The model fills the request:
//     cadence, prompt, grants, budget. The tool builds the SAME draft and card as
//     `keryx schedule add` and `/schedule` (`../trigger/schedules.ts`), and the
//     driver shows that card and ASKS the operator. `InteractiveTool.confirmation`
//     makes this a floor that no permission mode lifts: `auto` asks too, the answer
//     is never remembered, and "always" is never offered. Only after the operator's
//     yes does `invoke` store the entry and install the timer. It stores exactly
//     the draft whose card was shown, never a re-draft.
//   schedule_edit (risk `write`, operator-confirmed). Changes only the settings it names; its card
//     shows what changes, before and after. The same floor and the same one-time token.
//   schedule_list (risk `read`). What is scheduled, when it runs next, and how it last went.
//
//   schedule_editor (risk `read`; only where `binding.openEditor` is given, i.e. Keryx Desktop). Opens the app's task
//     editor filled with what was agreed in the chat. It stores nothing: the operator saves the task there.
//
// These tools are offered only to the interactive TUI agent (`binding` present).
// They are never offered to a subagent, an external child, a side worker, or an
// unattended run. `schedule_create` is on the unattended exclusion list as well.

import { randomUUID } from "node:crypto";
import type { InteractiveTool, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";
import { beganOutside, unattendedOriginNote, unattendedOriginRefusal } from "../harness/tool/builtin/work-origin";
import { GRANTED_TOOL_CATALOGUE } from "../trigger/granted-tools";
import { GATE_SCRIPT_INTERPRETERS, type GateScriptInterpreter } from "../trigger/config";
import { REASONING_EFFORT_LEVELS, type ReasoningEffortLevel } from "../lib/reasoning-effort";
import { cardSafe } from "../lib/card-safe";
import { WORK_MAX_ITEMS, WORK_PERMISSIONS, WORK_SOURCES } from "../trigger/work-config";
import { SESSION_PERMISSIONS } from "../trigger/session-config";
import type { ScheduleHost } from "../trigger/install";
import { parseCadence } from "../trigger/cron";
import { describeOnce, parseOnce } from "../trigger/once";
import {
  confirmSchedule,
  confirmScheduleEdit,
  draftSchedule,
  draftScheduleEdit,
  editResultLine,
  findSchedule,
  listSchedules,
  nestedAgentScheduleRefusal,
  scheduleMode,
  scheduleRequestOf,
  withScheduleChanges,
  type DraftContext,
  type ScheduleChanges,
  type ScheduleDraft,
  type ScheduleRequest,
} from "../trigger/schedules";
import { defaultCheckCredential, defaultCheckEffort } from "./schedule-checks";

/** What `schedule_editor` fills the client's task editor with. */
export interface ScheduleEditorDraft {
  readonly project: string;
  /** `cadence` as the editor reads it: five cron fields, or a local time for one run. */
  readonly request: ScheduleRequest;
  /** The stored schedule being changed. Absent: a new one. */
  readonly replaces?: string;
}

export interface ScheduleToolBinding {
  readonly projectRoot: string;
  /** The session's current provider/model, used when the model omits them. */
  readonly defaults?: () => { readonly provider: string; readonly model: string };
  readonly host?: ScheduleHost;
  readonly now?: () => Date;
  readonly resolveProgram?: DraftContext["resolveProgram"];
  readonly accountOf?: DraftContext["accountOf"];
  /** Default: `providerHasUsableCredential` (`./trigger-dispatch`) — the same construction the dispatcher uses at run time. */
  readonly checkCredential?: DraftContext["checkCredential"];
  /** Default: the model's capability profile (`./schedule-checks`). */
  readonly checkEffort?: DraftContext["checkEffort"];
  /** The client has a task editor: asks it to open one filled with this draft. False when it could not take it. */
  readonly openEditor?: (draft: ScheduleEditorDraft) => Promise<boolean>;
  /** M3a: the process environment (default `process.env`). */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** Flow 301 (F2): integers only — a malformed port is dropped rather than passed through; `draftSchedule`'s own validation is the real gate. */
function numbers(v: unknown): number[] {
  return Array.isArray(v) ? v.filter((x): x is number => typeof x === "number" && Number.isInteger(x)) : [];
}

/**
 * The model's `gate`. Anything malformed is an error, never dropped: a schedule that lost its gate
 * would start a model turn on every fire.
 */
function gateFromToolInput(value: unknown): { readonly gate?: ScheduleRequest["gate"] } | { readonly error: string } {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return { error: "gate: must be an object with a script" };
  const raw = value as Record<string, unknown>;
  const { script, interpreter, onlyNew, timeoutSeconds, fallbackIntervalMinutes } = raw;
  const unknown = Object.keys(raw).filter((k) => !["script", "interpreter", "onlyNew", "timeoutSeconds", "fallbackIntervalMinutes"].includes(k));
  if (unknown.length > 0) return { error: `gate: unknown field ${unknown.join(", ")}` };
  if (typeof script !== "string" || script.trim().length === 0) return { error: "gate.script: must be the script's text" };
  if (interpreter !== undefined && !GATE_SCRIPT_INTERPRETERS.includes(interpreter as GateScriptInterpreter)) {
    return { error: `gate.interpreter: must be one of ${GATE_SCRIPT_INTERPRETERS.join(", ")}` };
  }
  if (onlyNew !== undefined && typeof onlyNew !== "boolean") return { error: "gate.onlyNew: must be true or false" };
  // `draftSchedule` checks the ranges; here only that a number was given.
  if (timeoutSeconds !== undefined && num(timeoutSeconds) === undefined) return { error: "gate.timeoutSeconds: must be a number" };
  if (fallbackIntervalMinutes !== undefined && num(fallbackIntervalMinutes) === undefined) return { error: "gate.fallbackIntervalMinutes: must be a number" };
  return {
    gate: {
      script: { text: script, ...(interpreter !== undefined ? { interpreter: interpreter as GateScriptInterpreter } : {}) },
      onlyNew: onlyNew !== false,
      ...(timeoutSeconds !== undefined ? { timeoutSeconds: timeoutSeconds as number } : {}),
      ...(fallbackIntervalMinutes !== undefined ? { fallbackIntervalMinutes: fallbackIntervalMinutes as number } : {}),
    },
  };
}

/** The model's `work`. Malformed is an error, for the reason `gateFromToolInput` gives; the values are judged by `draftSchedule`. */
function workFromToolInput(value: unknown): { readonly work?: NonNullable<ScheduleRequest["work"]> } | { readonly error: string } {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return { error: "work: must be an object" };
  const raw = value as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((k) => !["sources", "issueLabel", "maxItems", "allow"].includes(k));
  if (unknown.length > 0) return { error: `work: unknown field ${unknown.join(", ")}` };
  for (const field of ["sources", "allow"]) if (raw[field] !== undefined && !Array.isArray(raw[field])) return { error: `work.${field}: must be a list` };
  return { work: raw as unknown as NonNullable<ScheduleRequest["work"]> };
}

/**
 * Where an ordinary task runs, from the model's `session` and `sandbox`. The sandbox's settings without the sandbox are
 * an error: dropped, the operator would get a task that may do more than the one they described.
 */
function placeFromToolInput(input: Record<string, unknown>, stored: ScheduleRequest | undefined): { readonly change: ScheduleChanges } | { readonly error: string } {
  const { session, sandbox } = input;
  const own = stored?.digest !== undefined || stored?.review !== undefined || stored?.work !== undefined || (stored === undefined && input["work"] != null);
  if (own) return session == null && sandbox !== true ? { change: {} } : { error: "session and sandbox belong to an ordinary task, not to a digest, a review or work on code" };
  if (sandbox !== undefined && typeof sandbox !== "boolean") return { error: "sandbox: must be true or false" };
  if (session != null && (typeof session !== "object" || Array.isArray(session))) return { error: "session: must be an object" };
  const raw = (session ?? {}) as Record<string, unknown>;
  const unknown = Object.keys(raw).filter((k) => k !== "allow");
  if (unknown.length > 0) return { error: `session: unknown field ${unknown.join(", ")}` };
  if (raw["allow"] !== undefined && !Array.isArray(raw["allow"])) return { error: "session.allow: must be a list" };
  if (session != null && sandbox === true) return { error: "give either session or sandbox: true" };
  const wasSandbox = stored !== undefined && stored.session === undefined;
  if (sandbox === true || (wasSandbox && session == null && sandbox !== false)) return { change: stored?.session !== undefined ? { session: null } : {} };
  const grants = ["network", "domains", "ports", "tools", "repos"].filter((field) => (Array.isArray(input[field]) ? (input[field] as unknown[]).length > 0 : input[field] !== undefined));
  if (input["permissionMode"] !== undefined && input["permissionMode"] !== "auto") grants.unshift("permissionMode");
  if (grants.length > 0) {
    return { error: `${grants.join(", ")}: only for a task in the sandbox (sandbox: true). A task in a project session already has the project's own tools, the network and the project's GitHub account; leave ${grants.length === 1 ? "it" : "them"} out` };
  }
  const allow = (raw["allow"] ?? stored?.session?.allow ?? []) as NonNullable<NonNullable<ScheduleRequest["session"]>["allow"]>;
  return { change: { session: { allow } } };
}

function fallbackFromToolInput(value: unknown, provider: string): { readonly value?: NonNullable<ScheduleRequest["fallback"]> } | { readonly error: string } {
  if (value === undefined || value === null) return {};
  const raw = value as { provider?: unknown; model?: unknown };
  const model = typeof value === "object" ? str(raw.model) : undefined;
  if (model === undefined) return { error: "fallback: must be {model, provider?}" };
  return { value: { provider: str(raw.provider) ?? provider, model } };
}

/** The settings the model's input names, and nothing it leaves out. A malformed gate, effort or fallback is an error, never dropped. `ownProvider`: the fallback's, unless it names one. */
function settingsFromToolInput(input: Record<string, unknown>, ownProvider: string | undefined): { readonly settings: ScheduleChanges } | { readonly error: string } {
  const gate = gateFromToolInput(input["gate"]);
  if ("error" in gate) return gate;
  const work = workFromToolInput(input["work"]);
  if ("error" in work) return work;
  const effort = input["effort"];
  if (effort !== undefined && !(REASONING_EFFORT_LEVELS as readonly unknown[]).includes(effort)) return { error: `effort: must be one of ${REASONING_EFFORT_LEVELS.join(", ")}` };
  const rates = (input["rates"] ?? {}) as Record<string, unknown>;
  const inRate = num(rates["inputUsdPerMTok"]);
  const outRate = num(rates["outputUsdPerMTok"]);
  const cadence = str(input["cadence"]);
  const prompt = str(input["prompt"]);
  const provider = str(input["provider"]);
  const model = str(input["model"]);
  const fallback = fallbackFromToolInput(input["fallback"], provider ?? ownProvider ?? "");
  if ("error" in fallback) return fallback;
  const ceiling = num(input["ceilingUsd"]);
  const maxSeconds = num(input["maxSeconds"]);
  const mode = input["permissionMode"];
  const network = input["network"];
  const domains = strings(input["domains"]);
  const ports = numbers(input["ports"]);
  return {
    settings: {
      ...(cadence !== undefined ? { cadence } : {}),
      ...(prompt !== undefined ? { prompt } : {}),
      ...(provider !== undefined ? { provider } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort: effort as ReasoningEffortLevel } : {}),
      ...(fallback.value !== undefined ? { fallback: fallback.value } : {}),
      ...(inRate !== undefined && outRate !== undefined ? { rates: { inputUsdPerMTok: inRate, outputUsdPerMTok: outRate } } : {}),
      ...(ceiling !== undefined ? { ceilingUsd: ceiling } : {}),
      ...(maxSeconds !== undefined ? { maxSeconds } : {}),
      ...(mode === "ask" || mode === "trust" || mode === "auto" ? { permissionMode: mode } : {}),
      ...(network === "off" || network === "full" || network === "allowlist" ? { network } : {}),
      ...(domains.length > 0 ? { domains } : {}),
      ...(ports.length > 0 ? { ports } : {}),
      ...(Array.isArray(input["tools"]) ? { tools: strings(input["tools"]) } : {}),
      ...(Array.isArray(input["repos"]) ? { repos: strings(input["repos"]) } : {}),
      ...(gate.gate !== undefined ? { gate: gate.gate } : {}),
      ...(work.work !== undefined ? { work: work.work } : {}),
    },
  };
}

/** Turn the model's input into a request, or say what is missing. */
export function requestFromToolInput(input: Record<string, unknown>, binding: ScheduleToolBinding): ScheduleRequest | { error: string } {
  const defaults = binding.defaults?.();
  const read = settingsFromToolInput(input, defaults?.provider);
  if ("error" in read) return read;
  const place = placeFromToolInput(input, undefined);
  if ("error" in place) return place;
  const { work } = read.settings;
  if (work != null && work.sources === undefined) return { error: `work.sources: must list one or more of ${WORK_SOURCES.join(", ")}` };
  const { permissionMode, tools, repos, ...settings } = read.settings;
  const sandboxed = { tools: tools ?? [], repos: repos ?? [], ...(permissionMode !== undefined ? { permissionMode } : work != null ? { permissionMode: "trust" as const } : {}) };
  const request = { ...defaults, ...settings, ...(place.change.session !== undefined ? place.change : sandboxed), name: str(input["name"]) };
  const missing = (["name", "cadence", "prompt", "provider", "model"] as const).filter((field) => request[field] === undefined);
  if (missing.length > 0) return { error: `missing ${missing.join(", ")} — ask the operator for what you do not know` };
  return request as ScheduleRequest;
}

/** What `schedule_edit` may take away rather than set. */
const CLEARABLE = { gate: { gate: null }, effort: { effort: null }, fallback: { fallback: null }, rates: { rates: null }, ceilingUsd: { ceilingUsd: null }, tools: { tools: [], repos: [] } } as const satisfies Record<string, ScheduleChanges>;

/** The stored schedule with the model's changes laid over it. */
function editedFromToolInput(input: Record<string, unknown>, projectRoot: string): ScheduleRequest | { error: string } {
  const name = str(input["name"]);
  if (name === undefined) return { error: "missing name — schedule_list shows the schedules" };
  const clear = strings(input["clear"]);
  const unknown = clear.filter((field) => !(field in CLEARABLE));
  if (unknown.length > 0) return { error: `clear: must name only ${Object.keys(CLEARABLE).join(", ")}` };
  const cleared = Object.assign({}, ...clear.map((field) => CLEARABLE[field as keyof typeof CLEARABLE])) as ScheduleChanges;
  try {
    const current = scheduleRequestOf(findSchedule(projectRoot, name));
    const read = settingsFromToolInput(input, current.provider);
    if ("error" in read) return read;
    const place = placeFromToolInput(input, current);
    if ("error" in place) return place;
    // The mode of a project session is fixed: the model may name it, but it is no setting of the request.
    const { permissionMode, ...settings } = read.settings;
    const inSession = place.change.session != null;
    return withScheduleChanges(current, { ...cleared, ...settings, ...(permissionMode !== undefined && !inSession ? { permissionMode } : {}), ...place.change });
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Five cron fields or one run's local time, for a cadence in any form keryx reads. */
function storedCadence(cadence: string, now: Date): { readonly cadence: string } | { readonly error: string } {
  const once = parseOnce(cadence, now);
  if (once !== undefined) return once.ok ? { cadence: once.once } : { error: `cadence: ${once.reason}` };
  const repeated = parseCadence(cadence);
  return repeated.ok ? { cadence: repeated.cron } : { error: `cadence: ${repeated.reason}` };
}

/** The settings `schedule_create` and `schedule_edit` share. */
const SETTING_PROPERTIES = {
  cadence: { type: "string", description: 'cron, or "every N hours", "every 10 minutes from 09:00 to 21:00 on weekdays", "daily at HH:MM", "every monday and friday at HH:MM"; for ONE run: "tomorrow at HH:MM", "today at HH:MM", "in N minutes|hours|days", "next friday at HH:MM", "YYYY-MM-DD HH:MM" (the operator\'s local time)' },
  prompt: { type: "string", description: "the task, in the operator's words, for the scheduled agent" },
  provider: { type: "string", description: "default: this session's provider" },
  model: { type: "string", description: "default: this session's model" },
  effort: { type: "string", enum: [...REASONING_EFFORT_LEVELS], description: "how much the model reasons, a level this model accepts; omit for the model's own default" },
  fallback: {
    type: "object",
    properties: { provider: { type: "string", description: "default: the schedule's provider" }, model: { type: "string" } },
    required: ["model"],
    additionalProperties: false,
    description: "optional, only when the operator asks for it: the model that does the run when the main one does not answer or its key is refused",
  },
  rates: {
    type: "object",
    properties: { inputUsdPerMTok: { type: "number" }, outputUsdPerMTok: { type: "number" } },
    required: ["inputUsdPerMTok", "outputUsdPerMTok"],
    description: "optional: only prices the report; without it the cost reads \"cost unknown\"",
  },
  ceilingUsd: { type: "number", description: "optional, informational: a run over it is reported \"over the ceiling\" and never stopped" },
  maxSeconds: { type: "number", description: "per-run wall-clock limit (default 1800 in a project session, 600 in the sandbox)" },
  session: {
    type: "object",
    description:
      "the default for a new task: it runs in a new session of this project, in auto mode, with everything the project's sessions have (settings, rules, skills, hooks, MCP servers, " +
      "files, folios, subagents, network, the project's GitHub account). It can change the project and update a folio (`.keryx/folios/<name>.html`). Name it only to set `allow`, or on an edit to move a sandboxed task here",
    properties: {
      allow: {
        type: "array",
        items: { type: "string", enum: [...SESSION_PERMISSIONS] },
        description: "what it may send to GitHub WITHOUT asking, the whole list: push-branches (not the default branch; also pull requests), post-comments (also reviews as comments). Default nothing. Set it only when the operator said so for this task",
      },
    },
    additionalProperties: false,
  },
  sandbox: { type: "boolean", description: "true: a read-only task instead. It cannot change the project or write a folio, and has only the `permissionMode`, `network`, `tools` and `repos` given here. Use it when the operator wants a task that only looks" },
  permissionMode: {
    type: "string",
    enum: ["ask", "trust", "auto"],
    description:
      "only with sandbox: true, or for work. ask (default): every command that needs approval is DENIED, since nobody answers an unattended run; " +
      "trust: non-destructive commands run in the sandbox; auto: every command runs in the sandbox except credential-touching ones",
  },
  network: {
    type: "string",
    enum: ["off", "full", "allowlist"],
    description:
      'only with sandbox: true. The scheduled agent\'s shell network; default off. "allowlist" (Linux only) reaches only `domains`, through a ' +
      "loopback proxy keryx runs, and governs only the agent's shell_exec calls — never the model call or granted tools.",
  },
  domains: {
    type: "array",
    items: { type: "string" },
    description: 'required, non-empty when network is "allowlist": exact hostnames or "*.domain" wildcards; never an IP literal',
  },
  ports: {
    type: "array",
    items: { type: "integer" },
    description:
      'only meaningful when network is "allowlist": restricts every domain to these ports. Default (omitted): 443 for ' +
      "CONNECT/HTTPS, 80 for plain HTTP — the allowlist restricts host AND port, not every port on an allowed host.",
  },
  tools: { type: "array", items: { type: "string", enum: GRANTED_TOOL_CATALOGUE.map((s) => s.id) }, description: "only with sandbox: true: read-only GitHub tools. A project session uses `gh` itself" },
  repos: { type: "array", items: { type: "string" }, description: "owner/name repositories the granted tools may touch" },
  gate: {
    type: "object",
    description:
      "a script keryx runs BEFORE each run to decide whether the model is needed. Prints nothing and exits 0: no model turn, no tokens. " +
      "Each printed line is one work item handed to the turn. Runs OUTSIDE the sandbox as the operator, who reads the whole script on the card. " +
      "Load the condition-watch skill before writing one.",
    properties: {
      script: { type: "string", description: "the script's text; it may not name this project's path or hold a secret" },
      interpreter: { type: "string", enum: [...GATE_SCRIPT_INTERPRETERS], description: "default sh" },
      onlyNew: { type: "boolean", description: "default true: a line starts a turn once, not on every run while the condition lasts" },
      timeoutSeconds: { type: "integer", description: "default 600" },
      fallbackIntervalMinutes: { type: "integer", description: "a FAILING script starts one full model run at most this often (default 60, max 10080)" },
    },
    required: ["script"],
    additionalProperties: false,
  },
  work: {
    type: "object",
    description:
      "a schedule that WORKS ON CODE in the project's own repository: each run finds the operator's own pull requests that need repair, issues assigned to them, " +
      "or review requests, and prepares fixes and reviews that wait for `keryx schedule publish`. `prompt` is then only standing notes. Needs `sources` and mode trust (the default here) or auto; no gate.",
    properties: {
      sources: { type: "array", items: { type: "string", enum: [...WORK_SOURCES] } },
      issueLabel: { type: "string", description: "only issues with this label" },
      maxItems: { type: "integer", description: `items per run (default 3, max ${WORK_MAX_ITEMS})` },
      allow: {
        type: "array",
        items: { type: "string", enum: [...WORK_PERMISSIONS] },
        description: "what it may send to GitHub WITHOUT asking, the whole list. Default nothing. Set it only when the operator said so for this schedule",
      },
    },
    additionalProperties: false,
  },
};

export function scheduleTools(binding: ScheduleToolBinding): InteractiveTool[] {
  // The draft whose card the operator saw, keyed by a one-time token issued by
  // `confirmation` (flow 295 F8). The driver hands that token to `invoke` ONLY after
  // the operator's yes; a declined card deletes the draft. So nothing can store a
  // draft the operator refused, including a caller that skips the driver. Invoke never
  // re-drafts, so what is stored is exactly what was shown.
  const drafts = new Map<string, { readonly input: string; readonly draft: ScheduleDraft }>();
  const key = (input: Record<string, unknown>): string => JSON.stringify(input);
  const draftContext: DraftContext = {
    projectRoot: binding.projectRoot,
    checkCredential: binding.checkCredential ?? defaultCheckCredential,
    checkEffort: binding.checkEffort ?? defaultCheckEffort,
    ...(binding.host !== undefined ? { host: binding.host } : {}),
    ...(binding.now !== undefined ? { now: binding.now } : {}),
    ...(binding.resolveProgram !== undefined ? { resolveProgram: binding.resolveProgram } : {}),
    ...(binding.accountOf !== undefined ? { accountOf: binding.accountOf } : {}),
  };
  type Confirmation = NonNullable<InteractiveTool["confirmation"]>;
  /** Draft `request` and keep the draft for the yes. `newGate`: the call brings a gate the operator has not confirmed before. */
  const propose = async (
    input: Record<string, unknown>,
    ctx: Parameters<Confirmation>[1],
    request: ScheduleRequest,
    newGate: boolean,
    draft: () => ReturnType<typeof draftSchedule>,
    title?: string,
  ): ReturnType<Confirmation> => {
    const unasked = unattendedOriginRefusal(ctx?.workOrigin?.current(), scheduleMode(request));
    if (unasked !== undefined) return { error: request.session !== undefined ? `${unasked}. A project session always runs in auto mode: for mode ask, give sandbox: true` : unasked };
    // A gate script acts without asking in every permission mode, so the same origins may not bring one.
    if (newGate && unattendedOriginRefusal(ctx?.workOrigin?.current(), "auto") !== undefined) {
      return {
        error:
          "a gate script runs outside the sandbox without asking, and work that began with a Telegram or Team Hub message asks before every action. " +
          "Propose the schedule without a gate, or tell the operator to ask for it in their own keryx shell or Keryx Desktop",
      };
    }
    const drafted = await draft();
    if (!drafted.ok) return { error: drafted.problems.join("; ") };
    const token = randomUUID();
    drafts.set(token, { input: key(input), draft: drafted.draft });
    return { card: [...drafted.draft.card, ...unattendedOriginNote(ctx?.workOrigin?.current(), scheduleMode(request))], token, ...(title !== undefined ? { title } : {}) };
  };
  /** The draft this exact call was confirmed for, once. */
  const confirmed = (input: Record<string, unknown>, token: string | undefined): ScheduleDraft | undefined => {
    const pending = token === undefined ? undefined : drafts.get(token);
    if (token !== undefined) drafts.delete(token);
    return pending?.input === key(input) ? pending.draft : undefined;
  };

  const create: InteractiveTool = {
    definition: {
      name: "schedule_create",
      description:
        "Propose a SCHEDULED background task: keryx runs an unattended agent on `prompt` at `cadence` and leaves a report " +
        "the operator reads later (the shell's Schedules section, /schedules). The operator ALWAYS sees a confirmation card " +
        "(cadence and next runs, prompt, runner, budget, where it runs, the account it acts as, what it may send, what gets " +
        "installed) and must say yes — you cannot confirm it. The task runs in a session of this project in auto mode, unless " +
        "you set `sandbox`. It sends nothing to GitHub unless `session.allow` names it: when the task needs that, ask the operator first. Rates and a ceiling are optional: cost is reported, never a limit." +
        (binding.openEditor === undefined ? "" : " Here, prefer schedule_editor: use this tool only when the operator asks to store the schedule straight from the chat, or schedule_editor is refused."),
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "short id: letters, digits, - _ . (max 64)" },
          ...SETTING_PROPERTIES,
        },
        required: ["name", "cadence", "prompt"],
        additionalProperties: false,
      },
      risk: "write",
    },
    confirmation: async (input, ctx) => {
      const nested = nestedAgentScheduleRefusal(binding.env);
      if (nested !== undefined) return { error: `schedule_create ${nested}` };
      const request = requestFromToolInput(input, binding);
      if ("error" in request) return request;
      return propose(input, ctx, request, request.gate !== undefined, () => draftSchedule(request, draftContext));
    },
    confirmationDeclined: (token) => {
      drafts.delete(token);
    },
    invoke: async (input, ctx): Promise<InteractiveToolResult> => {
      const draft = confirmed(input, ctx?.confirmationToken);
      if (draft === undefined) {
        return { output: "schedule_create: no operator-confirmed draft for this request — nothing was written or installed", isError: true };
      }
      try {
        const created = await confirmSchedule(binding.projectRoot, draft, binding.host ?? {}, binding.now?.());
        const oneTime = (draft.entry["on"] as { once?: string }).once !== undefined;
        return {
          output:
            `Schedule "${created.name}" is stored and installed (${created.backend}: ${created.unit}). It runs ` +
            `${oneTime ? "once" : `at "${draft.cron}"`}; next: ${draft.nextRuns[0]?.toISOString() ?? "—"}. Reports land in the shell's Schedules section.`,
          isError: false,
        };
      } catch (error) {
        return { output: `schedule_create failed — nothing is scheduled: ${error instanceof Error ? error.message : String(error)}`, isError: true };
      }
    },
  };

  const edit: InteractiveTool = {
    definition: {
      name: "schedule_edit",
      description:
        "Propose a CHANGE to a stored schedule: give its name and only the settings to change; the rest stays, and so does its run history. " +
        "A list (`tools`, `repos`, `domains`) replaces the whole stored list; `clear` takes a setting away. In `work`, give only the fields to change. The operator ALWAYS sees a card with the " +
        "settings that change, before and after, and must say yes. A schedule cannot be renamed.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "the schedule name from schedule_list" },
          ...SETTING_PROPERTIES,
          provider: { type: "string", description: "omit to keep the stored one; another provider or model drops the stored rates and effort" },
          model: { type: "string", description: "omit to keep the stored one" },
          clear: { type: "array", items: { type: "string", enum: Object.keys(CLEARABLE) }, description: "settings to take away" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      risk: "write",
    },
    confirmation: async (input, ctx) => {
      const nested = nestedAgentScheduleRefusal(binding.env);
      if (nested !== undefined) return { error: `schedule_edit ${nested}` };
      const request = editedFromToolInput(input, binding.projectRoot);
      if ("error" in request) return request;
      return propose(input, ctx, request, input["gate"] !== undefined, () => draftScheduleEdit(request.name, request, draftContext), `Change schedule ${cardSafe(request.name)}?`);
    },
    confirmationDeclined: (token) => {
      drafts.delete(token);
    },
    invoke: async (input, ctx): Promise<InteractiveToolResult> => {
      const draft = confirmed(input, ctx?.confirmationToken);
      if (draft === undefined) return { output: "schedule_edit: no operator-confirmed draft for this change — nothing was changed", isError: true };
      try {
        return { output: `Schedule ${editResultLine(await confirmScheduleEdit(binding.projectRoot, draft, binding.host ?? {}, binding.now?.()))} Next run: ${draft.nextRuns[0]?.toISOString() ?? "—"}.`, isError: false };
      } catch (error) {
        return { output: `schedule_edit failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
      }
    },
  };

  const list: InteractiveTool = {
    definition: {
      name: "schedule_list",
      description: "List this project's scheduled background tasks: cadence, enabled or paused, next run, last outcome and cost, last report path.",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      risk: "read",
    },
    invoke: async (): Promise<InteractiveToolResult> => {
      const rows = await listSchedules(binding.projectRoot, {
        ...(binding.host !== undefined ? { host: binding.host } : {}),
        ...(binding.now !== undefined ? { now: binding.now } : {}),
      });
      if (rows.length === 0) return { output: "no schedules", isError: false };
      return {
        output: rows
          .map(
            (r) =>
              `${r.name} [${r.enabled ? "enabled" : "paused"}] ${r.once !== undefined ? `once at ${describeOnce(r.once.at)}` : `cron "${r.cron}"`} next ${r.nextRun?.toISOString() ?? r.once?.state ?? "—"} ` +
              `last ${r.last === undefined ? "never" : `${r.last.outcome}${r.last.usd !== undefined ? ` $${r.last.usd.toFixed(4)}` : ""}`} ` +
              (r.failing === undefined ? "" : r.failing.runs > 0 ? `failing since ${r.failing.since} (${r.failing.runs} run(s), ${r.failing.kind}) ` : `on its fallback model since ${r.failing.since} `) +
              `report ${r.reportPath ?? "none"}`,
          )
          .join("\n"),
        isError: false,
      };
    },
  };
  const { openEditor } = binding;
  if (openEditor === undefined) return [create, edit, list];

  const editor: InteractiveTool = {
    definition: {
      name: "schedule_editor",
      description:
        "Open the app's task editor filled with a scheduled task you agreed with the operator in this chat. First show the wording of `prompt` and every setting " +
        "as text and wait for their yes; then call this. It stores nothing: the operator checks the form, changes what they like and saves it there, or comes back " +
        "to this chat. Name a stored schedule to open that one with your changes and give only the settings to change; `clear` takes a setting away.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "short id: letters, digits, - _ . (max 64); a stored schedule's name opens that schedule" },
          ...SETTING_PROPERTIES,
          clear: { type: "array", items: { type: "string", enum: Object.keys(CLEARABLE) }, description: "for a stored schedule: settings to take away" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      risk: "read",
    },
    invoke: async (input, ctx): Promise<InteractiveToolResult> => {
      const refused = (reason: string): InteractiveToolResult => ({ output: `schedule_editor: ${reason}`, isError: true });
      const origin = ctx?.workOrigin?.current();
      if (origin !== undefined && beganOutside(origin)) {
        return refused("this request did not come from the app, so the operator may not be in front of it. Propose the task with schedule_create or schedule_edit if this chat has them; otherwise ask the operator to repeat the request in the app");
      }
      const name = str(input["name"]);
      const rows = await listSchedules(binding.projectRoot, binding.host !== undefined ? { host: binding.host } : {});
      const stored = rows.some((row) => row.name === name);
      const request = stored ? editedFromToolInput(input, binding.projectRoot) : requestFromToolInput(input, binding);
      if ("error" in request) return refused(request.error);
      if (request.digest !== undefined || request.review !== undefined) return refused("the editor does not show this kind of schedule. Change it with schedule_edit");
      const now = binding.now?.() ?? new Date();
      // A one-time schedule that already ran keeps its past time; the operator picks a new one in the form.
      const cadence = stored && str(input["cadence"]) === undefined ? { cadence: request.cadence } : storedCadence(request.cadence, now);
      if ("error" in cadence) return refused(cadence.error);
      const draft = { ...request, cadence: cadence.cadence };
      // What keryx would refuse is told now, but the form still opens: the operator may choose another model or account there.
      // No card is shown here, so the form does not wait for GitHub to name the account.
      const checkContext: DraftContext = { ...draftContext, checkOnly: true };
      const checked = await (stored ? draftScheduleEdit(request.name, draft, checkContext) : draftSchedule(draft, checkContext));
      if (!(await openEditor({ project: binding.projectRoot, request: draft, ...(stored ? { replaces: request.name } : {}) }))) {
        return refused("the app could not open the editor for this chat. Nothing was stored");
      }
      return {
        output:
          `The task editor is opening with ${stored ? "your changes to the stored schedule" : "the new task"} "${cardSafe(request.name)}". Nothing is stored yet: the operator checks the form and saves it there, or comes back here to discuss changes. ` +
          "Do not also call schedule_create or schedule_edit for it." +
          (checked.ok ? "" : ` keryx will not save it as it is, so tell the operator what to fix: ${checked.problems.join("; ")}`),
        isError: false,
      };
    },
  };
  return [create, edit, list, editor];
}
