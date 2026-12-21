// The reasoning-effort vocabulary, in a leaf module: the agent loop, the shells
// and the model capability profile all name these levels, and none of them may
// have to import the agent loop (or a command) to do it.

/**
 * Valid `AgentDeps.reasoningEffort` / `ShellConfig.reasoningEffort` values,
 * in ascending order. `"off"` means "not requested" — the same as the field
 * being absent (see `AgentDeps.reasoningEffort`'s doc comment). The
 * remaining six are the union of every adapter's OWN accepted vocabulary
 * (Anthropic: low/medium/high/xhigh/max; OpenAI Responses: minimal/low/
 * medium/high; Gemini: low/medium/high) — a caller may request any of them
 * against any provider, and the adapter that cannot honor a level clamps it
 * to the nearest one it supports (see each adapter's own clamp, e.g.
 * `anthropic-provider.ts`'s `buildThinkingParams`, `openai-provider.ts`'s
 * `clampOpenAiReasoningEffort`, `gemini-provider.ts`'s `buildThinkingConfig`)
 * rather than sending an unsupported string over the wire.
 */
export const REASONING_EFFORT_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** One of {@link REASONING_EFFORT_LEVELS}. */
export type ReasoningEffortLevel = (typeof REASONING_EFFORT_LEVELS)[number];

/** True when `value` is exactly one of {@link REASONING_EFFORT_LEVELS} (case-sensitive, no trimming). */
export function isReasoningEffortLevel(value: string): value is ReasoningEffortLevel {
  return (REASONING_EFFORT_LEVELS as readonly string[]).includes(value);
}
