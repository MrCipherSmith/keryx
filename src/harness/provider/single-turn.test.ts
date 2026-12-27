import { describe, expect, test } from "bun:test";
import {
  defaultModelFor,
  hasCredential,
  keyedProviderCandidates,
  resolveAutoProvider,
  runModelTurn,
  type ProviderFactory,
} from "./single-turn";
import type { NormalizedEvent, ProviderPort, StreamOptions } from "./types";

function stubProvider(reply: string): ProviderPort {
  return {
    describe() {
      return {
        capabilities: {
          streaming: true,
          toolCalls: false,
          parallelToolCalls: false,
          structuredOutput: false,
          reasoningMetadata: false,
          promptCaching: false,
          vision: false,
          tokenCounting: false,
          modelListing: false,
        },
        descriptor: { providerId: "stub" },
      };
    },
    async *stream(_request, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
      yield { kind: "text_delta", sequence: 0, attemptId: opts.attemptId, text: reply };
      yield { kind: "model_end", sequence: 1, attemptId: opts.attemptId };
    },
  };
}

describe("runModelTurn", () => {
  test("flow 219: forwards the caller's abort signal unchanged to ProviderPort.stream", async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const factory: ProviderFactory = () => ({
      describe: stubProvider("signal").describe,
      async *stream(_request, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
        seenSignal = opts.signal;
        yield { kind: "text_delta", sequence: 0, attemptId: opts.attemptId, text: "signal" };
        yield { kind: "model_end", sequence: 1, attemptId: opts.attemptId };
      },
    });

    await runModelTurn({
      system: "s",
      user: "u",
      provider: "anthropic",
      env: {},
      preferSavedShell: false,
      providerFactory: factory,
      requestId: "flow-219-signal",
      signal: controller.signal,
    } as Parameters<typeof runModelTurn>[0]);

    expect(seenSignal).toBe(controller.signal);
  });

  test("assembles text from an injected provider", async () => {
    const factory: ProviderFactory = () => stubProvider("hello world");
    const result = await runModelTurn({
      system: "s",
      user: "u",
      provider: "anthropic",
      env: {}, // no keys — factory still runs when injected
      preferSavedShell: false,
      providerFactory: factory,
      requestId: "t1",
    });
    expect(result.credentialAvailable).toBe(false); // injected, no real key
    expect(result.text).toBe("hello world");
    expect(result.error).toBeUndefined();
  });

  test("fail-closed without credential and without factory", async () => {
    const result = await runModelTurn({
      provider: "anthropic",
      system: "s",
      user: "u",
      env: {},
      requestId: "t2",
    });
    expect(result.credentialAvailable).toBe(false);
    expect(result.text).toBe("");
    expect(result.error).toBeUndefined();
  });

  test("surfaces a provider error", async () => {
    const factory: ProviderFactory = () => ({
      describe: stubProvider("x").describe,
      async *stream(_request, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
        yield {
          kind: "provider_error",
          sequence: 0,
          attemptId: opts.attemptId,
          error: { kind: "overloaded", retryable: true, message: "busy" },
        };
      },
    });
    const result = await runModelTurn({
      system: "s",
      user: "u",
      provider: "anthropic",
      env: {},
      preferSavedShell: false,
      providerFactory: factory,
      requestId: "t3",
    });
    expect(result.error?.kind).toBe("overloaded");
    expect(result.text).toBe("");
  });

  test("defaultModelFor + hasCredential", () => {
    expect(defaultModelFor("anthropic")).toContain("claude");
    expect(defaultModelFor("grok")).toBe("grok-2-latest");
    expect(hasCredential("ollama", {})).toBe(true);
    expect(hasCredential("anthropic", {})).toBe(false);
    expect(hasCredential("openrouter", { OPENROUTER_API_KEY: "k" })).toBe(true);
  });

  // flow 183: openai/gemini must be recognised the same way anthropic is —
  // review found this was silently missing (auto-detection dead for both).
  test("defaultModelFor + hasCredential recognise openai/gemini", () => {
    expect(defaultModelFor("openai")).toContain("gpt-5.6");
    expect(defaultModelFor("gemini")).toContain("gemini-2.5");
    expect(hasCredential("openai", {})).toBe(false);
    expect(hasCredential("openai", { OPENAI_API_KEY: "sk-test" })).toBe(true);
    expect(hasCredential("gemini", {})).toBe(false);
    expect(hasCredential("gemini", { GEMINI_API_KEY: "k" })).toBe(true);
    // GOOGLE_API_KEY fallback when GEMINI_API_KEY is absent.
    expect(hasCredential("gemini", { GOOGLE_API_KEY: "k" })).toBe(true);
  });

  test("keyedProviderCandidates includes openai and gemini", () => {
    const candidates = keyedProviderCandidates();
    expect(candidates).toContain("openai");
    expect(candidates).toContain("gemini");
  });

  test("resolveAutoProvider prefers keyed credentials, not ollama-by-default", () => {
    // No keys → legacy fallback name (fail-closed later).
    expect(resolveAutoProvider({}, { preferSavedShell: false }).provider).toBe("anthropic");
    // DeepSeek key wins over anthropic default.
    expect(
      resolveAutoProvider({ DEEPSEEK_API_KEY: "sk-ds" }, { preferSavedShell: false }).provider,
    ).toBe("deepseek");
    // Anthropic key when present.
    expect(
      resolveAutoProvider({ ANTHROPIC_API_KEY: "sk-ant" }, { preferSavedShell: false }).provider,
    ).toBe("anthropic");
  });

  /** Runs one turn and returns the `options` the provider request carried. */
  async function requestOptions(temperature?: number): Promise<unknown> {
    let seenOptions: unknown;
    const factory: ProviderFactory = () => ({
      describe: stubProvider("x").describe,
      async *stream(request, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
        seenOptions = request.options;
        yield { kind: "text_delta", sequence: 0, attemptId: opts.attemptId, text: "x" };
        yield { kind: "model_end", sequence: 1, attemptId: opts.attemptId };
      },
    });
    await runModelTurn({
      system: "s",
      user: "u",
      provider: "anthropic",
      env: {},
      preferSavedShell: false,
      providerFactory: factory,
      requestId: "t-temp",
      ...(temperature !== undefined ? { temperature } : {}),
    });
    return seenOptions;
  }

  test("temperature is forwarded to the provider request's options.temperature when set", async () => {
    expect(await requestOptions(0)).toEqual({ temperature: 0 });
  });

  test("options.temperature is absent from the request entirely when not set — no key at all, not merely undefined", async () => {
    expect(await requestOptions()).toBeUndefined();
  });

  test("runModelTurn without --provider uses auto provider from env keys", async () => {
    const seen: string[] = [];
    const factory: ProviderFactory = (name) => {
      seen.push(name);
      return stubProvider(`via ${name}`);
    };
    const result = await runModelTurn({
      system: "s",
      user: "u",
      env: { DEEPSEEK_API_KEY: "sk-test" },
      preferSavedShell: false,
      providerFactory: factory,
      requestId: "t-auto",
    });
    expect(result.provider).toBe("deepseek");
    expect(seen[0]).toBe("deepseek");
    expect(result.text).toBe("via deepseek");
  });
});

describe("runModelTurn instrumentation", () => {
  test("collects usage, reasoning flag and first-byte latency", async () => {
    const factory: ProviderFactory = () => ({
      describe: stubProvider("x").describe,
      async *stream(_request, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
        yield { kind: "reasoning_delta", sequence: 0, attemptId: opts.attemptId, text: "think" };
        yield { kind: "usage_update", sequence: 1, attemptId: opts.attemptId, usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, exact: true } };
        yield { kind: "text_delta", sequence: 2, attemptId: opts.attemptId, text: "4" };
        yield { kind: "model_end", sequence: 3, attemptId: opts.attemptId };
      },
    });
    const result = await runModelTurn({
      system: "s",
      user: "u",
      provider: "anthropic",
      env: {},
      preferSavedShell: false,
      providerFactory: factory,
      requestId: "t-usage",
    });
    expect(result.text).toBe("4");
    expect(result.reasoning).toBe(true);
    expect(result.usage?.inputTokens).toBe(10);
    expect(result.usage?.outputTokens).toBe(2);
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  test("a reasoning-only stream (no text_delta) leaves text empty, never falls back to reasoning text", async () => {
    const factory: ProviderFactory = () => ({
      describe: stubProvider("x").describe,
      async *stream(_request, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
        yield { kind: "reasoning_delta", sequence: 0, attemptId: opts.attemptId, text: "only reasoning, no answer" };
        yield { kind: "model_end", sequence: 1, attemptId: opts.attemptId };
      },
    });
    const result = await runModelTurn({
      system: "s",
      user: "u",
      provider: "anthropic",
      env: {},
      preferSavedShell: false,
      providerFactory: factory,
      requestId: "t-reasoning-only",
    });
    expect(result.text).toBe("");
    expect(result.reasoning).toBe(true);
  });
});

describe("hasCredential: the ChatGPT subscription (openai-codex) signs in with an OAuth grant", () => {
  test("no saved grant -> no credential, even with API keys in the env", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-codex-cred-"));
    try {
      expect(hasCredential("openai-codex", { OPENAI_API_KEY: "sk-not-a-subscription" }, dir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a saved device-code grant counts as a credential without any API key", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const { saveOAuthGrant } = await import("../../lib/oauth/grants");
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-codex-cred-"));
    try {
      saveOAuthGrant("openai-codex", { method: "device-code", access: "codex-access-test", obtainedAt: "2026-09-26T00:00:00.000Z" }, dir);
      expect(hasCredential("openai-codex", {}, dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
