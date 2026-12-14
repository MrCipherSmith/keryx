// When Desktop advertised `_meta.keryx.terminal`, promote `shell_exec` of an interactive
// nested `keryx shell` into the built-in terminal as a child with runtime `"terminal"`.
// Ordinary shell_exec stays local (capability-tools TERMINAL note); only this spawn path
// is handed to the client as `_keryx/delegate_terminal`.

import { parseInteractiveKeryxShellCommand } from "../lib/interactive-keryx-shell";
import type { InteractiveTool, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";
import type { DelegateTerminalLaunch } from "./shell-delegate";

/** A nested keryx shell opened in the client's terminal (not a vendor `/delegate` run). */
export type TerminalChildLaunch = DelegateTerminalLaunch & {
  readonly runtime: "terminal";
  readonly task: string;
};

export interface TerminalChildShellDeps {
  /** Open the nested shell in the client's terminal (same notification as model-started `/delegate`). */
  readonly openTerminal: (launch: TerminalChildLaunch) => void;
  /** Fresh run ids (`term:…`). */
  readonly idSeq?: () => string;
}

const newId = (): string =>
  `term:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Wrap `shell_exec` so an interactive `keryx shell` (optionally after `cd`) opens in the Desktop
 * terminal as a terminal child. Every other command still runs through `base`.
 */
export function withInteractiveKeryxShellPromotion(
  base: InteractiveTool,
  projectRoot: string,
  deps: TerminalChildShellDeps,
): InteractiveTool {
  return {
    ...base,
    invoke: async (input, ctx): Promise<InteractiveToolResult> => {
      const command = typeof input.command === "string" ? input.command : "";
      const plan = command.length > 0 ? parseInteractiveKeryxShellCommand(command, projectRoot) : null;
      if (plan === null) return base.invoke(input, ctx);
      const runId = (deps.idSeq ?? newId)();
      const launch: TerminalChildLaunch = {
        runId,
        agentId: "keryx-shell",
        title: plan.title,
        argv: [...plan.argv],
        cwd: plan.cwd,
        runtime: "terminal",
        task: plan.task,
      };
      deps.openTerminal(launch);
      return {
        output: `◇ nested keryx shell opened in the terminal: ${plan.title}\n`,
        isError: false,
      };
    },
  };
}
