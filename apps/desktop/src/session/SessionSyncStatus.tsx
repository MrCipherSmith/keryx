import { sessionSyncLabel, sessionSyncNeedsAttention, sessionSyncTitle, supportsSessionSync, type SessionSyncView } from "./sessionSync";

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
  const label = sessionSyncLabel(sync);
  const title = sessionSyncTitle(sync);
  // A problem's reason and remedy must be reachable without hover: the element takes keyboard focus and
  // its accessible name carries the explanation, as a quiet state needs no more than its word.
  const problem = sessionSyncNeedsAttention(sync.state);
  return (
    <span className={`session-sync-state is-${sync.state}`} role="status" title={title}
      tabIndex={problem ? 0 : undefined} aria-label={problem && title !== label ? `${label}: ${title}` : undefined}>{label}</span>
  );
}
