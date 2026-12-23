// Attaching to the assistant service before anybody opens the Assistant view (ADR-0002, slice 5): the background chat
// gives work to projects through an attached Desktop, so Desktop attaches when it starts, or when the service does.

import { useEffect, useState } from "react";
import { assistantBackgroundAvailable } from "../platform/assistant";
import { BACKGROUND_POLL_MS } from "./useAssistantChat";

/**
 * True once this window may attach: the caller then mounts the Assistant view, hidden. Of several windows the host lets
 * one attach; the others go on looking, and one of them takes over when that window closes. With the background chat off
 * it stays false, and nothing is mounted or started.
 */
export function useBackgroundAttach(available: () => Promise<boolean> = assistantBackgroundAvailable, pollMs: number = BACKGROUND_POLL_MS): boolean {
  const [attach, setAttach] = useState(false);
  useEffect(() => {
    if (attach) return;
    let timer = 0;
    let over = false;
    const look = async () => {
      const yes = await available().catch(() => false);
      if (over) return;
      if (yes) setAttach(true);
      else timer = window.setTimeout(() => void look(), pollMs);
    };
    void look();
    return () => {
      over = true;
      window.clearTimeout(timer);
    };
  }, [attach, available, pollMs]);
  return attach;
}
