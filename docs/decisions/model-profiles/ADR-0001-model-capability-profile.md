# ADR-0001: One model capability profile drives every provider adapter

- **Status:** Accepted (2026-12-19; owner decisions recorded at the end)
- **Scope:** `src/harness/provider/**`, `src/commands/providers.ts`,
  `src/harness/routing/model-profile.ts`, `src/session/rewrite-gate.ts`,
  `src/harness/provider/context-guard.ts`, `src/commands/model-limits.ts`,
  `src/harness/routing/turn-cost.ts`, `src/session/commands/reasoning.ts`
- **Relates to:** flows 268 (reasoning effort), 327 (model profiles),
  354 / 387 (shell token economy, prompt cache)

## Context

Keryx talks to many providers, and how well a session runs depends on details
of each model: which API it uses, how it takes a reasoning effort, how its
prompt cache is keyed, how big its window is and what a cached token costs.
Today that knowledge is spread over a dozen hardcoded places. Every one of them
decides on its own, by provider id, hostname or substring, and none of them can
be changed without editing code.

| Concern | Where it lives today | Gap |
|---|---|---|
| Reasoning effort vocabulary and wire shape | A clamp per adapter: Anthropic families and budgets (`anthropic-provider.ts` `buildThinkingParams`), Gemini budgets (`gemini-provider.ts` `buildThinkingConfig`), OpenAI clamp (`openai-provider.ts:141`) | The OpenAI-compatible engine sends no effort at all (`openai-compat-provider.ts:748-795`). `/reasoning high` on grok, DeepSeek, Z.AI, MiniMax or Copilot is a silent no-op. |
| Effort setting | One global value (`ShellConfig.reasoningEffort`), env `KERYX_REASONING_EFFORT`, session `/reasoning` (`agent.ts:1446`) | No default per model. Switching from a model that wants `high` to one that wants `low` keeps the old value. |
| Reasoning replay | `resolveCompatReasoningPreset` by exact baseUrl host, MiniMax and DeepSeek only (`providers.ts:176`) | Any other reasoning model gets its reasoning dropped between rounds, so it thinks again from scratch and the request prefix no longer matches what the server cached. |
| Prompt cache routing | OpenAI / Codex adapters send `prompt_cache_key` and session headers; Anthropic sets `cache_control`; compat engine: nothing (an uncommitted `PromptCacheAffinity` slice from the 2026-12-19 session, not in this PR, adds headers for grok) | The routing is per provider, not per model, and lives in the adapter or the compat registry. |
| Cached price ratio | `cachedPriceRatio` by substring of the provider id (`rewrite-gate.ts:46`): 0.1 / 0.25 / 0.5 fallback | Every unknown provider is treated as 0.5, so prune and compaction rewrite its history more eagerly than on OpenAI. |
| Cache discount in cost | `estimateTaskCostUsd` (`turn-cost.ts:42`): `openai`, `openai-codex`, `anthropic` only | Cache hits on any other provider are billed at full input price, so a cache improvement is invisible in the footer. |
| Context window | Live `/models` or Ollama `/api/show` only (`model-limits.ts`); `model-profiles.json` holds a separate `contextLength` | Two sources that can disagree: `keryx routing profile set <p>/<m> --context` already stores an operator window; routing and subagent dispatch read it, the agent loop's compaction does not. With no live figure, `needsCompaction` never fires (`context-guard.ts:177`) and prune uses default thresholds. DeepSeek, Z.AI, MiniMax and Copilot rows are all `unknown`. |
| Wire quirks | `max_tokens` always (`openai-compat-provider.ts:762`); custom providers may add `reasoning.requestParams` | No way to say "this model wants `max_completion_tokens`" or "this gateway rejects unknown fields" for a built-in provider. |
| Operator overrides | `modelParams` per provider: temperature, maxOutputTokens, timeoutMs (`shell-config.ts:27`) | Per provider, not per model, and no effort, window, cache or API fields. |

A session on `grok/grok-4.7` (2026-12-19) showed what this costs. About 2.3 M
history tokens were sent over 31 rounds, against about 122 k of new content.
The request went through Chat Completions with no cache key, the reasoning of
30 rounds was never replayed, and the plan snapshot changed the system prompt
on every revision. xAI's own open-source agent client sends grok-4.x through
the Responses API with a cache key, session headers and encrypted reasoning
replay. None of this has been checked against `api.x.ai` live yet. The figures
are an upper bound computed from the transcript, not a cache measurement.

`model-profiles.json` (flow 327) already has the right shape for the fix. It is
keyed by `<provider>/<model>`, and each field carries where its value came from:
`reported | curated | guessed | operator | unknown`. Today it holds only tier,
price, context length and priority, and is read by routing and cost only.

## Decision

### 1. One resolved profile per model

Extend the model profile into a **capability profile**: every fact an adapter,
the context guard, the rewrite gate or the cost estimate needs about a model.
Each field keeps the existing `{ value, source }` shape, with one new source,
`measured`, for a value a probe confirmed on the wire.

```ts
interface ModelCapabilityProfile {
  api: Field<"chat-completions" | "responses" | "anthropic-messages" | "gemini" | "ollama">;
  context: {
    window: Field<number>;           // input window in tokens
    maxOutput: Field<number>;
    compactAt: Field<number>;        // share of window, default 0.85
  };
  reasoning: {
    levels: Field<ReasoningEffortLevel[]>;   // what this model accepts; [] = no effort control
    defaultEffort: Field<ReasoningEffortLevel>;
    wire: Field<                             // how a level reaches the request
      | { kind: "none" }
      | { kind: "field"; path: string }      // e.g. "reasoning_effort", "reasoning.effort"
      | { kind: "budget"; path: string; tokens: Record<string, number> }
      | { kind: "adaptive" }>;               // adapter-owned, e.g. Anthropic output_config
    replay: Field<"none" | "encrypted-item" | "reasoning-content" | "split">;
  };
  cache: {
    mode: Field<"auto-prefix" | "key" | "breakpoints" | "none">;
    keyTransport: Field<{ body?: string; headers?: string[] }>;  // where the session key goes
    readRatio: Field<number>;      // cached / uncached input price, (0, 1]
    writeRatio: Field<number>;     // cache write price multiple, Anthropic-style
  };
  price: { input: Field<number>; output: Field<number> };   // per million, as today
  quirks: Field<{
    maxTokensField?: "max_tokens" | "max_completion_tokens";
    temperature?: boolean;
    rejectsUnknownFields?: boolean;
  }>;
}
```

The adapter keeps owning *how* a wire shape is built (Anthropic's thinking
blocks, OpenAI's encrypted items). The profile owns *which* shape a model needs
and the numbers in it. A new model of a known shape needs only a profile.

### 2. Layered resolution, highest wins

1. **Session**: `/reasoning`, `/context` (new) for this session only.
2. **Operator**: a per-model entry the user writes through settings or
   the existing `keryx routing profile set <provider>/<model>` command,
   extended with the new fields (`setModelProfileField`, source `operator`).
3. **Measured**: a value a probe confirmed (section 5).
4. **Reported**: live `/models` fields, as `model-limits.ts` reads them today.
5. **Curated**: shipped in code for known providers and model families.
6. **Family default**: the nearest matching pattern (section 3).
7. **Unknown**: conservative behaviour, shown as `unknown`, never a guess
   presented as a fact.

`KERYX_REASONING_EFFORT` and the global `ShellConfig.reasoningEffort` become an
operator default for models that have no per-model value. They no longer
override a model's own default.

### 3. Families by pattern

Curated profiles are written against patterns, not single ids:
`grok/grok-4.*`, `anthropic/claude-opus-*`, `openai/gpt-*`, `*/deepseek-*`.
The most specific match wins, and an exact id beats a pattern. A new model in a
known family is optimised on day one. A model of an unknown family falls back
to the provider default and then to *unknown*.

Matching runs on the resolved model id, so a model reached through a
pass-through gateway (OpenRouter `x-ai/grok-4.7`) can inherit the family's
reasoning and quirks. Its cache and price fields still come from the gateway's
own entry, since the gateway, not the model vendor, bills them.

### 4. Every consumer reads the profile

| Consumer | Reads instead of its own table |
|---|---|
| `makeProvider` | `api` picks the adapter (grok-4.x may go to the Responses adapter with `baseUrl: api.x.ai`) |
| Compat engine | `reasoning.wire`, `reasoning.replay`, `cache.keyTransport`, `quirks` |
| OpenAI / Anthropic / Gemini adapters | `reasoning.levels` for clamping, instead of local constants |
| `context-guard`, `bounded-request`, prune thresholds | `context.window`, `context.compactAt` |
| `cachedPriceRatio`, rewrite gate | `cache.readRatio` |
| `estimateTaskCostUsd` | `price.*`, `cache.readRatio`, `cache.writeRatio` |
| `resolveCompatReasoningPreset` | folded into curated profiles for MiniMax and DeepSeek, then removed |

`PromptCacheAffinity` from the uncommitted grok slice becomes
`cache.keyTransport`. The other change in that slice, which keeps the plan
snapshot out of the system prompt, does not depend on profiles and should land
on its own.

### 5. Probe, so new models adapt without code

`keryx model probe <provider>/<model>` sends the same small, tool-free request
twice with the session key routed per profile. It records:

- `cache.mode` and whether `cached_tokens` grew on the second call;
- whether a reasoning effort field was accepted (no 400) and whether output
  reasoning tokens changed between `low` and `high`;
- whether the gateway rejected an unknown body field;
- the `context.window` if the response or `/models` reports one.

Results are stored with source `measured` and a timestamp. The probe spends
real tokens, so it only runs on an explicit command, never in the background.
`/status` suggests it when key fields of the selected model are `unknown`.

### 6. Visible, never silent

- `/status` and the desktop settings panel show the effective API, effort,
  window, compaction point and cache mode, each with its source
  (`curated`, `measured`, `operator`, `unknown`).
- `/reasoning <level>` on a model whose `levels` is empty, or does not contain
  the level, says so and shows what it clamped to, instead of reporting success.
- An unknown window says "compaction is off: window unknown, set it with …"
  once per session, instead of staying silent.

## Consequences

**Positive**
- A model of a known family is tuned on the day it appears. An unknown one
  can be tuned by the operator or a probe, without a release.
- One place to read and test what keryx believes about a model; the scattered
  tables and their substring matches disappear.
- Cost, prune and compaction decisions use the same numbers the adapter does.

**Negative**
- A wrong curated row now affects every consumer at once. Mitigation: each
  curated row carries a source note (doc URL or probe date), and tests pin the
  request bytes per family.
- A larger `model-profiles.json`, already 394 KB on a machine with OpenRouter
  connected. Curated rows stay in code and are merged at read time, as the
  existing seed is; only `reported`, `measured` and `operator` values persist.
- Migration touches every adapter. Each step must keep requests byte-identical
  for models whose profile resolves to today's behaviour.

## Alternatives considered

- **Keep per-adapter tables, add the missing fields one by one** (what the
  grok slice did). Cheapest per step, but each new provider repeats the work,
  and operators still cannot adapt a model without a release.
- **A separate grok client.** Fixes one provider and repeats the scatter.
- **Take capabilities from `/models` only.** Most providers do not report
  effort levels, cache mode or replay needs; this would leave them unknown.
- **One global effort and window, operator-set.** Simple, but wrong as soon
  as two models with different needs are used in one day.

## Rollout

Each step is its own flow and PR into `main`. Every step keeps requests
byte-identical for any model whose resolved profile matches current behaviour,
which the tests pin.

| Flow | Content | Done when |
|---|---|---|
| P0 | Land the plan-out-of-system-prefix change alone, from the uncommitted slice, with a full test run | Plan revisions no longer change the system prompt; full suite green |
| P1 | Profile schema, `measured` source, pattern matching, layered resolver; curated rows that reproduce today's tables exactly | Resolver unit tests; no consumer changed yet; snapshot of resolved profiles for every curated family |
| P2 | Consumers read the profile: `cachedPriceRatio`, `estimateTaskCostUsd`, context window, compaction point, prune thresholds. One window source | Old tables deleted; byte-identical requests; cost for grok/DeepSeek shows a cache discount only where a rate is curated or measured |
| P3 | Effort through the profile: compat engine sends effort per `reasoning.wire`; adapters clamp from `levels`; per-model default effort; `/reasoning` reports clamping | `/reasoning high` changes the wire on every compat provider that declares a wire, and is reported as unsupported elsewhere |
| P4 | Reasoning replay and cache routing through the profile; MiniMax / DeepSeek presets and `PromptCacheAffinity` folded in | Presets function removed; replay covered by tests for every `replay` mode |
| P5 | `keryx model probe` and the new fields on `keryx routing profile set`; `/status` and settings show values with sources | Probe against a fake server in tests; one live probe each on grok and one more compat provider, recorded in the flow journal |
| P6 | Grok-4.x on the Responses API, decided by the P5 probe | Live probe shows `cached_tokens` growing on the second request; a re-run of a long session shows the history cost drop, or the step is dropped with the numbers |

P0 and P1 are independent. P2 to P4 depend on P1. P6 depends on P5's
measurement and may be dropped.

## Rollout status

| Flow | Status |
|---|---|
| P0 | Merged: [#1656](https://github.com/MrCipherSmith/keryx/pull/1656) (`edc699665`) |
| P1 | Merged: [#1653](https://github.com/MrCipherSmith/keryx/pull/1653) (`d15ca33d3`) |
| P2 | Merged: [#1660](https://github.com/MrCipherSmith/keryx/pull/1660) (`95cc005d6`) |
| P2b (OpenAI model facts) | Merged: [#1661](https://github.com/MrCipherSmith/keryx/pull/1661) (`444f39543`) |
| P3 | Flow 550: [#1685](https://github.com/MrCipherSmith/keryx/pull/1685) |
| P4 | Merged, #1694 |
| P5 | Merged: [#1662](https://github.com/MrCipherSmith/keryx/pull/1662) (`792e97a96`) |
| P6 | Dropped with the numbers (2026-12-21), see below |

The sources behind the provider wire facts are in
[provider-capability-sources-2026-12-19.md](provider-capability-sources-2026-12-19.md).

P3 scope as built:

- Native adapters kept their own clamps; P4 moved them to the profile.
- No model has a curated `reasoning.defaultEffort`; a default comes only from the operator.

Flow 564 adds the quirk `thinkingBoundToPrefix`: Claude models that refuse a thinking
block when anything before it changed. A request to them leaves such blocks out
(`src/harness/provider/bound-thinking.ts`).

P4 scope as built:

- The compat engine takes the replay mode, the cache key transport and the wire quirks of the request's own model
  from its profile. `resolveCompatReasoningPreset` is gone. An explicit `reasoning` config on a custom provider
  still replaces the profile's replay as a whole.
- Two replay modes were added: `reasoning` (Cerebras) and `reasoning-details` (OpenRouter). Curated rows also give
  Kimi K3 and GLM-5.4 and later `reasoning-content`.
- A replay item names the provider and model that produced it, and goes back only to that model. DeepSeek still takes
  `reasoning_content` from any compat model, because it refuses a tool request without it (quirk `requiresToolReplay`).
- The native adapters still send their own signed or encrypted items to any model of the same provider. For Anthropic
  that is what its page asks for: keep sending the whole history, a block the new model cannot use is dropped without an
  error. For OpenAI and Gemini it is unchanged behaviour, not checked.
- The cache key goes to Moonshot K3 and Cerebras `inkling-2-small` as `prompt_cache_key`, and to OpenRouter as `session_id`.
- Anthropic, OpenAI, Codex and Gemini read levels and wire from the profile, so an operator's `reasoning.levels`
  reaches them. Requests of a model with no stored override are unchanged, byte for byte.
- xAI counts reasoning outside `completion_tokens`; output tokens now include it, so the cost estimate does too.
- `grok-4.7` has an effort wire on Chat Completions, from a measurement (below). `grok-4.6` and `grok-4.5` were not
  measured and have none; `keryx routing profile set` can give them one.

Checked live (2026-12-21): a four-round tool loop on OpenRouter (`openai/gpt-oss-20b`), DeepSeek and grok-4.7.
DeepSeek (`deepseek-flash`) also answered 200
to tool requests whose earlier rounds had no `reasoning_content` at all, although its page says it refuses them; keryx
still sends it. Not checked live: Moonshot, Z.AI, Cerebras and MiniMax (no key), and signed or encrypted `reasoning_details` through
OpenRouter (no credit left). Known limits: an OpenRouter model that streams only a `reasoning` string gets nothing
back, and history pruning keeps the reasoning of the newest three assistant messages only.

### Why P6 was dropped

Measured on `grok-4.7` with one scripted tool loop at effort `high`, every run with its own cache prefix. "Responses"
replays the encrypted reasoning items. Cost is computed from tokens at list price.

| Run | Chat Completions, as keryx sends it | Chat Completions with `prompt_cache_key` | Responses |
|---|---|---|---|
| 6 rounds, cached share of input, 3 runs | 72 / 72 / 68 % | 77 / 69 / 69 % | 70 / 77 / 73 % |
| 6 rounds, cost in dollars, 3 runs | 0.052 / 0.098 / 0.077 | 0.059 / 0.079 / 0.087 | 0.111 / 0.051 / 0.085 |
| 20 rounds, cached share of input, 1 run | 90.8 % | not run | 90.6 % |
| 20 rounds, cost in dollars, 1 run | 0.346 | not run | 0.402 |

The cache already works on Chat Completions without a key, and replaying the encrypted reasoning did not reduce it:
17 thousand reasoning tokens against 21 thousand over 20 rounds. Reasoning varies several-fold between equal runs, so
the cost differences are noise, not a loss. The history cost of the 2026-12-19 session came from the plan snapshot that
changed the system prompt, which P0 fixed.

Effort does not need the Responses API either: over 14 task pairs on Chat Completions, `low` thought less than `high`
in 12 (median 1210 against 1859 reasoning tokens); `xhigh` did not differ from `high`.

Revisit when xAI announces an end date for Chat Completions, which it calls deprecated, or when a needed feature exists
on Responses only.

## Owner decisions (2026-12-19)

1. **Effort default.** A model's own default effort wins. The global setting
   (`ShellConfig.reasoningEffort`, `KERYX_REASONING_EFFORT`) applies only to
   models with no default of their own. `/reasoning` in a session overrides
   both.
2. **Gateway models.** A model reached through OpenRouter inherits reasoning
   and quirks from its family profile. Cache and price come from the
   gateway's own entry, since the gateway bills them. No separate curated
   rows for OpenRouter families.
3. **Probe.** Runs only on an explicit command. `/status` suggests it when key
   fields of the selected model are `unknown`; it never runs on first
   selection or in the background.
4. **Operator overrides.** Stored in `model-profiles.json` with source
   `operator`, written by `keryx routing profile set` extended with the new
   fields. The shell config's per-provider `modelParams` is not extended.
