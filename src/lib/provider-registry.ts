// The built-in OpenAI-Chat-Completions-compatible provider registry (flow 085),
// in a lib leaf so the account layer (`./provider-accounts`) can read which
// built-in types exist and which env key each reads without importing
// `src/commands/providers.ts` — that module imports the account layer, and the
// two used to form an import cycle (flow 542, review finding ARC-W1-F-005).
// `src/commands/providers.ts` re-exports both names, so every existing caller
// keeps its import. Pure data: no key is ever stored on these shapes.
//
// Its one import is the curated OpenAI model list, a dependency-free data leaf
// (`./curated-model-lists` imports nothing; `commands/curated-model-lists.ts`
// re-exports it), so no cycle can run through it and lib never imports commands/.
import { OPENAI_MODELS } from "./curated-model-lists";

/** A hosted OpenAI-compatible provider offered in the picker. */
export interface OpenAiCompatProvider {
  /** Stable id used as the provider name (e.g. `deepseek`). */
  name: string;
  /** Human label shown in the picker (e.g. `DeepSeek`). */
  label: string;
  /** API base URL (before the chat/models path). */
  baseUrl: string;
  /** Env var carrying the Bearer key (e.g. `DEEPSEEK_API_KEY`). */
  envKey?: string;
  /** False for local/edge OpenAI-compatible services that do not require a key (e.g. local Rapid/MLX). */
  requiresApiKey?: boolean;
  /** Optional platform allow-list for providers that are only valid on some OSes. */
  platforms?: readonly NodeJS.Platform[];
  /** Optional explicit SSRF-loopback opt-in for local/private endpoints (e.g. 127.0.0.1). */
  allowLoopback?: boolean;
  /** Chat path appended to `baseUrl`; defaults to `/v1/chat/completions`. */
  chatPath?: string;
  /**
   * This gateway is known to return usage when asked via `stream_options`.
   *
   * Opt-in per provider, and verified per provider, because the flag only helps
   * where the server honours it and a non-conformant gateway may reject an unknown
   * top-level field outright — breaking a path that works today. Without it the
   * stream carries NO usage at all and the session cannot report what it spent, so
   * every entry here is worth confirming; absent means "not yet checked", never
   * "unsupported".
   *
   * Confirmed: grok (x.ai) — the same request returns zero usage chunks without the
   * field and `prompt_tokens: 638, cached_tokens: 512` with it.
   * Unchecked: deepseek, openrouter, cerebras, groq, moonshot, zai, github-copilot.
   */
  streamUsage?: boolean;
  /** Model-list path appended to `baseUrl`; defaults to `/v1/models`. */
  modelsPath?: string;
  /** Curated fallback model ids (used when the live `/models` fetch fails). */
  models: string[];
  /** Optional in-file Bearer credential (custom file providers) — read directly, never env. */
  apiKey?: string;
  /**
   * Operator opt-in for custom file providers only: re-permits RFC1918
   * private-LAN egress for a hostname typed into the operator's own config.
   * Built-ins are never granted this. Metadata/link-local stay denied.
   */
  allowPrivateLan?: boolean;
  /** Short picker note (e.g. `coding plan`). */
  note?: string;
  /**
   * Optional balance-check endpoint (path appended to `baseUrl`) for providers
   * that expose one. `balanceKind` selects the response parser; absent when the
   * provider has no public balance API (Z.AI, Cerebras, Groq, Moonshot, Grok…).
   */
  balancePath?: string;
  balanceKind?: "deepseek" | "openrouter";
  /**
   * Custom-provider-only override of the main agent turn's output-token
   * budget (flow 268); mirrors `CustomCompatProvider.maxOutputTokens`
   * (`src/lib/provider-config.ts`), which is its sole source — a built-in
   * entry never sets this. Read by `resolveAgentMaxOutputTokens`'s callers
   * (e.g. `commands/shell.ts`'s `makeAgentDeps`) via
   * `resolveProviderModelParams`/`resolveProviderModelParamsByName` below —
   * which also let an operator override it per-provider via
   * `ShellConfig.modelParams` without editing `llm-providers.json`.
   */
  maxOutputTokens?: number;
  /**
   * Default sampling temperature for this provider (flow 268). For a custom
   * provider this is copied straight from its `CustomCompatProvider` record
   * (`customCompatProviders` below); a built-in has no default of its own —
   * see `resolveProviderModelParams`'s `ShellConfig.modelParams` override.
   * Folded into `request.options.temperature` by `commands/agent.ts`'s
   * `buildRequestOptions` (and by `runShell`'s own chat-mode request).
   */
  temperature?: number;
  /**
   * Default abort timeout (ms) for the actual chat/completions call to this
   * provider (flow 268), independent of the `/models` discovery probe's own
   * timeout. Threaded into `StreamOptions.timeoutMs`.
   */
  timeoutMs?: number;
  /**
   * Custom-provider-only reasoning configuration; mirrors
   * `CustomCompatProvider.reasoning` (`src/lib/provider-config.ts`), which is
   * its sole source — a built-in entry never sets this. Threaded onto
   * `OpenAiCompatCapabilityGrant.reasoning` by `makeProvider`
   * (`src/harness/provider/make-provider.ts`).
   */
  reasoning?: {
    format?: "field" | "inline-tags" | "split";
    requestParams?: Record<string, unknown>;
    replay?: "none" | "deepseek" | "minimax";
  };
}

/**
 * The registry, in picker order. All are ALWAYS offered (a key is prompted +
 * persisted in-TUI when absent). Curated `models` are a fallback only — the
 * picker fetches each provider's LIVE `/models` list (filterable by name).
 */
export const OPENAI_COMPAT_PROVIDERS: readonly OpenAiCompatProvider[] = [
  { name: "openai", label: "OpenAI API", baseUrl: "https://api.openai.com", envKey: "OPENAI_API_KEY", models: [...OPENAI_MODELS], note: "Platform API key · separate API billing" },
  {
    name: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api",
    envKey: "OPENROUTER_API_KEY",
    models: ["openai/gpt-4o-mini", "google/gemini-2.0-flash-001", "qwen/qwen-2.5-7b-instruct", "meta-llama/llama-3.1-8b-instruct"],
    note: "hosted · 400+ models",
    // GET /v1/key -> { data: { limit, limit_remaining, usage, ... } } (limit is
    // null when the key has no spending cap — see `fetchProviderBalance`'s
    // fallback to /v1/credits -> { data: { total_credits, total_usage } }).
    // Verified live against openrouter.ai (2026-09-25) — the PREVIOUS
    // `/api/v1/credits` path here 404'd against this `baseUrl` (which already
    // ends in `/api`, same as `DEFAULT_MODELS_PATH` above), and the previous
    // parser read `body.credits.{total,used,remaining}`, a shape neither live
    // endpoint returns (flow 309 review, finding 1).
    balancePath: "/v1/key",
    balanceKind: "openrouter",
  },
  {
    name: "deepseek",
    label: "DeepSeek",
    baseUrl: "https://api.deepseek.com",
    envKey: "DEEPSEEK_API_KEY",
    models: ["deepseek-chat", "deepseek-reasoner"],
    note: "cheap per-token",
    // Verified live against api.deepseek.com (2026-09-23): a stream carries
    // usage chunks even WITHOUT this field (one-word reply: input=11,
    // output=1), and the field itself is accepted rather than rejected
    // (HTTP 200, same usage). So unlike x.ai — which returns zero usage
    // chunks without it — DeepSeek does not have to be ASKED for usage.
    // It is set anyway because this flag is also the registry's only
    // evidence of "this gateway can be priced", which is what
    // `providerReportsUsage` (`src/commands/trigger-dispatch.ts`) reads to
    // decide whether an unattended run may start: without it every schedule
    // and `flow-next` dispatch refuses with `provider-usage-unknown` before
    // any model call, whatever the gateway actually does on the wire.
    streamUsage: true,
    // GET /user/balance -> { is_available, balance_infos: [{ currency, total_balance, granted_balance, topped_up_balance }] }
    balancePath: "/user/balance",
    balanceKind: "deepseek",
  },
  {
    name: "zai",
    label: "Z.AI (GLM)",
    baseUrl: "https://api.z.ai/api/paas/v4",
    envKey: "ZAI_API_KEY",
    chatPath: "/chat/completions",
    modelsPath: "/models",
    // Curated fallback when live GET /models fails (auth missing, offline, …).
    // Newest first — matches https://docs.z.ai (GLM-5.2 / 5.1 / 5 / 4.7 …).
    models: [
      "glm-5.2",
      "glm-5.1",
      "glm-5",
      "glm-5-turbo",
      "glm-4.7",
      "glm-4.6",
      "glm-4.5",
      "glm-4.5-air",
    ],
    note: "GLM API",
  },
  {
    name: "zai-coding",
    label: "Z.AI GLM Coding Plan",
    baseUrl: "https://api.z.ai/api/coding/paas/v4",
    envKey: "ZAI_API_KEY",
    chatPath: "/chat/completions",
    modelsPath: "/models",
    // Coding Plan docs: all plans support GLM-5.2, GLM-5-Turbo, GLM-4.7.
    // Live /models needs a Bearer key — without it the picker uses this list.
    models: [
      "glm-5.2",
      "glm-5-turbo",
      "glm-5",
      "glm-4.7",
      "glm-4.6",
      "glm-4.5",
    ],
    note: "coding plan (flat rate)",
  },
  {
    name: "cerebras",
    label: "Cerebras",
    baseUrl: "https://api.cerebras.ai",
    envKey: "CEREBRAS_API_KEY",
    models: ["llama-3.3-70b", "llama-3.1-8b", "gpt-oss-120b", "qwen-3-32b"],
    note: "Cerebras Code plan · fast",
  },
  {
    name: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai",
    envKey: "GROQ_API_KEY",
    models: ["llama-3.3-70b-versatile", "llama-3.1-8b-instant", "gpt-oss-120b"],
    note: "free tier · fast",
  },
  {
    name: "rapid-mlx",
    label: "Rapid-MLX (Local)",
    baseUrl: "http://127.0.0.1:8010",
    requiresApiKey: false,
    allowLoopback: true,
    platforms: ["darwin"],
    // Local servers are authoritative for their installed model inventory.
    // Do not offer a guessed model when `/v1/models` is unavailable.
    models: [],
    note: "local · no key",
  },
  {
    name: "moonshot",
    label: "Moonshot (Kimi)",
    baseUrl: "https://api.moonshot.ai",
    envKey: "MOONSHOT_API_KEY",
    models: ["kimi-k2-turbo-preview", "moonshot-v1-128k", "moonshot-v1-32k"],
    note: "Kimi",
  },
  {
    name: "grok",
    label: "xAI (Grok)",
    baseUrl: "https://api.x.ai",
    envKey: "XAI_API_KEY",
    streamUsage: true,
    models: ["grok-2-latest", "grok-2", "grok-beta"],
    note: "xAI · OpenAI-compatible",
  },
  {
    name: "github-copilot",
    label: "GitHub Copilot",
    baseUrl: "https://api.githubcopilot.com",
    envKey: "GITHUB_COPILOT_TOKEN",
    // Copilot is OpenAI-shaped but not versioned under /v1 — GET /v1/models is a
    // 404 HTML page ("404 page not found"), which the picker then treats as a
    // bad host. Chat is the same: /chat/completions, not /v1/chat/completions.
    chatPath: "/chat/completions",
    modelsPath: "/models",
    models: ["gpt-4o", "gpt-4.1", "gpt-4o-mini"],
    note: "Copilot · device login",
  },
];
