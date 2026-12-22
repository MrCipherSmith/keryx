import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { flowsAction, type FlowAction } from "../platform/commands";
import { errMessage } from "../lib/format";
import { useToast } from "../components/Toasts";

type CommandResult = Awaited<ReturnType<typeof flowsAction>>;

/** Flows with an action in flight (the action type), by project and package: one action at a time per flow, whoever started it (the detail panel or the board's badge). Every caller of the flow sees it as `busy`, so its controls disable. */
const inFlight = new Map<string, string>();
const listeners = new Set<() => void>();
const setInFlight = (key: string, action: string | null) => {
  if (action === null) inFlight.delete(key); else inFlight.set(key, action);
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };

interface RunOptions {
  /** Called with a successful result; return true to show it yourself instead of the success toast. */
  onOk?: (result: CommandResult) => boolean;
}

/**
 * The one runner of a flow's state actions: the command, the ok or error toast, and the board refresh. A second action on
 * a flow that already has one running is refused (resolves false), so a double press never sends two commands.
 * `run` resolves true when the command succeeded and the caller is still mounted.
 */
export function useFlowAction(cwd: string, dir: string, id: string, onChanged: () => void) {
  const toast = useToast();
  const key = JSON.stringify([cwd, dir]);
  const busy = useSyncExternalStore(subscribe, () => inFlight.get(key) ?? null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const run = useCallback(async (action: FlowAction, label: string, options: RunOptions = {}): Promise<boolean> => {
    if (inFlight.has(key)) return false;
    setInFlight(key, action.type);
    try {
      const r = await flowsAction(cwd, dir, action);
      onChanged();
      if (r.ok) {
        if (!options.onOk?.(r)) {
          const first = r.stdout.trim().split("\n")[0];
          toast({ level: "ok", title: `${label} · Flow #${id}`, body: first || undefined,
            ...(action.type === "next" && { detail: r.stdout.trim() || "(no output)" }) });
        }
      } else {
        toast({
          level: "error",
          title: `${label} failed · Flow #${id}${r.exitCode !== null ? ` (exit ${r.exitCode})` : ""}`,
          detail: [r.stderr.trim(), r.stdout.trim()].filter(Boolean).join("\n\n") || "No output.",
        });
      }
      return r.ok && alive.current;
    } catch (e) {
      toast({ level: "error", title: `${label} failed · Flow #${id}`, detail: errMessage(e) });
      return false;
    } finally {
      setInFlight(key, null);
    }
  }, [key, cwd, dir, id, toast, onChanged]);

  return { run, busy };
}
