// Flow 542 T6: a provider built for an account id uses that account's own
// credential — never the first account's — and an account with none fails
// closed to the offline FakeProvider. Temp config dirs and a fake fetch only.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveOAuthGrant } from "../../lib/oauth/grants";
import { addProviderAccount } from "../../lib/provider-accounts";
import { envWithSavedApiKeys, loadShellConfig, saveApiKey } from "../../lib/shell-config";
import { AnthropicProvider } from "./anthropic/anthropic-provider";
import { FakeProvider } from "./fake-provider";
import { makeProvider, providerDescriptorId } from "./make-provider";
import type { NormalizedRequest, ProviderPort } from "./types";

const FIRST_KEY = "first-account-key";
const SECOND_KEY = "second-account-key";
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

  test("a second account without a key is the offline FakeProvider, never the first account's key", async () => {
    const dir = configDir();
    const second = addProviderAccount("deepseek", {}, dir);
    const capture = capturingFetch();
    const provider = makeProvider(second, "deepseek-chat", { fetch: capture.fetch, configDir: dir, env: { DEEPSEEK_API_KEY: FIRST_KEY } });
    expect(provider).toBeInstanceOf(FakeProvider);
    expect(provider.describe().descriptor.providerId).toBe("fake-provider");
    expect(capture.calls).toEqual([]);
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
  // all three are pointed at fixtures for this test and restored after it.
  test("a second grok account gets its own grant even when the first account's key is exported", async () => {
    const saved = { xdg: process.env.XDG_DATA_HOME, xai: process.env.XAI_API_KEY, fetch: globalThis.fetch };
    const home = configDir();
    const dir = path.join(home, "keryx");
    const capture = capturingFetch();
    try {
      process.env.XDG_DATA_HOME = home;
      process.env.XAI_API_KEY = "grok-first-exported";
      globalThis.fetch = capture.fetch;
      const second = addProviderAccount("grok", {}, dir);
      saveOAuthGrant(second, { method: "device-code", access: "grok-second-access", obtainedAt: new Date().toISOString() }, dir);
      const { realMakeProvider } = await import("../../commands/shell");
      await drain(realMakeProvider(() => {})(second, "grok-4"), request(second, "grok-4"));
      const unsigned = addProviderAccount("grok", {}, dir);
      expect(realMakeProvider(() => {})(unsigned, "grok-4")).toBeInstanceOf(FakeProvider);
    } finally {
      for (const [key, value] of [["XDG_DATA_HOME", saved.xdg], ["XAI_API_KEY", saved.xai]] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      globalThis.fetch = saved.fetch;
    }
    expect(capture.calls).toHaveLength(1);
    expect(capture.calls[0]?.headers.get("authorization")).toBe("Bearer grok-second-access");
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

  test("a name that is neither a provider nor an account is the fake provider", () => {
    const dir = configDir();
    expect(providerDescriptorId("deepseek-7", dir)).toBe("fake-provider");
    expect(providerDescriptorId("fake", dir)).toBe("fake-provider");
  });
});
