import { Fragment } from "react";
import type { WaitClause, WaitTarget } from "./whatWaits";
import "./WhatWaits.css";

/**
 * One plain-words line of what waits for the user, each clause a button that leads to its view. Nothing is drawn when
 * no clause is given (nothing waits, or every source is still loading or failed).
 */
export function WhatWaitsLine({ clauses, onOpen }: { clauses: readonly WaitClause[]; onOpen: (target: WaitTarget, clause: WaitClause) => void }) {
  if (clauses.length === 0) return null;
  return (
    <aside className="what-waits" aria-label="Waiting on you">
      {clauses.map((clause, index) => (
        <Fragment key={clause.id}>
          {index > 0 ? <span className="what-waits-sep" aria-hidden="true">·</span> : null}
          <button type="button" onClick={() => onOpen(clause.target, clause)}>{clause.text}</button>
        </Fragment>
      ))}
    </aside>
  );
}
