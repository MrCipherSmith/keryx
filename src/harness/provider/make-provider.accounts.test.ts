// Flow 542 T6: a provider built for an account id uses that account's own
// credential — never the first account's — and an account with none fails
// closed to the offline FakeProvider. Temp config dirs and a fake fetch only.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveOAuthGrant } from "../../lib/oauth/grants";
import { addProviderAccount } from "../../lib/provider-accounts";
import { saveCustomCompatProvider } from "../../lib/provider-config";
import { envWithSavedApiKeys, loadShellConfig, saveApiKey, saveProviderBaseUrl } from "../../lib/shell-config";
import { AnthropicProvider } from "./anthropic/anthropic-provider";
import { chatStream, collect, historyOf, loopRequest, scriptedEndpoint } from "./compat/replay-loop.test-support";
import { FakeProvider } from "./fake-provider";
import { GeminiProvider } from "./gemini/gemini-provider";
import { makeProvider, providerDescriptorId } from "./make-provider";
import type { NormalizedRequest, ProviderPort } from "./types";

const FIRST_KEY = "first-account-key";
const SECOND_KEY = "second-account-key";
const SAVED_ENDPOINT = "https://gateway.example.test";
const EXPLICIT_ENDPOINT = "https://explicit.example.test";
const textStream = readFileSync(path.join(import.meta.dir, "openai/fixtures/text-stream.SYNTHETIC.sse"), "utf8");

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function configDir(): string {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-make-provider-accounts-"));
  roots.push(root);
  return root;
}

interface Captured {
  url: string;
  headers: Headers;
}
/** Records every request's url and headers; answers with `respond` (a refusal by default). */
function capturingFetch(respond: () => Response = () => new Response("{}", { status: 401 })): {
  fetch: typeof fetch;
  calls: Captured[];
} {
  const calls: Captured[] = [];
  const fn = async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers) });
    return respond();
  };
  return { fetch: Object.assign(fn, { preconnect: (_input: string | URL) => {} }) as typeof fetch, calls };
}

function request(providerId: string, modelId: string): NormalizedRequest {
  return {
    providerId,
    modelId,
    systemInstruction: "fixture",
    messages: [{ role: "user", content: "hello" }],
    budget: { maxOutputTokens: 32, runReservation: 32 },
    stream: true,
    requestId: "accounts-1",
    parentRunId: "accounts-1",
  };
}
async function drain(provider: ProviderPort, req: NormalizedRequest): Promise<void> {
  for await (const _event of provider.stream(req, { attemptId: "accounts-1" })) {
    // drained only for the request it sends
  }
}
async function headersSentBy(name: string, model: string, dir: string, env: Record<string, string | undefined>): Promise<Headers> {
  const capture = capturingFetch();
  const provider = makeProvider(name, model, { fetch: capture.fetch, configDir: dir, env });
  await drain(provider, request(name, model));
  expect(capture.calls).toHaveLength(1);
  return capture.calls[0]!.headers;
}

describe("makeProvider — API-key accounts", () => {
  test("two deepseek accounts each send their own key, and the second key never reaches apiKeys or the env", async () => {
    const dir = configDir();
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, dir);
    const second = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    const env = envWithSavedApiKeys({}, dir);

    expect((await headersSentBy("deepseek", "deepseek-chat", dir, env)).get("authorization")).toBe(`Bearer ${FIRST_KEY}`);
    expect((await headersSentBy(second, "deepseek-chat", dir, env)).get("authorization")).toBe(`Bearer ${SECOND_KEY}`);

    expect(Object.values(loadShellConfig(dir).apiKeys ?? {})).not.toContain(SECOND_KEY);
    expect(Object.values(env)).not.toContain(SECOND_KEY);
    expect(Object.values(process.env)).not.toContain(SECOND_KEY);
  });

  // Flow 563: replay is matched on the provider type, so one account's reasoning goes back through another of the same type.
  test("a replay item from a further account names the provider type, not the account", async () => {
    const dir = configDir();
    const second = addProviderAccount("openrouter", { apiKey: SECOND_KEY }, dir);
    expect(second).not.toBe("openrouter");
    const endpoint = scriptedEndpoint([chatStream([{ reasoning_details: [{ type: "reasoning.text", text: "Think.", index: 0 }] }, { content: "Done." }])]);
    const provider = makeProvider(second, "openai/gpt-oss-20b", { fetch: endpoint.fetch, configDir: dir, env: {} });
    const [assistant] = historyOf(await collect(provider, loopRequest(second, "openai/gpt-oss-20b", [{ role: "user", content: "hi" }])));
    expect(assistant?.reasoning?.replay?.map((item) => item.producer)).toEqual([{ provider: "openrouter", model: "openai/gpt-oss-20b" }]);
  });

  // LOG-R3-W9-F-001: a further account used to read the type's endpoint override from
  // ambient process.env while the first account read it from the env it was given.
  test("both accounts of a type read the type's endpoint override from the env the construction was given", async () => {
    const dir = configDir();
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, dir);
    const second = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    expect(process.env.KERYX_DEEPSEEK_BASE_URL).toBeUndefined();
    const env = { ...envWithSavedApiKeys({}, dir), KERYX_DEEPSEEK_BASE_URL: "https://override.example.test" };
    for (const name of ["deepseek", second]) {
      const capture = capturingFetch();
      const provider = makeProvider(name, "deepseek-chat", { fetch: capture.fetch, configDir: dir, env });
      await drain(provider, request(name, "deepseek-chat"));
      expect(capture.calls).toHaveLength(1);
      expect(capture.calls[0]!.url.startsWith("https://override.example.test")).toBe(true);
    }
  });

  test("a second account without a key is the offline FakeProvider, never the first account's key", async () => {
    const dir = configDir();
    const second = addProviderAccount("deepseek", {}, dir);
    const capture = capturingFetch();
    const provider = makeProvider(second, "deepseek-chat", { fetch: capture.fetch, configDir: dir, env: { DEEPSEEK_API_KEY: FIRST_KEY } });
    expect(provider).toBeInstanceOf(FakeProvider);
    expect(provider.describe().descriptor.providerId).toBe("fake-provider");
    expect(capture.calls).toEqual([]);
  });

  test("a further gemini account with no key of its own is offline, never built from GEMINI_API_KEY or the GOOGLE_API_KEY fallback", () => {
    const dir = configDir();
    const second = addProviderAccount("gemini", {}, dir);
    for (const env of [{ GOOGLE_API_KEY: FIRST_KEY }, { GEMINI_API_KEY: FIRST_KEY, GOOGLE_API_KEY: FIRST_KEY }]) {
      const capture = capturingFetch();
      const provider = makeProvider(second, "gemini-2.5-flash", { fetch: capture.fetch, configDir: dir, env });
      expect(provider).toBeInstanceOf(FakeProvider);
      expect(capture.calls).toEqual([]);
    }
  });

  test("a further gemini account with its own key sends that key, not GOOGLE_API_KEY", async () => {
    const dir = configDir();
    const second = addProviderAccount("gemini", { apiKey: SECOND_KEY }, dir);
    const capture = capturingFetch();
    const provider = makeProvider(second, "gemini-2.5-flash", { fetch: capture.fetch, configDir: dir, env: { GOOGLE_API_KEY: FIRST_KEY } });
    expect(provider).toBeInstanceOf(GeminiProvider);
    await drain(provider, request(second, "gemini-2.5-flash"));
    expect(capture.calls).toHaveLength(1);
    expect(capture.calls[0]!.headers.get("x-goog-api-key")).toBe(SECOND_KEY);
  });

  test("an anthropic second account uses its own key", async () => {
    const dir = configDir();
    const second = addProviderAccount("anthropic", { apiKey: SECOND_KEY }, dir);
    const capture = capturingFetch();
    const provider = makeProvider(second, "claude-x", { fetch: capture.fetch, configDir: dir, env: { ANTHROPIC_API_KEY: FIRST_KEY } });
    expect(provider).toBeInstanceOf(AnthropicProvider);
    await drain(provider, request(second, "claude-x"));
    expect(capture.calls).toHaveLength(1);
    expect(capture.calls[0]!.headers.get("x-api-key")).toBe(SECOND_KEY);
  });

  test("a github-copilot second account sends its own grant with Copilot's request headers", async () => {
    const dir = configDir();
    const second = addProviderAccount("github-copilot", {}, dir);
    saveOAuthGrant(second, { method: "device-code", access: "copilot-second-access", obtainedAt: new Date().toISOString() }, dir);
    const headers = await headersSentBy(second, "gpt-4o", dir, { GITHUB_COPILOT_TOKEN: "copilot-first-access" });
    expect(headers.get("authorization")).toBe("Bearer copilot-second-access");
    expect(headers.get("copilot-integration-id")).toBe("vscode-chat");
  });

  test("a child scope granted the type's key gets the account's own key; a scope without it stays offline", async () => {
    const dir = configDir();
    const second = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    const granted = capturingFetch();
    await drain(
      makeProvider(second, "deepseek-chat", { fetch: granted.fetch, configDir: dir, credentials: { DEEPSEEK_API_KEY: FIRST_KEY } }),
      request(second, "deepseek-chat"),
    );
    expect(granted.calls[0]?.headers.get("authorization")).toBe(`Bearer ${SECOND_KEY}`);

    const ungranted = makeProvider(second, "deepseek-chat", { fetch: capturingFetch().fetch, configDir: dir, credentials: {} });
    expect(ungranted).toBeInstanceOf(FakeProvider);
  });

  // review-security-code w3 F-001: callers that pass no baseUrl (review agents, the
  // external worker, routed unattended runs) must still reach the account's endpoint.
  test("a further account built without a baseUrl goes to the endpoint saved for it, with its own key", async () => {
    const dir = configDir();
    const second = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    saveProviderBaseUrl(second, SAVED_ENDPOINT, dir);
    const capture = capturingFetch();
    await drain(
      makeProvider(second, "deepseek-chat", { fetch: capture.fetch, configDir: dir, credentials: { DEEPSEEK_API_KEY: FIRST_KEY } }),
      request(second, "deepseek-chat"),
    );
    expect(capture.calls).toHaveLength(1);
    expect(capture.calls[0]!.url.startsWith(`${SAVED_ENDPOINT}/`)).toBe(true);
    expect(capture.calls[0]!.headers.get("authorization")).toBe(`Bearer ${SECOND_KEY}`);
  });

  test("an explicit baseUrl still wins over the endpoint saved for the account", async () => {
    const dir = configDir();
    const second = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    saveProviderBaseUrl(second, SAVED_ENDPOINT, dir);
    const capture = capturingFetch();
    await drain(
      makeProvider(second, "deepseek-chat", { fetch: capture.fetch, configDir: dir, env: {}, baseUrl: EXPLICIT_ENDPOINT }),
      request(second, "deepseek-chat"),
    );
    expect(capture.calls[0]!.url.startsWith(`${EXPLICIT_ENDPOINT}/`)).toBe(true);
  });

  // TST-R2-W2-F-005: the first account keeps the type's own endpoint resolution (AC11), env override included.
  test("the first account built without a baseUrl takes the type's env endpoint override, not the registry default", async () => {
    const dir = configDir();
    const capture = capturingFetch();
    await drain(
      makeProvider("deepseek", "deepseek-chat", {
        fetch: capture.fetch,
        configDir: dir,
        env: { DEEPSEEK_API_KEY: FIRST_KEY, KERYX_DEEPSEEK_BASE_URL: "https://proxy.example.test" },
      }),
      request("deepseek", "deepseek-chat"),
    );
    expect(capture.calls).toHaveLength(1);
    expect(capture.calls[0]!.url.startsWith("https://proxy.example.test/")).toBe(true);
  });
});

describe("makeProvider — ChatGPT subscription accounts", () => {
  test("two openai-codex accounts with separate grants each send their own token and ChatGPT account id", async () => {
    const dir = configDir();
    const expires = Date.now() + 3_600_000;
    saveOAuthGrant("openai-codex", { method: "device-code", access: "codex-first-access", accountId: "account-first", expires, obtainedAt: new Date().toISOString() }, dir);
    const second = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(second, { method: "device-code", access: "codex-second-access", accountId: "account-second", expires, obtainedAt: new Date().toISOString() }, dir);

    const sent: Record<string, Headers> = {};
    for (const id of ["openai-codex", second]) {
      const capture = capturingFetch(() => new Response(textStream));
      await drain(makeProvider(id, "gpt-5.4", { fetch: capture.fetch, configDir: dir, env: {} }), request(id, "gpt-5.4"));
      expect(capture.calls).toHaveLength(1);
      sent[id] = capture.calls[0]!.headers;
    }
    expect(sent["openai-codex"]?.get("authorization")).toBe("Bearer codex-first-access");
    expect(sent["openai-codex"]?.get("chatgpt-account-id")).toBe("account-first");
    expect(sent[second]?.get("authorization")).toBe("Bearer codex-second-access");
    expect(sent[second]?.get("chatgpt-account-id")).toBe("account-second");
  });
});

describe("the shell's provider factory", () => {
  // `realMakeProvider` reads the user config dir, `process.env` and `globalThis.fetch`;
  // all three are pointed at fixtures for each test and restored after it.
  async function withShellFixture(
    exported: Record<string, string>,
    body: (dir: string, factory: typeof import("../../commands/shell").realMakeProvider) => Promise<void>,
  ): Promise<void> {
    const keys = ["XDG_DATA_HOME", ...Object.keys(exported)];
    const saved = new Map(keys.map((key) => [key, process.env[key]]));
    const savedFetch = globalThis.fetch;
    const home = configDir();
    try {
      process.env.XDG_DATA_HOME = home;
      for (const [key, value] of Object.entries(exported)) process.env[key] = value;
      const { realMakeProvider } = await import("../../commands/shell");
      await body(path.join(home, "keryx"), realMakeProvider);
    } finally {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      globalThis.fetch = savedFetch;
    }
  }

  // End to end through the shell factory: the account's credential is resolved by
  // `accountCredentialEnv` inside `makeProvider`; the shell keeps no copy of that rule.
  test("end to end, a second grok account is built with its own grant even when the first account's key is exported", async () => {
    const capture = capturingFetch();
    await withShellFixture({ XAI_API_KEY: "grok-first-exported" }, async (dir, realMakeProvider) => {
      globalThis.fetch = capture.fetch;
      const second = addProviderAccount("grok", {}, dir);
      saveOAuthGrant(second, { method: "device-code", access: "grok-second-access", obtainedAt: new Date().toISOString() }, dir);
      await drain(realMakeProvider(() => {})(second, "grok-4"), request(second, "grok-4"));
      const unsigned = addProviderAccount("grok", {}, dir);
      expect(realMakeProvider(() => {})(unsigned, "grok-4")).toBeInstanceOf(FakeProvider);
    });
    expect(capture.calls).toHaveLength(1);
    expect(capture.calls[0]?.headers.get("authorization")).toBe("Bearer grok-second-access");
  });

  test("the first grok account still gets its saved grant when no key is exported", async () => {
    const capture = capturingFetch();
    await withShellFixture({}, async (dir, realMakeProvider) => {
      const savedKey = process.env.XAI_API_KEY;
      delete process.env.XAI_API_KEY;
      try {
        globalThis.fetch = capture.fetch;
        saveOAuthGrant("grok", { method: "device-code", access: "grok-first-access", obtainedAt: new Date().toISOString() }, dir);
        await drain(realMakeProvider(() => {})("grok", "grok-4"), request("grok", "grok-4"));
      } finally {
        if (savedKey !== undefined) process.env.XAI_API_KEY = savedKey;
      }
    });
    expect(capture.calls[0]?.headers.get("authorization")).toBe("Bearer grok-first-access");
  });

  test("a key saved in keryx is used when none is exported, and stays out of process.env", async () => {
    const capture = capturingFetch();
    await withShellFixture({ DEEPSEEK_API_KEY: "" }, async (dir, realMakeProvider) => {
      globalThis.fetch = capture.fetch;
      saveApiKey("DEEPSEEK_API_KEY", "saved-key", dir);
      await drain(realMakeProvider(() => {})("deepseek", "deepseek-flash"), request("deepseek", "deepseek-flash"));
      expect(process.env.DEEPSEEK_API_KEY).toBe("");
    });
    expect(capture.calls[0]?.headers.get("authorization")).toBe("Bearer saved-key");
  });

  // review-testing-practices w2 F-003: the note names the account that lacks a
  // credential, and the first account's exported key does not silence it.
  test("a key-less second anthropic account is named in the missing-credential note though ANTHROPIC_API_KEY is exported", async () => {
    await withShellFixture({ ANTHROPIC_API_KEY: FIRST_KEY }, async (dir, realMakeProvider) => {
      const second = addProviderAccount("anthropic", {}, dir);
      const written: string[] = [];
      expect(realMakeProvider((s) => written.push(s))(second, "claude-x")).toBeInstanceOf(FakeProvider);
      expect(written.join("")).toContain(`the ${second} provider needs a credential`);

      const firstNotes: string[] = [];
      realMakeProvider((s) => firstNotes.push(s))("anthropic", "claude-x");
      expect(firstNotes).toEqual([]);
    });
  });

  test("a key-less second openrouter account is named in the missing-credential note though OPENROUTER_API_KEY is exported", async () => {
    await withShellFixture({ OPENROUTER_API_KEY: FIRST_KEY }, async (dir, realMakeProvider) => {
      const second = addProviderAccount("openrouter", {}, dir);
      const written: string[] = [];
      expect(realMakeProvider((s) => written.push(s))(second, "openrouter/auto")).toBeInstanceOf(FakeProvider);
      expect(written.join("")).toContain(`the ${second} provider needs a credential`);
    });
  });

  test("a second anthropic account with its own key gets no missing-credential note", async () => {
    await withShellFixture({}, async (dir, realMakeProvider) => {
      const second = addProviderAccount("anthropic", { apiKey: SECOND_KEY }, dir);
      const written: string[] = [];
      expect(realMakeProvider((s) => written.push(s))(second, "claude-x")).toBeInstanceOf(AnthropicProvider);
      expect(written).toEqual([]);
    });
  });
});

describe("providerDescriptorId", () => {
  test("maps an account id through its type", () => {
    const dir = configDir();
    const codex = addProviderAccount("openai-codex", {}, dir);
    const deepseek = addProviderAccount("deepseek", {}, dir);
    const anthropic = addProviderAccount("anthropic", {}, dir);
    expect(providerDescriptorId(codex, dir)).toBe("openai-codex");
    expect(providerDescriptorId(anthropic, dir)).toBe("anthropic");
    expect(providerDescriptorId(deepseek, dir)).toBe("ollama");
    expect(providerDescriptorId("openai-codex", dir)).toBe("openai-codex");
  });

  test("a name no adapter serves has no descriptor id, so an identity check against the fake provider fails", () => {
    const dir = configDir();
    expect(providerDescriptorId("deepseek-7", dir)).toBeUndefined();
    expect(providerDescriptorId("fake", dir)).toBeUndefined();
  });

  test("ollama and a gemini account resolve to their native adapter ids", () => {
    const dir = configDir();
    const gemini = addProviderAccount("gemini", {}, dir);
    expect(providerDescriptorId("ollama", dir)).toBe("ollama");
    expect(providerDescriptorId(gemini, dir)).toBe("gemini");
  });

  // TST-R2-W5-F-002: a custom provider is looked up in the caller's config dir, not the default one.
  test("a custom provider defined only in the given config dir is served by the ollama identity", () => {
    const dir = configDir();
    saveCustomCompatProvider({ name: "my-gateway", baseUrl: "http://127.0.0.1:9000", models: [] }, dir);
    expect(providerDescriptorId("my-gateway", dir)).toBe("ollama");
    expect(providerDescriptorId("my-gateway", configDir())).toBeUndefined();
  });
});
