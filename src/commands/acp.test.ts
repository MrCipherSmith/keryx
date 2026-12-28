// `keryx acp` provider resolution (flow 287, AC1/AC2).
//
// The defect this pins: `parseArgs` used to default to `provider = "fake"`, so
// an editor launching `keryx acp` with no flags got `FakeProvider` and the
// operator's first real message failed with "no transcript matches request
// hash". Every test here runs against a temp config directory — never the
// developer's own `auth.json`.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { FakeProvider } from "../harness/provider/fake-provider";
import { createCallDiagnostics } from "../lib/call-diagnostics";
import { acpModelChoice } from "../acp/models";
import { OllamaProvider } from "../harness/provider/ollama/ollama-provider";
import type { ProviderPort } from "../harness/provider/types";
import { createSession } from "../session/store";
import { enqueueOutboxEntry, recordOutboxFailure } from "../session/sync/outbox";
import type { SessionSyncSenderOptions, startSessionSyncSender } from "../session/sync/sender";
import { resetSessionSyncStatusFeed, subscribeSessionSyncStatus } from "../session/sync/status";
import {
  acpProfileServeOptions,
  parseAcpArgs,
  readAssistantChatChoice,
  readAssistantChatSelection,
  rememberAcpModel,
  rememberModelFor,
  rememberReasoningEffortFor,
  resolveAcpProvider,
  serveWithSessionSync,
  shellGrantRefresh,
  shellModelSource,
  type ResolveAcpProviderDeps,
  startAcpDiagnostics,
} from "./acp";
import type { DetectedProvider } from "./select";
import { resolveTuiStartup } from "./shell";
import { resolveReasoningEffortFields } from "./agent";
import { loadShellConfig } from "../lib/shell-config";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A config dir holding `auth.json` with `config`, or none at all. */
function configDir(config?: Record<string, unknown>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-acp-provider-"));
  dirs.push(dir);
  if (config !== undefined) writeFileSync(path.join(dir, "auth.json"), JSON.stringify(config));
  return dir;
}

/** A provider stand-in that is NOT the fake, plus a record of what was built. */
function recordingFactory(): {
  calls: { name: string; model: string; baseUrl: string | undefined }[];
  make: NonNullable<ResolveAcpProviderDeps["makeProvider"]>;
} {
  const calls: { name: string; model: string; baseUrl: string | undefined }[] = [];
  return {
    calls,
    make: (name, model, baseUrl) => {
      calls.push({ name, model, baseUrl });
      return { describe: () => ({}) } as unknown as ProviderPort;
    },
  };
}

describe("parseAcpArgs", () => {
  test("no flags means no provider and no model — not a fake default", () => {
    expect(parseAcpArgs([])).toEqual({});
  });

  test("flags are read as given", () => {
    expect(parseAcpArgs(["--provider", "ollama", "--model", "llama3.1", "--data-dir", "/d"])).toEqual({
      provider: "ollama",
      model: "llama3.1",
      dataDir: "/d",
    });
  });
});

describe("AC1 — no flags resolves what keryx shell would use, through its own path", () => {
  test("the saved keryx shell selection is used, and it is exactly what resolveTuiStartup answers", async () => {
    const dir = configDir({ provider: "ollama", model: "qwen3:8b", baseUrl: "http://127.0.0.1:11434" });
    const factory = recordingFactory();
    const resolution = await resolveAcpProvider({}, { configDir: dir, makeProvider: factory.make });

    const shell = await resolveTuiStartup({ detect: async () => [], configDir: dir });
    expect(resolution.kind).toBe("ready");
    if (resolution.kind !== "ready") return;
    expect(resolution.source).toBe("shell-config");
    // Narrowed first: comparing against `shell.initial?.x` would let an
    // absent shell selection pass as `undefined === undefined`.
    const initial = shell.initial;
    expect(initial).toBeDefined();
    if (initial === undefined) return;
    expect({ provider: resolution.providerId, model: resolution.modelId }).toEqual({
      provider: initial.provider,
      model: initial.model,
    });
    expect(factory.calls).toEqual([{ name: "ollama", model: "qwen3:8b", baseUrl: "http://127.0.0.1:11434" }]);
  });

  test("the default path builds a real provider through the shell's factory — never FakeProvider", async () => {
    // No `makeProvider` injected: this is `realMakeProvider` itself. Ollama
    // needs no credential, so construction is offline and deterministic.
    const dir = configDir({ provider: "ollama", model: "qwen3:8b" });
    const resolution = await resolveAcpProvider({}, { configDir: dir });
    expect(resolution.kind).toBe("ready");
    if (resolution.kind !== "ready") return;
    expect(resolution.provider).toBeInstanceOf(OllamaProvider);
  });

  test("explicit --provider/--model override the saved selection", async () => {
    const dir = configDir({ provider: "ollama", model: "qwen3:8b" });
    const factory = recordingFactory();
    const resolution = await resolveAcpProvider(
      { provider: "deepseek", model: "deepseek-chat" },
      { configDir: dir, makeProvider: factory.make },
    );
    expect(resolution.kind).toBe("ready");
    if (resolution.kind !== "ready") return;
    expect(resolution.source).toBe("flags");
    expect([resolution.providerId, resolution.modelId]).toEqual(["deepseek", "deepseek-chat"]);
    expect(factory.calls.map((call) => call.name)).toEqual(["deepseek"]);
  });

  test("a factory result that is FakeProvider (no credential, unknown name) is refused, never run", async () => {
    const dir = configDir({ provider: "anthropic", model: "claude-x" });
    const resolution = await resolveAcpProvider(
      {},
      { configDir: dir, makeProvider: () => new FakeProvider([]) },
    );
    expect(resolution.kind).toBe("unconfigured");
    if (resolution.kind !== "unconfigured") return;
    expect(resolution.message).toContain('provider "anthropic"');
    expect(resolution.message).toContain("credential");
  });

  test("--provider fake is refused: the scripted provider is reachable only through --fixture", async () => {
    const factory = recordingFactory();
    const resolution = await resolveAcpProvider(
      { provider: "fake", model: "fake-model" },
      { configDir: configDir(), makeProvider: factory.make },
    );
    expect(resolution.kind).toBe("unconfigured");
    expect(factory.calls).toEqual([]);
  });

  test("--fixture is the one way to the scripted provider", async () => {
    const dir = configDir();
    const fixture = path.join(dir, "fixture.json");
    writeFileSync(fixture, JSON.stringify({ turns: [] }));
    const factory = recordingFactory();
    const resolution = await resolveAcpProvider({ fixture }, { configDir: dir, makeProvider: factory.make });
    expect(resolution).toMatchObject({ kind: "ready", source: "fixture", providerId: "fixture" });
    if (resolution.kind !== "ready") return;
    expect(resolution.provider.describe().descriptor.providerId).toBe("acp-fixture");
    expect(factory.calls).toEqual([]);
  });
});

describe("AC2 — nothing configured is an answer that says what to configure", () => {
  test("no saved selection and no flags: unconfigured, naming keryx shell and --provider/--model", async () => {
    const dir = configDir();
    const factory = recordingFactory();
    const resolution = await resolveAcpProvider({}, { configDir: dir, makeProvider: factory.make });
    expect(resolution.kind).toBe("unconfigured");
    if (resolution.kind !== "unconfigured") return;
    expect(resolution.message).toContain("no provider is configured");
    expect(resolution.message).toContain("keryx shell");
    expect(resolution.message).toContain("--provider <name> --model <model>");
    expect(resolution.message).toContain(path.join(dir, "auth.json"));
    expect(factory.calls).toEqual([]);
  });

  test("half a pair is refused rather than silently ignored", async () => {
    const dir = configDir({ provider: "ollama", model: "qwen3:8b" });
    const resolution = await resolveAcpProvider({ provider: "deepseek" }, { configDir: dir });
    expect(resolution.kind).toBe("unconfigured");
    if (resolution.kind !== "unconfigured") return;
    expect(resolution.message).toContain("--provider was given without --model");
  });
});

describe("T13 — the shell's order: saved grants are refreshed BEFORE the selection is resolved", () => {
  test("an expiring grok grant: the provider is built with the REFRESHED token, not the stale one", async () => {
    // The chain this pins: `resolveTuiStartup` runs `applySavedApiKeys`, which
    // copies the saved grok access token into `process.env.XAI_API_KEY`. If
    // the refresh ran after that, the new token went only to auth.json and
    // the provider factory — reading the non-empty env key — used the stale one.
    const previous = process.env.XAI_API_KEY;
    delete process.env.XAI_API_KEY;
    const now = Date.parse("2026-09-22T12:00:00Z");
    const dir = configDir({
      provider: "grok",
      model: "grok-4",
      oauthGrants: {
        grok: { method: "device-code", access: "stale-access", refresh: "the-refresh", expires: now - 60_000, obtainedAt: "2026-09-22T00:00:00Z" },
      },
    });
    const tokenCalls: string[] = [];
    const tokenEndpoint = async (url: string): Promise<Response> => {
      tokenCalls.push(url);
      return new Response(JSON.stringify({ access_token: "fresh-access", refresh_token: "next", expires_in: 3600 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const seenKeys: (string | undefined)[] = [];
    try {
      const resolution = await resolveAcpProvider(
        {},
        {
          configDir: dir,
          refreshGrants: shellGrantRefresh(tokenEndpoint, () => now),
          // What `makeProvider` reads for grok: `XAI_API_KEY` from the env.
          makeProvider: () => {
            seenKeys.push(process.env.XAI_API_KEY);
            return { describe: () => ({}) } as unknown as ProviderPort;
          },
        },
      );
      expect(resolution.kind).toBe("ready");
      expect(tokenCalls).toHaveLength(1);
      expect(seenKeys).toEqual(["fresh-access"]);
    } finally {
      if (previous === undefined) delete process.env.XAI_API_KEY;
      else process.env.XAI_API_KEY = previous;
    }
  });
});

describe("T13 — per-turn settings resolved the way keryx shell resolves them", () => {
  test("saved modelParams, maxOutputTokens and reasoningEffort reach the turn settings", async () => {
    const envMax = process.env.KERYX_MAX_OUTPUT_TOKENS;
    const envEffort = process.env.KERYX_REASONING_EFFORT;
    delete process.env.KERYX_MAX_OUTPUT_TOKENS;
    delete process.env.KERYX_REASONING_EFFORT;
    try {
      const dir = configDir({
        provider: "deepseek",
        model: "deepseek-chat",
        modelParams: { deepseek: { temperature: 0.3, maxOutputTokens: 1234 } },
        reasoningEffort: "high",
      });
      const resolution = await resolveAcpProvider(
        {},
        { configDir: dir, makeProvider: recordingFactory().make },
      );
      expect(resolution.kind).toBe("ready");
      if (resolution.kind !== "ready") return;
      expect(resolution.turnSettings.modelParams?.temperature).toBe(0.3);
      expect(resolution.turnSettings.maxOutputTokens).toBe(1234);
      expect(resolution.turnSettings.reasoningEffort).toBe("high");
    } finally {
      if (envMax !== undefined) process.env.KERYX_MAX_OUTPUT_TOKENS = envMax;
      if (envEffort !== undefined) process.env.KERYX_REASONING_EFFORT = envEffort;
    }
  });
});

// Flow 288, AC5/AC6: the models an editor may switch to are keryx shell's own
// picker source narrowed to what can run, and a switch is built through the
// shell's provider path — refresh first, the shell factory, no fake — without
// touching the shell's saved selection.
describe("flow 288 — model choices and switching come from keryx shell's sources", () => {
  const detected: DetectedProvider[] = [
    { name: "ollama", models: ["qwen3:8b", "llama3:8b"], baseUrl: "http://127.0.0.1:11434" },
    { name: "deepseek", models: ["deepseek-chat"], baseUrl: "https://api.deepseek.com" },
    { name: "groq", models: ["llama-3.3-70b"], baseUrl: "https://api.groq.com/openai" },
    { name: "fake", models: ["fake-echo"] },
  ];
  /** groq has no credential here: the shell factory would hand back the offline fake. */
  const make: NonNullable<ResolveAcpProviderDeps["makeProvider"]> = (name) =>
    name === "groq" ? new FakeProvider([]) : ({ describe: () => ({}) } as unknown as ProviderPort);

  test("choices: the launch model first, every runnable provider's picker list, never fake or a provider with no credential", async () => {
    const source = shellModelSource(
      { providerId: "ollama", modelId: "qwen3:8b" },
      {
        makeProvider: make,
        detect: async () => detected,
        // The picker's live list, stood in: what `resolveModelsForPicker` would answer.
        modelsFor: async (provider) => (provider.name === "deepseek" ? ["deepseek-chat", "deepseek-reasoner"] : provider.models),
      },
    );
    expect((await source.choices()).map((choice) => choice.value)).toEqual([
      "ollama/qwen3:8b",
      "ollama/llama3:8b",
      "deepseek/deepseek-chat",
      "deepseek/deepseek-reasoner",
    ]);
  });

  test("choices: the launch provider is offered even when detection does not list it (an OAuth-only login)", async () => {
    const source = shellModelSource(
      { providerId: "grok", modelId: "grok-5" },
      { makeProvider: make, detect: async () => [], modelsFor: async (provider) => provider.models },
    );
    expect((await source.choices()).map((choice) => choice.value)).toEqual(["grok/grok-5"]);
  });

  test("bind: grants refreshed for the chosen provider BEFORE it is built, settings resolved for it, nothing saved", async () => {
    const dir = configDir({ provider: "ollama", model: "qwen3:8b", modelParams: { deepseek: { maxOutputTokens: 1234 } } });
    const before = readFileSync(path.join(dir, "auth.json"), "utf8");
    const order: string[] = [];
    const source = shellModelSource(
      { providerId: "ollama", modelId: "qwen3:8b" },
      {
        configDir: dir,
        makeProvider: (name, model, baseUrl) => {
          order.push(`make ${name} ${model} ${baseUrl ?? "-"}`);
          return make(name, model, baseUrl);
        },
        refreshGrants: async (provider) => {
          order.push(`refresh ${provider ?? "*"}`);
          return [];
        },
        detect: async () => detected,
        modelsFor: async (provider) => provider.models,
      },
    );
    const choice = (await source.choices()).find((entry) => entry.value === "deepseek/deepseek-chat");
    expect(choice).toBeDefined();
    order.length = 0;
    const bound = await source.bind(choice!);
    expect(typeof bound).not.toBe("string");
    if (typeof bound === "string") return;
    expect(order).toEqual(["refresh deepseek", "make deepseek deepseek-chat https://api.deepseek.com"]);
    expect({ providerId: bound.providerId, modelId: bound.modelId }).toEqual({ providerId: "deepseek", modelId: "deepseek-chat" });
    // The NEW provider's settings, not the launch provider's.
    expect(bound.turnSettings.maxOutputTokens).toBe(1234);
    // keryx shell's saved selection is untouched.
    expect(readFileSync(path.join(dir, "auth.json"), "utf8")).toBe(before);
  });

  test("bind: a provider the factory can only build as the offline fake is refused with the reason", async () => {
    const source = shellModelSource(
      { providerId: "ollama", modelId: "qwen3:8b" },
      { makeProvider: make, detect: async () => detected, modelsFor: async (provider) => provider.models },
    );
    const refused = await source.bind({ value: "groq/llama-3.3-70b", name: "llama-3.3-70b", providerId: "groq", modelId: "llama-3.3-70b" });
    expect(refused).toContain('provider "groq" has no usable credential');
  });

  test("a ready resolution carries the model source", async () => {
    const dir = configDir({ provider: "ollama", model: "qwen3:8b" });
    const resolution = await resolveAcpProvider({}, { configDir: dir, makeProvider: make });
    expect(resolution.kind === "ready" && resolution.models !== undefined).toBe(true);
  });
});

// Flow 288, T14 — the review's two endpoint findings.
describe("flow 288 T14 — model choices use the endpoints keryx shell would", () => {
  const make: NonNullable<ResolveAcpProviderDeps["makeProvider"]> = () =>
    ({ describe: () => ({}) } as unknown as ProviderPort);

  test("a saved per-provider endpoint (auth.json baseUrls) is what a switch is built against", async () => {
    const dir = configDir({ provider: "ollama", model: "qwen3:8b", baseUrls: { deepseek: "https://deepseek.internal.example" } });
    const built: (string | undefined)[] = [];
    const source = shellModelSource(
      { providerId: "ollama", modelId: "qwen3:8b" },
      {
        configDir: dir,
        makeProvider: (name, model, baseUrl) => {
          if (name === "deepseek") built.push(baseUrl);
          return make(name, model, baseUrl);
        },
        detect: async () => [{ name: "deepseek", models: ["deepseek-chat"], baseUrl: "https://api.deepseek.com" }],
        modelsFor: async (provider) => provider.models,
      },
    );
    const choice = (await source.choices()).find((entry) => entry.value === "deepseek/deepseek-chat");
    expect(choice?.baseUrl).toBe("https://deepseek.internal.example");
    built.length = 0;
    await source.bind(choice!);
    expect(built).toEqual(["https://deepseek.internal.example"]);
  });

  test("the Ollama probe uses the --base-url flag only — never the saved launch provider's endpoint — and is bounded", async () => {
    const dir = configDir({});
    const probed: string[] = [];
    const signals: (AbortSignal | undefined)[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      probed.push(String(input));
      signals.push(init?.signal ?? undefined);
      throw new Error("offline");
    }) as unknown as typeof fetch;
    try {
      const launch = { providerId: "deepseek", modelId: "deepseek-chat", baseUrl: "https://gateway.example" };
      const deps = { configDir: dir, makeProvider: make, modelsFor: async () => [] as string[] };
      await shellModelSource(launch, deps).choices();
      expect(probed.filter((url) => url.endsWith("/api/tags"))).toEqual(["http://localhost:11434/api/tags"]);
      expect(signals[0]).toBeInstanceOf(AbortSignal);
      probed.length = 0;
      await shellModelSource(launch, { ...deps, probeBaseUrl: "http://127.0.0.1:9" }).choices();
      expect(probed.filter((url) => url.endsWith("/api/tags"))).toEqual(["http://127.0.0.1:9/api/tags"]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("a model chosen over ACP is keryx shell's saved selection", () => {
  test("rememberAcpModel writes the shell's provider/model keys and clears a stale base URL", () => {
    const dir = configDir({ provider: "old", model: "old-1", baseUrl: "http://stale", apiKeys: { K: "v" } });
    rememberAcpModel(acpModelChoice("ollama", "llama"), dir);
    const saved = JSON.parse(readFileSync(path.join(dir, "auth.json"), "utf8")) as Record<string, unknown>;
    expect(saved["provider"]).toBe("ollama");
    expect(saved["model"]).toBe("llama");
    expect(saved["baseUrl"]).toBeUndefined();
    expect(saved["apiKeys"]).toEqual({ K: "v" });
    rememberAcpModel(acpModelChoice("custom", "m", "http://gw"), dir);
    expect(JSON.parse(readFileSync(path.join(dir, "auth.json"), "utf8"))["baseUrl"]).toBe("http://gw");
  });
});

describe("F-064 — the assistant chat has its own model, apart from keryx shell's saved selection", () => {
  const assistantConfig = (dir: string): Record<string, unknown> =>
    JSON.parse(readFileSync(path.join(dir, "assistant", "config.json"), "utf8")) as Record<string, unknown>;

  test("a model picked in the assistant chat is saved to chat.provider/chat.model, and the shell's selection is untouched", () => {
    const dir = configDir({ provider: "ollama", model: "shell-model" });
    rememberModelFor("assistant", { shellConfigDir: dir, assistantDir: dir })(acpModelChoice("deepseek", "deepseek-chat"));
    expect(assistantConfig(dir)["chat"]).toEqual({ provider: "deepseek", model: "deepseek-chat" });
    const shell = JSON.parse(readFileSync(path.join(dir, "auth.json"), "utf8")) as Record<string, unknown>;
    expect([shell["provider"], shell["model"]]).toEqual(["ollama", "shell-model"]);
    expect(readAssistantChatSelection(dir)).toEqual({ provider: "deepseek", model: "deepseek-chat" });
  });

  test("the shell and editor profiles still save to keryx shell's selection", () => {
    for (const profile of ["shell", "editor"] as const) {
      const dir = configDir({ provider: "ollama", model: "shell-model" });
      rememberModelFor(profile, { shellConfigDir: dir, assistantDir: dir })(acpModelChoice("deepseek", "deepseek-chat"));
      const shell = JSON.parse(readFileSync(path.join(dir, "auth.json"), "utf8")) as Record<string, unknown>;
      expect([shell["provider"], shell["model"]]).toEqual(["deepseek", "deepseek-chat"]);
      expect(() => assistantConfig(dir)).toThrow();
    }
  });

  test("with the keys unset the chat has no selection of its own and nothing is written", () => {
    const dir = configDir({ provider: "ollama", model: "shell-model" });
    expect(readAssistantChatSelection(dir)).toBeUndefined();
    expect(() => assistantConfig(dir)).toThrow();
  });

  test("the endpoint the shell saved is part of the resolution, and absent when none is saved", async () => {
    const saved = configDir({ provider: "ollama", model: "shell-model", baseUrl: "http://127.0.0.1:11999" });
    expect(await resolveAcpProvider({}, { configDir: saved, makeProvider: recordingFactory().make })).toMatchObject({ kind: "ready", baseUrl: "http://127.0.0.1:11999" });
    const plain = configDir({ provider: "ollama", model: "shell-model" });
    expect(await resolveAcpProvider({}, { configDir: plain, makeProvider: recordingFactory().make })).not.toHaveProperty("baseUrl");
  });

  test("a session starts on chat.provider/chat.model when set; flags win; unset falls back to the shell's saved selection", async () => {
    const dir = configDir({ provider: "ollama", model: "shell-model" });
    const chat = { provider: "deepseek", model: "deepseek-chat" };
    const viaChat = recordingFactory();
    const started = await resolveAcpProvider({}, { configDir: dir, assistantChat: chat, makeProvider: viaChat.make });
    expect(started).toMatchObject({ kind: "ready", providerId: "deepseek", modelId: "deepseek-chat", source: "assistant-config" });
    expect(viaChat.calls.map((call) => call.name)).toEqual(["deepseek"]);

    const viaFlags = recordingFactory();
    const flagged = await resolveAcpProvider(
      { provider: "ollama", model: "llama" },
      { configDir: dir, assistantChat: chat, makeProvider: viaFlags.make },
    );
    expect(flagged).toMatchObject({ providerId: "ollama", modelId: "llama", source: "flags" });

    const viaShell = recordingFactory();
    const fallback = await resolveAcpProvider({}, { configDir: dir, makeProvider: viaShell.make });
    expect(fallback).toMatchObject({ providerId: "ollama", modelId: "shell-model", source: "shell-config" });
  });

  // Review r2 F-037: the chat's selection keeps no endpoint of its own, so a restart resolves it by keryx shell's rule.
  const GATEWAY = "https://deepseek.internal.example";

  test("a picked model with a saved per-provider endpoint (auth.json baseUrls) restarts on that endpoint", async () => {
    const dir = configDir({ provider: "ollama", model: "shell-model", baseUrls: { deepseek: GATEWAY } });
    rememberModelFor("assistant", { shellConfigDir: dir, assistantDir: dir })(acpModelChoice("deepseek", "deepseek-chat", GATEWAY));
    const made = recordingFactory();
    const restarted = await resolveAcpProvider({}, { configDir: dir, assistantChat: readAssistantChatSelection(dir), makeProvider: made.make });
    expect(restarted).toMatchObject({ kind: "ready", providerId: "deepseek", modelId: "deepseek-chat", source: "assistant-config" });
    expect(made.calls).toEqual([{ name: "deepseek", model: "deepseek-chat", baseUrl: GATEWAY }]);
  });

  test("chat.provider equal to keryx shell's saved provider runs on the shell's saved endpoint", async () => {
    const dir = configDir({ provider: "deepseek", model: "deepseek-chat", baseUrl: GATEWAY, baseUrls: { deepseek: GATEWAY } });
    const made = recordingFactory();
    await resolveAcpProvider({}, { configDir: dir, assistantChat: { provider: "deepseek", model: "deepseek-reasoner" }, makeProvider: made.make });
    expect(made.calls).toEqual([{ name: "deepseek", model: "deepseek-reasoner", baseUrl: GATEWAY }]);
  });

  test("a saved baseUrl no baseUrls entry gives to the provider is not applied: it may be another one's", async () => {
    const dir = configDir({ provider: "deepseek", model: "deepseek-chat", baseUrl: GATEWAY });
    const made = recordingFactory();
    await resolveAcpProvider({}, { configDir: dir, assistantChat: { provider: "deepseek", model: "deepseek-reasoner" }, makeProvider: made.make });
    expect(made.calls).toEqual([{ name: "deepseek", model: "deepseek-reasoner", baseUrl: undefined }]);
  });

  test("another provider's saved endpoint is never applied, and --base-url still wins", async () => {
    const dir = configDir({ provider: "ollama", model: "shell-model", baseUrl: "http://ollama.lan:11434" });
    const plain = recordingFactory();
    await resolveAcpProvider({}, { configDir: dir, assistantChat: { provider: "deepseek", model: "deepseek-chat" }, makeProvider: plain.make });
    expect(plain.calls).toEqual([{ name: "deepseek", model: "deepseek-chat", baseUrl: undefined }]);

    const flagged = recordingFactory();
    await resolveAcpProvider({ baseUrl: "https://flag.example" }, { configDir: configDir({ baseUrls: { deepseek: GATEWAY } }), assistantChat: { provider: "deepseek", model: "deepseek-chat" }, makeProvider: flagged.make });
    expect(flagged.calls[0]?.baseUrl).toBe("https://flag.example");
  });

  test("readAssistantChatChoice gives the configured pair with that endpoint, read anew on every call", () => {
    const dir = configDir({ baseUrls: { deepseek: GATEWAY } });
    expect(readAssistantChatChoice({ assistantDir: dir, configDir: dir })).toBeUndefined();
    rememberModelFor("assistant", { shellConfigDir: dir, assistantDir: dir })(acpModelChoice("deepseek", "deepseek-chat"));
    expect(readAssistantChatChoice({ assistantDir: dir, configDir: dir })).toEqual(acpModelChoice("deepseek", "deepseek-chat", GATEWAY));
    rememberModelFor("assistant", { shellConfigDir: dir, assistantDir: dir })(acpModelChoice("openai", "gpt-x"));
    expect(readAssistantChatChoice({ assistantDir: dir, configDir: dir })).toEqual(acpModelChoice("openai", "gpt-x"));
  });
});

describe("session sync of the agent server process", () => {
  /** A sender that only records, in `order`, what the command asked of it, and keeps the options it was started with. */
  function recordingSender(order: string[]): { start: typeof startSessionSyncSender; options: () => SessionSyncSenderOptions | undefined } {
    let started: SessionSyncSenderOptions | undefined;
    return {
      options: () => started,
      start: (options) => {
        order.push("start");
        started = options;
        return { flush: async (deadlineMs) => { order.push(`flush:${deadlineMs}`); }, stop: () => { order.push("stop"); } };
      },
    };
  }

  afterEach(() => {
    resetSessionSyncStatusFeed();
  });

  test("shell profile: one sender on the server's data directory, started before the server runs, flushed for three seconds and stopped after it settled", async () => {
    const dataDir = configDir();
    const order: string[] = [];
    const { start, options } = recordingSender(order);
    await serveWithSessionSync({ profile: "shell", dataDir }, async () => { order.push("served"); }, start);
    expect(order).toEqual(["start", "served", "flush:3000", "stop"]);
    expect(options()?.dataDir).toBe(dataDir);
    // The process knows no checkout at start: each recorded turn names its own.
    expect(options()?.projectPaths).toBeUndefined();

    // Both observers feed the status feed the server sends its updates from, on that data directory.
    const handle = createSession({ cwd: configDir(), dataDir, provider: "fake", model: "fake-echo" });
    const ref = { sessionId: handle.summary.id, sessionDir: handle.dir, projectPath: handle.summary.projectPath };
    const heard: string[] = [];
    subscribeSessionSyncStatus((change) => { heard.push(`${change.status.state}:${change.status.reason}`); });
    enqueueOutboxEntry(ref, dataDir);
    options()?.onRecorded?.(ref);
    recordOutboxFailure(handle.dir, "failing", { code: "not-found", message: "The Hub does not know this session.", nextAttemptAt: "2030-01-01T00:20:00.000Z" }, dataDir);
    options()?.onOutcome?.(ref, { kind: "failed", code: "not-found", message: "The Hub does not know this session.", retryable: false });
    expect(heard).toEqual(["pending:undefined", "failing:not-found"]);
  });

  test("shell profile: a server that fails is an exit too, and its failure is still the caller's to see", async () => {
    const order: string[] = [];
    const { start } = recordingSender(order);
    await expect(serveWithSessionSync({ profile: "shell", dataDir: undefined }, async () => { throw new Error("the server failed"); }, start)).rejects.toThrow("the server failed");
    expect(order).toEqual(["start", "flush:3000", "stop"]);
  });

  test("assistant profile: its turns are recorded too, so it gets the shell's sender, flushed and stopped the same way", async () => {
    const dataDir = configDir();
    const order: string[] = [];
    const { start, options } = recordingSender(order);
    await serveWithSessionSync({ profile: "assistant", dataDir }, async () => { order.push("served"); }, start);
    expect(order).toEqual(["start", "served", "flush:3000", "stop"]);
    expect(options()?.dataDir).toBe(dataDir);
  });

  test("editor profile: its turns are not recorded, so no sender is started and the exit waits on nothing", async () => {
    const order: string[] = [];
    const { start } = recordingSender(order);
    await serveWithSessionSync({ profile: "editor", dataDir: configDir() }, async () => { order.push("served"); }, start);
    expect(order).toEqual(["served"]);
  });
});

describe("the profile-dependent options acpCommand hands the server (review r2 F-038, r1 F-097)", () => {
  const ready = { source: "shell-config" } as const;

  test("assistant: a model switch is saved to chat.*, a new session reads chat.* again, and the routing catalogue is offered", () => {
    const dir = configDir({ provider: "ollama", model: "shell-model" });
    const options = acpProfileServeOptions("assistant", ready, {}, { shellConfigDir: dir, assistantDir: dir, configDir: dir });
    options.rememberModel(acpModelChoice("deepseek", "deepseek-chat"));
    const shell = JSON.parse(readFileSync(path.join(dir, "auth.json"), "utf8")) as Record<string, unknown>;
    expect([shell["provider"], shell["model"]]).toEqual(["ollama", "shell-model"]);
    expect(options.newSessionModel?.()).toEqual(acpModelChoice("deepseek", "deepseek-chat"));
    expect(options.routingProviders).toBeFunction();
  });

  test("shell: a model switch is the shell's own selection, no chat model is read, and the routing catalogue is offered", () => {
    const dir = configDir({ provider: "ollama", model: "shell-model" });
    const options = acpProfileServeOptions("shell", ready, {}, { shellConfigDir: dir, assistantDir: dir });
    options.rememberModel(acpModelChoice("deepseek", "deepseek-chat"));
    const shell = JSON.parse(readFileSync(path.join(dir, "auth.json"), "utf8")) as Record<string, unknown>;
    expect([shell["provider"], shell["model"]]).toEqual(["deepseek", "deepseek-chat"]);
    expect(options.newSessionModel).toBeUndefined();
    expect(options.routingProviders).toBeFunction();
  });

  test("editor: no chat model and no routing catalogue", () => {
    const options = acpProfileServeOptions("editor", ready, {}, { shellConfigDir: configDir(), assistantDir: configDir() });
    expect(options.newSessionModel).toBeUndefined();
    expect(options.routingProviders).toBeUndefined();
  });

  test("a fixture run gets no routing catalogue in any profile", () => {
    for (const profile of ["assistant", "shell", "editor"] as const) {
      const options = acpProfileServeOptions(profile, { source: "fixture" }, {}, { shellConfigDir: configDir(), assistantDir: configDir() });
      expect(options.routingProviders).toBeUndefined();
    }
  });

  test("shell and editor: a reasoning level is saved as keryx shell's reasoningEffort, as the terminal's /reasoning saves it", () => {
    for (const profile of ["shell", "editor"] as const) {
      const dir = configDir();
      const options = acpProfileServeOptions(profile, ready, {}, { shellConfigDir: dir, assistantDir: dir });
      const resolved = options.rememberReasoningEffort?.("high");
      expect(loadShellConfig(dir).reasoningEffort).toBe("high");
      // What a session opened afterwards resolves below its own level (no KERYX_REASONING_EFFORT in a test run).
      expect(resolved).toEqual(resolveReasoningEffortFields({ globalEffort: "high" }));
    }
  });

  test("assistant: a reasoning level is not saved; the chat keeps it to the session", () => {
    const dir = configDir();
    expect(acpProfileServeOptions("assistant", ready, {}, { shellConfigDir: dir, assistantDir: dir, configDir: dir }).rememberReasoningEffort).toBeUndefined();
    expect(rememberReasoningEffortFor("assistant", { shellConfigDir: dir })).toBeUndefined();
  });

  test("saving a chat model keeps the other config keys and refuses to throw away an unusable file", () => {
    const dir = configDir();
    const file = path.join(dir, "assistant", "config.json");
    rememberModelFor("assistant", { assistantDir: dir })(acpModelChoice("deepseek", "deepseek-chat"));
    expect(JSON.parse(readFileSync(file, "utf8"))["chat"]).toEqual({ provider: "deepseek", model: "deepseek-chat" });
    writeFileSync(file, "{ not json");
    expect(() => rememberModelFor("assistant", { assistantDir: dir })(acpModelChoice("openai", "gpt-x"))).toThrow();
    expect(readFileSync(file, "utf8")).toBe("{ not json");
  });
});

describe("startAcpDiagnostics", () => {
  test("starting removes an earlier process's journal older than 14 days and keeps a recent one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "acp-diag-"));
    const journals = path.join(dir, "diagnostics");
    mkdirSync(journals);
    const stale = path.join(journals, "acp-0b0d7ec0-1111-4222-8333-444455556666.events.ndjson");
    const recent = path.join(journals, "acp-0b0d7ec0-1111-4222-8333-444455557777.events.ndjson");
    for (const file of [stale, recent]) writeFileSync(file, "{}\n");
    const past = new Date(Date.now() - 15 * 24 * 60 * 60_000);
    utimesSync(stale, past, past);
    const stop = startAcpDiagnostics({ diagnostics: createCallDiagnostics(), configDir: dir, sessionId: "acp-test" });
    try {
      expect(readdirSync(journals).sort()).toEqual([path.basename(recent), "acp-test.events.ndjson"].sort());
    } finally {
      stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a Desktop process journals its turns like keryx shell", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "acp-diag-"));
    const diagnostics = createCallDiagnostics();
    const stop = startAcpDiagnostics({ diagnostics, configDir: dir, sessionId: "acp-test" });
    try {
      const turn = diagnostics.turnBegin("turn-desktop");
      diagnostics.turnPhase(turn, "batch.spawn.wait", { batchId: "r1" });
      diagnostics.turnEnd(turn, "completed");
      const file = diagnostics.journalPath() as string;
      const kinds = readFileSync(file, "utf8").split("\n").filter((line) => line !== "").map((line) => (JSON.parse(line) as { kind: string }).kind);
      expect(kinds).toEqual(["session.start", "turn.begin", "turn.phase", "turn.end"]);
    } finally {
      stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
