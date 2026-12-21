import { isOwnedControlCommand } from "../remote-control/owned-controls";
import type { Control, FrameOf } from "../remote-control/protocol";
import { readTranscriptFile } from "../lib/config-dir";
import { CONFIG_LOWERED_COMMANDS } from "./commands/session-settings";
import { hostStatePath } from "./host-state";
import type { SessionHostReceipt } from "./host-types";

type SessionCommand = FrameOf<"session-command">["payload"];
export type ReceiptErrorCode = FrameOf<"session-command-receipt">["payload"]["errorCode"];
/** The receipt code of a refusal that provably changed nothing: every code but `recovery-required`, which says the effect is unknown. */
export type RefusalCode = Exclude<NonNullable<ReceiptErrorCode>, "recovery-required">;
const REFUSAL_CODES: Record<RefusalCode, true> = { "session-busy": true, "session-closed": true, "controller-conflict": true, "controller-expired": true, "stale-version": true,
  "invalid-arguments": true, "stale-catalogue": true, "unknown-command": true, "confirmation-required": true, "workspace-conflict": true, "ad-hoc-forbidden": true, "command-expired": true,
  "scope-denied": true, "payload-conflict": true };
export const isRefusalCode = (value: unknown): value is RefusalCode => typeof value === "string" && Object.hasOwn(REFUSAL_CODES, value);

/**
 * Review r7: the code of a refusal, given by the place that refuses, where it is known that nothing happened. The control receipts are
 * closed protocol types (a TurnReceipt has no reason at all), so the code travels beside the receipt object, never inside it. The host
 * keeps it with the receipt it remembers, so a replayed refusal still carries it.
 */
const provenRefusals = new WeakMap<SessionHostReceipt, RefusalCode>();
export function refusedBeforeEffect<R extends SessionHostReceipt>(receipt: R, code: RefusalCode): R { provenRefusals.set(receipt, code); return receipt; }
export const provenRefusal = (receipt: SessionHostReceipt): RefusalCode | undefined => provenRefusals.get(receipt);
/** The code the host saved with its refusal of exactly this operation (host.ts `receipts`), read from its saved state after a crash. */
export function savedRefusal(state: unknown, operationId: string, payloadDigest: string): RefusalCode | undefined {
  const receipts = typeof state === "object" && state !== null && "receipts" in state && Array.isArray(state.receipts) ? state.receipts as unknown[] : [];
  for (const value of receipts) {
    if (typeof value !== "object" || value === null || !("id" in value) || value.id !== operationId || !("digest" in value) || value.digest !== payloadDigest) continue;
    const refused = "receipt" in value && typeof value.receipt === "object" && value.receipt !== null && "status" in value.receipt && value.receipt.status === "rejected";
    return refused && "refusal" in value && isRefusalCode(value.refusal) ? value.refusal : undefined;
  }
  return undefined;
}
/**
 * `savedRefusal` of the state file the session's host left below `controlDir`, read at the host's own path and through the bounded reader
 * the host itself uses. A file that is absent, unreadable, oversized, not a regular file or not JSON proves nothing.
 */
export function readSavedRefusal(controlDir: string | undefined, sessionId: string, operationId: string, payloadDigest: string): RefusalCode | undefined {
  const state = readTranscriptFile(hostStatePath(controlDir, sessionId)); if (!state.ok) return undefined;
  try { return savedRefusal(JSON.parse(state.text), operationId, payloadDigest); } catch { return undefined; }
}

/** The code of a guard's refusal, from the guard's reason. `policy-changed` is what a command's guard says of a moved pin. */
export const guardRefusalCode = (reason: Control["SessionOperationReceipt"]["reason"]): RefusalCode =>
  reason === "busy" ? "session-busy" : reason === "stale-version" || reason === "policy-changed" ? "stale-version" : reason === "workspace-conflict" ? "workspace-conflict" : "scope-denied";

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
 * pending operation on any other code (events.ts knownNonApplication), so a code is given only where no effect can precede the refusal.
 * The place that refused says so itself (refusedBeforeEffect): every guard of host.apply and of a queued admission, a handler never
 * reached, a refused read. Without its word, only what the receipt itself proves counts:
 * - a busy CommandOutcome (every busy refusal is a guard before the handler runs);
 * - every rejected ConfigReceipt: applyConfig decides stale-version, policy-changed, candidate-unavailable, busy and the queue limit
 *   before it touches the config, and a refused confirmation card is the denial itself;
 * - a rejected CommandOutcome of a lowered config command or of `confirmation`: built from applyConfig's receipt or from the guards of
 *   host.apply (authority, selection in progress, closed or sealed session, stale confirmation card, busy);
 * - any rejection answering a Deny: the card is dropped and the original operation is reported refused, nothing else is touched;
 * - an owned control's `forbidden`. Its refusal leaves nothing undetermined: a kill or a demote is refused before it acts, and a refused
 *   answer to an approval or a question has at most found, or left, its waiter resolved another way (`questions.answer` can cancel the
 *   question and then refuse). That resolution is recorded and handed to the running turn; the session record is unchanged.
 * Every other rejection (a lifecycle refusal, a routing admission refused after the classifier ran, a handler's own refusal), a
 * `recovery-required` status and a receipt without a code keep the fence: their effect is not known.
 */
export function knownRefusal(command: SessionCommand, receipt: SessionHostReceipt): ReceiptErrorCode {
  if (receipt.status !== "rejected") return "recovery-required";
  const proven = provenRefusal(receipt); if (proven !== undefined) return proven;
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
