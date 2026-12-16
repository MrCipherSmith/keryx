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

import { NO_REPLY } from "../acp/client";
import { errMessage } from "../lib/format";
import type { Fatal } from "../session/useAcpSession";
import {
  assistantSendToProject,
  type AssistantDelivery,
  type AssistantDeliveryReport,
  type RequestId,
  type SendToProjectAnswer,
} from "../platform/assistant";

export const SEND_TO_PROJECT_METHOD = "_keryx/assistant/send_to_project";

/** The `initialize` `clientCapabilities._meta.keryx` flag that lets keryx send `send_to_project` to this client. */
export const ASSISTANT_CLIENT_META = { assistantSendToProject: true } as const;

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
}

/** Hands the request to the host, which answers keryx; false when the request is answered elsewhere already. */
export type Forward = (project: string, text: string, newSession: boolean, requestId: RequestId) => Promise<boolean>;

/** The request's params, or what is wrong with them. */
export function parseSendToProject(params: unknown): SendToProjectParams | { invalid: string } {
  if (typeof params !== "object" || params === null || Array.isArray(params)) return { invalid: "the params are not an object" };
  const p = params as Record<string, unknown>;
  if (typeof p.project !== "string" || !p.project.trim()) return { invalid: "`project` is missing" };
  if (typeof p.text !== "string" || !p.text.trim()) return { invalid: "`text` is missing" };
  if (p.newSession !== undefined && typeof p.newSession !== "boolean") return { invalid: "`newSession` is not a boolean" };
  return { sessionId: typeof p.sessionId === "string" ? p.sessionId : "", project: p.project, text: p.text, newSession: p.newSession === true };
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
  try {
    await forward(parsed.project, parsed.text, parsed.newSession, id);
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
   * The session's turn slot is free: held here, no turn running, no keryx command in flight (/compact and /rewind
   * hold the slot) and no load holding it for its caller's own turn. A prompt sent otherwise is refused by keryx.
   */
  canStartTurn(sessionId: string): boolean;
  /** Starts a turn; false when the session cannot take a prompt now (a turn is running, or it is not held). */
  sendPrompt(text: string, sessionId: string): boolean;
  /** Puts the text in the session's queue (the composer's): sent once when its turn ends. False when not held. */
  queuePrompt(text: string, sessionId: string): boolean;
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
 * dropped later (the view or session closed first) is not reported again.
 */
export async function deliverToSession(delivery: AssistantDelivery, surface: DeliverySurface): Promise<AssistantDeliveryReport> {
  const ended = { error: "cancelled: the assistant chat that sent the text ended before it was submitted; nothing was sent" };
  let sessionId: string | null;
  if (delivery.newSession) {
    // Asked before a session is opened for it too, so a chat that already ended leaves no empty session behind.
    if (!(await surface.stillWanted(delivery.id))) return ended;
    try {
      sessionId = await surface.newSession();
    } catch (error) {
      return { error: `not-ready: a new session could not start (${errMessage(error)}); nothing was sent` };
    }
    if (!sessionId) return { error: "not-ready: a new session could not start; nothing was sent" };
  } else {
    sessionId = surface.shownSessionId();
    if (!sessionId) return { error: "not-ready: the project has no open session; nothing was sent" };
  }
  if (!(await surface.stillWanted(delivery.id))) return ended;
  if (surface.canStartTurn(sessionId) && surface.sendPrompt(delivery.text, sessionId)) return { sessionId };
  // A new session that refused the prompt with its slot free will not take it later either.
  if ((!delivery.newSession || !surface.canStartTurn(sessionId)) && surface.queuePrompt(delivery.text, sessionId)) {
    return surface.queuePaused(sessionId) ? { sessionId, queued: true, paused: true } : { sessionId, queued: true };
  }
  return { error: delivery.newSession
    ? "not-ready: the new session did not take the text; nothing was sent"
    : "not-ready: the project's session cannot take or queue the text; nothing was sent" };
}
