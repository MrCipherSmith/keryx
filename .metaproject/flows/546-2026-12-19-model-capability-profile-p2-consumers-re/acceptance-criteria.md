# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: The rewrite gate takes its ratio from the resolved profile through `rewriteGateReadRatio()` and applies 0.5 only when the value is unknown; no provider-id substring table remains in `rewrite-gate.ts`. [verify: exec `bun test src/session/working-memory.test.ts src/harness/routing/model-capability-curated.test.ts`]
- AC2: `estimateTaskCostUsd` takes price, cache read ratio and cache write ratio from the resolved profile, bills cache tokens at full price when a ratio is unknown, and returns no number when a price is unknown. [verify: exec `bun test src/harness/routing src/lib/provider-accounts.policy.test.ts`]
- AC3: The agent loop's window and compaction point come from the resolved profile: an operator `--context` wins over a live figure, a live figure wins over a curated or stored reported one, a stored or curated window is used when there is no live figure, and `context.compactAt` moves the boundary. [verify: exec `bun test src/commands/agent.context-guard.test.ts src/harness/routing`]
- AC4: A model whose window is unknown in every layer is never compacted and keeps the default prune thresholds; an unreadable profile store leaves the live figure and 0.85. [verify: exec `bun test src/commands/agent.context-guard.test.ts src/harness/routing`]
- AC5: The old price and discount constants are deleted. [verify: invariant `test -z "$(git grep -l -e OPENAI_CACHED_INPUT_DISCOUNT -e ANTHROPIC_CACHE_READ_MULTIPLIER -e ANTHROPIC_CACHE_WRITE_MULTIPLIER -- src)"`]
- AC6: Tests pin as literals that cost numbers and rewrite ratios are the same as before for OpenAI, Codex, Anthropic, Gemini and unlisted providers, and that a request for a model with an unknown window is unchanged. [verify: exec `bun test src/harness/routing src/commands/agent.context-guard.test.ts`]
- AC7: Curated rows exist for grok-4.7 (price, read ratio, window), DeepSeek flash and v4-pro (read ratio only) and Z.AI glm-5.3 (price, read ratio), each naming its source URL and the date 2026-12-19; no OpenAI, Anthropic or Gemini value changes. [verify: exec `bun test src/harness/routing`]
- AC8: `/status` shows the same window the agent loop uses. [verify: exec `bun test src/tui/session-info.test.ts src/harness/routing`]
- AC9: Lint and type checks pass. [verify: exec `bun run check:static`]
