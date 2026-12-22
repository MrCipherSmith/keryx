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
  /** One action on the toast (Undo). A toast with an action lives UNDO_MS (the timer pauses while the toast is hovered or focused, and resumes only when it is neither; Alt+Shift+T focuses the newest toast) and replaces any earlier one with an action. `run` returning false means the action was not accepted: the toast stays. */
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

  // Per toast: the time left, the running timer and what holds it. Hover and focus are tracked apart: the clock runs only while neither holds.
  const timers = useRef(new Map<number, { left: number; at: number; handle: number | null; hovered: boolean; focused: boolean }>());
  const clearTimer = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer?.handle != null) window.clearTimeout(timer.handle);
    timers.current.delete(id);
  }, []);
  const dismiss = useCallback((id: number) => {
    clearTimer(id);
    setToasts((t) => t.filter((x) => x.id !== id));
  }, [clearTimer]);
  const start = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (!timer || timer.handle != null || timer.hovered || timer.focused) return;
    timer.at = Date.now();
    timer.handle = window.setTimeout(() => dismiss(id), timer.left);
  }, [dismiss]);
  const hold = useCallback((id: number, by: "hovered" | "focused", on: boolean) => {
    const timer = timers.current.get(id);
    if (!timer) return;
    timer[by] = on;
    if (on) {
      if (timer.handle == null) return;
      window.clearTimeout(timer.handle);
      timer.handle = null;
      timer.left = Math.max(0, timer.left - (Date.now() - timer.at));
    } else start(id);
  }, [start]);
  useEffect(() => () => { for (const id of [...timers.current.keys()]) clearTimer(id); }, [clearTimer]);
  const push = useCallback(
    (t: ToastInput) => {
      const id = next.current++;
      // At most one undo toast: the earlier one goes without undo, so its decision stands.
      setToasts((list) => {
        const kept = (t.action ? list.filter((x) => !x.action) : list).slice(-3);
        for (const gone of list) if (!kept.includes(gone)) clearTimer(gone.id);
        return [...kept, { ...t, id }];
      });
      const ms = t.ms ?? (t.action ? UNDO_MS : t.level === "error" ? null : 4000);
      if (ms !== null) { timers.current.set(id, { left: ms, at: 0, handle: null, hovered: false, focused: false }); start(id); }
    },
    [clearTimer, start],
  );
  // Alt+Shift+T moves focus to the newest toast's action (or, without one, its dismiss button).
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyT" || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return;
      const all = region.current?.querySelectorAll<HTMLElement>(".toast");
      const newest = all?.[all.length - 1];
      const target = newest?.querySelector<HTMLElement>("button.toast-action") ?? newest?.querySelector<HTMLElement>("button");
      if (!target) return;
      e.preventDefault();
      target.focus();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div ref={region} className="toasts" aria-label="Notifications. Alt+Shift+T focuses the newest" aria-live="polite" aria-relevant="additions">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.level}`} role={t.level === "error" ? "alert" : "status"}
            onMouseEnter={() => hold(t.id, "hovered", true)} onMouseLeave={() => hold(t.id, "hovered", false)}
            onFocus={() => hold(t.id, "focused", true)}
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) hold(t.id, "focused", false); }}>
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
