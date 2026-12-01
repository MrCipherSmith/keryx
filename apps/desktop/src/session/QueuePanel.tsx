import { useLayoutEffect, useRef } from "react";
import { Icon } from "../components/Icon";
import type { QueueEdit, QueuedPrompt } from "./reducer";

interface Props {
  queue: readonly QueuedPrompt[];
  /** A turn is running: Send now stops it first. */
  busy: boolean;
  paused?: boolean;
  onResume?: () => void;
  /** Makes the message the next one sent, stopping the running turn. */
  onForce: (index: number) => void;
  onEdit: (id: number, edit: QueueEdit) => void;
  onRemove: (index: number) => void;
}

/**
 * The messages waiting for the running turn to end, in the order they go out, as `keryx shell` shows its queue:
 * each with Send now, Edit and Delete. A message the app queued itself (an issue launch, resumed issue questions)
 * carries more than its text, so it has no Edit.
 */
export function QueuePanel({ queue, busy, paused = false, onResume, onForce, onEdit, onRemove }: Props) {
  if (queue.length === 0) return null;
  return (
    <section className="queue-panel" aria-label="Queued messages">
      <header className="queue-panel-head">
        <span className="queue-panel-title">Queued · {queue.length}</span>
        <span className="queue-panel-help">
          {paused ? "Resume to send in order, or choose Send now to send a message first." : queue.some(q => q.editDraft !== undefined) ? "An edited message waits here until you save or cancel." : busy ? "Sent in order when the turn ends. Send now stops the turn and sends that message." : "Sent in order."}
        </span>
        {paused && <button type="button" className="btn btn-sm" onClick={onResume}>Resume queue</button>}
      </header>
      <ol className="queue-panel-list">
        {queue.map((item, index) => (
          <QueueRow key={item.id} item={item} index={index} busy={busy} onEdit={onEdit} onForce={onForce} onRemove={onRemove} />
        ))}
      </ol>
    </section>
  );
}

function QueueRow({ item, index, busy, onEdit, onForce, onRemove }: Omit<Props, "queue"> & { item: QueuedPrompt; index: number }) {
  const n = index + 1;
  const editing = item.editDraft !== undefined;
  const editButton = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);
  useLayoutEffect(() => {
    if (wasEditing.current && !editing) editButton.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  return (
    <li className="queue-row">
      <span className="queue-row-n">{n}</span>
      {item.editDraft !== undefined ? (
        <form className="queue-row-editor" onSubmit={e => { e.preventDefault(); onEdit(item.id, "save"); }}>
          <textarea aria-label={`Queued message ${n}`} autoFocus rows={2} value={item.editDraft}
            onChange={e => onEdit(item.id, { draft: e.target.value })}
            onKeyDown={e => {
              if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                e.stopPropagation();
                onEdit(item.id, "cancel");
              }
            }} />
          <span className="queue-row-actions">
            <button type="button" className="btn btn-sm" onClick={() => onEdit(item.id, "cancel")}>Cancel</button>
            <button type="submit" className="btn btn-sm btn-primary" disabled={!item.editDraft.trim()}>Save</button>
          </span>
        </form>
      ) : (
        <>
          <span className="queue-row-text" title={item.text} dir="auto">{item.text}</span>
          <span className="queue-row-actions">
            <button className="btn btn-sm" onClick={() => onForce(index)} aria-label={`Send queued message ${n} now`}
              title={busy ? "Stop the current turn and send this message" : "Send this message next"}>
              <Icon name="arrowUp" size={12} />Send now
            </button>
            {!item.issueLaunchId && !item.resumeIssueQuestions ? (
              <button ref={editButton} className="btn btn-sm" onClick={() => onEdit(item.id, "begin")} aria-label={`Edit queued message ${n}`}>
                <Icon name="pencil" size={12} />Edit
              </button>
            ) : null}
            <button className="icon-btn icon-btn-sm" onClick={() => onRemove(index)} aria-label={`Delete queued message ${n}`} title="Delete">
              <Icon name="x" size={12} />
            </button>
          </span>
        </>
      )}
    </li>
  );
}
