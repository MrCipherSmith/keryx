import { useCallback, useEffect, useState } from "react";

export type WorkspaceModule = "flows" | "pull-requests";
export const MIN_DETAIL_WIDTH = 360;
export const MIN_MAIN_WIDTH = 400;
export const DEFAULT_DETAIL_WIDTH = 560;

function readWidth(module: WorkspaceModule): number {
  try {
    const value = localStorage.getItem(`desktop.workspace.v1.${module}.width`);
    if (value && /^[0-9]+$/.test(value)) {
      const number = Number(value);
      if (Number.isSafeInteger(number) && number > 0) return number;
    }
  } catch { /* Storage may be unavailable; the default remains usable. */ }
  return DEFAULT_DETAIL_WIDTH;
}

export function usePanelWidth(module: WorkspaceModule) {
  const [state, setState] = useState(() => ({ module, width: readWidth(module) }));
  const width = state.module === module ? state.width : readWidth(module);
  useEffect(() => { if (state.module !== module) setState({ module, width: readWidth(module) }); }, [module, state.module]);
  const setWidth = useCallback((next: number) => setState({ module, width: Math.round(next) }), [module]);
  const commitWidth = useCallback((next: number) => {
    const value = Math.round(next);
    setState({ module, width: value });
    try { localStorage.setItem(`desktop.workspace.v1.${module}.width`, String(value)); }
    catch { /* Keep the preference in this window when storage is unavailable. */ }
  }, [module]);
  return { width, setWidth, commitWidth };
}
