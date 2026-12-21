import { useCallback, useEffect, useRef, useState } from "react";
import { flowsAction, type FlowAction } from "../platform/commands";
import { errMessage } from "../lib/format";
import { useToast } from "../components/Toasts";

type CommandResult = Awaited<ReturnType<typeof flowsAction>>;

/** Flows with an action in flight, by project and package: one action at a time per flow, whoever started it (the detail panel or the board's badge). */
const inFlight = new Set<string>();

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
  const [busy, setBusy] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const run = useCallback(async (action: FlowAction, label: string, options: RunOptions = {}): Promise<boolean> => {
    const key = JSON.stringify([cwd, dir]);
    if (inFlight.has(key)) return false;
    inFlight.add(key);
    setBusy(action.type);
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
      inFlight.delete(key);
      if (alive.current) setBusy(null);
    }
  }, [cwd, dir, id, toast, onChanged]);

  return { run, busy };
}
