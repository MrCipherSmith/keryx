import { useMemo } from "react";
import { Icon } from "../components/Icon";
import type { PendingAsk, PendingPermission } from "./dialogQueue";
import type { SessionState } from "./reducer";

interface Props {
  state: SessionState;
  permissions: readonly PendingPermission[];
  asks: readonly PendingAsk[];
  onShowSubagent: (id: string) => void;
}

export function SessionAttention({ state, permissions, asks, onShowSubagent }: Props) {
  const failed = useMemo(() => state.subagents.filter(agent => agent.turn === state.parentTurn && agent.status === "failed"),
    [state.subagents, state.parentTurn]);
  const queued = state.queue.length;
  const empty = !permissions.length && !asks.length && !queued && !failed.length;
  return (
    <section className="info-section" aria-label="Attention">
      <strong className="info-line">Attention</strong>
      {empty && <span className="info-line info-dim">{state.sessionId ? "Nothing needs attention." : "No session open."}</span>}
      {permissions.map(({ id, req }) => (
        <div key={id} className="info-row">
          <span className="info-key">Approval</span>
          <span className="info-val truncate" title={req.toolCall.title ?? undefined}>{req.toolCall.title || "Permission requested"}</span>
        </div>
      ))}
      {asks.map(({ id, req }) => (
        <div key={id} className="info-row">
          <span className="info-key">Question</span>
          <span className="info-val truncate" title={req.question}>{req.question}</span>
        </div>
      ))}
      {queued > 0 && <div className="info-line">{queued} queued {queued === 1 ? "message" : "messages"}{state.queuePaused ? " · paused" : ""}</div>}
      {failed.map(agent => (
        <button key={agent.id} type="button" className="activity-row" onClick={() => onShowSubagent(agent.id)}
          aria-label={`Open failed subagent ${agent.label} in Activity`}>
          <Icon name="alert" size={14} />
          <span className="activity-main">
            <span className="activity-label truncate">{agent.label} failed</span>
            <span className="activity-detail truncate" title={agent.detail}>{agent.detail || "No failure reason reported"}</span>
          </span>
          <Icon name="chevronRight" size={14} />
        </button>
      ))}
    </section>
  );
}
