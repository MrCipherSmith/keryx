// Client rules that the project session (`useAcpSession`) and the assistant chat (`useAssistantChat`) share (flow 542,
// review r1 F-060): one copy of what each hook used to hold on its own, so a change to one cannot leave the other behind.

import { RpcError } from "../acp/client";
import appPackage from "../../package.json";

/** What `initialize` tells keryx about this client: the app's own version, read from `package.json`. */
export const CLIENT_INFO = { name: "keryx-desktop", title: "Keryx", version: appPackage.version } as const;

/** keryx refused a prompt because the session already runs a turn. */
export function isBusyRefusal(e: unknown): boolean {
  return e instanceof RpcError && (e.data as { condition?: unknown } | undefined)?.condition === "session-busy";
}

/** The notice a finished turn's `stopReason` earns; null when the turn ended in the ordinary way. */
export function stopReasonNotice(stopReason: string | undefined): { level: "info" | "warn"; text: string } | null {
  switch (stopReason) {
    case "max_tokens":
      return { level: "warn", text: "Stopped: the model hit its token limit." };
    case "max_turn_requests":
      return { level: "warn", text: "Stopped: too many model requests in one turn." };
    case "refusal":
      return { level: "warn", text: "The model refused to continue." };
    case "cancelled":
      return { level: "info", text: "Stopped." };
    default:
      return null;
  }
}

/** The signs of keryx refusing `--profile` on its command line: exit code 2, or a usage message naming the flag. */
export function isProfileUsageExit(exit: { code: number | null; stderrTail: string }): boolean {
  return exit.code === 2 || /usage|unknown (value|option|profile)|unrecognized|invalid (value|profile)|--profile/i.test(exit.stderrTail);
}
