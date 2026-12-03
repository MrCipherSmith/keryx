import { useId, useMemo } from "react";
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
  const panelId = useId();
  const failed = useMemo(() => state.subagents.filter(agent =>
    agent.status === "failed" && (state.replayedTurnMembers?.get(agent.id) ?? (agent.turn === state.parentTurn))),
    [state.subagents, state.parentTurn, state.replayedTurnMembers]);
  const duplicateLabels = useMemo(() => {
    const seen = new Set<string>();
    const duplicates = new Set<string>();
    for (const agent of failed) {
      if (seen.has(agent.label)) duplicates.add(agent.label);
      seen.add(agent.label);
    }
    return duplicates;
  }, [failed]);
  const queued = state.queue.length;
  const empty = !permissions.length && !asks.length && !queued && !failed.length;
  return (
    <section className="info-section session-attention" aria-label="Attention">
      <strong className="info-line">Attention</strong>
      {empty && <span className="info-line info-dim">{state.sessionId ? "Nothing needs attention." : "No session open."}</span>}
      {permissions.map(({ id, req }) => (
        <div key={id} className="info-row">
          <span className="info-key">Approval</span>
          <span className="info-val">{req.toolCall.title || "Permission requested"}</span>
        </div>
      ))}
      {asks.map(({ id, req }) => (
        <div key={id} className="info-row">
          <span className="info-key">Question</span>
          <span className="info-val">{req.question}</span>
        </div>
      ))}
      {queued > 0 && <div className="info-line">{queued} queued {queued === 1 ? "message" : "messages"}{state.queuePaused ? " · paused" : ""}</div>}
      {failed.map((agent, index) => (
        <button key={agent.id} type="button" className="activity-row" onClick={() => onShowSubagent(agent.id)}
          aria-labelledby={`${panelId}-label-${index}`} aria-describedby={`${panelId}-reason-${index}`}>
          <Icon name="alert" size={14} />
          <span className="activity-main">
            <span id={`${panelId}-label-${index}`} className="activity-label">{agent.label} failed{duplicateLabels.has(agent.label) && ` · ${agent.task?.trim() || agent.id}`}</span>
            <span id={`${panelId}-reason-${index}`} className="activity-detail truncate" title={agent.detail}>{agent.detail || "No failure reason reported"}</span>
          </span>
          <Icon name="chevronRight" size={14} />
        </button>
      ))}
    </section>
  );
}
