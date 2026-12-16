// Flow 542 (review-testing-practices w2 F-003, mutant sm03): a further ChatGPT
// subscription account that is not signed in is told to sign in as itself, not as
// the first account. Temp config dir; the fetch stub fails any request it gets.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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
