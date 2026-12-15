// `_keryx/assistant/send_to_project` (flow 541, T10, R21): keryx's assistant chat asks Desktop to submit a text to a
// project's session. Two halves meet in the host (src-tauri/src/assistant_chat.rs):
//
//   - the assistant chat's client answers the agent request (`answerSendToProject`): Desktop opens or brings forward
//     the project and waits for its session to take the text, then answers `{opened: true, sessionId}` or
//     `{opened: false, reason}`;
//   - the target project view's session takes the text when it is ready (`deliverToSession`, driven by
//     `useAssistantDeliveries`) and reports which session took it, or why it could not.
//
// keryx only sends the request to a client that set `_meta.keryx.assistantSendToProject: true` at `initialize`
// (`ASSISTANT_CLIENT_META`), and only after the operator approved the send.

import { errMessage } from "../lib/format";
import {
  assistantSendToProject,
  type AssistantDelivery,
  type AssistantDeliveryReport,
  type SendToProjectAnswer,
} from "../platform/assistant";

export const SEND_TO_PROJECT_METHOD = "_keryx/assistant/send_to_project";

/** The `initialize` `clientCapabilities._meta.keryx` flag that lets keryx send `send_to_project` to this client. */
export const ASSISTANT_CLIENT_META = { assistantSendToProject: true } as const;

export interface SendToProjectParams {
  sessionId: string;
  project: string;
  text: string;
  newSession: boolean;
}

export type Forward = (project: string, text: string, newSession: boolean) => Promise<SendToProjectAnswer>;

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
 * The answer to one `send_to_project` request. Never rejects: whatever goes wrong becomes `{opened: false, reason}`,
 * which keryx turns into a tool error naming the cause.
 */
export async function answerSendToProject(params: unknown, forward: Forward = assistantSendToProject): Promise<SendToProjectAnswer> {
  const parsed = parseSendToProject(params);
  if ("invalid" in parsed) return { opened: false, reason: `invalid: ${parsed.invalid}` };
  try {
    return await forward(parsed.project, parsed.text, parsed.newSession);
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
  /** Starts a turn; false when the session cannot take a prompt now (a turn is running, or it is not held). */
  sendPrompt(text: string, sessionId: string): boolean;
  /** Puts the text in the session's queue (the composer's): sent once when its turn ends. False when not held. */
  queuePrompt(text: string, sessionId: string): boolean;
}

/** The parts of the session state that say whether it can take a delivery. */
export interface DeliveryState {
  phase: "starting" | "ready" | "exited";
  sessionId: string | null;
  held: boolean;
  replaying: boolean;
  opening: boolean;
}

export type DeliveryReadiness = { kind: "ready" } | { kind: "wait" } | { kind: "failed"; reason: string };

/** Whether this view's session can take a delivery now, should be waited for, or never will. */
export function deliveryReadiness(state: DeliveryState, fatal: unknown): DeliveryReadiness {
  if (fatal) return { kind: "failed", reason: "not-ready: the project's keryx session could not start; nothing was sent" };
  if (state.phase === "exited") return { kind: "failed", reason: "not-ready: the project's keryx process exited; nothing was sent" };
  if (state.phase !== "ready" || state.opening || state.replaying || !state.sessionId || !state.held) return { kind: "wait" };
  return { kind: "ready" };
}

/**
 * Submit `delivery` to the shown session, or to a new one when it asks for that. A shown session running a turn takes
 * the text into its queue, as a message typed during a turn does: it goes out once that turn ends, and the answer says
 * `queued`. The answer is final: a queued text dropped later (the view or session closed first) is not reported again.
 */
export async function deliverToSession(delivery: AssistantDelivery, surface: DeliverySurface): Promise<AssistantDeliveryReport> {
  if (delivery.newSession) {
    let sessionId: string | null;
    try {
      sessionId = await surface.newSession();
    } catch (error) {
      return { error: `not-ready: a new session could not start (${errMessage(error)}); nothing was sent` };
    }
    if (!sessionId) return { error: "not-ready: a new session could not start; nothing was sent" };
    if (!surface.sendPrompt(delivery.text, sessionId)) return { error: "not-ready: the new session did not take the text; nothing was sent" };
    return { sessionId };
  }
  const sessionId = surface.shownSessionId();
  if (!sessionId) return { error: "not-ready: the project has no open session; nothing was sent" };
  if (surface.sendPrompt(delivery.text, sessionId)) return { sessionId };
  if (surface.queuePrompt(delivery.text, sessionId)) return { sessionId, queued: true };
  return { error: "not-ready: the project's session cannot take or queue the text; nothing was sent" };
}
