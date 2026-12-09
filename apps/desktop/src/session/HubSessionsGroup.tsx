// The "From Hub" group of the session sidebar: the sessions stored on the Team Hub that this window does not
// already list as local ones. Choosing a row restores it into the open project and shows it. The state and the
// wire live in hubSessions.ts; this file only draws them. The question a restore may ask is not drawn here: it
// must be answerable while the sidebar is off screen (HubRestoreQuestion.tsx).

import { memo, useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { Icon } from "../components/Icon";
import { Spinner } from "../components/ui";
import { absoluteTime, relativeTime } from "../lib/format";
import { visibleHubRows, type HubSessions, type HubSessionRow, type HubSessionsState } from "./hubSessions";

/** The group's name, also the key it is folded under in the stored set of folded groups. */
export const HUB_GROUP_LABEL = "From Hub";

/** What the group needs of the window: the state it draws. The window's owner points it at a connection and a project. */
export interface HubSessionsAccess {
  /** Owned by the window, so the list and a restore in flight outlive the group on screen. */
  readonly store: HubSessions;
}

const NO_ROWS: readonly HubSessionRow[] = [];

/** The store's state, drawn again when it changes; null for no store. */
export function useHubSessionsState(store: HubSessions | null): HubSessionsState | null {
  const subscribe = useCallback((listener: () => void) => store?.subscribe(listener) ?? (() => {}), [store]);
  return useSyncExternalStore(subscribe, () => store?.state ?? null);
}

/**
 * The Hub rows the sidebar lists: those that are not one of its local sessions. `localIds` must keep its identity
 * while the ids do, so a render of the window that changed no session does not filter the list again.
 */
export function useHubRows(store: HubSessions | null, localIds: ReadonlySet<string>): readonly HubSessionRow[] {
  const held = useHubSessionsState(store)?.rows ?? NO_ROWS;
  return useMemo(() => visibleHubRows(held, localIds), [held, localIds]);
}

/** The rows the sidebar's search keeps: `needle` (lower case; empty for no search) in the title, the owner or the machine. */
export function matchingHubRows(rows: readonly HubSessionRow[], needle: string): readonly HubSessionRow[] {
  if (needle.length === 0) return rows;
  return rows.filter((row) => [row.title, row.ownerLabel, row.machineLabel].some((text) => text.toLowerCase().includes(needle)));
}

interface Props {
  /** Null while the window cannot ask keryx. */
  hub: HubSessionsAccess | null;
  /** The rows to draw: not local, and matching the sidebar's search. */
  rows: readonly HubSessionRow[];
  /** The sidebar's search has text in it: a group with no matching row is then not drawn. */
  searching: boolean;
  folded: boolean;
  /** Called with the group's label. */
  onToggle(label: string): void;
}

/** What choosing the row does: `restored` when this window holds a session made from the Hub copy the row shows. */
function rowHint(row: HubSessionRow, restored: boolean): string {
  const branch = row.git.branch ? `, branch ${row.git.branch}` : "";
  return `${row.title}. ${restored ? "Open the copy restored into this project" : "Restore into this project"}. Written on ${row.machineLabel} in ${row.projectPath}${branch}; synced ${absoluteTime(row.syncedAt)}`;
}

const counted = (count: number): string => `${count} ${count === 1 ? "session" : "sessions"}`;

export const HubSessionsGroup = memo(function HubSessionsGroup({ hub, rows, searching, folded, onToggle }: Props) {
  const store = hub?.store ?? null;
  const state = useHubSessionsState(store);
  // While the group is on screen the store reads the list it does not hold yet. Nothing is undone when the group leaves.
  useEffect(() => store?.present(), [store]);
  // A project connected to a Team Hub while the window was in the background gets its group when the person comes back.
  useEffect(() => {
    if (store === null) return;
    const recheck = (): void => { void store.recheck(); };
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, [store]);

  if (store === null || state === null || state.status === "hidden") return null;
  const listed = state.status === "loaded" || state.status === "empty";
  if (searching && listed && rows.length === 0) return null;

  const line = state.status === "loading" ? "Loading sessions from the Hub…"
    : state.status === "unavailable" ? state.reason
    : state.status === "empty" ? "No sessions on the Hub"
    : rows.length === 0 ? "No other sessions on the Hub"
    : null;
  const restoring = state.restoringId !== null;
  // aria-disabled, not disabled: Refresh keeps keyboard focus while the list it asked for is read.
  const refreshBlocked = state.status === "loading" || restoring;

  return (
    <li className="session-group hub-sessions">
      <div className="hub-sessions-head">
        <button className="session-bucket" aria-expanded={!folded} onClick={() => onToggle(HUB_GROUP_LABEL)}>
          <Icon name={folded ? "chevronRight" : "chevronDown"} size={11} />
          <span>{HUB_GROUP_LABEL}</span>
          {folded && rows.length > 0 ? <span className="session-bucket-count">{rows.length}</span> : null}
        </button>
        <button className="icon-btn hub-sessions-refresh" aria-label="Refresh the sessions from the Hub" title="Refresh"
          aria-disabled={refreshBlocked} onClick={() => { if (!refreshBlocked) void store.reload(); }}>
          <Icon name="refresh" size={12} />
        </button>
      </div>
      {/* One status region for the whole life of the group, so the end of a read is announced too. It is
          on screen when it is the group's only line, and for a screen reader alone beside the rows or folded. */}
      <p className={`hub-sessions-line${line === null || folded ? " is-quiet" : ""}`} role="status">
        {line ?? `${counted(rows.length)} from the Hub`}
      </p>
      {folded || line !== null ? null : (
          <ul className="session-group-list">
            {rows.map((row) => {
              // Past its wait the restore is still keryx's to finish: the row shows it and lets the others go on.
              const overdue = state.overdueIds.includes(row.id);
              const busy = overdue || state.restoringId === row.id;
              const refusal = state.refusal?.rowId === row.id ? state.refusal : null;
              const restored = state.restoredIds.includes(row.id);
              return (
                <li key={row.id} className="session-node">
                  <button className="session-item hub-session-item" title={rowHint(row, restored)} aria-busy={busy ? "true" : undefined}
                    disabled={restoring && !busy} onClick={() => void store.pull(row)}>
                    <span className="session-item-title truncate">{row.title}</span>
                    {busy ? <span className="session-item-mark" title="Restoring"><Spinner size={11} label="Restoring" /></span> : null}
                    <span className="session-item-time">{relativeTime(row.syncedAt)}</span>
                    <span className="hub-session-second">
                      <span className="hub-session-meta truncate">
                        {row.ownerLabel} · {row.machineLabel}{row.git.branch ? ` · ${row.git.branch}` : ""}
                      </span>
                      {row.visibility === "project" ? (
                        <span className="hub-session-mark hub-session-shared" title="Shared with everyone who has access to the project">shared</span>
                      ) : null}
                      {restored ? (
                        <span className="hub-session-mark hub-session-restored" title="Restored into this project: choosing it opens that copy">restored</span>
                      ) : null}
                    </span>
                  </button>
                  {refusal ? <p className="hub-session-note" role="alert">{refusal.message}</p> : null}
                  {overdue && !refusal ? <p className="hub-session-note is-progress" role="status">Still restoring: keryx has not answered yet.</p> : null}
                </li>
              );
            })}
          </ul>
      )}
      {/* Said with or without rows: a list with no readable or no other row is exactly where these explain it. */}
      {!folded && state.truncated ? (
        <p className="hub-sessions-more">The Hub holds more sessions than are listed here. See them all with keryx sessions list --hub.</p>
      ) : null}
      {!folded && state.skipped > 0 ? (
        <p className="hub-sessions-more">{counted(state.skipped)} on the Hub could not be read by this version of the app.</p>
      ) : null}
    </li>
  );
});
