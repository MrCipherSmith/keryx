import { useState, type CSSProperties } from "react";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Banner } from "../components/Status";
import { Spinner } from "../components/ui";
import { absoluteTime, basename, errMessage, relativeTime } from "../lib/format";
import type { CreatedSessionView, PendingView } from "../platform/assistant";
import { projectHue } from "../shell/projectRail";
import { CREATED_STATUS_LABEL, groupCreatedSessions, type CreatedSessionItem, type CreatedSessionStatus, type SessionSignals } from "./sessionStatus";

/** The rows of Recent before "Show all". Sessions that wait or work are always all shown. */
export const RECENT_SHOWN = 6;

function StatusIcon({ status }: { status: CreatedSessionStatus }) {
  switch (status) {
    case "question": return <Icon name="chat" size={14} />;
    case "permission": return <Icon name="shield" size={14} />;
    case "waiting": return <Icon name="alert" size={14} />;
    case "working": return <Spinner size={14} />;
    case "background": return <Icon name="clock" size={14} />;
    case "notViewed": return <Icon name="circleDot" size={14} />;
    case "idle": return <Icon name="circle" size={14} />;
  }
}

function Row({ session, opening, disabled, onOpen }: { session: CreatedSessionItem; opening: boolean; disabled: boolean; onOpen: () => void }) {
  const project = basename(session.projectPath);
  const label = opening ? "Opening" : CREATED_STATUS_LABEL[session.status];
  return (
    <li className="created-session" data-status={session.status}>
      <button type="button" className="created-session-open" onClick={onOpen} disabled={disabled} aria-busy={opening || undefined}
        title={`${session.name}\n${session.projectPath}`}>
        <span className="created-session-status" aria-hidden="true">{opening ? <Spinner size={14} /> : <StatusIcon status={session.status} />}</span>
        <span className="created-session-main">
          <span className="created-session-name">{session.name}</span>
          <span className="created-session-meta">
            <span className="created-session-project" style={{ "--project-hue": projectHue(session.projectPath) } as CSSProperties}>{project}</span>
            <span className="created-session-state">{label}</span>
            <time dateTime={session.updatedAt} title={absoluteTime(session.updatedAt)}>{relativeTime(session.updatedAt)}</time>
          </span>
        </span>
      </button>
    </li>
  );
}

export interface CreatedSessionsProps {
  sessions: readonly CreatedSessionView[];
  pending: readonly PendingView[];
  signals: SessionSignals;
  /** Shows the session in its own project; a rejection is shown above the list. */
  onOpen: (projectPath: string, sessionId: string) => Promise<void>;
}

/**
 * The sessions the assistant created, in every project: those that wait for the operator first, then the working ones,
 * then the rest by last activity. A row says its project and opens the session there.
 */
export function CreatedSessions({ sessions, pending, signals, onOpen }: CreatedSessionsProps) {
  const [all, setAll] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const open = async (session: CreatedSessionItem) => {
    setOpening(session.sessionId);
    setFailed(null);
    try {
      await onOpen(session.projectPath, session.sessionId);
    } catch (error) {
      setFailed(`Could not open the session in ${basename(session.projectPath)}: ${errMessage(error)}`);
    } finally {
      setOpening(null);
    }
  };
  return (
    <section className="settings-group" aria-labelledby="assistant-created-sessions">
      <h3 id="assistant-created-sessions">Assistant sessions</h3>
      {failed ? <Banner tone="danger" role="alert"><span>{failed}</span></Banner> : null}
      {sessions.length === 0 ? (
        <p className="settings-row-help">No sessions yet. Ask the assistant to start work in a project, and its session appears here.</p>
      ) : groupCreatedSessions(sessions, pending, signals).map(({ id, label, items }) => {
        const folded = id === "recent" && !all && items.length > RECENT_SHOWN;
        return (
          <div key={id} className="created-sessions-group">
            <h4>{label} <span className="created-sessions-count">{items.length}</span></h4>
            <ul className="created-sessions-list" aria-label={`Assistant sessions: ${label}`}>
              {(folded ? items.slice(0, RECENT_SHOWN) : items).map((session) => (
                <Row key={session.sessionId} session={session} opening={opening === session.sessionId} disabled={opening !== null} onOpen={() => void open(session)} />
              ))}
            </ul>
            {folded ? <Button size="sm" variant="ghost" onClick={() => setAll(true)}>Show all {items.length}</Button> : null}
          </div>
        );
      })}
    </section>
  );
}
