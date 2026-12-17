// Provider/model detection + the interactive numbered picker (flow 022, T6 /
// AC1-AC2, R2-4 interactive CLI/TUI).
//
// `detectProviders(deps)` probes the local environment for usable chat
// providers WITHOUT any SDK and WITHOUT ever storing a credential: it issues a
// single injected-`fetch` `GET {baseUrl}/api/tags` to enumerate Ollama chat
// models (fail-SOFT — a throw / non-2xx simply omits ollama), adds `anthropic`
// ONLY when `deps.env.ANTHROPIC_API_KEY` is a non-empty string (a STATIC
// `claude-*` list, ZERO network calls, the key never leaves `env`), and
// Gemini is likewise key-gated. OpenAI API and ChatGPT / Codex are always
// offered as distinct choices; authentication happens after selection.
// Detection makes no remote authentication/model requests for these entries.
//
// `pickProviderModel(io, detected)` renders a numbered provider menu then a
// numbered model menu over the injected `ShellIO`, re-prompting on
// non-numeric / out-of-range input and falling back deterministically to
// `detected[0]` (+ its first model) on EOF. It never throws and never hangs.
//
// Offline / deterministic: `fetch` + `env` are always injected; no real
// network, no real TTY/stdin. See `.metaproject/flows/
// 022-2026-07-13-keryx-r2-4-tui/acceptance-criteria.md` (AC1-AC2).

import { OPENAI_CODEX_PICKER } from "./subscription-models";
import { loadOAuthGrant } from "../lib/oauth/grants";
import { loginDeviceCode } from "../lib/oauth/login";
import { openVerificationUrl } from "../lib/oauth/open-url";
import { isLoopbackHost, isPrivateEgressHost } from "../harness/mutation/guard";
import {
  allOpenAiCompatProviders,
  fetchOpenAiCompatModels,
  isProviderPlatformSupported,
  providerByName,
  resolveProviderBaseUrl,
  resolveModelsForPicker,
  type OpenAiCompatProvider,
} from "./providers";
// Flow 327: the three curated lists moved to `./curated-model-lists.ts` so
// `src/harness/routing/model-profile.ts`'s curated profile seed table (PRD
// §6.1) can read the SAME ids without an import cycle back through this
// file's own `../commands/providers` dependency. Re-imported here under the
// same names so every other reference in this file is unchanged.
import { ANTHROPIC_MODELS, GEMINI_MODELS } from "./curated-model-lists";
import { accountCredentialEnv, listFurtherAccounts, providerTypeOf, type ProviderAccountSummary } from "../lib/provider-accounts";
import { OPENAI_CODEX_TYPE } from "../lib/codex-type";

type ShellIO = {
  lines: AsyncIterable<string>;
  write: (text: string) => void;
  onTurnStart?: () => void;
  onTurnEnd?: (full: string) => void;
  onSystem?: (text: string) => void;
  /** Flush queued asynchronous notices only while terminal output is safe. */
  onSafeBoundary?: () => void;
};

/** A provider detected as usable, with its selectable chat `models`. */
export interface DetectedProvider {
  name: string;
  models: string[];
  /** Present only for providers with a concrete endpoint (ollama + OpenAI-compat). */
  baseUrl?: string;
  /** OpenAI-compat registry providers: env var carrying the Bearer key. */
  envKey?: string;
  /** Chat path override (Z.AI GLM answers at `/chat/completions`, no `/v1`). */
  chatPath?: string;
  /** Models-list path override (Z.AI GLM: `/models`). */
  modelsPath?: string;
  /** Display label + short note for the picker chrome. */
  label?: string;
  note?: string;
}

/** Injected dependencies keeping `detectProviders` deterministic + offline. */
export interface DetectProvidersDeps {
  fetch: typeof fetch;
  env: Record<string, string | undefined>;
  /** Ollama probe base URL; defaults to the loopback Ollama default. */
  baseUrl?: string;
  /** Runtime platform filter for registry providers (defaults to `process.platform`). */
  platform?: string;
  configDir?: string;
}

/** Mirrors `OllamaProvider`'s `DEFAULT_BASE_URL` (loopback Ollama default). */
const DEFAULT_OLLAMA_BASE_URL = "http://localhost:11434";

/**
 * Fetch OpenRouter's LIVE model list (`GET /api/v1/models`, public — no key) so the
 * picker offers all models (filterable by name, e.g. `:free`). Thin wrapper over the
 * generic {@link fetchOpenAiCompatModels} for the `openrouter` registry entry;
 * falls back to its curated list on any failure. Never throws.
 */
export async function fetchOpenRouterModels(fetchFn: typeof fetch): Promise<string[]> {
  const openrouter = providerByName("openrouter");
  return openrouter === undefined ? [] : fetchOpenAiCompatModels(fetchFn, openrouter);
}

/** The always-available offline echo provider's model list. */
const FAKE_MODELS: readonly string[] = ["fake-echo"];

/** The `/api/tags` model shape we consume (extra fields ignored). */
interface OllamaTagModel {
  name?: unknown;
  details?: { family?: unknown } | undefined;
}

/** True when a model is an embedding model (excluded from the chat list). */
function isEmbeddingModel(model: OllamaTagModel): boolean {
  const name = typeof model.name === "string" ? model.name.toLowerCase() : "";
  const familyRaw = model.details?.family;
  const family = typeof familyRaw === "string" ? familyRaw.toLowerCase() : "";
  return family.includes("embed") || family.includes("bert") || name.includes("embed");
}

/**
 * Probe `{baseUrl}/api/tags` and return the chat model ids (embedding models
 * excluded). Returns `undefined` fail-SOFT on any throw / non-2xx — the caller
 * then omits ollama entirely rather than surfacing an error.
 */
async function probeOllamaModels(deps: DetectProvidersDeps, baseUrl: string): Promise<string[] | undefined> {
  // SSRF guard (review-hardening fix #1): before dialing, resolve the host and
  // fail-SOFT (omit ollama, issue NO fetch) on any private/link-local/metadata
  // destination — while keeping LOOPBACK (Ollama's own default) unblocked. Reuses
  // the same `isPrivateEgressHost`/`isLoopbackHost` predicates as the
  // `OllamaProvider` chat path, so metadata/private are always denied there and
  // here. NOTE: loopback is allowed UNCONDITIONALLY for the probe (enumerating a
  // local Ollama's model names via GET /api/tags is the feature's default
  // purpose and sends no user data), whereas the chat path gates loopback behind
  // an explicit `grant.allowLoopback` opt-in — a deliberate difference, not a
  // widening of the private/metadata denial.
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    host = baseUrl;
  }
  if (isPrivateEgressHost(host) && !isLoopbackHost(host)) {
    return undefined;
  }
  let response: Response;
  try {
    response = await deps.fetch(`${baseUrl}/api/tags`);
  } catch {
    return undefined;
  }
  if (!response.ok) {
    return undefined;
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return undefined;
  }
  const rawModels = (body as { models?: unknown } | null)?.models;
  if (!Array.isArray(rawModels)) {
    return undefined;
  }
  const models: string[] = [];
  for (const entry of rawModels as OllamaTagModel[]) {
    if (typeof entry?.name !== "string") {
      continue;
    }
    if (isEmbeddingModel(entry)) {
      continue;
    }
    models.push(entry.name);
  }
  return models;
}

/**
 * Detect usable chat providers. Order: real providers first (ollama, then
 * anthropic), `fake` always last. Never throws.
 */
export async function detectProviders(deps: DetectProvidersDeps): Promise<DetectedProvider[]> {
  const baseUrl = deps.baseUrl ?? DEFAULT_OLLAMA_BASE_URL;
  const platform = deps.platform ?? process.platform;
  const detected: DetectedProvider[] = [];

  const ollamaModels = await probeOllamaModels(deps, baseUrl);
  if (ollamaModels !== undefined) {
    detected.push({ name: "ollama", models: ollamaModels, baseUrl });
  }

  detected.push(anthropicRow("anthropic", "Anthropic"));
  detected.push(codexRow(OPENAI_CODEX_PICKER.name, OPENAI_CODEX_PICKER.label));

  if (hasGeminiKey(deps.env)) {
    detected.push(geminiRow("gemini"));
  }

  // Hosted OpenAI-compatible providers (OpenRouter, DeepSeek, Z.AI GLM, Cerebras,
  // Groq, Moonshot, …) are ALWAYS offered — each key is read from env at
  // construction time, or the interactive shell prompts + persists it, so the user
  // need not pre-set env vars just to see them. Curated `models` are a fallback; the
  // picker fetches each provider's live `/models` list. Keys never surface here.
  for (const p of allOpenAiCompatProviders(deps.configDir)) {
    if (!isProviderPlatformSupported(p, platform)) {
      continue;
    }
    detected.push(registryRow(p, resolveProviderBaseUrl(p, deps.env)));
  }

  for (const account of listFurtherAccounts(deps.configDir)) {
    const row = accountRow(account, deps, platform);
    if (row !== undefined) detected.push(row);
  }

  detected.push({ name: "fake", models: [...FAKE_MODELS] });
  return detected;
}

const CODEX_NOTE = "ChatGPT subscription · browser device login";

// One builder per row kind, used for a type's first account and for every
// further account of it alike, so the two rows differ only in name and label
// (review finding ARC-W2-F-009).

function anthropicRow(name: string, label: string): DetectedProvider {
  return { name, label, envKey: "ANTHROPIC_API_KEY", note: "Claude · API key", models: [...ANTHROPIC_MODELS] };
}

function codexRow(name: string, label: string): DetectedProvider {
  return { name, label, models: [...OPENAI_CODEX_PICKER.models], note: CODEX_NOTE };
}

/** The gemini row; `label` only for a further account (the built-in row has none). */
function geminiRow(name: string, label?: string): DetectedProvider {
  return { name, ...(label !== undefined ? { label } : {}), models: [...GEMINI_MODELS] };
}

/** Whether `env` holds a gemini key: `GEMINI_API_KEY`, else `GOOGLE_API_KEY`. */
function hasGeminiKey(env: Readonly<Record<string, string | undefined>>): boolean {
  const key = env.GEMINI_API_KEY ?? env.GOOGLE_API_KEY;
  return typeof key === "string" && key.length > 0;
}

/** A registry entry's row at `baseUrl`: the entry's own name and label, which for an account are its id and name. */
function registryRow(p: OpenAiCompatProvider, baseUrl: string): DetectedProvider {
  return {
    name: p.name,
    models: [...p.models],
    baseUrl,
    label: p.label,
    ...(p.chatPath !== undefined ? { chatPath: p.chatPath } : {}),
    ...(p.modelsPath !== undefined ? { modelsPath: p.modelsPath } : {}),
    ...(p.note !== undefined ? { note: p.note } : {}),
    ...(p.envKey !== undefined ? { envKey: p.envKey } : {}),
  };
}

/**
 * The picker row of a further account: its type's row under the account id and
 * name. A registry type's row comes from {@link providerByName}, which already
 * carries the account's name and the endpoint provider construction uses (the
 * one saved for the account, else the type's default under its env override,
 * resolved against `deps.env`). Every account is listed whether or not it
 * holds a credential, gemini included (review finding LOG-W2-F-005): the
 * operator created it, and a surface shows one without a credential as not
 * signed in so it can be reconnected or removed. Only the built-in gemini row
 * is key-gated. `undefined` for a type with no row here or one unsupported on
 * this platform.
 */
function accountRow(account: ProviderAccountSummary, deps: DetectProvidersDeps, platform: string): DetectedProvider | undefined {
  if (account.type === OPENAI_CODEX_TYPE) return codexRow(account.id, account.name);
  if (account.type === "anthropic") return anthropicRow(account.id, account.name);
  if (account.type === "gemini") return geminiRow(account.id, account.name);
  const entry = providerByName(account.id, deps.configDir, deps.env);
  if (entry === undefined || !isProviderPlatformSupported(entry, platform)) return undefined;
  return registryRow(entry, entry.baseUrl);
}

/**
 * Interactive agent/chat mode picker over the injected `ShellIO`. Renders a
 * numbered menu (`1. agent`, `2. chat`), reads one choice, and returns `true`
 * for agent / `false` for chat. Re-prompts on invalid input. DEFAULTS to agent
 * (`true`) on an empty line (bare Enter) or EOF — agent is the product default.
 * Never throws/hangs; shares the caller's line iterator like `pickProviderModel`.
 */
export async function pickAgentMode(io: ShellIO): Promise<boolean> {
  const iterator = io.lines[Symbol.asyncIterator]();
  const nextLine = async (): Promise<string | undefined> => {
    const result = await iterator.next();
    return result.done === true ? undefined : result.value;
  };

  io.write("Select a mode:\n");
  io.write("  1. agent  (read-only tools + metaproject context)\n");
  io.write("  2. chat   (plain conversation, no tools)\n");

  while (true) {
    const line = await nextLine();
    if (line === undefined) {
      return true; // EOF → default to agent
    }
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed === "1") {
      return true; // bare Enter or "1" → agent
    }
    if (trimmed === "2") {
      return false;
    }
    io.write("Invalid choice — enter 1 (agent) or 2 (chat), or Enter for agent.\n");
  }
}

/** Parse a 1-based menu choice into a 0-based index, or `undefined` if invalid. */
function parseChoice(line: string, count: number): number | undefined {
  const trimmed = line.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const value = Number.parseInt(trimmed, 10);
  if (value < 1 || value > count) {
    return undefined;
  }
  return value - 1;
}

/** Build the `{provider, model, baseUrl?}` result, omitting an absent `baseUrl`. */
function toSelection(provider: DetectedProvider, model: string): { provider: string; model: string; baseUrl?: string } {
  return provider.baseUrl === undefined
    ? { provider: provider.name, model }
    : { provider: provider.name, model, baseUrl: provider.baseUrl };
}

/** Optional deps so tests can inject fetch/env without real network. */
export interface PickProviderModelDeps {
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  configDir?: string;
  signal?: AbortSignal;
  openVerificationUrl?: (url: string) => void;
}

class SubscriptionSelectionError extends Error {}

async function loginSubscriptionInReadline(io: ShellIO, deps: PickProviderModelDeps, fetchFn: typeof fetch, account: string): Promise<void> {
  const controller = new AbortController();
  const cancel = (): void => controller.abort();
  const signal = deps.signal === undefined ? controller.signal : AbortSignal.any([controller.signal, deps.signal]);
  process.on("SIGINT", cancel);
  try {
    io.write("Connect your ChatGPT subscription (Ctrl+C to cancel).\n");
    const result = await loginDeviceCode({
      provider: account,
      fetch: (url, init) => fetchFn(url, init),
      signal,
      ...(deps.configDir === undefined ? {} : { dir: deps.configDir }),
      onChallenge: (challenge) => {
        io.write(`${challenge.instructions}\n`);
        (deps.openVerificationUrl ?? openVerificationUrl)(challenge.verificationUriComplete ?? challenge.verificationUri);
      },
    });
    if (!result.ok) throw new SubscriptionSelectionError(signal.aborted ? "ChatGPT subscription login cancelled" : result.error);
  } finally {
    process.removeListener("SIGINT", cancel);
  }
}

/**
 * Interactive numbered provider + model picker over the injected `ShellIO`.
 * After a provider is chosen, ALWAYS attempts a live `/models` request when
 * that provider is OpenAI-compat (and the network answers); curated lists are
 * only the offline/error fallback. Re-prompts on invalid input; on EOF before
 * a valid choice, falls back deterministically to `detected[0]` (+ its first
 * model). Subscription login failures reject rather than selecting an unusable model.
 */
export async function pickProviderModel(
  io: ShellIO,
  allDetected: DetectedProvider[],
  deps: PickProviderModelDeps = {},
): Promise<{ provider: string; model: string; baseUrl?: string }> {
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const env = deps.env ?? process.env;
  // `detectProviders()` always lists anthropic so `/connect` can prompt for a key;
  // without one, selecting it would build an unusable FakeProvider. Drop it here
  // unless a key is present — for an account, its OWN key.
  const typeOf = (name: string): string => providerTypeOf(name, deps.configDir);
  const hasAnthropicKey = (name: string): boolean => {
    const key = accountCredentialEnv(name, env, deps.configDir).ANTHROPIC_API_KEY;
    return typeof key === "string" && key.length > 0;
  };
  // A further gemini account is listed with or without a key (accountRow), but picking one
  // with none would build the same unusable offline provider: drop it the same way. Gemini
  // has no sign-in other than a key, so a key-less further account cannot be used.
  const hasGeminiAccountKey = (name: string): boolean => {
    const key = accountCredentialEnv(name, env, deps.configDir).GEMINI_API_KEY;
    return typeof key === "string" && key.length > 0;
  };
  const detected = allDetected.filter((d) => {
    const type = typeOf(d.name);
    if (type === "anthropic") return hasAnthropicKey(d.name);
    if (type === "gemini" && d.name !== type) return hasGeminiAccountKey(d.name);
    return true;
  });
  if (detected.length === 0) throw new Error("No usable providers available; configure a provider credential first.");
  const iterator = io.lines[Symbol.asyncIterator]();
  const nextLine = async (): Promise<string | undefined> => {
    const result = await iterator.next();
    return result.done === true ? undefined : result.value;
  };

  const fallback = (): { provider: string; model: string; baseUrl?: string } => {
    const first = detected[0];
    if (first === undefined) {
      throw new Error("pickProviderModel: `detected` must be non-empty");
    }
    const model = first.models[0] ?? "";
    return toSelection(first, model);
  };

  // Stage 1 — provider menu.
  io.write("Select a provider:\n");
  for (let i = 0; i < detected.length; i++) {
    const provider = detected[i];
    if (provider === undefined) {
      continue;
    }
    io.write(`  ${i + 1}. ${provider.name}\n`);
  }

  let chosenProvider: DetectedProvider;
  while (true) {
    const line = await nextLine();
    if (line === undefined) {
      return fallback();
    }
    const index = parseChoice(line, detected.length);
    if (index === undefined) {
      io.write("Invalid choice — enter the number of a listed provider.\n");
      continue;
    }
    const provider = detected[index];
    if (provider === undefined) {
      io.write("Invalid choice — enter the number of a listed provider.\n");
      continue;
    }
    chosenProvider = provider;
    break;
  }

  const isCodex = typeOf(chosenProvider.name) === OPENAI_CODEX_TYPE;
  if (isCodex && loadOAuthGrant(chosenProvider.name, deps.configDir) === undefined) {
    await loginSubscriptionInReadline(io, deps, fetchFn, chosenProvider.name);
  }
  // Stage 2 — live model list when the network is up; curated offline fallback.
  io.write(`Fetching models for ${chosenProvider.name}…\n`);
  const modelOptions = deps.configDir === undefined ? {} : { configDir: deps.configDir };
  let resolved = await resolveModelsForPicker(fetchFn, chosenProvider, env, modelOptions);
  if (isCodex && resolved.failure?.kind === "rejected") {
    await loginSubscriptionInReadline(io, deps, fetchFn, chosenProvider.name);
    resolved = await resolveModelsForPicker(fetchFn, chosenProvider, env, modelOptions);
  }
  if (isCodex && (resolved.source !== "live" || resolved.models.length === 0)) {
    throw new SubscriptionSelectionError(`ChatGPT subscription models are unavailable. Try again or run \`keryx auth login ${chosenProvider.name}\`.`);
  }
  const models = resolved.models.length > 0 ? resolved.models : chosenProvider.models;
  if (resolved.source === "live") {
    io.write(`  (${models.length} model(s) from API)\n`);
  } else if (providerByName(chosenProvider.name, deps.configDir) !== undefined) {
    io.write(`  (offline/API fallback · ${models.length} curated model(s))\n`);
  }

  io.write(`Select a model for ${chosenProvider.name}:\n`);
  for (let i = 0; i < models.length; i++) {
    io.write(`  ${i + 1}. ${models[i]}\n`);
  }

  while (true) {
    const line = await nextLine();
    if (line === undefined) {
      return fallback();
    }
    const index = parseChoice(line, models.length);
    if (index === undefined) {
      io.write("Invalid choice — enter the number of a listed model.\n");
      continue;
    }
    const model = models[index];
    if (model === undefined) {
      io.write("Invalid choice — enter the number of a listed model.\n");
      continue;
    }
    return toSelection(chosenProvider, model);
  }
}
