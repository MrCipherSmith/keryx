import { describe, expect, test } from "bun:test";
import type { ProviderCatalog, ProviderCatalogEntry } from "../harness/provider-catalog";
import { hubRestoreModelCheck, ModelAvailabilityUnknownError, recordedModelInCatalog } from "./hub-restore-model";

const entry = (name: string, status: ProviderCatalogEntry["status"], models: string[], fallbackModels: string[] = []): ProviderCatalogEntry =>
  ({ name, status, models, fallbackModels, fetchedAt: "2026-12-09T00:00:00.000Z" });
const catalogOf = (...entries: ProviderCatalogEntry[]): ProviderCatalog =>
  ({ fetchedAt: "2026-12-09T00:00:00.000Z", providers: Object.fromEntries(entries.map((e) => [e.name, e])) });
const pair = (provider: string, model: string) => ({ provider, model });

describe("recordedModelInCatalog: false only when the catalog says so for certain", () => {
  test("a live list that holds the model: true; one that does not: false; a provider that needs a key and has none: false", () => {
    const catalog = catalogOf(entry("openrouter", "ok", ["a/model-1"]));
    expect(recordedModelInCatalog(catalog, pair("openrouter", "a/model-1"))).toBe(true);
    expect(recordedModelInCatalog(catalog, pair("openrouter", "a/model-2"))).toBe(false);
    expect(recordedModelInCatalog(catalog, pair("deepseek", "deepseek-chat"))).toBe(false);
  });

  test("cannot tell, so the model is kept: an unreachable, timed-out or unsupported list, a failed login, an empty live list, a probed server that is down", () => {
    const catalog = catalogOf(
      entry("zai", "unreachable", [], ["glm-5"]),
      entry("groq", "timeout", []),
      entry("cerebras", "not-supported", [], ["llama-4"]),
      entry("anthropic", "auth-failed", []),
      entry("moonshot", "ok", []),
    );
    for (const recorded of [pair("zai", "glm-4"), pair("groq", "x"), pair("cerebras", "y"), pair("anthropic", "claude-sonnet-5"), pair("moonshot", "kimi"), pair("ollama", "llama3:8b")]) {
      expect(() => recordedModelInCatalog(catalog, recorded)).toThrow(ModelAvailabilityUnknownError);
    }
  });
});

describe("hubRestoreModelCheck: bounded, and stopped by the caller", () => {
  test("a catalog that does not arrive in time, or a stop, is cannot tell", async () => {
    const never = () => new Promise<ProviderCatalog>(() => {});
    await expect(hubRestoreModelCheck({ loadCatalog: never, timeoutMs: 5 })(pair("zai", "glm-5"))).rejects.toThrow(ModelAvailabilityUnknownError);
    const stop = new AbortController();
    const pending = hubRestoreModelCheck({ loadCatalog: never, timeoutMs: 60_000, signal: stop.signal })(pair("zai", "glm-5"));
    stop.abort();
    await expect(pending).rejects.toThrow("stopped");
  });

  test("a catalog that arrives answers from it", async () => {
    const check = hubRestoreModelCheck({ loadCatalog: async () => catalogOf(entry("zai", "ok", ["glm-5"])), timeoutMs: 1_000 });
    expect(await check(pair("zai", "glm-5"))).toBe(true);
    expect(await check(pair("zai", "glm-9"))).toBe(false);
  });
});
