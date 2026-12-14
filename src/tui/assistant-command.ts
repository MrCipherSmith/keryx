// Flow 540: `/assistant [pending]`, the operator's view of the operator assistant from inside the shell.
//
// A plain-text command like `/notes`: it prints what `keryx assistant status` and `keryx assistant
// pending` print, built from the same view builders (src/assistant/display.ts), so the Shell, the CLI
// and the Desktop panel read the same state. It is read-only: starting, stopping, revoking and the
// Telegram setup stay in `keryx assistant`.

import { buildPendingView, buildStatusView, renderPendingText, renderStatusText } from "../assistant/display";

export const ASSISTANT_COMMAND = "/assistant";
export const ASSISTANT_SUMMARY = `The operator assistant: whether it runs, the sessions it sees, and the requests waiting for you: ${ASSISTANT_COMMAND} [pending]`;

function firstToken(line: string): string {
  return line.trim().split(/\s+/)[0] ?? "";
}

export function isAssistantCommand(line: string): boolean {
  return firstToken(line) === ASSISTANT_COMMAND;
}

/** The text to print for `/assistant`. Never throws. */
export async function runAssistantCommand(argText: string, dir?: string): Promise<string> {
  const word = argText.trim();
  try {
    if (word.length === 0 || word === "status") return renderStatusText(await buildStatusView(dir));
    if (word === "pending") return renderPendingText(buildPendingView(dir));
    return `${ASSISTANT_COMMAND}: unknown argument '${word}'. Usage: ${ASSISTANT_COMMAND} [pending]\n`;
  } catch (error) {
    return `${ASSISTANT_COMMAND}: ${error instanceof Error ? error.message : String(error)}\n`;
  }
}
