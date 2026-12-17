import { useEffect, useRef } from "react";
import { overlayOpen } from "../components/ui";
import { hunkKeyStep, type HunkStep } from "./hunkNav";

/** The terminal's screen: xterm's root and the tab's host (`panels/TermView.tsx`). Keys typed there are the shell's. */
const TERMINAL = ".xterm, .term-view";

/**
 * F7 / Shift+F7 and Alt+Cmd+Down / Alt+Cmd+Up step through the hunks. A window capture-phase listener, like the
 * panel shortcuts in `AppShell`, so it runs before a focused editor or page sees the key; it does nothing while
 * `enabled` is false, while a dialog or sheet is open, or when the key was typed into the terminal.
 */
export function useHunkKeys(enabled: boolean, onStep: (step: HunkStep) => void): void {
  const handler = useRef(onStep);
  handler.current = onStep;
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      const step = hunkKeyStep(e);
      if (!step || overlayOpen()) return;
      if (e.target instanceof Element && e.target.closest(TERMINAL)) return;
      e.preventDefault();
      e.stopPropagation();
      handler.current(step);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [enabled]);
}
