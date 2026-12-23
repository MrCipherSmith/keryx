import type { ModelTier } from "./model-tier";

/** The version-free model words Claude Code accepts, in a subagent file's `model:` and in the `Agent` tool's `model`. */
export type ClaudeModelAlias = "opus" | "sonnet" | "haiku";

/**
 * Tier -> Claude Code's own alias. Total over `ModelTier`. These are the host's
 * size-class words, not model ids: Claude Code resolves each to the newest model
 * of the class. Shared by the agent compiler (`src/agents/compile.ts`) and the
 * flow-task resolution (`./task-tier-model.ts`).
 */
export const CLAUDE_MODEL_ALIAS: Readonly<Record<ModelTier, ClaudeModelAlias>> = {
  deep: "opus",
  standard: "sonnet",
  light: "haiku",
};
