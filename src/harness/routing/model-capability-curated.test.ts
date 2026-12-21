// ADR-0001 (docs/decisions/model-profiles) — the curated capability rows. A row
// that mirrors code is compared with that code: an exported function, or the
// request a real adapter builds against a fake `fetch`. The cost and rewrite
// ratios, whose tables P2 removed, and the published facts are pinned as
// literals. No network, no real config dir.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { REASONING_EFFORT_LEVELS, type ReasoningEffortLevel } from "../../lib/reasoning-effort";
import { addProviderAccount, providerTypeOf } from "../../lib/provider-accounts";
import { OPENAI_COMPAT_PROVIDERS } from "../../lib/provider-registry";
import { AnthropicProvider } from "../provider/anthropic/anthropic-provider";
import { needsCompaction } from "../provider/context-guard";
import { GeminiProvider } from "../provider/gemini/gemini-provider";
import { makeProvider } from "../provider/make-provider";
import { OpenAiCodexProvider } from "../provider/openai-codex/openai-codex-provider";
import { OpenAiProvider } from "../provider/openai/openai-provider";
import type { NormalizedMessage, NormalizedRequest, ProviderPort, ProviderReplayItem } from "../provider/types";
import { CAPABILITY_EFFORT_LEVELS, type CapabilityField, type ModelCapabilityProfile } from "./model-capability";
import { CURATED_CAPABILITY_ROWS } from "./model-capability-curated";
import { effectiveReasoningEffort, loadModelCapabilityProfile, resolveModelCapability, rewriteGateReadRatio } from "./model-capability-resolve";
import type { ModelProfile } from "./model-profile";
import { estimateTaskCostUsd, estimateTurnCostUsd } from "./turn-cost";

const roots: string[] = [];
function tempConfigDir(): string {
  const root = mkdtempSync(join(tmpdir(), "keryx-capability-curated-"));
  roots.push(root);
  return root;
}
/** Never written to: the resolver reads an empty store from here. */
const EMPTY_DIR = tempConfigDir();
afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const resolve = (providerId: string, modelId: string, extra: { providerType?: string; baseUrl?: string } = {}): ModelCapabilityProfile =>
  resolveModelCapability({ providerId, modelId, ...extra });

function known<T>(field: CapabilityField<T>): T {
  if (field.source === "unknown") throw new Error("expected a known capability value, got unknown");
  return field.value;
}

const REQUESTABLE_LEVELS = REASONING_EFFORT_LEVELS.filter((level) => level !== "off");

/** What the profile predicts goes on the wire for a requested level. */
const predictedEffort = (profile: ModelCapabilityProfile, level: ReasoningEffortLevel): ReasoningEffortLevel =>
  known(profile.reasoning.clamp)[level] ?? level;

/** The distinct values the profile predicts, in `REASONING_EFFORT_LEVELS` order. */
function predictedLevels(profile: ModelCapabilityProfile): ReasoningEffortLevel[] {
  const sent = new Set(REQUESTABLE_LEVELS.map((level) => predictedEffort(profile, level)));
  return REASONING_EFFORT_LEVELS.filter((level) => sent.has(level));
}

// --- Fake transport -------------------------------------------------------

interface Sent {
  readonly url: string;
  readonly headers: Headers;
  readonly body: Record<string, unknown>;
}

function captureFetch(): { fetch: typeof fetch; calls: { url: string; init: RequestInit | undefined }[] } {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const fake = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({ url: String(input), init });
    return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: fake as unknown as typeof fetch, calls };
}

function buildRequest(
  providerId: string,
  modelId: string,
  extra: { reasoning?: string; promptCacheKey?: string; messages?: NormalizedMessage[] } = {},
): NormalizedRequest {
  return {
    providerId,
    modelId,
    systemInstruction: "fixture system instruction",
    messages: extra.messages ?? [{ role: "user", content: "hello" }],
    budget: { maxOutputTokens: 2048, runReservation: 2048 },
    stream: true,
    requestId: "req-curated",
    parentRunId: "run-curated",
    ...(extra.reasoning === undefined ? {} : { options: { reasoning: extra.reasoning } }),
    ...(extra.promptCacheKey === undefined ? {} : { promptCacheKey: extra.promptCacheKey }),
  };
}

async function send(build: (transport: typeof fetch) => ProviderPort, request: NormalizedRequest): Promise<Sent> {
  const transport = captureFetch();
  for await (const _event of build(transport.fetch).stream(request, { attemptId: "attempt-curated" })) {
    // Only the request matters; the empty stream ends the attempt.
  }
  const call = transport.calls[0];
  if (call === undefined) throw new Error("the adapter sent no request");
  return {
    url: call.url,
    headers: new Headers(call.init?.headers),
    body: JSON.parse(String(call.init?.body)) as Record<string, unknown>,
  };
}

const grant = { network: true as const, apiKey: "fixture-key-not-real" };
const anthropic = (transport: typeof fetch): ProviderPort => new AnthropicProvider({ fetch: transport, grant });
const gemini = (transport: typeof fetch): ProviderPort => new GeminiProvider({ fetch: transport, grant });
const openai = (transport: typeof fetch): ProviderPort => new OpenAiProvider({ fetch: transport, grant });
const codex = (transport: typeof fetch): ProviderPort =>
  new OpenAiCodexProvider({ fetch: transport, authorize: async () => ({ access: "fixture-access", accountId: "fixture-account" }) });

const assistantTurn = (item: ProviderReplayItem): NormalizedMessage[] => [
  { role: "user", content: "first" },
  { role: "assistant", content: "answer", reasoning: { replay: [item] } },
  { role: "user", content: "second" },
];

// --- Effort levels ----------------------------------------------------------

test("CAPABILITY_EFFORT_LEVELS equals REASONING_EFFORT_LEVELS", () => {
  expect([...CAPABILITY_EFFORT_LEVELS]).toEqual([...REASONING_EFFORT_LEVELS]);
});

// --- Rewrite gate -----------------------------------------------------------

const RATIO_PROVIDER_IDS = [
  ...OPENAI_COMPAT_PROVIDERS.map((p) => p.name),
  "anthropic",
  "openai-codex",
  "gemini",
  "ollama",
  // accounts-style ids with no stored record
  "openai-2",
  "openai-codex-2",
  "anthropic-2",
  "gemini-2",
  "deepseek-2",
  "openrouter-2",
  // mixed substrings, in both orders, and case
  "openai-claude",
  "claude-openai",
  "anthropic-openai",
  "openai-anthropic",
  "codex-claude",
  "my-claude",
  "codex-gemini",
  "gemini-codex",
  "google-x",
  "google-claude",
  "claude-google",
  "Anthropic-Proxy",
  "MY-OPENAI",
  "fake",
  "custom",
];

/** The ratios the rewrite gate used before it read the profile. */
function pinnedRewriteRatio(providerId: string): number {
  if (/anthropic|claude/i.test(providerId)) return 0.1;
  if (/openai|codex|gemini|google/i.test(providerId)) return 0.25;
  return 0.5;
}

describe("rewrite gate: rewriteGateReadRatio(profile) ?? 0.5 is the pinned ratio", () => {
  test.each(RATIO_PROVIDER_IDS)("%s", (providerId) => {
    for (const modelId of ["some-model", "claude-opus-4-8", "anthropic/claude-sonnet-4.5", "gemini-3"]) {
      expect(rewriteGateReadRatio(resolve(providerId, modelId)) ?? 0.5).toBe(pinnedRewriteRatio(providerId));
    }
  });

  test("stored accounts: rows follow the account's type, the gate reads its id", () => {
    const dir = tempConfigDir();
    for (const type of ["anthropic", "openai", "openai-codex", "gemini", "deepseek", "openrouter", "grok"]) {
      const id = addProviderAccount(type, {}, dir);
      expect(providerTypeOf(id, dir)).toBe(type);
      const profile = loadModelCapabilityProfile(id, "some-model", { dir });
      expect(rewriteGateReadRatio(profile) ?? 0.5).toBe(pinnedRewriteRatio(id));
      expect(profile.api).toEqual(loadModelCapabilityProfile(type, "some-model", { dir: EMPTY_DIR }).api);
      expect(resolve(id, "some-model", { providerType: type }).cache).toEqual(resolve(type, "some-model").cache);
    }
  });
});

// --- Cost estimate ------------------------------------------------------------

const COST_PROVIDER_TYPES = [...new Set([...RATIO_PROVIDER_IDS, "openrouter"])];

const priced: ModelProfile = {
  providerId: "p",
  modelId: "m",
  strengthTier: { value: "standard", source: "operator" },
  priceInputPerMillion: { value: 3, source: "operator" },
  priceOutputPerMillion: { value: 15, source: "operator" },
  contextLength: { value: 200_000, source: "operator" },
  priority: { value: -3, source: "auto" },
  available: true,
  chatCapable: true,
  lastSeenAt: "2026-01-01T00:00:00.000Z",
  refreshedAt: "2026-01-01T00:00:00.000Z",
};

/** Read and write multiples of the input price; every provider not listed bills cache tokens at x1. */
const PINNED_COST_RATIOS: Readonly<Record<string, readonly [read: number, write: number]>> = {
  openai: [0.5, 1],
  "openai-codex": [0.5, 1],
  anthropic: [0.1, 1.25],
};

describe("cost estimate: estimateTaskCostUsd bills cache tokens at the pinned ratios", () => {
  test.each(COST_PROVIDER_TYPES)("%s", (type) => {
    const profile = resolveModelCapability({ providerId: type, modelId: "anthropic/claude-sonnet-4.5", stored: priced });
    const [read, write] = PINNED_COST_RATIOS[type] ?? [1, 1];
    const input = 1_000_000;
    for (const [cacheRead, cacheWrite] of [
      [0, 0],
      [600_000, 0],
      [0, 300_000],
      [600_000, 300_000],
    ] as const) {
      const expected = ((input - cacheRead - cacheWrite) * 3 + cacheRead * 3 * read + cacheWrite * 3 * write + 200_000 * 15) / 1_000_000;
      expect(estimateTaskCostUsd(profile, input, 200_000, cacheRead, cacheWrite)).toBeCloseTo(expected, 10);
    }
  });
});

// --- Published facts ------------------------------------------------------------

describe("published rows", () => {
  const load = (providerId: string, modelId: string): ModelCapabilityProfile =>
    loadModelCapabilityProfile(providerId, modelId, { dir: EMPTY_DIR });
  const factsOf = ({ price, cache, context }: ModelCapabilityProfile) => ({
    input: price.input.value,
    output: price.output.value,
    readRatio: cache.readRatio.value,
    writeRatio: cache.writeRatio.value,
    rewriteReadRatio: cache.rewriteReadRatio.value,
    window: context.window.value,
  });
  const none = {
    input: "unknown",
    output: "unknown",
    readRatio: "unknown",
    writeRatio: "unknown",
    rewriteReadRatio: "unknown",
    window: "unknown",
  } as const;

  test.each([
    ["grok", "grok-4.7", { input: 2, output: 6, readRatio: 0.25, window: 500_000 }],
    ["deepseek", "deepseek-flash", { readRatio: 0.003 / 0.15 }],
    ["deepseek", "deepseek-v4-flash", { readRatio: 0.003 / 0.15 }],
    ["deepseek", "deepseek-v4-pro", { readRatio: 0.022 / 0.66 }],
    ["zai", "glm-5.3", { input: 1.4, output: 4.4, readRatio: 0.26 / 1.4 }],
  ] as const)("%s/%s: price, cache ratio and window", (providerId, modelId, facts) => {
    const profile = load(providerId, modelId);
    expect(factsOf(profile)).toEqual({ ...none, ...facts });
    expect(profile.cache.readRatio).toMatchObject({ source: "curated", pattern: `${providerId}/${modelId}` });
    expect(rewriteGateReadRatio(profile)).toBe(facts.readRatio);
  });

  test("grok-4.7 has a cost with no stored profile", () => {
    const cost = estimateTurnCostUsd({
      providerId: "grok",
      modelId: "grok-4.7",
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cacheReadTokens: 400_000,
      userConfigDir: EMPTY_DIR,
    });
    expect(cost).toBeCloseTo((600_000 * 2 + 400_000 * 2 * 0.25 + 100_000 * 6) / 1_000_000, 10);
  });

  test.each([
    ["deepseek-flash", 0.02],
    ["deepseek-v4-flash", 0.02],
    ["deepseek-v4-pro", 1 / 30],
  ] as const)("%s: no cost without a stored price, the curated ratio with one", (modelId, ratio) => {
    expect(estimateTaskCostUsd(load("deepseek", modelId), 1_000_000, 200_000, 600_000)).toBeUndefined();
    const profile = resolveModelCapability({ providerId: "deepseek", modelId, stored: priced });
    expect(estimateTaskCostUsd(profile, 1_000_000, 200_000, 600_000)).toBeCloseTo(
      (400_000 * 3 + 600_000 * 3 * ratio + 200_000 * 15) / 1_000_000,
      10,
    );
  });

  test.each([
    ["openrouter", "x-ai/grok-4.7"],
    ["grok", "grok-4.6"],
    ["zai-coding", "glm-5.3"],
  ] as const)("%s/%s takes nothing from them", (providerId, modelId) => {
    const profile = load(providerId, modelId);
    expect(factsOf(profile)).toEqual(none);
    expect(estimateTaskCostUsd(profile, 1_000_000, 200_000)).toBeUndefined();
  });
});

describe("published Anthropic figures", () => {
  const load = (modelId: string): ModelCapabilityProfile => loadModelCapabilityProfile("anthropic", modelId, { dir: EMPTY_DIR });
  const figuresOf = ({ price, cache, context }: ModelCapabilityProfile) => ({
    input: price.input.value,
    output: price.output.value,
    readRatio: cache.readRatio.value,
    writeRatio: cache.writeRatio.value,
    rewriteReadRatio: cache.rewriteReadRatio.value,
    window: context.window.value,
  });

  test.each([
    ["claude-opus-5-5", 4, 20],
    ["claude-sonnet-5-5", 2, 10],
  ] as const)("%s: price, window and both cache read ratios", (modelId, input, output) => {
    const profile = load(modelId);
    expect(figuresOf(profile)).toEqual({ input, output, readRatio: 0.05, writeRatio: 1.25, rewriteReadRatio: 0.05, window: 1_000_000 });
    expect(profile.cache.readRatio).toMatchObject({ source: "curated", pattern: `anthropic/${modelId}` });
    expect(rewriteGateReadRatio(profile)).toBe(0.05);
  });

  test.each([
    ["claude-sonnet-5", 2, 10, 1_000_000],
    ["claude-opus-4-8", 5, 25, 1_000_000],
    ["claude-haiku-4-5", 1, 5, 200_000],
  ] as const)("%s: its own price and window, the family cache ratios", (modelId, input, output, window) => {
    const profile = load(modelId);
    expect(figuresOf(profile)).toEqual({ input, output, readRatio: 0.1, writeRatio: 1.25, rewriteReadRatio: 0.1, window });
    expect(rewriteGateReadRatio(profile)).toBe(0.1);
  });

  test("claude-opus-5-5 turn cost with a cache read and a cache write", () => {
    const cost = estimateTurnCostUsd({
      providerId: "anthropic",
      modelId: "claude-opus-5-5",
      inputTokens: 1_000_000,
      outputTokens: 200_000,
      cacheReadTokens: 600_000,
      cacheWriteTokens: 300_000,
      userConfigDir: EMPTY_DIR,
    });
    // 100K uncached at $4, 600K read at $0.20, 300K written at $5, 200K output at $20.
    expect(cost).toBeCloseTo(0.4 + 0.12 + 1.5 + 4, 10);
  });
});

describe("published OpenAI figures", () => {
  const load = (providerId: string, modelId: string): ModelCapabilityProfile =>
    loadModelCapabilityProfile(providerId, modelId, { dir: EMPTY_DIR });

  test.each([
    ["gpt-6.3-astra", 8, 40, 0.05],
    ["gpt-6.2-sol", 2, 10, 0.05],
    ["gpt-6.1-sol", 2, 10, 0.05],
    ["gpt-6.1-terra", 1, 5, 0.05],
    ["gpt-6-luna", 0.1, 0.5, 0.1],
    ["gpt-5.6", 5, 30, 0.1],
    ["gpt-5.6-terra", 2, 12, 0.1],
    ["gpt-5.6-luna", 0.2, 1.2, 0.1],
  ] as const)("%s: price, window and cache ratios", (modelId, input, output, ratio) => {
    const { price, cache, context } = load("openai", modelId);
    expect({
      input: price.input.value,
      output: price.output.value,
      readRatio: cache.readRatio.value,
      writeRatio: cache.writeRatio.value,
      rewriteReadRatio: cache.rewriteReadRatio.value,
      window: context.window.value,
    }).toEqual({ input, output, readRatio: ratio, writeRatio: 1.25, rewriteReadRatio: ratio, window: 1_050_000 });
  });

  test("an OpenAI model with no published row keeps the family ratios and no window", () => {
    const profile = load("openai", "gpt-5.5");
    expect(profile.cache.readRatio.value).toBe(0.5);
    expect(rewriteGateReadRatio(profile)).toBe(0.25);
    expect(profile.context.window.value).toBe("unknown");
  });

  test("openai-codex gpt-6.1-sol has Codex's 500k window, a live figure wins, and no API price or ratio applies", () => {
    const profile = load("openai-codex", "gpt-6.1-sol");
    expect(profile.context.window).toMatchObject({ value: 500_000, source: "curated" });
    expect(profile.price.input.value).toBe("unknown");
    expect(profile.cache.readRatio.value).toBe(0.5);
    const live = loadModelCapabilityProfile("openai-codex", "gpt-6.1-sol", { dir: EMPTY_DIR, reported: { "context.window": 372_000 } });
    expect(live.context.window).toMatchObject({ value: 372_000, source: "reported" });
  });
});

// --- Anthropic ----------------------------------------------------------------

const ANTHROPIC_MODEL_IDS = [
  "claude-sonnet-4-5",
  "claude-haiku-4-5",
  "claude-3-5-sonnet-20241022",
  "claude-2.1",
  "Claude-Opus-4-5",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
  // both the budget and the 4-6 pattern: the family decides first
  "claude-3-4-6",
  "claude-opus-4-8",
  "claude-opus-5-5",
  "claude-sonnet-5",
];

describe("anthropic: the request body is what the profile predicts", () => {
  test.each(ANTHROPIC_MODEL_IDS)("%s", async (modelId) => {
    const profile = resolve("anthropic", modelId);
    const wire = known(profile.reasoning.wire);
    expect([...known(profile.reasoning.levels)]).toEqual(predictedLevels(profile));

    for (const level of REQUESTABLE_LEVELS) {
      const { body } = await send(anthropic, buildRequest("anthropic", modelId, { reasoning: level }));
      const sent = predictedEffort(profile, level);
      const thinking = body.thinking as Record<string, unknown>;
      if (wire.kind === "budget") {
        expect(wire.path).toBe("thinking.budget_tokens");
        expect({ level, budget: thinking.budget_tokens }).toEqual({ level, budget: wire.tokens[sent] });
        expect(body.output_config).toBeUndefined();
      } else {
        expect(thinking.type).toBe("adaptive");
        expect({ level, output: body.output_config }).toEqual({ level, output: { effort: sent } });
      }
    }
  });

  test("cache.mode breakpoints: cache_control is on the request", async () => {
    expect(known(resolve("anthropic", "claude-opus-5-5").cache.mode)).toBe("breakpoints");
    const { body } = await send(anthropic, buildRequest("anthropic", "claude-opus-5-5"));
    expect((body.system as Record<string, unknown>[])[0]?.cache_control).toEqual({ type: "ephemeral" });
    expect(body.prompt_cache_key).toBeUndefined();
  });

  test("reasoning.replay encrypted-item: an owned signed thinking block is sent back verbatim", async () => {
    expect(known(resolve("anthropic", "claude-opus-5-5").reasoning.replay)).toBe("encrypted-item");
    const block = { type: "thinking", thinking: "t", signature: "sig" };
    const messages = assistantTurn({ providerId: "anthropic", kind: "thinking", data: block });
    const { body } = await send(anthropic, buildRequest("anthropic", "claude-opus-5", { messages }));
    expect((body.messages as { content: unknown[] }[])[1]?.content[0]).toMatchObject(block);
  });
});

// --- Gemini -------------------------------------------------------------------

const GEMINI_MODEL_IDS = [
  "gemini-3.7-flash",
  "gemini-3",
  "gemini-3-pro-preview",
  "Gemini-3-Pro",
  "gemini-2.5-pro",
  "gemini-2.5-flash-lite",
  // matches the glob `gemini-3*` but not the adapter's regex
  "gemini-30-flash",
];

describe("gemini: thinkingLevel / thinkingBudget is what the profile predicts", () => {
  test.each(GEMINI_MODEL_IDS)("%s", async (modelId) => {
    const profile = resolve("gemini", modelId);
    const wire = known(profile.reasoning.wire);
    expect([...known(profile.reasoning.levels)]).toEqual(predictedLevels(profile));

    for (const level of REQUESTABLE_LEVELS) {
      const { body } = await send(gemini, buildRequest("gemini", modelId, { reasoning: level }));
      const config = (body.generationConfig as Record<string, unknown>).thinkingConfig;
      const sent = predictedEffort(profile, level);
      if (wire.kind === "field") {
        expect(wire.path).toBe("generationConfig.thinkingConfig.thinkingLevel");
        expect({ level, config }).toEqual({ level, config: { includeThoughts: true, thinkingLevel: sent } });
      } else if (wire.kind === "budget") {
        expect(wire.path).toBe("generationConfig.thinkingConfig.thinkingBudget");
        expect({ level, config }).toEqual({ level, config: { includeThoughts: true, thinkingBudget: wire.tokens[sent] as number } });
      } else {
        throw new Error(`unexpected wire kind ${wire.kind}`);
      }
    }
    const { body } = await send(gemini, buildRequest("gemini", modelId, { reasoning: "off" }));
    expect((body.generationConfig as Record<string, unknown>).thinkingConfig).toBeUndefined();
  });

  test("reasoning.replay encrypted-item: an owned thought signature is sent back", async () => {
    expect(known(resolve("gemini", "gemini-2.5-pro").reasoning.replay)).toBe("encrypted-item");
    const messages = assistantTurn({ providerId: "gemini", kind: "thought_signature", data: { target: "text", signature: "sig" } });
    const { body } = await send(gemini, buildRequest("gemini", "gemini-2.5-pro", { messages }));
    expect((body.contents as { parts: unknown[] }[])[1]?.parts[0]).toEqual({ text: "answer", thoughtSignature: "sig" });
  });
});

// --- OpenAI and Codex ---------------------------------------------------------

const RESPONSES_CASES = [
  { providerId: "openai", build: openai, models: ["gpt-5.6", "gpt-5.6-terra", "gpt-5.6-luna", "gpt-4.1"] },
  { providerId: "openai-codex", build: codex, models: ["gpt-5.4", "gpt-6.1-sol"] },
] as const;

describe.each([...RESPONSES_CASES])("$providerId: the request is what the profile predicts", ({ providerId, build, models }) => {
  test.each([...models])("%s: reasoning.effort, include", async (modelId) => {
    const profile = resolve(providerId, modelId);
    expect(known(profile.reasoning.wire)).toEqual({ kind: "field", path: "reasoning.effort" });
    expect(known(profile.reasoning.replay)).toBe("encrypted-item");
    expect([...known(profile.reasoning.levels)]).toEqual(predictedLevels(profile));

    for (const level of REQUESTABLE_LEVELS) {
      const { body } = await send(build, buildRequest(providerId, modelId, { reasoning: level }));
      expect({ level, effort: (body.reasoning as Record<string, unknown>).effort }).toEqual({ level, effort: predictedEffort(profile, level) });
      expect(body.include).toEqual(["reasoning.encrypted_content"]);
    }
  });

  test("cache.keyTransport: body key and headers", async () => {
    const profile = resolve(providerId, models[0]);
    expect(known(profile.cache.mode)).toBe("key");
    const transport = known(profile.cache.keyTransport);
    const { body, headers } = await send(build, buildRequest(providerId, models[0], { promptCacheKey: "session-cache-key" }));
    expect(transport.body).toBe("prompt_cache_key");
    expect(body.prompt_cache_key).toBe("session-cache-key");
    for (const header of ["session-id", "thread-id"]) {
      const expected = (transport.headers ?? []).includes(header) ? "session-cache-key" : null;
      expect({ header, value: headers.get(header) }).toEqual({ header, value: expected });
    }
  });

  test("an owned reasoning item is sent back", async () => {
    const item = { type: "reasoning", id: "rs_1", encrypted_content: "opaque" };
    const messages = assistantTurn({ providerId, kind: "reasoning_item", data: item });
    const { body } = await send(build, buildRequest(providerId, models[0], { messages }));
    expect(body.input).toContainEqual(item);
  });
});

// --- Replay presets ----------------------------------------------------------

const REPLAY_BASE_URLS = [
  ...OPENAI_COMPAT_PROVIDERS.filter((p) => p.name !== "openai").map((p) => p.baseUrl),
  "https://api.minimax.io/v1",
  "https://api.minimaxi.com",
  "http://api.minimax.io:8080/proxy",
  "https://API.MINIMAXI.COM/v1",
  "https://api.deepseek.com/v1",
  "https://API.DEEPSEEK.COM",
  "https://sub.api.minimax.io",
  "https://api.minimax.io.example.com",
  "https://xapi.minimaxi.com",
  "https://api.deepseek.com.example.com",
  "https://deepseek.com",
  "https://example.com/api.deepseek.com",
  "not a url",
];

/** The hosts among them that get a replay mode; a subdomain or a lookalike gets none. */
const REPLAY_BY_HOST: Readonly<Record<string, string>> = { "api.minimax.io": "split", "api.minimaxi.com": "split", "api.deepseek.com": "reasoning-content" };
const hostOf = (baseUrl: string): string => (URL.canParse(baseUrl) ? new URL(baseUrl).hostname : "");

describe("replay by exact base-URL host, for any provider id", () => {
  test.each(REPLAY_BASE_URLS)("%s", (baseUrl) => {
    const expected = REPLAY_BY_HOST[hostOf(baseUrl)] ?? "unknown";
    for (const providerId of ["my-gateway", "deepseek", "grok"]) {
      const { reasoning, quirks } = resolve(providerId, "some-model", { baseUrl });
      expect(reasoning.replay.value).toBe(expected as "split");
      // Only DeepSeek's API refuses a tool request without the earlier reasoning.
      expect(quirks.value).toEqual(expected === "reasoning-content" ? { requiresToolReplay: true } : "unknown");
    }
  });

  test("the list holds every host with a replay mode", () => {
    expect(new Set(REPLAY_BASE_URLS.map(hostOf).filter((host) => host in REPLAY_BY_HOST))).toEqual(new Set(Object.keys(REPLAY_BY_HOST)));
  });

  test("the built-in deepseek gets its replay from the registry base URL alone", () => {
    expect(loadModelCapabilityProfile("deepseek", "deepseek-chat", { dir: EMPTY_DIR }).reasoning.replay.value).toBe("reasoning-content");
  });
});

// --- Replay and cache key on Chat Completions (flow 563) --------------------------

describe("replay, cache key and quirks a provider's page states", () => {
  const facts = (providerId: string, modelId: string): unknown => {
    const { reasoning, cache, quirks } = loadModelCapabilityProfile(providerId, modelId, { dir: EMPTY_DIR });
    return { replay: reasoning.replay.value, key: cache.keyTransport.value, quirks: quirks.value };
  };
  const NOTHING = { replay: "unknown", key: "unknown", quirks: "unknown" };
  const KIMI = { replay: "reasoning-content", key: { body: "prompt_cache_key" }, quirks: { temperature: false } };
  const GLM = { ...NOTHING, replay: "reasoning-content" };
  const CEREBRAS = { ...NOTHING, replay: "reasoning" };

  // Read 2026-12-21.
  test.each([
    ["moonshot", "kimi-k3", KIMI],
    ["moonshot", "kimi-k3.1-pro", KIMI],
    ["moonshot", "kimi-k3.1-pro-highspeed", KIMI],
    ["moonshot", "kimi-k2.7-code", NOTHING],
    ["zai", "glm-5.4", GLM],
    ["zai-coding", "glm-5.4-flash", GLM],
    ["zai", "glm-5.10", GLM],
    ["zai", "glm-6", GLM],
    ["zai", "glm-5.3", NOTHING],
    ["zai-coding", "glm-5.3", NOTHING],
    ["zai", "glm-5", NOTHING],
    ["zai", "glm-4.7", NOTHING],
    ["cerebras", "qwen-3.8-27b", CEREBRAS],
    ["cerebras", "zai-glm-5.3-flash", CEREBRAS],
    ["cerebras", "kimi-k3", CEREBRAS],
    ["cerebras", "kimi-k3.1-pro", CEREBRAS],
    ["cerebras", "inkling-2-small", { ...CEREBRAS, key: { body: "prompt_cache_key" } }],
    ["cerebras", "gpt-oss-120b", NOTHING],
    ["cerebras", "gemma-4-31b", NOTHING],
    ["groq", "openai/gpt-oss-120b", NOTHING],
    ["grok", "grok-4.7", NOTHING],
    ["openrouter", "anthropic/claude-sonnet-4.5", { replay: "reasoning-details", key: { body: "session_id" }, quirks: { thinkingBoundToPrefix: false } }],
    ["openrouter", "moonshotai/kimi-k3", { replay: "reasoning-details", key: { body: "session_id" }, quirks: "unknown" }],
  ] as const)("%s %s", (providerId, modelId, expected) => {
    expect(facts(providerId, modelId)).toEqual(expected);
  });

  test("every such row names its official page and the date it was read", () => {
    const rows = CURATED_CAPABILITY_ROWS.filter(({ provider, values }) => {
      const replay = values["reasoning.replay"];
      return ["moonshot", "zai", "zai-coding", "cerebras", "openrouter"].includes(provider) && (replay !== undefined || values["cache.keyTransport"] !== undefined);
    });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.mirrors).toMatch(/^https:\/\/\S+(, https:\/\/\S+)* \(checked 2026-12-21\)$/);
  });
});

// --- Compaction ---------------------------------------------------------------

test("context.compactAt is needsCompaction's boundary", () => {
  for (const providerId of ["anthropic", "openai", "gemini", "ollama", "grok", "custom"]) {
    const compactAt = known(resolve(providerId, "some-model").context.compactAt);
    for (const window of [100, 1000, 8192, 128_000, 131_072, 200_000, 1_000_000, 2_000_000]) {
      const boundary = Math.ceil(compactAt * window);
      expect({ window, at: needsCompaction(boundary, window) }).toEqual({ window, at: true });
      expect({ window, below: needsCompaction(boundary - 1, window) }).toEqual({ window, below: false });
    }
  }
});

// --- API family ---------------------------------------------------------------

/** The API a request URL belongs to. */
function apiOfUrl(url: string): string {
  const path = new URL(url).pathname;
  if (path.endsWith("/chat/completions")) return "chat-completions";
  if (path.endsWith("/responses")) return "responses";
  if (path.endsWith("/v1/messages")) return "anthropic-messages";
  if (path.endsWith(":streamGenerateContent")) return "gemini";
  return path;
}

const COMPAT_NAMES = OPENAI_COMPAT_PROVIDERS.map((p) => p.name).filter((name) => name !== "openai");

const API_CASES: readonly (readonly [string, string])[] = [
  ...COMPAT_NAMES.map((name) => [name, "chat-completions"] as const),
  ["anthropic", "anthropic-messages"],
  ["openai", "responses"],
  ["openai-codex", "responses"],
  ["gemini", "gemini"],
  ["ollama", "chat-completions"],
];

describe("api: the profile names the endpoint makeProvider's adapter calls", () => {
  const env: Record<string, string> = { ANTHROPIC_API_KEY: "fixture-key", GEMINI_API_KEY: "fixture-key" };
  for (const provider of OPENAI_COMPAT_PROVIDERS) if (provider.envKey !== undefined) env[provider.envKey] = "fixture-key";

  test.each(API_CASES.map((c) => [...c]))("%s -> %s", async (name, api) => {
    expect(known(loadModelCapabilityProfile(name!, "some-model", { dir: EMPTY_DIR }).api)).toBe(api as "responses");
    const { url } = await send(
      (transport) =>
        makeProvider(name!, "some-model", {
          fetch: transport,
          env,
          configDir: EMPTY_DIR,
          openAiCodexGrant: async () => ({ access: "fixture-access", accountId: "fixture-account" }),
        }),
      buildRequest(name!, "some-model"),
    );
    expect(apiOfUrl(url)).toBe(api!);
  });
});

// --- Nothing is invented --------------------------------------------------------

describe("providers the code holds no facts about stay unknown", () => {
  // The built-in registry ids a curated effort row names (see "effort on Chat Completions"), and the levels that
  // row states. Every other registry id of these providers keeps the full all-unknown check (review F-001).
  const GPT_OSS: readonly ReasoningEffortLevel[] = ["low", "medium", "high"];
  const GLM_5_2: readonly ReasoningEffortLevel[] = ["minimal", "low", "medium", "high", "xhigh", "max"];
  const EFFORT_ROW_IDS: Readonly<Record<string, readonly ReasoningEffortLevel[]>> = {
    "zai/glm-5.2": GLM_5_2,
    "zai-coding/glm-5.2": GLM_5_2,
    "groq/gpt-oss-120b": GPT_OSS,
    "cerebras/gpt-oss-120b": GPT_OSS,
  };
  const PROVIDERS = ["grok", "zai", "zai-coding", "moonshot", "groq", "cerebras", "github-copilot", "rapid-mlx"];
  const registryModels = (providerId: string): readonly string[] => OPENAI_COMPAT_PROVIDERS.find((p) => p.name === providerId)?.models ?? [];
  const unknown = { value: "unknown", source: "unknown" } as const;

  test("every id the table names is a built-in registry model, so the table cannot drift from the registry", () => {
    for (const id of Object.keys(EFFORT_ROW_IDS)) {
      const [providerId, ...model] = id.split("/");
      expect({ id, inRegistry: registryModels(providerId!).includes(model.join("/")) }).toEqual({ id, inRegistry: true });
    }
  });

  test.each(PROVIDERS)("%s", (providerId) => {
    for (const modelId of [...registryModels(providerId), "some-model", "claude-sonnet-4-5", "gemini-3"]) {
      const { reasoning, cache, quirks } = loadModelCapabilityProfile(providerId, modelId, { dir: EMPTY_DIR });
      const levels = EFFORT_ROW_IDS[`${providerId}/${modelId}`];
      if (levels === undefined) {
        expect({ modelId, levels: reasoning.levels, clamp: reasoning.clamp, wire: reasoning.wire }).toEqual({ modelId, levels: unknown, clamp: unknown, wire: unknown });
      } else {
        // A curated row gives the model its stated levels and the field they go in, and nothing else.
        expect({ modelId, levels: reasoning.levels.source, wire: reasoning.wire.source }).toEqual({ modelId, levels: "curated", wire: "curated" });
        expect({ modelId, levels: known(reasoning.levels), wire: known(reasoning.wire) }).toEqual({ modelId, levels, wire: { kind: "field", path: "reasoning_effort" } });
        expect({ modelId, clamp: reasoning.clamp }).toEqual({ modelId, clamp: unknown });
      }
      expect({ modelId, defaultEffort: reasoning.defaultEffort, replay: reasoning.replay }).toEqual({ modelId, defaultEffort: unknown, replay: unknown });
      expect({ modelId, ...cache }).toEqual({
        modelId,
        mode: unknown,
        keyTransport: unknown,
        readRatio: unknown,
        writeRatio: unknown,
        rewriteReadRatio: unknown,
      });
      expect({ modelId, quirks }).toEqual({ modelId, quirks: unknown });
    }
  });
});

// --- Effort on Chat Completions (flow 550) ----------------------------------------

describe("effort on Chat Completions", () => {
  const load = (providerId: string, modelId: string, baseUrl?: string): ModelCapabilityProfile =>
    loadModelCapabilityProfile(providerId, modelId, { dir: EMPTY_DIR, ...(baseUrl === undefined ? {} : { baseUrl }) });
  const FIELD = { kind: "field", path: "reasoning_effort" } as const;

  // [provider, model, levels, baseUrl?]: what each provider's page states, read 2026-12-20.
  const ROWS: readonly (readonly [string, string, readonly ReasoningEffortLevel[], string?])[] = [
    ["deepseek", "deepseek-flash", ["low", "high", "max"]],
    ["deepseek", "deepseek-v4-pro", ["low", "high", "max"]],
    ["zai", "glm-5.4", ["low", "high", "max"]],
    ["zai", "glm-5.3", ["low", "high", "max"]],
    ["zai", "glm-5.3-flash-x", ["low", "high", "max"]],
    ["zai-coding", "glm-5.3", ["low", "high", "max"]],
    ["zai", "glm-5.2", ["minimal", "low", "medium", "high", "xhigh", "max"]],
    ["zai-coding", "glm-5.2", ["minimal", "low", "medium", "high", "xhigh", "max"]],
    ["moonshot", "kimi-k3", ["low", "high", "max"]],
    ["moonshot", "kimi-k3.1-pro-highspeed", ["low", "high", "max"]],
    ["groq", "openai/gpt-oss-20b", ["low", "medium", "high"]],
    ["groq", "openai/gpt-oss-120b", ["low", "medium", "high"]],
    ["groq", "meta-models/muse-spark-open", ["low", "medium", "high", "xhigh"]],
    ["cerebras", "gpt-oss-120b", ["low", "medium", "high"]],
    ["cerebras", "qwen-3.8-27b", ["low", "medium", "high"]],
    ["cerebras", "kimi-k3", ["low", "high", "max"]],
    ["cerebras", "kimi-k3.1-pro", ["low", "medium", "high", "max"]],
    ["cerebras", "zai-glm-5.3-flash", ["low", "high", "max"]],
    ["cerebras", "gemma-4-31b", ["low", "medium", "high"]],
    ["cerebras", "inkling-2-small", ["minimal", "low", "medium", "high", "xhigh", "max"]],
    ["grok", "grok-4.7", ["low", "medium", "high", "xhigh"]],
    ["minimax", "MiniMax-M4", ["low", "medium", "high", "xhigh", "max"], "https://api.minimax.io/v1"],
    ["minimax", "MiniMax-M4-Highspeed", ["low", "medium", "high", "xhigh", "max"], "https://api.minimax.io/v1"],
    ["my-gateway", "MiniMax-M3.1-Flash", ["low", "medium", "high", "xhigh", "max"], "https://api.minimax.io/v1"],
  ];

  test.each(ROWS.map((row) => [`${row[0]} ${row[1]}`, row] as const))("%s: a reasoning_effort wire with the stated levels", (_name, [provider, model, levels, baseUrl]) => {
    const { reasoning } = load(provider, model, baseUrl);
    expect(known(reasoning.wire)).toEqual(FIELD);
    expect(known(reasoning.levels)).toEqual(levels);
    expect(reasoning.defaultEffort.source).toBe("unknown");
    expect("pattern" in reasoning.levels).toBe(true);
  });

  test("every row names its official page and the date it was read", () => {
    for (const row of CURATED_CAPABILITY_ROWS) {
      // Rows that mirror an adapter's code (Gemini, OpenAI) name that code, not a page.
      if (row.values["reasoning.wire"]?.kind !== "field" || ["gemini", "openai", "openai-codex"].includes(row.provider)) continue;
      expect(row.mirrors).toMatch(/^https:\/\/\S+ \(checked 2026-12-2[01](, and measured on Chat Completions)?\)$/);
    }
  });

  test("DeepSeek clamps what its page accepts: minimal -> low, medium and xhigh -> high", () => {
    const profile = load("deepseek", "deepseek-v4-pro");
    expect(effectiveReasoningEffort(profile, "minimal")).toBe("low");
    expect(effectiveReasoningEffort(profile, "medium")).toBe("high");
    expect(effectiveReasoningEffort(profile, "xhigh")).toBe("high");
    expect(effectiveReasoningEffort(profile, "max")).toBe("max");
  });

  test("a MiniMax model off its own host has no wire", () => {
    expect(load("minimax", "MiniMax-M4", "https://api.minimaxi.com/v1").reasoning.wire.source).toBe("unknown");
    expect(load("minimax", "MiniMax-M3", "https://api.minimax.io/v1").reasoning.wire.source).toBe("unknown");
  });

  test("an id no row names has no wire", () => {
    for (const [provider, model] of [
      ["deepseek", "deepseek-reasoner"],
      ["zai", "glm-4.7"],
      ["moonshot", "kimi-k2-turbo-preview"],
      ["groq", "qwen/qwen3.8-27b"],
      ["cerebras", "llama-3.3-70b"],
    ] as const) {
      expect(load(provider, model).reasoning.wire.source).toBe("unknown");
    }
  });

  test("OpenRouter: the vendor family's levels with OpenRouter's own reasoning.effort wire", () => {
    const { reasoning } = load("openrouter", "deepseek/deepseek-v4-pro");
    expect(known(reasoning.wire)).toEqual({ kind: "field", path: "reasoning.effort" });
    expect("pattern" in reasoning.wire && reasoning.wire.pattern).toBe("openrouter/*");
    expect(known(reasoning.levels)).toEqual(["low", "high", "max"]);
    expect(known(load("openrouter", "deepseek/deepseek-v4-pro").reasoning.clamp)).toEqual({ minimal: "low", medium: "high", xhigh: "high" });
  });

  test("OpenRouter: a model of an unknown family has a wire and unknown levels, so nothing is sent", () => {
    const profile = load("openrouter", "qwen/qwen-2.5-7b-instruct");
    expect(known(profile.reasoning.wire)).toEqual({ kind: "field", path: "reasoning.effort" });
    expect(profile.reasoning.levels.source).toBe("unknown");
    expect(effectiveReasoningEffort(profile, "high")).toBeUndefined();
  });

  test("github-copilot, and a grok model that was not measured on Chat Completions, resolve to no wire", () => {
    for (const [provider, model] of [
      ["github-copilot", "grok-4.7"],
      ["github-copilot", "gpt-5.6"],
      ["grok", "grok-4.6"],
      ["grok", "grok-4.5"],
      ["grok", "some-model"],
    ] as const) {
      expect(load(provider, model).reasoning.wire.source).toBe("unknown");
    }
  });

  test("makeProvider sends grok-4.7 the asked level, clamps max to xhigh, and adds nothing when no effort is asked", async () => {
    const env = { XAI_API_KEY: "fixture-key" };
    const build = (transport: typeof fetch): ProviderPort => makeProvider("grok", "grok-4.7", { fetch: transport, env, configDir: EMPTY_DIR });
    const sent = async (reasoning?: string): Promise<unknown> => (await send(build, buildRequest("grok", "grok-4.7", reasoning === undefined ? {} : { reasoning }))).body.reasoning_effort;
    expect(await sent("low")).toBe("low");
    expect(await sent("max")).toBe("xhigh");
    expect(await sent("off")).toBeUndefined();
    expect(await sent()).toBeUndefined();
  });

  test("makeProvider sends the effort for a DeepSeek model, and nothing for a model without a wire", async () => {
    const env = { DEEPSEEK_API_KEY: "fixture-key" };
    const build = (transport: typeof fetch): ProviderPort => makeProvider("deepseek", "deepseek-v4-pro", { fetch: transport, env, configDir: EMPTY_DIR });
    const withWire = await send(build, buildRequest("deepseek", "deepseek-v4-pro", { reasoning: "medium" }));
    expect(withWire.body.reasoning_effort).toBe("high");
    const off = await send(build, buildRequest("deepseek", "deepseek-v4-pro", { reasoning: "off" }));
    expect(off.body.reasoning_effort).toBeUndefined();
    const unknown = await send(build, buildRequest("deepseek", "deepseek-reasoner", { reasoning: "high" }));
    expect(unknown.body.reasoning_effort).toBeUndefined();
  });
});

// --- Snapshot -------------------------------------------------------------------

const SNAPSHOT_CASES: readonly (readonly [name: string, providerId: string, modelId: string, baseUrl?: string])[] = [
  ["anthropic adaptive", "anthropic", "claude-opus-4-8"],
  ["anthropic budget", "anthropic", "claude-haiku-4-5"],
  ["anthropic 4-6 without xhigh", "anthropic", "claude-opus-4-6"],
  ["gemini thinkingBudget", "gemini", "gemini-2.5-pro"],
  ["gemini thinkingLevel", "gemini", "gemini-3.7-flash"],
  ["openai", "openai", "gpt-5.6"],
  ["openai-codex", "openai-codex", "gpt-5.4"],
  ["ollama", "ollama", "llama3.1:latest"],
  ...COMPAT_NAMES.map((name) => [`compat ${name}`, name, "some-model"] as const),
  ["replay preset api.minimax.io", "my-minimax", "MiniMax-M3", "https://api.minimax.io/v1"],
  ["replay preset api.minimaxi.com", "my-minimax-cn", "MiniMax-M3", "https://api.minimaxi.com/v1"],
  ["rewrite ratio claude substring", "my-claude", "some-model"],
  ["rewrite ratio codex substring", "my-codex", "some-model"],
  ["rewrite ratio google substring", "google-x", "some-model"],
  ["gateway anthropic vendor", "openrouter", "anthropic/claude-sonnet-4.5"],
  ["gateway google vendor", "openrouter", "google/gemini-3-pro"],
  ["gateway openai vendor", "openrouter", "openai/gpt-5.6"],
  ["gateway deepseek vendor", "openrouter", "deepseek/deepseek-reasoner"],
  ["gateway minimax vendor", "openrouter", "minimax/minimax-m3"],
  ["gateway vendor without a family", "openrouter", "qwen/qwen-2.5-7b-instruct"],
  ["unknown custom provider", "custom", "some-model"],
];

describe("resolved profile per curated family (empty store)", () => {
  test.each(SNAPSHOT_CASES.map((c) => [c[0], c] as const))("%s", (_name, [, providerId, modelId, baseUrl]) => {
    const options = { dir: EMPTY_DIR, ...(baseUrl === undefined ? {} : { baseUrl }) };
    expect(loadModelCapabilityProfile(providerId, modelId, options)).toMatchSnapshot();
  });
});

// https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks, read 2026-12-21.
describe("which Claude models check what their thinking was written after", () => {
  const checks = (providerId: string, modelId: string) => {
    const quirks = resolveModelCapability({ providerId, modelId }).quirks.value;
    return quirks === "unknown" ? undefined : quirks.thinkingBoundToPrefix;
  };
  test.each(["claude-fable-5-2", "claude-mythos-5-2", "claude-fable-5-1", "claude-mythos-5-1", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5-20261001", "claude-opus-5-5[1m]"])("%s does", (model) => {
    expect(checks("anthropic", model)).toBe(true);
  });
  test("an id keryx does not know is taken to", () => {
    expect(checks("anthropic", "claude-opus-6")).toBe(true);
  });
  test.each(["claude-opus-5", "claude-opus-5-20260101", "claude-sonnet-5", "claude-opus-4-8", "claude-sonnet-4-6", "claude-haiku-4-5-20251001", "claude-opus-4-20250514", "claude-3-5-sonnet-20241022", "claude-2.1", "claude-fable-5", "claude-opus-5-latest", "claude-opus-5[1m]"])("%s does not", (model) => {
    expect(checks("anthropic", model)).toBe(false);
  });
  test("a gateway's spelling answers the same, and another vendor's model has no such fact", () => {
    expect(checks("openrouter", "anthropic/claude-sonnet-5.5")).toBe(true);
    expect(checks("openrouter", "anthropic/claude-sonnet-5.5:batch")).toBe(true);
    expect(checks("openrouter", "anthropic/claude-sonnet-4.5")).toBe(false);
    expect(checks("openrouter", "anthropic/claude-opus-5:batch")).toBe(false);
    expect(checks("openai", "gpt-5.5")).toBeUndefined();
  });
  test("an OpenRouter id that can lead to such a model does: a vendor's newest one, or a router", () => {
    expect(checks("openrouter", "~anthropic/claude-opus-latest")).toBe(true);
    expect(checks("openrouter", "openrouter/auto")).toBe(true);
    expect(checks("openrouter", "~moonshotai/kimi-latest")).toBeUndefined();
  });
});
