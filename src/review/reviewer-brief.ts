// Sentences shared by the prompts of reviewers that read the source themselves: the keryx shell wave
// (`dispatch-wave.ts`), the Desktop plan (`review-plan-desktop.ts`) and the native agents of `--hierarchical`
// (`native-adapter.ts`). Not covered: the external coordinator, which has no source tools, and
// `keryx review run --autonomous`, which writes its own prompts.

/**
 * A reviewer that reads one file per turn pays for its whole context again each time. The same sentence stands in
 * `review-orchestrator/SKILL.md`, "Prompt text", for prompts the orchestrator writes by hand.
 */
export const BATCH_LOOKUPS =
  "Send every read and search whose arguments you already know in one message: first any instructions, input and slices that are not already in this prompt, then each group of lookups that do not depend on each other. Wait for a result only when the next call needs it.";
