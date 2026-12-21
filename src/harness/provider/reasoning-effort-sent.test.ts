// Flow 550 (ADR-0001 P3), review round 1: `/reasoning` asks the provider the session
// sends with (`ProviderPort.reasoningEffortSent`), so its answer must equal the request
// body that provider builds. Every case builds the provider through `makeProvider`,
// streams one request into a capturing fetch, and compares the two. A private config
// dir per test: no real store is read or written.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";
import { setModelCapabilityField } from "../routing/model-profile";
import type { ReasoningEffortSupport } from "../routing/reasoning-effort-support";
import { makeProvider, type MakeProviderOpts } from "./make-provider";
import type { NormalizedRequest, ProviderPort } from "./types";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function configDir(customProviders: Record<string, { baseUrl: string; models: string[]; reasoning?: Record<string, unknown> }> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), "keryx-effort-sent-"));
  dirs.push(dir);
  const providers = Object.fromEntries(
    Object.entries(customProviders).map(([name, p]) => [name, { name, label: name, baseUrl: p.baseUrl, models: p.models, requiresApiKey: false, ...(p.reasoning === undefined ? {} : { reasoning: p.reasoning }) }]),
  );
  writeFileSync(join(dir, "llm-providers.json"), JSON.stringify({ schemaVersion: 1, providers }));
  return dir;
}

const SSE = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

/** A provider over a fetch that keeps every request body; the reply is a finished compat stream (native adapters fail on it, after the body is kept). */
function capturing(name: string, modelId: string, opts: Omit<MakeProviderOpts, "fetch">): { provider: ProviderPort; bodies: Record<string, unknown>[] } {
  const bodies: Record<string, unknown>[] = [];
  const fetchMock = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return new Response(SSE, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { provider: makeProvider(name, modelId, { ...opts, fetch: fetchMock }), bodies };
}

async function send(provider: ProviderPort, providerId: string, modelId: string, reasoning: ReasoningEffortLevel): Promise<void> {
  const request: NormalizedRequest = {
    providerId,
    modelId,
    systemInstruction: "x",
    messages: [{ role: "user", content: "hello" }],
    budget: { maxOutputTokens: 4096, runReservation: 4096 },
    stream: true,
    requestId: "r",
    parentRunId: "r",
    options: { reasoning },
  };
  try {
    for await (const _event of provider.stream(request, { attemptId: "a" })) {
      // drain
    }
  } catch {
    // A native adapter may reject the compat-shaped reply; the body is already kept.
  }
}

const levelOf = (support: ReasoningEffortSupport | undefined): string | undefined => (support?.kind === "sent" ? support.level : undefined);

describe("custom compat providers (review F-001: base URL and API)", () => {
  test("a custom provider at api.minimax.io: the report and the body both carry the effort", async () => {
    const dir = configDir({ "my-minimax": { baseUrl: "https://api.minimax.io/v1", models: ["MiniMax-M4"] } });
    const { provider, bodies } = capturing("my-minimax", "MiniMax-M4", { configDir: dir, env: {} });
    const support = provider.reasoningEffortSent?.("MiniMax-M4", "high");
    await send(provider, "my-minimax", "MiniMax-M4", "high");
    expect(support).toMatchObject({ kind: "sent", level: "high" });
    expect(bodies[0]?.reasoning_effort).toBe("high");
  });

  test("the caller's baseUrl reaches the profile load: a host-gated row applies only at its host", async () => {
    const dir = configDir({ "my-gw": { baseUrl: "https://gw.example.com/v1", models: ["MiniMax-M4"] } });
    const elsewhere = capturing("my-gw", "MiniMax-M4", { configDir: dir, env: {} });
    const atMiniMax = capturing("my-gw", "MiniMax-M4", { configDir: dir, env: {}, baseUrl: "https://api.minimax.io/v1" });
    await send(elsewhere.provider, "my-gw", "MiniMax-M4", "high");
    await send(atMiniMax.provider, "my-gw", "MiniMax-M4", "high");
    expect(elsewhere.provider.reasoningEffortSent?.("MiniMax-M4", "high")).toEqual({ kind: "not-sent", reason: "no-wire" });
    expect(elsewhere.bodies).toHaveLength(1);
    expect(elsewhere.bodies[0]).toMatchObject({ model: "MiniMax-M4", stream: true });
    expect(elsewhere.bodies[0]?.reasoning_effort).toBeUndefined();
    expect(atMiniMax.bodies).toHaveLength(1);
    expect(levelOf(atMiniMax.provider.reasoningEffortSent?.("MiniMax-M4", "high"))).toBe("high");
    expect(atMiniMax.bodies[0]?.reasoning_effort).toBe("high");
  });

  test("a wire and levels stored by `keryx model probe` in the config dir reach both, with no api stored", async () => {
    const dir = configDir({ "my-gw": { baseUrl: "https://gw.example.com/v1", models: ["probed-1"] } });
    await setModelCapabilityField("my-gw", "probed-1", { path: "reasoning.levels", value: ["low", "high"], source: "measured" }, dir);
    await setModelCapabilityField("my-gw", "probed-1", { path: "reasoning.wire", value: { kind: "field", path: "reasoning_effort" }, source: "measured" }, dir);
    const { provider, bodies } = capturing("my-gw", "probed-1", { configDir: dir, env: {} });
    const support = provider.reasoningEffortSent?.("probed-1", "medium");
    await send(provider, "my-gw", "probed-1", "medium");
    expect(support).toEqual({ kind: "sent", level: "low", clampedFrom: "medium", accepted: ["low", "high"] });
    expect(bodies[0]?.reasoning_effort).toBe("low");
  });

  test("Ollama with a stored wire sends nothing, and says so", async () => {
    const dir = configDir();
    await setModelCapabilityField("ollama", "llama3", { path: "reasoning.levels", value: ["low", "high"] }, dir);
    await setModelCapabilityField("ollama", "llama3", { path: "reasoning.wire", value: { kind: "field", path: "reasoning_effort" } }, dir);
    const { provider, bodies } = capturing("ollama", "llama3", { configDir: dir, env: {} });
    await send(provider, "ollama", "llama3", "high");
    expect(provider.reasoningEffortSent?.("llama3", "high")).toEqual({ kind: "not-sent", reason: "no-wire" });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ model: "llama3", stream: true });
    expect(bodies[0]?.reasoning_effort).toBeUndefined();
  });
});

describe("a requestParams effort on a model with no wire (review F-001 architecture / F-002 logic)", () => {
  test("the report says it is overridden, and every request carries the operator's value", async () => {
    const dir = configDir({ "my-gw": { baseUrl: "https://gw.example.com/v1", models: ["m1"], reasoning: { requestParams: { reasoning_effort: "max" } } } });
    const { provider, bodies } = capturing("my-gw", "m1", { configDir: dir, env: {} });
    for (const level of ["low", "off"] as const) await send(provider, "my-gw", "m1", level);
    expect(bodies).toHaveLength(2);
    expect(bodies.map((body) => body.reasoning_effort)).toEqual(["max", "max"]);
    for (const level of ["low", "off"] as const) {
      expect(provider.reasoningEffortSent?.("m1", level)).toEqual({ kind: "overridden", key: "reasoning_effort" });
    }
  });
});

describe("one provider instance follows the store (review F-001 highload: the profile cache)", () => {
  test("levels emptied between two requests: the second request and the report stop sending", async () => {
    const dir = configDir({ "my-minimax": { baseUrl: "https://api.minimax.io/v1", models: ["MiniMax-M4"] } });
    const { provider, bodies } = capturing("my-minimax", "MiniMax-M4", { configDir: dir, env: {} });
    await send(provider, "my-minimax", "MiniMax-M4", "high");
    await setModelCapabilityField("my-minimax", "MiniMax-M4", { path: "reasoning.levels", value: [] }, dir);
    await send(provider, "my-minimax", "MiniMax-M4", "high");
    expect(bodies.map((body) => body.reasoning_effort)).toEqual(["high", undefined]);
    expect(provider.reasoningEffortSent?.("MiniMax-M4", "high")).toEqual({ kind: "not-sent", reason: "no-levels" });
  });

  test("a wire written between two requests: the second request and the report start sending", async () => {
    const dir = configDir({ "my-minimax": { baseUrl: "https://api.minimax.io/v1", models: ["other-model"] } });
    const { provider, bodies } = capturing("my-minimax", "other-model", { configDir: dir, env: {} });
    await send(provider, "my-minimax", "other-model", "high");
    expect(provider.reasoningEffortSent?.("other-model", "high")).toEqual({ kind: "not-sent", reason: "no-wire" });
    await setModelCapabilityField("my-minimax", "other-model", { path: "reasoning.levels", value: ["low", "high"] }, dir);
    await setModelCapabilityField("my-minimax", "other-model", { path: "reasoning.wire", value: { kind: "field", path: "reasoning_effort" } }, dir);
    await send(provider, "my-minimax", "other-model", "high");
    expect(bodies.map((body) => body.reasoning_effort)).toEqual([undefined, "high"]);
    expect(levelOf(provider.reasoningEffortSent?.("other-model", "high"))).toBe("high");
  });
});

describe("native adapters name the levels they accept (the report's `accepted`)", () => {
  test("anthropic: 4.6 adaptive has no xhigh, 4.7 has it", () => {
    const sonnet = makeProvider("anthropic", "claude-sonnet-4-6", { configDir: configDir(), env: { ANTHROPIC_API_KEY: "test-placeholder" }, fetch: (async () => new Response("")) as unknown as typeof fetch });
    const opus = makeProvider("anthropic", "claude-opus-4-7", { configDir: configDir(), env: { ANTHROPIC_API_KEY: "test-placeholder" }, fetch: (async () => new Response("")) as unknown as typeof fetch });
    expect(sonnet.reasoningEffortSent?.("claude-sonnet-4-6", "high")).toMatchObject({ accepted: ["low", "medium", "high", "max"] });
    expect(opus.reasoningEffortSent?.("claude-opus-4-7", "high")).toMatchObject({ accepted: ["low", "medium", "high", "xhigh", "max"] });
  });

  test("gemini: a thinkingLevel model accepts low and high only", () => {
    const gemini = makeProvider("gemini", "gemini-3-pro", { configDir: configDir(), env: { GEMINI_API_KEY: "test-placeholder" }, fetch: (async () => new Response("")) as unknown as typeof fetch });
    expect(gemini.reasoningEffortSent?.("gemini-3-pro", "high")).toMatchObject({ accepted: ["low", "high"] });
  });
});

// ADR-0001 P4 (flow 563): a native adapter takes its level from the model's profile, so an
// operator's `reasoning.levels` changes the body and the report, and the two agree. (P3 pinned
// the opposite while the adapters still held their own tables.)
describe("native adapters follow the profile's levels (ADR-0001 P4)", () => {
  const native: {
    name: string;
    providerId: string;
    modelId: string;
    env: Record<string, string>;
    written: ReasoningEffortLevel[];
    before: unknown[];
    after: unknown[];
    onWire: (body: Record<string, unknown>) => unknown;
  }[] = [
    {
      name: "anthropic adaptive",
      providerId: "anthropic",
      modelId: "claude-opus-4-7",
      env: { ANTHROPIC_API_KEY: "test-placeholder" },
      written: ["low", "high"],
      before: ["low", "medium", "xhigh", "max"],
      after: ["low", "low", "high", "high"],
      onWire: (b) => (b.output_config as Record<string, unknown> | undefined)?.effort,
    },
    {
      name: "anthropic 4.6 (no xhigh)",
      providerId: "anthropic",
      modelId: "claude-sonnet-4-6",
      env: { ANTHROPIC_API_KEY: "test-placeholder" },
      written: ["low", "high"],
      before: ["low", "medium", "high", "max"],
      after: ["low", "low", "high", "high"],
      onWire: (b) => (b.output_config as Record<string, unknown> | undefined)?.effort,
    },
    {
      name: "openai responses",
      providerId: "openai",
      modelId: "gpt-5.2",
      env: { OPENAI_API_KEY: "test-placeholder" },
      written: ["low", "high"],
      before: ["minimal", "medium", "high", "high"],
      after: ["low", "low", "high", "high"],
      onWire: (b) => (b.reasoning as Record<string, unknown> | undefined)?.effort,
    },
    {
      name: "gemini thinkingLevel",
      providerId: "gemini",
      modelId: "gemini-3-pro",
      env: { GEMINI_API_KEY: "test-placeholder" },
      written: ["low", "medium", "high"],
      before: ["low", "high", "high", "high"],
      after: ["low", "medium", "high", "high"],
      onWire: (b) => ((b.generationConfig as Record<string, unknown> | undefined)?.thinkingConfig as Record<string, unknown> | undefined)?.thinkingLevel,
    },
  ];
  for (const { name, providerId, modelId, env, written, before: expectedBefore, after: expectedAfter, onWire } of native) {
    test(`${name}: an operator levels write changes the body and the report together`, async () => {
      const dir = configDir();
      const levels: ReasoningEffortLevel[] = ["minimal", "medium", "xhigh", "max"];
      const before = capturing(providerId, modelId, { configDir: dir, env });
      for (const level of levels) await send(before.provider, providerId, modelId, level);
      const reportBefore = levels.map((level) => before.provider.reasoningEffortSent?.(modelId, level));
      await setModelCapabilityField(providerId, modelId, { path: "reasoning.levels", value: written }, dir);
      // The provider built before the write follows the store; so does one built after.
      for (const level of levels) await send(before.provider, providerId, modelId, level);
      const after = capturing(providerId, modelId, { configDir: dir, env });
      for (const level of levels) await send(after.provider, providerId, modelId, level);
      const reportAfter = levels.map((level) => after.provider.reasoningEffortSent?.(modelId, level));
      expect(before.bodies.slice(0, 4).map(onWire)).toEqual(expectedBefore);
      expect(reportBefore.map(levelOf) as unknown[]).toEqual(expectedBefore);
      expect(after.bodies.map(onWire)).toEqual(expectedAfter);
      expect(before.bodies.slice(4).map(onWire)).toEqual(expectedAfter);
      expect(reportAfter.map(levelOf) as unknown[]).toEqual(expectedAfter);
      expect(after.provider.reasoningEffortSent?.(modelId, "off")).toEqual({ kind: "not-sent", reason: "off" });
    });
  }
});
