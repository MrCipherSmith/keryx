// ADR-0001 (docs/decisions/model-profiles) flow P1 — curated capability rows.
//
// Two kinds of row. Most reproduce what keryx did before consumers read the
// profile: each names the code it mirrors (or the figure that code used), and
// `model-capability-curated.test.ts` checks them. `PUBLISHED_ROWS` hold facts
// from a provider's own page, each with the URL and the date it was checked.
// A fact neither kind holds stays `unknown`. Rows are merged at read time and
// never persisted.
//
// Window and price of the curated model lists are not here: they stay in
// `model-profile.ts`'s curated seed (`CURATED_SEED`), the profile's own
// columns. Only `PUBLISHED_ROWS` carry them, for models the seed does not list.
import { OPENAI_COMPAT_PROVIDERS } from "../../lib/provider-registry";
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";
import type { PartialCapabilities } from "./model-capability";

export interface CuratedCapabilityRow {
  /** Glob over the provider type (`*` = any run of characters). Case-sensitive unless `providerAnyCase`. */
  readonly provider: string;
  /** Set where the mirrored code lowercases the provider id before testing it. */
  readonly providerAnyCase?: boolean;
  /** Glob over the model id. A glob without `*` is an exact id and beats every pattern. */
  readonly model: string;
  /** Narrows `model` where the mirrored code tests the id with a regex a glob cannot express. */
  readonly modelTest?: RegExp;
  /** Exact hostname of the provider's base URL, where the mirrored code matches on the host. */
  readonly host?: string;
  readonly values: PartialCapabilities;
  /** The code this row mirrors, or the published page it states and the date that was checked. */
  readonly mirrors: string;
}

// --- Anthropic: what `anthropic-provider.ts` builds its `thinking` from ---------

/** No `minimal` level, so it goes up to `low`. */
const ANTHROPIC_CLAMP = { minimal: "low" } as const;
/** `thinking.budget_tokens` per level; the adapter's `ADAPTIVE_ROOM_TOKENS` holds the same numbers, so retune both together. */
const ANTHROPIC_BUDGET_TOKENS = { low: 2048, medium: 4096, high: 8192, xhigh: 16000, max: 16000 } as const;
/** The 4.5 generation and older: they take a token budget, not adaptive thinking. */
const ANTHROPIC_BUDGET_FAMILY = /(^|\D)4-5(\D|$)|claude-[23](\D|$)/i;
/** The 4.6 generation has no `xhigh`. */
const ANTHROPIC_NO_XHIGH = /(^|\D)4-6(\D|$)/i;
/** Claude 2, 3, 4, 4.x and the 5.0 models: no prefix check on their thinking blocks. */
const ANTHROPIC_UNBOUND_THINKING = /claude-[23](\D|$)|(^|\D)4-\d(\D|$)|[a-z]-[45](?!-\d{1,2}(\D|$))(\D|$)/i;

const ANTHROPIC_ROWS: readonly CuratedCapabilityRow[] = [
  {
    provider: "anthropic",
    model: "*",
    values: {
      api: "anthropic-messages",
      "reasoning.levels": ["low", "medium", "high", "xhigh", "max"],
      "reasoning.clamp": ANTHROPIC_CLAMP,
      // Adaptive is the default for any unrecognized claude id; the adapter owns
      // the `output_config.effort` shape and its `max_tokens` room.
      "reasoning.wire": { kind: "adaptive" },
      "reasoning.replay": "encrypted-item",
      "cache.mode": "breakpoints",
      "cache.readRatio": 0.1,
      "cache.writeRatio": 1.25,
      // The default for an id keryx does not know too: a new model is likelier to check than not,
      // and a wrong guess costs a few old thinking blocks, not the session.
      quirks: { thinkingBoundToPrefix: true },
    },
    mirrors:
      "anthropic-provider.ts buildThinkingParams (adaptive family), signed thinking replay and cache_control; billing cache ratios 0.1 read, 1.25 write",
  },
  // Before the 4-6 row: the adapter picks the family first, so a budget-family id never takes the 4-6 clamp.
  {
    provider: "anthropic",
    model: "*",
    modelTest: ANTHROPIC_BUDGET_FAMILY,
    values: {
      "reasoning.levels": ["low", "medium", "high", "xhigh", "max"],
      "reasoning.clamp": ANTHROPIC_CLAMP,
      "reasoning.wire": { kind: "budget", path: "thinking.budget_tokens", tokens: ANTHROPIC_BUDGET_TOKENS },
    },
    mirrors: "keryx's own token budgets per level for the 4.5 generation and older (flow 268)",
  },
  {
    provider: "anthropic",
    model: "*",
    modelTest: ANTHROPIC_NO_XHIGH,
    values: {
      "reasoning.levels": ["low", "medium", "high", "max"],
      "reasoning.clamp": { ...ANTHROPIC_CLAMP, xhigh: "high" },
    },
    mirrors: "Opus and Sonnet 4.6 take no xhigh (flow 268)",
  },
  {
    provider: "anthropic",
    model: "*",
    modelTest: ANTHROPIC_UNBOUND_THINKING,
    values: { quirks: { thinkingBoundToPrefix: false } },
    mirrors: "https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks names the models that check; these are not among them",
  },
];

// --- Gemini: what `gemini-provider.ts` builds its `thinkingConfig` from ---------

const GEMINI_ROWS: readonly CuratedCapabilityRow[] = [
  {
    provider: "gemini",
    model: "*",
    values: {
      api: "gemini",
      "reasoning.levels": ["low", "medium", "high"],
      "reasoning.clamp": { minimal: "low", xhigh: "high", max: "high" },
      "reasoning.wire": {
        kind: "budget",
        path: "generationConfig.thinkingConfig.thinkingBudget",
        tokens: { low: 1024, medium: 8192, high: 24576 },
      },
      "reasoning.replay": "encrypted-item",
    },
    mirrors: "keryx's own thinking budgets per level, and gemini-provider.ts thought-signature replay (flow 268)",
  },
  {
    provider: "gemini",
    model: "gemini-3*",
    modelTest: /^gemini-3(\.|-|$)/i,
    values: {
      "reasoning.levels": ["low", "high"],
      "reasoning.clamp": { minimal: "low", medium: "high", xhigh: "high", max: "high" },
      "reasoning.wire": { kind: "field", path: "generationConfig.thinkingConfig.thinkingLevel" },
    },
    mirrors: "Gemini 3 takes a thinkingLevel instead of a budget (flow 268)",
  },
];

// --- OpenAI and Codex (`openai-provider.ts`) ----------------------------------

const OPENAI_SHARED: PartialCapabilities = {
  api: "responses",
  "reasoning.levels": ["minimal", "low", "medium", "high"],
  "reasoning.clamp": { xhigh: "high", max: "high" },
  "reasoning.wire": { kind: "field", path: "reasoning.effort" },
  "reasoning.replay": "encrypted-item",
  "cache.mode": "key",
  "cache.readRatio": 0.5,
};

const OPENAI_ROWS: readonly CuratedCapabilityRow[] = [
  {
    provider: "openai",
    model: "*",
    values: { ...OPENAI_SHARED, "cache.keyTransport": { body: "prompt_cache_key" } },
    mirrors: "the Responses API levels keryx sends (flow 268) and openai-provider.ts prompt_cache_key; billing cache read ratio 0.5",
  },
  {
    provider: "openai-codex",
    model: "*",
    values: { ...OPENAI_SHARED, "cache.keyTransport": { body: "prompt_cache_key", headers: ["session-id", "thread-id"] } },
    mirrors: "openai-provider.ts Codex branch (session-id / thread-id headers); billing cache read ratio 0.5",
  },
];

// --- Rewrite gate (`session/rewrite-gate.ts`) ---------------------------------

// The ratio the gate assumes, by substring of the provider id; Anthropic comes
// first, so an id holding both takes its ratio. The gate's 0.5 fallback is not
// a row: an unknown provider stays `unknown` and the consumer applies it.
const REWRITE_RATIO_ROWS: readonly CuratedCapabilityRow[] = (
  [
    ["*anthropic*", 0.1],
    ["*claude*", 0.1],
    ["*openai*", 0.25],
    ["*codex*", 0.25],
    ["*gemini*", 0.25],
    ["*google*", 0.25],
  ] as const
).map(([provider, ratio]) => ({
  provider,
  providerAnyCase: true,
  model: "*",
  values: { "cache.rewriteReadRatio": ratio },
  mirrors: "the rewrite gate's assumed ratio for this provider-id substring",
}));

// --- OpenAI-compatible providers ----------------------------------------------

// What holds for every provider on the engine; the rows below add what a provider's
// page states about its effort, replay and cache key. `openai` is in the registry too but `makeProvider` builds it natively.
const COMPAT_API_ROWS: readonly CuratedCapabilityRow[] = OPENAI_COMPAT_PROVIDERS.filter((p) => p.name !== "openai").map((p) => ({
  provider: p.name,
  model: "*",
  values: { api: "chat-completions" },
  mirrors: "make-provider.ts: a registry provider is built on the Chat Completions engine",
}));

/**
 * Replay by exact base-URL host, so a custom provider on the same endpoint is covered.
 * DeepSeek answers HTTP 400 to a request with tools whose earlier turns lack their
 * `reasoning_content`, by its page; the built-in `deepseek` relies on this row while it runs on its own host.
 */
const REPLAY_HOST_ROWS: readonly CuratedCapabilityRow[] = [
  ...["api.minimax.io", "api.minimaxi.com"].map(
    (host): CuratedCapabilityRow => ({
      provider: "*",
      model: "*",
      host,
      values: { "reasoning.replay": "split" },
      mirrors: "live run against MiniMax-M3 with reasoning_split (2026-09-17, flow 268)",
    }),
  ),
  {
    provider: "*",
    model: "*",
    host: "api.deepseek.com",
    values: { "reasoning.replay": "reasoning-content", quirks: { requiresToolReplay: true } },
    mirrors: "https://api-docs.deepseek.com/guides/thinking_mode (checked 2026-12-21)",
  },
];

// --- Published facts ----------------------------------------------------------

// No `cache.rewriteReadRatio` on a row whose provider has no assumed ratio: the
// rewrite gate then uses the billing ratio. An Anthropic row sets both, or the
// generic `*anthropic*` rewrite row would still answer for its model.

/**
 * Anthropic models whose cache read is billed below the family's 0.1: $0.20 on
 * $4 input (Opus 5.5) and $0.10 on $2 (Sonnet 5.5) per million tokens, checked
 * 2026-12-20. Their 5-minute cache write is the family's 1.25. Window and price
 * are in `CURATED_SEED`.
 */
const ANTHROPIC_PUBLISHED_ROWS: readonly CuratedCapabilityRow[] = (
  [
    ["claude-opus-5-5", "https://platform.claude.com/docs/en/models/opus-5-5/overview"],
    ["claude-sonnet-5-5", "https://platform.claude.com/docs/en/models/sonnet-5-5/overview"],
  ] as const
).map(([model, url]) => ({
  provider: "anthropic",
  model,
  values: { "cache.readRatio": 0.05, "cache.rewriteReadRatio": 0.05 },
  mirrors: `${url} (checked 2026-12-20)`,
}));

/**
 * DeepSeek, https://api-docs.deepseek.com/quick_start/pricing, checked
 * 2026-12-19. Cached over uncached input price, per million tokens. Ratio only,
 * no price: peak hours double both prices and leave the ratio unchanged.
 * `deepseek-v4-flash` is a still-accepted legacy id, billed as flash.
 */
const DEEPSEEK_ROWS: readonly CuratedCapabilityRow[] = (
  [
    ["deepseek-flash", 0.003 / 0.15],
    ["deepseek-v4-flash", 0.003 / 0.15],
    ["deepseek-v4-pro", 0.022 / 0.66],
  ] as const
).map(([model, readRatio]) => ({
  provider: "deepseek",
  model,
  values: { "cache.readRatio": readRatio },
  mirrors: "https://api-docs.deepseek.com/quick_start/pricing (checked 2026-12-19)",
}));

/**
 * OpenAI API models: cached input over uncached input price, checked 2026-12-20
 * on https://developers.openai.com/api/docs/pricing.md. Cache writes (30-minute
 * lifetime) cost 1.25x the input price. Window and price are in `CURATED_SEED`.
 * `openai` only: `openai-codex` is a subscription.
 */
const OPENAI_PUBLISHED_ROWS: readonly CuratedCapabilityRow[] = (
  [
    ["gpt-6.3-astra", 0.05],
    ["gpt-6.2-sol", 0.05],
    ["gpt-6.1-sol", 0.05],
    ["gpt-6.1-terra", 0.05],
    ["gpt-6-luna", 0.1],
    ["gpt-5.6", 0.1],
    ["gpt-5.6-terra", 0.1],
    ["gpt-5.6-luna", 0.1],
  ] as const
).map(([model, ratio]) => ({
  provider: "openai",
  model,
  values: { "cache.readRatio": ratio, "cache.rewriteReadRatio": ratio, "cache.writeRatio": 1.25 },
  mirrors: "https://developers.openai.com/api/docs/pricing.md (checked 2026-12-20)",
}));

// --- Effort on Chat Completions (flow 550) -------------------------------------

// Each provider's own page, read 2026-12-20, states which levels a model takes
// as a top-level `reasoning_effort`. A level a page does not state is not listed;
// the engine then sends nothing for it. No `reasoning.defaultEffort`: a model's
// own default stays with the provider, so a request without an effort is
// unchanged. No row for github-copilot (no public docs).
const EFFORT_FIELD = { kind: "field", path: "reasoning_effort" } as const;

interface EffortRowSpec {
  readonly providers: readonly string[];
  readonly models: readonly string[];
  readonly levels: readonly ReasoningEffortLevel[];
  readonly clamp?: Readonly<Partial<Record<ReasoningEffortLevel, ReasoningEffortLevel>>>;
  readonly host?: string;
  readonly page: string;
  /** When and how the row was checked. Default: the page, read 2026-12-20. */
  readonly checked?: string;
}

const EFFORT_ROW_SPECS: readonly EffortRowSpec[] = [
  {
    providers: ["deepseek"],
    models: ["deepseek-flash", "deepseek-v4-pro"],
    levels: ["low", "high", "max"],
    // The page accepts minimal as low, medium and xhigh as high.
    clamp: { minimal: "low", medium: "high", xhigh: "high" },
    page: "https://api-docs.deepseek.com/api/create-chat-completion",
  },
  {
    providers: ["zai", "zai-coding"],
    models: ["glm-5.4", "glm-5.3", "glm-5.3-flash*"],
    levels: ["low", "high", "max"],
    page: "https://docs.z.ai/api-reference/llm/chat-completion",
  },
  {
    providers: ["zai", "zai-coding"],
    models: ["glm-5.2"],
    levels: ["minimal", "low", "medium", "high", "xhigh", "max"],
    page: "https://docs.z.ai/api-reference/llm/chat-completion",
  },
  {
    providers: ["moonshot"],
    models: ["kimi-k3*", "kimi-k3.1-pro*"],
    levels: ["low", "high", "max"],
    page: "https://platform.kimi.com/docs/api/chat",
  },
  {
    providers: ["groq"],
    models: ["*gpt-oss-20b", "*gpt-oss-120b"],
    levels: ["low", "medium", "high"],
    page: "https://console.groq.com/docs/reasoning",
  },
  {
    providers: ["groq"],
    models: ["*muse-spark-open"],
    levels: ["low", "medium", "high", "xhigh"],
    page: "https://console.groq.com/docs/reasoning",
  },
  {
    providers: ["cerebras"],
    models: ["gpt-oss-120b", "qwen-3.8-27b", "gemma-4-31b"],
    levels: ["low", "medium", "high"],
    page: "https://inference-docs.cerebras.ai/api-reference/chat-completions",
  },
  {
    providers: ["cerebras"],
    models: ["kimi-k3", "zai-glm-5.3-flash"],
    levels: ["low", "high", "max"],
    page: "https://inference-docs.cerebras.ai/api-reference/chat-completions",
  },
  {
    providers: ["cerebras"],
    models: ["kimi-k3.1-pro"],
    levels: ["low", "medium", "high", "max"],
    page: "https://inference-docs.cerebras.ai/api-reference/chat-completions",
  },
  {
    providers: ["cerebras"],
    models: ["inkling-2-small"],
    levels: ["minimal", "low", "medium", "high", "xhigh", "max"],
    page: "https://inference-docs.cerebras.ai/api-reference/chat-completions",
  },
  {
    // Any provider: the host is what names MiniMax, so a custom provider on its endpoint is covered.
    providers: ["*"],
    models: ["MiniMax-M4*", "MiniMax-M3.1-Flash"],
    levels: ["low", "medium", "high", "xhigh", "max"],
    host: "api.minimax.io",
    page: "https://platform.minimax.io/docs/guides/text-models-matrix",
  },
  {
    // The page gives the levels, for the Responses API. On Chat Completions the field is not documented but
    // is honoured: over 14 task pairs, `low` thought less than `high` in 12 (median 1210 against 1859 tokens),
    // while `xhigh` did not differ from `high`. Only this model was measured, so grok-4.6 and 4.5 have no row.
    providers: ["grok"],
    models: ["grok-4.7"],
    levels: ["low", "medium", "high", "xhigh"],
    page: "https://docs.grok.com/docs/guides/reasoning",
    checked: "2026-12-21, and measured on Chat Completions",
  },
];

const EFFORT_ROWS: readonly CuratedCapabilityRow[] = EFFORT_ROW_SPECS.flatMap((spec) =>
  spec.providers.flatMap((provider) =>
    spec.models.map(
      (model): CuratedCapabilityRow => ({
        provider,
        model,
        ...(spec.host === undefined ? {} : { host: spec.host }),
        values: {
          "reasoning.levels": spec.levels,
          ...(spec.clamp === undefined ? {} : { "reasoning.clamp": spec.clamp }),
          "reasoning.wire": EFFORT_FIELD,
        },
        mirrors: `${spec.page} (checked ${spec.checked ?? "2026-12-20"})`,
      }),
    ),
  ),
);

/**
 * OpenRouter takes `reasoning: { effort }` (its page also accepts a top-level
 * `reasoning_effort`, without `max`). Wire only: the levels come from the vendor
 * family, so a model of an unknown family has a wire but no levels and nothing is
 * sent. This own row wins over the vendor family's wire, which is native to the
 * vendor's own API and cannot be sent through the gateway as is.
 */
const OPENROUTER_EFFORT_ROW: CuratedCapabilityRow = {
  provider: "openrouter",
  model: "*",
  values: { "reasoning.wire": { kind: "field", path: "reasoning.effort" } },
  mirrors: "https://openrouter.ai/docs/use-cases/reasoning-tokens (checked 2026-12-20)",
};

// --- Reasoning replay and cache key on Chat Completions (flow 563) ---------------

const publishedRow = (provider: string, model: string, values: PartialCapabilities, ...pages: readonly string[]): CuratedCapabilityRow => ({
  provider,
  model,
  values,
  mirrors: `${pages.join(", ")} (checked 2026-12-21)`,
});

const CEREBRAS_REASONING_PAGE = "https://inference-docs.cerebras.ai/capabilities/reasoning";

// Each provider's own page says the client sends the reasoning back, and in which
// field. No row for Groq (its pages document neither a replay nor a key) or grok. No
// Z.AI row for a model before GLM-5.4 on the Coding Plan endpoint: the thinking-mode
// guide says thinking is preserved there by default, the API reference says it is not.
const REPLAY_AND_KEY_ROWS: readonly CuratedCapabilityRow[] = [
  // The K3 series fixes its temperature at 1.0; the guide says not to pass one.
  publishedRow(
    "moonshot",
    "kimi-k3*",
    { "reasoning.replay": "reasoning-content", "cache.keyTransport": { body: "prompt_cache_key" }, quirks: { temperature: false } },
    "https://platform.kimi.ai/docs/guide/use-thinking-models",
    "https://platform.kimi.ai/docs/api/chat",
  ),
  // `clear_thinking` defaults to false "for GLM-5.4 and later": 5.4 and up, then any later major version.
  ...["zai", "zai-coding"].map(
    (provider): CuratedCapabilityRow => ({
      ...publishedRow(
        provider,
        "glm-*",
        { "reasoning.replay": "reasoning-content" },
        "https://docs.z.ai/guides/capabilities/thinking-mode",
        "https://docs.z.ai/api-reference/llm/chat-completion",
      ),
      modelTest: /^glm-(5\.([4-9]|[1-9]\d)|[6-9]|[1-9]\d)(\D|$)/i,
    }),
  ),
  ...["qwen-3.8-27b", "zai-glm-5.3-flash", "kimi-k3", "kimi-k3.1-pro"].map((model) =>
    publishedRow("cerebras", model, { "reasoning.replay": "reasoning" }, CEREBRAS_REASONING_PAGE),
  ),
  publishedRow(
    "cerebras",
    "inkling-2-small",
    { "reasoning.replay": "reasoning", "cache.keyTransport": { body: "prompt_cache_key" } },
    CEREBRAS_REASONING_PAGE,
    "https://inference-docs.cerebras.ai/capabilities/prompt-caching",
  ),
  // The gateway's own shape for every model, so it wins over the vendor family's replay,
  // which is native to the vendor's API. `session_id` pins the session to one upstream
  // provider, whose cache then holds the prefix.
  publishedRow(
    "openrouter",
    "*",
    { "reasoning.replay": "reasoning-details", "cache.keyTransport": { body: "session_id" } },
    "https://openrouter.ai/docs/guides/best-practices/reasoning-tokens",
    "https://openrouter.ai/docs/guides/best-practices/prompt-caching",
  ),
  // OpenRouter's own ids (`openrouter/auto`) route each request to a model of its choice,
  // which can be a Claude that checks its thinking.
  publishedRow("openrouter", "openrouter/*", { quirks: { thinkingBoundToPrefix: true } }, "https://openrouter.ai/docs/guides/routing/routers/auto-router"),
];

const PUBLISHED_ROWS: readonly CuratedCapabilityRow[] = [
  ...OPENAI_PUBLISHED_ROWS,
  ...EFFORT_ROWS,
  OPENROUTER_EFFORT_ROW,
  ...REPLAY_AND_KEY_ROWS,
  // Codex and ChatGPT tasks default to a 500k window on this model, against
  // 1.05M in the API: https://developers.openai.com/api/docs/models/gpt-6.1-sol,
  // checked 2026-12-20. A live figure from the Codex backend still wins.
  {
    provider: "openai-codex",
    model: "gpt-6.1-sol",
    values: { "context.window": 500_000 },
    mirrors: "https://developers.openai.com/api/docs/models/gpt-6.1-sol (checked 2026-12-20)",
  },
  // https://docs.grok.com/docs/models, checked 2026-12-19: $2.00 input, $6.00
  // output, $0.50 cached input per million tokens. Requests at or above 200k
  // prompt tokens are billed at double the rate for all tokens; the tier is not
  // modelled.
  {
    provider: "grok",
    model: "grok-4.7",
    values: { "price.input": 2, "price.output": 6, "cache.readRatio": 0.25, "context.window": 500_000 },
    mirrors: "https://docs.grok.com/docs/models (checked 2026-12-19)",
  },
  ...DEEPSEEK_ROWS,
  ...ANTHROPIC_PUBLISHED_ROWS,
  // https://docs.z.ai/guides/overview/pricing, checked 2026-12-19: $1.4 input,
  // $4.4 output, $0.26 cached input per million tokens. `zai` only: `zai-coding`
  // is a subscription plan.
  {
    provider: "zai",
    model: "glm-5.3",
    values: { "price.input": 1.4, "price.output": 4.4, "cache.readRatio": 0.26 / 1.4 },
    mirrors: "https://docs.z.ai/guides/overview/pricing (checked 2026-12-19)",
  },
];

export const CURATED_CAPABILITY_ROWS: readonly CuratedCapabilityRow[] = [
  ...ANTHROPIC_ROWS,
  ...GEMINI_ROWS,
  ...OPENAI_ROWS,
  ...REWRITE_RATIO_ROWS,
  ...COMPAT_API_ROWS,
  ...REPLAY_HOST_ROWS,
  ...PUBLISHED_ROWS,
  {
    provider: "ollama",
    model: "*",
    values: { api: "chat-completions" },
    mirrors: "ollama-provider.ts: OllamaProvider is the Chat Completions engine on the local /v1 endpoint, not Ollama's native API",
  },
  {
    provider: "*",
    model: "*",
    values: { "context.compactAt": 0.85 },
    mirrors: "context-guard.ts needsCompaction",
  },
];

/**
 * Pass-through gateways: they serve `vendor/model` ids and bill for them, so a
 * model inherits `reasoning.*` and `quirks` from its vendor's family rows and
 * takes everything else from the gateway's own entry (owner decision 2).
 */
export const GATEWAY_PROVIDERS: ReadonlySet<string> = new Set(["openrouter"]);

export interface GatewayVendorFamily {
  /** The family's provider type, matched against curated rows. */
  readonly provider: string;
  /** The vendor's ids that belong to the family; its other models (open-weight, older) inherit nothing. */
  readonly models?: RegExp;
  /** The vendor's own API host, so host-matched rows apply to the family too. */
  readonly host?: string;
  /** Rewrites a gateway spelling of an id to the vendor's own. */
  readonly modelId?: (id: string) => string;
}

/** Gateway vendor prefix -> the family it inherits from. */
export const GATEWAY_VENDOR_FAMILIES: Readonly<Record<string, GatewayVendorFamily>> = {
  anthropic: {
    provider: "anthropic",
    models: /^claude-/i,
    // Gateways write `claude-sonnet-4.5`; Anthropic's own id, which the family regexes test, is `claude-sonnet-4-5`.
    modelId: (id) => id.replace(/(\d)\.(\d)/g, "$1-$2"),
  },
  deepseek: { provider: "deepseek", host: "api.deepseek.com" },
  google: { provider: "gemini", models: /^gemini-/i },
  minimax: { provider: "minimax", host: "api.minimax.io" },
  // `openai-provider.ts` notes that only o-series and gpt-5* accept `reasoning`; `gpt-oss` and gpt-4* are not the family.
  openai: { provider: "openai", models: /^(o\d|gpt-5)/i },
  "x-ai": { provider: "grok" },
  "z-ai": { provider: "zai" },
};
