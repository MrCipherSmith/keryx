import { useState } from "react";
import { Button } from "../components/Button";
import { Badge } from "../components/Status";
import { Dialog } from "../components/ui";
import { absoluteTime, relativeTime } from "../lib/format";
import type { PendingView } from "../platform/assistant";
import { UntrustedOriginBanner } from "../session/Approvals";
import { kindLabel, projectFolder, verbsOf, type PendingDecision } from "./pendingRequest";

export interface PendingRequestDialogProps {
  request: PendingView;
  session: string;
  busy: boolean;
  /** The request left the waiting list (answered elsewhere or expired): the controls are off. */
  gone: boolean;
  error?: string | undefined;
  onAnswer: (decision: PendingDecision, text?: string) => void;
  onClose: () => void;
}

/** The full text of a request and its answer controls; Escape closes, focus returns to the card. */
export function PendingRequestDialog({ request: p, session, busy, gone, error, onAnswer, onClose }: PendingRequestDialogProps) {
  const [text, setText] = useState("");
  const verbs = verbsOf(p);
  const question = p.requestKind === "question";
  const off = busy || gone;
  const canAnswer = verbs.includes("answer");
  const freeform = question && canAnswer && p.allowFreeform === true;
  const options = question && canAnswer ? (p.options ?? []) : [];
  const body = p.detail || p.summary || `${p.class} · ${p.kind} · ${p.tool}`;
  return (
    <Dialog
      title={question ? "Question" : "Permission request"}
      width={560}
      onClose={onClose}
      bodyLabel="Request text"
      footer={
        <>
          {verbs.length === 0 || gone ? <Button onClick={onClose}>Close</Button> : null}
          {verbs.includes("deny") && !gone ? (
            <Button disabled={off} aria-busy={busy} onClick={() => onAnswer("deny")}>{question ? "Dismiss" : "Reject"}</Button>
          ) : null}
          {!question && verbs.includes("allow") && !gone ? (
            <Button variant="primary" disabled={off} aria-busy={busy} onClick={() => onAnswer("allow")}>Allow once</Button>
          ) : null}
        </>
      }
    >
      <div className="assistant-pending-dialog" aria-busy={busy}>
        <p className="settings-row-help">
          <Badge tone={question ? "info" : "warn"}>{kindLabel(p)}</Badge> {projectFolder(p.project)} · {session} · {p.tool} ·{" "}
          <time dateTime={p.raisedAt} title={absoluteTime(p.raisedAt)}>{relativeTime(p.raisedAt)}</time>
        </p>
        {p.untrustedOrigin === true ? <UntrustedOriginBanner /> : null}
        <pre className="assistant-pending-detail">{body}</pre>
        {options.length > 0 ? (
          <ul className="assistant-pending-options" aria-label="Options">
            {options.map((o) => (
              <li key={o.id}>
                <Button disabled={off} aria-busy={busy} onClick={() => onAnswer("answer", o.id)}>
                  {o.label}{o.recommended ? " (recommended)" : ""}
                </Button>
                {o.description ? <span className="settings-row-help">{o.description}</span> : null}
              </li>
            ))}
          </ul>
        ) : null}
        {freeform ? (
          <form
            className="assistant-pending-freeform"
            onSubmit={(e) => {
              e.preventDefault();
              if (!off && text.trim()) onAnswer("answer", text);
            }}
          >
            <label htmlFor="assistant-pending-text">Your answer</label>
            <textarea id="assistant-pending-text" rows={3} maxLength={4000} value={text} disabled={off} onChange={(e) => setText(e.target.value)} />
            <Button type="submit" variant="primary" disabled={off || !text.trim()} aria-busy={busy}>Send answer</Button>
          </form>
        ) : null}
        {gone ? <p className="settings-row-help" role="status">This request is no longer waiting.</p> : null}
        {error ? <p className="assistant-pending-error" role="alert">{error}</p> : null}
      </div>
    </Dialog>
  );
}
