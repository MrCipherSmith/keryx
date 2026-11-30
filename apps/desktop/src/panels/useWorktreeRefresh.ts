import { useEffect, useReducer } from "react";

const listeners = new Set<(cwd: string) => void>();

/** A session in this window finished a turn that could have changed the project's files. */
export function notifyWorktreeChanged(cwd: string): void {
  for (const notify of listeners) notify(cwd);
}

/** Visible project panels reread after any session's turn, on return to the window, or on manual refresh. */
export function useWorktreeRefresh(cwd: string, visible: boolean) {
  const [revision, refresh] = useReducer((current: number) => current + 1, 0);
  useEffect(() => {
    if (!visible) return;
    const onChange = (project: string) => { if (project === cwd) refresh(); };
    listeners.add(onChange);
    window.addEventListener("focus", refresh);
    return () => {
      listeners.delete(onChange);
      window.removeEventListener("focus", refresh);
    };
  }, [cwd, visible]);
  return [revision, refresh] as const;
}
