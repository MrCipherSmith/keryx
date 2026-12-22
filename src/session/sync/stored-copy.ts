// The stored copy of a live session on a Team Hub, read from the session's own directory. One helper
// for every surface that shares a live session (terminal, desktop, Telegram clients). No network code.

import { readSessionSyncState } from "./state";

/** Where a session's copy lives on a Hub. */
export interface StoredCopy {
  hubUrl: string;
  hubProjectId: string;
  hubSessionId: string;
}

/**
 * The stored copy of the session in `sessionDir`, or `undefined` when it has none or the Hub deleted it.
 * A copy whose syncing stopped for another reason (a size limit) still exists on the Hub and is returned.
 * Never throws.
 */
export function storedCopyOf(sessionDir: string): StoredCopy | undefined {
  const state = readSessionSyncState(sessionDir);
  if (state === undefined || state.stopped?.code === "session-deleted") return undefined;
  return { hubUrl: state.hubUrl, hubProjectId: state.hubProjectId, hubSessionId: state.hubSessionId };
}
