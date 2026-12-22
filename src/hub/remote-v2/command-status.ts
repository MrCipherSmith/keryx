import type { FrameOf } from "../../remote-control/protocol";
import type { StoredCommand } from "./model";

/** The statuses of a delivered command that has ended: nothing more is expected of it, whatever its outcome. The one list; SQL reads it through ENDED_COMMANDS_SQL. */
const ENDED_COMMAND_STATUSES = ["applied", "not-applied", "rejected", "expired-unconfirmed"] as const;
const ended: ReadonlySet<string> = new Set(ENDED_COMMAND_STATUSES);
export const commandEnded = (status: StoredCommand["status"]): boolean => ended.has(status);
/** The same list as a SQL value list, for `NOT IN`. */
export const ENDED_COMMANDS_SQL = `(${ENDED_COMMAND_STATUSES.map((status) => `'${status}'`).join(",")})`;

export type ReceiptPayload = FrameOf<"command-receipt">["payload"] | FrameOf<"session-command-receipt">["payload"];
/**
 * Does this receipt say the command never applied, so its session fence settles now? `rejected` is a delivery refusal: the machine
 * refused before starting it (a delivery receipt means received/admitted/rejected, never started), so nothing applied whatever the
 * code. That includes recovery-required, e.g. a claim or resume a restarted machine cannot re-host before the operator's
 * release-resolved-run step: the human retries after that step instead of meeting session-busy. `not-applied` follows an attempted
 * application, and with recovery-required its effect is not known, so that fence stays.
 */
export function knownNonApplication(p: ReceiptPayload): boolean {
  return p.status === "rejected" || (p.status === "not-applied" && p.errorCode !== "recovery-required");
}
