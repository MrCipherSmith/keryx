import { useEffect, useState } from "react";
import { Badge } from "../components/Status";
import { absoluteTime, errMessage, relativeTime } from "../lib/format";
import { assistantHistory, type AssistantHistoryEntry, type AssistantHistoryView } from "../platform/assistant";

export interface AssistantHistoryProps {
  load?: () => Promise<AssistantHistoryView>;
  /** Changes when the panel read the status again; the history is read again with it. */
  readAt?: unknown;
}

const OUTCOME: Record<AssistantHistoryEntry["outcome"], { label: string; tone: "ok" | "warn" | "neutral" | "info" }> = {
  waiting: { label: "waiting", tone: "warn" },
  allowed: { label: "allowed", tone: "ok" },
  denied: { label: "denied", tone: "neutral" },
  dismissed: { label: "dismissed", tone: "neutral" },
  answered: { label: "answered", tone: "ok" },
  settled: { label: "settled", tone: "info" },
  expired: { label: "expired", tone: "neutral" },
  undelivered: { label: "not delivered", tone: "warn" },
  closed: { label: "closed", tone: "neutral" },
};

function answeredLine(entry: AssistantHistoryEntry): string {
  if (entry.via === null) return entry.outcome === "waiting" ? "No answer yet" : "Nobody answered";
  const who = entry.answeredBy === "you" ? `You, in ${entry.via}` : entry.answeredBy === "assistant" ? "The assistant, for a session it drove" : entry.via === "session" ? "In the session" : "In the assistant chat";
  return entry.answerText ? `${who}: ${entry.answerText}` : who;
}

/** The requests the assistant relayed, newest first: project, what was asked, how it ended and where. */
export function AssistantHistory({ load = assistantHistory, readAt }: AssistantHistoryProps) {
  const [view, setView] = useState<AssistantHistoryView | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    load().then(
      (next) => {
        if (!current) return;
        setView(next);
        setFailed(null);
      },
      (error: unknown) => {
        if (current) setFailed(errMessage(error) || "The history could not be read.");
      },
    );
    return () => {
      current = false;
    };
  }, [load, readAt]);

  return (
    <section className="settings-group" aria-labelledby="assistant-history">
      <h3 id="assistant-history">History</h3>
      {failed ? <p className="settings-row-help">{failed}</p> : null}
      {view && view.entries.length === 0 ? <p className="settings-row-help">No relayed requests yet.</p> : null}
      {view && view.entries.length > 0 ? (
        <ul className="settings-account-list" aria-label="Request history">
          {view.entries.map((entry) => (
            <li key={entry.id} className="settings-row">
              <div className="settings-row-text">
                <div className="settings-row-title" title={entry.projectPath}>
                  {entry.project}
                  {entry.session ? ` · ${entry.session}` : ""}
                </div>
                <div className="settings-row-help"><code>{entry.what}</code></div>
                <div className="settings-row-help">
                  {answeredLine(entry)}
                  {entry.revoked ? " (revoked)" : ""} · <time dateTime={entry.at} title={absoluteTime(entry.at)}>{relativeTime(entry.at)}</time>
                </div>
              </div>
              <Badge tone={OUTCOME[entry.outcome]?.tone ?? "neutral"}>{OUTCOME[entry.outcome]?.label ?? entry.outcome}</Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
