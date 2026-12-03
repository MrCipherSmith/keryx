import { useCallback, useEffect, useRef, useState } from "react";
import type { ProjectMetadata } from "../../../../src/contracts/project-metadata";
import { invoke, isTauri } from "../platform/backend";
import { parseProjectMetadata } from "./projectMetadata";

const INTERVAL_MS = 180_000;
type Result = { cwd: string; report?: ProjectMetadata; error?: string };
type ReadMetadata = (cwd: string) => Promise<unknown>;
const readNativeMetadata: ReadMetadata = (cwd) => invoke("project_metadata", { cwd });

export function useProjectMetadata(cwd: string, enabled: boolean, readMetadata = readNativeMetadata) {
  const supported = readMetadata !== readNativeMetadata || isTauri();
  const [result, setResult] = useState<Result>();
  const refreshRef = useRef<(force: boolean) => void>(() => {});
  const refresh = useCallback(() => refreshRef.current(true), []);

  useEffect(() => {
    if (!enabled || !cwd || !supported) return;
    let active = true;
    let running = false;
    let retry = false;
    async function read(force: boolean) {
      if (!active || (!force && document.visibilityState === "hidden")) return;
      if (running) { retry ||= force; return; }
      running = true;
      try {
        const report = parseProjectMetadata(await readMetadata(cwd));
        if (active) setResult({ cwd, report });
      } catch (error) {
        if (active) setResult({ cwd, error: error instanceof Error ? error.message : String(error) });
      } finally {
        running = false;
        if (retry) { retry = false; void read(true); }
      }
    }
    const check = () => void read(false);
    refreshRef.current = () => void read(true);
    check();
    const timer = window.setInterval(check, INTERVAL_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      refreshRef.current = () => {};
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [cwd, enabled, readMetadata, supported]);
  return { result: enabled && result?.cwd === cwd ? result : undefined, refresh };
}
