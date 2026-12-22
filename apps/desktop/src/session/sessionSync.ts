// How the copy of one session's history to the Team Hub stands, as the window sees it: keryx's
// `_keryx/session_sync` updates. Mirrors `KERYX_SESSION_SYNC_UPDATE` in src/acp/protocol.ts (the wire is the
// contract, so these are copies, not imports; hubContract.test.ts holds the copies to keryx's own names). Read-only: the window shows the state and asks for nothing.

import type { SessionUpdate } from "../acp/types";

/** The state update, and the extension keryx lists in `initialize._meta.keryx.extensions` when it reports sync. */
export const SESSION_SYNC = "_keryx/session_sync";

export const SESSION_SYNC_STATES = ["none", "pending", "synced", "retrying", "failing", "blocked", "stopped"] as const;
const STATES = SESSION_SYNC_STATES;
export type SessionSyncState = (typeof STATES)[number];

/** What the window shows for one session's sync, as keryx last said it. */
export interface SessionSyncView {
  state: SessionSyncState;
  /** keryx's short code for why it is retrying, failing, blocked or stopped. */
  reason: string | null;
  /** keryx's one line for a person: the reason in words and what to do. */
  message: string | null;
}

export function supportsSessionSync(extensions: readonly string[]): boolean {
  return extensions.includes(SESSION_SYNC);
}

const text = (value: unknown): string | null => (typeof value === "string" && value.length > 0 ? value : null);

/** What a `_keryx/session_sync` update carries; null for any other update, a malformed one or an unknown state. */
export function readSessionSyncState(update: SessionUpdate): SessionSyncView | null {
  if (update.sessionUpdate !== SESSION_SYNC) return null;
  const sync = (update as { sessionSync?: unknown }).sessionSync;
  if (!sync || typeof sync !== "object") return null;
  const { state: value, reason, message } = sync as { state?: unknown; reason?: unknown; message?: unknown };
  const state = STATES.find((known) => known === value);
  return state === undefined ? null : { state, reason: text(reason), message: text(message) };
}

export const SESSION_SYNC_LABEL: Readonly<Record<SessionSyncState, string>> = {
  none: "",
  pending: "Hub sync pending",
  synced: "Hub synced",
  retrying: "Hub sync retrying",
  failing: "Hub sync failing",
  blocked: "Hub sync blocked",
  stopped: "Hub sync stopped",
};

const PROBLEMS: ReadonlySet<SessionSyncState> = new Set<SessionSyncState>(["retrying", "failing", "blocked", "stopped"]);

/** Whether the state is one a person may have to act on. */
export function sessionSyncNeedsAttention(state: SessionSyncState): boolean {
  return PROBLEMS.has(state);
}

/**
 * Whether the sync has stopped copying until a person acts: failing, blocked or stopped. Retrying is keryx trying
 * again on its own, so it asks nothing of the person yet.
 */
export function sessionSyncHalted(state: SessionSyncState): boolean {
  return state === "failing" || state === "blocked" || state === "stopped";
}

/** The word in the title bar: nothing for a session that was never queued, a quiet word otherwise. */
export function sessionSyncLabel(sync: SessionSyncView): string {
  return SESSION_SYNC_LABEL[sync.state];
}

/** keryx's terminal line as the window shows it: without the "Session sync: " lead the label already says, and without the backticks that mark a command. */
const plainLine = (line: string): string => line.replace(/^Session sync:\s*/, "").replaceAll("`", "");

/** The explanation: for a problem state keryx's line, else its reason code; a quiet state explains itself. */
export function sessionSyncTitle(sync: SessionSyncView): string {
  if (sessionSyncNeedsAttention(sync.state)) return plainLine(sync.message ?? sync.reason ?? SESSION_SYNC_LABEL[sync.state]);
  if (sync.state === "synced") return "This session's history is copied to the Team Hub.";
  return sync.state === "pending" ? "This session's history is waiting to be copied to the Team Hub." : "";
}

/** Whether keryx said again what the window already shows. */
export const sameSessionSync = (a: SessionSyncView | undefined, b: SessionSyncView): boolean =>
  a !== undefined && a.state === b.state && a.reason === b.reason && a.message === b.message;
