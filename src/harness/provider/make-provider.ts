// Shared provider-selection factory (review-polish item B, flow 028).
//
// De-duplicates the `new AnthropicProvider|OllamaProvider|FakeProvider`
// construction switch previously copy-pasted across `src/commands/shell.ts`
// (`realMakeProvider`) and `src/commands/harness.ts` — INCLUDING the
// anthropic-without-`ANTHROPIC_API_KEY` fallback to an offline no-op
// `FakeProvider` (never a network attempt without a credential). Behavior is
// identical to both prior call sites.
//
// Pure construction: `makeProvider` only CONSTRUCTS a provider — it never calls
// `opts.fetch` (no network merely by selecting a provider). Deterministic and
// offline aside from the credential read from `opts.env ?? process.env`.
//
// Flow 183 T5: the compat-registry branch (OpenRouter/DeepSeek/Z.AI/Cerebras/
// Groq/Moonshot/Grok/…) now constructs the extracted `OpenAiCompatEngine`
// engine directly instead of the (now-thin-wrapper) `OllamaProvider`. Its
// `describe()` identity is pinned to `providerId:
// "ollama"` / Ollama's `providerRevision` — UNCHANGED from before this
// extraction (existing `make-provider.test.ts` assertions pin
// `describe().descriptor.providerId === "ollama"` for these registry
// entries; giving each its own real provider id is a separate, out-of-scope
// naming fix, not part of this pure-extraction task).
//
// Flow 542 T6: `name` may be an account id (`deepseek-2`, `openai-codex-2`).
// Construction branches on the account's TYPE (`providerTypeOf`), takes the
// credential from `accountCredentialEnv` (the account's own key, or none — never
// the first account's), hands a codex account its own grant, and builds a further
// compat account against its own endpoint when the caller passes no `baseUrl`.
import { providerByName, resolveProviderBaseUrl } from "../../commands/providers";
import { OPENAI_CODEX_PICKER } from "../../commands/subscription-models";
import { extraRequestHeaders } from "../../lib/oauth/catalog";
import { liveLoginAccess } from "../../lib/oauth/live-access";
import { ensureOpenAiCodexGrant } from "../../lib/oauth/openai-subscription";
import { accountCredentialEnv, providerTypeOf } from "../../lib/provider-accounts";
import type { ModelCapabilityProfile } from "../routing/model-capability";
import { resolveModelCapability } from "../routing/model-capability-resolve";
import { AnthropicProvider } from "./anthropic/anthropic-provider";
import { OpenAiCompatEngine, type OpenAiCompatCapabilityGrant, type OpenAiCompatProviderDeps } from "./compat/openai-compat-provider";
import { FakeProvider } from "./fake-provider";
import { storeProfileResolver } from "./reasoning-profile-resolver";
import { GeminiProvider } from "./gemini/gemini-provider";
import { OllamaProvider } from "./ollama/ollama-provider";
import { OpenAiProvider } from "./openai/openai-provider";
import { OpenAiCodexProvider, type OpenAiCodexAuthorize } from "./openai-codex/openai-codex-provider";
import type { ProviderPort } from "./types";

/** Mirrors `OllamaProvider`'s internal identity (unchanged since the flow 183 extraction). */
const OLLAMA_COMPAT_IDENTITY = {
  defaultBaseUrl: "http://localhost:11434",
  providerRevision: "ollama-2024-10-22",
  providerId: "ollama",
  providerLabel: "Ollama",
} as const;

const NATIVE_ADAPTER_NAMES: ReadonlySet<string> = new Set(["openai-codex", "anthropic", "openai", "gemini", "ollama"]);

/**
 * The provider id the adapter `makeProvider(name, …)` builds reports in `describe().descriptor`: the provider's own
 * name for a native adapter, and Ollama's for every registered OpenAI-compatible provider, which runs on that engine
 * under its identity. `undefined` for a name no adapter serves. A caller that checks a description against the
 * provider it asked for compares with this, not with the name: the name matches only for the native adapters.
 * An account id maps through its type (`openai-codex-2` -> `openai-codex`, `deepseek-2` -> `ollama`). Pure lookup:
 * constructs nothing, reads no credential — so a credential-less account, which builds the fake provider, still
 * gets its type's id here and fails a caller's identity check.
 */
export function providerDescriptorId(name: string, configDir?: string): string | undefined {
  const type = providerTypeOf(name, configDir);
  if (NATIVE_ADAPTER_NAMES.has(type)) return type;
  return providerByName(type, configDir) === undefined ? undefined : OLLAMA_COMPAT_IDENTITY.providerId;
}

/** Injected construction inputs (fetch is passed through to the network providers). */
/** Env override (seconds) for how long an OpenAI-compatible or Ollama server may send nothing before keryx gives up on it. */
export const ENV_MODEL_SILENCE_TIMEOUT = "KERYX_MODEL_SILENCE_TIMEOUT";

/** Longer than any timer can hold is no limit worth having: the value is capped at a day. */
function silenceTimeouts(env: Record<string, string | undefined>): Pick<OpenAiCompatProviderDeps, "headersTimeoutMs" | "firstByteTimeoutMs" | "idleTimeoutMs"> {
  const raw = env[ENV_MODEL_SILENCE_TIMEOUT]?.trim() ?? "";
  const seconds = /^\d+$/.test(raw) ? Number(raw) : 0;
  if (seconds <= 0) return {};
  const ms = Math.min(seconds, 86_400) * 1_000;
  return { headersTimeoutMs: ms, firstByteTimeoutMs: ms, idleTimeoutMs: ms };
}

export interface MakeProviderOpts {
  fetch: typeof fetch;
  /** User-global auth directory, resolved on every subscription stream. */
  configDir?: string;
  /** Explicit OAuth capability for a caller that owns its credential scope. */
  openAiCodexGrant?: OpenAiCodexAuthorize;
  /** Credential/config source; defaults to `process.env`. */
  env?: Record<string, string | undefined>;
  /**
   * Scoped credential map for a subagent/child construction (flow 090 / AC4).
   * When provided it is used for key lookup INSTEAD of `env`/`process.env`, so a
   * child sees only the credentials its policy grants and cannot probe ambient
   * `process.env` for the presence of keys it was never granted (Critic Q8). Only
   * the keys present here are visible; everything else fails closed to
   * `FakeProvider`.
   */
  credentials?: Record<string, string | undefined>;
  /**
   * The endpoint to use instead of the provider's own. Every adapter takes it or refuses the request: a named address is
   * never passed over. The native adapters refuse a private or loopback host themselves.
   */
  baseUrl?: string;
}

/**
 * Construct the {@link ProviderPort} for `name`:
 *   - `"anthropic"` + a non-empty `ANTHROPIC_API_KEY` -> `AnthropicProvider`.
 *   - `"anthropic"` + no/empty key -> the offline `FakeProvider` (fail-closed:
 *     never constructs `AnthropicProvider`, never touches the network).
 *   - `"openai"` + a non-empty `OPENAI_API_KEY` -> `OpenAiProvider` (native
 *     Responses API adapter, flow 183 T6) — same fail-closed shape as
 *     `"anthropic"`: no/empty key -> `FakeProvider`, never constructed
 *     without a credential.
 *   - `"gemini"` + a non-empty `GEMINI_API_KEY` (falling back to
 *     `GOOGLE_API_KEY` when absent/empty) -> `GeminiProvider` (native
 *     generateContent/streamGenerateContent adapter, flow 183 T7) — same
 *     fail-closed shape as `"anthropic"`/`"openai"`.
 *   - `"ollama"` -> `OllamaProvider` (loopback grant, optional `baseUrl`).
 *   - a registered OpenAI-compatible provider (OpenRouter, DeepSeek, Z.AI,
 *     Cerebras, Groq, Moonshot, Grok, Rapid-MLX, …) -> the extracted
 *     `OpenAiCompatEngine` engine directly, constructed with Ollama's
 *     identity (`OLLAMA_COMPAT_IDENTITY`) — unchanged from when this branch
 *     constructed `OllamaProvider` with the same grant.
 *   - `"fake"` or any unrecognized name -> `FakeProvider`.
 *   - an account id (flow 542) -> the branch of its type, with that account's
 *     own credential; a non-first account without one -> `FakeProvider`.
 *
 * `model` is accepted for forward-compatibility (mirrors both call sites) but
 * does not vary construction today.
 */
export function makeProvider(name: string, _model: string, opts: MakeProviderOpts): ProviderPort {
  const type = providerTypeOf(name, opts.configDir);
  const env = credentialSource(name, opts);
  if (type === "openai-codex") {
    // A child credential scope must never gain authority by reading ambient auth.
    const authorize = opts.openAiCodexGrant ?? (opts.credentials === undefined
      ? (signal?: AbortSignal, forceRefresh?: boolean) => ensureOpenAiCodexGrant({
          fetch: (url, init) => opts.fetch(url, init),
          account: name,
          ...(opts.configDir === undefined ? {} : { configDir: opts.configDir }),
          ...(signal === undefined ? {} : { signal }),
          ...(forceRefresh === undefined ? {} : { forceRefresh }),
        })
      : undefined);
    const codexProvider = new OpenAiCodexProvider({
      fetch: opts.fetch,
      ...(authorize === undefined ? {} : { authorize }),
      reasoningProfile: storeProfileResolver(name, opts.configDir),
    });
    if (opts.baseUrl === undefined || opts.baseUrl.replace(/\/+$/, "") === OPENAI_CODEX_PICKER.baseUrl) return codexProvider;
    return refusingProvider(
      codexProvider,
      `the ${name} provider signs in to one service and cannot use another endpoint: remove --base-url, or use a provider that takes one`,
    );
  }
  return makeKeyedProvider(name, type, env, opts);
}

/** `provider` as it describes itself, refusing every request with `message`. Nothing is sent anywhere. */
function refusingProvider(provider: ProviderPort, message: string): ProviderPort {
  return {
    describe: (modelId) => provider.describe(modelId),
    async *stream(_request, opts) {
      yield { kind: "provider_error", error: { kind: "invalid_request", retryable: false, message }, sequence: 0, attemptId: opts.attemptId };
    },
  };
}

/**
 * The endpoint a native adapter is built with: the caller's, else the one saved for a further account, else the
 * `KERYX_<NAME>_BASE_URL` override the model lists already follow. Empty when the adapter keeps its own.
 */
function nativeEndpoint(name: string, type: string, env: Record<string, string | undefined>, opts: MakeProviderOpts): { baseUrl?: string } {
  const entry = providerByName(type, opts.configDir);
  const own = opts.baseUrl ?? (name === type ? undefined : providerByName(name, opts.configDir, env)?.baseUrl) ?? (entry === undefined ? undefined : resolveProviderBaseUrl(entry, env));
  return own === undefined || own === entry?.baseUrl ? {} : { baseUrl: own };
}

/**
 * The credential map a construction for `name` reads. A scoped map (child path)
 * takes precedence over ambient env, so a child never reads `process.env` for
 * keys it was not granted. For an account, `accountCredentialEnv` swaps in the
 * account's own credential (or removes the type's key when it has none); in a
 * child scope it may only REPLACE a key the scope was granted, never add one.
 */
function credentialSource(name: string, opts: MakeProviderOpts): Record<string, string | undefined> {
  const base = opts.credentials ?? opts.env ?? process.env;
  const resolved = accountCredentialEnv(name, base, opts.configDir);
  if (opts.credentials === undefined) return resolved;
  for (const key of Object.keys(resolved)) {
    const granted = opts.credentials[key];
    if (granted === undefined || granted.length === 0) delete resolved[key];
  }
  return resolved;
}

/**
 * The capability profile of a model on provider `name`, for the compat engine: the stored
 * one, or the curated values when the store cannot be read.
 */
function compatModelProfile(name: string, type: string, baseUrl: string, configDir: string | undefined): (modelId: string) => ModelCapabilityProfile {
  const stored = storeProfileResolver(name, configDir, baseUrl);
  const curated = (modelId: string): ModelCapabilityProfile => resolveModelCapability({ providerId: name, providerType: type, modelId, baseUrl });
  return (modelId) => stored(modelId) ?? curated(modelId);
}

/** Every provider type that is built from an API key or the loopback grant (all but `openai-codex`). */
function makeKeyedProvider(name: string, type: string, env: Record<string, string | undefined>, opts: MakeProviderOpts): ProviderPort {
  if (type === "anthropic") {
    const apiKey = env.ANTHROPIC_API_KEY;
    if (apiKey === undefined || apiKey.length === 0) {
      return new FakeProvider([]);
    }
    return new AnthropicProvider({ fetch: opts.fetch, grant: { network: true, apiKey, ...nativeEndpoint(name, type, env, opts) }, reasoningProfile: storeProfileResolver(name, opts.configDir) });
  }
  if (type === "openai") {
    const apiKey = env.OPENAI_API_KEY;
    if (apiKey === undefined || apiKey.length === 0) {
      return new FakeProvider([]);
    }
    return new OpenAiProvider({ fetch: opts.fetch, grant: { network: true, apiKey, ...nativeEndpoint(name, type, env, opts) }, reasoningProfile: storeProfileResolver(name, opts.configDir) });
  }
  if (type === "gemini") {
    // GEMINI_API_KEY preferred; GOOGLE_API_KEY as fallback when the former is
    // absent/empty (both are documented; GEMINI_API_KEY is primary per
    // specification.md §2's naming note). Never constructs GeminiProvider
    // without a credential (same fail-closed shape as anthropic/openai above).
    const apiKey =
      env.GEMINI_API_KEY !== undefined && env.GEMINI_API_KEY.length > 0 ? env.GEMINI_API_KEY : env.GOOGLE_API_KEY;
    if (apiKey === undefined || apiKey.length === 0) {
      return new FakeProvider([]);
    }
    return new GeminiProvider({ fetch: opts.fetch, grant: { network: true, apiKey, ...nativeEndpoint(name, type, env, opts) }, reasoningProfile: storeProfileResolver(name, opts.configDir) });
  }
  if (type === "ollama") {
    return new OllamaProvider({
      fetch: opts.fetch,
      ...silenceTimeouts(opts.env ?? process.env),
      // `streamUsage`: Ollama's own token count, so the context estimate follows the model's tokenizer.
      grant: { network: true, allowLoopback: true, streamUsage: true, ...(opts.baseUrl !== undefined ? { baseUrl: opts.baseUrl } : {}) },
    });
  }
  // Any registered OpenAI-compatible provider (OpenRouter, DeepSeek, Z.AI GLM,
  // Cerebras, Groq, Moonshot, …, Rapid-MLX) — reuse the OpenAI-compat adapter
  // with a bearer credential read from its `envKey` when required by the
  // provider definition. Keyless entries (e.g. rapid-mlx) are still accepted.
  // Custom entries live in the caller's config dir (`llm-providers.json`); the default user dir is only the fallback when none is given.
  // Looked up by TYPE: an account shares its type's registry entry (env key, flags,
  // headers). Its ENDPOINT is the account's own, though: when the caller passes none,
  // a further account takes the one `providerByName(<account id>)` resolves — the
  // endpoint saved for the account, else the type's — so a caller that never saw the
  // account's saved endpoint (review agents, the external worker, a routed unattended
  // run) still reaches it. The first account keeps the type's resolution below.
  const compat = providerByName(type, opts.configDir);
  if (compat !== undefined) {
    const needsKey = compat.requiresApiKey !== false;
    const apiKey = compat.apiKey ?? (compat.envKey === undefined ? undefined : env[compat.envKey]);
    if (needsKey && (apiKey === undefined || apiKey.length === 0)) {
      return new FakeProvider([]);
    }
    // A saved login's token expires while the provider lives, so it is asked for again before every request. In a child
    // scope this adds no authority: it only renews the login whose token the scope was granted.
    const currentApiKey = compat.apiKey !== undefined || apiKey === undefined ? undefined : liveLoginAccess({
      account: name,
      envKey: compat.envKey,
      credential: apiKey,
      fetch: (url, init) => opts.fetch(url, init),
      ...(opts.configDir === undefined ? {} : { configDir: opts.configDir }),
    });
    const extraHeaders = extraRequestHeaders(type);
    const accountBaseUrl = opts.baseUrl === undefined && name !== type ? providerByName(name, opts.configDir, env)?.baseUrl : undefined;
    const resolvedBaseUrl = opts.baseUrl ?? accountBaseUrl ?? resolveProviderBaseUrl(compat, env);
    const grant: {
      network: true;
      modelProfile: (modelId: string) => ModelCapabilityProfile;
      providerType: string;
      baseUrl: string;
      allowLoopback?: true;
      allowPrivateLan?: true;
      chatPath?: string;
      apiKey?: string;
      currentApiKey?: NonNullable<OpenAiCompatCapabilityGrant["currentApiKey"]>;
      streamUsage?: true;
      headers?: Readonly<Record<string, string>>;
      reasoning?: NonNullable<OpenAiCompatCapabilityGrant["reasoning"]>;
    } = {
      network: true,
      // Only where the gateway is known to honour it. Without the field a stream
      // carries no usage at all and the session cannot report what it spent — but a
      // non-conformant gateway may reject an unknown top-level field outright, so
      // this is declared per provider in the registry and confirmed per provider.
      // Today that is grok alone; the rest are unchecked, not unsupported.
      ...(compat.streamUsage === true ? { streamUsage: true as const } : {}),
      baseUrl: resolvedBaseUrl,
      modelProfile: compatModelProfile(name, type, resolvedBaseUrl, opts.configDir),
      providerType: type,
      ...(compat.allowLoopback === true ? { allowLoopback: true } : {}),
      ...(compat.allowPrivateLan === true ? { allowPrivateLan: true } : {}),
      ...(compat.chatPath !== undefined ? { chatPath: compat.chatPath } : {}),
      ...(apiKey !== undefined ? { apiKey } : {}),
      ...(currentApiKey !== undefined ? { currentApiKey } : {}),
      ...(extraHeaders !== undefined ? { headers: extraHeaders } : {}),
      ...(compat.reasoning !== undefined ? { reasoning: compat.reasoning } : {}),
    };
    // The label is the registry's own, so an error names the gateway that sent it.
    // A grok session used to report `Ollama API returned HTTP 403` — and whoever
    // read that went looking at an Ollama endpoint that was never involved. The id
    // and revision stay Ollama's (pinned by tests and keyed on elsewhere); giving
    // each provider its own is the separate naming fix recorded above.
    return new OpenAiCompatEngine({ fetch: opts.fetch, ...silenceTimeouts(opts.env ?? process.env), grant }, { ...OLLAMA_COMPAT_IDENTITY, providerLabel: compat.label });
  }
  return new FakeProvider([]);
}
