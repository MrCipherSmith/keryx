// An endpoint the user named is honoured or refused, never passed over: the provider's key and the prompt must not go
// somewhere else than asked. Every request here is answered by an injected fetch or a local server.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadShellConfig } from "../../lib/shell-config";
import { makeProvider } from "./make-provider";
import type { NormalizedEvent, NormalizedRequest, ProviderPort } from "./types";

const KEYS = { OPENAI_API_KEY: "test-key", ANTHROPIC_API_KEY: "test-key", GEMINI_API_KEY: "test-key" };

const request: NormalizedRequest = {
  modelId: "model",
  messages: [{ role: "user", content: "hello" }],
  options: {},
  budget: { maxOutputTokens: 128, timeoutMs: 5_000 },
  tools: [],
  systemInstruction: "",
} as unknown as NormalizedRequest;

async function run(provider: ProviderPort): Promise<NormalizedEvent[]> {
  const events: NormalizedEvent[] = [];
  for await (const event of provider.stream(request, { attemptId: "a", signal: new AbortController().signal })) events.push(event);
  return events;
}

function recording(): { fetch: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const fake = async (url: string | URL | Request) => {
    urls.push(String(url));
    return new Response("{}", { status: 401 });
  };
  return { urls, fetch: fake as unknown as typeof fetch };
}

describe("--base-url with a provider of its own host", () => {
  test.each([
    ["openai", "https://gateway.example/v1/responses"],
    ["anthropic", "https://gateway.example/v1/messages"],
    ["gemini", "https://gateway.example/v1beta/models/model:streamGenerateContent?alt=sse"],
  ])("%s sends its request to the named address", async (name, url) => {
    const { urls, fetch } = recording();
    await run(makeProvider(name, "model", { fetch, env: KEYS, baseUrl: "https://gateway.example" }));
    expect(urls[0]).toBe(url);
    expect(urls.every((each) => each.startsWith("https://gateway.example/"))).toBe(true);
  });

  test("the environment override the model list follows is followed by the requests", async () => {
    const { urls, fetch } = recording();
    await run(makeProvider("openai", "model", { fetch, env: { ...KEYS, KERYX_OPENAI_BASE_URL: "https://gateway.example" } }));
    expect(urls[0]).toBe("https://gateway.example/v1/responses");
  });

  test.each(["openai", "anthropic", "gemini"])("%s refuses a local address in words and contacts nothing", async (name) => {
    let requests = 0;
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => (requests++, new Response("{}")) });
    try {
      const events = await run(makeProvider(name, "model", { fetch: globalThis.fetch, env: KEYS, baseUrl: `http://127.0.0.1:${server.port}` }));
      expect(JSON.stringify(events)).toContain("denied: 127.0.0.1");
      expect(requests).toBe(0);
    } finally {
      await server.stop(true);
    }
  });

  test("openai-codex refuses another endpoint and contacts nothing", async () => {
    const { urls, fetch } = recording();
    const events = await run(makeProvider("openai-codex", "model", { fetch, env: KEYS, baseUrl: "https://gateway.example" }));
    expect(events).toMatchObject([{ kind: "provider_error", error: { retryable: false, message: expect.stringContaining("cannot use another endpoint") } }]);
    expect(urls).toEqual([]);
  });

  test("an address an earlier provider left in the saved config is not read as one for these providers", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "base-url-"));
    try {
      const read = (config: object) => {
        writeFileSync(path.join(dir, "auth.json"), JSON.stringify(config), { mode: 0o600 });
        return loadShellConfig(dir).baseUrl;
      };
      expect(read({ provider: "openai", baseUrl: "http://localhost:11434" })).toBeUndefined();
      expect(read({ provider: "gemini-2", baseUrl: "https://other.example" })).toBeUndefined();
      expect(read({ provider: "openai", baseUrl: "https://gateway.example", baseUrls: { openai: "https://gateway.example" } })).toBe("https://gateway.example");
      expect(read({ provider: "ollama", baseUrl: "http://localhost:11434" })).toBe("http://localhost:11434");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
