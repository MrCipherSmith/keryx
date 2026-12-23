// Sentences every reviewer prompt carries, whichever host builds it.

/**
 * A reviewer that reads one file per turn pays for its whole context again each time. The same sentence stands in
 * `review-orchestrator/SKILL.md`, "Prompt text", for prompts the orchestrator writes by hand.
 */
export const BATCH_LOOKUPS =
  "Send every read and search whose arguments you already know in one message: first your instructions, the input and the slices, then each group of lookups that do not depend on each other. Wait for a result only when the next call needs it.";
