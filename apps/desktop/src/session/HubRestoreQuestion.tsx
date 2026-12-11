// The question a restore from the Team Hub may ask: the session was recorded in another repository than the open
// project's. keryx asks it only after it has downloaded the whole session, so the sidebar the row was chosen in may
// be off screen by then (collapsed, a floating one the pointer left, or showing Archived). It is therefore drawn by
// the session view, which lives as long as the window, not by the "From Hub" group.

import { Dialog } from "../components/ui";
import type { HubSessions } from "./hubSessions";
import { useHubSessionsState } from "./HubSessionsGroup";

export function HubRestoreQuestion({ store }: { store: HubSessions }) {
  const asked = useHubSessionsState(store)?.question ?? null;
  if (asked === null) return null;
  return (
    <Dialog key={asked.row.id} title="Restore into another repository?" icon="alert" tone="warn" onClose={() => store.answer(false)}
      footer={
        <>
          <button className="btn" onClick={() => store.answer(false)}>Cancel</button>
          <button className="btn btn-primary" onClick={() => store.answer(true)}>Restore here</button>
        </>
      }>
      <p>
        “{asked.row.title}” was recorded in <code>{asked.question.recorded}</code>. This project
        is {asked.question.current === null ? "not a checkout of a known repository" : <code>{asked.question.current}</code>}.
      </p>
      <p>Its file paths and changes may not match what is here. Nothing is restored until you choose.</p>
    </Dialog>
  );
}
