import { Button } from "../components/Button";
import { Badge } from "../components/Status";
import { absoluteTime, relativeTime } from "../lib/format";
import type { PendingView } from "../platform/assistant";
import { UntrustedOriginBanner } from "../session/Approvals";
import { excerpt, kindLabel, projectFolder, verbsOf, type PendingDecision } from "./pendingRequest";

export interface PendingRequestCardProps {
  request: PendingView;
  session: string;
  /** An answer to this request is in flight. */
  busy: boolean;
  /** The CLI's refusal of the last answer sent from this card, shown inline. */
  error?: string | undefined;
  onOpen: (el: HTMLElement) => void;
  onAnswer: (decision: PendingDecision) => void;
}

/** One waiting request: the whole card opens its dialog; a permission also answers from here (Allow once / Reject). */
export function PendingRequestCard({ request: p, session, busy, error, onOpen, onAnswer }: PendingRequestCardProps) {
  const verbs = verbsOf(p);
  const quick = p.requestKind === "permission";
  return (
    <li className="assistant-pending-card" aria-busy={busy}>
      <button type="button" className="assistant-pending-open" onClick={(e) => onOpen(e.currentTarget)} aria-haspopup="dialog">
        <span className="assistant-pending-meta">
          <Badge tone={p.requestKind === "question" ? "info" : "warn"}>{kindLabel(p)}</Badge>
          <span className="assistant-pending-project">{projectFolder(p.project)}</span>
          <time dateTime={p.raisedAt} title={absoluteTime(p.raisedAt)}>{relativeTime(p.raisedAt)}</time>
        </span>
        <span className="assistant-pending-session">{session}</span>
        <span className="assistant-pending-excerpt">{excerpt(p)}</span>
      </button>
      {p.untrustedOrigin === true ? <UntrustedOriginBanner /> : null}
      {quick && (verbs.includes("allow") || verbs.includes("deny")) ? (
        <div className="assistant-pending-actions">
          {verbs.includes("allow") ? <Button size="sm" variant="primary" disabled={busy} aria-busy={busy} onClick={() => onAnswer("allow")}>Allow once</Button> : null}
          {verbs.includes("deny") ? <Button size="sm" disabled={busy} aria-busy={busy} onClick={() => onAnswer("deny")}>Reject</Button> : null}
        </div>
      ) : null}
      {error ? <p className="assistant-pending-error" role="alert">{error}</p> : null}
    </li>
  );
}
