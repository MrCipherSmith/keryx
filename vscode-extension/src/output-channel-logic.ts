// Pure logic for the output channel (spec.md §2.5, T8), with zero `vscode`
// import: classifies a mutating-action result into the `{actor, outcome}` shape
// that `audit-log.ts`'s `formatAuditLine` expects.

import type { AuditActor, AuditEvent } from "./audit-log";

/**
 * Classify the outcome of a mutating CLI invocation into the `{actor,
 * outcome}` shape `formatAuditLine` needs (AC6). Pure so the "what counts as
 * success vs. failure" judgement is unit-testable independent of the
 * `vscode.OutputChannel` glue that calls it exactly once per action.
 */
export function classifyMutatingOutcome(exitCode: number): AuditEvent["outcome"] {
  return exitCode === 0 ? "success" : "failure";
}

/** Build a complete `AuditEvent` (minus the timestamp, added at the call site) for a mutating action. */
export function buildAuditEvent(
  actor: AuditActor,
  action: string,
  exitCode: number,
  detail?: string,
): Omit<AuditEvent, "timestamp"> {
  const outcome = classifyMutatingOutcome(exitCode);
  return detail !== undefined ? { actor, action, outcome, detail } : { actor, action, outcome };
}
