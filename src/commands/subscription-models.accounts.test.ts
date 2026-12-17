// Flow 542 (review-testing-practices w2 F-003, mutant sm03): a further ChatGPT
// subscription account that is not signed in is told to sign in as itself, not as
// the first account. Temp config dir; the fetch stub fails any request it gets.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveOAuthGrant } from "../lib/oauth/grants";
import { addProviderAccount } from "../lib/provider-accounts";
import { fetchOpenAiCodexCatalog } from "./subscription-models";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a second openai-codex account without a grant is told to run keryx auth login for that account", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-subscription-models-accounts-"));
  roots.push(dir);
  const second = addProviderAccount("openai-codex", {}, dir);
  const requests: string[] = [];
  const refuse = Object.assign(
    async (url: RequestInfo | URL) => {
      requests.push(String(url));
      return new Response("{}", { status: 500 });
    },
    { preconnect: () => {} },
  ) as unknown as typeof fetch;

  const catalog = await fetchOpenAiCodexCatalog(refuse, { account: second, configDir: dir, timeoutMs: 1_000 });

  expect(catalog.models).toEqual([]);
  expect(catalog.failure?.kind).toBe("rejected");
  const detail = catalog.failure !== undefined && "detail" in catalog.failure ? catalog.failure.detail : undefined;
  expect(detail).toContain(`keryx auth login ${second}\``);
  expect(requests).toEqual([]);
});

test("the first account is one request whether it is named or left out (ARC-R3-W6-F-001)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-subscription-models-first-"));
  roots.push(dir);
  const payload = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account-first" } })).toString("base64url");
  saveOAuthGrant("openai-codex", { method: "device-code", access: `header.${payload}.signature`, refresh: "refresh-test", expires: Date.now() + 3_600_000, obtainedAt: new Date().toISOString() }, dir);
  const accountIds: string[] = [];
  const live = Object.assign(
    async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url).includes("registry.npmjs.org")) return Response.json({ name: "@openai/codex", version: "0.159.2" });
      accountIds.push(new Headers(init?.headers).get("ChatGPT-Account-ID") ?? "");
      await new Promise((resolve) => setTimeout(resolve, 20));
      return Response.json({ models: [{ slug: "gpt-live", visibility: "list" }] });
    },
    { preconnect: () => {} },
  ) as unknown as typeof fetch;

  const [implicit, named] = await Promise.all([
    fetchOpenAiCodexCatalog(live, { configDir: dir, timeoutMs: 1_000 }),
    fetchOpenAiCodexCatalog(live, { account: "openai-codex", configDir: dir, timeoutMs: 1_000 }),
  ]);

  expect(implicit.models).toEqual(["gpt-live"]);
  expect(named.models).toEqual(["gpt-live"]);
  // Overlapping requests for the same account are shared: one /models call, with the first account's grant.
  expect(accountIds).toEqual(["account-first"]);
});
