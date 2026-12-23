// `_keryx/assistant/send_to_project` (flow 541, T10, R21): keryx's assistant chat asks Desktop to submit a text to a
// project's session. Two halves meet in the host (src-tauri/src/assistant_chat.rs):
//
//   - the assistant chat's client hands the agent request, with its JSON-RPC id, to the host (`answerSendToProject`).
//     The host opens or brings forward the project, waits for its session to take the text, and answers keryx
//     `{opened: true, sessionId}` or `{opened: false, reason}` itself, exactly once per request id: a replay of the
//     request (a view that took the chat over) runs nothing, and the client writes no answer of its own;
//   - the target project view's session takes the text when it is ready (`deliverToSession`, driven by
//     `useAssistantDeliveries`) and reports which session took it, or why it could not.
//
// keryx only sends the request to a client that set `_meta.keryx.assistantSendToProject: true` at `initialize`
// (`ASSISTANT_CLIENT_META`), and only after the operator approved the send.
//
// The same request marked `setModel: true` carries no text: `project_session_set_model` switches held session
// `projectSessionId` to `model`, for that session only and only between turns (`switchSessionModel`).
//
// Marked `ask: true` it carries a `question` and no text: `project_session_ask` asks the shown session on its Side path
// and hears its status (`askSession`). Marked `stop: true` it stops the running turn of `projectSessionId` (the shown
// session when absent) as Stop does, or, with a text, as Send now does (`stopSession`). Neither opens a project: the
// host answers both only from a view that already shows it.

import { NO_REPLY } from "../acp/client";
import { errMessage } from "../lib/format";
import { stopReasonNotice } from "../session/clientRules";
import { isUntouched, lostText, type AssistantReservation, type ConvState, type Item } from "../session/reducer";

export { isUntouched };
import type { Fatal } from "../session/useAcpSession";
import {
  assistantSendToProject,
  type AssistantDelivery,
  type AssistantDeliveryReport,
  type ModelOutcome,
  type ModelSwitch,
  type RequestId,
  type SessionControl,
  type SessionStatusReport,
  type SendToProjectAnswer,
} from "../platform/assistant";

export const SEND_TO_PROJECT_METHOD = "_keryx/assistant/send_to_project";

/**
 * The `initialize` `clientCapabilities._meta.keryx` flags: keryx may send `send_to_project` to this client, and this
 * client returns the project session's reply to it (`_keryx/assistant/project_reply`, sent by the host once the turn
 * the text started ends: see `watchedTurnOutcome`). `assistantSetSessionModel`: keryx may pass `setModel` on a send to
 * a project, which Desktop applies, and gates `project_session_set_model` on this flag. `assistantSendTargetSession`: a
 * text may name the one session it is for (`projectSessionId`), and is refused when the project shows another.
 */
export const ASSISTANT_CLIENT_META = { assistantSendToProject: true, assistantProjectReplies: true, assistantSetSessionModel: true, assistantSessionControl: true, assistantSendTargetSession: true } as const;

/**
 * The `_meta.keryx` key under which this client states the host's answer bound for a send, in milliseconds (review r1
 * F-034): the host's open plus its wait for a session (src-tauri `SEND_ANSWER_BOUND`), as the host's start answer gives
 * it. keryx waits that long plus a grace, so the figure has one home, the host.
 */
export const SEND_TO_PROJECT_ANSWER_MS_META = "assistantSendToProjectAnswerMs";

/** The send's part of the `initialize` `_meta.keryx`: the capability, and the host's answer bound when it gave one. */
export function assistantClientMeta(answerMs: number | undefined): Record<string, unknown> {
  const stated = answerMs !== undefined && Number.isFinite(answerMs) && answerMs > 0;
  return { ...ASSISTANT_CLIENT_META, ...(stated ? { [SEND_TO_PROJECT_ANSWER_MS_META]: answerMs } : {}) };
}

export interface SendToProjectParams {
  sessionId: string;
  project: string;
  text: string;
  newSession: boolean;
  /** The assistant chat's permission mode: a new session opened for the text starts in it. Absent: its own default. */
  mode?: SessionMode;
  /** The model a new session opened for the text runs on (`provider/model`). Absent: the project's default. */
  model?: string;
  /** A model switch, not a text (`project_session_set_model`): held session `projectSessionId` goes onto `model`. */
  setModel?: true;
  /** The held session a switch or stop is for; on a plain text, the only session that may take it (else it is refused). */
  projectSessionId?: string;
  /** A question for the shown session's Side path (`project_session_ask`): no text. */
  ask?: true;
  question?: string;
  /** Stop `projectSessionId`'s (or the shown session's) turn; `text`, when not empty, goes next (`project_session_stop`). */
  stop?: true;
  /**
   * Where the work of `text` began, in keryx's word (`telegram`, `session`): it goes to the project's keryx with the
   * prompt, which decides by it whether the turn asks before every action. Absent from an older keryx: that turn asks.
   */
  workOrigin?: string;
}

/** The longest question the Side path takes; keryx's own bound. */
export const QUESTION_MAX = 4_000;

/** The session modes a send may carry (keryx's `session/set_mode` ids). */
export const SESSION_MODES = ["ask", "trust", "auto"] as const;
export type SessionMode = (typeof SESSION_MODES)[number];

/** The most characters a model value may have; keryx's own bound. */
export const MODEL_VALUE_MAX = 200;

/** Hands the request to the host, which answers keryx; false when the request is answered elsewhere already. */
export type Forward = (
  project: string,
  text: string,
  newSession: boolean,
  requestId: RequestId,
  mode?: SessionMode,
  model?: string,
  switchModel?: ModelSwitch,
  control?: SessionControl,
) => Promise<boolean>;

// A C0 or C1 control character, or DEL.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** keryx's words for where work began are short names; anything else is not passed on, and the project's session then asks. */
const originField = (value: unknown): { workOrigin?: string } => (typeof value === "string" && /^[a-z]{1,20}$/.test(value) ? { workOrigin: value } : {});

/** A model value a session can be switched to: a short plain string. */
function modelValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= MODEL_VALUE_MAX && !CONTROL.test(trimmed) ? trimmed : undefined;
}

const isSessionId = (value: unknown): value is string => typeof value === "string" && value.trim() !== "" && value.length <= 200 && !CONTROL.test(value);

/** The request's params, or what is wrong with them. */
export function parseSendToProject(params: unknown): SendToProjectParams | { invalid: string } {
  if (typeof params !== "object" || params === null || Array.isArray(params)) return { invalid: "the params are not an object" };
  const p = params as Record<string, unknown>;
  if (typeof p.project !== "string" || !p.project.trim()) return { invalid: "`project` is missing" };
  const sessionId = typeof p.sessionId === "string" ? p.sessionId : "";
  if (p.ask === true) {
    if (typeof p.question !== "string" || !p.question.trim()) return { invalid: "`question` is missing" };
    if (p.question.trim().length > QUESTION_MAX) return { invalid: `\`question\` is longer than ${QUESTION_MAX} characters` };
    return { sessionId, project: p.project, text: "", newSession: false, ask: true, question: p.question.trim() };
  }
  if (p.stop === true) {
    const target = p.projectSessionId;
    if (target !== undefined && !isSessionId(target)) return { invalid: "`projectSessionId` is not a session id" };
    if (p.text !== undefined && typeof p.text !== "string") return { invalid: "`text` is not a string" };
    const text = typeof p.text === "string" && p.text.trim() ? p.text : "";
    return { sessionId, project: p.project, text, newSession: false, stop: true, ...originField(p.workOrigin), ...(typeof target === "string" ? { projectSessionId: target.trim() } : {}) };
  }
  if (p.setModel === true) {
    // A model switch carries no text; its model and session are required, never dropped.
    const model = modelValue(p.model);
    if (!model) return { invalid: "`model` is not a model value" };
    if (typeof p.projectSessionId !== "string" || !p.projectSessionId.trim()) return { invalid: "`projectSessionId` is missing" };
    return {
      sessionId: typeof p.sessionId === "string" ? p.sessionId : "",
      project: p.project,
      text: "",
      newSession: false,
      model,
      setModel: true,
      projectSessionId: p.projectSessionId,
    };
  }
  if (typeof p.text !== "string" || !p.text.trim()) return { invalid: "`text` is missing" };
  if (p.newSession !== undefined && typeof p.newSession !== "boolean") return { invalid: "`newSession` is not a boolean" };
  // An unknown mode is dropped, not refused: the session then starts in its own default, as before keryx sent one.
  const mode = SESSION_MODES.find((known) => known === p.mode);
  // A model is for a new session only; a value that is not a plain short string is dropped likewise.
  const newSession = p.newSession === true;
  // A text for one session is never sent on without it: a malformed id is refused, not dropped.
  const target = p.projectSessionId;
  if (target !== undefined && (newSession || !isSessionId(target))) return { invalid: "`projectSessionId` is not an open session's id" };
  const model = newSession ? modelValue(p.model) : undefined;
  return {
    sessionId: typeof p.sessionId === "string" ? p.sessionId : "",
    project: p.project,
    text: p.text,
    newSession,
    ...originField(p.workOrigin),
    ...(mode ? { mode } : {}),
    ...(model ? { model } : {}),
    ...(target !== undefined ? { projectSessionId: target.trim() } : {}),
  };
}

/**
 * The client's part of one `send_to_project` request `id`. Once the host took the request it answers keryx itself
 * (`NO_REPLY` here), so a request handed from view to view is delivered and answered once. Never rejects: invalid
 * params, and a host that refused the request before taking it, become `{opened: false, reason}`, which keryx turns
 * into a tool error naming the cause.
 */
export async function answerSendToProject(params: unknown, id: RequestId, forward: Forward = assistantSendToProject): Promise<SendToProjectAnswer | typeof NO_REPLY> {
  const parsed = parseSendToProject(params);
  if ("invalid" in parsed) return { opened: false, reason: `invalid: ${parsed.invalid}` };
  const began: SessionControl = parsed.workOrigin !== undefined ? { workOrigin: parsed.workOrigin } : {};
  try {
    if (parsed.ask) {
      await forward(parsed.project, "", false, id, undefined, undefined, undefined, { ask: parsed.question ?? "" });
    } else if (parsed.stop) {
      const control: SessionControl = { ...began, stop: true, ...(parsed.projectSessionId !== undefined ? { projectSessionId: parsed.projectSessionId } : {}) };
      await forward(parsed.project, parsed.text, false, id, undefined, undefined, undefined, control);
    } else if (parsed.setModel && parsed.projectSessionId !== undefined) {
      await forward(parsed.project, "", false, id, undefined, parsed.model, { projectSessionId: parsed.projectSessionId });
    } else if (parsed.projectSessionId !== undefined) {
      await forward(parsed.project, parsed.text, false, id, parsed.mode, undefined, undefined, { ...began, projectSessionId: parsed.projectSessionId });
    } else if (parsed.workOrigin !== undefined) await forward(parsed.project, parsed.text, parsed.newSession, id, parsed.mode, parsed.model, undefined, began);
    else if (parsed.model !== undefined) await forward(parsed.project, parsed.text, parsed.newSession, id, parsed.mode, parsed.model);
    else if (parsed.mode !== undefined) await forward(parsed.project, parsed.text, parsed.newSession, id, parsed.mode);
    else await forward(parsed.project, parsed.text, parsed.newSession, id);
    return NO_REPLY;
  } catch (error) {
    return { opened: false, reason: `open-failed: ${errMessage(error) || "Desktop could not forward the text"}` };
  }
}

// ---- the project side --------------------------------------------------------------------------------------------

/** What a project view's session offers a delivery. */
export interface DeliverySurface {
  /** The session on screen, held by this view; null before one opens. */
  shownSessionId(): string | null;
  /** A new session, shown when it opens; null when it could not start. */
  newSession(): Promise<string | null>;
  /**
   * The shown session, reserved for this delivery, when it is still untouched (held here, nothing said, typed or queued
   * in it, no turn running, no mode or model the operator set): the view opened it empty on start, and a delivery that
   * asks for a new session takes it instead of opening a second empty one beside it. While reserved, the operator's
   * composer and sends wait. Null otherwise; absent: a new session is always opened.
   */
  reserveUntouched?(): AssistantReservation | null;
  /**
   * Holds held session `sessionId` for the assistant from a check until the act it checked for is done (a model switch):
   * the operator's sends, queue and mode/model switches wait meanwhile. Null when it cannot be held now (another
   * delivery holds a session, or the window does not hold it). Absent, or undefined: this host cannot hold a session,
   * and the switch goes ahead on its checks alone.
   */
  holdSession?(sessionId: string): AssistantReservation | null | undefined;
  /** Sets a held session's mode exactly; false when it could not. Absent: a delivery's mode is not applied. */
  setSessionMode?(sessionId: string, modeId: string): Promise<boolean>;
  /**
   * Switches a held session to model `value` for that session only (the project's saved default stays): true, or why
   * it could not. `switched`: the notice the session shows once it runs on it (a switch of a session already running on
   * another model). Absent: a delivery's model is reported as not applied.
   */
  setSessionModel?(sessionId: string, value: string, switched?: string): Promise<true | string>;
  /** The session waits on a permission or question card. Absent: not known, and not refused for it. */
  waitingOnOperator?(sessionId: string): boolean;
  /** How many prompts wait in the session's queue. Absent: none known. */
  queuedPrompts?(sessionId: string): number;
  /** The held session's state, for an ask's or a stop's report; null when this window does not hold it. Absent: not known. */
  sessionStatus?(sessionId: string): SessionStatusReport | null;
  /** Asks held session `sessionId` `question` on its Side path; rejects with why it could not. Absent: asks are refused. */
  askSide?(sessionId: string, question: string): Promise<string>;
  /** Stops held session `sessionId`'s turn (`pauseQueue`: as Stop; not: as Send now); false when not held. Absent: stops are refused. */
  interrupt?(sessionId: string, pauseQueue: boolean): boolean;
  /** Puts `text` first in the session's queue and unpauses it (Send now); false when not held. */
  queueFirst?(text: string, sessionId: string, workOrigin?: string): boolean;
  /**
   * The session's turn slot is free: held here, no turn running, no keryx command in flight (/compact and /rewind
   * hold the slot) and no load holding it for its caller's own turn. A prompt sent otherwise is refused by keryx.
   */
  canStartTurn(sessionId: string): boolean;
  /**
   * Starts a turn; false when the session cannot take a prompt now (a turn is running, or it is not held). `workOrigin`,
   * here and below: the delivery's, sent to keryx with the prompt.
   */
  sendPrompt(text: string, sessionId: string, workOrigin?: string): boolean;
  /** Puts the text in the session's queue (the composer's): sent once when its turn ends. False when not held. */
  queuePrompt(text: string, sessionId: string, workOrigin?: string): boolean;
  /** The session's queue is paused: a text put in it waits until the operator resumes the queue, not the turn's end. */
  queuePaused(sessionId: string): boolean;
  /** Delivery `id` is still wanted: false once the assistant chat that sent it ended (exited, stopped, restarted). */
  stillWanted(id: number): Promise<boolean>;
}

/** The parts of the session state that say whether it can take a delivery. */
export interface DeliveryState {
  phase: "starting" | "ready" | "exited";
  sessionId: string | null;
  held: boolean;
  replaying: boolean;
  opening: boolean;
}

export type DeliveryReadiness =
  | { kind: "ready" }
  | { kind: "wait" }
  | { kind: "failed"; reason: string }
  /** The window's keryx works but its shown session is held elsewhere: a new session can take a text, the shown one cannot. */
  | { kind: "newSessionOnly"; reason: string };

/** The `kind` of useAcpSession's lease refusal; written against `Fatal`, so renaming it there fails the typecheck here. */
const LEASED = "leased" satisfies Fatal["kind"];
type LeaseRefusal = Extract<Fatal, { kind: typeof LEASED }>;

/** A lease refusal (useAcpSession's `leased` fatal): another window or process holds the session the operator opened. */
function isLeaseRefusal(fatal: unknown): fatal is LeaseRefusal {
  return typeof fatal === "object" && fatal !== null && "kind" in fatal && fatal.kind === LEASED;
}

/**
 * Whether this view's session can take a delivery now, should be waited for, or never will. A fatal that leaves the
 * window without a working keryx (`incompatible`, `noShell`) fails every delivery. A lease refusal does not: the window's
 * keryx works, so the usual checks decide, and a shown session this window does not hold leaves room only for a new
 * session (review r1 F-071).
 */
export function deliveryReadiness(state: DeliveryState, fatal: unknown): DeliveryReadiness {
  const leased = isLeaseRefusal(fatal);
  if (fatal && !leased) return { kind: "failed", reason: "not-ready: the project's keryx session could not start; nothing was sent" };
  if (state.phase === "exited") return { kind: "failed", reason: "not-ready: the project's keryx process exited; nothing was sent" };
  if (state.phase !== "ready" || state.opening || state.replaying) return { kind: "wait" };
  if (state.sessionId && state.held) return { kind: "ready" };
  if (leased) return { kind: "newSessionOnly", reason: "not-ready: the project's session is open in another window or Keryx process; nothing was sent" };
  return { kind: "wait" };
}

/** What a view whose readiness is `readiness` does with `delivery` it took: report a refusal, or submit it. */
export function refusalFor(readiness: DeliveryReadiness, delivery: AssistantDelivery): string | null {
  if (readiness.kind === "failed") return readiness.reason;
  if (readiness.kind === "newSessionOnly" && !delivery.newSession) return readiness.reason;
  return null;
}

/**
 * Submit `delivery` to the shown session, or to a new one when it asks for that. A session whose turn slot is taken (a
 * turn running, a keryx command such as /compact in flight, a load holding it) takes the text into its queue, as a
 * message typed during a turn does: it goes out once the slot is free, and the answer says `queued` (and `paused` when
 * that queue is paused: then it waits until the operator resumes it). A prompt is sent only when the slot is free, so
 * "sent" is never said of a turn keryx then refuses. Just before the text goes anywhere the host is asked whether it is
 * still wanted, so a text whose assistant chat ended meanwhile is not submitted. The answer is final: a queued text
 * dropped later (the view or session closed first) is not reported again. A delivery that names its session
 * (`targetSession`) goes to that one only: when the view shows another, nothing is sent and the report names the open one
 * (keryx reads the id out of the `other-session:` reason).
 */
export async function deliverToSession(delivery: AssistantDelivery, surface: DeliverySurface): Promise<AssistantDeliveryReport> {
  const ended = { error: "cancelled: the assistant chat that sent the text ended before it was submitted; nothing was sent" };
  if (delivery.setModel) return switchSessionModel(delivery, surface);
  if (delivery.ask) return askSession(delivery, surface);
  if (delivery.stop) return stopSession(delivery, surface);
  if (delivery.newSession) return deliverToNewSession(delivery, surface, ended);
  const sessionId = surface.shownSessionId();
  if (!sessionId) return { error: "not-ready: the project has no open session; nothing was sent" };
  if (delivery.targetSession !== undefined && delivery.targetSession !== sessionId) {
    return { error: `other-session: ${sessionId} is the session open in this project; nothing was sent` };
  }
  if (!(await surface.stillWanted(delivery.id))) return ended;
  if (surface.canStartTurn(sessionId) && surface.sendPrompt(delivery.text, sessionId, delivery.workOrigin)) return { sessionId };
  if (surface.queuePrompt(delivery.text, sessionId, delivery.workOrigin)) {
    return surface.queuePaused(sessionId) ? { sessionId, queued: true, paused: true } : { sessionId, queued: true };
  }
  return { error: "not-ready: the project's session cannot take or queue the text; nothing was sent" };
}

/**
 * A delivery that asks for a new session. A view that just opened its project shows an empty session it started itself;
 * that one is the new session, so one send leaves one session behind, not an empty one beside the one that took the
 * text. It is reserved first (the operator's composer and sends wait), and checked again after every wait: one that is
 * no longer untouched is given up, and a session of its own is opened, so the text never lands in the operator's
 * conversation and the answer never names a session the operator was using. The reused session is only ever sent to,
 * never queued into.
 */
async function deliverToNewSession(delivery: AssistantDelivery, surface: DeliverySurface, ended: AssistantDeliveryReport): Promise<AssistantDeliveryReport> {
  // Asked before a session is opened for it too, so a chat that already ended leaves no empty session behind.
  if (!(await surface.stillWanted(delivery.id))) return ended;
  const reservation = surface.reserveUntouched?.() ?? null;
  if (reservation) {
    try {
      const { sessionId } = reservation;
      const model = await startIn(surface, sessionId, delivery, () => reservation.untouched());
      if (model !== "touched") {
        if (!(await surface.stillWanted(delivery.id))) return ended;
        if (reservation.untouched() && surface.canStartTurn(sessionId) && surface.sendPrompt(delivery.text, sessionId, delivery.workOrigin)) {
          return { sessionId, ...(model ? { model } : {}) };
        }
      }
    } finally {
      reservation.release();
    }
  }
  let sessionId: string | null;
  try {
    sessionId = await surface.newSession();
  } catch (error) {
    return { error: `not-ready: a new session could not start (${errMessage(error)}); nothing was sent` };
  }
  if (!sessionId) return { error: "not-ready: a new session could not start; nothing was sent" };
  const model = await startIn(surface, sessionId, delivery);
  if (!(await surface.stillWanted(delivery.id))) return ended;
  const withModel = model && model !== "touched" ? { model } : {};
  if (surface.canStartTurn(sessionId) && surface.sendPrompt(delivery.text, sessionId, delivery.workOrigin)) return { sessionId, ...withModel };
  // A new session that refused the prompt with its slot free will not take it later either.
  if (!surface.canStartTurn(sessionId) && surface.queuePrompt(delivery.text, sessionId, delivery.workOrigin)) {
    return surface.queuePaused(sessionId) ? { sessionId, queued: true, paused: true, ...withModel } : { sessionId, queued: true, ...withModel };
  }
  return { error: "not-ready: the new session did not take the text; nothing was sent" };
}

/**
 * A new session takes the assistant chat's mode, so a Trust chat's task does not stop on every tool call, and the model
 * the delivery names. A mode or model that could not be set leaves the session on its default, and the text still goes;
 * the outcome says which model it runs on. `"touched"`: `untouched` went false before or between the two (a reused
 * session the operator or keryx started using), and nothing more was set in it.
 */
async function startIn(
  surface: DeliverySurface,
  sessionId: string,
  delivery: AssistantDelivery,
  untouched: () => boolean = () => true,
): Promise<ModelOutcome | undefined | "touched"> {
  if (!untouched()) return "touched";
  if (delivery.mode !== undefined && surface.setSessionMode) await surface.setSessionMode(sessionId, delivery.mode);
  if (delivery.model === undefined) return untouched() ? undefined : "touched";
  if (!untouched()) return "touched";
  const model = await applyModel(surface, sessionId, delivery.model);
  return untouched() ? model : "touched";
}

/**
 * `project_session_set_model`: switch held session `targetSession` to the delivery's model, for that session only, and
 * only between turns (owner decision 2026-12-18): a session that runs a turn or a command, has a queued prompt, or waits
 * on a permission or question card keeps its model, and the report says why. On success the session's transcript says
 * the assistant set it. Never sends a prompt.
 */
async function switchSessionModel(delivery: AssistantDelivery, surface: DeliverySurface): Promise<AssistantDeliveryReport> {
  const sessionId = delivery.targetSession;
  const value = delivery.model;
  if (!sessionId || value === undefined) return { error: "invalid: a model switch needs a session and a model; nothing was changed" };
  if (!(await surface.stillWanted(delivery.id))) return { error: "cancelled: the assistant chat that asked for the switch ended; nothing was changed" };
  const kept = (reason: string): AssistantDeliveryReport => ({ sessionId, model: { value, applied: false, reason } });
  const between = "a model is changed only between turns";
  // Held from the checks until the switch returns: an operator send or queued prompt cannot slip in between.
  const hold = surface.holdSession ? surface.holdSession(sessionId) : undefined;
  if (hold === null) return kept(`the session is busy with another assistant delivery or is not open in this window; ${between}`);
  try {
    if (surface.waitingOnOperator?.(sessionId)) return kept(`the session waits on a permission or question card; ${between}`);
    if (!surface.canStartTurn(sessionId)) return kept(`the session is running a turn or a command, or is not open in this window; ${between}`);
    if ((surface.queuedPrompts?.(sessionId) ?? 0) > 0) return kept(`the session has a queued prompt; ${between}`);
    return { sessionId, model: await applyModel(surface, sessionId, value, `Model set to ${value} by the assistant.`) };
  } finally {
    hold?.release();
  }
}

/**
 * `project_session_ask`: the shown session answers `question` on its Side path, which never interrupts or starts a
 * turn; nothing is sent or queued. The report carries the answer, or why there is none, and the session's state as it
 * is when the answer comes.
 */
async function askSession(delivery: AssistantDelivery, surface: DeliverySurface): Promise<AssistantDeliveryReport> {
  const sessionId = surface.shownSessionId();
  const question = delivery.question?.trim() ?? "";
  if (!sessionId) return { error: "not-ready: the project has no open session; nothing was asked" };
  if (!question) return { error: "invalid: an ask needs a question; nothing was asked" };
  if (!(await surface.stillWanted(delivery.id))) return { error: "cancelled: the assistant chat that asked ended; nothing was asked" };
  const status = (): SessionStatusReport | null => surface.sessionStatus?.(sessionId) ?? null;
  const before = status();
  if (!before) return { error: "not-ready: the project's session is not open in this window; nothing was asked" };
  if (!surface.askSide) return { sessionId, ask: { error: "this Keryx Desktop cannot ask a session", status: before } };
  try {
    const answer = await surface.askSide(sessionId, question);
    return { sessionId, ask: { answer, status: status() ?? before } };
  } catch (error) {
    return { sessionId, ask: { error: errMessage(error) || "the session could not answer", status: status() ?? before } };
  }
}

/**
 * `project_session_stop`, which the operator confirmed on its card: stop session `targetSession`'s (or the shown
 * session's) running turn. Without a text it is Stop: the turn ends and a non-empty queue is paused. With a text it is
 * Send now: the turn ends and the text goes first into the queue, which sends it next; a queue the operator paused
 * stays paused, so only that text goes out (`skipsPause`). A
 * session with no turn running is not stopped; its text, if any, is delivered as a send would be.
 */
async function stopSession(delivery: AssistantDelivery, surface: DeliverySurface): Promise<AssistantDeliveryReport> {
  const sessionId = delivery.targetSession ?? surface.shownSessionId();
  if (!sessionId) return { error: "not-ready: the project has no open session; nothing was stopped" };
  if (!(await surface.stillWanted(delivery.id))) return { error: "cancelled: the assistant chat that asked for the stop ended; nothing was stopped" };
  const status = surface.sessionStatus?.(sessionId) ?? null;
  if (!status) return { error: "not-ready: that session is not open in this window; nothing was stopped" };
  if (!surface.interrupt) return { error: "not-ready: this Keryx Desktop cannot stop a session for the assistant; nothing was stopped" };
  const text = delivery.text;
  if (!status.busy) {
    const idle = { stopped: false, queueLength: status.queueLength, queuePaused: status.queuePaused };
    if (!text.trim()) return { sessionId, stop: idle };
    if (surface.canStartTurn(sessionId) && surface.sendPrompt(text, sessionId, delivery.workOrigin)) return { sessionId, stop: idle };
    if (surface.queuePrompt(text, sessionId, delivery.workOrigin)) {
      const after = { ...idle, queueLength: idle.queueLength + 1 };
      return surface.queuePaused(sessionId) ? { sessionId, queued: true, paused: true, stop: after } : { sessionId, queued: true, stop: after };
    }
    return { sessionId, stop: idle, sent: false, sendReason: "the session cannot take or queue the text" };
  }
  if (text.trim()) {
    // Send now: the stop first (the turn ends only when keryx says so, so nothing drains in between), then the text
    // goes first in the queue. A queue the operator paused stays paused: only this text goes out, the rest waits.
    if (!surface.interrupt(sessionId, false)) return { error: "not-ready: that session is not held by this window; nothing was stopped" };
    const stopped = { stopped: true, queueLength: status.queueLength, queuePaused: status.queuePaused };
    if (!surface.queueFirst?.(text, sessionId, delivery.workOrigin)) return { sessionId, stop: stopped, sent: false, sendReason: "the session could not queue the text" };
    return { sessionId, queued: true, stop: { ...stopped, queueLength: status.queueLength + 1 } };
  }
  if (!surface.interrupt(sessionId, true)) return { error: "not-ready: that session is not held by this window; nothing was stopped" };
  // Stop pauses a queue that holds anything (useAcpSession's `interruptSession`).
  return { sessionId, stop: { stopped: true, queueLength: status.queueLength, queuePaused: status.queueLength > 0 } };
}

/** Switches `sessionId` to `value` and says whether it runs on it now. */
async function applyModel(surface: DeliverySurface, sessionId: string, value: string, switched?: string): Promise<ModelOutcome> {
  if (!surface.setSessionModel) return { value, applied: false, reason: "this Keryx Desktop cannot switch a session's model" };
  try {
    const answer = switched === undefined ? await surface.setSessionModel(sessionId, value) : await surface.setSessionModel(sessionId, value, switched);
    return answer === true ? { value, applied: true } : { value, applied: false, reason: answer };
  } catch (error) {
    return { value, applied: false, reason: errMessage(error) || "the model could not be set" };
  }
}

// ---- the reply that goes back ------------------------------------------------------------------------------------

/** The most of a session's final message that goes back to the assistant. */
export const PROJECT_REPLY_TEXT_MAX = 4000;

/** A delivered text whose turn this view watches, so the session's reply goes back to the assistant. */
export interface ReplyWatch {
  /** The delivery's id (the host maps it to keryx's request). */
  id: number;
  sessionId: string;
  text: string;
  /** Transcript items numbered from here on are newer than the delivery: an older equal text is not this one. */
  afterId: number;
}

/**
 * How the watched turn ended, as `_keryx/assistant/project_reply` reports it: `answered` with the session's final
 * message, or `failed`, `cancelled` or `closed` with a reason. Never the tool calls: only what the session said.
 */
export interface ProjectReplyReport {
  sessionId: string;
  status: "answered" | "failed" | "cancelled" | "closed";
  text?: string;
  reason?: string;
}

const STOPPED = stopReasonNotice("cancelled")?.text;

function bounded(text: string): string {
  return text.length <= PROJECT_REPLY_TEXT_MAX ? text : `${text.slice(0, PROJECT_REPLY_TEXT_MAX - 1)}…`;
}

const isInterruptedNote = (item: Item | undefined): boolean => item?.kind === "notice" && item.system?.tag === "interrupted output";

const opensTurn = (item: Item): boolean => item.kind === "user" || (item.kind === "block" && item.role === "user");

/**
 * The session's final message in a turn's items: the agent text after its last tool call, or, when the turn ended on
 * a tool call, the last agent text it wrote. Thoughts and notices are never part of it, and neither is what a model call
 * wrote before it failed and was made again: keryx's `[interrupted output]` note follows that text.
 */
function finalMessage(turn: readonly Item[]): string {
  const items = turn.filter((item, i) => item.kind !== "agent" || !isInterruptedNote(turn[i + 1]));
  const tail: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === "agent") tail.unshift(item.text);
    else if (item.kind === "tool" || item.kind === "block" || item.kind === "command") break;
  }
  const said = tail.map((t) => t.trim()).filter(Boolean).join("\n\n");
  if (said) return said;
  const last = [...items].reverse().find((item): item is Extract<Item, { kind: "agent" }> => item.kind === "agent" && item.text.trim().length > 0);
  return last?.text.trim() ?? "";
}

/**
 * Where the turn `watch` waits on stands in `conv`, the session's state: null while it has not ended (the text still
 * waits in the queue, or its turn runs), else what goes back to the assistant. A session the view no longer has, or no
 * longer holds, ends the watch as `closed`; a text taken out of the queue before it went (removed or reworded by the
 * operator) as `cancelled`.
 */
export function watchedTurnOutcome(watch: ReplyWatch, conv: ConvState | undefined): ProjectReplyReport | null {
  const { sessionId } = watch;
  if (!conv) return { sessionId, status: "closed", reason: "the project's session closed before it answered" };
  const at = conv.items.findIndex((item) => item.kind === "user" && item.id >= watch.afterId && item.source === "assistant" && item.text === watch.text);
  if (at < 0) {
    if (!conv.held) return { sessionId, status: "closed", reason: `${lostText(conv.lostReason)} before the text was sent` };
    // Not rendered yet: the delivery's own dispatch has not reached this state.
    if (conv.nextId <= watch.afterId) return null;
    if (conv.queue.some((queued) => queued.source === "assistant" && queued.text === watch.text)) return null;
    return { sessionId, status: "cancelled", reason: "the text was taken out of the session's queue before it was sent" };
  }
  const opener = conv.items[at]! as Extract<Item, { kind: "user" }>;
  if (opener.failed) return { sessionId, status: "failed", reason: "the session did not take the text" };
  const next = conv.items.findIndex((item, i) => i > at && opensTurn(item));
  const turn = conv.items.slice(at + 1, next < 0 ? undefined : next);
  if (next < 0) {
    if (!conv.held) return { sessionId, status: "closed", reason: lostText(conv.lostReason), ...replyText(turn) };
    if (conv.busy || conv.remoteTurn || conv.childWake) return null;
  }
  const error = turn.find((item): item is Extract<Item, { kind: "notice" }> => item.kind === "notice" && item.level === "error");
  if (error) return { sessionId, status: "failed", reason: bounded(error.text), ...replyText(turn) };
  if (turn.some((item) => item.kind === "notice" && item.text === STOPPED)) return { sessionId, status: "cancelled", ...replyText(turn) };
  return { sessionId, status: "answered", ...replyText(turn) };
}

function replyText(turn: readonly Item[]): { text?: string } {
  const text = finalMessage(turn);
  return text ? { text: bounded(text) } : {};
}
