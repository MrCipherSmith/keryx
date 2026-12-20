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

- AC1: `REASONING_EFFORT_LEVELS`, `ReasoningEffortLevel` and `isReasoningEffortLevel` are defined in `src/lib/reasoning-effort.ts`; `src/commands/agent.ts` re-exports them, and no file under `src/harness/routing/` imports `commands/agent`. [verify: exec `bun test src/lib/reasoning-effort.test.ts src/harness/routing/model-capability-resolve.test.ts`]
- AC2: A round requests effort in the order of owner decision 1: a session `/reasoning` level, else the model's own `reasoning.defaultEffort` from its resolved profile (operator, measured, reported or curated layer), else `KERYX_REASONING_EFFORT`, else `ShellConfig.reasoningEffort`, else off; after a model switch the new model's default applies. [verify: exec `bun test src/harness/routing/reasoning-effort-turn.test.ts`]
- AC3: The compat engine writes the effort at the profile's `field` wire path (top-level `reasoning_effort` or nested `reasoning.effort`) with the level `effectiveReasoningEffort` returns; it sends no effort when the request asks for none or `off`, when the model's levels are unknown or empty, or when the wire is not `field`; a provider's explicit `reasoning.requestParams` still overrides it. [verify: exec `bun test src/harness/provider/compat/openai-compat-effort.test.ts`]
- AC4: Curated rows give DeepSeek, Z.AI, Moonshot K3, Groq, Cerebras and MiniMax (api.minimax.io) models a `reasoning_effort` wire with the levels their official pages state, each row naming the page and the date 2026-12-20; OpenRouter gets a `reasoning.effort` wire with levels from the vendor family; grok and github-copilot resolve to no wire. [verify: exec `bun test src/harness/routing/model-capability-curated.test.ts`]
- AC5: Requests stay byte-identical where nothing new applies: native adapters (Anthropic, OpenAI, Gemini, Ollama) and compat models with no declared wire; the existing provider request tests pass unchanged. [verify: exec `bun test src/harness/provider`]
- AC6: Each provider answers `reasoningEffortSent(modelId, level)` with the level its request carries and the clamp when it differs, or that nothing is sent and why (no levels, no wire this API can send, a `requestParams` override); the compat engine writes its payload from the same rule (`compatReasoningEffortOnWire`) and each native adapter from the clamp its request builder uses. [verify: exec `bun test src/harness/provider/compat/reasoning-effort-wire.test.ts src/harness/provider/reasoning-effort-sent.test.ts src/harness/provider/compat/openai-compat-effort.test.ts`]
- AC7: `/reasoning <level>` in the readline shell, the TUI and ACP reports what the current model gets, asking the provider the next turn streams through (`reasoningEffortSent`); `/reasoning` with no argument names the model-default tier when it is the one in effect; the "configured per-provider in llm-providers.json … no effect" note is removed. [verify: judged]
- AC8: The ADR has a "Rollout status" section listing P0–P3 with their PRs; the provider research file is committed under `docs/decisions/model-profiles/`; CHANGELOG has a line for this change. [verify: judged]
- AC9: Static checks and the native command inventory pass. [verify: exec `bun run check:static && bun scripts/verify-native-coverage.ts --check`]
- AC10: PR CI is green. [verify: judged]
