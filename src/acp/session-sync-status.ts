// The shell profile's session sync indicator: `_keryx/session_sync` updates for the sessions a connection
// holds, taken from the process's status change feed (src/session/sync/status.ts). Reads the feed and the
// two local sync records; sends nothing to a Hub and starts no upload.

import {
  sessionSyncStatus,
  sessionSyncStatusLine,
  sessionSyncStatusText,
  subscribeSessionSyncStatus,
  type SessionSyncStatus,
} from "../session/sync/status";
import type { AcpSessionSyncState } from "./protocol";

export interface AcpSessionSyncUpdatesDeps {
  /** The data directory the connection's sessions are stored under. */
  readonly dataDir?: string | undefined;
  /** The held session stored in `sessionDir`, if this connection holds one. */
  sessionIdOf(sessionDir: string): string | undefined;
  /** The directory of a held session; `undefined` once it is released. */
  sessionDirOf(sessionId: string): string | undefined;
  send(sessionId: string, sessionSync: AcpSessionSyncState): void;
}

export interface AcpSessionSyncUpdates {
  /** Sends the current state again, for a client that loaded a session. Nothing for a session that was never queued or synced. */
  resend(sessionId: string): void;
  /** The connection ended: no further update is sent. */
  close(): void;
}

function wire(status: SessionSyncStatus, message: string | undefined): AcpSessionSyncState {
  return {
    state: status.state,
    ...(status.reason !== undefined ? { reason: status.reason } : {}),
    ...(message !== undefined ? { message } : {}),
  };
}

/** Subscribes at once. Every state is sent, `pending` and `synced` included, so the client can show a quiet indicator. */
export function acpSessionSyncUpdates(deps: AcpSessionSyncUpdatesDeps): AcpSessionSyncUpdates {
  const unsubscribe = subscribeSessionSyncStatus((change) => {
    const sessionId = deps.sessionIdOf(change.sessionDir);
    if (sessionId !== undefined) deps.send(sessionId, wire(change.status, sessionSyncStatusLine(change)));
  });
  return {
    resend: (sessionId) => {
      const sessionDir = deps.sessionDirOf(sessionId);
      if (sessionDir === undefined) return;
      const status = sessionSyncStatus(sessionDir, deps.dataDir !== undefined ? { dataDir: deps.dataDir } : {});
      if (status.state !== "none") deps.send(sessionId, wire(status, sessionSyncStatusText(status)));
    },
    close: unsubscribe,
  };
}
