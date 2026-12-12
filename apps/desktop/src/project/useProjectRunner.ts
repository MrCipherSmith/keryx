// Runs a project command as its own terminal tab: the process is the window's keryx with `args`, in the
// project folder, so its output streams in the side panel and the tab shows its exit code. A Setup entry
// runs the same way, as one `/bin/sh` script over its scenario's steps (setupRun.ts).

import { useCallback, useEffect, useRef } from "react";
import type { SetupScenario } from "../../../../src/commands/setup-scenarios";
import { useToast } from "../components/Toasts";
import { isTauri } from "../platform/backend";
import { onPtyExit, ptyList, ptyOpenRun } from "../platform/panels";
import { showTerminalTab } from "../panels/panelBus";
import { commandLine } from "./projectCommands";
import { setupRunArgv, setupTitle } from "./setupRun";

type ExitCallback = (code: number | null) => void;
export type RunProjectCommand = (args: readonly string[], title: string, onExit?: ExitCallback) => Promise<boolean>;
export type RunSetupScenario = (scenario: SetupScenario) => Promise<boolean>;

/** One terminal run: its argv from the window's keryx, the tab title, and the command an error toast shows. */
interface TabRun {
  argv: (keryxPath: string) => readonly string[];
  title: string;
  line: string;
  onExit?: ExitCallback;
}

/** Opens runs as terminal tabs and reports each one's exit as a toast. */
function useTerminalRuns(cwd: string, keryxPath: string | null): (run: TabRun) => Promise<boolean> {
  const toast = useToast();
  // Tabs this hook started: their exit is reported as a toast.
  const tabs = useRef(new Map<number, { title: string; onExit?: ExitCallback }>());
  const complete = useCallback((id: number, code: number | null) => {
    const task = tabs.current.get(id);
    if (!task) return;
    tabs.current.delete(id);
    if (code === 0) toast({ level: "ok", title: `${task.title} finished` });
    else toast({ level: "error", title: `${task.title} failed`, body: code === null ? "Ended by a signal." : `Exit code ${code}. The terminal tab has its output.` });
    task.onExit?.(code);
  }, [toast]);
  useEffect(() => {
    if (!isTauri()) return;
    let live = true;
    let off: (() => void) | null = null;
    void onPtyExit(({ id, code }) => complete(id, code)).then((u) => (live ? (off = u) : u()));
    return () => {
      live = false;
      off?.();
    };
  }, [complete]);

  return useCallback(
    async ({ argv, title, line, onExit }) => {
      if (!isTauri()) {
        toast({ level: "error", title: "Needs the Keryx app", body: "Project commands run in the app's terminal; browser dev mode has none.", detail: line });
        return false;
      }
      if (!keryxPath) {
        toast({ level: "error", title: "keryx has not started", body: "Wait until the window is connected, then run it again." });
        return false;
      }
      try {
        const tab = await ptyOpenRun(cwd, argv(keryxPath), title, 100, 30);
        tabs.current.set(tab.id, onExit ? { title, onExit } : { title });
        showTerminalTab(tab);
        if (!tab.running) complete(tab.id, tab.exitCode);
        else {
          // A short command can exit before its initial IPC reply arrives; re-check every
          // still-running tab so Setup and Project toasts still fire when the exit event
          // already ran before the tab id was recorded.
          void ptyList().then(current => {
            const latest = current.find(item => item.id === tab.id);
            if (latest && !latest.running) complete(tab.id, latest.exitCode);
          }).catch(() => {});
        }
        return true;
      } catch (e) {
        toast({ level: "error", title: `Could not start ${title}`, body: e instanceof Error ? e.message : String(e), detail: line });
        return false;
      }
    },
    [cwd, keryxPath, toast, complete],
  );
}

export function useProjectRunner(cwd: string, keryxPath: string | null): RunProjectCommand {
  const open = useTerminalRuns(cwd, keryxPath);
  return useCallback(
    (args, title, onExit) => open({ argv: (keryx) => [keryx, ...args], title, line: commandLine(args), onExit }),
    [open],
  );
}

/** Runs a setup scenario's required steps in one tab, `Setup · <Tab>`, under the same guards and toasts. */
export function useSetupRunner(cwd: string, keryxPath: string | null): RunSetupScenario {
  const open = useTerminalRuns(cwd, keryxPath);
  return useCallback(
    (scenario) =>
      open({
        argv: (keryx) => setupRunArgv(scenario, keryx),
        title: setupTitle(scenario),
        // What the tab would run, one command per line; display only.
        line: scenario.steps.filter((step) => step.required).map((step) => step.cli).join("\n"),
      }),
    [open],
  );
}
