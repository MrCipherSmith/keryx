// What `keryx sessions list` shows about the sync of one session, derived from
// the two records session sync keeps: the outbox entry and the sync state file.
// Reads only; no network.

import { readOutboxEntry } from "./outbox";
import { readSessionSyncState } from "./state";

export type SessionSyncStatusState = "none" | "pending" | "synced" | "retrying" | "failing" | "blocked" | "stopped";

export interface SessionSyncStatus {
  state: SessionSyncStatusState;
  /** A short code: why syncing stopped, what blocks it, or the code of the last error. */
  reason?: string;
  /** The message that goes with `reason`. */
  detail?: string;
  /** Failed attempts so far; present whenever the session is queued. */
  attempts?: number;
  /** When the state was reached: the stop, the last error, the last queued turn or the last acknowledged upload. */
  at?: string;
}

const NONE: SessionSyncStatus = { state: "none" };

/**
 * The sync state of the session in `sessionDir`:
 *
 *   a stop record in the sync state     → `stopped`, whatever the outbox holds
 *   an outbox entry                     → its status (`pending`, `retrying`, `failing`, `blocked`)
 *   a sync state and no entry           → `synced`
 *   neither                             → `none`
 *
 * Never throws: a record that cannot be read counts as absent, so one damaged
 * file cannot fail a listing.
 */
export function sessionSyncStatus(sessionDir: string, options: { dataDir?: string } = {}): SessionSyncStatus {
  try {
    const state = readSessionSyncState(sessionDir);
    if (state?.stopped !== undefined) {
      return { state: "stopped", reason: state.stopped.code, detail: state.stopped.message, at: state.stopped.at };
    }
    const entry = readOutboxEntry(sessionDir, options.dataDir);
    if (entry !== undefined) {
      return {
        state: entry.status,
        ...(entry.lastError !== undefined ? { reason: entry.lastError.code, detail: entry.lastError.message } : {}),
        attempts: entry.attempts,
        at: entry.lastError?.at ?? entry.enqueuedAt,
      };
    }
    return state !== undefined ? { state: "synced", at: state.updatedAt } : NONE;
  } catch {
    // Both readers already answer "absent" for an unusable file; this covers what they did not foresee.
    return NONE;
  }
}
