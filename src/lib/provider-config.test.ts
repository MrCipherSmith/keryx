import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  isCustomCompatProvider,
  loadCustomCompatProviders,
  llmProvidersConfigPath,
  removeCustomCompatProvider,
  saveCustomCompatProvider,
  type CustomCompatProvider,
} from "./provider-config";

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "keryx-provider-config-"));
}

describe("llm-providers.json custom provider registry", () => {
  test("roundtrip: save then load returns the same provider (trailing slashes trimmed)", () => {
    const dir = tempDir();
    const provider: CustomCompatProvider = {
      name: "internal-qwen",
      label: "Internal Qwen",
      baseUrl: "http://10.110.43.19:8080/v1/",
      apiKey: "sk-test",
      models: ["Qwen/Qwen3.5-122B-A10B-FP8"],
      requiresApiKey: false,
    };
    saveCustomCompatProvider(provider, dir);
    expect(existsSync(llmProvidersConfigPath(dir))).toBe(true);
    const loaded = loadCustomCompatProviders(dir);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({
      name: "internal-qwen",
      baseUrl: "http://10.110.43.19:8080/v1",
      apiKey: "sk-test",
      models: ["Qwen/Qwen3.5-122B-A10B-FP8"],
    });
  });

  // flow 304 review finding #6: llm-providers.json now writes atomically too.
  test("writes atomically: same content and mode as before, and no temp file survives a save or a remove", () => {
    const dir = tempDir();
    saveCustomCompatProvider({ name: "a", baseUrl: "http://localhost:1", models: [] }, dir);
    saveCustomCompatProvider({ name: "b", baseUrl: "http://localhost:2", models: [] }, dir);
    const file = llmProvidersConfigPath(dir);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["llm-providers.json"]);

    removeCustomCompatProvider("a", dir);
    expect(loadCustomCompatProviders(dir).map((p) => p.name)).toEqual(["b"]);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["llm-providers.json"]); // no `*.tmp` sibling left behind
  });

  test("saving a second provider preserves the first (merge)", () => {
    const dir = tempDir();
    saveCustomCompatProvider({ name: "a", baseUrl: "http://localhost:1", models: [] }, dir);
    saveCustomCompatProvider({ name: "b", baseUrl: "http://localhost:2", models: [] }, dir);
    expect(
      loadCustomCompatProviders(dir)
        .map((p) => p.name)
        .sort(),
    ).toEqual(["a", "b"]);
    // An entry saved without the optional fields loads as saved: no defaults are filled in.
    expect(loadCustomCompatProviders(dir)[0]).toEqual({ name: "a", baseUrl: "http://localhost:1", models: [] });
  });

  test("absent file loads as an empty list (never throws)", () => {
    expect(loadCustomCompatProviders(tempDir())).toEqual([]);
  });

  // flow 304 (AC5): the `/connect` Disconnect button + `keryx providers remove`.
  test("removeCustomCompatProvider on an unknown name is a no-op, not an error", () => {
    const dir = tempDir();
    saveCustomCompatProvider({ name: "a", baseUrl: "http://localhost:1", models: [] }, dir);
    removeCustomCompatProvider("never-existed", dir);
    expect(loadCustomCompatProviders(dir).map((p) => p.name)).toEqual(["a"]);
  });

  test("removeCustomCompatProvider against an absent file never throws", () => {
    expect(() => removeCustomCompatProvider("a", tempDir())).not.toThrow();
  });

  test("malformed entries (missing baseUrl) are dropped", () => {
    const dir = tempDir();
    writeFileSync(
      llmProvidersConfigPath(dir),
      JSON.stringify({ schemaVersion: 1, providers: { broken: { name: "broken", models: [] } } }),
    );
    expect(loadCustomCompatProviders(dir)).toEqual([]);
  });

  test("maxOutputTokens: a non-positive-integer entry is dropped (whole provider invalid)", () => {
    for (const bad of [0, -1, 1.5, "8192"]) {
      const dir = tempDir();
      writeFileSync(
        llmProvidersConfigPath(dir),
        JSON.stringify({
          schemaVersion: 1,
          providers: { bad: { name: "bad", baseUrl: "http://localhost:1", models: [], maxOutputTokens: bad } },
        }),
      );
      expect(loadCustomCompatProviders(dir)).toEqual([]);
    }
  });

  // flow 268 T10 / AC4: `reasoning` config, validated on load.
  describe("reasoning config validation (flow 268 T10)", () => {
    test("a full valid reasoning config round-trips", () => {
      const dir = tempDir();
      const provider: CustomCompatProvider = {
        name: "minimax",
        baseUrl: "http://localhost:1",
        models: [],
        reasoning: { format: "inline-tags", requestParams: { reasoning_split: true }, replay: "minimax" },
      };
      saveCustomCompatProvider(provider, dir);
      const loaded = loadCustomCompatProviders(dir);
      expect(loaded).toHaveLength(1);
      expect(loaded[0]?.reasoning).toEqual({
        format: "inline-tags",
        requestParams: { reasoning_split: true },
        replay: "minimax",
      });
    });

    test("each of the three formats round-trips on its own", () => {
      for (const format of ["field", "inline-tags", "split"] as const) {
        const dir = tempDir();
        saveCustomCompatProvider(
          { name: "p", baseUrl: "http://localhost:1", models: [], reasoning: { format } },
          dir,
        );
        expect(loadCustomCompatProviders(dir)[0]?.reasoning).toEqual({ format });
      }
    });

    test.each<[string, unknown]>([
      ["an unknown format value", { format: "bogus" }],
      ["an unknown replay value", { replay: "bogus" }],
      ...["nope", 1, true, ["a"], null].map((bad): [string, unknown] => [
        `requestParams ${JSON.stringify(bad)}`,
        { requestParams: bad },
      ]),
      ["a string reasoning value", "field"],
      ["an array reasoning value", ["field"]],
    ])("%s drops the whole provider entry", (_name, reasoning) => {
      const dir = tempDir();
      writeFileSync(
        llmProvidersConfigPath(dir),
        JSON.stringify({
          schemaVersion: 1,
          providers: { bad: { name: "bad", baseUrl: "http://localhost:1", models: [], reasoning } },
        }),
      );
      expect(loadCustomCompatProviders(dir)).toEqual([]);
    });
  });

  // flow 268 (AC1)
  test("round-trips temperature/maxOutputTokens/timeoutMs", () => {
    const dir = tempDir();
    const provider: CustomCompatProvider = {
      name: "internal-qwen",
      baseUrl: "http://10.110.43.19:8080",
      models: ["Qwen/Qwen3.5-122B-A10B-FP8"],
      temperature: 0.2,
      maxOutputTokens: 4096,
      timeoutMs: 180_000,
    };
    saveCustomCompatProvider(provider, dir);
    const loaded = loadCustomCompatProviders(dir);
    expect(loaded).toHaveLength(1);
    expect(loaded[0]).toMatchObject({ temperature: 0.2, maxOutputTokens: 4096, timeoutMs: 180_000 });
  });

  // A 0/negative output-token cap or timeout is not a real setting (it would request a budget of zero
  // output tokens, or abort every stream instantly) — unlike temperature, where 0 is a meaningful value.
  test.each<[string, unknown, boolean]>([
    ["temperature", "hot", false],
    ["maxOutputTokens", Number.NaN, false],
    ["timeoutMs", Number.POSITIVE_INFINITY, false],
    ["maxOutputTokens", 0, false],
    ["maxOutputTokens", -1, false],
    ["timeoutMs", 0, false],
    ["timeoutMs", -60_000, false],
    ["temperature", 0, true],
  ])("isCustomCompatProvider with %s = %p answers %p, without throwing", (field, value, expected) => {
    expect(isCustomCompatProvider({ name: "a", baseUrl: "http://localhost:1", models: [], [field]: value })).toBe(expected);
  });

  test("a hand-edited file with a bad model-param value drops that entry, never throws", () => {
    const dir = tempDir();
    writeFileSync(
      llmProvidersConfigPath(dir),
      JSON.stringify({
        schemaVersion: 1,
        providers: {
          broken: { name: "broken", baseUrl: "http://localhost:1", models: [], temperature: "hot" },
          ok: { name: "ok", baseUrl: "http://localhost:2", models: [] },
        },
      }),
    );
    expect(loadCustomCompatProviders(dir).map((p) => p.name)).toEqual(["ok"]);
  });
});
