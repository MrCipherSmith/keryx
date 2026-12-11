import { useEffect } from "react";
import { postJson } from "../../api/client";
import { isPerPersonSignIn, useHub } from "../../app/hub-context";
import { pushPaths, type PushTargetKind, type PushPresenceRequest } from "./api";
import { PRESENCE_INTERVAL_MS } from "./presence-interval";

/**
 * Tells the Hub that this person is looking at a live shell or a Hub-started session, so it does
 * not also send a notification about it. Reports while the calling view is mounted and the
 * document is visible: at once, every 20 seconds, and again when the document becomes visible.
 * Only a per-person sign-in has devices to notify, so only it reports.
 */
export function usePushPresence(projectId: string | null, kind: PushTargetKind, id: string) {
  const { principal } = useHub();
  const personal = isPerPersonSignIn(principal);
  useEffect(() => {
    if (!personal || !projectId) return;
    const body: PushPresenceRequest = { projectId, kind, id };
    let timer: ReturnType<typeof setInterval> | undefined;
    const report = () => {
      // Untracked: the Hub stores nothing for a report, and a failed one that nothing repeats (the
      // person left the view) must not hold one of the places kept for unresolved actions.
      postJson<{ ok: true }>(pushPaths.presence, body, { untracked: true }).catch(() => {
        /* A missed report costs at most one extra notification, and the next interval reports
           again; the view the person is reading shows no error for it. */
      });
    };
    const follow = () => {
      clearInterval(timer);
      timer = undefined;
      if (document.visibilityState !== "visible") return;
      report();
      timer = setInterval(report, PRESENCE_INTERVAL_MS);
    };
    follow();
    document.addEventListener("visibilitychange", follow);
    return () => {
      document.removeEventListener("visibilitychange", follow);
      clearInterval(timer);
    };
  }, [personal, projectId, kind, id]);
}
