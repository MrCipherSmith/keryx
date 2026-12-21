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

- AC1: `resolveCompatReasoningPreset` is gone; the compat engine takes the replay mode of the request's own model from its profile (`reasoning.replay`), and an explicit `reasoning` config on a provider still wins as a whole. DeepSeek and MiniMax requests are byte-identical to before. [verify: exec `bun test src/harness/provider/compat src/commands/providers.test.ts`]
- AC2: Every `reasoning.replay` mode has a round-trip test on the compat engine or its native adapter: `none`, `reasoning-content`, `split`, `reasoning`, `reasoning-details`, `encrypted-item`. On the compat engine a replay item is sent back only to a model of the same provider and the same model id that produced it, except where the DeepSeek and MiniMax behaviour is wider; the native adapters keep sending their items to every model of their provider. [verify: exec `bun test src/harness/provider`]
- AC3: Curated rows give Kimi K3, GLM-5.4, Cerebras' documented models and OpenRouter their replay mode, and Kimi, OpenRouter and the Cerebras model whose page names it their cache key transport, each with its page and the date 2026-12-21; no row states what its page does not. [verify: exec `bun test src/harness/routing/model-capability-curated.test.ts`]
- AC4: When the profile names a `cache.keyTransport`, the compat engine sends the session cache key there (body field, header, or both), cut to 64 characters; without a transport or without a session key the request carries none. A gateway that rejects unknown fields still gets the key, because a transport is known only from its page, a probe or the operator. An explicit `requestParams` or provider header of the same name wins. [verify: exec `bun test src/harness/provider/compat`]
- AC5: The compat engine honours `quirks.maxTokensField` and `quirks.temperature: false`; with neither set the request is unchanged. [verify: exec `bun test src/harness/provider/compat`]
- AC6: The Anthropic, OpenAI, Codex and Gemini adapters take the effort level from the profile (`effectiveReasoningEffort`); an operator's `reasoning.levels` changes the level sent and what `reasoningEffortSent` reports. With no stored override the requests are byte-identical and the existing tests pass unchanged. [verify: exec `bun test src/harness/provider`]
- AC7: A provider that refuses a tool request whose earlier turn lacks its reasoning is known per model, not per host preset; restored sessions behave as before for DeepSeek and for every other provider. [verify: exec `bun test src/session/restored-history.test.ts src/harness/provider`]
- AC8: Output tokens of a compat provider that reports reasoning tokens outside `completion_tokens` (xAI) count them, so the cost estimate includes them; a provider that includes them is not counted twice. [verify: exec `bun test src/harness/provider/compat`]
- AC9: Static checks, the typecheck and the native command inventory pass. [verify: exec `bun run check:static && bunx tsc --noEmit && bun scripts/verify-native-coverage.ts --check`]
- AC10: The ADR's rollout table and consumer notes, the provider sources file and the CHANGELOG describe this step, including what is not verified against a live API. [verify: judged]
- AC11: One live tool loop on a compatible provider with a saved key shows the replayed reasoning accepted, or the journal says which provider could not be checked and why. [verify: judged]
