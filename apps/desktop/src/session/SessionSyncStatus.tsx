import { useState } from "react";
import { Icon } from "../components/Icon";
import { sessionSyncHalted, sessionSyncLabel, sessionSyncNeedsAttention, sessionSyncTitle, supportsSessionSync, type SessionSyncView } from "./sessionSync";

/** The part of the session hook the sync status reads. */
export interface SessionSyncSource {
  extensions: readonly string[];
  state: { sessionId: string | null; sessionSync?: SessionSyncView };
}

/** What is drawn for the shown session; null for a keryx that does not report sync or a session that was never queued. */
function shownSync(s: SessionSyncSource): { sessionId: string; sync: SessionSyncView } | null {
  const { sessionId, sessionSync: sync } = s.state;
  if (!sessionId || !sync || sync.state === "none" || !supportsSessionSync(s.extensions)) return null;
  return { sessionId, sync };
}

/**
 * The shown session's sync to the Team Hub in the title bar: the state keryx reports, read-only. Nothing is
 * drawn for a keryx that does not report it, or for a session that was never queued. The word is all the title bar
 * has room for; why a sync stopped and what to do is written out by `SessionSyncNotice`.
 */
export function SessionSyncStatus({ s }: { s: SessionSyncSource }) {
  const shown = shownSync(s);
  if (shown === null) return null;
  const { sync } = shown;
  const label = sessionSyncLabel(sync);
  const title = sessionSyncTitle(sync);
  // A screen reader hears the reason with the word. No tab stop: a span that takes focus shows a sighted person nothing.
  const problem = sessionSyncNeedsAttention(sync.state);
  return (
    <span className={`session-sync-state is-${sync.state}`} role="status" title={title}
      aria-label={problem && title !== label ? `${label}: ${title}` : undefined}>{label}</span>
  );
}

/**
 * Why the shown session is no longer copied to the Team Hub, and what to do, as a line a person can read without
 * hovering: for failing, blocked and stopped. A dismissed line stays away until keryx says something else.
 */
export function SessionSyncNotice({ s }: { s: SessionSyncSource }) {
  const [dismissed, setDismissed] = useState<string | null>(null);
  const shown = shownSync(s);
  if (shown === null || !sessionSyncHalted(shown.sync.state)) return null;
  const { sessionId, sync } = shown;
  const label = sessionSyncLabel(sync);
  const title = sessionSyncTitle(sync);
  const said = `${sessionId}\n${sync.state}\n${title}`;
  if (dismissed === said) return null;
  return (
    <div className="session-banners">
      <div className="inline-banner tone-warn session-sync-notice" role="status">
        <Icon name="alert" size={14} />
        <span>{title === label ? label : `${label}: ${title}`}</span>
        <button className="icon-btn icon-btn-sm" onClick={() => setDismissed(said)} aria-label="Dismiss" title="Dismiss">
          <Icon name="x" size={12} />
        </button>
      </div>
    </div>
  );
}
