import { sessionSyncLabel, sessionSyncTitle, supportsSessionSync, type SessionSyncView } from "./sessionSync";

/** The part of the session hook the sync status reads. */
export interface SessionSyncSource {
  extensions: readonly string[];
  state: { sessionId: string | null; sessionSync?: SessionSyncView };
}

/**
 * The shown session's sync to the Team Hub in the title bar: the state keryx reports, read-only. Nothing is
 * drawn for a keryx that does not report it, or for a session that was never queued.
 */
export function SessionSyncStatus({ s }: { s: SessionSyncSource }) {
  const sync = s.state.sessionSync;
  if (!s.state.sessionId || !sync || sync.state === "none" || !supportsSessionSync(s.extensions)) return null;
  return (
    <span className={`session-sync-state is-${sync.state}`} role="status" title={sessionSyncTitle(sync)}>{sessionSyncLabel(sync)}</span>
  );
}
