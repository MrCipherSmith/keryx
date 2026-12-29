import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { onBrowserEvent, type BrowserEvent } from "../platform/panels";

type PendingDialog = Extract<BrowserEvent, { kind: "dialog" }>;
type Download = Extract<BrowserEvent, { kind: "download" }>;
type RunStep = Extract<BrowserEvent, { kind: "runStep" }>;
/** `runs`: the agent's runs under way, each at the step it is on. */
type PendingActivity = { dialogs: readonly PendingDialog[]; download: Download | null; runs: readonly RunStep[] };
const EMPTY: PendingActivity = { dialogs: [], download: null, runs: [] };

export type BrowserActivity = PendingActivity & {
  dismissDialog: (dialog: PendingDialog) => void;
  dismissDownload: (download: Download) => void;
  /**
   * Why Chrome could not start (the project's browser fell back to WebKit), until dismissed or retried.
   * The engine is the project view's, so the note outlives a session's browser panel.
   */
  engineNote: string | null;
  setEngineNote: (note: string | null) => void;
};

/** The side panel stays subscribed even when its Browser pane is hidden or unmounted. */
export function useBrowserActivity(cwd: string, sessionId: string | null, onShow?: () => void): BrowserActivity {
  const [snapshot, setSnapshot] = useState(() => ({ cwd, scopes: new Map<string | null, PendingActivity>(), engineNote: null as string | null }));
  if (snapshot.cwd !== cwd) setSnapshot({ cwd, scopes: new Map(), engineNote: null });
  const shown = useRef(sessionId);
  useLayoutEffect(() => { shown.current = sessionId; }, [sessionId]);

  const update = useCallback((scope: string | null, change: (pending: PendingActivity) => PendingActivity) => {
    setSnapshot((current) => {
      if (current.cwd !== cwd) return current;
      const pending = current.scopes.get(scope) ?? EMPTY;
      const next = change(pending);
      if (next === pending) return current;
      const scopes = new Map(current.scopes);
      if (next.dialogs.length || next.download || next.runs.length) scopes.set(scope, next);
      else scopes.delete(scope);
      return { ...current, scopes };
    });
  }, [cwd]);

  const setEngineNote = useCallback((engineNote: string | null) => {
    setSnapshot((current) => (current.cwd !== cwd || current.engineNote === engineNote ? current : { ...current, engineNote }));
  }, [cwd]);

  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    void (async () => {
      try {
        const unlisten = await onBrowserEvent((e) => {
          if (!live) return;
          if (e.kind === "engine") {
            setEngineNote(e.reason ?? null);
            return;
          }
          const scope = e.sessionId ?? null;
          switch (e.kind) {
            case "show":
              if (scope === shown.current) onShow?.();
              break;
            case "dialog":
              update(scope, (pending) => ({ ...pending, dialogs: [...pending.dialogs.filter((d) => d.id !== e.id), e] }));
              break;
            case "closed":
            case "dialogClosed":
              update(scope, (pending) => pending.dialogs.some((d) => d.id === e.id)
                ? { ...pending, dialogs: pending.dialogs.filter((d) => d.id !== e.id) }
                : pending);
              break;
            case "download":
              update(scope, (pending) => ({ ...pending, download: e }));
              break;
            case "runStep":
              update(scope, (pending) => ({ ...pending, runs: [...pending.runs.filter((r) => r.run !== e.run), e] }));
              break;
            case "runEnded":
              update(scope, (pending) => pending.runs.some((r) => r.run === e.run)
                ? { ...pending, runs: pending.runs.filter((r) => r.run !== e.run) }
                : pending);
              break;
          }
        });
        if (live) off = unlisten;
        else unlisten();
      } catch (error) {
        if (live) console.warn("Could not listen for browser activity", error);
      }
    })();
    return () => { live = false; off?.(); };
  }, [onShow, update, setEngineNote]);

  const current = snapshot.cwd === cwd ? snapshot : null;
  const pending = current?.scopes.get(sessionId) ?? EMPTY;
  return {
    ...pending,
    dismissDialog: (dialog) => update(sessionId, (state) => ({ ...state, dialogs: state.dialogs.filter((d) => d !== dialog) })),
    dismissDownload: (download) => update(sessionId, (state) => state.download === download ? { ...state, download: null } : state),
    engineNote: current?.engineNote ?? null,
    setEngineNote,
  };
}
