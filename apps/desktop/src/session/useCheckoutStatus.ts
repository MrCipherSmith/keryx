import { useEffect, useRef, useState } from "react";
import { gitObjectId } from "../lib/gitObjectId";
import { watchWorktreeChanges } from "../panels/useWorktreeRefresh";
import { gitInfo, prInfo, type GitInfo, type PrInfo } from "../platform/commands";

export interface CheckoutStatus {
  git: GitInfo | null | undefined;
  pr: PrInfo | null;
  refreshing: boolean;
}
const loading: CheckoutStatus = { git: undefined, pr: null, refreshing: true };

/** One reader per mounted project view, shared by its footer and Info panel. */
export function useCheckoutStatus(target: string, cwd: string, visible: boolean): CheckoutStatus {
  const [snapshot, setSnapshot] = useState<CheckoutStatus & { target: string }>();
  const enabled = useRef(visible);
  const requestScan = useRef<() => void>();
  useEffect(() => {
    let live = true;
    let running = false;
    let pending = false;
    const canRead = () => enabled.current && document.visibilityState !== "hidden";
    const refresh = async () => {
      if (!canRead()) return;
      setSnapshot(old => old?.target === target && !old.refreshing ? { ...old, refreshing: true } : old);
      if (running) {
        pending = true;
        return;
      }
      running = true;
      do {
        pending = false;
        const data = await gitInfo(target).catch(() => null);
        if (!live) break;
        if (pending) continue; // A newer change arrived during the scan.
        const git = data ? { ...data, commit: gitObjectId(data.commit) } : null;
        setSnapshot(old => ({
          target, git, refreshing: false, pr: git?.branch && old?.target === target && old.git?.branch === git.branch ? old.pr : null,
        }));
        if (git?.branch) {
          const pr = await prInfo(target).catch(() => null);
          if (live && !pending) setSnapshot({ target, git, pr, refreshing: false });
        }
      } while (live && pending && canRead());
      running = false;
    };
    const request = () => { void refresh(); };
    const stop = watchWorktreeChanges(cwd, request);
    window.addEventListener("focus", request);
    document.addEventListener("visibilitychange", request);
    const timer = setInterval(request, 60_000);
    requestScan.current = request;
    return () => {
      requestScan.current = undefined;
      live = false;
      stop();
      window.removeEventListener("focus", request);
      document.removeEventListener("visibilitychange", request);
      clearInterval(timer);
    };
  }, [target, cwd]);
  useEffect(() => {
    enabled.current = visible;
    if (visible) requestScan.current?.();
  }, [target, cwd, visible]);
  return snapshot?.target === target ? snapshot : loading;
}
