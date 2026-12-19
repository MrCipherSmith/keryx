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

- AC1: The resolver applies session over operator over measured over reported over curated over family default, reports a source on every field, picks the most specific pattern with an exact id beating a pattern, and returns unknown when nothing matches. [verify: exec `bun test src/harness/routing/model-capability-resolve.test.ts`]
- AC2: An OpenRouter `vendor/model` inherits reasoning and quirks from its family rows while cache, price, window and api come from the gateway entry. [verify: exec `bun test src/harness/routing/model-capability-resolve.test.ts`]
- AC3: Every curated value matches the behaviour of the code it mirrors (cachedPriceRatio, estimateTaskCostUsd, the Anthropic, Gemini and OpenAI request bodies, the replay presets, the compaction share). [verify: exec `bun test src/harness/routing/model-capability-curated.test.ts`]
- AC4: A snapshot pins the resolved profile of every curated family. [verify: exec `bun test src/harness/routing/model-capability-curated.test.ts`]
- AC5: Operator overrides persist in model-profiles.json through the locked writer, survive a live refresh, and curated values are not persisted as capabilities. [verify: exec `bun test src/harness/routing/model-capability-resolve.test.ts`]
- AC6: No consumer file (adapters, rewrite gate, context guard, turn cost, providers, model limits) is changed. [verify: invariant `git diff --quiet origin/main -- src/harness/provider src/session src/commands src/harness/routing/turn-cost.ts`]
- AC7: The full typecheck passes. [verify: exec `bun run typecheck`]
