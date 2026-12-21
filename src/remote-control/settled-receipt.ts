/**
 * The receipt of a command the operator settled on the machine without establishing its effect (bridge.ts settleCrashedCommand). It reads
 * `not-applied` with `recovery-required`, like the answer of a host that could not say what it did. The receipt id is what tells them
 * apart: it states that nothing is applying the command any more, so Hub may free the session's slot. The id is a free string of the closed
 * receipt type, so a Hub that does not know it keeps its fence, as it did before.
 */
export const settledUnknownReceiptId = (commandId: string): string => `settled-unknown:${commandId}`;
type AnsweredReceipt = { commandId: string; status: string; errorCode: string | null; receiptId?: string };
const isAnswer = (value: unknown): value is AnsweredReceipt => typeof value === "object" && value !== null && "commandId" in value && "status" in value && "errorCode" in value;
/** The machine answered, and its answer does not say whether the command took effect. */
export const undecidedReceipt = (receipt: unknown): boolean => isAnswer(receipt) && receipt.status === "not-applied" && receipt.errorCode === "recovery-required" && !settledUnknownReceipt(receipt);
export const settledUnknownReceipt = (receipt: AnsweredReceipt): boolean => receipt.status === "not-applied" && receipt.errorCode === "recovery-required" && receipt.receiptId === settledUnknownReceiptId(receipt.commandId);
