// ADR-0001 P4 (flow 563 T6): the native adapters (Anthropic, OpenAI, Codex, Gemini) take
// the reasoning level and its wire from the model's profile.
//
// 1. Byte identity: with no stored override, every request body and every
//    `reasoningEffortSent` answer equals what the adapters built BEFORE they read profiles.
//    `native-reasoning-baseline.fixture.json` holds those answers, recorded from the code
//    before the change (19 Claude ids, 13 OpenAI ids on both the API and the Codex transport,
//    10 Gemini ids, every level and none), and the same table is re-run here three ways: no
//    resolver, a resolver that throws or answers nothing, and the real store resolver of an
//    empty store, through `makeProvider` for an account id as well.
// 2. An operator's `reasoning.levels` written to the store widens, narrows or empties what
//    the body carries, and `reasoningEffortSent` says the same.
// 3. A wire the adapter cannot build is reported as not sent, never replaced by another.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addProviderAccount } from "../../lib/provider-accounts";
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";
import { setModelCapabilityField } from "../routing/model-profile";
import type { ModelCapabilityProfile, ReasoningWire } from "../routing/model-capability";
import { resolveModelCapability } from "../routing/model-capability-resolve";
import { AnthropicProvider } from "./anthropic/anthropic-provider";
import { GeminiProvider } from "./gemini/gemini-provider";
import { makeProvider } from "./make-provider";
import type { NativeReasoningProfileResolver } from "./native-reasoning";
import { OpenAiProvider } from "./openai/openai-provider";
import { OpenAiCodexProvider } from "./openai-codex/openai-codex-provider";
import type { NormalizedRequest, ProviderPort } from "./types";
import baseline from "./native-reasoning-baseline.fixture.json";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "keryx-native-profile-"));
  dirs.push(dir);
  return dir;
};

const LEVELS: (ReasoningEffortLevel | undefined)[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max", undefined];
const IDS = {
  anthropic: ["claude-3-5-sonnet-20241022", "claude-3-opus-20240229", "claude-2.1", "claude-sonnet-4-20250514", "claude-haiku-4-5-20251001", "claude-opus-4-5", "claude-sonnet-4-5-20250929", "claude-opus-4-6", "claude-sonnet-4-6-20260101", "Claude-Opus-4-6", "CLAUDE-3-5-HAIKU-20241022", "claude-opus-4-8", "claude-opus-5-20260101", "claude-fable-5-2", "claude-sonnet-5-5", "claude-opus-5-5", "claude-haiku-5-5", "anthropic/claude-sonnet-4.5", "anthropic/claude-opus-4-6"],
  openai: ["gpt-4.1", "gpt-4o", "o3", "o4-mini", "gpt-5", "gpt-5.1", "gpt-5.4", "gpt-5.4-2026-01-01", "GPT-5.4", "gpt-6.1-sol", "gpt-6-luna", "openai/gpt-5", "gpt-oss-120b"],
  gemini: ["gemini-1.5-pro", "gemini-2.5-pro", "gemini-2.5-flash", "gemini-3-pro-preview", "gemini-3.1-pro", "gemini-3", "Gemini-3-Pro", "gemini-30-x", "google/gemini-3-pro", "models/gemini-2.5-pro"],
};

const SSE = "";

/** A fetch that keeps each request body. */
function capture(): { fetch: typeof fetch; bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = [];
  const fetchMock = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetch: fetchMock, bodies };
}

async function sendBody(
  provider: ProviderPort,
  bodies: Record<string, unknown>[],
  providerId: string,
  modelId: string,
  reasoning: string | undefined,
): Promise<Record<string, unknown>> {
  const request: NormalizedRequest = {
    providerId,
    modelId,
    systemInstruction: "s",
    messages: [{ role: "user", content: "hi" }],
    budget: { maxOutputTokens: 8192, runReservation: 8192 },
    stream: true,
    requestId: "r",
    parentRunId: "p",
    ...(reasoning === undefined ? {} : { options: { reasoning } }),
  };
  try {
    for await (const _event of provider.stream(request, { attemptId: "a" })) {
      // drain
    }
  } catch {
    // The body is already kept.
  }
  return bodies.pop() ?? {};
}

type Build = (kind: "anthropic" | "openai" | "codex" | "gemini") => { provider: ProviderPort; bodies: Record<string, unknown>[] };

/** The matrix the fixture was recorded from, observed on providers `build` makes. */
async function observe(build: Build): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {};
  for (const id of IDS.anthropic) {
    for (const l of LEVELS) {
      const { provider, bodies } = build("anthropic");
      const b = await sendBody(provider, bodies, "anthropic", id, l);
      out[`anthropic|${id}|${l}`] = { max_tokens: b.max_tokens, thinking: b.thinking, output_config: b.output_config, sent: l === undefined ? null : provider.reasoningEffortSent?.(id, l) };
    }
  }
  for (const id of IDS.openai) {
    for (const l of LEVELS) {
      for (const kind of ["openai", "codex"] as const) {
        const { provider, bodies } = build(kind);
        const b = await sendBody(provider, bodies, kind === "codex" ? "openai-codex" : "openai", id, l);
        out[`${kind}|${id}|${l}`] = { reasoning: b.reasoning, include: b.include, store: b.store, sent: l === undefined ? null : provider.reasoningEffortSent?.(id, l) };
      }
    }
  }
  for (const id of IDS.gemini) {
    for (const l of LEVELS) {
      const { provider, bodies } = build("gemini");
      const b = await sendBody(provider, bodies, "gemini", id, l);
      out[`gemini|${id}|${l}`] = { thinkingConfig: (b.generationConfig as Record<string, unknown> | undefined)?.thinkingConfig, sent: l === undefined ? null : provider.reasoningEffortSent?.(id, l) };
    }
  }
  return JSON.parse(JSON.stringify(out)) as Record<string, unknown>;
}

/** Providers built directly, with `reasoningProfile` as given. */
function direct(reasoningProfile?: NativeReasoningProfileResolver): Build {
  return (kind) => {
    const { fetch: fetchMock, bodies } = capture();
    const profile = reasoningProfile === undefined ? {} : { reasoningProfile };
    const grant = { network: true, apiKey: "k" } as const;
    if (kind === "anthropic") return { provider: new AnthropicProvider({ fetch: fetchMock, grant, ...profile }), bodies };
    if (kind === "gemini") return { provider: new GeminiProvider({ fetch: fetchMock, grant, ...profile }), bodies };
    if (kind === "openai") return { provider: new OpenAiProvider({ fetch: fetchMock, grant, ...profile }), bodies };
    // The Codex provider builds its request through the Responses serializer with its own grant.
    return {
      provider: new OpenAiCodexProvider({ fetch: fetchMock, authorize: async () => ({ access: "k", accountId: "acc" }), ...profile }),
      bodies,
    };
  };
}

describe("byte identity with no stored override", () => {
  test("no resolver: the curated profile answers", async () => {
    expect(await observe(direct())).toEqual(baseline);
  });

  test("a resolver that throws or answers nothing falls back the same way", async () => {
    expect(await observe(direct(() => { throw new Error("store unreadable"); }))).toEqual(baseline);
    expect(await observe(direct(() => undefined))).toEqual(baseline);
  });

  test("a resolver whose answer has no levels or no wire is not trusted for this", async () => {
    const hollow: NativeReasoningProfileResolver = (modelId) => resolveModelCapability({ providerId: "nowhere", modelId, rows: [] });
    expect(await observe(direct(hollow))).toEqual(baseline);
  });

  test("the store resolver of an empty store, built by makeProvider", async () => {
    const dir = tempDir();
    const build: Build = (kind) => {
      const { fetch: fetchMock, bodies } = capture();
      const env = { ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k", GEMINI_API_KEY: "k" };
      const name = kind === "codex" ? "openai-codex" : kind;
      const provider = makeProvider(name, "x", {
        fetch: fetchMock,
        configDir: dir,
        env,
        ...(kind === "codex" ? { openAiCodexGrant: async () => ({ access: "k", accountId: "acc" }) } : {}),
      });
      return { provider, bodies };
    };
    expect(await observe(build)).toEqual(baseline);
  });

  test("an account id: openai-2, anthropic-2 and gemini-2 send what their type sends", async () => {
    const dir = tempDir();
    const ids = {
      anthropic: addProviderAccount("anthropic", { apiKey: "k" }, dir),
      openai: addProviderAccount("openai", { apiKey: "k" }, dir),
      gemini: addProviderAccount("gemini", { apiKey: "k" }, dir),
    };
    expect(ids.openai).toBe("openai-2");
    const build: Build = (kind) => {
      const { fetch: fetchMock, bodies } = capture();
      const name = kind === "codex" ? "openai" : ids[kind];
      return { provider: makeProvider(name, "x", { fetch: fetchMock, configDir: dir, env: {} }), bodies };
    };
    const seen = await observe(build);
    // The Codex rows of the matrix ran on the API transport here, so they are compared apart.
    const sameKeys = Object.keys(baseline).filter((key) => !key.startsWith("codex|"));
    expect(Object.fromEntries(sameKeys.map((key) => [key, seen[key]]))).toEqual(Object.fromEntries(sameKeys.map((key) => [key, (baseline as Record<string, unknown>)[key]])));
  });
});

// --- Operator overrides, through the store -------------------------------------

type Kind = "anthropic" | "openai" | "codex" | "gemini";
interface Native {
  readonly name: string;
  readonly kind: Kind;
  readonly providerId: string;
  readonly modelId: string;
  /** What `medium` becomes once the levels are `low` and `high`: the curated clamp of Gemini 3 raises it, the others fall to the nearest below. */
  readonly mediumOnLowHigh: "low" | "high";
  readonly onWire: (body: Record<string, unknown>) => unknown;
}

const effortOf = (body: Record<string, unknown>): unknown => (body.reasoning as Record<string, unknown> | undefined)?.effort;
const thinkingConfigOf = (body: Record<string, unknown>): Record<string, unknown> | undefined =>
  (body.generationConfig as Record<string, unknown> | undefined)?.thinkingConfig as Record<string, unknown> | undefined;

const NATIVE: readonly Native[] = [
  { name: "anthropic adaptive (4.6)", kind: "anthropic", providerId: "anthropic", modelId: "claude-sonnet-4-6", mediumOnLowHigh: "low", onWire: (b) => (b.output_config as Record<string, unknown> | undefined)?.effort },
  { name: "anthropic budget (4.5)", kind: "anthropic", providerId: "anthropic", modelId: "claude-sonnet-4-5", mediumOnLowHigh: "low", onWire: (b) => (b.thinking as Record<string, unknown> | undefined)?.budget_tokens },
  { name: "openai", kind: "openai", providerId: "openai", modelId: "gpt-5.4", mediumOnLowHigh: "low", onWire: effortOf },
  { name: "codex", kind: "codex", providerId: "openai-codex", modelId: "gpt-5.4", mediumOnLowHigh: "low", onWire: effortOf },
  { name: "gemini thinkingLevel (3)", kind: "gemini", providerId: "gemini", modelId: "gemini-3-pro", mediumOnLowHigh: "high", onWire: (b) => thinkingConfigOf(b)?.thinkingLevel },
  { name: "gemini thinkingBudget (2.5)", kind: "gemini", providerId: "gemini", modelId: "gemini-2.5-pro", mediumOnLowHigh: "low", onWire: (b) => thinkingConfigOf(b)?.thinkingBudget },
];

function stored(n: Native, dir: string): { provider: ProviderPort; bodies: Record<string, unknown>[] } {
  const { fetch: fetchMock, bodies } = capture();
  const provider = makeProvider(n.providerId, n.modelId, {
    fetch: fetchMock,
    configDir: dir,
    env: { ANTHROPIC_API_KEY: "k", OPENAI_API_KEY: "k", GEMINI_API_KEY: "k" },
    ...(n.kind === "codex" ? { openAiCodexGrant: async () => ({ access: "k", accountId: "acc" }) } : {}),
  });
  return { provider, bodies };
}

/** What a request asking `level` carries (`undefined` when it carries no effort) and what the provider reports for it. */
async function asked(n: Native, dir: string, level: ReasoningEffortLevel): Promise<{ wire: unknown; support: ReturnType<NonNullable<ProviderPort["reasoningEffortSent"]>> }> {
  const { provider, bodies } = stored(n, dir);
  const body = await sendBody(provider, bodies, n.providerId, n.modelId, level);
  return { wire: n.onWire(body), support: provider.reasoningEffortSent?.(n.modelId, level) as never };
}

/** The tokens a budget model's profile holds for a level, taken from the curated wire. */
function curatedTokens(n: Native, level: ReasoningEffortLevel): number | undefined {
  const profile: ModelCapabilityProfile = resolveModelCapability({ providerId: n.providerId, modelId: n.modelId });
  const wire = profile.reasoning.wire.value;
  return wire !== "unknown" && wire.kind === "budget" ? wire.tokens[level] : undefined;
}

/** The value on the wire for `level` when the model's profile says it is sent. */
function expectedWire(n: Native, level: ReasoningEffortLevel): unknown {
  return n.name.includes("budget") || n.name.includes("thinkingBudget") ? curatedTokens(n, level) : level;
}

describe("an operator's reasoning.levels reaches the request and the report", () => {
  for (const n of NATIVE) {
    test(`${n.name}: widened to every level above off`, async () => {
      const dir = tempDir();
      await setModelCapabilityField(n.providerId, n.modelId, { path: "reasoning.levels", value: ["low", "medium", "high", "xhigh", "max"] }, dir);
      const { wire, support } = await asked(n, dir, "xhigh");
      // OpenAI has no `xhigh` curated, so the widened levels send it; a budget wire has no figure for it unless it holds one.
      const expectedOnWire = n.name.includes("budget") || n.name.includes("thinkingBudget") ? (curatedTokens(n, "xhigh") ?? curatedTokens(n, "high")) : "xhigh";
      expect(wire).toBe(expectedOnWire);
      expect(support).toMatchObject({ kind: "sent", level: "xhigh" });
      expect(support).not.toHaveProperty("clampedFrom");
    });

    test(`${n.name}: narrowed to low and high`, async () => {
      const dir = tempDir();
      await setModelCapabilityField(n.providerId, n.modelId, { path: "reasoning.levels", value: ["low", "high"] }, dir);
      const { wire, support } = await asked(n, dir, "medium");
      // medium is not accepted: a clamp the profile holds for it applies, else the nearest accepted level below.
      expect(support).toMatchObject({ kind: "sent", level: n.mediumOnLowHigh, clampedFrom: "medium", accepted: ["low", "high"] });
      expect(wire).toBe(expectedWire(n, n.mediumOnLowHigh));
    });

    test(`${n.name}: emptied levels send no effort and report no-levels`, async () => {
      const dir = tempDir();
      await setModelCapabilityField(n.providerId, n.modelId, { path: "reasoning.levels", value: [] }, dir);
      const { provider, bodies } = stored(n, dir);
      const body = await sendBody(provider, bodies, n.providerId, n.modelId, "high");
      expect(n.onWire(body)).toBeUndefined();
      expect(provider.reasoningEffortSent?.(n.modelId, "high")).toEqual({ kind: "not-sent", reason: "no-levels" });
      expect(body.reasoning).toBeUndefined();
      expect(body.thinking).toBeUndefined();
      expect(thinkingConfigOf(body)).toBeUndefined();
    });
  }

  test("emptied levels leave an OpenAI request free to carry its temperature", async () => {
    const dir = tempDir();
    const n = NATIVE[2]!;
    await setModelCapabilityField(n.providerId, n.modelId, { path: "reasoning.levels", value: [] }, dir);
    const { fetch: fetchMock, bodies } = capture();
    const provider = new OpenAiProvider({
      fetch: fetchMock,
      grant: { network: true, apiKey: "k" },
      reasoningProfile: () => resolveModelCapability({ providerId: "openai", modelId: n.modelId, session: { "reasoning.levels": [] } }),
    });
    const request: NormalizedRequest = {
      providerId: "openai", modelId: n.modelId, systemInstruction: "s", messages: [{ role: "user", content: "hi" }],
      budget: { maxOutputTokens: 64, runReservation: 64 }, stream: true, requestId: "r", parentRunId: "p", options: { reasoning: "high", temperature: 0.3 },
    };
    for await (const _event of provider.stream(request, { attemptId: "a" })) {
      // drain
    }
    expect(bodies[0]?.temperature).toBe(0.3);
    expect(bodies[0]?.reasoning).toBeUndefined();
    expect(bodies[0]?.include).toBeUndefined();
  });

  test("an operator's budget figures reach a budget-family request, and the room follows", async () => {
    const dir = tempDir();
    const n = NATIVE[1]!;
    const wire: ReasoningWire = { kind: "budget", path: "thinking.budget_tokens", tokens: { low: 1500, medium: 3000, high: 9000 } };
    await setModelCapabilityField(n.providerId, n.modelId, { path: "reasoning.wire", value: wire }, dir);
    const { provider, bodies } = stored(n, dir);
    const body = await sendBody(provider, bodies, n.providerId, n.modelId, "high");
    expect(body.thinking).toEqual({ type: "enabled", budget_tokens: 9000 });
    expect(body.max_tokens).toBe(9000 + 8192);
    // `xhigh` has no figure of its own in this wire: it takes the nearest lower one.
    const wide = await sendBody(provider, bodies, n.providerId, n.modelId, "xhigh");
    expect(wide.thinking).toEqual({ type: "enabled", budget_tokens: 9000 });
  });

  test("with widened levels and an unchanged budget, a higher level never thinks less than a lower one", async () => {
    const dir = tempDir();
    const levels = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
    await setModelCapabilityField("gemini", "gemini-2.5-pro", { path: "reasoning.levels", value: levels }, dir);
    const { provider, bodies } = stored({ ...NATIVE[1]!, kind: "gemini", providerId: "gemini", modelId: "gemini-2.5-pro" }, dir);
    const budgets: unknown[] = [];
    for (const level of levels) {
      const body = await sendBody(provider, bodies, "gemini", "gemini-2.5-pro", level);
      budgets.push((body.generationConfig as { thinkingConfig: { thinkingBudget: number } }).thinkingConfig.thinkingBudget);
    }
    expect(budgets).toEqual([1024, 1024, 8192, 24576, 24576, 24576]);
  });
});

describe("a wire the adapter cannot build is reported as not sent", () => {
  const cases: { name: string; n: Native; wire: ReasoningWire }[] = [
    { name: "openai: a field at another path", n: NATIVE[2]!, wire: { kind: "field", path: "reasoning_effort" } },
    { name: "openai: no wire", n: NATIVE[2]!, wire: { kind: "none" } },
    { name: "codex: an adaptive wire", n: NATIVE[3]!, wire: { kind: "adaptive" } },
    { name: "anthropic: a field wire", n: NATIVE[0]!, wire: { kind: "field", path: "output_config.effort" } },
    { name: "anthropic budget: a budget at another path", n: NATIVE[1]!, wire: { kind: "budget", path: "thinking.tokens", tokens: { low: 1 } } },
    { name: "anthropic budget: a budget with no figure at all", n: NATIVE[1]!, wire: { kind: "budget", path: "thinking.budget_tokens", tokens: {} } },
    { name: "gemini 3: a budget wire it has no figures for", n: NATIVE[4]!, wire: { kind: "budget", path: "generationConfig.thinkingConfig.thinkingBudget", tokens: {} } },
    { name: "gemini 2.5: a field wire at another path", n: NATIVE[5]!, wire: { kind: "field", path: "generationConfig.thinkingLevel" } },
  ];
  for (const { name, n, wire } of cases) {
    test(name, async () => {
      const dir = tempDir();
      await setModelCapabilityField(n.providerId, n.modelId, { path: "reasoning.wire", value: wire }, dir);
      const { provider, bodies } = stored(n, dir);
      const body = await sendBody(provider, bodies, n.providerId, n.modelId, "high");
      expect(n.onWire(body)).toBeUndefined();
      expect(body.reasoning).toBeUndefined();
      expect(body.thinking).toBeUndefined();
      expect(thinkingConfigOf(body)).toBeUndefined();
      expect(provider.reasoningEffortSent?.(n.modelId, "high")).toEqual({ kind: "not-sent", reason: "no-wire" });
    });
  }
});

describe("an adaptive model keeps its thinking room when no effort goes out", () => {
  test("emptied levels or an unbuildable wire do not strip the room of a model that thinks by default", async () => {
    const n = NATIVE[0]!;
    const dir = tempDir();
    await setModelCapabilityField(n.providerId, n.modelId, { path: "reasoning.levels", value: [] }, dir);
    const emptied = stored(n, dir);
    const noEffort = stored(n, tempDir());
    const body = await sendBody(emptied.provider, emptied.bodies, n.providerId, n.modelId, "high");
    const off = await sendBody(noEffort.provider, noEffort.bodies, n.providerId, n.modelId, "off");
    expect(body.max_tokens).toBe(off.max_tokens);
    expect(body.thinking).toBeUndefined();
  });
});
