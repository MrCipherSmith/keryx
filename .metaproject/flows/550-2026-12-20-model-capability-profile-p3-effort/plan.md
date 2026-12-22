# Plan

## Approach

1. **Vocabulary leaf.** New `src/lib/reasoning-effort.ts` holds `REASONING_EFFORT_LEVELS`, `ReasoningEffortLevel`, `isReasoningEffortLevel`. `src/commands/agent.ts` re-exports them (no caller changes). `model-capability.ts` and `model-capability-resolve.ts` import from the leaf; `CAPABILITY_EFFORT_LEVELS` becomes the leaf constant (the "pinned equal" test then checks identity).

2. **Precedence (owner decision 1), resolved in the loop.** `AgentDeps` gains `reasoningEffortSource?: "session" | "env" | "global" | "default"` (what `describeReasoningEffortSource` already computes). A pure function `resolveTurnReasoningEffort({ effort, source, profile })` returns the level a round requests: a `session` effort as is; otherwise the profile's `reasoning.defaultEffort` when a non-global layer holds one; otherwise the given effort. The three `buildRequestOptions` call sites use it with the profile `resolveSessionCapability` already returns for the round. Hosts that set the effort from `/reasoning` pass `source: "session"` (shell, TUI, ACP); every other host passes its described source or nothing (treated as not session). `describeReasoningEffortSource` and `/reasoning` with no argument gain a `model` tier.

3. **Compat wire.** `make-provider.ts` gives the compat grant a resolver `reasoningProfile(modelId)` (cached per model id) built on `loadModelCapabilityProfile(name, modelId, { baseUrl, dir: configDir })`. When `options.reasoning` is set and not `off`, the engine takes the profile's `reasoning.wire`; for kind `field` it writes `effectiveReasoningEffort(profile, requested)` at the dotted path (`reasoning_effort`, or `reasoning.effort` → nested object). Nothing is sent for any other kind, unknown wire, or unknown/empty levels. The custom provider's `reasoning.requestParams` is still merged after, so an explicit operator config wins.

4. **Curated rows** (official pages read 2026-12-20; URL and date in `mirrors`), all `reasoning.wire: { kind: "field", path: "reasoning_effort" }` unless noted:
   - DeepSeek `deepseek-flash`, `deepseek-v4-pro`: levels low/high/max; clamp minimal→low, medium→high, xhigh→high.
   - Z.AI (`zai`, `zai-coding`) `glm-5.4`, `glm-5.3`, `glm-5.3-flash*`: low/high/max; `glm-5.2`: minimal/low/medium/high/xhigh/max.
   - Moonshot `kimi-k3*`, `kimi-k3.1-pro*`: low/high/max.
   - Groq `*gpt-oss-20b`, `*gpt-oss-120b`: low/medium/high; `*muse-spark-open`: low/medium/high/xhigh.
   - Cerebras `gpt-oss-120b`: low/medium/high; `qwen-3.8-27b`: low/medium/high; `kimi-k3`: low/high/max; `kimi-k3.1-pro`: low/medium/high/max; `zai-glm-5.3-flash`: low/high/max; `gemma-4-31b`: low/medium/high; `inkling-2-small`: minimal/low/medium/high/xhigh/max.
   - MiniMax (any provider, host `api.minimax.io`) `MiniMax-M4*`, `MiniMax-M3.1-Flash`: low/medium/high/xhigh/max.
   - OpenRouter `*`: wire `{ kind: "field", path: "reasoning.effort" }` only; levels come from the vendor family, so an unknown family sends nothing.
   - None for grok (Chat Completions not documented) and github-copilot (no public docs).

5. **Reporting.** A pure `reasoningEffortSupport(profile, requested)` in `src/harness/routing` returns `{ kind: "sent", level, clampedFrom? }` or `{ kind: "not-sent", reason }`, aware of the API (native adapters always handle a level; `chat-completions` only a `field` wire). Shell and TUI `/reasoning <level>` print it for the current model; the stale "llm-providers.json … no effect" note goes. ACP's `/reasoning` reply uses the same helper.

6. **Docs.** ADR gains a "Rollout status" section (P0–P3 with PRs); the provider research file is committed under `docs/decisions/model-profiles/`; CHANGELOG line.

## Trade-offs and deferrals

- Native adapters keep their local clamps. Curated rows mirror them exactly, so the bytes are the same today; only an operator override of their `levels` would differ, and that writer is P5. Moving them is a pure refactor and goes with P4, which touches those adapters for replay.
- No curated `reasoning.defaultEffort`: it would add an explicit field to requests that send none today.
- grok gets no wire until P6 (Responses API), per the verified docs.

## State × event matrix

Not applicable — no UI state store changes: the work is request building, a pure precedence function and one line of `/reasoning` output.
