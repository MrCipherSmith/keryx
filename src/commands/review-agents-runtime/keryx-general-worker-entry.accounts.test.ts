// Flow 542: the dedicated review worker hands a further account its OWN
// credential only (`furtherAccountCredential`), never the first account's.
// Temp config dirs only.
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveOAuthGrant } from "../../lib/oauth/grants";
import { addProviderAccount } from "../../lib/provider-accounts";
import { saveApiKey } from "../../lib/shell-config";
import { scopedProviderCredential, scopedProviderCredentials } from "./keryx-general-worker-entry";

test("a further account gets its own key or access token under its type's env key, and nothing when it has none", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-worker-accounts-"));
  saveApiKey("DEEPSEEK_API_KEY", "test-only-first", dir);
  saveApiKey("XAI_API_KEY", "test-only-first-xai", dir);
  const keyed = addProviderAccount("deepseek", { apiKey: "test-only-second" }, dir);
  const keyless = addProviderAccount("deepseek", {}, dir);
  const grok = addProviderAccount("grok", {}, dir);
  saveOAuthGrant(grok, { method: "device-code", access: "test-only-grok-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);

  expect(scopedProviderCredentials("deepseek", dir)).toEqual({ DEEPSEEK_API_KEY: "test-only-first" });
  expect(scopedProviderCredentials(keyed, dir)).toEqual({ DEEPSEEK_API_KEY: "test-only-second" });
  expect(scopedProviderCredentials(keyless, dir)).toEqual({});
  expect(scopedProviderCredentials(grok, dir)).toEqual({ XAI_API_KEY: "test-only-grok-access" });
});

// TST-R2-W1-F-009: native types have no registry entry, so their env key comes from the type.
test("a further anthropic or gemini account gets its own key under its type's native env key", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-worker-native-accounts-"));
  const claude = addProviderAccount("anthropic", { apiKey: "test-only-a2" }, dir);
  const gemini = addProviderAccount("gemini", { apiKey: "test-only-g2" }, dir);
  expect(scopedProviderCredentials(claude, dir)).toEqual({ ANTHROPIC_API_KEY: "test-only-a2" });
  expect(scopedProviderCredentials(gemini, dir)).toEqual({ GEMINI_API_KEY: "test-only-g2" });
});

test("the credential names where it is stored: a key or a grant", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-worker-credential-source-"));
  saveApiKey("DEEPSEEK_API_KEY", "test-only-first", dir);
  const keyed = addProviderAccount("deepseek", { apiKey: "test-only-second" }, dir);
  const grok = addProviderAccount("grok", {}, dir);
  saveOAuthGrant(grok, { method: "device-code", access: "test-only-grok-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
  expect(scopedProviderCredential("deepseek", dir)?.source).toBe("api-key");
  expect(scopedProviderCredential(keyed, dir)?.source).toBe("api-key");
  expect(scopedProviderCredential(grok, dir)?.source).toBe("grant");
});
