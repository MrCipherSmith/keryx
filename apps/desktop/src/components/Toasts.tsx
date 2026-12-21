import { IconButton } from "./Button";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { copyText } from "../lib/format";
import { Icon } from "./Icon";

export interface ToastInput {
  level: "ok" | "error" | "info";
  title: string;
  body?: string;
  /** Monospace detail (stdout/stderr); errors stay until dismissed. */
  detail?: string;
  /** One action on the toast (Undo). A toast with an action lives UNDO_MS (the timer pauses while the toast is hovered or focused) and replaces any earlier one with an action. `run` returning false means the action was not accepted: the toast stays. */
  action?: { label: string; run: () => void | boolean };
  /** Own lifetime in ms. Default: 4 s, UNDO_MS with an action, until dismissed for errors. */
  ms?: number;
}

export const UNDO_MS = 10_000;

interface Toast extends ToastInput {
  id: number;
}

const ToastContext = createContext<(t: ToastInput) => void>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);

  // Per toast: the time left and the running timer. Hover and focus stop the clock; leaving resumes it with what was left.
  const timers = useRef(new Map<number, { left: number; at: number; handle: number | null }>());
  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer?.handle != null) window.clearTimeout(timer.handle);
    timers.current.delete(id);
    setToasts((t) => t.filter((x) => x.id !== id));
  }, []);
  const start = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (!timer || timer.handle != null) return;
    timer.at = Date.now();
    timer.handle = window.setTimeout(() => dismiss(id), timer.left);
  }, [dismiss]);
  const pause = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (!timer || timer.handle == null) return;
    window.clearTimeout(timer.handle);
    timer.handle = null;
    timer.left = Math.max(0, timer.left - (Date.now() - timer.at));
  }, []);
  useEffect(() => () => { for (const t of timers.current.values()) if (t.handle != null) window.clearTimeout(t.handle); timers.current.clear(); }, []);
  const push = useCallback(
    (t: ToastInput) => {
      const id = next.current++;
      // At most one undo toast: the earlier one goes without undo, so its decision stands.
      setToasts((list) => {
        const kept = (t.action ? list.filter((x) => !x.action) : list).slice(-3);
        for (const gone of list) if (!kept.includes(gone)) { const timer = timers.current.get(gone.id); if (timer?.handle != null) window.clearTimeout(timer.handle); timers.current.delete(gone.id); }
        return [...kept, { ...t, id }];
      });
      const ms = t.ms ?? (t.action ? UNDO_MS : t.level === "error" ? null : 4000);
      if (ms !== null) { timers.current.set(id, { left: ms, at: 0, handle: null }); start(id); }
    },
    [dismiss, start],
  );
  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" aria-live="polite" aria-relevant="additions">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.level}`} role={t.level === "error" ? "alert" : "status"}
            onMouseEnter={() => pause(t.id)} onMouseLeave={() => start(t.id)}
            onFocus={() => pause(t.id)}
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) start(t.id); }}>
            <span className="toast-icon">
              <Icon name={t.level === "ok" ? "circleCheck" : t.level === "error" ? "alert" : "info"} size={16} />
            </span>
            <div className="toast-main">
              <div className="toast-title">{t.title}</div>
              {t.body ? <div className="toast-body">{t.body}</div> : null}
              {t.detail ? <pre className="toast-detail">{t.detail}</pre> : null}
              {t.action ? (
                <button
                  type="button"
                  className="toast-action"
                  onClick={() => {
                    // The toast goes only once the action was accepted; a refused one stays for another press.
                    if (t.action?.run() !== false) dismiss(t.id);
                  }}
                >
                  {t.action.label}
                </button>
              ) : null}
            </div>
            <div className="toast-actions">
              {t.detail ? (
                <IconButton onClick={() => void copyText(t.detail ?? "")} label="Copy output" title="Copy output">
                  <Icon name="copy" size={14} />
                </IconButton>
              ) : null}
              <IconButton onClick={() => dismiss(t.id)} label="Dismiss" title="Dismiss">
                <Icon name="x" size={14} />
              </IconButton>
            </div>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
