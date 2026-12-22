/**
 * The one reading of a reviewer result's `status`. The schema names DONE, DONE_WITH_CONCERNS, NEEDS_CONTEXT and BLOCKED,
 * and models also write "COMPLETE" or "done with concerns" for the same thing. Read literally, such a reply was an
 * unrecognized status: the reviewer was listed as not run and a chunk pass lost its findings.
 */

const FINISHED_ALIASES: ReadonlySet<string> = new Set(["COMPLETE", "COMPLETED", "FINISHED"]);

/** Every status the review pipeline acts on. INCOMPLETE and RATE_LIMITED are not in the schema; replies carry them. */
export const KNOWN_REVIEWER_STATUSES: readonly string[] = ["DONE", "DONE_WITH_CONCERNS", "NEEDS_CONTEXT", "BLOCKED", "INCOMPLETE", "RATE_LIMITED"];

/** Upper case, words joined by `_`, and the finished aliases read as DONE. Anything else is returned as written, "" when absent. */
export function reviewerStatus(value: unknown): string {
  const status = String(value ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
  return FINISHED_ALIASES.has(status) ? "DONE" : status;
}
