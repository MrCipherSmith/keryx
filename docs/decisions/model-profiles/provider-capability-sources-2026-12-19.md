# Provider capability sources (2026-12-19), input for ADR model-profiles P3/P4/P6

Collected from official docs. Key rows re-checked against the source pages by a second fetch; corrections from that check are marked VERIFIED or CORRECTED.

## Verified corrections first

- xAI `x-grok-conv-id` is documented as **gRPC metadata in the xAI SDK**, not as an HTTP header on Chat Completions or Responses. CORRECTED: do not ship it as an HTTP header without a live probe.
- xAI `prompt_cache_key`: documented on the **Responses API** (`client.responses.create`). Chat Completions acceptance: not documented. VERIFIED.
- xAI: "Chat Completions is deprecated." / "offered only as a legacy endpoint." (docs.grok.com best-practices). VERIFIED.
- xAI `reasoning_effort`: grok-4.7 / 4.6 accept low, medium, high (default), xhigh; grok-4.5 low/medium/high (xhigh → high); grok-4.3 none, low (default), medium; "none" elsewhere is a 400. Examples use Responses `reasoning: {effort}`; Chat Completions acceptance not stated. VERIFIED.
- xAI encrypted reasoning: Responses returns `encrypted_content`; pass it back unchanged; Chat Completions has no such field. VERIFIED.
- grok-4.7 price per 1M: $2.00 in / $0.50 cached / $6.00 out under 200k prompt tokens; $4.00 / $1.00 / $12.00 at or above 200k. Ratio 0.25. Context 500k. VERIFIED.
- DeepSeek per 1M input, hit vs miss: flash $0.003/$0.006 vs $0.15/$0.30 (off-peak/peak); v4-pro $0.022/$0.044 vs $0.66/$1.32. Ratio ≈0.02–0.03. VERIFIED (OpenRouter's 0.1 is wrong or outdated).
- Z.AI GLM-5.3: $1.4 in / $0.26 cached / $4.4 out (≈0.19). VERIFIED (cache page's "usually 50%" conflicts; pricing page wins).

## Corrections of 2026-12-21 (input for P4 and P6)

These replace what the sections around them say.

- xAI: the prompt caching page now documents the HTTP header `x-grok-conv-id` as working like `prompt_cache_key`, on both Chat Completions and Responses; the body field wins when both are sent. The "do not ship it as an HTTP header" note above is outdated. Neither changed the cached share in the P6 measurement, so keryx sends neither.
- xAI `reasoning_effort` on Chat Completions: still not documented. Measured on `grok-4.7`: an invalid value is a 400, and `low` thinks less than `high` (numbers in the ADR, "Why P6 was dropped").
- xAI usage: reasoning tokens are not part of `completion_tokens` (prompt 1724, completion 11, reasoning 89, total 1824).
- Moonshot (platform.kimi.ai/docs/guide/use-thinking-models, /docs/api/chat): K3 series sends back `reasoning_content`, takes `prompt_cache_key`, fixes the temperature at 1.0. `kimi-k2.7-code` also preserves thinking and takes the key; it has no row yet.
- Z.AI (docs.z.ai, thinking-mode guide and API reference): GLM-5.4 and later preserve `reasoning_content` by default. For earlier models on the Coding Plan endpoint the guide and the reference contradict each other, so they have no row.
- Cerebras (inference-docs.cerebras.ai, reasoning and prompt-caching): reasoning goes back in the `reasoning` field. The caching page names only `inkling-2-small` for `prompt_cache_key`; the API reference says all models. Only the named model has a row.
- OpenRouter (openrouter.ai/docs/guides/best-practices, reasoning-tokens and prompt-caching): `reasoning_details` goes back unchanged and in order; `session_id` (up to 256 characters) pins a session to one upstream provider.
- Groq documents neither a replay nor a cache key.

## Effort on Chat Completions, re-checked 2026-12-20 (input for P3)

Second pass, official pages read 2026-12-20. VERIFIED unless a cell says otherwise.

| Provider (keryx id) | Field on Chat Completions | Values per model, default | Unsupported value | Source |
|---|---|---|---|---|
| xAI (`grok`) | NOT documented for HTTP `/v1/chat/completions`; documented `reasoning.effort` on Responses (and `reasoning_effort` as its non-standard alias there) and in the xAI SDK | 4.7/4.6: low/medium/high(default)/xhigh; 4.5: low/medium/high(default), xhigh→high; 4.3: none/low(default)/medium | `none` → 400 except 4.3 | docs.grok.com/docs/guides/reasoning, docs.grok.com/docs/api-reference |
| DeepSeek (`deepseek`) | top-level `reasoning_effort` (+ `thinking.type`, which wins) | deepseek-flash, deepseek-v4-pro: none/low/high/max, default high; minimal→low, medium/xhigh→high accepted | not stated | api-docs.deepseek.com/api/create-chat-completion, /guides/thinking_mode |
| Z.AI (`zai`, `zai-coding`) | top-level `reasoning_effort` (+ `thinking.type`) | glm-5.4/5.3/5.3-flash: low/high/max, default max; glm-5.2: max/xhigh/high/medium/low/minimal/none (low/medium→high, xhigh→max, none/minimal skip thinking), default max; glm-5.1, glm-4.7: effort not stated | not stated | docs.z.ai/api-reference/llm/chat-completion, /guides/capabilities/thinking-mode |
| MiniMax (custom, host api.minimax.io) | top-level `reasoning_effort` (+ `thinking.type`) | M4, M4-Highspeed, M3.1-Flash: low/medium/high/xhigh/max, default max; M3: no depth tuning, `none` disables | not stated | platform.minimax.io/docs/guides/text-models-matrix (verbatim), /api-reference/text-chat-openai (partly summarised) |
| Moonshot (`moonshot`) | K3 series: top-level `reasoning_effort`; K2.6: `thinking` object only | kimi-k3, kimi-k3.1-pro(-highspeed): low/high/max, default max; kimi-k2-turbo-preview: not documented | not stated | platform.kimi.com/docs/api/chat, /docs/guide/use-thinking-models |
| Groq (`groq`) | top-level `reasoning_effort` | openai/gpt-oss-20b, openai/gpt-oss-120b: low/medium/high (default medium per API ref); qwen/qwen3.8-27b: none/default; meta-models/muse-spark-open: low/medium/high/xhigh, default xhigh | "rejected with a 400" | console.groq.com/docs/reasoning, /docs/api-reference#chat-create |
| Cerebras (`cerebras`) | top-level `reasoning_effort` | gpt-oss-120b: low/medium/high, default medium; qwen-3.8-27b: none/low/medium/high, default high; kimi-k3: low/high/max; kimi-k3.1-pro: low/medium/high/max; zai-glm-5.3-flash: low/high/max; gemma-4-31b: none/low/medium/high, default none; inkling-2-small: none…max, default high | not stated | inference-docs.cerebras.ai/capabilities/reasoning, /api-reference/chat-completions |
| OpenRouter (`openrouter`) | `reasoning: { effort }` (max/xhigh/high/medium/low/minimal/none); top-level `reasoning_effort` also accepted (no `max`) | per model via `/api/v1/models` `supported_efforts`; unsupported level mapped to nearest | non-reasoning model: not stated; mandatory-reasoning model rejects `none` | openrouter.ai/docs/use-cases/reasoning-tokens, /docs/api/reference/parameters |

## Per provider (first-pass research, unverified rows unless marked above)

| Provider | Effort field and values | Reasoning replay | Cache | Cached/uncached | Quirks |
|---|---|---|---|---|---|
| xAI grok-4.x | see verified | Responses encrypted items; none on Chat Completions | automatic; `prompt_cache_key` on Responses | 0.25 (4.7), 0.15 (4.5), 0.16 (4.3) | penalties 400 on Chat Completions; `stop` 400 on reasoning models |
| DeepSeek | `reasoning_effort` none/low/high/max, default high; `thinking.type` wins | required with tools (else 400) | automatic, no key | ≈0.02–0.03 | temperature/penalties ignored |
| Z.AI GLM | `reasoning_effort` max…none (GLM-5.2+); GLM-5.3/5.4 only low/high/max; `thinking.type` | return full `reasoning_content`; omission hurts cache | automatic, no key | ≈0.19 | `max_tokens` only |
| MiniMax | `reasoning_effort` low…max/none; `thinking.type` disabled/adaptive/enabled | pass back full message incl. `reasoning_content` | automatic prefix, no key | M4 0.0625, M3.1-Flash 0.10, M3 0.20 | `max_tokens` deprecated → `max_completion_tokens`; `reasoning_split` not on fetched pages |
| Moonshot K3 | `reasoning_effort` low/high/max (default max); k2.6 uses `thinking` | pass back full message incl. `reasoning_content` | automatic; `prompt_cache_key`; `prompt_cache_options.ttl` | not rendered | `max_tokens` deprecated; K3 temperature fixed 1.0 |
| Groq | `reasoning_effort` per model; `reasoning_format` | not documented | automatic, min 128–1024 tok | 0.5 | 400 on logprobs/logit_bias/name |
| Cerebras | `reasoning_effort` per model | resend full history | automatic 128-tok blocks; `prompt_cache_key` ≤1024 chars | 1.0 (no discount) | `max_completion_tokens` primary |
| OpenRouter | unified `reasoning.effort` or `reasoning.max_tokens`; top-level `reasoning_effort` accepted | pass back `reasoning` / `reasoning_details` | sticky via `session_id`/`x-session-id`, falls back to `prompt_cache_key` | upstream's | `max_tokens` budget shared with reasoning |
| GitHub Copilot | no public docs; unofficial: top-level `reasoning_effort` honoured | — | — | — | — |

Sources: docs.grok.com/docs/guides/reasoning, docs.grok.com/developers/model-capabilities/text/best-practices, docs.grok.com/docs/models, api-docs.deepseek.com (create-chat-completion, guides/thinking_mode, guides/kv_cache, quick_start/pricing), docs.z.ai (api-reference/llm/chat-completion, guides/capabilities/thinking-mode, guides/capabilities/cache, guides/overview/pricing), platform.minimax.io (api-reference/text-chat-openai, guides/text-generation, api-reference/text-prompt-caching, guides/pricing-paygo), platform.kimi.com (docs/api/chat, docs/api/models-overview, docs/guide/use-thinking-models), console.groq.com (docs/reasoning, docs/prompt-caching, docs/models, docs/openai), inference-docs.cerebras.ai (capabilities/reasoning, capabilities/prompt-caching, api-reference/chat-completions), openrouter.ai (docs/use-cases/reasoning-tokens, docs/api/reference/parameters, docs/guides/best-practices/prompt-caching).
