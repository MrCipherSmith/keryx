import { describe, expect, test } from "bun:test";
import { OllamaProvider } from "./ollama-provider";
import { isOllamaCloudModel, loadedOllamaWindow, OllamaServedWindow } from "./ollama-window";

const BASE = "http://localhost:11434";

/** An Ollama server: `/api/generate` loads the model with `windows[0]`, and every call is recorded. */
function server(options: { loaded?: number; loadsWith?: number } = {}) {
  const calls: string[] = [];
  const state = { window: options.loaded };
  const fetchFn = (async (url: string, init?: RequestInit) => {
    calls.push(url.slice(BASE.length));
    if (url.endsWith("/api/generate")) {
      expect(JSON.parse(String(init?.body))).toEqual({ model: "qwen3:1.7b", stream: false });
      state.window = options.loadsWith;
      return Response.json({ done: true, done_reason: "load" });
    }
    const models = state.window === undefined ? [] : [{ name: "qwen3:1.7b", model: "qwen3:1.7b", context_length: state.window }];
    return Response.json({ models });
  }) as unknown as typeof fetch;
  return { calls, state, window: new OllamaServedWindow(fetchFn, BASE) };
}

describe("loadedOllamaWindow", () => {
  const body = { models: [{ name: "llama3.1:latest", model: "llama3.1:latest", context_length: 8192 }, { name: "a:1b", context_length: 0 }] };
  test("finds the model with or without its default tag", () => {
    expect(loadedOllamaWindow(body, "llama3.1")).toBe(8192);
    expect(loadedOllamaWindow(body, "llama3.1:latest")).toBe(8192);
  });
  test("is undefined for another tag, a zero window and an unexpected body", () => {
    expect(loadedOllamaWindow(body, "llama3.1:70b")).toBeUndefined();
    expect(loadedOllamaWindow(body, "a:1b")).toBeUndefined();
    for (const other of [null, undefined, [], {}, { models: "x" }, { models: [null] }]) expect(loadedOllamaWindow(other, "a")).toBeUndefined();
  });
});

describe("OllamaServedWindow", () => {
  test("a loaded model is only looked up", async () => {
    const { calls, window } = server({ loaded: 4096 });
    expect(window.current("qwen3:1.7b")).toBeUndefined();
    await window.refresh("qwen3:1.7b", { onLoad: () => expect.unreachable() });
    expect(window.current("qwen3:1.7b")).toBe(4096);
    expect(calls).toEqual(["/api/ps"]);
  });

  test("a model that is not loaded is loaded first, and the host hears about it", async () => {
    const { calls, window } = server({ loadsWith: 32768 });
    let told = 0;
    await window.refresh("qwen3:1.7b", { onLoad: () => (told += 1) });
    expect(window.current("qwen3:1.7b")).toBe(32768);
    expect(told).toBe(1);
    expect(calls).toEqual(["/api/ps", "/api/generate", "/api/ps"]);
  });

  test("a restarted server replaces the figure, and one that stopped answering clears it", async () => {
    const { state, window } = server({ loaded: 4096 });
    await window.refresh("qwen3:1.7b");
    state.window = 32768;
    await window.refresh("qwen3:1.7b");
    expect(window.current("qwen3:1.7b")).toBe(32768);
    state.window = undefined;
    await window.refresh("qwen3:1.7b");
    expect(window.current("qwen3:1.7b")).toBeUndefined();
  });

  test("a server that refuses or has no /api/ps is not asked to load anything", async () => {
    for (const answer of [() => Promise.reject(new Error("refused")), async () => new Response("no", { status: 404 }), async () => new Response("<html>")]) {
      const calls: string[] = [];
      const window = new OllamaServedWindow(((url: string) => (calls.push(url), answer())) as unknown as typeof fetch, BASE);
      await window.refresh("qwen3:1.7b");
      expect(window.current("qwen3:1.7b")).toBeUndefined();
      expect(calls).toHaveLength(1);
    }
  });

  test("an aborted turn stops the wait for the load", async () => {
    const controller = new AbortController();
    const fetchFn = ((url: string, init: RequestInit) =>
      url.endsWith("/api/ps")
        ? Promise.resolve(Response.json({ models: [] }))
        : new Promise((_, reject) => init.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as unknown as typeof fetch;
    const window = new OllamaServedWindow(fetchFn, BASE);
    const waiting = window.refresh("qwen3:1.7b", { signal: controller.signal, onLoad: () => setTimeout(() => controller.abort(), 1) });
    await waiting;
    expect(window.current("qwen3:1.7b")).toBeUndefined();
  });

  test("a cloud model is never looked up", async () => {
    const { calls, window } = server({ loaded: 4096 });
    expect(isOllamaCloudModel("gpt-oss:120b-cloud")).toBe(true);
    expect(isOllamaCloudModel("glm-5:cloud")).toBe(true);
    expect(isOllamaCloudModel("cloud-model:7b")).toBe(false);
    await window.refresh("gpt-oss:120b-cloud");
    expect(calls).toEqual([]);
  });
});

describe("OllamaProvider.servedWindow", () => {
  const fetchFn = (() => expect.unreachable()) as unknown as typeof fetch;
  test("is there only for a host the adapter may reach", () => {
    const has = (grant: ConstructorParameters<typeof OllamaProvider>[0]["grant"]) =>
      new OllamaProvider({ fetch: fetchFn, ...(grant === undefined ? {} : { grant }) }).servedWindow !== undefined;
    expect(has({ network: true, allowLoopback: true })).toBe(true);
    expect(has({ network: true })).toBe(false);
    expect(has(undefined)).toBe(false);
    expect(has({ network: true, allowLoopback: true, baseUrl: "http://192.168.1.10:11434" })).toBe(false);
  });
});
