# Flow 544 — hardcoded per-model / per-provider values inventory

Worktree: `.claude/worktrees/model-profile-p1-resolver-866298` (branch `feat-/model-profile-p1-resolver-866298`).
Read-only inventory. Line numbers are from the files as they stand in this worktree. Values are copied from the code; nothing here is inferred. Where the code does not say something, the entry says so.

Abbreviations: `A` = `src/harness/provider/anthropic/anthropic-provider.ts`, `G` = `src/harness/provider/gemini/gemini-provider.ts`, `O` = `src/harness/provider/openai/openai-provider.ts`, `C` = `src/harness/provider/compat/openai-compat-provider.ts`, `MP` = `src/harness/provider/make-provider.ts`, `PR` = `src/commands/providers.ts`, `REG` = `src/lib/provider-registry.ts`.

---

## 1. Anthropic `buildThinkingParams` (A)

### 1a. Model family (A:119–146)

| Item | file:line | Exported? | Value |
|---|---|---|---|
| `type AnthropicModelFamily` | A:120 | exported (type) | `"adaptive" \| "budget"` |
| `BUDGET_FAMILY_PATTERN` | A:131 | no | `/(^\|\D)4-5(\D\|$)/` |
| `OLD_GENERATION_PATTERN` | A:133 | no | `/claude-[23](\D\|$)/` |
| `NO_XHIGH_PATTERN` | A:135 | no | `/(^\|\D)4-6(\D\|$)/` |
| `anthropicModelFamily(modelId)` | A:141–147 | **exported** `anthropicModelFamily` | lowercases id; if `BUDGET_FAMILY_PATTERN` OR `OLD_GENERATION_PATTERN` matches → `"budget"`; otherwise → `"adaptive"` |

- Test order: budget patterns first (both OR'd), otherwise adaptive. Nothing matches → `"adaptive"`.
- The doc comment (A:122–129) names the models: budget = `-4-5` ids plus any `claude-2*`/`claude-3*` id; adaptive = everything else (Opus 5, Sonnet 5, Fable, Mythos, Opus 4.6/4.7/4.8, Sonnet 4.6, any unknown claude id).

### 1b. Effort → token table (A:155–167)

| Item | file:line | Exported? | Value |
|---|---|---|---|
| `BUDGET_TOKENS_BY_EFFORT` | A:155–161 | no | `low: 2048`, `medium: 4096`, `high: 8192`, `xhigh: 16000`, `max: 16000` |
| `DEFAULT_BUDGET_TOKENS` | A:167 | no | `= BUDGET_TOKENS_BY_EFFORT.medium` = `4096` |

The table is used for both families: on budget it is `budget_tokens`; on adaptive it is the room added to `max_tokens`. Effort not in the table → `DEFAULT_BUDGET_TOKENS` (4096).

### 1c. max_tokens constants (A:175–195)

| Item | file:line | Exported? | Value |
|---|---|---|---|
| `ADAPTIVE_ROOM_MIN_OUTPUT_TOKENS` | A:175 | no | `1024` |
| `ADAPTIVE_ROOM_CEILING_TOKENS` | A:185 | no | `8192 + 16000` (= `24192`) |
| `adaptiveMaxTokens(maxOutputTokens, room)` | A:192–195 | **exported** | if `maxOutputTokens <= 1024` → returns `maxOutputTokens`; else `Math.max(maxOutputTokens, Math.min(maxOutputTokens + room, 24192))` |

### 1d. Effort clamp (A:204–215)

| Item | file:line | Exported? | Value |
|---|---|---|---|
| `clampAnthropicEffort(effort)` | A:213–215 | no | `effort === "minimal" ? "low" : effort`. No other clamp. |

### 1e. `buildThinkingParams(modelId, effort, maxOutputTokens)` (A:225–261)

**Exported? No** (`function buildThinkingParams`, A:225). Return type `ThinkingRequestParams` (A:198–202, not exported): `{ thinking?, outputConfig?, maxTokens }`.

Order of checks and results:

1. `family = anthropicModelFamily(modelId)`.
2. If `effort === undefined || effort === "off"` (A:231):
   - adaptive → `maxTokens = adaptiveMaxTokens(maxOutputTokens, 4096)`; no `thinking`, no `outputConfig`.
   - budget → `maxTokens = maxOutputTokens` (unchanged); no `thinking`, no `outputConfig`.
3. `clampedEffort = clampAnthropicEffort(effort)` (A:237).
4. If `family === "adaptive"` (A:238–252):
   - `resolvedEffort = (clampedEffort === "xhigh" && NO_XHIGH_PATTERN.test(modelId.toLowerCase())) ? "high" : clampedEffort` (A:239–240).
   - returns `thinking: { type: "adaptive", display: "summarized" }` (A:245), `outputConfig: { effort: resolvedEffort }` (A:246), `maxTokens: adaptiveMaxTokens(maxOutputTokens, BUDGET_TOKENS_BY_EFFORT[resolvedEffort] ?? 4096)` (A:251).
5. Budget (A:254–259):
   - `budgetTokens = BUDGET_TOKENS_BY_EFFORT[clampedEffort] ?? 4096`.
   - returns `thinking: { type: "enabled", budget_tokens: budgetTokens }` (A:256), `maxTokens: budgetTokens + maxOutputTokens` (A:259). No ceiling on this branch.

Produced values by family:
- Budget + effort requested: `thinking.type "enabled"`, `budget_tokens` = table value, `max_tokens` = budget + requested output.
- Adaptive + effort requested: `thinking.type "adaptive"`, `display "summarized"`, `output_config.effort` = resolved effort (`xhigh` → `high` on 4-6 ids, else as given), `max_tokens` = `adaptiveMaxTokens(out, table[resolved] ?? 4096)`.
- Adaptive + off/absent: no thinking params, `max_tokens = adaptiveMaxTokens(out, 4096)`.
- Budget + off/absent: nothing added, `max_tokens = out`.

Quirks that follow from the code (verbatim behaviour, not a recommendation):
- `"none"` (not in the adaptor's list) is not `"off"`: budget family gets `budget_tokens 4096` and `max_tokens = 4096 + out`; adaptive family sends `output_config.effort: "none"` verbatim.
- `"xhigh"` on budget family → `budget_tokens 16000`. Only adaptive 4-6 ids get the `xhigh`→`high` step.

Wire placement (A:687–722): `POST ${baseUrl}/v1/messages`. Payload fields: `max_tokens: thinkingParams.maxTokens` (A:715); `...thinking` as `thinking` (A:719) only if defined; `...outputConfig` as `output_config` (A:720) only if defined. Headers: `x-api-key`, `content-type`, `anthropic-version` = `"2023-06-01"` (A:88, 688–692). No `anthropic-beta` header anywhere in the file.

**Model matching nothing:** cannot match nothing — no match yields `"adaptive"`.

Related constants: `DEFAULT_BASE_URL = "https://api.anthropic.com"` (A:86, not exported); `PROVIDER_ID = "anthropic"` (A:117); `DEFAULT_MODEL` `claude-3-5-sonnet-20241022` (A:92–95).

---

## 2. Gemini `buildThinkingConfig` and helpers (G)

| Item | file:line | Exported? | Value / behaviour |
|---|---|---|---|
| `THINKING_BUDGET_BY_EFFORT` | G:248 | no | `{ low: 1024, medium: 8192, high: 24576 }` |
| `GEMINI_EFFORT_CLAMP` | G:258–265 | no | `minimal→low`, `low→low`, `medium→medium`, `high→high`, `xhigh→high`, `max→high` |
| `clampGeminiEffort(effort)` | G:268–270 | no | `GEMINI_EFFORT_CLAMP[effort] ?? "medium"` |
| `usesThinkingLevel(modelId)` | G:278–280 | no | `/^gemini-3(\.\|-\|$)/i.test(modelId)` |
| `buildThinkingConfig(modelId, effort)` | G:290–304 | no | see below |

`buildThinkingConfig` order (G:290–304):
1. `effort === undefined || effort === "off"` → `undefined` (no `thinkingConfig` key at all).
2. `clampedEffort = clampGeminiEffort(effort)`.
3. If `usesThinkingLevel(modelId)`: `level = clampedEffort === "low" ? "low" : "high"` → returns `{ includeThoughts: true, thinkingLevel: level }` (G:299–300). So `medium` maps to `"high"`.
4. Else: `budget = THINKING_BUDGET_BY_EFFORT[clampedEffort] ?? THINKING_BUDGET_BY_EFFORT.medium` → returns `{ includeThoughts: true, thinkingBudget: budget }` (G:302–303).

Model families:
- `gemini-3*` (regex above, e.g. `gemini-3`, `gemini-3.x`, `gemini-3-…`): `thinkingLevel` control.
- Everything else, including an unrecognised id: `thinkingBudget` control (the doc comment at G:273–276 says "the `gemini-2.5*` family, and the generic fallback").

Wire (G:726–729): `buildThinkingConfig(request.modelId, request.options?.reasoning)`; the result is spread as `thinkingConfig` into the `generationConfig` object only when it is not undefined.

Quirk: `"none"` is not `"off"`, so it passes through the clamp and gets `medium` (`thinkingBudget 8192`, or `thinkingLevel "high"` on gemini-3).

Endpoint (G:694): `${baseUrl}/v1beta/models/${encodeURIComponent(modelId)}:streamGenerateContent?alt=sse`. `DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com"` (G:160, not exported). Base URL override is `grant.baseUrl ?? DEFAULT_BASE_URL` (G:668).

**Model matching nothing:** uses the `thinkingBudget` control (budget family).

---

## 3. OpenAI `clampOpenAiReasoningEffort` and wire path (O, and openai-codex)

### 3a. Clamp (O:141–143)

| Item | file:line | Exported? | Value |
|---|---|---|---|
| `clampOpenAiReasoningEffort(effort)` | O:141–143 | no | `effort === "xhigh" \|\| effort === "max" ? "high" : effort`. `minimal`, `low`, `medium`, `high` and any other string pass through unchanged. |

Call site (O:556–563):
- `requestedReasoningEffort = request.options?.reasoning`.
- `reasoningRequested = typeof x === "string" && x.length > 0 && x !== "off"`.
- `reasoningEffort = reasoningRequested ? clampOpenAiReasoningEffort(x) : x`.

No model-name test exists in `openai-provider.ts`. The comment at O:549–555 says the caller must not send `reasoning` to non-reasoning models (gpt-4.1/gpt-4o would 400); no code here enforces it.

### 3b. Wire field path (O:564–634, `payload`)

When `reasoningRequested` is true (O:608–634), the payload gets:
- `reasoning: { effort: reasoningEffort, summary: "auto" }` (O:616). So the effort is at `payload.reasoning.effort`.
- `include: ["reasoning.encrypted_content"]` (O:624).
- `store: false` (O:632).

Also when `reasoningRequested`, `temperature` is omitted even if configured (O:605–607).

Native (non-codex) branch, `codex === undefined`:
- `max_output_tokens: request.budget.maxOutputTokens` (O:587).

Codex branch (`codex !== undefined`), O:587:
- `store: false`, `tool_choice: "auto"`, `parallel_tool_calls: true`, `tools: []`. No `max_output_tokens` (O:578–586 explains the 400).

Endpoint (O:506–526):
- Native: `baseUrl = grant.baseUrl ?? DEFAULT_BASE_URL`; `DEFAULT_BASE_URL = "https://api.openai.com"` (O:97, not exported); URL `${baseUrl}/v1/responses` (O:526).
- Codex: `baseUrl = "https://chatgpt.com/backend-api/codex"` (O:507, literal); URL `${baseUrl}/responses` (O:526).

### 3c. openai-codex (`src/harness/provider/openai-codex/openai-codex-provider.ts`)

It wraps `OpenAiProvider` (O) with `codex: { accountId }` and `grant: { network: true, apiKey: grant.access }`. Codex-only headers (O:530–547): `ChatGPT-Account-ID` = account id; `originator: "keryx"`; `User-Agent: "keryx"`; `accept: "text/event-stream"`. Plus `session-id` and `thread-id` = `promptCacheKey.slice(0, 64)` when the key is non-empty (O:541–546).

**Model matching nothing:** no model test; any non-off effort goes on the wire.

---

## 4. `resolveCompatReasoningPreset` and the OpenAI-compatible provider list

### 4a. Reasoning presets (PR)

| Item | file:line | Exported? | Value |
|---|---|---|---|
| `MINIMAX_REASONING_PRESET_HOSTS` | PR:132 | no | `new Set(["api.minimax.io", "api.minimaxi.com"])` |
| `DEEPSEEK_REASONING_PRESET_HOSTS` | PR:135 | no | `new Set(["api.deepseek.com"])` |
| `resolveCompatReasoningPreset(explicit, baseUrl)` | PR:176–194 | **exported** | see below |

Order (PR:180–193):
1. `explicit !== undefined` → return `explicit` verbatim (PR:180).
2. `host = new URL(baseUrl).hostname`. If that throws → `undefined` (PR:181–186).
3. `host` in MiniMax set (exact match) → `{ format: "split", requestParams: { reasoning_split: true }, replay: "minimax" }` (PR:187–189).
4. `host` in DeepSeek set (exact match) → `{ format: "field", replay: "deepseek" }` (PR:190–192).
5. Else `undefined`.

Hostname matching is exact (`sub.api.minimax.io` and `api.deepseek.com.evil.com` do not match, per the unit tests). Path is ignored.

Where it is used: `MP:210–211` — `resolveCompatReasoningPreset(compat.reasoning, resolvedBaseUrl)`, where `resolvedBaseUrl` is after the env override. The result is put on the grant as `reasoning` (MP:240).

The built-in registry does not contain MiniMax (`grep minimax` in REG and PR finds only the preset). A MiniMax preset applies only to a custom provider whose base URL host is one of those two. The DeepSeek built-in (REG:134–140) does reach this preset.

Request params: MiniMax preset merges `reasoning_split: true` into the body (C:783–793, shallow merge of `grant.reasoning.requestParams` after the base fields). DeepSeek preset has no request params; it turns on replay (`replay: "deepseek"`).

### 4b. Provider list

`PR` re-exports from `src/lib/provider-registry.ts`. The list is `OPENAI_COMPAT_PROVIDERS` at **REG:113** (exported). All entries are "chat-completions" unless noted; all are always offered in the picker. `envKey` is the Bearer env var.

| # | name (provider id) | REG line | baseUrl | envKey | chatPath | models path | other |
|---|---|---|---|---|---|---|---|
| 1 | `openai` | 114 | `https://api.openai.com` | `OPENAI_API_KEY` | (default) | (default) | `models: [...OPENAI_MODELS]` |
| 2 | `openrouter` | 116 | `https://openrouter.ai/api` | `OPENROUTER_API_KEY` | (default) | (default) | `balancePath "/v1/key"`, `balanceKind "openrouter"` |
| 3 | `deepseek` | 134 | `https://api.deepseek.com` | `DEEPSEEK_API_KEY` | (default) | (default) | `streamUsage: true`, `balancePath "/user/balance"`, `balanceKind "deepseek"` |
| 4 | `zai` | 157 | `https://api.z.ai/api/paas/v4` | `ZAI_API_KEY` | `/chat/completions` | `/models` | |
| 5 | `zai-coding` | 178 | `https://api.z.ai/api/coding/paas/v4` | `ZAI_API_KEY` | `/chat/completions` | `/models` | |
| 6 | `cerebras` | 197 | `https://api.cerebras.ai` | `CEREBRAS_API_KEY` | (default) | (default) | |
| 7 | `groq` | 205 | `https://api.groq.com/openai` | `GROQ_API_KEY` | (default) | (default) | |
| 8 | `rapid-mlx` | 213 | `http://127.0.0.1:8010` | none (`requiresApiKey: false`) | (default) | (default) | `allowLoopback: true`, `platforms: ["darwin"]`, `models: []` |
| 9 | `moonshot` | 225 | `https://api.moonshot.ai` | `MOONSHOT_API_KEY` | (default) | (default) | |
| 10 | `grok` | 233 | `https://api.x.ai` | `XAI_API_KEY` | (default) | (default) | `streamUsage: true` |
| 11 | `github-copilot` | 242 | `https://api.githubcopilot.com` | `GITHUB_COPILOT_TOKEN` | `/chat/completions` | `/models` | |

Defaults: `DEFAULT_CHAT_PATH = "/v1/chat/completions"` (PR:105, exported) and `DEFAULT_MODELS_PATH = "/v1/models"` (PR:106, exported). The engine uses the literal `grant.chatPath ?? "/v1/chat/completions"` at C:694.

Custom providers come from `llm-providers.json` via `customCompatProviders` (PR:321). The custom-provider fields `reasoning`, `maxOutputTokens`, `temperature`, `timeoutMs` are read from the config record; their meaning is documented in the `OpenAiCompatProvider` interface in REG (starts line 9). No fixed values for them exist in code.

Per-provider endpoint override: env var `KERYX_<NAME>_BASE_URL` (`providerBaseUrlEnvKey`, PR:109–111; `resolveProviderBaseUrl`, PR:114–129). Also exported.

**Provider matching nothing:** `makeProvider` returns `FakeProvider` (MP:249). `providerByName` returns `undefined` for an unknown name (`PR:272`).

---

## 5. `cachedPriceRatio` (src/session/rewrite-gate.ts)

- **Exported?** Yes: `export function cachedPriceRatio(providerId: string | undefined): number` at `src/session/rewrite-gate.ts:46`.
- Logic (lines 47–51), in order, on `(providerId ?? "").toLowerCase()`:
  1. `includes("anthropic") || includes("claude")` → `0.1`
  2. `includes("openai") || includes("codex")` → `0.25`
  3. `includes("gemini") || includes("google")` → `0.25`
  4. otherwise → `0.5`
- Substring test on the provider **id**, not the provider type.
- Consumed by `src/session/working-memory.ts:205` (`cachedRatio: cachedPriceRatio(input.providerId)`). `decideRewrite` clamps the ratio to `[0.01, 1]` (rewrite-gate.ts:101).
- **Model matching nothing:** `0.5`.

**Conflict to note:** this table says openai/codex = 0.25 and gemini/google = 0.25. `turn-cost.ts` (item 6) says openai/openai-codex cached input = 0.5 of input, and gives gemini/unlisted providers 1.0.

---

## 6. Cache multipliers in the cost estimate (`src/harness/routing/turn-cost.ts`)

| Item | file:line | Exported? | Value |
|---|---|---|---|
| `OPENAI_CACHED_INPUT_DISCOUNT` | 12 | no | `0.5` |
| `ANTHROPIC_CACHE_READ_MULTIPLIER` | 21 | no | `0.1` |
| `ANTHROPIC_CACHE_WRITE_MULTIPLIER` | 22 | no | `1.25` |
| `estimateTaskCostUsd(profile, providerType, inputTokens, outputTokens, cacheReadTokens?, cacheWriteTokens?)` | 42–78 | **exported** | |
| `estimateTurnCostUsd({providerId, modelId, …})` | 86–103 | exported | resolves `providerType` via `providerTypeOf(providerId, userConfigDir)` |
| `readTurnCostProfile(providerId, modelId, userConfigDir?)` | 105–112 | exported | |

Multipliers by **provider type** (`providerType` argument, lines 56–67; defaults `cacheReadMultiplier = 1`, `cacheWriteMultiplier = 1`):

| provider type | cache read multiplier | cache write multiplier |
|---|---|---|
| `openai` | `0.5` (line 60) | `1` (default) |
| `openai-codex` | `0.5` (line 59–60) | `1` (default) |
| `anthropic` | `0.1` (line 65) | `1.25` (line 66) |
| any other | `1` | `1` |

Formula (lines 68–77):
- `cacheRead = min(cacheReadTokens, inputTokens)` if >0, else 0.
- `cacheWrite = min(cacheWriteTokens, inputTokens - cacheRead)` if >0, else 0.
- `fullPriceInputTokens = inputTokens - cacheRead - cacheWrite`.
- `inputCost = full/1e6*priceIn + cacheRead/1e6*priceIn*readMult + cacheWrite/1e6*priceIn*writeMult`.
- Returns `inputCost + outputTokens/1e6*priceOut`.
- Returns `undefined` if the profile is `undefined` or either price is `"unknown"`.

Note: the write count is subtracted from `inputTokens`, so for an "other" provider a write is billed at 1× (full price), not separately.

---

## 7. `ReasoningEffortLevel` and the env/config reads

| Item | file:line | Exported? | Value |
|---|---|---|---|
| `REASONING_EFFORT_LEVELS` | `src/commands/agent.ts:1413` | exported | `["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const` |
| `type ReasoningEffortLevel` | `src/commands/agent.ts:1416` | exported | `(typeof REASONING_EFFORT_LEVELS)[number]` |
| `isReasoningEffortLevel(value)` | agent.ts:1419–1421 | exported | case-sensitive membership test, no trim |
| `ENV_REASONING_EFFORT` | agent.ts:1424 | exported | `"KERYX_REASONING_EFFORT"` |
| `resolveReasoningEffort(options)` | agent.ts:1446–1470 | exported | precedence below |
| `type ReasoningEffortSource` | agent.ts:1473 | exported | `"session" \| "env" \| "global" \| "default"` |
| `describeReasoningEffortSource(options)` | agent.ts:1483– | exported | same precedence as the resolver, labelled |

Precedence in `resolveReasoningEffort` (agent.ts:1455–1469):
1. `sessionOverride` if valid (1456).
2. `env[ENV_REASONING_EFFORT]` (`KERYX_REASONING_EFFORT`), trimmed, if non-empty and valid (1459–1465). `env` defaults to `process.env` (1455).
3. `globalEffort` if valid (1466).
4. `"off"` (1469).

`ShellConfig.reasoningEffort`: `src/lib/shell-config.ts:91` (`reasoningEffort?: string;`, field of `export interface ShellConfig` at line 15). Not validated there.

Where read:
- `KERYX_REASONING_EFFORT` (process env): `agent.ts:1459` (in `resolveReasoningEffort`); also read in `describeReasoningEffortSource` (agent.ts ~1497).
- `ShellConfig.reasoningEffort` → `globalEffort` argument: `src/commands/shell.ts:3399` (`loadShellConfig(configDir).reasoningEffort`), `shell.ts:4635`, `shell.ts:5237`; `src/tui/settings-state.ts:112` (`saved.reasoningEffort`). Matches also in `src/commands/acp.ts` and `src/tui/tui-shell.ts` (line numbers not captured in this pass).
- Written: `src/commands/agent.ts` ~3417 `saveShellConfig({ reasoningEffort: effort }, configDir)`.

`AgentDeps.reasoningEffort` is `string` (agent.ts:699); the REASONING_EFFORT_LEVELS doc (agent.ts:1400–1412) says each adapter clamps what it cannot honour.

---

## 8. Context guard, compaction and prune thresholds; model-limits fields

### 8a. Context guard (`src/harness/provider/context-guard.ts`)

| Item | file:line | Exported? | Value / behaviour |
|---|---|---|---|
| `needsCompaction(estimate, window)` | 177–182 | exported | `window === undefined` → `false`; else `estimate >= 0.85 * window` (line 181). |
| `overflowTargetTokens(limits, contextWindow, estimate)` | 268–280 | exported | `limit = limits.limit ?? contextWindow` (273); undefined → `undefined`; `target = 0.7 * limit` (275); if `actual > estimate && estimate > 0` → `floor(target * estimate/actual)`; else `floor(target)`. |

So the compaction trigger share is **0.85** (line 181). The 0.7 is the overflow-retry target (line 275).

### 8b. Session compaction and prune defaults

- Compaction keep-count: `keepLastUserTurns ?? 3` at `src/session/compact.ts:273` and `:559` (`for (let keep = base.keepLastUserTurns ?? 3; …)` ). No window share in `compact.ts`; this is a turn count.
- Prune, `src/session/prune.ts`:
  - `PRUNE_PROTECT_TOOL_TOKENS = 40_000` (line 44, exported).
  - `PRUNE_MIN_SAVING_TOKENS = 20_000` (line 46, exported).
  - Used as fallbacks at 247 (`opts.protectTokens ?? PRUNE_PROTECT_TOOL_TOKENS`) and 445 (`opts.minSavingTokens ?? PRUNE_MIN_SAVING_TOKENS`).
- Prune, `src/session/rewrite-gate.ts`:
  - `PRUNE_PROTECT_MAX_TOKENS = 40_000` (13), `PRUNE_MIN_SAVING_MAX_TOKENS = 20_000` (15), `PRUNE_PROTECT_WINDOW_SHARE = 0.3` (17), `PRUNE_MIN_SAVING_WINDOW_SHARE = 0.15` (19). All exported.
  - `pruneThresholdsForWindow(contextWindow)` (31–39): window undefined, non-finite or `<= 0` → `{protectTokens: 40000, minSavingTokens: 20000}`; else `protect = min(40000, floor(window*0.3))`, `minSaving = min(20000, floor(window*0.15))`.
- `BOUNDARY_COST_FACTOR = 0.5` (rewrite-gate.ts:87), `DEFAULT_REMAINING_ROUNDS = 12` (130), `ROUNDS_PER_PLAN_STEP = 4` (132).

### 8c. `src/commands/model-limits.ts`: which fields it reads

| Item | file:line | Exported? | Value |
|---|---|---|---|
| `CONTEXT_WINDOW_KEYS` | 47–54 | no | `"context_length"`, `"context_window"`, `"contextWindow"`, `"max_model_len"`, `"max_input_tokens"`, `"maxInputTokens"` |
| `NESTED_LIMIT_KEYS` | 56 | no | `"architecture"`, `"top_provider"`, `"topProvider"`, `"meta"`, `"limits"`, `"capabilities"` |
| `extractContextWindow(entry)` | 75–93 | exported | checks `CONTEXT_WINDOW_KEYS` in order, then recurses into `NESTED_LIMIT_KEYS` in order. `max_tokens` is explicitly ignored (comment, line 73). |
| `extractOllamaContextWindow(body)` | 212–236+ | exported | `num_ctx` from `parameters` string (regex `/\bnum_ctx\s+(\d+)/`, line 218); else `model_info` key `context_length` or ending `.context_length` (229). |
| `DEFAULT_OLLAMA_BASE_URL` | 25 | no | `"http://localhost:11434"` |

**Max output:** model-limits reads **no** max-output field. The only mention is the comment at line 73. Its context-window reads come from `/models` entries and Ollama `/api/show` (`${resolved}/api/show`, line 332).

Default output cap used by the agent turn (not in model-limits): `DEFAULT_MAX_OUTPUT_TOKENS = 8192` at `src/commands/agent.ts:1340` (exported). Also at `src/wiki/enrich.ts:50`.

**Model matching nothing:** `extractContextWindow` → `undefined`; `needsCompaction` → `false` (line 178–179); `overflowTargetTokens` uses only the provider limit, then the configured window.

---

## 9. Wire API family per provider id

Factory: `makeProvider(name, _model, opts)` at `src/harness/provider/make-provider.ts:116–133`. Type comes from `providerTypeOf(name)` (MP:117). Dispatch:

| Provider type (`providerTypeOf`) | Construction | Wire family | Endpoint | Source |
|---|---|---|---|---|
| `openai-codex` | `OpenAiCodexProvider` (MP:119–131) | **responses** (Codex backend) | `https://chatgpt.com/backend-api/codex` + `/responses` | O:507, O:526 |
| `anthropic` (needs `ANTHROPIC_API_KEY`, else `FakeProvider`) | `AnthropicProvider` (MP:155–161) | **anthropic-messages** | `https://api.anthropic.com` + `/v1/messages` | A:86, A:687 |
| `openai` (needs `OPENAI_API_KEY`, else `FakeProvider`) | `OpenAiProvider` (MP:162–168) | **responses** | `https://api.openai.com` + `/v1/responses` | O:97, O:526 |
| `gemini` (`GEMINI_API_KEY` else `GOOGLE_API_KEY`, else `FakeProvider`) | `GeminiProvider` (MP:169–180) | **gemini** (`generateContent` / `streamGenerateContent?alt=sse`) | `https://generativelanguage.googleapis.com` + `/v1beta/models/{model}:streamGenerateContent?alt=sse` | G:160, G:694 |
| `ollama` | `OllamaProvider` (MP:181–186) — thin wrapper over `OpenAiCompatEngine` | **chat-completions** | `http://localhost:11434` + `/v1/chat/completions` (chatPath default, C:694) | ollama-provider.ts:48 (`DEFAULT_BASE_URL`), C:694 |
| any registry entry in `OPENAI_COMPAT_PROVIDERS` (REG:113) | `OpenAiCompatEngine` (MP:247) | **chat-completions** | `baseUrl` + `chatPath ?? "/v1/chat/completions"` (C:694) | REG entries; MP:198–247 |
| anything else (including `fake`) | `FakeProvider` (MP:249) | none (offline) | — | MP:249 |

Notes:
- The Ollama/compat identity is the constant `OLLAMA_COMPAT_IDENTITY` (MP:43–49, not exported): `defaultBaseUrl "http://localhost:11434"`, `providerRevision "ollama-2024-10-22"`, `providerId "ollama"`, `providerLabel "Ollama"`, `defaultModel llama3.1:latest`. Every registry provider reports `providerId "ollama"` (MP:53–66 doc, MP:65 code).
- `providerDescriptorId(name)` (MP:62–66, exported) maps: native names to themselves; registry names to `"ollama"`.
- `NATIVE_ADAPTER_NAMES` (MP:51, not exported): `openai-codex`, `anthropic`, `openai`, `gemini`, `ollama`.
- The wire family for `ollama` is chat-completions: `OllamaProvider` only passes its identity (`DEFAULT_BASE_URL` at ollama-provider.ts:48) to the compat engine, and the engine builds the URL with its default `/v1/chat/completions`. I did not search for Ollama's native `/api/chat` path, so this does not say that path is absent from the repo.

---

## 10. Prompt cache behaviour per adapter

| Adapter | Body `prompt_cache_key` | Session / thread headers | `cache_control` | Source |
|---|---|---|---|---|
| Anthropic (`anthropic-messages`) | not sent | none (headers only `x-api-key`, `content-type`, `anthropic-version`, A:688–692) | yes: `{ type: "ephemeral" }` (A:389) placed by `withCacheBreakpoints` (A:408–450) on: last tool (1), system (1), last cacheable block of the last 2 messages; `MAX_CACHE_BREAKPOINTS = 4` (A:388). Thinking and redacted_thinking blocks are not cacheable (A:392–398). | A:387–450, A:704 |
| OpenAI native (`/v1/responses`) | yes: `prompt_cache_key = promptCacheKey.slice(0, 64)` when non-empty (O:593–595) | none | none | O:588–595 |
| OpenAI Codex (`/responses`) | yes, same body key (O:593–595) | yes: `session-id` and `thread-id` headers = `promptCacheKey.slice(0, 64)` (O:541–546) | none | O:535–547 |
| Gemini | not sent (no `cachedContent` request field; `cachedContentTokenCount` is read from usage only, G:1027) | none | none | G:611, G:1027 |
| Compat engine (OpenAI-compatible, incl. Ollama and the registry) | not sent (no match for `prompt_cache_key`/`cache_control` in C) | none | none | C: usage reads only (C:1213–1222) |

The value of `promptCacheKey` itself is set by the caller (`NormalizedRequest.promptCacheKey`, `src/harness/provider/types.ts`, doc near line 416–420); the adapters never invent it.

---

## Could not find / open points

- The **MiniMax** preset has no built-in registry entry; it is only triggered by a custom provider whose URL host is `api.minimax.io` or `api.minimaxi.com`. (No built-in MiniMax entry exists in REG or PR.)
- **Max-output** field read by `model-limits.ts`: none. It reads context-window fields only.
- **Compaction "share"**: the only window-share compaction trigger is `needsCompaction` at 0.85 (context-guard.ts:181). `compact.ts` uses a turn count (default 3), not a share.
- **Compat engine and reasoning effort**: `openai-compat-provider.ts` does not read `request.options.reasoning` (no hits). Only the preset's `requestParams` reach its body (C:789–793).
- **Gemini** `x-goog-api-key` or similar header: not checked in this pass; the header block was not read.
- **Line numbers not captured**: `src/commands/acp.ts` and `src/tui/tui-shell.ts` `ShellConfig.reasoningEffort` reads; `agent.ts` `describeReasoningEffortSource` env read (≈ line 1497); the `promptCacheKey` type doc (`types.ts` ≈ 416–420, from a grep excerpt).
- **Rewrite-gate vs turn-cost cache numbers disagree**: openai cached ratio is 0.25 (rewrite-gate.ts:49) vs 0.5 (turn-cost.ts:12, 60). Gemini is 0.25 in rewrite-gate.ts:50 and 1 in turn-cost.ts (no entry). Anthropic is 0.1 in both. Matching differs too: substring on provider id (rewrite-gate) vs exact provider type (turn-cost).
