import { invoke } from "./backend";

export interface TelegramPairing {
  state: "waiting-for-user" | "waiting-for-confirmation" | "waiting-for-group" | "ready" | "failed" | "expired" | "cancelled";
  code?: string;
  forumCode?: string;
  membership?: { received: number; last: string };
  botUsername?: string;
  expiresAt: number;
  userId?: number;
  chatId?: number;
  chatTitle?: string;
  problems: string[];
}
export interface TelegramChannelStatus {
  capabilities?: { desktopTelegram?: 1 };
  revision?: number | null;
  pendingOperation?: { operationId: string; revision: number | null };
  lastActivationFailure?: { reason: string; at: number };
  /** `connection` is what the service sent, unchecked: read it with `telegramConnection`. An older service sends none. */
  telegram: { state: string; reason?: string; sessions: number; connection?: unknown };
}
/** `unknown`: a newer service reported something this Desktop has no word for. It is not `ok`. */
const HEALTHS = ["ok", "checking", "unreachable", "token-rejected", "bot-removed", "no-manage-topics", "topics-off", "conflict", "bot-in-use", "not-running"] as const;
export type TelegramConnectionHealth = (typeof HEALTHS)[number] | "unknown";
export interface TelegramConnection {
  health: TelegramConnectionHealth;
  botUsername?: string;
  groupTitle?: string;
  groupLink: boolean;
  allowedUsers?: number;
  permissionMode?: "ask" | "trust";
}
export interface TelegramChannelOperation {
  schemaVersion: string;
  operationId: string;
  revision: number | null;
  state?: string;
  pairing?: TelegramPairing;
}
export type TelegramChannelRequest =
  | { action: "begin"; token: string; expectedRevision: number | null }
  | { action: "operation-status" | "cancel" | "confirm-account" | "confirm"; operationId: string; expectedRevision: number | null }
  | { action: "test" | "disconnect" | "group-link"; expectedRevision: number | null };
export type TelegramChannelActionValue = TelegramChannelOperation | { delivered: true } | { link: string } | { deleted: number; remaining: number; revision: number };
export type TelegramChannelResult<T> = { ok: true; value: T } | { ok: false; code: string; reason?: string };
const MAX_TITLE_CHARS = 128;
/** The connected bot, field by field: one that is missing or has another shape is left out. Null when the service reports none. */
export function telegramConnection(status: TelegramChannelStatus): TelegramConnection | null {
  const raw = status.telegram.connection;
  if (typeof raw !== "object" || raw === null) return null;
  const { health, botUsername, groupTitle, groupLink, allowedUsers, permissionMode } = raw as Record<string, unknown>;
  return {
    health: HEALTHS.find((known) => known === health) ?? "unknown",
    ...(typeof botUsername === "string" && /^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(botUsername) ? { botUsername } : {}),
    ...(typeof groupTitle === "string" && groupTitle.trim() !== "" ? { groupTitle: Array.from(groupTitle).slice(0, MAX_TITLE_CHARS).join("") } : {}),
    groupLink: groupLink === true,
    ...(typeof allowedUsers === "number" && Number.isSafeInteger(allowedUsers) && allowedUsers > 0 ? { allowedUsers } : {}),
    ...(permissionMode === "ask" || permissionMode === "trust" ? { permissionMode } : {}),
  };
}
export const telegramChannelStatus = () => invoke<TelegramChannelResult<TelegramChannelStatus>>("telegram_channel_status");
export const telegramChannelAction = (request: TelegramChannelRequest) => invoke<TelegramChannelResult<TelegramChannelActionValue>>("telegram_channel_action", { request });
