import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { onBrowserEvent, type BrowserEvent } from "../platform/panels";

type PendingDialog = Extract<BrowserEvent, { kind: "dialog" }>;
type Download = Extract<BrowserEvent, { kind: "download" }>;
type PendingActivity = { dialogs: readonly PendingDialog[]; download: Download | null };
const EMPTY: PendingActivity = { dialogs: [], download: null };

export type BrowserActivity = PendingActivity & {
  dismissDialog: (dialog: PendingDialog) => void;
  dismissDownload: (download: Download) => void;
};

/** The side panel stays subscribed even when its Browser pane is hidden or unmounted. */
export function useBrowserActivity(cwd: string, sessionId: string | null, onShow?: () => void): BrowserActivity {
  const [snapshot, setSnapshot] = useState(() => ({ cwd, scopes: new Map<string | null, PendingActivity>() }));
  if (snapshot.cwd !== cwd) setSnapshot({ cwd, scopes: new Map() });
  const shown = useRef(sessionId);
  useLayoutEffect(() => { shown.current = sessionId; }, [sessionId]);

  const update = useCallback((scope: string | null, change: (pending: PendingActivity) => PendingActivity) => {
    setSnapshot((current) => {
      if (current.cwd !== cwd) return current;
      const pending = current.scopes.get(scope) ?? EMPTY;
      const next = change(pending);
      if (next === pending) return current;
      const scopes = new Map(current.scopes);
      if (next.dialogs.length || next.download) scopes.set(scope, next);
      else scopes.delete(scope);
      return { cwd, scopes };
    });
  }, [cwd]);

  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    void (async () => {
      try {
        const unlisten = await onBrowserEvent((e) => {
          if (!live || e.kind === "engine") return;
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
          }
        });
        if (live) off = unlisten;
        else unlisten();
      } catch (error) {
        if (live) console.warn("Could not listen for browser activity", error);
      }
    })();
    return () => { live = false; off?.(); };
  }, [onShow, update]);

  const pending = (snapshot.cwd === cwd ? snapshot.scopes.get(sessionId) : undefined) ?? EMPTY;
  return {
    ...pending,
    dismissDialog: (dialog) => update(sessionId, (state) => ({ ...state, dialogs: state.dialogs.filter((d) => d !== dialog) })),
    dismissDownload: (download) => update(sessionId, (state) => state.download === download ? { ...state, download: null } : state),
  };
}
