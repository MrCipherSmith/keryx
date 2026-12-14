import { Icon } from "../components/Icon";

export type SideEntry = { id: number; sessionId: string; question: string } & (
  { status: "pending" } | { status: "answered" | "failed"; text: string }
);

export function SideQuestionsPanel({ entries, onDismiss }: { entries: readonly SideEntry[]; onDismiss: (id: number) => void }) {
  if (!entries.length) return null;
  const firstPending = entries.find(entry => entry.status === "pending")?.id;
  return <details className="queue-panel side-questions" open>
    <summary className="queue-panel-head">Side · {entries.length}</summary>
    <ol className="queue-panel-list">
      {entries.map(entry => <li className="side-question" key={entry.id}>
        <div className="side-question-head">
          <strong dir="auto">{entry.question}</strong>
          {entry.status !== "pending" && <button type="button" className="icon-btn icon-btn-sm"
            aria-label="Dismiss Side result" onClick={() => onDismiss(entry.id)}><Icon name="x" size={12} /></button>}
        </div>
        <div role="status" dir="auto">{entry.status === "pending"
          ? entry.id === firstPending ? "Answering…" : "Queued"
          : entry.status === "failed" ? `Side failed: ${entry.text}` : entry.text}</div>
      </li>)}
    </ol>
  </details>;
}
