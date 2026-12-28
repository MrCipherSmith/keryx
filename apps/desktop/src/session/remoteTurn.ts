// A turn the window did not send: keryx started it for a message typed in Telegram or in the Team Hub, or (in the
// assistant chat) to hand the assistant a project session's reply to a text it sent there. It is told when the turn
// starts and ends (there is no `session/prompt` reply), and the session is busy in between, as for a turn of its own.

import type { SessionUpdate } from "../acp/types";
import { HUB_SHARE_TURN } from "./hubShare";
import { readTelegramTurn, TELEGRAM_TURN, type TelegramTurn } from "./telegramSession";

/** keryx's assistant profile: the turn that relays a project session's reply (`_keryx/assistant/project_turn`). */
export const PROJECT_REPLY_TURN = "_keryx/assistant/project_turn";

export type RemoteTurn = ({ source: "telegram" } & TelegramTurn) | { source: "hub" | "project"; turnId: string };

export interface RemoteTurnEvent {
  phase: "started" | "finished";
  turn: RemoteTurn;
}

/** The start or end of a remote turn an update announces; null for any other update or a malformed one. */
export function readRemoteTurn(update: SessionUpdate): RemoteTurnEvent | null {
  const fields = update as { [key: string]: unknown };
  if (update.sessionUpdate === TELEGRAM_TURN) {
    const turn = readTelegramTurn(fields);
    return turn && { phase: turn.phase, turn: { source: "telegram", generation: turn.generation, updateId: turn.updateId } };
  }
  const source = update.sessionUpdate === HUB_SHARE_TURN ? "hub" : update.sessionUpdate === PROJECT_REPLY_TURN ? "project" : null;
  if (source === null) return null;
  const { phase, turnId } = fields;
  if ((phase !== "started" && phase !== "finished") || typeof turnId !== "string" || !turnId) return null;
  return { phase, turn: { source, turnId } };
}

/** A project session's request that a project turn of the assistant chat is about (`_meta.keryx.projectRequest` of its line). */
export interface ProjectRequestMark {
  requestId: string;
  /** Only the operator may answer it; false when the assistant may, or when keryx does not say (a replay). */
  operatorOnly: boolean;
}

export function readProjectRequest(meta: unknown): ProjectRequestMark | undefined {
  const mark = (meta as { keryx?: { projectRequest?: { requestId?: unknown; operatorOnly?: unknown } | null } } | null | undefined)?.keryx?.projectRequest;
  if (typeof mark?.requestId !== "string" || !mark.requestId) return undefined;
  return { requestId: mark.requestId, operatorOnly: mark.operatorOnly === true };
}

/** A `finished` ends only the turn its `started` named. */
export function sameRemoteTurn(a: RemoteTurn, b: RemoteTurn): boolean {
  if (a.source === "telegram") return b.source === "telegram" && a.generation === b.generation && a.updateId === b.updateId;
  return b.source === a.source && a.turnId === b.turnId;
}

/**
 * Where a user message came from when it was not typed in this window: a remote turn's side, or `assistant`, a text the
 * operator's assistant chat sent to this session (flow 542, review r1 F-024).
 */
export type MessageSource = RemoteTurn["source"] | "assistant";

/** One mark per source: a new source is a compile error here until it has its own wording. */
const SOURCE_MARK: Readonly<Record<MessageSource, string>> = {
  telegram: "Via Telegram",
  hub: "Via Team Hub",
  assistant: "From the assistant",
  project: "Reply from a project session",
};

/** Whether a value keryx stored with a message names a source this window has a mark for. */
export function isMessageSource(value: unknown): value is MessageSource {
  return typeof value === "string" && Object.hasOwn(SOURCE_MARK, value);
}

/** The mark of a message another side sent; none for no source or one this window does not know. */
export function sourceMark(source: string | undefined): string | null {
  return source !== undefined && isMessageSource(source) ? SOURCE_MARK[source] : null;
}

/** The message id of the text that started the turn, when keryx sent none. */
export function remoteTurnMessageId(turn: RemoteTurn): string {
  return turn.source === "telegram" ? `telegram:${turn.generation}:${turn.updateId}` : `${turn.source}:${turn.turnId}`;
}
