import { isOwnedControlCommand } from "../remote-control/owned-controls";
import type { Control, FrameOf } from "../remote-control/protocol";
import { CONFIG_LOWERED_COMMANDS } from "./commands/session-settings";
import type { SessionHostReceipt } from "./host-types";

type SessionCommand = FrameOf<"session-command">["payload"];
export type ReceiptErrorCode = FrameOf<"session-command-receipt">["payload"]["errorCode"];

/**
 * The CommandOutcome errorCode of a refusal, from its reason. The one mapping every refused receipt the host builds follows
 * (opReceipt for guard refusals, the lowered config commands for an applyConfig refusal), and the panel reads these codes:
 * `busy`, `policy-changed` (a stale version and a changed policy) or `forbidden` (everything else, candidate-unavailable included).
 */
export const refusalErrorCode = (reason: string): NonNullable<Control["CommandOutcome"]["errorCode"]> =>
  reason === "busy" ? "busy" : reason === "stale-version" || reason === "policy-changed" ? "policy-changed" : "forbidden";

const isConfigReceipt = (receipt: SessionHostReceipt): receipt is Control["ConfigReceipt"] => "configVersion" in receipt && "reason" in receipt;

/**
 * The receipt code of a host refusal, `recovery-required` unless the refusal proves nothing applied. Hub settles its session's
 * pending operation on any other code (events.ts knownNonApplication), so a code is given only where no effect can precede the refusal:
 * - a busy CommandOutcome (every busy refusal is a guard before the handler runs);
 * - every rejected ConfigReceipt: applyConfig decides stale-version, policy-changed, candidate-unavailable, busy and the queue limit
 *   before it touches the config, and a refused confirmation card is the denial itself;
 * - a rejected CommandOutcome of a lowered config command or of `confirmation`: built from applyConfig's receipt or from the guards of
 *   host.apply (authority, selection in progress, closed or sealed session, stale confirmation card, busy);
 * - any rejection answering a Deny: the card is dropped and the original operation is reported refused, nothing else is touched;
 * - an owned control's `forbidden`, authorized before its effect.
 * Every other rejection (a lifecycle refusal, a routing admission refused after the classifier ran, a handler's own refusal), a
 * `recovery-required` status and a receipt without a code keep the fence: their effect is not known.
 */
export function knownRefusal(command: SessionCommand, receipt: SessionHostReceipt): ReceiptErrorCode {
  if (receipt.status !== "rejected") return "recovery-required";
  if (isConfigReceipt(receipt)) {
    return receipt.reason === "busy" ? "session-busy" : receipt.reason === "stale-version" ? "stale-version" : receipt.reason === "confirmation-required" ? "confirmation-required"
      : receipt.reason === "candidate-unavailable" ? "invalid-arguments" : receipt.reason === "policy-changed" ? "scope-denied" : "recovery-required";
  }
  if (!("errorCode" in receipt) || receipt.errorCode === null) return "recovery-required";
  if (receipt.errorCode === "busy") return "session-busy";
  const refusedBeforeEffect = (command.kind === "invoke-command" && CONFIG_LOWERED_COMMANDS.has(command.body.commandName))
    || (command.kind === "confirm-command" && (receipt.commandName === "confirmation" || command.body.decision === "deny"));
  if (refusedBeforeEffect && receipt.errorCode === "policy-changed") return "stale-version";
  if ((refusedBeforeEffect || (command.kind === "invoke-command" && isOwnedControlCommand(command.body.commandName))) && receipt.errorCode === "forbidden") return "scope-denied";
  return "recovery-required";
}
