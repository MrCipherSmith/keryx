import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addProviderAccount } from "../lib/provider-accounts";
import { loadSessionLimits } from "./model-limits";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("a further account's endpoint override is read from the env the caller passed, not process.env (LOG-R4-W7-F-002)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "keryx-model-limits-accounts-"));
  roots.push(dir);
  const further = addProviderAccount("deepseek", { name: "Second", apiKey: "test-only-second-key" }, dir);
  expect(process.env["KERYX_DEEPSEEK_BASE_URL"]).toBeUndefined();

  const urls: string[] = [];
  const fetchFn = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    return Response.json({ data: [{ id: "deepseek-chat", context_length: 64000 }] });
  }) as unknown as typeof fetch;

  const limits = await loadSessionLimits({
    provider: further,
    model: "deepseek-chat",
    fetch: fetchFn,
    env: { KERYX_DEEPSEEK_BASE_URL: "https://host-override.example/v1" },
    configDir: dir,
  });

  expect(urls.length).toBeGreaterThan(0);
  expect(urls[0]).toStartWith("https://host-override.example/v1");
  expect(limits.contextWindow).toBe(64000);
});
