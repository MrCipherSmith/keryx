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
//   schedule_list (risk `read`). What is scheduled, when it runs next, and how it last went.
//
// These tools are offered only to the interactive TUI agent (`binding` present).
// They are never offered to a subagent, an external child, a side worker, or an
// unattended run. `schedule_create` is on the unattended exclusion list as well.

import { randomUUID } from "node:crypto";
import type { InteractiveTool, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";
import { unattendedOriginNote, unattendedOriginRefusal } from "../harness/tool/builtin/work-origin";
import { GRANTED_TOOL_CATALOGUE } from "../trigger/granted-tools";
import { GATE_SCRIPT_INTERPRETERS, type GateScriptInterpreter } from "../trigger/config";
import { WORK_MAX_ITEMS, WORK_PERMISSIONS, WORK_SOURCES } from "../trigger/work-config";
import type { ScheduleHost } from "../trigger/install";
import {
  confirmSchedule,
  draftSchedule,
  listSchedules,
  nestedAgentScheduleRefusal,
  type DraftContext,
  type ScheduleDraft,
  type ScheduleRequest,
} from "../trigger/schedules";
import { providerHasUsableCredential } from "./trigger-dispatch";

/** Flow 302: the real checks, reused so a draft agrees with what `keryx trigger run` would do. Production's default; tests inject a fake to stay hermetic. */
async function defaultCheckCredential(provider: string, model: string): ReturnType<NonNullable<DraftContext["checkCredential"]>> {
  return providerHasUsableCredential({ provider, model });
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
function workFromToolInput(value: unknown): { readonly work?: ScheduleRequest["work"] } | { readonly error: string } {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) return { error: "work: must be an object with sources" };
  const unknown = Object.keys(value).filter((k) => !["sources", "issueLabel", "maxItems", "allow"].includes(k));
  if (unknown.length > 0) return { error: `work: unknown field ${unknown.join(", ")}` };
  if (!Array.isArray((value as { sources?: unknown }).sources)) return { error: `work.sources: must list one or more of ${WORK_SOURCES.join(", ")}` };
  return { work: value as ScheduleRequest["work"] };
}

/** Turn the model's input into a request, or say what is missing. */
export function requestFromToolInput(input: Record<string, unknown>, binding: ScheduleToolBinding): ScheduleRequest | { error: string } {
  const defaults = binding.defaults?.();
  const rates = (input["rates"] ?? {}) as Record<string, unknown>;
  const missing: string[] = [];
  const name = str(input["name"]);
  const cadence = str(input["cadence"]);
  const prompt = str(input["prompt"]);
  const provider = str(input["provider"]) ?? defaults?.provider;
  const model = str(input["model"]) ?? defaults?.model;
  const inRate = num(rates["inputUsdPerMTok"]);
  const outRate = num(rates["outputUsdPerMTok"]);
  const ceiling = num(input["ceilingUsd"]);
  if (name === undefined) missing.push("name");
  if (cadence === undefined) missing.push("cadence");
  if (prompt === undefined) missing.push("prompt");
  if (provider === undefined) missing.push("provider");
  if (model === undefined) missing.push("model");
  if (missing.length > 0) return { error: `missing ${missing.join(", ")} — ask the operator for what you do not know` };
  const gate = gateFromToolInput(input["gate"]);
  if ("error" in gate) return gate;
  const work = workFromToolInput(input["work"]);
  if ("error" in work) return work;
  const mode = input["permissionMode"];
  const network = input["network"];
  const domains = strings(input["domains"]);
  const ports = numbers(input["ports"]);
  const maxSeconds = num(input["maxSeconds"]);
  return {
    name: name!,
    cadence: cadence!,
    prompt: prompt!,
    provider: provider!,
    model: model!,
    ...(inRate !== undefined && outRate !== undefined ? { rates: { inputUsdPerMTok: inRate, outputUsdPerMTok: outRate } } : {}),
    ...(ceiling !== undefined ? { ceilingUsd: ceiling } : {}),
    ...(maxSeconds !== undefined ? { maxSeconds } : {}),
    ...(mode === "ask" || mode === "trust" || mode === "auto" ? { permissionMode: mode } : work.work !== undefined ? { permissionMode: "trust" as const } : {}),
    ...(network === "off" || network === "full" || network === "allowlist" ? { network } : {}),
    ...(domains.length > 0 ? { domains } : {}),
    ...(ports.length > 0 ? { ports } : {}),
    tools: strings(input["tools"]),
    repos: strings(input["repos"]),
    ...(gate.gate !== undefined ? { gate: gate.gate } : {}),
    ...(work.work !== undefined ? { work: work.work } : {}),
  };
}

export function scheduleTools(binding: ScheduleToolBinding): InteractiveTool[] {
  // The draft whose card the operator saw, keyed by a one-time token issued by
  // `confirmation` (flow 295 F8). The driver hands that token to `invoke` ONLY after
  // the operator's yes; a declined card deletes the draft. So nothing can store a
  // draft the operator refused, including a caller that skips the driver. Invoke never
  // re-drafts, so what is stored is exactly what was shown.
  const drafts = new Map<string, { readonly input: string; readonly draft: ScheduleDraft }>();
  const key = (input: Record<string, unknown>): string => JSON.stringify(input);

  const create: InteractiveTool = {
    definition: {
      name: "schedule_create",
      description:
        "Propose a SCHEDULED background task: keryx runs an unattended agent on `prompt` at `cadence` and leaves a report " +
        "the operator reads later (the shell's Schedules section, /schedules). The operator ALWAYS sees a confirmation card " +
        "(cadence and next runs, prompt, runner, budget, network, granted tools with the account they act as, what gets " +
        "installed) and must say yes — you cannot confirm it. Granted tools run the operator's own credentials OUTSIDE the " +
        "sandbox and return only redacted output; grant only what the task needs. Ask the operator which permission mode the " +
        "unattended run uses (ask, trust or auto). Rates and a ceiling are optional: cost is reported, never a limit.",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "short id: letters, digits, - _ . (max 64)" },
          cadence: { type: "string", description: 'cron, or "every N hours", "every N minutes", "daily at HH:MM", "weekdays at HH:MM"' },
          prompt: { type: "string", description: "the task, in the operator's words, for the scheduled agent" },
          provider: { type: "string", description: "default: this session's provider" },
          model: { type: "string", description: "default: this session's model" },
          rates: {
            type: "object",
            properties: { inputUsdPerMTok: { type: "number" }, outputUsdPerMTok: { type: "number" } },
            required: ["inputUsdPerMTok", "outputUsdPerMTok"],
            description: "optional: only prices the report; without it the cost reads \"cost unknown\"",
          },
          ceilingUsd: { type: "number", description: "optional, informational: a run over it is reported \"over the ceiling\" and never stopped" },
          maxSeconds: { type: "number", description: "per-run wall-clock limit (default 600)" },
          permissionMode: {
            type: "string",
            enum: ["ask", "trust", "auto"],
            description:
              "ask (default): every command that needs approval is DENIED, since nobody answers an unattended run; " +
              "trust: non-destructive commands run in the sandbox; auto: every command runs in the sandbox except credential-touching ones",
          },
          network: {
            type: "string",
            enum: ["off", "full", "allowlist"],
            description:
              'the scheduled agent\'s shell network; default off. "allowlist" (Linux only) reaches only `domains`, through a ' +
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
          tools: { type: "array", items: { type: "string", enum: GRANTED_TOOL_CATALOGUE.map((s) => s.id) } },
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
              "or review requests, and prepares fixes and reviews that wait for `keryx schedule publish`. `prompt` is then only standing notes. Needs mode trust (the default here) or auto; no gate.",
            properties: {
              sources: { type: "array", items: { type: "string", enum: [...WORK_SOURCES] } },
              issueLabel: { type: "string", description: "only issues with this label" },
              maxItems: { type: "integer", description: `items per run (default 3, max ${WORK_MAX_ITEMS})` },
              allow: {
                type: "array",
                items: { type: "string", enum: [...WORK_PERMISSIONS] },
                description: "what it may send to GitHub WITHOUT asking. Default nothing. Set it only when the operator said so for this schedule",
              },
            },
            required: ["sources"],
            additionalProperties: false,
          },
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
      const unasked = unattendedOriginRefusal(ctx?.workOrigin?.current(), request.permissionMode);
      if (unasked !== undefined) return { error: unasked };
      // A gate script acts without asking in every permission mode, so the same origins may not bring one.
      if (request.gate !== undefined && unattendedOriginRefusal(ctx?.workOrigin?.current(), "auto") !== undefined) {
        return {
          error:
            "a gate script runs outside the sandbox without asking, and work that began with a Telegram or Team Hub message asks before every action. " +
            "Propose the schedule without a gate, or tell the operator to ask for it in their own keryx shell or Keryx Desktop",
        };
      }
      const drafted = await draftSchedule(request, {
        projectRoot: binding.projectRoot,
        checkCredential: binding.checkCredential ?? defaultCheckCredential,
        ...(binding.host !== undefined ? { host: binding.host } : {}),
        ...(binding.now !== undefined ? { now: binding.now } : {}),
        ...(binding.resolveProgram !== undefined ? { resolveProgram: binding.resolveProgram } : {}),
        ...(binding.accountOf !== undefined ? { accountOf: binding.accountOf } : {}),
      });
      if (!drafted.ok) return { error: drafted.problems.join("; ") };
      const token = randomUUID();
      drafts.set(token, { input: key(input), draft: drafted.draft });
      return { card: [...drafted.draft.card, ...unattendedOriginNote(ctx?.workOrigin?.current(), request.permissionMode)], token };
    },
    confirmationDeclined: (token) => {
      drafts.delete(token);
    },
    invoke: async (input, ctx): Promise<InteractiveToolResult> => {
      const token = ctx?.confirmationToken;
      const pending = token === undefined ? undefined : drafts.get(token);
      if (token !== undefined) drafts.delete(token);
      if (pending === undefined || pending.input !== key(input)) {
        return { output: "schedule_create: no operator-confirmed draft for this request — nothing was written or installed", isError: true };
      }
      const draft = pending.draft;
      try {
        const created = await confirmSchedule(binding.projectRoot, draft, binding.host ?? {});
        return {
          output:
            `Schedule "${created.name}" is stored and installed (${created.backend}: ${created.unit}). It runs at ` +
            `"${draft.cron}"; next: ${draft.nextRuns[0]?.toISOString() ?? "—"}. Reports land in the shell's Schedules section.`,
          isError: false,
        };
      } catch (error) {
        return { output: `schedule_create failed — nothing is scheduled: ${error instanceof Error ? error.message : String(error)}`, isError: true };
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
              `${r.name} [${r.enabled ? "enabled" : "paused"}] cron "${r.cron}" next ${r.nextRun?.toISOString() ?? "—"} ` +
              `last ${r.last === undefined ? "never" : `${r.last.outcome}${r.last.usd !== undefined ? ` $${r.last.usd.toFixed(4)}` : ""}`} ` +
              `report ${r.reportPath ?? "none"}`,
          )
          .join("\n"),
        isError: false,
      };
    },
  };
  return [create, list];
}
