// Flow 542: the review-agents host's provider preflight judges the credential the worker will be
// handed (`scopedProviderCredential`), and checks a grant's lifetime only when the credential is one.
// Temp config dirs only.
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveOAuthGrant } from "../../lib/oauth/grants";
import { addProviderAccount } from "../../lib/provider-accounts";
import { saveApiKey } from "../../lib/shell-config";
import { preflightExternalProvider } from "./host";

const HOUR = 3_600_000;

function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-host-accounts-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function saveGrant(id: string, dir: string, expires: number): void {
  saveOAuthGrant(id, { method: "device-code", access: "test-only-grant-access", expires, obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
}

test("a further account with its own key passes though its grant has expired", () => withDir(async (dir) => {
  const grok = addProviderAccount("grok", { apiKey: "test-only-own-key" }, dir);
  saveGrant(grok, dir, Date.now() - HOUR);
  const evidence = await preflightExternalProvider({ provider: grok, model: "grok-model", configDir: dir }, HOUR);
  expect(evidence).toMatchObject({ provider: grok, model: "grok-model", hostPreparedCredential: true });
}));

test("a further account signed in with a grant is refused when the grant cannot cover the run", () => withDir(async (dir) => {
  const grok = addProviderAccount("grok", {}, dir);
  saveGrant(grok, dir, Date.now() - HOUR);
  await expect(preflightExternalProvider({ provider: grok, model: "grok-model", configDir: dir }, HOUR)).rejects.toThrow("cannot cover the coordinator lifetime");
}));

test("a further account with neither key nor grant is refused, though the first account has a key", () => withDir(async (dir) => {
  saveApiKey("DEEPSEEK_API_KEY", "test-only-first", dir);
  const keyless = addProviderAccount("deepseek", {}, dir);
  await expect(preflightExternalProvider({ provider: keyless, model: "deepseek-chat", configDir: dir }, HOUR)).rejects.toThrow("no selected durable credential");
}));

test("the first account's saved key passes with no grant check", () => withDir(async (dir) => {
  saveApiKey("XAI_API_KEY", "test-only-first-xai", dir);
  saveGrant("grok", dir, Date.now() - HOUR);
  await expect(preflightExternalProvider({ provider: "grok", model: "grok-model", configDir: dir }, HOUR)).resolves.toMatchObject({ provider: "grok" });
}));
