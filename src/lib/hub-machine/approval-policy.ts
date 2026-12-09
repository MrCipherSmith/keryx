import { liveShellLimits } from "../../remote-control/live-shell";
import { looksLikeSecret, redactSensitiveText } from "../../security/service";

/**
 * Whether Hub may answer an approval: the whole action is shown, unchanged, as plain text and the policy
 * allows a remote answer. Surface-specific conditions (a running turn, an open prompt) stay with the caller.
 * A carriage return is not plain text here, the same as for `canShowExactApproval` and the Hub's own check:
 * only LF and TAB are allowed whitespace, so a summary the machine calls answerable is one the Hub will offer.
 */
export function hubApprovalAnswerable(
  summary: string,
  flags: { alwaysAsk?: boolean | undefined; untrustedOrigin?: boolean | undefined } = {},
): boolean {
  return flags.alwaysAsk !== true && flags.untrustedOrigin !== true &&
    summary.trim().length > 0 && Buffer.byteLength(summary) <= liveShellLimits.approvalSummaryBytes &&
    !/[\p{Cc}\p{Cf}]/u.test(summary.replace(/[\n\t]/g, "")) &&
    !looksLikeSecret(summary) && redactSensitiveText(summary) === summary;
}

/**
 * Whether an ask is one of the two kinds Hub may answer: a patch shown as its whole text, or a shell
 * command shown as the exact command. The floors no remote answer may satisfy exclude it. One rule
 * for every surface that shares approvals; `hubApprovalAnswerable` then vets the summary itself.
 */
export function hubApprovalKindEligible(
  kind: "patch" | "shell",
  flags: {
    destructive?: boolean | undefined;
    credentials?: boolean | undefined;
    publishLease?: boolean | undefined;
    /** Shell only: a command of the human-confirmation floor. */
    humanConfirmation?: boolean | undefined;
    /** Shell only: the command starts an agent this session has not granted. */
    hcLaunch?: boolean | undefined;
    /** Shell only: a subagent's command in a linked project. */
    foreignRoot?: boolean | undefined;
  },
): boolean {
  if (flags.destructive === true || flags.credentials === true || flags.publishLease === true) return false;
  return kind === "patch" ||
    (flags.humanConfirmation !== true && flags.hcLaunch !== true && flags.foreignRoot !== true);
}
