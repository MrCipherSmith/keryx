// Flow 542 review round (T14, ARC-W2-F-009): a further account's picker row is
// its type's row under the account id and name, built by the same row builder
// as the first account's, and its endpoint is the one provider construction
// uses (`providerByName`), resolved against the env the caller hands in.
import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { addProviderAccount, renameProviderAccount } from "../lib/provider-accounts";
import { saveProviderBaseUrl } from "../lib/shell-config";
import { connectionProviderByName, providerByName } from "./providers";
import { detectProviders, type DetectedProvider } from "./select";

function tempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "keryx-select-accounts-"));
}

/** No ollama: every probe of it fails. */
const offlineFetch = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

async function rows(dir: string, env: Record<string, string | undefined>): Promise<DetectedProvider[]> {
  return detectProviders({ fetch: offlineFetch, env, configDir: dir, platform: "linux" });
}

function rowOf(detected: readonly DetectedProvider[], name: string): DetectedProvider | undefined {
  return detected.find((row) => row.name === name);
}

describe("providerByName resolves an account's endpoint against the env it is given", () => {
  test("the type's env override from the given env, else the type's default", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", {}, dir);
    expect(providerByName(id, dir, { KERYX_DEEPSEEK_BASE_URL: "https://gw.example/deepseek" })?.baseUrl).toBe("https://gw.example/deepseek");
    expect(providerByName(id, dir, {})?.baseUrl).toBe("https://api.deepseek.com");
  });

  test("the account's saved endpoint wins over any override", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", {}, dir);
    saveProviderBaseUrl(id, "https://saved.example/v1", dir);
    expect(providerByName(id, dir, { KERYX_DEEPSEEK_BASE_URL: "https://gw.example/deepseek" })?.baseUrl).toBe("https://saved.example/v1");
  });
});

describe("connectionProviderByName resolves a further account's endpoint against the env it is given (ARC-R4-W1-F-001)", () => {
  test("the given env decides, not process.env", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", {}, dir);
    expect(connectionProviderByName(id, dir, { KERYX_DEEPSEEK_BASE_URL: "https://gw.example/deepseek" })?.baseUrl).toBe("https://gw.example/deepseek");
    expect(connectionProviderByName(id, dir, {})?.baseUrl).toBe("https://api.deepseek.com");
  });
});

describe("a further account's picker row", () => {
  test("a registry account's row is its type's row under its id and name, at the endpoint construction uses", async () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", { name: "Work" }, dir);
    const env = { KERYX_DEEPSEEK_BASE_URL: "https://gw.example/deepseek" };
    const detected = await rows(dir, env);
    const first = rowOf(detected, "deepseek");
    const account = rowOf(detected, id);
    expect(account).toEqual({ ...first!, name: id, label: "Work" });
    expect(account?.baseUrl).toBe(providerByName(id, dir, env)?.baseUrl);
  });

  test("anthropic, openai-codex and gemini account rows match the first account's row but for name and label", async () => {
    const dir = tempDir();
    const claude = addProviderAccount("anthropic", { name: "Claude Work" }, dir);
    const codex = addProviderAccount("openai-codex", { name: "Team" }, dir);
    const gemini = addProviderAccount("gemini", { name: "Gem", apiKey: "test-only-gemini" }, dir);
    const detected = await rows(dir, { GEMINI_API_KEY: "test-only-first" });

    const firstClaude = rowOf(detected, "anthropic")!;
    expect(rowOf(detected, claude)).toEqual({ ...firstClaude, name: claude, label: "Claude Work" });
    const firstCodex = rowOf(detected, "openai-codex")!;
    expect(rowOf(detected, codex)).toEqual({ ...firstCodex, name: codex, label: "Team" });
    const firstGemini = rowOf(detected, "gemini")!;
    expect(rowOf(detected, gemini)).toEqual({ ...firstGemini, name: gemini, label: "Gem" });
  });

  test("a gemini account with no key of its own is still listed, like every further account (LOG-W2-F-005)", async () => {
    const dir = tempDir();
    const gemini = addProviderAccount("gemini", { name: "Gem" }, dir);
    // With the first account's keys in the env, and with no gemini key at all.
    for (const env of [{ GEMINI_API_KEY: "test-only-first", GOOGLE_API_KEY: "test-only-first" }, {}]) {
      const detected = await rows(dir, env);
      expect(rowOf(detected, gemini)).toEqual({ name: gemini, label: "Gem", models: expect.any(Array) });
      expect(JSON.stringify(rowOf(detected, gemini))).not.toContain("test-only-first");
    }
  });

  test("a renamed first account is listed once, as the built-in row", async () => {
    const dir = tempDir();
    renameProviderAccount("deepseek", "Personal", dir);
    const detected = await rows(dir, {});
    expect(detected.filter((row) => row.name === "deepseek")).toHaveLength(1);
  });
});
