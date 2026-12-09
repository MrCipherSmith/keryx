// What started a turn of the full-screen shell, as a Hub that asks for it reads it (review LOGIC-W35-001; the Hub
// side is `src/hub/remote-v2/live-shells.ts`). Only a line a person typed at this terminal is `operator`: a Hub
// holds pushes back for a shell in use at its terminal, and a turn nobody started there must not do that.

import type { LiveShellTurnOrigin } from "../remote-control/live-shell-origin";

/** `runLine`'s view of a turn: why it runs, where its line came from, and whether the line is another agent's. */
export interface ShellTurnStart {
  readonly origin: "operator" | "task-notification" | "bus-message" | "agent-message";
  /** A Telegram line or a Hub message; nothing for the terminal. */
  readonly source: string | undefined;
  readonly agentShaped: boolean;
}

export function shellTurnOrigin(start: ShellTurnStart): LiveShellTurnOrigin {
  return start.origin === "operator" && start.source === undefined && !start.agentShaped ? "operator" : "automatic";
}
