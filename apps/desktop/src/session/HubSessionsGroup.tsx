// The "From Hub" group of the session sidebar: the sessions stored on the Team Hub that this window does not
// already list as local ones. Choosing a row restores it into the open project and shows it. The state and the
// wire live in hubSessions.ts; this file only draws them.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Icon } from "../components/Icon";
import { Dialog, Spinner } from "../components/ui";
import { absoluteTime, relativeTime } from "../lib/format";
import { HubSessions, visibleHubRows, type HubRepositoryQuestion, type HubSessionRow } from "./hubSessions";

/** The group's name, also the key it is folded under in the stored set of folded groups. */
export const HUB_GROUP_LABEL = "From Hub";

/** What the group needs of the window: one keryx connection, the open project, and a way to show a session. */
export interface HubSessionsAccess {
  /** `initialize._meta.keryx.extensions` of the connection; a new connection is a new array. */
  readonly extensions: readonly string[];
  /** The open project's folder. */
  readonly cwd: string;
  request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
  /** Reads the local session list again and shows the restored session; rejects when it could not be shown. */
  open(sessionId: string): Promise<unknown>;
}

interface Props {
  /** Null while there is no connection. */
  hub: HubSessionsAccess | null;
  /** The ids of the local sessions the sidebar lists. */
  localIds: readonly string[];
  folded: boolean;
  onToggle(): void;
}

interface Asked {
  question: HubRepositoryQuestion;
  row: HubSessionRow;
  answer(restore: boolean): void;
}

function rowHint(row: HubSessionRow): string {
  const branch = row.git.branch ? `, branch ${row.git.branch}` : "";
  return `Restore into this project. Written on ${row.machineLabel} in ${row.projectPath}${branch}; synced ${absoluteTime(row.syncedAt)}`;
}

export function HubSessionsGroup({ hub, localIds, folded, onToggle }: Props) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const open = useRef(hub?.open);
  open.current = hub?.open;
  const [store] = useState(() => new HubSessions({
    confirm: (question, row) => new Promise<boolean>((resolve) => {
      setAsked({ question, row, answer: (restore) => { setAsked(null); resolve(restore); } });
    }),
    opened: async (sessionId) => {
      if (!open.current) throw new Error("keryx is not running");
      await open.current(sessionId);
    },
  }));
  const state = useSyncExternalStore((listener) => store.subscribe(listener), () => store.state);

  const extensions = hub?.extensions;
  const request = hub?.request;
  const cwd = hub?.cwd;
  const connection = useMemo(
    () => (extensions !== undefined && request !== undefined ? { extensions, request } : null),
    [extensions, request],
  );
  useEffect(() => {
    void store.load(connection, cwd ?? "");
  }, [store, connection, cwd]);
  // Gone from the screen: an answer still on its way opens nothing, and an open question is a no.
  const pending = useRef(asked);
  pending.current = asked;
  useEffect(() => () => {
    pending.current?.answer(false);
    void store.load(null, "");
  }, [store]);

  const rows = useMemo(() => visibleHubRows(state.rows, new Set(localIds)), [state.rows, localIds]);
  if (state.status === "hidden") return null;

  const line = state.status === "loading" ? "Loading sessions from the Hub…"
    : state.status === "unavailable" ? state.reason
    : state.status === "empty" ? "No sessions on the Hub"
    : rows.length === 0 ? "No other sessions on the Hub"
    : null;
  const restoring = state.restoringId !== null;

  return (
    <li className="session-group hub-sessions">
      <button className="session-bucket" aria-expanded={!folded} onClick={onToggle}>
        <Icon name={folded ? "chevronRight" : "chevronDown"} size={11} />
        <span>{HUB_GROUP_LABEL}</span>
        {folded && rows.length > 0 ? <span className="session-bucket-count">{rows.length}</span> : null}
      </button>
      <button className="icon-btn hub-sessions-refresh" aria-label="Refresh the sessions from the Hub" title="Refresh"
        disabled={state.status === "loading" || restoring} onClick={() => void store.load(connection, cwd ?? "")}>
        <Icon name="refresh" size={12} />
      </button>
      {folded ? null : (
        <>
          {line !== null ? (
            <p className="hub-sessions-line" role={state.status === "loading" ? "status" : undefined}>{line}</p>
          ) : null}
          {line === null ? (
            <ul className="session-group-list">
              {rows.map((row) => {
                const busy = state.restoringId === row.id;
                const refusal = state.refusal?.rowId === row.id ? state.refusal : null;
                return (
                  <li key={row.id} className="session-node">
                    <button className="session-item hub-session-item" title={rowHint(row)} aria-busy={busy ? "true" : undefined}
                      disabled={restoring && !busy} onClick={() => void store.pull(row)}>
                      <span className="session-item-title truncate">{row.title}</span>
                      {row.visibility === "project" ? (
                        <span className="hub-session-shared" title="Shared with everyone who has access to the project">shared</span>
                      ) : null}
                      {busy ? <span className="session-item-mark" title="Restoring"><Spinner size={11} label="Restoring" /></span> : null}
                      <span className="session-item-time">{relativeTime(row.syncedAt)}</span>
                      <span className="hub-session-meta truncate">{row.ownerLabel} · {row.machineLabel}</span>
                    </button>
                    {refusal ? <p className="hub-session-note" role="alert">{refusal.message}</p> : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </>
      )}
      {asked ? (
        <Dialog title="Restore into another repository?" icon="alert" tone="warn" onClose={() => asked.answer(false)}
          footer={
            <>
              <button className="btn" onClick={() => asked.answer(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={() => asked.answer(true)}>Restore here</button>
            </>
          }>
          <p>
            “{asked.row.title}” was recorded in <code>{asked.question.recorded}</code>. This project
            is {asked.question.current === null ? "not a checkout of a known repository" : <code>{asked.question.current}</code>}.
          </p>
          <p>Its file paths and changes may not match what is here. Nothing is restored until you choose.</p>
        </Dialog>
      ) : null}
    </li>
  );
}
