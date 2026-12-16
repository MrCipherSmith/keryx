// OpenAI-Chat-Completions-compatible provider registry (flow 085).
//
// Every entry here is reachable with just a base URL + a Bearer API key, so a
// single OpenAI-compatible adapter (`OllamaProvider` with an `apiKey`/`baseUrl`
// grant) serves all of them — see `makeProvider`. The registry is the ONE source
// of truth consumed by `detectProviders` (which providers to offer), the in-TUI
// picker (label / API-key prompt / live model fetch), and `makeProvider`
// (base URL + env var + chat path). Pure data + a pure fetch helper; no key is
// ever stored on these shapes or logged.
//
// Base URL = the part BEFORE the chat path. Most gateways answer at
// `{baseUrl}/v1/chat/completions` + `{baseUrl}/v1/models`; Z.AI's GLM endpoints
// are versioned `…/paas/v4` and answer at `/chat/completions` + `/models`
// (no `/v1`), hence the per-provider `chatPath`/`modelsPath` overrides.

import {
  type ConfiguredProvider,
  type CrossFamilyReviewDecision,
  type CustomCompatProvider,
  decideCrossFamilyReview,
  familyOf,
  loadCustomCompatProviders,
  removeCustomCompatProvider,
} from "../lib/provider-config";
import { catalogAllows, extraRequestHeaders } from "../lib/oauth/catalog";
// Import cycle: provider-accounts imports this module. Its exports are used only
// inside functions here, never at module top level.
import {
  accountCredentialEnv,
  addProviderAccount,
  isAccountableType,
  listProviderAccounts,
  ProviderAccountError,
  providerAccountName,
  providerTypeOf,
  removeProviderAccount,
  renameProviderAccount,
  validateAccountName,
} from "../lib/provider-accounts";
import {
  parseModelProfileFieldsFromBody,
  refreshModelProfiles,
  type ProfileRefreshSummary,
} from "../harness/routing/model-profile";
import { fetchOpenAiCodexModels, OPENAI_CODEX_PICKER } from "./subscription-models";
import { ANTHROPIC_MODELS, OPENAI_MODELS } from "./curated-model-lists";
import { envWithOAuthAccess, loadOAuthGrant, oauthEnvKeyFor } from "../lib/oauth/grants";
import { logoutProvider } from "../lib/oauth/login";
import { resolveCallerSession } from "../lib/caller-session";
import {
  type ShellConfig,
  envWithSavedApiKeys,
  loadShellConfig,
  removeApiKey,
  removeProviderBaseUrl,
  removeProviderModelParams,
  savedCredentialEnvKeys,
} from "../lib/shell-config";
import { optionValue, rejectUnknownFlags } from "../lib/args";
import { readStdinBounded } from "../lib/bounded-stdin";
import { confirm as ttyConfirm } from "../lib/prompt";
import type { AuthCommandDeps } from "./auth";
import {
  classifyModelsStatus,
  formatCatalogAge,
  updateProviderCatalogEntry,
  type ProviderCatalogEntry,
} from "../harness/provider-catalog-cache";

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

/** Normalize a provider registry entry's platform policy.
 * - If `platforms` is absent/empty, provider is treated as cross-platform.
 * - If `requiresApiKey` is absent, default is true.
 */
export function isProviderPlatformSupported(
  provider: OpenAiCompatProvider,
  platform: string = process.platform,
): boolean {
  if (provider.platforms === undefined || provider.platforms.length === 0) {
    return true;
  }
  return provider.platforms.includes(platform as NodeJS.Platform);
}

/** Default OpenAI-compatible chat + models paths (OpenRouter/DeepSeek/Groq/…). */
export const DEFAULT_CHAT_PATH = "/v1/chat/completions";
export const DEFAULT_MODELS_PATH = "/v1/models";

/** Environment variable used to override a built-in provider's API endpoint. */
export function providerBaseUrlEnvKey(providerName: string): string {
  return `KERYX_${providerName.replace(/[^a-zA-Z0-9]+/g, "_").toUpperCase()}_BASE_URL`;
}

/** Resolve a provider endpoint from a safe environment override when present. */
export function resolveProviderBaseUrl(
  provider: OpenAiCompatProvider,
  env: Record<string, string | undefined> = process.env,
): string {
  const override = env[providerBaseUrlEnvKey(provider.name)]?.trim();
  if (override === undefined || override.length === 0) return provider.baseUrl;
  try {
    const url = new URL(override);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username.length > 0 || url.password.length > 0) {
      return provider.baseUrl;
    }
    return override.replace(/\/+$/, "");
  } catch {
    return provider.baseUrl;
  }
}

/** Hosts MiniMax's OpenAI-compatible gateway is reachable at (flow 268 T24). */
const MINIMAX_REASONING_PRESET_HOSTS = new Set(["api.minimax.io", "api.minimaxi.com"]);

/** Host DeepSeek's OpenAI-compatible gateway is reachable at (flow 268 T26). */
const DEEPSEEK_REASONING_PRESET_HOSTS = new Set(["api.deepseek.com"]);

/**
 * Resolve the `reasoning` config a compat provider actually sends (flow 268
 * T24/T26): an EXPLICIT `reasoning` config on the provider always wins,
 * verbatim — this never overrides an operator's own choice, including one
 * that reintroduces a known issue. Absent, a provider whose `baseUrl` host
 * is an EXACT match (any path) for a known preset host gets a default
 * preset instead of "no reasoning config" (the pre-existing behaviour for
 * every other absent-config host).
 *
 * Why a preset, and why these:
 * - MiniMax's un-configured default mode duplicates every reasoning
 *   phrase — once inline in `delta.content` as `<think>…</think>`, once
 *   again plain in `delta.reasoning` — and the `reasoning` field is not
 *   trustworthy at the stream boundary (live smoke evidence against
 *   MiniMax-M3, 2026-09-17: the last `reasoning` chunk bled answer text
 *   across the boundary). `{ format: "split", requestParams: {
 *   reasoning_split: true }, replay: "minimax" }` asks MiniMax for
 *   out-of-band reasoning instead, which the same smoke run confirmed
 *   keryx renders and replays cleanly (`openai-compat-provider.ts`'s
 *   field-sourced tag strip, flow 268 T24, handles the one remaining rough
 *   edge: split mode's reasoning stream ending in a literal `</think>`
 *   line).
 * - DeepSeek's thinking mode returns HTTP 400 on a tool-bearing request
 *   whose prior assistant turns omit the `reasoning_content` field it sent
 *   (https://api-docs.deepseek.com/guides/thinking_mode/). Without a
 *   `reasoning` config at all, `grant.reasoning.replay` stays undefined and
 *   `openai-compat-provider.ts` never accumulates or re-attaches
 *   `reasoning_content` (gated on `replayMode === "deepseek"`), so the
 *   built-in `deepseek` provider 400s the moment a multi-turn tool call
 *   follows a thinking-mode reply. `{ format: "field", replay: "deepseek" }`
 *   asks for nothing extra on the wire (DeepSeek's reasoning already streams
 *   as a plain `reasoning_content` delta field) but turns on the replay
 *   accumulation/re-attachment `openai-compat-provider.ts` already
 *   implements for `replay: "deepseek"`.
 *
 * Pure: no network, no clock — string comparison against `baseUrl`'s parsed
 * hostname. An unparsable `baseUrl` resolves to "no preset" rather than
 * throwing (mirrors `resolveProviderBaseUrl`'s fail-open-to-unchanged shape).
 */
export function resolveCompatReasoningPreset(
  explicit: OpenAiCompatProvider["reasoning"],
  baseUrl: string,
): OpenAiCompatProvider["reasoning"] | undefined {
  if (explicit !== undefined) return explicit;
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return undefined;
  }
  if (MINIMAX_REASONING_PRESET_HOSTS.has(host)) {
    return { format: "split", requestParams: { reasoning_split: true }, replay: "minimax" };
  }
  if (DEEPSEEK_REASONING_PRESET_HOSTS.has(host)) {
    return { format: "field", replay: "deepseek" };
  }
  return undefined;
}

/** Resolved per-provider sampling/budget/timeout overrides (flow 268). Every field absent when unconfigured. */
export interface ResolvedProviderModelParams {
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

/**
 * Resolve `temperature`/`maxOutputTokens`/`timeoutMs` for one provider.
 *
 * Precedence: `shellConfig.modelParams[provider.name]` (an operator override
 * saved for a BUILT-IN provider, `saveProviderModelParams`) wins when present,
 * else the provider record's OWN fields — which is how a custom provider's
 * `llm-providers.json` entry (already carrying these per `CustomCompatProvider`)
 * supplies its defaults, since a built-in `OpenAiCompatProvider` has none of
 * its own. Absent everywhere -> every field `undefined`, matching AC3's
 * byte-identical-when-unconfigured requirement; this function never invents a
 * default — the fallback lives at the request-construction call sites, same
 * as today (the agent turn's `?? DEFAULT_MAX_OUTPUT_TOKENS` in
 * `resolveAgentMaxOutputTokens`, `commands/agent.ts`; `runShell`'s own
 * chat-mode loop's `?? DEFAULT_MAX_OUTPUT_TOKENS`).
 */
export function resolveProviderModelParams(
  provider: OpenAiCompatProvider | CustomCompatProvider,
  shellConfig: Pick<ShellConfig, "modelParams"> = loadShellConfig(),
): ResolvedProviderModelParams {
  const override = shellConfig.modelParams?.[provider.name];
  const temperature = override?.temperature ?? provider.temperature;
  const maxOutputTokens = override?.maxOutputTokens ?? provider.maxOutputTokens;
  const timeoutMs = override?.timeoutMs ?? provider.timeoutMs;
  return {
    ...(temperature !== undefined ? { temperature } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {}),
  };
}

/**
 * Convenience wrapper over {@link resolveProviderModelParams} for a caller that
 * only has a provider NAME (e.g. a shell's current `providerName` string, not
 * an `OpenAiCompatProvider` object) — model-selection call sites in
 * `commands/shell.ts`/`tui/tui-shell.ts` use this. Returns every field
 * `undefined` for a name with no OpenAI-compatible registry entry (the native
 * anthropic/openai/gemini adapters, `ollama`-as-native, `fake`) — scope
 * discipline: this flow only covers OpenAI-compatible gateways (see
 * `docs requirements` for flow 268), so a native adapter's config surface is
 * simply untouched rather than guessed at.
 *
 * `dir`, when given, MUST be the same directory `shellConfig` was loaded
 * from (`loadShellConfig(dir)`) — it scopes the CUSTOM-provider lookup
 * (`providerByName`/`llm-providers.json`), the half of this resolution
 * `shellConfig` alone cannot reach, since a custom provider's own
 * `temperature`/`maxOutputTokens`/`timeoutMs` live on its `llm-providers.json`
 * record, not in `ShellConfig.modelParams`.
 */
export function resolveProviderModelParamsByName(
  name: string,
  shellConfig: Pick<ShellConfig, "modelParams"> = loadShellConfig(),
  dir?: string,
): ResolvedProviderModelParams {
  const provider = providerByName(name, dir);
  return provider === undefined ? {} : resolveProviderModelParams(provider, shellConfig);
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

/**
 * Look up a registry provider by its `name`. `dir` scopes the custom-provider
 * lookup, same as {@link allOpenAiCompatProviders}. For a further account of a
 * registry type (`deepseek-2`) it is the TYPE's entry under the account id and
 * the account's display name, with its endpoint resolved: the endpoint saved
 * for the account (`baseUrls[<account id>]`) when there is one, else the type's
 * default under the TYPE's env override (`KERYX_DEEPSEEK_BASE_URL`, read from
 * `process.env` like {@link resolveProviderBaseUrl}'s default) — the endpoint
 * provider construction uses, so every caller agrees. The first account of a
 * type is the registry entry itself, unchanged.
 */
export function providerByName(name: string, dir?: string): OpenAiCompatProvider | undefined {
  const providers = allOpenAiCompatProviders(dir);
  const direct = providers.find((p) => p.name === name);
  if (direct !== undefined) return direct;
  const type = providerTypeOf(name, dir);
  if (type === name) return undefined;
  const entry = providers.find((p) => p.name === type);
  if (entry === undefined) return undefined;
  const saved = loadShellConfig(dir).baseUrls?.[name];
  const baseUrl = typeof saved === "string" && saved.length > 0 ? saved : resolveProviderBaseUrl(entry);
  return { ...asAccountEntry(entry, name, dir), baseUrl };
}

/** `entry` (a type's) as account `id` sees it: same models and env key; its own id and name. */
function asAccountEntry(entry: OpenAiCompatProvider, id: string, dir?: string): OpenAiCompatProvider {
  return { ...entry, name: id, label: providerAccountName(id, dir) };
}

/** Metadata for connection management; subscription transport is never registered as Chat Completions. */
export function connectionProviderByName(name: string, dir?: string): OpenAiCompatProvider | undefined {
  const type = providerTypeOf(name, dir);
  if (type === "openai-codex") return name === type ? OPENAI_CODEX_PICKER : asAccountEntry(OPENAI_CODEX_PICKER, name, dir);
  const registered = providerByName(name, dir);
  if (registered === undefined && type === "anthropic") {
    return name === type ? ANTHROPIC_PICKER : asAccountEntry(ANTHROPIC_PICKER, name, dir);
  }
  return registered;
}

/**
 * Operator-defined custom providers from `llm-providers.json` (the in-TUI
 * "add custom provider" wizard), mapped onto the registry shape. Custom
 * entries are an explicit operator trust boundary: `allowLoopback` +
 * `allowPrivateLan` re-permit loopback and RFC1918 private-LAN egress for
 * them (a URL the operator typed into their own 0600 config file is operator
 * intent), while built-in providers remain denied on both. A custom entry
 * whose `name` collides with a built-in or with a stored account id is
 * excluded (built-ins and accounts win). A custom provider named like an id an
 * account COULD be given stays listed: account-id allocation skips existing
 * custom names, and refusing to create one is the surfaces' job.
 */
export function customCompatProviders(dir?: string): OpenAiCompatProvider[] {
  const builtinNames = new Set([...OPENAI_COMPAT_PROVIDERS.map((p) => p.name), "openai-codex"]);
  const accountIds = new Set(listProviderAccounts(dir).map((account) => account.id));
  return loadCustomCompatProviders(dir)
    .filter((p) => !builtinNames.has(p.name) && !accountIds.has(p.name))
    .map((p): OpenAiCompatProvider => ({
      name: p.name,
      label: p.label ?? p.name,
      baseUrl: p.baseUrl,
      ...(p.apiKey !== undefined ? { apiKey: p.apiKey } : {}),
      requiresApiKey: false,
      allowLoopback: true,
      allowPrivateLan: true,
      ...(p.chatPath !== undefined ? { chatPath: p.chatPath } : {}),
      ...(p.modelsPath !== undefined ? { modelsPath: p.modelsPath } : {}),
      models: p.models,
      ...(p.note !== undefined ? { note: p.note } : {}),
      ...(p.temperature !== undefined ? { temperature: p.temperature } : {}),
      ...(p.maxOutputTokens !== undefined ? { maxOutputTokens: p.maxOutputTokens } : {}),
      ...(p.timeoutMs !== undefined ? { timeoutMs: p.timeoutMs } : {}),
      ...(p.reasoning !== undefined ? { reasoning: p.reasoning } : {}),
    }));
}

/** Built-in + operator-defined custom providers, in picker order. */
export function allOpenAiCompatProviders(dir?: string): OpenAiCompatProvider[] {
  return [...OPENAI_COMPAT_PROVIDERS, ...customCompatProviders(dir)];
}

/** Default network timeout for live `/models` probes (offline must not hang the picker). */
export const MODELS_FETCH_TIMEOUT_MS = 10_000;

export type ModelsResolveSource = "live" | "fallback";

/**
 * Why a live `/models` probe produced nothing.
 *
 * The curated ids used to stand in for a failed probe, and stopping that was
 * right — a documentary id is not a model you can call. But the replacement
 * discarded the ANSWER as well as the ids: the picker showed
 * "(no models found)" whether the provider had no models, rejected the
 * credential, or was never reached. A rejected credential in particular is
 * not a fact about the provider's catalogue, and the operator can act on it
 * the moment they are told.
 */
export type ModelsFailure =
  /** 401/403 — the credential was sent and refused. */
  | { kind: "rejected"; status: number; detail?: string }
  /** Any other non-2xx. */
  | { kind: "http"; status: number; detail?: string }
  /** Never got an answer: offline, DNS, TLS, timeout. */
  | { kind: "unreachable"; detail?: string }
  /** 2xx, well-formed, and genuinely empty. */
  | { kind: "empty" };

export interface ModelsResolveResult {
  models: string[];
  /** `live` when the provider's HTTP `/models` returned at least one id. */
  source: ModelsResolveSource;
  /** Present exactly when `models` is empty and a live probe was attempted. */
  failure?: ModelsFailure;
}

/** Longest error body read from a failed `/models` probe before giving up on it. */
const MODELS_ERROR_BODY_LIMIT = 4_096;

/**
 * Pull a human sentence out of a provider's error body.
 *
 * Every gateway spells it differently — `{error:{message}}` (OpenAI shape),
 * `{error:"…"}` (xAI), `{detail:"…"}` (Cerebras), `{message:"…"}` — and a
 * few answer in HTML. Returns `undefined` rather than echoing markup at the
 * operator.
 */
export function modelsErrorDetail(body: string): string | undefined {
  const text = body.slice(0, MODELS_ERROR_BODY_LIMIT).trim();
  if (text.length === 0) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Not JSON. A plain one-liner is still worth showing; markup is not.
    parsed = undefined;
  }
  if (typeof parsed === "object" && parsed !== null) {
    const record = parsed as Record<string, unknown>;
    const error = record.error;
    if (typeof error === "string" && error.length > 0) {
      return error;
    }
    if (typeof error === "object" && error !== null) {
      const message = (error as Record<string, unknown>).message;
      if (typeof message === "string" && message.length > 0) {
        return message;
      }
    }
    for (const field of ["detail", "message"] as const) {
      const value = record[field];
      if (typeof value === "string" && value.length > 0) {
        return value;
      }
    }
    // Parsed, but nothing here is a sentence. Echoing the raw JSON at the
    // operator is noise, not an explanation — the status code says more.
    return undefined;
  }
  if (text.startsWith("<") || text.includes("<html")) {
    return undefined;
  }
  const firstLine = text.split("\n", 1)[0]?.trim();
  return firstLine !== undefined && firstLine.length > 0 ? firstLine : undefined;
}

/**
 * One line explaining an empty model list, for a picker or a toast.
 *
 * Pure and exported so the wording is asserted without a terminal.
 */
export function modelsFailureLine(providerLabel: string, failure: ModelsFailure): string {
  const detail = "detail" in failure && failure.detail !== undefined ? ` — ${failure.detail}` : "";
  switch (failure.kind) {
    case "rejected":
      return `${providerLabel} rejected the credential (HTTP ${failure.status})${detail}`;
    case "http":
      return `${providerLabel} could not list models (HTTP ${failure.status})${detail}`;
    case "unreachable":
      return `${providerLabel} could not be reached${detail}`;
    case "empty":
      return `${providerLabel} reports no models`;
  }
}

/**
 * Fetch a provider's LIVE model list (`GET {baseUrl}{modelsPath}`), sending the
 * Bearer `apiKey` when present (some `/models` endpoints require auth; OpenRouter's
 * is public). ALWAYS attempts the network when `fetchFn` is available — curated
 * `models` are only a fallback for offline / non-2xx / timeout / empty body.
 * Never throws.
 */
export async function fetchOpenAiCompatModels(
  fetchFn: typeof fetch,
  provider: OpenAiCompatProvider,
  apiKey?: string,
  opts?: { timeoutMs?: number },
): Promise<string[]> {
  const result = await fetchOpenAiCompatModelsDetailed(fetchFn, provider, apiKey, opts);
  return result.models;
}

/**
 * Largest a `/models` response body may be before it is refused rather than
 * parsed (flow 309, AC1 — the live catalog reuses this exact fetch and needs
 * a response-size cap on it). 4 MB is far above any real gateway's model list
 * (OpenRouter's ~700 KB today, 400+ models) and far below what would matter
 * for memory.
 *
 * Guarded so it only engages against a REAL streamable `Response` (one with
 * `.headers`/`.body`) — an injected test fake shaped `{ ok, json() }` with
 * neither falls straight through to the unbounded `res.json()` path exactly
 * as before this constant existed, so no existing caller's fake needs to grow
 * a `headers`/`body` it never had.
 */
export const MODELS_RESPONSE_BODY_LIMIT_BYTES = 4_000_000;

/**
 * Parse a `/models` response as JSON, refusing a body over `maxBytes`. Reads
 * a declared `content-length` first; absent or lower than the truth (chunked
 * transfer), the stream is read incrementally and abandoned once it crosses
 * the bound — so an unbounded/compressed body cannot be read to completion
 * regardless of what its header claimed.
 */
async function boundedJsonBody(res: Response, maxBytes: number): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const headers = (res as { headers?: { get?: (name: string) => string | null } }).headers;
  const declared = typeof headers?.get === "function" ? headers.get("content-length") : null;
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
    const body = (res as { body?: ReadableStream<Uint8Array> | null }).body;
    if (body != null && typeof body.cancel === "function") {
      await body.cancel().catch(() => {});
    }
    return { ok: false };
  }
  const body = (res as { body?: ReadableStream<Uint8Array> | null }).body;
  if (body == null || typeof body.getReader !== "function") {
    // No streamable body on this Response (an injected fake, or a runtime
    // without ReadableStream support) — the unbounded fallback every caller
    // already used before this cap existed.
    try {
      return { ok: true, value: await res.json() };
    } catch {
      return { ok: false };
    }
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false };
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/**
 * Flow 327 (AC2) — opt-in profile refresh, threaded through
 * {@link fetchOpenAiCompatModelsDetailed}'s `opts.refreshProfiles`. Passing
 * NOTHING (the default for every caller/test before this flow) skips the
 * refresh entirely — zero disk writes, zero behavior change, so no existing
 * caller or test needs to change. A caller that DOES want the profile store
 * kept current (`testProviderConnection`'s own production call sites, the
 * flow-309 live provider catalog, AC16) passes `{}` at minimum (production
 * config dir) or `{dir}` (a test's temp dir).
 */
export interface ProfileRefreshOpts {
  /** Per-user config dir override — the same test seam every writer in this codebase takes. Default: the real global config dir. */
  readonly dir?: string;
  readonly now?: () => number;
  /** Fires with the diff summary (AC13) once the refresh completes — the return shape of this function itself stays `ModelsResolveResult` (AC2), so a caller that needs the counts reads them from here. */
  readonly onSummary?: (summary: ProfileRefreshSummary) => void;
}

/**
 * Same as {@link fetchOpenAiCompatModels} but reports whether the list came from
 * the live endpoint or the curated fallback (for UI status lines / tests).
 *
 * Flow 327 (AC2): also parses `pricing`/`context_length` off the SAME response
 * body — generically, for any gateway that carries them (confirmed for
 * OpenRouter, PRD §6.1) — and, when `opts.refreshProfiles` is given, persists
 * a diffed model-profile update (`refreshModelProfiles`,
 * `../harness/routing/model-profile.ts`) as a side effect. The RETURN SHAPE
 * (`ModelsResolveResult`) is unchanged either way.
 */
export async function fetchOpenAiCompatModelsDetailed(
  fetchFn: typeof fetch,
  provider: OpenAiCompatProvider,
  apiKey?: string,
  opts?: { timeoutMs?: number; refreshProfiles?: ProfileRefreshOpts; configDir?: string },
): Promise<ModelsResolveResult> {
  const url = `${provider.baseUrl.replace(/\/+$/, "")}${provider.modelsPath ?? DEFAULT_MODELS_PATH}`;
  const configDir = opts?.configDir ?? opts?.refreshProfiles?.dir;
  const timeoutMs = opts?.timeoutMs ?? MODELS_FETCH_TIMEOUT_MS;
  // A failed discovery must never turn curated/documentary ids into selectable
  // models: only the provider's live `/models` response is authoritative. The
  // REASON, though, is carried out — an empty list with no explanation sent
  // the operator looking for a broken picker instead of an expired token.
  const fallback = (failure: ModelsFailure): ModelsResolveResult => ({ models: [], source: "fallback", failure });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const init: RequestInit = { signal: controller.signal };
    const extraHeaders = extraRequestHeaders(provider.name, configDir);
    const headers: Record<string, string> = extraHeaders === undefined ? {} : { ...extraHeaders };
    if (apiKey !== undefined && apiKey.length > 0) {
      headers.authorization = `Bearer ${apiKey}`;
    }
    if (Object.keys(headers).length > 0) {
      init.headers = headers;
    }
    const res = await fetchFn(url, init);
    if (!res.ok) {
      const detail = modelsErrorDetail(await res.text().catch(() => ""));
      const kind = res.status === 401 || res.status === 403 ? "rejected" : "http";
      return fallback({ kind, status: res.status, ...(detail === undefined ? {} : { detail }) });
    }
    const bounded = await boundedJsonBody(res, MODELS_RESPONSE_BODY_LIMIT_BYTES);
    if (!bounded.ok) {
      return fallback({ kind: "http", status: res.status, detail: "response too large or malformed" });
    }
    const body = bounded.value as { data?: Array<{ id?: unknown; name?: unknown }> } | null;
    const ids = Array.isArray(body?.data)
      ? body.data
          .map((m) => {
            if (typeof m.id === "string" && m.id.length > 0) {
              return m.id;
            }
            // Some gateways put the model id in `name` instead of `id`.
            if (typeof m.name === "string" && m.name.length > 0) {
              return m.name;
            }
            return "";
          })
          .filter((id) => id.length > 0)
      : [];
    if (ids.length === 0) {
      return fallback({ kind: "empty" });
    }
    const models = Array.from(new Set(ids)).sort();
    if (opts?.refreshProfiles !== undefined) {
      // AC2/AC16 — same fetched body, no second request. Best-effort: a
      // profile-store failure must never turn a successful `/models` fetch
      // into a failed one.
      const profileOpts = opts.refreshProfiles;
      try {
        const parsedFields = parseModelProfileFieldsFromBody(bounded.value);
        const summary = await refreshModelProfiles(provider.name, models, parsedFields, {
          ...(profileOpts.dir !== undefined ? { dir: profileOpts.dir } : {}),
          ...(profileOpts.now !== undefined ? { now: profileOpts.now } : {}),
        });
        profileOpts.onSummary?.(summary);
      } catch {
        // Swallowed — see doc above.
      }
    }
    return { models, source: "live" };
  } catch (err) {
    // An abort is the timeout above, not a network fault — say which.
    const aborted = controller.signal.aborted;
    const message = err instanceof Error ? err.message : String(err);
    return fallback({ kind: "unreachable", detail: aborted ? `timed out after ${timeoutMs}ms` : message });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Connection/picker metadata for the NATIVE Anthropic adapter. It is deliberately
 * NOT in `OPENAI_COMPAT_PROVIDERS` (that registry is Chat-Completions-only and feeds
 * `detectProviders`, which already lists anthropic itself); `[Test]`, `keryx providers
 * test|remove` and the model picker reach it through `connectionProviderByName` /
 * `fetchAnthropicModels`, which speak Anthropic's own auth (x-api-key), not Bearer.
 */
export const ANTHROPIC_PICKER: OpenAiCompatProvider = {
  name: "anthropic",
  label: "Anthropic",
  baseUrl: "https://api.anthropic.com",
  envKey: "ANTHROPIC_API_KEY",
  models: [...ANTHROPIC_MODELS],
  note: "Claude · API key",
};

/** `anthropic-version` header Anthropic's REST API requires on every request. */
export const ANTHROPIC_API_VERSION = "2023-06-01";

/**
 * Fetch the LIVE model list of the native Anthropic API (`GET /v1/models`).
 * Anthropic is not OpenAI-compatible: it authenticates with `x-api-key` (never
 * `Authorization: Bearer`) and requires `anthropic-version`. The API returns models
 * newest first and that order is kept — it is the picker's order too. A page of 1000
 * is the API's maximum, so one request lists the whole catalogue. Never throws.
 */
export async function fetchAnthropicModels(
  fetchFn: typeof fetch,
  apiKey: string | undefined,
  opts?: { timeoutMs?: number; baseUrl?: string },
): Promise<ModelsResolveResult> {
  const timeoutMs = opts?.timeoutMs ?? MODELS_FETCH_TIMEOUT_MS;
  const fallback = (failure: ModelsFailure): ModelsResolveResult => ({ models: [], source: "fallback", failure });
  const url = `${(opts?.baseUrl ?? ANTHROPIC_PICKER.baseUrl).replace(/\/+$/, "")}/v1/models?limit=1000`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers: Record<string, string> = { "anthropic-version": ANTHROPIC_API_VERSION };
    if (apiKey !== undefined && apiKey.length > 0) headers["x-api-key"] = apiKey;
    const res = await fetchFn(url, { headers, signal: controller.signal, redirect: "error" });
    if (!res.ok) {
      const detail = modelsErrorDetail(await res.text().catch(() => ""));
      const kind = res.status === 401 || res.status === 403 ? "rejected" : "http";
      return fallback({ kind, status: res.status, ...(detail === undefined ? {} : { detail }) });
    }
    const bounded = await boundedJsonBody(res, MODELS_RESPONSE_BODY_LIMIT_BYTES);
    if (!bounded.ok) {
      return fallback({ kind: "http", status: res.status, detail: "response too large or malformed" });
    }
    const data = (bounded.value as { data?: Array<{ id?: unknown }> } | null)?.data;
    const ids = Array.isArray(data)
      ? data.flatMap((m) => (typeof m?.id === "string" && m.id.length > 0 ? [m.id] : []))
      : [];
    return ids.length === 0 ? fallback({ kind: "empty" }) : { models: Array.from(new Set(ids)), source: "live" };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fallback({ kind: "unreachable", detail: controller.signal.aborted ? `timed out after ${timeoutMs}ms` : message });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The `account` option the ChatGPT subscription helpers take: a further
 * `openai-codex` account names itself; the first account and every other type
 * pass nothing, so their calls stay as they were.
 */
export function codexAccountOption(id: string, type: string): { account?: string } {
  return type === "openai-codex" && id !== type ? { account: id } : {};
}

/**
 * Resolve the model list for a picker entry: registry OpenAI-compat providers
 * ALWAYS hit live `/models` when the network is available (Bearer key from
 * `env` when required); ollama/anthropic/fake keep their already-detected list.
 * Never throws.
 */
export async function resolveModelsForPicker(
  fetchFn: typeof fetch,
  provider: { name: string; models: string[]; baseUrl?: string; envKey?: string },
  env: Record<string, string | undefined> = process.env,
  opts?: { timeoutMs?: number; configDir?: string },
): Promise<ModelsResolveResult> {
  const type = providerTypeOf(provider.name, opts?.configDir);
  if (type === "openai-codex") return fetchOpenAiCodexModels(fetchFn, { ...opts, ...codexAccountOption(provider.name, type) });
  const compat = providerByName(provider.name, opts?.configDir);
  // A further account reads only its own credential, never the first account's.
  const credentials = accountCredentialEnv(provider.name, envWithSavedApiKeys(env, opts?.configDir), opts?.configDir);
  if (compat === undefined && type === "anthropic") {
    // Native Anthropic: its own /v1/models with x-api-key. No key -> keep the curated list
    // (the same answer as before); a key -> the live list, never the stale curated one.
    const raw = credentials[provider.envKey ?? "ANTHROPIC_API_KEY"];
    if (typeof raw !== "string" || raw.length === 0) return { models: [...provider.models], source: "fallback" };
    return fetchAnthropicModels(fetchFn, raw, opts?.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {});
  }
  if (compat === undefined) {
    return { models: [...provider.models], source: "fallback" };
  }
  const envKey = provider.envKey ?? compat.envKey;
  const raw = envKey === undefined ? undefined : credentials[envKey];
  const apiKey = typeof raw === "string" && raw.length > 0 ? raw : compat.apiKey;
  return fetchOpenAiCompatModelsDetailed(
    fetchFn,
    { ...compat, ...(provider.baseUrl !== undefined ? { baseUrl: provider.baseUrl } : {}) },
    apiKey,
    opts,
  );
}


// --- balance ----------------------------------------------------------------

/** Normalized provider balance (null when the provider has no balance API). */
export interface ProviderBalance {
  /** Currency code the amounts are in (e.g. "USD"). */
  currency: string;
  /** Total balance available to spend. */
  total: number;
  /** Amount already spent (OpenRouter). Undefined when not reported. */
  used?: number;
  /** Amount remaining after spend (OpenRouter). Undefined when not reported. */
  remaining?: number;
  /** True when the response was provider-reported (vs. a default). */
  exact: boolean;
}

/** Network timeout for balance probes (a slow endpoint must not hang the UI). */
export const BALANCE_FETCH_TIMEOUT_MS = 8_000;

/** Look up a registry provider that exposes a balance endpoint, by name (an account id resolves to its type's entry). */
export function balanceCapableProvider(name: string, dir?: string): OpenAiCompatProvider | undefined {
  const provider = providerByName(name, dir);
  if (provider === undefined || provider.balancePath === undefined || provider.balanceKind === undefined) {
    return undefined;
  }
  return provider;
}

function parseDeepSeekBalance(body: unknown): ProviderBalance | undefined {
  if (typeof body !== "object" || body === null) {
    return undefined;
  }
  const infos = (body as { balance_infos?: unknown }).balance_infos;
  if (!Array.isArray(infos)) {
    return undefined;
  }
  for (const info of infos) {
    if (typeof info !== "object" || info === null) {
      continue;
    }
    const total = Number((info as { total_balance?: unknown }).total_balance);
    if (Number.isFinite(total)) {
      const currency = String((info as { currency?: unknown }).currency ?? "USD");
      return { currency, total, exact: true };
    }
  }
  return undefined;
}

/**
 * Parse `GET /v1/key`'s response: the spending LIMIT configured on the key
 * actually in use, and how much of it remains. `data.limit` is `null` when
 * the key has no cap ("unlimited") — there is then no per-key budget to
 * report, and `undefined` here tells {@link fetchProviderBalance} to fall
 * back to {@link parseOpenRouterCreditsBalance}.
 *
 * Verified live against openrouter.ai (2026-09-25): `{ data: { limit,
 * limit_remaining, usage, ... } }` — no `credits` wrapper, and no `currency`
 * field (OpenRouter is always USD). The PREVIOUS parser read
 * `body.credits.{total,used,remaining}`, which matches neither this nor the
 * `/v1/credits` shape below — it silently returned `undefined` on every real
 * response (flow 309 review, finding 1).
 */
function parseOpenRouterKeyBalance(body: unknown): ProviderBalance | undefined {
  if (typeof body !== "object" || body === null) {
    return undefined;
  }
  const data = (body as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) {
    return undefined;
  }
  const limit = (data as { limit?: unknown }).limit;
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    // null (unlimited) or absent — no per-key budget to report.
    return undefined;
  }
  const usage = Number((data as { usage?: unknown }).usage);
  const limitRemaining = Number((data as { limit_remaining?: unknown }).limit_remaining);
  return {
    currency: "USD",
    total: limit,
    ...(Number.isFinite(usage) ? { used: usage } : {}),
    ...(Number.isFinite(limitRemaining) ? { remaining: limitRemaining } : {}),
    exact: true,
  };
}

/**
 * Parse `GET /v1/credits`'s response: the account's total purchased credits
 * and lifetime usage. Verified live (2026-09-25): `{ data: { total_credits,
 * total_usage } }`. Used as OpenRouter's balance ONLY when the key has no
 * spending limit — with no cap, the account's remaining funds ARE what
 * "balance" means, since the key can spend all of it.
 */
function parseOpenRouterCreditsBalance(body: unknown): ProviderBalance | undefined {
  if (typeof body !== "object" || body === null) {
    return undefined;
  }
  const data = (body as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) {
    return undefined;
  }
  const totalCredits = Number((data as { total_credits?: unknown }).total_credits);
  if (!Number.isFinite(totalCredits)) {
    return undefined;
  }
  const totalUsage = Number((data as { total_usage?: unknown }).total_usage);
  const remaining = Number.isFinite(totalUsage) ? totalCredits - totalUsage : undefined;
  return {
    currency: "USD",
    total: totalCredits,
    ...(Number.isFinite(totalUsage) ? { used: totalUsage } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    exact: true,
  };
}

/**
 * Largest a balance-endpoint response body may be before it is refused
 * rather than parsed — the same defence {@link MODELS_RESPONSE_BODY_LIMIT_BYTES}
 * gives `/models` (flow 309 review, finding 5). A real balance payload here
 * is well under 2 KB (OpenRouter's `/v1/key`/`/v1/credits`, DeepSeek's
 * `/user/balance`); 1 MB is far above that and far below what would matter
 * for memory.
 */
export const BALANCE_RESPONSE_BODY_LIMIT_BYTES = 1_000_000;

/**
 * Fetch the current balance for a provider that exposes a balance endpoint.
 * Returns `undefined` for providers without one, on network error, or on a
 * non-2xx / malformed / oversized response. Never throws.
 *
 * OpenRouter is a two-call case (flow 309 review, finding 1): `/v1/key` (the
 * registry's `balancePath`) is tried first for the key's own spending limit;
 * only when that key has NO limit (`data.limit: null`) does this fall back
 * to `/v1/credits` for the account's total funds. Every other `balanceKind`
 * makes exactly one request, as before.
 */
export async function fetchProviderBalance(
  fetchFn: typeof fetch,
  provider: OpenAiCompatProvider,
  apiKey?: string,
  opts?: { timeoutMs?: number },
): Promise<ProviderBalance | undefined> {
  if (provider.balancePath === undefined || provider.balanceKind === undefined) {
    return undefined;
  }
  const timeoutMs = opts?.timeoutMs ?? BALANCE_FETCH_TIMEOUT_MS;
  const fetchBalanceBody = async (balancePath: string): Promise<unknown | undefined> => {
    const url = `${provider.baseUrl.replace(/\/+$/, "")}${balancePath}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const init: RequestInit = { signal: controller.signal };
      if (apiKey !== undefined && apiKey.length > 0) {
        init.headers = { authorization: `Bearer ${apiKey}` };
      }
      const res = await fetchFn(url, init);
      if (!res.ok) {
        return undefined;
      }
      const bounded = await boundedJsonBody(res, BALANCE_RESPONSE_BODY_LIMIT_BYTES);
      return bounded.ok ? bounded.value : undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  };

  const body = await fetchBalanceBody(provider.balancePath);
  if (body === undefined) {
    return undefined;
  }
  if (provider.balanceKind === "deepseek") {
    return parseDeepSeekBalance(body);
  }
  const keyBalance = parseOpenRouterKeyBalance(body);
  if (keyBalance !== undefined) {
    return keyBalance;
  }
  // The key has no spending limit — fall back to the account's total funds.
  const creditsBody = await fetchBalanceBody("/v1/credits");
  return creditsBody === undefined ? undefined : parseOpenRouterCreditsBalance(creditsBody);
}

/** Resolve the API key for a provider from an env-like record. */
export function providerApiKey(
  provider: OpenAiCompatProvider,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const envKey = provider.envKey;
  if (envKey === undefined) {
    return undefined;
  }
  const raw = env[envKey];
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

// ---------------------------------------------------------------------------
// Test connection / Disconnect (flow 304) — the `/connect` row buttons and
// their CLI parity (`keryx providers test`/`keryx providers remove`).
// ---------------------------------------------------------------------------

/**
 * Run the provider's live model-list probe for a "Test connection" action —
 * the exact probe `filterConnectedDetectedProviders` already runs to decide
 * whether a provider belongs in `/connect`'s list in the first place. Resolves
 * the key the same way that filter does: an env var when the registry names
 * one, else the provider's own in-file `apiKey` (custom/local providers).
 * Never throws.
 *
 * Flow 327 (AC2/AC13): `profiles`, when given, refreshes the model-profile
 * store from this SAME fetch (`fetchOpenAiCompatModelsDetailed`'s opt-in
 * `refreshProfiles`) and — via `profiles.onSummary` — reports what changed
 * (added/changed/newly-unavailable counts) for the `/connect` `[Test]` result
 * and `keryx providers test`'s CLI output to mention (AC13). Omitted (the
 * default — every pre-flow-327 caller/test), this is byte-identical to
 * before: no profile refresh, no disk write.
 */
export async function testProviderConnection(
  provider: OpenAiCompatProvider,
  fetchFn: typeof fetch = globalThis.fetch,
  env: Record<string, string | undefined> = process.env,
  profiles?: ProfileRefreshOpts,
): Promise<ModelsResolveResult> {
  const dir = profiles?.dir;
  const type = providerTypeOf(provider.name, dir);
  if (type === "openai-codex") return fetchOpenAiCodexModels(fetchFn, {
    refreshCatalogVersion: true,
    ...(dir !== undefined ? { configDir: dir } : {}),
    ...codexAccountOption(provider.name, type),
  });
  // A further account reads only its own credential, never the first account's.
  const credentials = accountCredentialEnv(provider.name, envWithSavedApiKeys(env, dir), dir);
  if (provider === ANTHROPIC_PICKER || (type === "anthropic" && provider.name !== type)) {
    return fetchAnthropicModels(fetchFn, credentials[ANTHROPIC_PICKER.envKey ?? "ANTHROPIC_API_KEY"], { timeoutMs: MODELS_FETCH_TIMEOUT_MS });
  }
  const apiKey = providerApiKey(provider, credentials) ?? provider.apiKey;
  return fetchOpenAiCompatModelsDetailed(fetchFn, provider, apiKey, {
    timeoutMs: MODELS_FETCH_TIMEOUT_MS,
    ...(profiles !== undefined ? { refreshProfiles: profiles } : {}),
  });
}

/**
 * Every OTHER provider (built-in or custom) whose OWN credential lives in the
 * SAME env var as `envKey` — e.g. built-in `zai`/`zai-coding` both read
 * `ZAI_API_KEY` (flow 304 review finding #2: disconnecting one silently
 * disconnected the other, with no warning). Generic over whatever provider
 * list is handed in — never special-cased by name — so it covers a custom
 * provider that happens to share a built-in's env var the same way it covers
 * two built-ins. Pure; `providers` is normally `allOpenAiCompatProviders(dir)`.
 */
export function providersSharingEnvKey(
  envKey: string,
  excludeName: string,
  providers: readonly OpenAiCompatProvider[],
): string[] {
  return providers
    .filter((p) => p.envKey === envKey && p.name !== excludeName)
    .map((p) => p.name)
    .sort();
}

/** The confirmation/result phrase naming `sharedWith`, or `undefined` when nothing is shared. */
export function sharedCredentialWarning(sharedWith: readonly string[], envKey: string | undefined): string | undefined {
  if (sharedWith.length === 0 || envKey === undefined) return undefined;
  return `this also disconnects ${sharedWith.join(", ")} (same ${envKey})`;
}

/**
 * Why a provider's credential cannot be resolved to a single owned artifact —
 * or can, naming which one Disconnect must remove.
 *
 * - `custom`: an `llm-providers.json` entry (`removeCustomCompatProvider`),
 *   together with any saved `baseUrls`/`modelParams` override for it.
 * - `oauth-grant`: a device-code/PKCE grant in `auth.json` (`logoutProvider` —
 *   LOCAL delete only; it does not call a vendor revoke endpoint, see
 *   `logoutProvider`'s own doc and `docs/docs/cli-reference.md`). `envKey`
 *   (when the grant maps onto one, via `oauthEnvKeyFor`) is the var
 *   `envWithOAuthAccess` copied the access token onto (e.g. `grok` →
 *   `XAI_API_KEY`) — flow 304 review finding #1: this used to go unnoticed by
 *   `process.env`, so the NEXT `/connect` misclassified the just-disconnected
 *   provider as `env-var-only` and told the operator to unset a variable
 *   keryx itself had set.
 * - `saved-api-key`: a key keryx itself saved under `apiKeys[envKey]` in
 *   `auth.json` (`removeApiKey`).
 * - `env-var-only`: the provider's env var IS set, but not by keryx (absent
 *   from `savedCredentialEnvKeys()`/`apiKeys`) — the operator exported it in
 *   their own shell. Not removable: unsetting a live process's env would
 *   silently reappear on the next launch, which is worse than refusing.
 * - `no-credential`: nothing keryx holds for this provider (a keyless local
 *   provider, e.g. `rapid-mlx`, or a name with no saved credential at all).
 */
export type ProviderConnectionKind = "custom" | "oauth-grant" | "saved-api-key" | "env-var-only" | "no-credential";

export interface ProviderConnectionClassification {
  kind: ProviderConnectionKind;
  /** Present for `saved-api-key`/`env-var-only`/`oauth-grant` (when mapped): the env var carrying the key. */
  envKey?: string;
  /** Every OTHER provider sharing that same env var (flow 304 review finding #2). Always present; empty when none. */
  sharedWith: string[];
}

/**
 * Classify how (if at all) `name`'s credential is held, in the SAME order
 * Disconnect must check it: a custom provider's file entry outranks a
 * same-named built-in (matches `allOpenAiCompatProviders`'s own precedence —
 * a custom `name` colliding with a built-in is excluded from
 * `customCompatProviders`, so this order never double-classifies one name).
 * Pure; never throws.
 */
export function classifyProviderConnection(
  name: string,
  env: Record<string, string | undefined> = process.env,
  dir?: string,
): ProviderConnectionClassification {
  if (customCompatProviders(dir).some((p) => p.name === name)) {
    return { kind: "custom", sharedWith: [] };
  }
  if (isFurtherAccount(name, dir)) return classifyFurtherAccount(name, dir);
  if (name !== "openai" && loadOAuthGrant(name, dir) !== undefined) {
    const envKey = oauthEnvKeyFor(name);
    const sharedWith = envKey === undefined ? [] : providersSharingEnvKey(envKey, name, allOpenAiCompatProviders(dir));
    return { kind: "oauth-grant", ...(envKey !== undefined ? { envKey } : {}), sharedWith };
  }
  const registry = providerByName(name, dir);
  const envKey = registry?.envKey ?? (name === "anthropic" ? "ANTHROPIC_API_KEY" : undefined);
  if (envKey === undefined) {
    return { kind: "no-credential", sharedWith: [] };
  }
  const sharedWith = providersSharingEnvKey(envKey, name, allOpenAiCompatProviders(dir));
  if (loadShellConfig(dir).apiKeys?.[envKey] !== undefined) {
    return { kind: "saved-api-key", envKey, sharedWith };
  }
  const raw = env[envKey];
  if (typeof raw === "string" && raw.length > 0) {
    return { kind: "env-var-only", envKey, sharedWith };
  }
  return { kind: "no-credential", sharedWith: [] };
}

/** An account other than the first of its type: it has a stored record whose type is not its id. */
function isFurtherAccount(name: string, dir?: string): boolean {
  return providerTypeOf(name, dir) !== name;
}

/**
 * A further account holds its credential in its own record or grant, never in
 * a shared env var: nothing is shared, and nothing in `process.env` is its.
 */
function classifyFurtherAccount(name: string, dir?: string): ProviderConnectionClassification {
  if (loadOAuthGrant(name, dir) !== undefined) return { kind: "oauth-grant", sharedWith: [] };
  // Over an empty env, the only value `accountCredentialEnv` can set is the account's own key.
  const ownKey = Object.values(accountCredentialEnv(name, {}, dir)).some((value) => value !== undefined && value.length > 0);
  return { kind: ownKey ? "saved-api-key" : "no-credential", sharedWith: [] };
}

/**
 * Remove a further account: its record, key, grant and endpoint, through
 * `removeProviderAccount` — that id only, never the first account's or a
 * sibling's. A failed write is reported, not thrown.
 */
function disconnectFurtherAccount(
  name: string,
  classification: ProviderConnectionClassification,
  dir?: string,
): DisconnectProviderResult {
  try {
    removeProviderAccount(name, dir);
    removeProviderModelParams(name, dir);
  } catch (error) {
    const reason = error instanceof ProviderAccountError ? error.message : `could not remove ${name}`;
    return { ok: false, kind: classification.kind, reason, sharedWith: [] };
  }
  return { ok: true, kind: classification.kind, sharedWith: [] };
}

export interface DisconnectProviderResult {
  ok: boolean;
  kind: ProviderConnectionKind;
  /** Set on `ok: false` (env-var-only) and as an informational note on `no-credential`. */
  reason?: string;
  /** Every OTHER provider this disconnect ALSO affected, sharing the same env var. Always present. */
  sharedWith: string[];
}

/**
 * Disconnect one provider: remove exactly the credential
 * {@link classifyProviderConnection} says it owns, and nothing belonging to a
 * sibling provider'S OWN storage. Also clears `process.env[envKey]` for THIS
 * process when (and only when) the removed key is one keryx itself loaded
 * into it (`savedCredentialEnvKeys()`) — an operator-exported var is never
 * touched, in `env-var-only` or any other branch. This covers BOTH a saved
 * API key and an OAuth grant's mapped env var (flow 304 review finding #1).
 * A shared env var (finding #2) is, by construction, actually removed for
 * every provider in `sharedWith` too — one `apiKeys[envKey]`/env entry serves
 * all of them — `sharedWith` is reported so a caller can say so BEFORE and
 * AFTER acting, not because a second removal is needed. Best-effort; never
 * throws.
 */
export function disconnectProvider(
  name: string,
  env: Record<string, string | undefined> = process.env,
  dir?: string,
): DisconnectProviderResult {
  const classification = classifyProviderConnection(name, env, dir);
  if (classification.kind !== "custom" && isFurtherAccount(name, dir)) {
    return disconnectFurtherAccount(name, classification, dir);
  }
  switch (classification.kind) {
    case "custom":
      removeCustomCompatProvider(name, dir);
      removeProviderBaseUrl(name, dir);
      removeProviderModelParams(name, dir);
      return { ok: true, kind: "custom", sharedWith: classification.sharedWith };
    case "oauth-grant": {
      logoutProvider(name, dir);
      const envKey = classification.envKey;
      if (envKey !== undefined && savedCredentialEnvKeys().has(envKey)) {
        delete process.env[envKey];
      }
      return { ok: true, kind: "oauth-grant", sharedWith: classification.sharedWith };
    }
    case "saved-api-key": {
      const envKey = classification.envKey!;
      removeApiKey(envKey, dir);
      if (savedCredentialEnvKeys().has(envKey)) {
        delete process.env[envKey];
      }
      return { ok: true, kind: "saved-api-key", sharedWith: classification.sharedWith };
    }
    case "env-var-only":
      return {
        ok: false,
        kind: "env-var-only",
        reason: `set via ${classification.envKey} in your environment — unset ${classification.envKey} in your shell to disconnect`,
        sharedWith: classification.sharedWith,
      };
    case "no-credential":
      return {
        ok: true,
        kind: "no-credential",
        reason: "no saved credential for this provider — nothing to remove",
        sharedWith: classification.sharedWith,
      };
  }
}

// ---------------------------------------------------------------------------
// `keryx providers` — what is configured, and whether review can cross families
// ---------------------------------------------------------------------------

/**
 * The providers the operator has actually CONFIGURED (flow 207, AC9).
 *
 * "Configured" is not "listed". `OPENAI_COMPAT_PROVIDERS` is a picker menu — a
 * built-in with no credential is an offer, not a capability, and counting it
 * would let `keryx providers cross-family` report a second family that cannot be
 * reached. So a built-in qualifies only when a key resolves (env, or one
 * `keryx shell` persisted) or when it needs none; a custom entry in
 * `llm-providers.json` always qualifies, because writing it there IS the
 * operator's act.
 *
 * There is no second registry here: `allOpenAiCompatProviders` already merges
 * the built-ins with this project's `llm-providers.json` loader, and this
 * function only filters it.
 */
export function configuredProviders(
  env: Record<string, string | undefined> = process.env,
  dir?: string,
): ConfiguredProvider[] {
  const customNames = new Set(customCompatProviders(dir).map((provider) => provider.name));
  return allOpenAiCompatProviders(dir)
    .filter((provider) => {
      if (customNames.has(provider.name)) return true;
      if (provider.requiresApiKey === false) return true;
      return providerApiKey(provider, env) !== undefined || provider.apiKey !== undefined;
    })
    .filter((provider) => isProviderPlatformSupported(provider))
    .map((provider) => ({ name: provider.name, models: provider.models }))
    .concat(loadOAuthGrant("openai-codex", dir) === undefined ? [] : [{ name: "openai-codex", models: [...OPENAI_CODEX_PICKER.models] }])
    .concat(configuredFurtherAccounts(dir));
}

/**
 * The further accounts that hold a credential of their own, of the types
 * {@link configuredProviders} lists (registry types and `openai-codex`): an
 * account with no key or grant is an offer, not a capability.
 */
function configuredFurtherAccounts(dir?: string): Array<{ name: string; models: string[] }> {
  const out: Array<{ name: string; models: string[] }> = [];
  for (const account of listProviderAccounts(dir)) {
    if (account.id === account.type) continue;
    const entry = account.type === "openai-codex" ? connectionProviderByName(account.id, dir) : providerByName(account.id, dir);
    if (entry === undefined || !isProviderPlatformSupported(entry)) continue;
    const held = account.type === "openai-codex"
      ? loadOAuthGrant(account.id, dir) !== undefined
      : providerApiKey(entry, accountCredentialEnv(account.id, {}, dir)) !== undefined;
    if (held) out.push({ name: account.id, models: [...entry.models] });
  }
  return out;
}

/** Seams for `keryx providers test`/`keryx providers remove` tests: production passes none. */
export interface ProvidersCommandDeps {
  /** Injected fetch for `test` (never a real network call in a test). */
  readonly fetch?: typeof fetch;
  /** Injected env for `test`/`remove` key resolution. Default `process.env`. */
  readonly env?: Record<string, string | undefined>;
  /** Config dir `test`/`remove` read/write against. Default the real one. */
  readonly dir?: string;
  /** Confirmation prompt for `remove`. Default: a real TTY `y/N` prompt (`../lib/prompt`'s `confirm`). */
  readonly confirm?: (question: string, defaultValue?: boolean) => Promise<boolean>;
  /** `add`: whether stdin is a terminal. Default `process.stdin.isTTY === true`. */
  readonly stdinIsTTY?: boolean;
  /**
   * `add`: read an API key — piped on stdin (`--key-stdin`) or typed at a prompt
   * without echo. Default {@link readApiKeyInput}. The key is never printed or logged.
   */
  readonly readKey?: (source: ApiKeySource, question: string) => Promise<string>;
  /** `add` of a device-code type: seams of the delegated `keryx auth login <type> --new`. `dir` defaults to this `dir`. */
  readonly login?: AuthCommandDeps;
}

/** Where `keryx providers add` reads an API key from. */
export type ApiKeySource = "stdin" | "prompt";

// ---------------------------------------------------------------------------
// Accounts in provider rows (flow 542)
// ---------------------------------------------------------------------------

/** An account as listing surfaces name it. Never carries the key. */
export interface ProviderAccountRef {
  id: string;
  name: string;
  type: string;
}

/**
 * `{ id, name, type }` of `id` when its row names an account: a further
 * account, or a first account renamed away from its id. `undefined` for every
 * other id, whose row stays exactly as it was before accounts existed.
 */
export function providerAccountRef(id: string, dir?: string): ProviderAccountRef | undefined {
  const type = providerTypeOf(id, dir);
  const name = providerAccountName(id, dir);
  return type === id && name === id ? undefined : { id, name, type };
}

/** A row's subject: `<id>  <name>  (<type>)`, `<id>  (<type>)` while the name is the id, or the bare id for a non-account. */
export function formatAccountRow(id: string, dir?: string): string {
  const ref = providerAccountRef(id, dir);
  if (ref === undefined) return id;
  return ref.name === ref.id ? `${ref.id}  (${ref.type})` : `${ref.id}  ${ref.name}  (${ref.type})`;
}

/** `row` with `account: { id, name, type }` added when `id` is an account; `row` itself otherwise (byte-identical JSON). */
export function withAccountRef<T extends object>(row: T, id: string, dir?: string): T | (T & { account: ProviderAccountRef }) {
  const account = providerAccountRef(id, dir);
  return account === undefined ? row : { ...row, account };
}

/** Positional words of `args`: flags are dropped, and so is the value that follows a value flag. */
export function positionalArgs(args: readonly string[], valueFlags: readonly string[] = []): string[] {
  const words: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    if (argument.startsWith("--")) {
      if (valueFlags.includes(argument)) index += 1;
      continue;
    }
    words.push(argument);
  }
  return words;
}

function failCommand(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

/**
 * `keryx providers` — reporting over the provider configuration, plus the
 * `test`/`remove` actions (flow 304) that give CLI parity with the `/connect`
 * row buttons. `list`/`cross-family` stay read-only/network-free (AC8);
 * `test` makes exactly one network call, and `remove` writes to disk only
 * after confirmation.
 */
export async function providersCommand(args: string[], deps: ProvidersCommandDeps = {}): Promise<void> {
  const command = args[0];
  if (command === "--help" || command === "-h") {
    printProvidersHelp();
    return;
  }
  if (!command) {
    // Flow 353 AC7: bare `keryx providers` prints the status summary, not
    // usage — the same split `keryx mcp`/`keryx dash` already make between
    // "no verb at all" (run the obvious default) and "asked for --help"
    // (print usage). `providers --help` above is unchanged.
    await runProvidersStatus([], deps);
    return;
  }
  if (command === "list") {
    runProvidersList(args.slice(1), deps);
    return;
  }
  if (command === "status") {
    await runProvidersStatus(args.slice(1), deps);
    return;
  }
  if (command === "cross-family") {
    runCrossFamily(args.slice(1));
    return;
  }
  if (command === "test") {
    await runProvidersTest(args.slice(1), deps);
    return;
  }
  if (command === "remove") {
    await runProvidersRemove(args.slice(1), deps);
    return;
  }
  if (command === "add") {
    await runProvidersAdd(args.slice(1), deps);
    return;
  }
  if (command === "rename") {
    runProvidersRename(args.slice(1), deps);
    return;
  }
  console.error(`Unknown providers command: ${command}`);
  printProvidersHelp();
  process.exitCode = 1;
}

/** `keryx providers test <name> [--json]` — the CLI form of the `[Test]` row button. */
async function runProvidersTest(args: string[], deps: ProvidersCommandDeps): Promise<void> {
  const name = args[0];
  if (name === undefined || name === "--help" || name === "-h") {
    console.error("Usage: keryx providers test <name> [--json]");
    process.exitCode = 1;
    return;
  }
  const dir = deps.dir;
  const provider = connectionProviderByName(name, dir);
  if (provider === undefined) {
    console.error(`Unknown provider: ${name}`);
    process.exitCode = 1;
    return;
  }
  const env = deps.env ?? envWithOAuthAccess(envWithSavedApiKeys(process.env, dir));
  const fetchFn = deps.fetch ?? globalThis.fetch;
  // Flow 327 (AC2/AC13): the SAME `dir` test seam `updateProviderCatalogEntry`
  // below already uses — a test that isolates the catalog cache isolates the
  // profile store too, with no new seam to add.
  let profileSummary: ProfileRefreshSummary | undefined;
  const result = await testProviderConnection(provider, fetchFn, env, {
    ...(dir !== undefined ? { dir } : {}),
    onSummary: (s) => {
      profileSummary = s;
    },
  });
  const label = providerAccountRef(name, dir) !== undefined ? formatAccountRow(name, dir) : provider.label ?? provider.name;
  // Flow 309 (AC3): `providers test`/the `[Test]` row button keep the SAME
  // on-disk catalog cache `/routing`, `/connect` and `providers status` read
  // current for THIS one provider, without a full re-refresh of every other
  // connected provider. `updateProviderCatalogEntry` is itself best-effort
  // (never throws) — awaited anyway so the write is deterministic rather
  // than a fire-and-forget task that could outlive a caller's temp dir
  // (tests) or the process (CLI).
  const catalogStatus = classifyModelsStatus(result);
  const apiKeyForBalance = providerApiKey(provider, accountCredentialEnv(name, env, dir)) ?? provider.apiKey;
  const catalogBalance =
    balanceCapableProvider(name, dir) !== undefined
      ? await fetchProviderBalance(fetchFn, provider, apiKeyForBalance, { timeoutMs: BALANCE_FETCH_TIMEOUT_MS }).catch(() => undefined)
      : undefined;
  const catalogEntry: ProviderCatalogEntry = {
    name,
    status: catalogStatus,
    models: catalogStatus === "ok" ? result.models : [],
    fallbackModels: [...provider.models],
    fetchedAt: new Date().toISOString(),
    ...(provider.label !== undefined ? { label: provider.label } : {}),
    ...(catalogBalance !== undefined ? { balance: catalogBalance } : {}),
  };
  await updateProviderCatalogEntry(catalogEntry, dir);
  if (args.includes("--json")) {
    console.log(
      JSON.stringify(
        withAccountRef(
          {
            provider: name,
            ok: result.source === "live",
            models: result.models.length,
            failure: result.failure ?? null,
            ...(profileSummary !== undefined ? { profiles: profileSummary } : {}),
          },
          name,
          dir,
        ),
        null,
        2,
      ),
    );
    if (result.source !== "live") process.exitCode = 1;
    return;
  }
  if (result.source === "live") {
    console.log(`${label}: ok — ${result.models.length} model(s)${formatProfileSummarySuffix(profileSummary)}`);
    return;
  }
  console.log(modelsFailureLine(label, result.failure ?? { kind: "empty" }));
  process.exitCode = 1;
}

/** AC13 — `", 3 added, 1 changed, 1 now unavailable"` (only the non-zero counts, in that order), or `""` when there is nothing to mention. */
export function formatProfileSummarySuffix(summary: ProfileRefreshSummary | undefined): string {
  if (summary === undefined) return "";
  const parts: string[] = [];
  if (summary.added > 0) parts.push(`${summary.added} added`);
  if (summary.changed > 0) parts.push(`${summary.changed} changed`);
  if (summary.unavailable > 0) parts.push(`${summary.unavailable} now unavailable`);
  return parts.length === 0 ? "" : ` (profiles: ${parts.join(", ")})`;
}

/** `keryx providers remove <name> [--yes] [--json]` — the CLI form of the `[Disconnect]` row button. */
async function runProvidersRemove(args: string[], deps: ProvidersCommandDeps): Promise<void> {
  const name = args[0];
  if (name === undefined || name === "--help" || name === "-h") {
    console.error("Usage: keryx providers remove <name> [--yes] [--json]");
    process.exitCode = 1;
    return;
  }
  const dir = deps.dir;
  const env = deps.env ?? process.env;
  const json = args.includes("--json");
  // flow 304 review finding #3: an unknown name used to report success and
  // exit 0. Validate the SAME way `test` does, before even asking to confirm.
  // A stored further account is known even when its type has no registry entry
  // (a gemini account), so it can always be removed.
  if (connectionProviderByName(name, dir) === undefined && providerTypeOf(name, dir) === name) {
    if (json) {
      console.log(JSON.stringify({ provider: name, ok: false, reason: "unknown provider" }, null, 2));
    } else {
      console.error(`Unknown provider: ${name}`);
    }
    process.exitCode = 1;
    return;
  }
  // Classified BEFORE confirming (flow 304 review finding #2) so the
  // confirmation prompt can name every provider this ALSO disconnects —
  // `disconnectProvider` re-classifies internally too, which is fine: this
  // read is pure and cheap, and the two must agree since nothing external
  // can change the classification between this call and the actual removal
  // (a CLI invocation is single-threaded, unlike the TUI's own arm/confirm
  // gap, which re-classifies at confirm time for the same reason).
  const classification = classifyProviderConnection(name, env, dir);
  const warning = sharedCredentialWarning(classification.sharedWith, classification.envKey);
  // Read before removal: removing a further account deletes the record that names it.
  const account = providerAccountRef(name, dir);
  const subject = account === undefined ? `"${name}"` : formatAccountRow(name, dir);
  const yes = args.includes("--yes");
  const confirmFn = deps.confirm ?? ttyConfirm;
  const question =
    warning === undefined
      ? `Disconnect provider ${subject} and remove its saved credential?`
      : `Disconnect provider ${subject} and remove its saved credential? Note: ${warning}.`;
  const confirmed = yes || (await confirmFn(question, false));
  if (!confirmed) {
    if (json) {
      console.log(
        JSON.stringify(
          {
            provider: name,
            ok: false,
            reason: "not confirmed",
            sharedWith: classification.sharedWith,
            ...(account !== undefined ? { account } : {}),
          },
          null,
          2,
        ),
      );
    } else {
      console.log("keryx providers remove: not confirmed — nothing was changed.");
    }
    if (!yes && !process.stdin.isTTY && deps.confirm === undefined) process.exitCode = 1;
    return;
  }
  const result = disconnectProvider(name, env, dir);
  if (json) {
    console.log(
      JSON.stringify(
        {
          provider: name,
          ok: result.ok,
          kind: result.kind,
          sharedWith: result.sharedWith,
          reason: result.reason ?? null,
          ...(account !== undefined ? { account } : {}),
        },
        null,
        2,
      ),
    );
    if (!result.ok) process.exitCode = 1;
    return;
  }
  if (!result.ok) {
    console.log(`keryx providers remove: ${subject} not removed — ${result.reason}`);
    process.exitCode = 1;
    return;
  }
  const sharedNote = sharedCredentialWarning(result.sharedWith, classification.envKey);
  console.log(
    `keryx providers remove: ${subject} disconnected (${result.kind}).${sharedNote !== undefined ? ` Note: ${sharedNote}.` : ""}${result.reason !== undefined ? ` ${result.reason}` : ""}`,
  );
}

/**
 * `keryx providers status [--json] [--refresh]` (flow 309, AC7): the live
 * provider catalog — per connected provider, its status, model count and
 * balance (when known), and the age of that reading. `--refresh` forces a
 * fresh probe of every connected provider (bypasses the cache's TTL,
 * mirroring `providers test`'s single-provider probe but for all of them);
 * without it, a fresh cache answers immediately and only a stale/missing one
 * triggers a probe (AC3).
 */
async function runProvidersStatus(args: string[], deps: ProvidersCommandDeps): Promise<void> {
  const dir = deps.dir;
  const env = deps.env ?? envWithOAuthAccess(envWithSavedApiKeys(process.env, dir));
  const fetchFn = deps.fetch ?? globalThis.fetch;
  // Dynamic import: `../harness/provider-catalog.ts` imports THIS module
  // (`fetchOpenAiCompatModelsDetailed`/`fetchProviderBalance`/…) to do the
  // actual probing — a static import here would be a real circular edge.
  // `provider-catalog-cache.ts` (statically imported above) has no such
  // cycle, which is why `classifyModelsStatus`/`updateProviderCatalogEntry`
  // come from there instead.
  const { loadOrRefreshProviderCatalog } = await import("../harness/provider-catalog");
  const catalog = await loadOrRefreshProviderCatalog(
    { fetch: fetchFn, env, ...(dir !== undefined ? { dir } : {}) },
    { force: args.includes("--refresh") },
  );
  const rows = Object.values(catalog.providers).sort((a, b) => a.name.localeCompare(b.name));

  if (args.includes("--json")) {
    const providers = rows.map((row) => withAccountRef(row, row.name, dir));
    console.log(JSON.stringify({ fetchedAt: catalog.fetchedAt, providers }, null, 2));
    return;
  }

  console.log("# provider catalog");
  console.log("");
  if (rows.length === 0) {
    console.log("none — no provider is connected. Run `keryx providers list` to see what a credential would unlock.");
    return;
  }
  for (const row of rows) {
    const label = row.label ?? row.name;
    const modelsNote =
      row.status === "ok"
        ? `${row.models.length} model(s)`
        : row.status === "auth-failed"
          ? "no models (credential rejected)"
          : row.fallbackModels.length > 0
            ? `${row.fallbackModels.length} model(s) (offline list)`
            : "no models";
    const balanceNote =
      row.balance !== undefined ? ` · balance ${formatCatalogBalance(row.balance)}` : "";
    const subject = providerAccountRef(row.name, dir) !== undefined ? formatAccountRow(row.name, dir) : `${row.name} (${label})`;
    console.log(`- ${subject}: ${row.status} — ${modelsNote}${balanceNote} · fetched ${formatCatalogAge(row.fetchedAt)}`);
  }
}

/** `$6.19` / `€12.00` — mirrors `src/tui/balance-panel.ts`'s `formatBalance` for the CLI's own text output (kept separate: that module lives in the TUI's client zone and this is an adapter command). */
function formatCatalogBalance(balance: ProviderCatalogEntry["balance"]): string {
  if (balance === undefined) return "—";
  const amount = balance.remaining ?? balance.total;
  const symbol =
    balance.currency === "USD" ? "$" : balance.currency === "EUR" ? "€" : balance.currency === "GBP" ? "£" : `${balance.currency} `;
  return `${symbol}${amount.toFixed(2)}`;
}

function runProvidersList(args: string[], deps: ProvidersCommandDeps = {}): void {
  const dir = deps.dir;
  const env = envWithOAuthAccess(envWithSavedApiKeys(deps.env ?? process.env, dir), dir);
  // An account's family is its type's; for every other id the type is the id itself.
  const configured = configuredProviders(env, dir).map((provider) =>
    withAccountRef({ provider: provider.name, family: familyOf(providerTypeOf(provider.name, dir)) }, provider.name, dir),
  );

  if (args.includes("--json")) {
    console.log(JSON.stringify({ configured }, null, 2));
    return;
  }

  console.log("# configured providers");
  console.log("");
  if (configured.length === 0) {
    console.log("none — no built-in provider has a credential and llm-providers.json defines nothing.");
    return;
  }
  for (const entry of configured) {
    console.log(
      `- ${formatAccountRow(entry.provider, dir)}: family ${entry.family ?? "not classified (a gateway or local runner fronts many families; its individual models are classified instead)"}`,
    );
  }
}

const ADD_USAGE = "Usage: keryx providers add <type> [--name <name>] [--key-stdin]";
/** Longest API key `add` accepts; a real key is well under it. */
const MAX_API_KEY_LENGTH = 4_096;
/** How long `--key-stdin` waits for a piped key before giving up. */
const KEY_STDIN_DEADLINE_MS = 10_000;

/**
 * `keryx providers add <type> [--name <name>] [--key-stdin]` (flow 542): add a
 * further account of `type`. An API-key type reads the key from stdin
 * (`--key-stdin`) or a prompt without echo, saves the account with it, and runs
 * the live model-list check with that key; a failed check removes the account
 * again, so nothing is left behind (AC9). A device-code type runs
 * `keryx auth login <type> --new`. Refusals of the account layer
 * ({@link ProviderAccountError}) are printed as worded. The key is never printed.
 */
async function runProvidersAdd(args: string[], deps: ProvidersCommandDeps): Promise<void> {
  rejectUnknownFlags(args, ["--name", "--key-stdin"], "providers add", { valueFlags: ["--name"] });
  const [type, extra] = positionalArgs(args, ["--name"]);
  if (type === undefined || extra !== undefined) {
    failCommand(ADD_USAGE);
    return;
  }
  const dir = deps.dir;
  const name = optionValue(args, "--name");
  const keyStdin = args.includes("--key-stdin");
  if (isAccountableType(type, dir) && !catalogAllows(type, "api-key", dir)) {
    if (keyStdin) {
      failCommand(`${type} signs in with a device-code login, not an API key. Run \`keryx auth login ${type} --new\` (or this command without --key-stdin).`);
      return;
    }
    const { authLoginNewAccount } = await import("./auth");
    await authLoginNewAccount(type, name, { ...(dir !== undefined ? { dir } : {}), ...deps.login });
    return;
  }
  if (name !== undefined) {
    const check = validateAccountName(name, dir);
    if (!check.ok) {
      failCommand(check.reason);
      return;
    }
  }
  // A type that cannot have accounts reads no key: `addProviderAccount` below
  // refuses it, in the account layer's own words, before writing anything.
  let apiKey: string | undefined;
  if (isAccountableType(type, dir)) {
    const read = await readNewAccountKey(type, keyStdin, deps);
    if (!read.ok) {
      failCommand(read.reason);
      return;
    }
    apiKey = read.key;
  }
  let id: string;
  try {
    id = addProviderAccount(type, { ...(name !== undefined ? { name } : {}), ...(apiKey !== undefined ? { apiKey } : {}) }, dir);
  } catch (error) {
    if (error instanceof ProviderAccountError) {
      failCommand(error.message);
      return;
    }
    throw error;
  }
  await checkNewAccount(id, type, apiKey, deps);
}

/** Run the live check of a just-added account; on failure remove it again and say why. */
async function checkNewAccount(id: string, type: string, apiKey: string | undefined, deps: ProvidersCommandDeps): Promise<void> {
  const dir = deps.dir;
  const display = `${id} (${providerAccountName(id, dir)})`;
  const provider = connectionProviderByName(id, dir);
  if (provider === undefined) {
    console.log(`Added ${display}. Not checked: keryx has no live model-list probe for ${type}.`);
    return;
  }
  const env = deps.env ?? envWithOAuthAccess(envWithSavedApiKeys(process.env, dir), dir);
  let result: ModelsResolveResult;
  try {
    result = await testProviderConnection(provider, deps.fetch ?? globalThis.fetch, env, dir !== undefined ? { dir } : {});
  } catch (error) {
    discardNewAccount(id, dir);
    throw new Error(`the live check of ${id} failed; the account was not saved`, { cause: error });
  }
  if (result.source === "live") {
    console.log(`Added ${display}: ok — ${result.models.length} model(s).`);
    return;
  }
  const discarded = discardNewAccount(id, dir);
  const line = modelsFailureLine(display, result.failure ?? { kind: "empty" });
  // A vendor's error detail could quote the key back; it is never printed.
  console.error(apiKey === undefined ? line : line.split(apiKey).join("[key]"));
  console.error(discarded === undefined ? "No account was saved." : discarded);
  process.exitCode = 1;
}

/** Remove a just-added account; `undefined` when it is gone, else the sentence that says it is not. */
function discardNewAccount(id: string, dir?: string): string | undefined {
  try {
    removeProviderAccount(id, dir);
    return undefined;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return `${id} could not be removed (${reason}). Remove it with \`keryx providers remove ${id} --yes\`.`;
  }
}

type KeyRead = { ok: true; key: string } | { ok: false; reason: string };

/** The new account's API key, from stdin or a prompt; refused without a terminal unless `--key-stdin`. */
async function readNewAccountKey(type: string, keyStdin: boolean, deps: ProvidersCommandDeps): Promise<KeyRead> {
  const tty = deps.stdinIsTTY ?? process.stdin.isTTY === true;
  if (keyStdin && tty) {
    return { ok: false, reason: "--key-stdin reads a key piped on stdin; on a terminal, run without it to be prompted without echo." };
  }
  if (!keyStdin && !tty) {
    return { ok: false, reason: `No API key: pipe it with \`keryx providers add ${type} --key-stdin\`, or run on a terminal to be prompted.` };
  }
  let raw: string;
  try {
    raw = await (deps.readKey ?? readApiKeyInput)(keyStdin ? "stdin" : "prompt", `API key for the new ${type} account (input is hidden): `);
  } catch {
    // The reader's own error never reaches the output: it could carry what was typed.
    return { ok: false, reason: "The API key was not read; nothing was saved." };
  }
  const key = raw.trim();
  if (key.length === 0) return { ok: false, reason: "The API key is empty; nothing was saved." };
  if (key.length > MAX_API_KEY_LENGTH) return { ok: false, reason: `The API key is longer than ${MAX_API_KEY_LENGTH} characters; nothing was saved.` };
  if (hasSpaceOrControl(key)) {
    return { ok: false, reason: "The API key contains whitespace or a control character; nothing was saved." };
  }
  return { ok: true, key };
}

function hasSpaceOrControl(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || /\s/u.test(char)) return true;
  }
  return false;
}

/** Read an API key: a whole piped stdin, or a terminal prompt (on stderr) that does not echo what is typed. */
export async function readApiKeyInput(source: ApiKeySource, question: string): Promise<string> {
  if (source === "stdin") {
    const text = await readStdinBounded(KEY_STDIN_DEADLINE_MS, MAX_API_KEY_LENGTH + 2);
    if (text === null) throw new Error("stdin could not be read");
    return text;
  }
  const input = process.stdin;
  process.stderr.write(question);
  return new Promise<string>((resolve, reject) => {
    let text = "";
    const finish = (error?: Error): void => {
      input.setRawMode(false);
      input.off("data", onData);
      input.pause();
      process.stderr.write("\n");
      if (error === undefined) resolve(text);
      else reject(error);
    };
    const onData = (chunk: Buffer): void => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n" || char === "\u0004") return finish();
        if (char === "\u0003") return finish(new Error("cancelled"));
        if (char === "\u007f" || char === "\b") text = text.slice(0, -1);
        else text += char;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}

/** `keryx providers rename <id> <name>` (flow 542): rename an account, the first one of a type included. */
function runProvidersRename(args: string[], deps: ProvidersCommandDeps): void {
  rejectUnknownFlags(args, [], "providers rename");
  const [id, name, extra] = positionalArgs(args);
  if (id === undefined || name === undefined || extra !== undefined) {
    failCommand("Usage: keryx providers rename <id> <name>");
    return;
  }
  try {
    renameProviderAccount(id, name, deps.dir);
  } catch (error) {
    if (error instanceof ProviderAccountError) {
      failCommand(error.message);
      return;
    }
    throw error;
  }
  console.log(`Renamed ${id} to ${providerAccountName(id, deps.dir)}.`);
}

/**
 * `keryx providers cross-family` — the §5.4 decision, run rather than reasoned
 * about.
 *
 * ALWAYS EXITS 0 (AC11). Absence of a second provider is a normal state, and the
 * only thing that changes is the `mode` and the recorded reason. A non-zero exit
 * here would make "you have one vendor" indistinguishable from "the command
 * broke", and would turn a normal configuration into a failing gate for every
 * operator who has not signed up with two vendors.
 *
 * `--opt-in` is off by default (AC10). Running the command without it reports
 * what WOULD happen; it never enrols anybody.
 */
function runCrossFamily(args: string[]): void {
  const decision = crossFamilyReviewForSession(
    args.includes("--opt-in"),
    {
      providerId: optionValue(args, "--session-provider"),
      modelId: optionValue(args, "--session-model"),
    },
    { fromShellConfig: args.includes("--from-shell-config") },
  );

  if (args.includes("--json")) {
    console.log(JSON.stringify({ cross_family_review: decision }, null, 2));
    return;
  }
  console.log(renderCrossFamilyDecision(decision));
}

/**
 * THE SEAM. One call, for anything that needs the §5.4 decision.
 *
 * This is what the review pipeline (`src/commands/review.ts`, `src/review/**`)
 * calls to obtain the `cross_family_review` block for a round. It is defined
 * here rather than there so that the provider configuration keeps exactly one
 * reader (AC9): a caller supplies only the two things it already holds — whether
 * the operator opted in, and the session it is running on — and never enumerates
 * providers itself.
 *
 * `session` fields are optional and resolve through `resolveCallerSession`,
 * exactly as `keryx review tier` resolves its session: `KERYX_SESSION_PROVIDER`/
 * `KERYX_SESSION_MODEL`, else nothing — the selection `keryx shell` persisted
 * only with `fromShellConfig`. So the two model-selection seams compose: `review
 * tier` answers "how capable a model", this answers "whose model", and both read
 * the same session. The persisted selection is not the default because it is not
 * the caller: from Claude Code it classified a Claude-authored change as the
 * family `keryx shell` was last pointed at.
 *
 * Never throws, never makes a network call, and returns a decision with a stated
 * reason on every path.
 */
export function crossFamilyReviewForSession(
  optIn: boolean,
  session: { providerId?: string | undefined; modelId?: string | undefined } = {},
  options: { fromShellConfig?: boolean; env?: Readonly<Record<string, string | undefined>> } = {},
): CrossFamilyReviewDecision {
  const resolved = resolveCallerSession({
    flagProvider: session.providerId,
    flagModel: session.modelId,
    fromShellConfig: options.fromShellConfig,
    env: options.env,
  });
  return decideCrossFamilyReview({
    optIn,
    session: { providerId: resolved.providerId, modelId: resolved.modelId },
    configured: configuredProviders(envWithOAuthAccess(envWithSavedApiKeys())),
  });
}

/** The human form of the decision. The reason is never omitted. */
export function renderCrossFamilyDecision(decision: CrossFamilyReviewDecision): string {
  const lines: string[] = [];
  lines.push("# cross-family review");
  lines.push("");
  lines.push(`mode: ${decision.mode}`);
  lines.push(`requested: ${decision.requested ? "yes (--opt-in)" : "no"}`);
  lines.push(`author_family: ${decision.author_family ?? "not classified"}`);
  lines.push(`reviewer_family: ${decision.reviewer_family ?? "none (single-family review)"}`);
  lines.push(`reviewer_provider: ${decision.reviewer_provider ?? "none"}`);
  lines.push(`reviewer_model: ${decision.reviewer_model ?? "none"}`);
  lines.push(`candidates: ${decision.candidates.length}`);
  for (const candidate of decision.candidates) {
    lines.push(`  - ${candidate.family} via ${candidate.provider}${candidate.model === null ? "" : ` (${candidate.model})`}`);
  }
  lines.push("");
  lines.push(`reason: ${decision.reason}`);
  lines.push("");
  lines.push("## record");
  lines.push("");
  // Flow 209 AC2. This used to say "embed this block in the round's structured
  // output", which named no command and no file — and so nothing ever did. The
  // consumer now exists and is named here, because an instruction that does not
  // say WHERE is how a field ships with no reader.
  lines.push("Record it on the round, and read it back:");
  lines.push("");
  lines.push("    keryx providers cross-family --opt-in --json > cross-family.json");
  lines.push("    keryx review ingest ... --cross-family-review cross-family.json");
  lines.push("    keryx review status <review-id>   # reads it off disk and refuses a self-contradictory record");
  lines.push("");
  lines.push("A round that records nothing reports `not recorded`, which is NOT `single-family`: nobody decided.");
  lines.push("");
  lines.push("```json");
  lines.push(JSON.stringify({ cross_family_review: decision }, null, 2));
  lines.push("```");
  return lines.join("\n");
}

function printProvidersHelp(): void {
  console.log(`keryx providers

Usage:
  keryx providers list [--json]
  keryx providers status [--json] [--refresh]
  keryx providers cross-family [--opt-in] [--session-provider <id>] [--session-model <id>] [--from-shell-config] [--json]
  keryx providers test <name> [--json]
  keryx providers remove <name> [--yes] [--json]
  keryx providers add <type> [--name <name>] [--key-stdin]
  keryx providers rename <id> <name>

Commands:
  list          Providers this operator has configured, and the family of each
  status        The live catalog: per connected provider, its status (ok /
                auth failed / unreachable / timed out / no live listing),
                model count, balance when known, and how old that reading is.
                A fresh cache (keryx shell startup, /routing, or /connect
                already refreshed it) is used immediately; --refresh forces a
                fresh probe of every connected provider now
  cross-family  Whether review can run on a different model family than authored
                the change, and the record the round should carry
  test          Run this provider's live model-list probe and report ok/count
                or the failure reason. Makes ONE network call — unlike list/
                cross-family, not network-free. Also updates that provider's
                entry the catalog "status" reads
  remove        Disconnect a provider: remove its saved API key, OAuth grant,
                or custom-provider entry. Errors on an unknown name (exit 1)
                before asking anything. Asks for confirmation on a terminal;
                refuses without one unless --yes. A provider whose only
                credential is an environment variable you exported yourself
                cannot be removed — the command names the variable to unset.
                Some built-ins share one env var (e.g. zai/zai-coding both
                read ZAI_API_KEY): removing either ALSO disconnects the
                other, and both the confirmation prompt and the result name
                every provider this affects — --json lists them under
                sharedWith. Removing a further account (deepseek-2) deletes
                that account's key, login, endpoint and record only
  add           Add another account of a built-in provider type. An API-key
                type reads the key from stdin with --key-stdin, or prompts
                for it without echo on a terminal, then runs the live
                model-list check; a rejected key saves nothing. A
                device-code type (openai-codex, github-copilot) runs
                \`keryx auth login <type> --new\`. The new account's id is
                <type>-<n>; its name defaults to the id
  rename        Rename an account, the first one of a type included

Accounts appear in list, status, test and remove as \`<id>  <name>  (<type>)\`
(\`<id>  (<type>)\` while the name is the id); --json rows carry
"account": { "id", "name", "type" }.

cross-family is OPT-IN: without --opt-in it reports what would happen and
chooses single-family review. Dispatching to another provider spends tokens and
sends the change to a second vendor, which is a decision rather than an
optimisation. With no second family configured it reports single-family review
with a stated reason and exits 0 — that is a normal configuration, not an error.

Disconnecting a provider removes only keryx's LOCAL copy of its credential. It
does not revoke anything at the vendor: an OAuth grant is deleted from
auth.json only (no revoke call), and a saved API key simply stops being read —
the key itself is still valid until you revoke it yourself with the vendor.
`);
}
