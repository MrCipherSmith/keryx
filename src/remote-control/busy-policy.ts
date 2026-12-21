import type { CommandCatalogueEntry, CommandInvoke } from "./generated/types";

/**
 * The one busy-policy rule for a command invocation (review r5 root B): an invocation may wait for the idle boundary
 * (`queue-at-idle`) only when its catalogue entry says the command may wait. Asking for `reject` never needs the entry's leave.
 *
 * The Hub's invoke route and queue drain and the session host's command admission all decide it here. The Hub refuses at its
 * route what the host would refuse, so no machine of any release is sent a wait its entry forbids: an older machine queued such
 * a `reasoning`, `model` or routing command as a config item that no Hub delivery can admit.
 */
export function entryAdmitsBusyPolicy(entry: Pick<CommandCatalogueEntry, "busyPolicy">, busyPolicy: CommandInvoke["busyPolicy"]): boolean {
  return busyPolicy !== "queue-at-idle" || entry.busyPolicy === "queue-at-idle";
}
