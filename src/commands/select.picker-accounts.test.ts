// Flow 542 fix round 5 (lane D1): pickProviderModel's account paths — the type-based
// key gate for anthropic and gemini accounts (TST-R4-W5-F-001, LOG-R4-W8-F-001), the
// per-account ChatGPT login and the account-named error. Temp config dirs, injected fetch.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadOAuthGrant, saveOAuthGrant } from "../lib/oauth/grants";
import { addProviderAccount } from "../lib/provider-accounts";
import { pickProviderModel } from "./select";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function dirOf(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-picker-accounts-"));
  roots.push(dir);
  return dir;
}

/** An io whose input is `answers` then EOF (EOF takes the first listed row). */
function io(answers: string[] = []) {
  const output: string[] = [];
  return {
    output,
    write: (text: string) => {
      output.push(text);
    },
    lines: (async function* () {
      for (const answer of answers) yield answer;
    })(),
  };
}

const offlineFetch = (async () => {
  throw new Error("offline");
}) as unknown as typeof fetch;

function jwt(accountId: string): string {
  return `h.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } })).toString("base64url")}.s`;
}

/** The provider names the menu listed, in order (the provider menu comes first). */
function listed(output: string[]): string[] {
  const names: string[] = [];
  for (const line of output.join("").split("\n")) {
    if (line.startsWith("Fetching models")) break;
    const name = /^ {2}\d+\. (.+)$/.exec(line)?.[1];
    if (name !== undefined) names.push(name);
  }
  return names;
}

describe("a further anthropic account is offered only with its own key (TST-R4-W5-F-001)", () => {
  test("the first account's exported key never makes a key-less anthropic-2 selectable", async () => {
    const dir = dirOf();
    const keyless = addProviderAccount("anthropic", {}, dir);
    const keyed = addProviderAccount("anthropic", { apiKey: "test-only-claude-own" }, dir);
    const shell = io();
    await pickProviderModel(
      shell,
      [{ name: "anthropic", models: ["m"] }, { name: keyless, models: ["m"] }, { name: keyed, models: ["m"] }],
      { fetch: offlineFetch, env: { ANTHROPIC_API_KEY: "test-only-claude-first" }, configDir: dir },
    );
    expect(listed(shell.output)).toEqual(["anthropic", keyed]);
  });
});

describe("a further gemini account is offered only with its own key (LOG-R4-W8-F-001)", () => {
  test("a key-less gemini-2 is dropped, one with its own key is kept, the first account is untouched", async () => {
    const dir = dirOf();
    const keyless = addProviderAccount("gemini", {}, dir);
    const keyed = addProviderAccount("gemini", { apiKey: "test-only-gemini-own" }, dir);
    const shell = io();
    await pickProviderModel(
      shell,
      [{ name: "gemini", models: ["m"] }, { name: keyless, models: ["m"] }, { name: keyed, models: ["m"] }],
      { fetch: offlineFetch, env: { GEMINI_API_KEY: "test-only-gemini-first", GOOGLE_API_KEY: "test-only-google" }, configDir: dir },
    );
    expect(listed(shell.output)).toEqual(["gemini", keyed]);
  });

  test("with only key-less further gemini accounts nothing usable is left", async () => {
    const dir = dirOf();
    const keyless = addProviderAccount("gemini", {}, dir);
    await expect(
      pickProviderModel(io(), [{ name: keyless, models: ["m"] }], { fetch: offlineFetch, env: { GEMINI_API_KEY: "test-only-first" }, configDir: dir }),
    ).rejects.toThrow("No usable providers");
  });
});

describe("a further ChatGPT account logs in and fails under its own id (TST-R4-W5-F-001)", () => {
  test("choosing openai-codex-2 with no grant runs the device login for it, not for the first account", async () => {
    const dir = dirOf();
    const second = addProviderAccount("openai-codex", {}, dir);
    const access = jwt("account-second");
    const fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "device", user_code: "CODE-2", interval: 1 });
      if (url.endsWith("/deviceauth/token")) return Response.json({ authorization_code: "code", code_verifier: "verifier" });
      if (url.endsWith("/oauth/token")) return Response.json({ access_token: access, expires_in: 3600 });
      if (url === "https://registry.npmjs.org/@openai%2Fcodex/latest") return Response.json({ name: "@openai/codex", version: "0.159.2" });
      return Response.json({ models: [{ slug: "second-model", visibility: "list" }] });
    }) as typeof globalThis.fetch;
    const result = await pickProviderModel(io(["1", "1"]), [{ name: second, models: ["curated"] }], {
      fetch,
      env: {},
      configDir: dir,
      openVerificationUrl: () => {},
    });
    expect(result).toEqual({ provider: second, model: "second-model" });
    expect(loadOAuthGrant(second, dir)?.access).toBe(access);
    expect(loadOAuthGrant("openai-codex", dir)).toBeUndefined();
  });

  test("when its models are unavailable the error names the account, not the first one", async () => {
    const dir = dirOf();
    const second = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(
      second,
      { method: "device-code", access: jwt("account-second"), refresh: "refresh-test", expires: Date.now() + 3_600_000, accountId: "account-second", obtainedAt: new Date().toISOString() },
      dir,
    );
    const fetch = (async (input: RequestInfo | URL) => {
      if (String(input) === "https://registry.npmjs.org/@openai%2Fcodex/latest") return Response.json({ name: "@openai/codex", version: "0.159.2" });
      return Response.json({ models: [] });
    }) as typeof globalThis.fetch;
    const error = await pickProviderModel(io(["1"]), [{ name: second, models: ["curated"] }], { fetch, env: {}, configDir: dir }).catch((e: unknown) => e);
    expect((error as Error).message).toContain(`keryx auth login ${second}`);
  });
});
