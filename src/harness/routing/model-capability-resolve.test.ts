// ADR-0001 (docs/decisions/model-profiles) flow P1 — the layered resolver and
// the persistence of capability values. Hermetic: every test that touches the
// store uses a fresh `mkdtemp` dir, never the real config dir.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { addProviderAccount } from "../../lib/provider-accounts";
import type { CapabilityFieldPath, CapabilityValues, ModelCapabilityProfile, PartialCapabilities, StoredCapabilities } from "./model-capability";
import type { CuratedCapabilityRow } from "./model-capability-curated";
import {
  effectiveReasoningEffort,
  loadModelCapabilityProfile,
  matchCapabilityRows,
  resolveModelCapability,
  rewriteGateReadRatio,
  type ResolveCapabilityInput,
} from "./model-capability-resolve";
import {
  loadModelProfiles,
  loadStoredModelProfiles,
  modelProfilesFilePath,
  profileKey,
  refreshModelProfiles,
  setModelCapabilityField,
  setModelProfileField,
  type ModelCapabilityUpdate,
  type ModelProfile,
  type NumericProfileField,
} from "./model-profile";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-model-capability-"));
  roots.push(dir);
  return dir;
}

const AT = "2026-12-19T00:00:00.000Z";
const NOW = (): number => Date.parse(AT);

const UNKNOWN = { value: "unknown", source: "unknown" } as const;
const NO_COLUMN: NumericProfileField = UNKNOWN;

/** An in-memory stored profile for the pure resolver. */
function storedProfile(overrides: Partial<ModelProfile> = {}): ModelProfile {
  return {
    providerId: "acme",
    modelId: "alpha-1",
    strengthTier: { value: "standard", source: "guessed" },
    priceInputPerMillion: NO_COLUMN,
    priceOutputPerMillion: NO_COLUMN,
    contextLength: NO_COLUMN,
    priority: { value: 0, source: "auto" },
    available: true,
    chatCapable: true,
    lastSeenAt: AT,
    refreshedAt: AT,
    ...overrides,
  };
}

function row(model: string, values: PartialCapabilities, extra: Partial<CuratedCapabilityRow> = {}): CuratedCapabilityRow {
  return { provider: "acme", model, values, mirrors: "test row", ...extra };
}

function fieldAt(profile: ModelCapabilityProfile, dotted: CapabilityFieldPath): unknown {
  return dotted.split(".").reduce<unknown>((node, key) => (node as Record<string, unknown>)[key], profile);
}

// ---------------------------------------------------------------------------
// Precedence
// ---------------------------------------------------------------------------

describe("layer precedence", () => {
  const exactRow = row("alpha-1", { "context.window": 2_000 });
  const patternRow = row("alpha-*", { "context.window": 1_000 });
  const rows = [patternRow, exactRow];
  const base: ResolveCapabilityInput = { providerId: "acme", modelId: "alpha-1", rows };
  const column = (value: number, source: "operator" | "measured" | "reported" | "curated"): ModelProfile =>
    storedProfile({ contextLength: { value, source } });
  const window = (input: Partial<ResolveCapabilityInput>): unknown => resolveModelCapability({ ...base, ...input }).context.window;
  const live: PartialCapabilities = { "context.window": 4_000 };
  const session: PartialCapabilities = { "context.window": 9_000 };

  test("session beats operator", () => {
    expect(window({ session, stored: column(7_000, "operator"), reported: live })).toEqual({ value: 9_000, source: "session" });
  });

  test("operator beats a live reported value", () => {
    expect(window({ stored: column(7_000, "operator"), reported: live })).toEqual({ value: 7_000, source: "operator" });
  });

  test("measured beats a live reported value", () => {
    expect(window({ stored: column(6_000, "measured"), reported: live })).toEqual({ value: 6_000, source: "measured" });
  });

  test("a live reported value beats a stored reported one", () => {
    expect(window({ stored: column(5_000, "reported"), reported: live })).toEqual({ value: 4_000, source: "reported" });
  });

  test("a stored reported value beats the curated rows", () => {
    expect(window({ stored: column(5_000, "reported") })).toEqual({ value: 5_000, source: "reported" });
  });

  test("the curated seed column beats a curated exact-id row and names no pattern", () => {
    expect(window({ stored: column(3_000, "curated") })).toEqual({ value: 3_000, source: "curated" });
  });

  test("an exact-id row beats a pattern row", () => {
    expect(window({})).toEqual({ value: 2_000, source: "curated", pattern: "acme/alpha-1" });
  });

  test("a pattern row is used when no exact-id row matches", () => {
    expect(window({ modelId: "alpha-2" })).toEqual({ value: 1_000, source: "curated", pattern: "acme/alpha-*" });
  });

  test("nothing matching is unknown", () => {
    expect(window({ modelId: "beta-1" })).toEqual(UNKNOWN);
  });

  test("the same order holds for a field stored in the capabilities map", () => {
    const readRatio = (input: Partial<ResolveCapabilityInput>): unknown =>
      resolveModelCapability({ ...base, rows: [row("*", { "cache.readRatio": 0.5 })], ...input }).cache.readRatio;
    const map = (value: number, source: "operator" | "measured" | "reported"): ModelProfile =>
      storedProfile({ capabilities: { "cache.readRatio": { value, source, at: AT } } });
    const reported: PartialCapabilities = { "cache.readRatio": 0.4 };

    expect(readRatio({ session: { "cache.readRatio": 0.05 }, stored: map(0.1, "operator") })).toEqual({ value: 0.05, source: "session" });
    expect(readRatio({ stored: map(0.1, "operator"), reported })).toEqual({ value: 0.1, source: "operator" });
    expect(readRatio({ stored: map(0.2, "measured"), reported })).toEqual({ value: 0.2, source: "measured" });
    expect(readRatio({ stored: map(0.3, "reported"), reported })).toEqual({ value: 0.4, source: "reported" });
    expect(readRatio({ stored: map(0.3, "reported") })).toEqual({ value: 0.3, source: "reported" });
    expect(readRatio({})).toEqual({ value: 0.5, source: "curated", pattern: "acme/*" });
  });
});

describe("globalEffort", () => {
  const base: ResolveCapabilityInput = { providerId: "acme", modelId: "alpha-1", rows: [], globalEffort: "low" };
  const effort = (input: Partial<ResolveCapabilityInput>): unknown =>
    resolveModelCapability({ ...base, ...input }).reasoning.defaultEffort;
  const map = (source: "operator" | "measured" | "reported"): ModelProfile =>
    storedProfile({ capabilities: { "reasoning.defaultEffort": { value: "high", source, at: AT } } });

  test("fills the default effort of a model that has none, as an operator value", () => {
    expect(effort({})).toEqual({ value: "low", source: "operator" });
  });

  test("fills no other field", () => {
    const profile = resolveModelCapability(base);
    expect(profile.reasoning.levels).toEqual(UNKNOWN);
    expect(profile.reasoning.wire).toEqual(UNKNOWN);
  });

  test("never replaces a per-model value", () => {
    expect(effort({ rows: [row("*", { "reasoning.defaultEffort": "medium" })] })).toEqual({
      value: "medium",
      source: "curated",
      pattern: "acme/*",
    });
    expect(effort({ reported: { "reasoning.defaultEffort": "minimal" } })).toEqual({ value: "minimal", source: "reported" });
    expect(effort({ stored: map("reported") })).toEqual({ value: "high", source: "reported" });
    expect(effort({ stored: map("measured") })).toEqual({ value: "high", source: "measured" });
  });

  test("session and operator override it", () => {
    expect(effort({ session: { "reasoning.defaultEffort": "max" } })).toEqual({ value: "max", source: "session" });
    expect(effort({ stored: map("operator") })).toEqual({ value: "high", source: "operator" });
  });
});

// ---------------------------------------------------------------------------
// Pattern specificity
// ---------------------------------------------------------------------------

describe("pattern specificity", () => {
  const ratio = (rows: readonly CuratedCapabilityRow[], modelId: string, baseUrl?: string): unknown =>
    resolveModelCapability({ providerId: "acme", modelId, rows, ...(baseUrl !== undefined ? { baseUrl } : {}) }).cache.writeRatio;

  test("an exact id beats a pattern, even one with a modelTest, declared first", () => {
    const rows = [
      row("alpha-2*", { "cache.writeRatio": 1 }, { modelTest: /alpha/ }),
      row("alpha-2", { "cache.writeRatio": 2 }),
    ];
    expect(ratio(rows, "alpha-2")).toEqual({ value: 2, source: "curated", pattern: "acme/alpha-2" });
  });

  test("a longer literal beats a shorter one", () => {
    const rows = [
      row("*", { "cache.writeRatio": 1 }),
      row("alpha-*", { "cache.writeRatio": 2 }),
      row("alpha-2*", { "cache.writeRatio": 3 }),
    ];
    expect(ratio(rows, "alpha-2-mini")).toEqual({ value: 3, source: "curated", pattern: "acme/alpha-2*" });
    expect(matchCapabilityRows({ provider: "acme", model: "alpha-2-mini" }, rows).map((r) => r.model)).toEqual(["alpha-2*", "alpha-*", "*"]);
  });

  test("a modelTest row beats a plain `*` row, and is skipped when the test fails", () => {
    const rows = [row("*", { "cache.writeRatio": 1 }), row("*", { "cache.writeRatio": 2 }, { modelTest: /mini/ })];
    expect(ratio(rows, "alpha-mini")).toEqual({ value: 2, source: "curated", pattern: "acme/*" });
    expect(ratio(rows, "alpha-max")).toEqual({ value: 1, source: "curated", pattern: "acme/*" });
  });

  test("rows of equal specificity keep their declared order", () => {
    const first = row("alph*", { "cache.writeRatio": 1 });
    const second = row("*beta", { "cache.writeRatio": 2 });
    expect(ratio([first, second], "alpha-beta")).toEqual({ value: 1, source: "curated", pattern: "acme/alph*" });
    expect(ratio([second, first], "alpha-beta")).toEqual({ value: 2, source: "curated", pattern: "acme/*beta" });
  });

  test("a named provider beats `*`, and a host row beats the same row without a host", () => {
    const rows = [
      row("*", { "cache.writeRatio": 1 }, { provider: "*" }),
      row("*", { "cache.writeRatio": 2 }),
      row("*", { "cache.writeRatio": 3 }, { host: "api.acme.test" }),
    ];
    expect(ratio(rows, "alpha", "https://api.acme.test/v1")).toEqual({ value: 3, source: "curated", pattern: "acme/*@api.acme.test" });
    expect(ratio(rows, "alpha", "https://proxy.test/v1")).toEqual({ value: 2, source: "curated", pattern: "acme/*" });
    expect(ratio(rows, "alpha", "not a url")).toEqual({ value: 2, source: "curated", pattern: "acme/*" });
  });

  test("a field the most specific row lacks comes from the next one", () => {
    const rows = [row("*", { api: "gemini", "cache.writeRatio": 1 }), row("alpha", { "cache.writeRatio": 2 })];
    const profile = resolveModelCapability({ providerId: "acme", modelId: "alpha", rows });
    expect(profile.cache.writeRatio).toEqual({ value: 2, source: "curated", pattern: "acme/alpha" });
    expect(profile.api).toEqual({ value: "gemini", source: "curated", pattern: "acme/*" });
  });

  test("providerType keys the rows while providerId stays in the profile", () => {
    const profile = resolveModelCapability({ providerId: "acme-2", providerType: "acme", modelId: "alpha", rows: [row("*", { api: "gemini" })] });
    expect(profile.providerId).toBe("acme-2");
    expect(profile.api).toEqual({ value: "gemini", source: "curated", pattern: "acme/*" });
  });
});

// ---------------------------------------------------------------------------
// Gateway split (owner decision 2)
// ---------------------------------------------------------------------------

describe("gateway models", () => {
  const openrouter = (modelId: string, extra: Partial<ResolveCapabilityInput> = {}): ModelCapabilityProfile =>
    resolveModelCapability({ providerId: "openrouter", modelId, baseUrl: "https://openrouter.ai/api", ...extra });

  const NOT_INHERITED: readonly CapabilityFieldPath[] = [
    "context.window",
    "context.maxOutput",
    "cache.mode",
    "cache.readRatio",
    "cache.writeRatio",
    "cache.rewriteReadRatio",
    "price.input",
    "price.output",
  ];
  const REASONING: readonly CapabilityFieldPath[] = [
    "reasoning.levels",
    "reasoning.defaultEffort",
    "reasoning.clamp",
    "reasoning.wire",
    "reasoning.replay",
  ];
  // The shipped OpenRouter rows give every gateway model the effort wire (flow 550), the replay mode and the
  // cache key transport (flow 563) of OpenRouter's own API; the other reasoning fields come from the vendor family.
  const GATEWAY_WIRE = { value: { kind: "field", path: "reasoning.effort" }, source: "curated", pattern: "openrouter/*" } as const;
  const GATEWAY_REPLAY = { value: "reasoning-details", source: "curated", pattern: "openrouter/*" } as const;
  const GATEWAY_KEY = { value: { body: "session_id" }, source: "curated", pattern: "openrouter/*" } as const;
  const FAMILY_REASONING = REASONING.filter((dotted) => dotted !== "reasoning.wire" && dotted !== "reasoning.replay");
  function expectNoFamilyReasoning(profile: ModelCapabilityProfile, modelId?: string): void {
    for (const dotted of [...FAMILY_REASONING, "quirks"] as const) expect({ modelId, dotted, field: fieldAt(profile, dotted) }).toEqual({ modelId, dotted, field: UNKNOWN });
    expect(profile.reasoning.wire).toEqual(GATEWAY_WIRE);
    expect(profile.reasoning.replay).toEqual(GATEWAY_REPLAY);
  }

  function expectGatewayOwnedFieldsUnknown(profile: ModelCapabilityProfile, keyTransport: unknown = GATEWAY_KEY): void {
    expect(profile.cache.keyTransport).toEqual(keyTransport as typeof GATEWAY_KEY);
    for (const dotted of NOT_INHERITED) expect({ dotted, field: fieldAt(profile, dotted) }).toEqual({ dotted, field: UNKNOWN });
  }

  test("x-ai inherits reasoning and quirks from the grok family, and nothing else", () => {
    // The shipped grok rows hold no reasoning fact, so the family is supplied through the seam.
    const grok = row(
      "grok-*",
      {
        api: "responses",
        "context.window": 256_000,
        "context.maxOutput": 8_000,
        "context.compactAt": 0.5,
        "reasoning.levels": ["low", "high"],
        "reasoning.defaultEffort": "high",
        "reasoning.wire": { kind: "field", path: "reasoning_effort" },
        "reasoning.replay": "reasoning-content",
        "cache.mode": "key",
        "cache.keyTransport": { body: "prompt_cache_key" },
        "cache.readRatio": 0.25,
        "cache.writeRatio": 1,
        "cache.rewriteReadRatio": 0.25,
        "price.input": 3,
        "price.output": 15,
        quirks: { maxTokensField: "max_completion_tokens" },
      },
      { provider: "grok" },
    );
    const profile = openrouter("x-ai/grok-4.7", { rows: [grok], globalEffort: "low" });
    const fromFamily = { source: "curated", pattern: "grok/grok-*" } as const;
    expect(profile.reasoning.levels).toEqual({ value: ["low", "high"], ...fromFamily });
    expect(profile.reasoning.defaultEffort).toEqual({ value: "high", ...fromFamily });
    expect(profile.reasoning.wire).toEqual({ value: { kind: "field", path: "reasoning_effort" }, ...fromFamily });
    expect(profile.reasoning.replay).toEqual({ value: "reasoning-content", ...fromFamily });
    expect(profile.quirks).toEqual({ value: { maxTokensField: "max_completion_tokens" }, ...fromFamily });
    expect(profile.api).toEqual(UNKNOWN);
    expect(profile.context.compactAt).toEqual(UNKNOWN);
    expectGatewayOwnedFieldsUnknown(profile, UNKNOWN);
  });

  test("the gateway's own row beats the vendor family for the same field", () => {
    const own = row("x-ai/*", { "reasoning.wire": { kind: "field", path: "reasoning.effort" } }, { provider: "openrouter" });
    const vendor = row("grok-*", { "reasoning.wire": { kind: "field", path: "reasoning_effort" } }, { provider: "grok" });
    expect(openrouter("x-ai/grok-4.7", { rows: [vendor, own] }).reasoning.wire).toEqual({
      value: { kind: "field", path: "reasoning.effort" },
      source: "curated",
      pattern: "openrouter/x-ai/*",
    });
  });

  test("a vendor's models outside its family inherit nothing", () => {
    for (const modelId of ["google/gemma-3-27b-it", "openai/gpt-oss-120b", "openai/gpt-4o", "openai/gpt-4o-mini"]) {
      const profile = openrouter(modelId);
      expectNoFamilyReasoning(profile, modelId);
    }
  });

  test("a vendor's family models still inherit", () => {
    for (const modelId of ["google/gemini-2.5-pro", "openai/o3-mini", "openai/gpt-5.6", "anthropic/claude-opus-4.8"]) {
      expect(openrouter(modelId).reasoning.levels.source).toBe("curated");
    }
  });

  test("with the shipped rows x-ai/grok-4.7 inherits the levels, and an x-ai model with no row nothing", () => {
    expectNoFamilyReasoning(openrouter("x-ai/grok-4.6"));
    const profile = openrouter("x-ai/grok-4.7");
    expect(profile.reasoning.levels).toEqual({ value: ["low", "medium", "high", "xhigh"], source: "curated", pattern: "grok/grok-4.7" });
    expect(profile.reasoning.wire).toEqual(GATEWAY_WIRE);
    expect(profile.api).toEqual({ value: "chat-completions", source: "curated", pattern: "openrouter/*" });
    expectGatewayOwnedFieldsUnknown(profile);
  });

  test("a dotted anthropic id gets the budget family", () => {
    const profile = openrouter("anthropic/claude-sonnet-4.5");
    // The gateway's own wire wins over the family's budget wire; the family still supplies the levels.
    expect(profile.reasoning.wire).toEqual(GATEWAY_WIRE);
    expect(profile.reasoning.levels).toEqual({ value: ["low", "medium", "high", "xhigh", "max"], source: "curated", pattern: "anthropic/*" });
    // So does its replay mode: `encrypted-item` is native to the vendor's own API.
    expect(profile.reasoning.replay).toEqual(GATEWAY_REPLAY);
    expect(profile.api).toEqual({ value: "chat-completions", source: "curated", pattern: "openrouter/*" });
    expect(profile.context.compactAt).toEqual({ value: 0.85, source: "curated", pattern: "*/*" });
    expectGatewayOwnedFieldsUnknown(profile);
  });

  test("deepseek gets the gateway's replay, not the one of the vendor's own host, nor its tool-replay rule", () => {
    const profile = openrouter("deepseek/deepseek-reasoner");
    expect(profile.reasoning.replay).toEqual(GATEWAY_REPLAY);
    expect(profile.quirks).toEqual(UNKNOWN);
    expect(profile.api).toEqual({ value: "chat-completions", source: "curated", pattern: "openrouter/*" });
    expectGatewayOwnedFieldsUnknown(profile);
  });

  test("a quirk of the vendor's own API is not inherited; the others are", () => {
    expect(openrouter("moonshotai/kimi-k3").quirks).toEqual(UNKNOWN);
    const vendor = row("*", { quirks: { temperature: false, requiresToolReplay: true, maxTokensField: "max_completion_tokens" } }, { provider: "deepseek" });
    expect(openrouter("deepseek/deepseek-v4-pro", { rows: [vendor] }).quirks.value).toEqual({ maxTokensField: "max_completion_tokens" });
    // The same row still holds for the vendor itself, and a gateway row may state such a quirk for its own API.
    expect(resolveModelCapability({ providerId: "deepseek", modelId: "deepseek-v4-pro", rows: [vendor] }).quirks.value).toMatchObject({ temperature: false, requiresToolReplay: true });
    const own = row("*", { quirks: { temperature: false } }, { provider: "openrouter" });
    expect(openrouter("deepseek/deepseek-v4-pro", { rows: [vendor, own] }).quirks.value).toEqual({ temperature: false, maxTokensField: "max_completion_tokens" });
  });

  test("cache, price and window come from the gateway's own entry", () => {
    const stored = storedProfile({
      providerId: "openrouter",
      modelId: "anthropic/claude-sonnet-4.5",
      contextLength: { value: 111_000, source: "reported" },
      priceInputPerMillion: { value: 4, source: "reported" },
      priceOutputPerMillion: { value: 20, source: "reported" },
      capabilities: { "cache.readRatio": { value: 0.3, source: "measured", at: AT } },
    });
    const profile = openrouter("anthropic/claude-sonnet-4.5", { stored });
    expect(profile.context.window).toEqual({ value: 111_000, source: "reported" });
    expect(profile.price.input).toEqual({ value: 4, source: "reported" });
    expect(profile.price.output).toEqual({ value: 20, source: "reported" });
    expect(profile.cache.readRatio).toEqual({ value: 0.3, source: "measured" });
    expect(profile.cache.writeRatio).toEqual(UNKNOWN);
    expect(profile.cache.mode).toEqual(UNKNOWN);
  });

  test("a provider that is not a gateway inherits nothing from a slash id", () => {
    const profile = resolveModelCapability({ providerId: "cerebras", modelId: "anthropic/claude-sonnet-4.5" });
    for (const dotted of [...REASONING, "quirks"] as const) expect(fieldAt(profile, dotted)).toEqual(UNKNOWN);
    expect(profile.api).toEqual({ value: "chat-completions", source: "curated", pattern: "cerebras/*" });
  });

  test("an unknown vendor inherits nothing", () => {
    for (const modelId of ["mystery/claude-sonnet-4.5", "constructor/claude-sonnet-4.5", "claude-sonnet-4.5", "/claude-sonnet-4.5"]) {
      expectNoFamilyReasoning(openrouter(modelId), modelId);
    }
  });
});

// ---------------------------------------------------------------------------
// Unknown fallback
// ---------------------------------------------------------------------------

test("an unknown provider and model: every field is unknown except context.compactAt", () => {
  expect(resolveModelCapability({ providerId: "nobody", modelId: "nothing-1" })).toEqual({
    providerId: "nobody",
    modelId: "nothing-1",
    api: UNKNOWN,
    context: { window: UNKNOWN, maxOutput: UNKNOWN, compactAt: { value: 0.85, source: "curated", pattern: "*/*" } },
    reasoning: { levels: UNKNOWN, defaultEffort: UNKNOWN, clamp: UNKNOWN, wire: UNKNOWN, replay: UNKNOWN },
    cache: { mode: UNKNOWN, keyTransport: UNKNOWN, readRatio: UNKNOWN, writeRatio: UNKNOWN, rewriteReadRatio: UNKNOWN },
    price: { input: UNKNOWN, output: UNKNOWN },
    quirks: UNKNOWN,
  });
});

// ---------------------------------------------------------------------------
// rewriteGateReadRatio
// ---------------------------------------------------------------------------

describe("rewriteGateReadRatio", () => {
  const openai = (extra: Partial<ResolveCapabilityInput> = {}): ModelCapabilityProfile =>
    resolveModelCapability({ providerId: "openai", modelId: "gpt-x", ...extra });
  const map = (capabilities: StoredCapabilities): ModelProfile => storedProfile({ capabilities });

  test("a curated gate ratio wins over the curated billing ratio", () => {
    const profile = openai();
    expect(profile.cache.readRatio).toEqual({ value: 0.5, source: "curated", pattern: "openai/*" });
    expect(profile.cache.rewriteReadRatio).toEqual({ value: 0.25, source: "curated", pattern: "*openai*/*" });
    expect(rewriteGateReadRatio(profile)).toBe(0.25);
  });

  test("an operator, measured or session readRatio wins over a curated gate ratio", () => {
    const operator = openai({ stored: map({ "cache.readRatio": { value: 0.3, source: "operator", at: AT } }) });
    const measured = openai({ stored: map({ "cache.readRatio": { value: 0.4, source: "measured", at: AT } }) });
    const session = openai({ session: { "cache.readRatio": 0.2 } });
    expect(rewriteGateReadRatio(operator)).toBe(0.3);
    expect(rewriteGateReadRatio(measured)).toBe(0.4);
    expect(rewriteGateReadRatio(session)).toBe(0.2);
  });

  test("a gate ratio someone set wins over a readRatio someone set", () => {
    const profile = openai({
      stored: map({
        "cache.readRatio": { value: 0.3, source: "operator", at: AT },
        "cache.rewriteReadRatio": { value: 0.7, source: "operator", at: AT },
      }),
    });
    expect(rewriteGateReadRatio(profile)).toBe(0.7);
  });

  test("a live reported readRatio wins over a curated gate ratio", () => {
    expect(rewriteGateReadRatio(openai({ reported: { "cache.readRatio": 0.35 } }))).toBe(0.35);
  });

  test("the billing ratio is used when there is no gate ratio", () => {
    const profile = resolveModelCapability({ providerId: "acme", modelId: "alpha", rows: [row("*", { "cache.readRatio": 0.6 })] });
    expect(profile.cache.rewriteReadRatio).toEqual(UNKNOWN);
    expect(rewriteGateReadRatio(profile)).toBe(0.6);
  });

  test("undefined when neither is known", () => {
    expect(rewriteGateReadRatio(resolveModelCapability({ providerId: "nobody", modelId: "nothing" }))).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

describe("persistence", () => {
  const PROVIDER = "anthropic";
  const MODEL = "claude-sonnet-5";
  const KEY = profileKey(PROVIDER, MODEL);
  const set = (dir: string, update: ModelCapabilityUpdate): Promise<ModelProfile> =>
    setModelCapabilityField(PROVIDER, MODEL, update, dir, NOW);
  const load = (dir: string): ModelCapabilityProfile => loadModelCapabilityProfile(PROVIDER, MODEL, { dir });
  const onDisk = async (dir: string): Promise<Record<string, ModelProfile>> =>
    JSON.parse(await readFile(modelProfilesFilePath(dir), "utf8")) as Record<string, ModelProfile>;

  test("setModelCapabilityField stores an operator value by default and the loader reads it back", async () => {
    const dir = await tempDir();
    await set(dir, { path: "cache.readRatio", value: 0.2 });
    expect((await onDisk(dir))[KEY]?.capabilities).toEqual({ "cache.readRatio": { value: 0.2, source: "operator", at: AT } });
    expect(load(dir).cache.readRatio).toEqual({ value: 0.2, source: "operator" });
  });

  test("an operator window or price lands in the column, a measured or reported one in capabilities", async () => {
    const dir = await tempDir();
    await set(dir, { path: "context.window", value: 123_000 });
    await set(dir, { path: "price.input", value: 0, source: "measured" });
    await set(dir, { path: "price.output", value: 7, source: "reported" });
    const stored = (await onDisk(dir))[KEY]!;
    expect(stored.contextLength).toEqual({ value: 123_000, source: "operator" });
    // The columns keep what they held, so a keryx without the map reads the profile unchanged.
    expect(stored.priceInputPerMillion.source).toBe("curated");
    expect(stored.priceOutputPerMillion.source).toBe("curated");
    expect(stored.capabilities).toEqual({
      "price.input": { value: 0, source: "measured", at: AT },
      "price.output": { value: 7, source: "reported", at: AT },
    });
    const profile = load(dir);
    expect(profile.context.window).toEqual({ value: 123_000, source: "operator" });
    expect(profile.price.input).toEqual({ value: 0, source: "measured" });
    expect(profile.price.output).toEqual({ value: 7, source: "reported" });
  });

  test("measured and reported never replace an operator value", async () => {
    const dir = await tempDir();
    await set(dir, { path: "cache.readRatio", value: 0.2 });
    await set(dir, { path: "context.window", value: 100 });
    for (const source of ["measured", "reported"] as const) {
      await set(dir, { path: "cache.readRatio", value: 0.9, source });
      await set(dir, { path: "context.window", value: 900, source });
    }
    expect(load(dir).cache.readRatio).toEqual({ value: 0.2, source: "operator" });
    expect(load(dir).context.window).toEqual({ value: 100, source: "operator" });
  });

  test("reported never replaces a measured value", async () => {
    const dir = await tempDir();
    await set(dir, { path: "cache.readRatio", value: 0.2, source: "measured" });
    await set(dir, { path: "context.window", value: 100, source: "measured" });
    await set(dir, { path: "cache.readRatio", value: 0.9, source: "reported" });
    await set(dir, { path: "context.window", value: 900, source: "reported" });
    expect(load(dir).cache.readRatio).toEqual({ value: 0.2, source: "measured" });
    expect(load(dir).context.window).toEqual({ value: 100, source: "measured" });
  });

  test("a second operator correction of a column field replaces the first", async () => {
    const dir = await tempDir();
    await set(dir, { path: "context.window", value: 100 });
    await set(dir, { path: "context.window", value: 200 });
    expect(load(dir).context.window).toEqual({ value: 200, source: "operator" });
  });

  test("an equal or higher rank replaces the stored value", async () => {
    const dir = await tempDir();
    await set(dir, { path: "cache.readRatio", value: 0.1, source: "reported" });
    await set(dir, { path: "cache.readRatio", value: 0.2, source: "measured" });
    expect(load(dir).cache.readRatio).toEqual({ value: 0.2, source: "measured" });
    await set(dir, { path: "cache.readRatio", value: 0.3 });
    await set(dir, { path: "cache.readRatio", value: 0.4 });
    expect(load(dir).cache.readRatio).toEqual({ value: 0.4, source: "operator" });
  });

  const invalid = [
    ["api", "soap"],
    ["cache.readRatio", 1.5],
    ["reasoning.defaultEffort", "turbo"],
    ["reasoning.levels", ["low", "turbo"]],
    ["reasoning.wire", { kind: "field" }],
    ["context.window", 0],
    ["price.input", -1],
    ["price.output", Number.NaN],
    ["no.such.field", 1],
  ] as const;

  test("an invalid value throws and creates no store", async () => {
    const dir = await tempDir();
    for (const [dotted, value] of invalid) {
      await expect(set(dir, { path: dotted, value } as unknown as ModelCapabilityUpdate)).rejects.toThrow(`invalid value for ${dotted}`);
    }
    expect(existsSync(modelProfilesFilePath(dir))).toBe(false);
  });

  test("an invalid value leaves an existing store byte for byte", async () => {
    const dir = await tempDir();
    await set(dir, { path: "cache.readRatio", value: 0.2 });
    const before = await readFile(modelProfilesFilePath(dir), "utf8");
    for (const [dotted, value] of invalid) {
      await expect(set(dir, { path: dotted, value } as unknown as ModelCapabilityUpdate)).rejects.toThrow();
    }
    expect(await readFile(modelProfilesFilePath(dir), "utf8")).toBe(before);
  });

  test("a refresh keeps operator and measured values and the capabilities map", async () => {
    const dir = await tempDir();
    await set(dir, { path: "context.window", value: 100_000 });
    await set(dir, { path: "price.input", value: 1, source: "measured" });
    await set(dir, { path: "cache.readRatio", value: 0.2 });
    await set(dir, { path: "reasoning.defaultEffort", value: "low", source: "measured" });
    const capabilities = loadStoredModelProfiles(dir)[KEY]!.capabilities!;
    expect(Object.keys(capabilities).sort()).toEqual(["cache.readRatio", "price.input", "reasoning.defaultEffort"]);

    await refreshModelProfiles(PROVIDER, [MODEL], { [MODEL]: { contextLength: 5, priceInputPerMillion: 5, priceOutputPerMillion: 5 } }, { dir });

    const refreshed = loadStoredModelProfiles(dir)[KEY]!;
    expect(refreshed.contextLength).toEqual({ value: 100_000, source: "operator" });
    expect(refreshed.priceInputPerMillion).toEqual({ value: 5, source: "reported" });
    expect(refreshed.priceOutputPerMillion).toEqual({ value: 5, source: "reported" });
    expect(refreshed.capabilities).toEqual(capabilities);
    // The measurement still outranks the number the refresh wrote.
    expect(load(dir).price.input).toEqual({ value: 1, source: "measured" });

    // A model that dropped out of the live list keeps them too.
    await refreshModelProfiles(PROVIDER, ["some-other-model"], {}, { dir });
    const gone = loadStoredModelProfiles(dir)[KEY]!;
    expect(gone.available).toBe(false);
    expect(gone.capabilities).toEqual(capabilities);
  });

  test("curated values are never written into capabilities", async () => {
    const dir = await tempDir();
    // Reading writes nothing at all.
    expect(load(dir).cache.readRatio).toEqual({ value: 0.1, source: "curated", pattern: "anthropic/*" });
    expect(existsSync(modelProfilesFilePath(dir))).toBe(false);

    await refreshModelProfiles(PROVIDER, [MODEL], {}, { dir });
    await setModelProfileField(PROVIDER, MODEL, { field: "priority", value: 1 }, dir);
    expect((await onDisk(dir))[KEY]?.capabilities).toBeUndefined();

    await set(dir, { path: "cache.writeRatio", value: 2 });
    expect(Object.keys((await onDisk(dir))[KEY]!.capabilities!)).toEqual(["cache.writeRatio"]);
  });

  test("a hand-edited invalid stored entry is dropped on read, and the valid one survives", async () => {
    const dir = await tempDir();
    const capabilities = {
      "cache.writeRatio": { value: 2, source: "operator", at: AT },
      "cache.readRatio": { value: 7, source: "operator", at: AT },
      api: { value: "anthropic-messages", source: "curated", at: AT },
      "cache.mode": { value: "none", source: "operator" },
      "reasoning.replay": "none",
      "context.window": { value: 5, source: "operator", at: AT },
      "no.such.field": { value: 1, source: "operator", at: AT },
    };
    await writeFile(
      modelProfilesFilePath(dir),
      JSON.stringify({ [KEY]: { ...storedProfile({ providerId: PROVIDER, modelId: MODEL }), capabilities } }),
    );
    expect(loadStoredModelProfiles(dir)[KEY]?.capabilities).toEqual({ "cache.writeRatio": { value: 2, source: "operator", at: AT } });
    const profile = load(dir);
    expect(profile.cache.writeRatio).toEqual({ value: 2, source: "operator" });
    expect(profile.cache.readRatio).toEqual({ value: 0.1, source: "curated", pattern: "anthropic/*" });
    expect(profile.cache.mode).toEqual({ value: "breakpoints", source: "curated", pattern: "anthropic/*" });
    expect(profile.context.window).toEqual(UNKNOWN);
  });

  test("a malformed store means curated and unknown only", async () => {
    const dir = await tempDir();
    await writeFile(modelProfilesFilePath(dir), "{not json");
    expect(load(dir).context.window).toEqual({ value: 1_000_000, source: "curated" });
    expect(load(dir).cache.readRatio).toEqual({ value: 0.1, source: "curated", pattern: "anthropic/*" });
    expect(Object.keys(loadModelProfiles(dir))).toContain(KEY);
  });

  const validByPath: { readonly [K in CapabilityFieldPath]: readonly [valid: CapabilityValues[K], invalid: unknown] } = {
    api: ["gemini", "soap"],
    "context.window": [1, 0],
    "context.maxOutput": [1, -1],
    "context.compactAt": [0.5, 1.5],
    "reasoning.levels": [["low"], ["turbo"]],
    "reasoning.defaultEffort": ["low", "turbo"],
    "reasoning.clamp": [{ minimal: "low" }, { minimal: "turbo" }],
    "reasoning.wire": [{ kind: "adaptive" }, { kind: "magic" }],
    "reasoning.replay": ["split", "both"],
    "cache.mode": ["key", "always"],
    "cache.keyTransport": [{ headers: ["session-id"] }, { headers: "session-id" }],
    "cache.readRatio": [0.5, 0],
    "cache.writeRatio": [2, -1],
    "cache.rewriteReadRatio": [1, 2],
    "price.input": [0, -1],
    "price.output": [3, "3"],
    quirks: [{ temperature: false, requiresToolReplay: true }, { requiresToolReplay: "no" }],
  };

  test("every stored field accepts its valid value and drops its invalid one on read", async () => {
    const dir = await tempDir();
    for (const [dotted, [valid, invalid]] of Object.entries(validByPath)) {
      const read = async (value: unknown): Promise<unknown> => {
        const capabilities = { [dotted]: { value, source: "measured", at: AT } };
        await writeFile(
          modelProfilesFilePath(dir),
          JSON.stringify({ [KEY]: { ...storedProfile({ providerId: PROVIDER, modelId: MODEL }), capabilities } }),
        );
        return loadStoredModelProfiles(dir)[KEY]?.capabilities;
      };
      expect({ dotted, kept: await read(valid) }).toEqual({ dotted, kept: { [dotted]: { value: valid, source: "measured", at: AT } } as StoredCapabilities });
      expect({ dotted, kept: await read(invalid) }).toEqual({ dotted, kept: undefined });
    }
  });

  test("the loader passes through session, reported and globalEffort", async () => {
    const dir = await tempDir();
    const profile = loadModelCapabilityProfile(PROVIDER, MODEL, {
      dir,
      session: { "context.window": 10 },
      reported: { "context.maxOutput": 20 },
      globalEffort: "medium",
    });
    expect(profile.context.window).toEqual({ value: 10, source: "session" });
    expect(profile.context.maxOutput).toEqual({ value: 20, source: "reported" });
    expect(profile.reasoning.defaultEffort).toEqual({ value: "medium", source: "operator" });
  });

  test("the loader matches host rows on the registry base URL, which a given baseUrl replaces", async () => {
    const dir = await tempDir();
    expect(loadModelCapabilityProfile("deepseek", "deepseek-reasoner", { dir }).reasoning.replay).toEqual({
      value: "reasoning-content",
      source: "curated",
      pattern: "*/*@api.deepseek.com",
    });
    expect(
      loadModelCapabilityProfile("deepseek", "deepseek-reasoner", { dir, baseUrl: "https://proxy.test" }).reasoning.replay,
    ).toEqual(UNKNOWN);
  });

  test("a further account reads its provider type's rows under its own id", async () => {
    const dir = await tempDir();
    const account = addProviderAccount("openai", {}, dir);
    expect(account).not.toBe("openai");
    const profile = loadModelCapabilityProfile(account, "gpt-5.6", { dir });
    expect(profile.providerId).toBe(account);
    expect(profile.api).toEqual({ value: "responses", source: "curated", pattern: "openai/*" });
    expect(profile.context.window).toEqual({ value: 1_050_000, source: "curated" });
  });
});

// ---------------------------------------------------------------------------
// effectiveReasoningEffort and layered quirks
// ---------------------------------------------------------------------------

const EFFORTS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

describe("effectiveReasoningEffort", () => {
  const profileFor = (providerId: string, modelId: string, extra: Partial<ResolveCapabilityInput> = {}): ModelCapabilityProfile =>
    resolveModelCapability({ providerId, modelId, ...extra });

  test("for the curated families it is the clamp table, then the level itself", () => {
    const families = [
      ["anthropic", "claude-sonnet-5"],
      ["anthropic", "claude-opus-4-6"],
      ["gemini", "gemini-2.5-pro"],
      ["gemini", "gemini-3-pro"],
      ["openai", "gpt-5.6"],
    ] as const;
    for (const [providerId, modelId] of families) {
      const profile = profileFor(providerId, modelId);
      const clamp = profile.reasoning.clamp.value === "unknown" ? {} : profile.reasoning.clamp.value;
      for (const level of EFFORTS.filter((effort) => effort !== "off")) {
        expect({ modelId, level, sent: effectiveReasoningEffort(profile, level) }).toEqual({ modelId, level, sent: clamp[level] ?? level });
      }
    }
  });

  test("an override that widens levels beats the curated clamp", () => {
    const stored = storedProfile({ capabilities: { "reasoning.levels": { value: ["low", "medium", "high", "xhigh"], source: "operator", at: AT } } });
    expect(effectiveReasoningEffort(profileFor("openai", "gpt-5.6", { stored }), "xhigh")).toBe("xhigh");
  });

  test("an override that narrows levels never yields a level outside them", () => {
    const stored = storedProfile({ capabilities: { "reasoning.levels": { value: ["medium", "low"], source: "operator", at: AT } } });
    const profile = profileFor("openai", "gpt-5.6", { stored });
    expect(EFFORTS.map((level) => effectiveReasoningEffort(profile, level))).toEqual(["off", "low", "low", "medium", "medium", "medium", "medium"]);
  });

  test("unknown or empty levels give no effort to send, and off stays off", () => {
    const unknown = profileFor("nobody", "nothing");
    const empty = profileFor("nobody", "nothing", { session: { "reasoning.levels": [] } });
    for (const profile of [unknown, empty]) {
      expect(effectiveReasoningEffort(profile, "high")).toBeUndefined();
      expect(effectiveReasoningEffort(profile, "off")).toBe("off");
    }
  });
});

test("quirks merge key by key, and the highest contributing layer names the source", () => {
  const stored = storedProfile({ capabilities: { quirks: { value: { temperature: false }, source: "operator", at: AT } } });
  const profile = resolveModelCapability({
    providerId: "acme",
    modelId: "alpha",
    stored,
    rows: [
      row("alpha", { quirks: { maxTokensField: "max_completion_tokens", temperature: true } }),
      row("*", { quirks: { maxTokensField: "max_tokens", rejectsUnknownFields: true } }),
    ],
  });
  expect(profile.quirks).toEqual({
    value: { maxTokensField: "max_completion_tokens", temperature: false, rejectsUnknownFields: true },
    source: "operator",
  });
});

test("provider ids are matched in their exact case, except where the mirrored code lowercases them", () => {
  for (const providerId of ["Anthropic", "OpenAI"]) {
    const profile = resolveModelCapability({ providerId, modelId: "claude-sonnet-5" });
    expect({ providerId, api: profile.api, read: profile.cache.readRatio }).toEqual({ providerId, api: UNKNOWN, read: UNKNOWN });
    expect(profile.cache.rewriteReadRatio.source).toBe("curated");
  }
});
