// The AnswerProvider and the session-side ask (flow 540, task T6, plan A1.1, R5, R6, AC3, AC4).
//
// Two halves, in two processes:
//
//   `createAssistantProvider(deps).consider(request)`   the assistant's side. Classifies, applies the
//       rights policy, asks the model for a suggestion, and ALWAYS returns `escalate`. Suggest-only is the
//       whole of this phase: the `answer` arm of `AnswerOutcome` exists for A2 and nothing here builds it.
//       Every failure (a throw, no credential, a timeout, a stopped assistant, a reached cap, an unreadable
//       or writable rights file, a stale session) is an `escalate` with a reason. It never allows, never
//       denies, and never writes a resolution: the row stays `pending` so the operator can still answer
//       it once (broker.ts), and the session's own human legs are untouched.
//
//   `askViaAssistant(request, deps)`   the session's side. A session that did not opt in gets
//       `not-opted-in` before anything is read or written. An opted-in session puts the request in the
//       inbox and waits for a resolution under a deadline; anything but an operator's answer, and the
//       deadline itself, is `fall-back-to-human`, which the caller treats as "the assistant leg said
//       nothing" (the human legs of the race decide).
//
// Why the class is checked twice: the session classified the request when it raised it, and the
// assistant does not trust that. Where the stored command is a publish or a destructive command the
// stricter class wins. A re-derivation that finds no evidence leaves the stored class alone, because
// the row does not carry what the permission layer knew (its `ApprovalMeta`).

import { isDestructiveCommand, isPublishCommand } from "../lib/command-risk";
import { redactSensitiveLines } from "../security/service";
import { awaitResolution, submitRequest, type SubmitResult } from "./broker";
import { currentDeadlineMs, loadAssistantConfig } from "./config";
import { journalUndelivered } from "./journal";
import { buildProposalPrompt } from "./input-minimisation";
import { proposeWithModel, type ProposeDeps, type ProposeInput, type ProposeResult } from "./model-tier";
import { decide, parseProposal, type AssistantSuggestion } from "./rights-policy";
import { loadRights, type LoadRightsResult } from "./rights";
import { assistantAnswerFits, assistantMayAnswer } from "./request-answer";
import { recordSpend } from "./spend-ledger";
import { dropIfStale } from "./stale";
import { isAssistantChatRequest, isFloorClass, isRequestClass, type AssistantAnswer, type AssistantRequest, type AssistantTier, type RequestClass } from "./types";

export type AnswerOutcome =
  | { kind: "escalate"; reason: string; suggestion?: AssistantSuggestion; model?: string }
  /** For A2. This implementation never returns it. */
  | { kind: "answer"; answer: AssistantAnswer; ruleMatched: string };

export interface AnswerProvider {
  consider(request: AssistantRequest): Promise<AnswerOutcome>;
}

export const DEFAULT_PROPOSE_TIMEOUT_MS = 30_000;

export interface AssistantProviderDeps {
  /** The user-global keryx directory seam. */
  dir?: string;
  /** Test seam; production reads `rights.json` on every call. */
  rights?: () => LoadRightsResult;
  /** Test seam; production is `proposeWithModel` on the configured triage tier. */
  propose?: (input: ProposeInput) => Promise<ProposeResult>;
  proposeDeps?: ProposeDeps;
  /** The assistant was asked to stop. Checked before and after the model call. */
  isStopped?: () => boolean;
  /** A spend or request cap is reached (A2.2 builds the real one). */
  capReached?: () => boolean;
  timeoutMs?: number;
  tier?: AssistantTier;
  /** The session's current state ref, when known. A different one drops the request and asks again. */
  currentStateRef?: (request: AssistantRequest) => string | undefined;
  reask?: (request: AssistantRequest) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function commandOf(args: unknown): string | undefined {
  if (typeof args === "string") return args;
  if (isRecord(args) && typeof args.command === "string") return args.command;
  return undefined;
}

/**
 * The class to judge: the session's, unless the stored command is evidence of a stricter one. A row the
 * assistant's own chat raised is `self-request` (the R8 floor) whatever class it was stored with (R22).
 */
export function effectiveClass(request: AssistantRequest): RequestClass {
  if (isAssistantChatRequest(request)) return "self-request";
  if (!isRequestClass(request.class)) return "unknown";
  if (isFloorClass(request.class)) return request.class;
  const command = commandOf(request.args);
  if (command !== undefined) {
    try {
      if (isPublishCommand(command)) return "publish";
      if (isDestructiveCommand(command)) return "destructive";
    } catch {
      return "unknown";
    }
  }
  return request.class;
}

/**
 * `floor-class` or `rights-never` when the request is settled before any model call: a floor class always
 * (even when the rights file cannot be read), `rights-never` when the rights file says so. Undefined otherwise.
 */
export function decidedBeforeModel(request: AssistantRequest, loaded: LoadRightsResult): "floor-class" | "rights-never" | undefined {
  const judged: AssistantRequest = { ...request, class: effectiveClass(request) };
  if (isFloorClass(judged.class)) return "floor-class";
  if (!loaded.ok) return undefined;
  const early = decide(judged, loaded.rights, undefined);
  return early.reason === "floor-class" || early.reason === "rights-never" ? early.reason : undefined;
}

const escalate = (reason: string, extra: Omit<Extract<AnswerOutcome, { kind: "escalate" }>, "kind" | "reason"> = {}): AnswerOutcome => ({ kind: "escalate", reason, ...extra });

async function proposeWithTimeout(
  propose: (input: ProposeInput) => Promise<ProposeResult>,
  input: ProposeInput,
  timeoutMs: number,
): Promise<ProposeResult> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ProposeResult>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ ok: false, reason: "timeout" });
    }, timeoutMs);
  });
  try {
    return await Promise.race([propose({ ...input, signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function createAssistantProvider(deps: AssistantProviderDeps = {}): AnswerProvider {
  const propose = deps.propose ?? ((input: ProposeInput) => proposeWithModel(input, deps.proposeDeps ?? {}));
  const timeoutMs = deps.timeoutMs ?? DEFAULT_PROPOSE_TIMEOUT_MS;

  async function run(request: AssistantRequest): Promise<AnswerOutcome> {
    if (deps.isStopped?.() === true) return escalate("assistant-stopped");
    const loaded = (deps.rights ?? (() => loadRights(deps.dir)))();
    if (!loaded.ok) return escalate(`rights-unavailable: ${loaded.reason}`);

    const judged: AssistantRequest = { ...request, class: effectiveClass(request) };
    // Floor and never decide before any model call: nothing is spent and nothing is sent for them.
    const early = decide(judged, loaded.rights, undefined);
    if (early.reason === "floor-class" || early.reason === "rights-never") return escalate(early.reason);

    if (deps.capReached?.() === true) return escalate("cap-reached");

    const tier = deps.tier ?? (() => {
      const config = loadAssistantConfig(deps.dir);
      return config.ok ? config.config.tiers.triage : "light";
    })();
    const prompt = buildProposalPrompt(judged);
    const input: ProposeInput = {
      tier,
      system: prompt.system,
      user: prompt.user,
      maxOutputTokens: 400,
      onModelCall: (call) => recordSpend({ ...call, sessionId: request.sessionId, projectRoot: request.project, surface: "assistant-decider" }, { configDir: deps.dir }),
    };
    const proposed = await proposeWithTimeout(propose, input, timeoutMs);

    if (deps.isStopped?.() === true) return escalate("assistant-stopped");
    if (!proposed.ok) return escalate(proposed.reason === "timeout" ? "timeout" : `model-unavailable: ${proposed.reason}`);

    if (deps.currentStateRef !== undefined) {
      const dropped = dropIfStale(request, deps.currentStateRef(request), {
        ...(deps.dir === undefined ? {} : { dir: deps.dir }),
        ...(deps.reask === undefined ? {} : { reask: deps.reask }),
      });
      if (dropped.stale) return escalate("stale-state");
    }

    const decision = decide(judged, loaded.rights, parseProposal(proposed.text));
    return escalate(decision.reason, {
      ...(decision.suggestion === undefined ? {} : { suggestion: decision.suggestion }),
      model: `${proposed.model.providerId}/${proposed.model.modelId}`,
    });
  }

  return {
    async consider(request) {
      try {
        return await run(request);
      } catch {
        return escalate("provider-error");
      }
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The session's side.

export interface AskViaAssistantDeps {
  /** The session opted in. False returns before anything is read or written. */
  optedIn: boolean;
  dir?: string;
  /** How long to wait; the assistant's `deadlineSeconds` when the caller passes none. */
  deadlineMs?: number;
  pollMs?: number;
  signal?: AbortSignal;
}

export type AskViaAssistantResult =
  | { kind: "not-opted-in" }
  /** `via`: the resolution's `reason`, where the answer was given (`telegram`, `desktop`, `assistant-chat`, ...). */
  | { kind: "answered"; answer: AssistantAnswer; decidedBy: "operator" | "assistant"; via?: string }
  | { kind: "fall-back-to-human"; reason: string };

export const DEFAULT_POLL_MS = 500;

/** The fall-back reason when the assistant answered a request this session does not let it answer. */
export const ASSISTANT_MAY_NOT_ANSWER = "assistant-may-not-answer";

/**
 * A request the inbox refused never reaches the operator, so it leaves a journal line saying why. The line
 * carries the reason and the request's identity, never its arguments; the project path is redacted.
 */
function journalRefusal(request: AssistantRequest, reason: Extract<SubmitResult, { ok: false }>["reason"], dir: string | undefined): void {
  try {
    journalUndelivered(
      {
        request: { id: request.id, sessionId: redactSensitiveLines(request.sessionId), project: redactSensitiveLines(request.project), class: request.class },
        ruleMatched: null,
        rightsVersion: null,
        model: null,
        note: `not relayed: the assistant inbox refused the request (${reason})`,
      },
      dir,
    );
  } catch {
    // The journal cannot be written; the session's own human legs still decide.
  }
}

/** Where the answer was given, for a row linked to a registry record (the only reader of it): the record names the place. */
const viaOf = (request: AssistantRequest, reason: string | undefined): { via?: string } =>
  request.registryId === undefined || reason === undefined ? {} : { via: reason };

export async function askViaAssistant(request: AssistantRequest, deps: AskViaAssistantDeps): Promise<AskViaAssistantResult> {
  if (!deps.optedIn) return { kind: "not-opted-in" };
  try {
    // The same live read the running assistant makes on every press and poll (config.ts currentDeadlineMs).
    const deadlineMs = deps.deadlineMs ?? currentDeadlineMs(deps.dir);
    // The row carries the deadline this session waits with, so the assistant never answers it after the session
    // gave up, whatever config.json says by the time the row is posted (review r2 F-020).
    // No deadline is not stamped. The pid lets the assistant close the row if this process dies while it waits.
    const stamped: AssistantRequest = {
      ...request,
      askerPid: process.pid,
      ...(Number.isSafeInteger(deadlineMs) && deadlineMs > 0 ? { deadlineMs } : {}),
    };
    const submitted = submitRequest(stamped, deps.dir);
    if (!submitted.ok) {
      journalRefusal(request, submitted.reason, deps.dir);
      return { kind: "fall-back-to-human", reason: submitted.reason };
    }
    const outcome = await awaitResolution(request.id, {
      deadlineMs,
      pollMs: deps.pollMs ?? DEFAULT_POLL_MS,
      ...(deps.dir === undefined ? {} : { dir: deps.dir }),
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    });
    if (outcome.kind === "deadline") return { kind: "fall-back-to-human", reason: "deadline" };
    const resolution = outcome.resolution;
    if (resolution.status !== "answered" || resolution.answer === undefined) {
      return { kind: "fall-back-to-human", reason: resolution.status };
    }
    // An operator answer (a Telegram press, Keryx Desktop) settles it. An answer the assistant chat wrote for a
    // project session it drove (request-answer.ts) settles it only when this session, judging the request it raised
    // itself, agrees the assistant may answer it: a dangerous request falls back to the human legs whatever was written.
    if (resolution.decidedBy === "assistant") {
      // A request cut before the assistant saw it whole may only be denied (`denyOnly`).
      if (!assistantAnswerFits(assistantMayAnswer(request, undefined, deps.dir), resolution.answer).ok) {
        return { kind: "fall-back-to-human", reason: ASSISTANT_MAY_NOT_ANSWER };
      }
      return { kind: "answered", answer: resolution.answer, decidedBy: "assistant", ...viaOf(request, resolution.reason) };
    }
    if (resolution.decidedBy !== "operator") return { kind: "fall-back-to-human", reason: "unattributed-answer" };
    return { kind: "answered", answer: resolution.answer, decidedBy: "operator", ...viaOf(request, resolution.reason) };
  } catch {
    return { kind: "fall-back-to-human", reason: "ask-failed" };
  }
}
