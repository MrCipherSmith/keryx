// When Desktop advertised `_meta.keryx.terminal`, promote `shell_exec` of an interactive
// nested `keryx shell` into the built-in terminal as a child with runtime `"terminal"`.
// Ordinary shell_exec stays local (capability-tools TERMINAL note); only this spawn path
// is handed to the client as `_keryx/delegate_terminal`.
//
// The child's permission mode is the parent turn's: the session's mode, or ask when the turn
// began with a message from Telegram or the Hub (never the model's `--ask` /
// `--trust` / `--auto` on the command line, and never the project default alone).

import {
  applyInheritedShellPermissionMode,
  parseInteractiveKeryxShellCommand,
} from "../lib/interactive-keryx-shell";
import type { PermissionMode } from "../commands/permission-mode";
import type { InteractiveTool, InteractiveToolContext, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";
import type { DelegateTerminalLaunch } from "./shell-delegate";

/** A nested keryx shell opened in the client's terminal (not a vendor `/delegate` run). */
export type TerminalChildLaunch = DelegateTerminalLaunch & {
  readonly runtime: "terminal";
  readonly task: string;
};

export interface TerminalChildShellDeps {
  /** Open the nested shell in the client's terminal (same notification as model-started `/delegate`). */
  readonly openTerminal: (launch: TerminalChildLaunch) => void;
  /** The mode the nested shell opens in, read at promote time: the calling turn's, so a turn that must ask opens one that asks. */
  readonly permissionMode: (ctx: InteractiveToolContext | undefined) => PermissionMode;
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
      const mode = deps.permissionMode(ctx);
      const launch: TerminalChildLaunch = {
        runId,
        agentId: "keryx-shell",
        title: plan.title,
        argv: applyInheritedShellPermissionMode(plan.argv, mode),
        cwd: plan.cwd,
        runtime: "terminal",
        task: plan.task,
      };
      deps.openTerminal(launch);
      return {
        output: `◇ nested keryx shell opened in the terminal: ${plan.title} (mode ${mode})\n`,
        isError: false,
      };
    },
  };
}
