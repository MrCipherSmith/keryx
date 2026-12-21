import { settingsInspectionCommands } from "./settings-inspection";
import type { NativeRewindPort } from "./rewind";
import { LIMITS, validateArguments, validateControl, type Control } from "../../remote-control/protocol";
import type { NativeSessionRuntime } from "../native-runtime";
import type { NormalizedMessage } from "../../harness/provider/types";
import { executeReasoningCommand, reasoningCommands } from "./reasoning";
import type { SessionCommandEffect, SessionCommandInspection, SessionProjectReadPort } from "./effects";
import { projectInspectionCommands } from "./project-inspection";
import { acCheckCommands } from "./ac-check";
import { decisionFollowupCommands } from "./decision-followups";
import { projectRecordCommands } from "./project-records";
import { routingCategoryCommands } from "./routing-categories";
import { conversationCommands } from "./conversation";
import type { TasksApprovalPort, TasksIntegrationsPort } from "./tasks-integrations";

import type { OwnedControlCommand } from "../../remote-control/owned-controls";
import { questionCommands, type SessionQuestionPort } from "./questions";

import { approvalModeCommands, planCommands, type SessionRestriction } from "./plan";
import { sessionSettingsCommands } from "./session-settings";
import { refusedBeforeEffect, type RefusalCode } from "../refusal";
import { goalCommands } from "./goal";
import { sessionControlCommands } from "./session-control";
import type { SessionLifecyclePort, SessionLifecycleInput } from "../host-lifecycle";
export interface SessionCommandContext {
  rewind?: NativeRewindPort;
  lifecycle?: SessionLifecyclePort;
  lifecycleInput?: SessionLifecycleInput;
  actorId?: string;
  restriction?: () => SessionRestriction;
  close?: () => Promise<{ status: "closed" }>;
  interrupt?: () => Promise<{ status: "stopped" | "unknown" | "too-late" }>;
  questions?: SessionQuestionPort;
  /** This session's decision journal identity: what `/decisions reason|change` act on (session-scoped, as in the TUI). */
  decisionJournal?: { session: string; lastDecisionId(): string | undefined };
  cwd: string;
  nativeSessionDir: string;
  configDir?: string;
  runId?: string;
  turnId?: string;
  effect?: SessionCommandEffect;
  inspection?: SessionCommandInspection;
  integrations?: TasksIntegrationsPort;
  approvals?: TasksApprovalPort;
  authorizeIntegration?: (action: string) => Promise<void>;
  authorizeOwnedControl?: (command: OwnedControlCommand, args: Readonly<Record<string, Control["BoundedJson"] | undefined>>) => Promise<void>;
  ownedControlPermit?: { commandName: OwnedControlCommand; resourceDigest: string };
  projectContext?: SessionProjectReadPort;
  inspectionMode?: "hub-remote" | "local-native";
  operationId: string;
  record: Control["SessionRecord"];
  catalogue: Control["CommandCatalogue"];
  runtime: NativeSessionRuntime;
  history(): NormalizedMessage[];
  publicHistory?(): Control["SessionMessage"][];
  contributions?: readonly NativeCommandContribution[];
  /** Host-owned compaction of the active context; `focus` is carried into the compaction summary, as the TUI `/compact <focus>` does. */
  compact(options?: { focus?: string }): { removed: number; noop: boolean };
}
export interface NativeCommandContribution {
  entry: Control["CommandCatalogueEntry"];
  structuredResult?: boolean;
  execute(context: SessionCommandContext, request: Control["CommandInvoke"]): Promise<unknown>;
}
/** Shared typed domain handler used by headless and terminal adapters. No unknown command fallback. */
export async function executeSessionCommand(context: SessionCommandContext, request: Control["CommandInvoke"]): Promise<Control["CommandOutcome"]> {
  const entry = context.catalogue.entries.find((item) => item.commandName === request.commandName);
  let errorCode: Control["CommandOutcome"]["errorCode"] = null;
  let result: unknown = null;
  /** A handler of a class that may change something was reached: a refusal from here on says nothing about its effect. */
  let mayHaveActed = false;
  const contribution = [...projectInspectionCommands(), ...acCheckCommands(), ...decisionFollowupCommands(), ...projectRecordCommands(), ...routingCategoryCommands(), ...conversationCommands(), ...questionCommands(), ...sessionControlCommands(), ...goalCommands(), ...sessionSettingsCommands(), ...reasoningCommands(), ...planCommands(), ...approvalModeCommands(), ...settingsInspectionCommands(), ...(context.contributions ?? [])].reverse().find((item) => item.entry.commandName === request.commandName);
  if (request.catalogueDigest !== context.catalogue.catalogueDigest) errorCode = "stale-catalogue";
  else if (request.expectedConfigVersion !== context.record.config.configVersion) errorCode = "policy-changed";
  else if (entry === undefined) errorCode = "unknown-command";
  else if (entry.availability !== "available") errorCode = entry.availability === "implementation-gap" ? "implementation-gap" : "forbidden";
  else if (context.effect === undefined && context.ownedControlPermit?.commandName !== request.commandName && ["busy", "paused"].includes(context.record.state) && entry.busyPolicy === "reject") errorCode = "busy";
  else if (!validateArguments(entry.inputSchema, request.arguments).ok) errorCode = "invalid-arguments";
  else if (contribution !== undefined) {
    mayHaveActed = entry.mutationClass !== "read";
    try { result = await contribution.execute(context, request); }
    catch { result = { ok: false, error: { code: "domain-refused", message: "The native command did not complete under its current authority." } }; }
    if (typeof result === "object" && result !== null && "ok" in result && result.ok === false) {
      errorCode = "forbidden";
    }
  }
  else if (request.commandName === "reasoning") {
    // The session host applies every valid `reasoning` command itself (host.ts applyConfig, which records the choice), before
    // this handler is reached; this branch serves direct callers of the handler only.
    const args = request.arguments;
    if (args === null || typeof args !== "object" || Array.isArray(args) || !("effort" in args) || typeof args.effort !== "string"
      || !["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(args.effort) || Object.keys(args).length !== 1) errorCode = "invalid-arguments";
    else {
      const config = validateControl("SessionConfig", { ...context.record.config, reasoningEffort: args.effort, configVersion: context.record.config.configVersion + 1 });
      if (!config.ok || !context.runtime.routing(config.value).validate(config.value)) errorCode = "forbidden";
      else { const applied = executeReasoningCommand(args.effort === "none" ? "off" : args.effort, { current: context.record.config.reasoningEffort,
        commit: () => { context.record.config = config.value; context.record.version++; } });
        if (!applied.ok) errorCode = applied.error === "invalid-arguments" ? "invalid-arguments" : "forbidden";
        else result = args.effort;
      }
    }
  } else if (request.arguments === null || typeof request.arguments !== "object" || Array.isArray(request.arguments) || (!["history", "compact"].includes(request.commandName) && Object.keys(request.arguments).length !== 0)) errorCode = "invalid-arguments";
  else {
    const handlers: Record<string, () => unknown> = {
      help: () => context.catalogue,
      status: () => context.record,
      models: () => context.runtime.routing(context.record.config).availability(),
      routing: () => context.record.config.routing,
      history: () => { const all = context.publicHistory?.() ?? []; const count = (request.arguments as { count?: number }).count; return count === undefined ? all : all.slice(-count); },
      tasks: () => context.runtime.jobs.list().map((item) => ({ taskId: item.jobId, status: item.status, description: item.description ?? "" })),
      compact: () => { const focus = (request.arguments as { focus?: string }).focus; return context.compact(focus === undefined ? undefined : { focus }); },
      queue: () => ({ status: context.record.state, queueVersion: context.record.queueVersion }),
    };
    result = handlers[request.commandName]?.() ?? null;
  }
  // A text result is bounded against the schema the catalogue advertises, the one Hub validates an applied outcome against.
  const wireResult = contribution?.structuredResult === true && errorCode === null ? result
    : boundedCommandText(JSON.stringify(result ?? null), errorCode === null ? entry?.resultSchema ?? TEXT_RESULT : TEXT_RESULT);
  const parsed = validateControl("CommandOutcome", { operationId: context.operationId, sessionId: context.record.sessionId, commandName: request.commandName,
    status: errorCode === null ? request.commandName === "interrupt" && typeof result === "object" && result !== null && "status" in result && result.status === "unknown" ? "recovery-required" : "applied" : "rejected", sessionVersion: context.record.version, result: wireResult,
    confirmationId: null, errorCode, confirmation: null, runId: context.effect?.runId ?? null, turnId: context.effect?.turnId ?? null });
  if (!parsed.ok) throw new SessionCommandError(parsed.error.code);
  const outcome = deliverableCommandOutcome(parsed.value, context.catalogue);
  // Review r7: refused before any handler, or by a read, the command changed nothing, and the refusal says so to the bridge.
  return outcome.status === "rejected" && outcome.errorCode !== null && !mayHaveActed && (errorCode !== null || entry?.mutationClass === "read")
    ? refusedBeforeEffect(outcome, commandRefusalCode(outcome.errorCode)) : outcome;
}
const commandRefusalCode = (code: NonNullable<Control["CommandOutcome"]["errorCode"]>): RefusalCode =>
  code === "busy" ? "session-busy" : code === "policy-changed" ? "stale-version" : code === "invalid-arguments" || code === "stale-catalogue" || code === "unknown-command" ? code : "scope-denied";
export class SessionCommandError extends Error { constructor(readonly code: string) { super(code); this.name = "SessionCommandError"; } }

/** The result schema of every text-form native command. */
const TEXT_RESULT: Control["ArgumentSchema"] = { type: "string", maxLength: LIMITS.taskBytes };
/**
 * The longest prefix of `text`, cut between code points, that `schema` admits under Hub's own check (`validateArguments`: the
 * serialized JSON bytes against the task quota, the code points against `maxLength`). A cut between code points never splits a
 * UTF-8 sequence or a surrogate pair. Both measures only grow with the prefix, so the longest admitted one is a binary search.
 */
export function boundedCommandText(text: string, schema: Control["ArgumentSchema"] = TEXT_RESULT): string {
  if (validateArguments(schema, text).ok) return text;
  const points = Array.from(text);
  let admitted = 0; let refused = Math.min(points.length, LIMITS.taskBytes + 1);
  while (refused - admitted > 1) {
    const middle = Math.floor((admitted + refused) / 2);
    if (validateArguments(schema, points.slice(0, middle).join("")).ok) admitted = middle; else refused = middle;
  }
  return points.slice(0, admitted).join("");
}
/** Why an applied result is withheld: true whatever the command class, since a change the command made stays in the session state. */
export const UNDELIVERABLE_RESULT = "The native command's result does not satisfy the result schema its catalogue entry advertises, so it was withheld; any change the command made is visible in the session state.";
/**
 * Hub refuses an applied outcome whose result fails the advertised entry's result schema (`validateArguments`, remote-v2/events.ts),
 * and the refused event leaves the operation pending. The host applies that same check to every outgoing outcome first and sends a
 * rejection with the reason instead. Other statuses carry no result Hub validates and pass unchanged.
 */
export function deliverableCommandOutcome(outcome: Control["CommandOutcome"], catalogue: Control["CommandCatalogue"]): Control["CommandOutcome"] {
  if (outcome.status !== "applied") return outcome;
  const entry = catalogue.entries.find((item) => item.commandName === outcome.commandName);
  if (entry !== undefined && validateArguments(entry.resultSchema, outcome.result).ok) return outcome;
  return { ...outcome, status: "rejected", errorCode: "implementation-gap", result: JSON.stringify({ error: UNDELIVERABLE_RESULT }), confirmationId: null, confirmation: null };
}
