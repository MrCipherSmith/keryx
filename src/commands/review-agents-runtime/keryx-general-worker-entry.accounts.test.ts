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
import { scopedProviderCredentials } from "./keryx-general-worker-entry";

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
