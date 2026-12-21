import { useMemo } from "react";
import type { FlowCard } from "../platform/commands";
import { needsYouFlows } from "./needsYouFlows";
import "./NeedsYou.css";

/**
 * The flows that wait for the user (blocked, or with a next step that is theirs), above the lanes. Each row opens the
 * flow; nothing is drawn when none waits. Plain rows: the board's one filled button stays Create flow.
 */
export function NeedsYou({ cards, onOpen }: { cards: readonly FlowCard[]; onOpen: (dir: string) => void }) {
  const rows = useMemo(() => needsYouFlows(cards), [cards]);
  if (rows.length === 0) return null;
  return (
    <section className="needs-you" aria-label="Needs you">
      <h2>Needs you</h2>
      <ul>
        {rows.map(({ card, reason }) => (
          <li key={card.dir}>
            <button type="button" className="needs-you-row" onClick={() => onOpen(card.dir)} title={`Open flow #${card.id}: ${card.title}`}>
              <span className="flow-id">#{card.id}</span>
              <span className="needs-you-title">{card.title}</span>
              <span className="needs-you-reason">{reason}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
