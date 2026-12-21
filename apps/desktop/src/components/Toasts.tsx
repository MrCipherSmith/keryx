import { IconButton } from "./Button";
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";
import { copyText } from "../lib/format";
import { Icon } from "./Icon";

export interface ToastInput {
  level: "ok" | "error" | "info";
  title: string;
  body?: string;
  /** Monospace detail (stdout/stderr); errors stay until dismissed. */
  detail?: string;
  /** One action on the toast (Undo). A toast with an action lives UNDO_MS and replaces any earlier one with an action. */
  action?: { label: string; run: () => void };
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

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (t: ToastInput) => {
      const id = next.current++;
      // At most one undo toast: the earlier one goes without undo, so its decision stands.
      setToasts((list) => [...(t.action ? list.filter((x) => !x.action) : list).slice(-3), { ...t, id }]);
      const ms = t.ms ?? (t.action ? UNDO_MS : t.level === "error" ? null : 4000);
      if (ms !== null) window.setTimeout(() => dismiss(id), ms);
    },
    [dismiss],
  );
  const value = useMemo(() => push, [push]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div className="toasts" aria-live="polite" aria-relevant="additions">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.level}`} role={t.level === "error" ? "alert" : "status"}>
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
                    dismiss(t.id);
                    t.action?.run();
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
