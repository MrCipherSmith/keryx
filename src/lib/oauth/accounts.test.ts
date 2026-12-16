// Flow 542 T6: OAuth grants per account. Every account keeps, refreshes and logs
// in its own grant; a refresh never reads or rewrites a sibling's grant, never
// shares a lock or an in-flight refresh with it, and a Copilot account's GitHub
// token only ever goes to GitHub. Temp config dirs and a fake fetch only.
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mergeLiveCodexModels } from "../../commands/live-codex-models";
import { fetchOpenAiCodexCatalog } from "../../commands/subscription-models";
import { addProviderAccount } from "../provider-accounts";
import { loadShellConfig } from "../shell-config";
import { COPILOT_TOKEN_URL } from "./copilot";
import type { OAuthFetch } from "./device-code";
import { envWithOAuthAccess, loadOAuthGrant, saveOAuthGrant, type OAuthGrant } from "./grants";
import { loginDeviceCode, logoutProvider, refreshProviderGrant, refreshSavedGrants } from "./login";
import { refreshOpenAiCodexGrant } from "./openai-subscription";

const NOW = Date.parse("2026-12-16T08:00:00Z");
const OPENAI_TOKEN_URL = "https://auth.openai.com/oauth/token";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function configDir(): string {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-oauth-accounts-"));
  roots.push(root);
  return root;
}
function expiredGrant(access: string, refresh: string, extra: Partial<OAuthGrant> = {}): OAuthGrant {
  return { method: "device-code", access, refresh, expires: NOW - 1000, obtainedAt: new Date(NOW - 3_600_000).toISOString(), ...extra };
}
function jwt(accountId: string): string {
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: accountId }, exp: Math.floor(NOW / 1000) + 3600 };
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}
interface Seen {
  url: string;
  authorization: string | null;
  body: string;
}
function recordingFetch(answer: (url: string, body: string) => Response | Promise<Response>): { fetch: OAuthFetch; seen: Seen[] } {
  const seen: Seen[] = [];
  return {
    seen,
    fetch: async (input, init) => {
      const url = String(input);
      const body = typeof init?.body === "string" ? init.body : init?.body instanceof URLSearchParams ? init.body.toString() : "";
      seen.push({ url, authorization: new Headers(init?.headers).get("authorization"), body });
      return answer(url, body);
    },
  };
}

describe("ChatGPT subscription refresh per account", () => {
  test("refreshing openai-codex-2 reads and writes only its own grant, under its own lock", async () => {
    const dir = configDir();
    const first = expiredGrant("first-access", "first-refresh", { accountId: "account-first" });
    saveOAuthGrant("openai-codex", first, dir);
    const second = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(second, expiredGrant("second-access", "second-refresh", { accountId: "account-second" }), dir);
    const locks: { own: boolean; first: boolean }[] = [];
    const { fetch, seen } = recordingFetch(() => {
      locks.push({
        own: existsSync(path.join(dir, `.openai-codex-refresh.${second}.lock`)),
        first: existsSync(path.join(dir, ".openai-codex-refresh.lock")),
      });
      return Response.json({ access_token: jwt("account-second"), refresh_token: "second-rotated", expires_in: 3600 });
    });

    const refreshed = await refreshOpenAiCodexGrant({ account: second, fetch, now: () => NOW, configDir: dir });

    expect(seen.map((row) => row.url)).toEqual([OPENAI_TOKEN_URL]);
    expect(seen[0]?.body).toContain("second-refresh");
    expect(seen[0]?.body).not.toContain("first-refresh");
    expect(locks).toEqual([{ own: true, first: false }]);
    expect(refreshed.refresh).toBe("second-rotated");
    expect(loadOAuthGrant(second, dir)).toMatchObject({ refresh: "second-rotated", accountId: "account-second" });
    expect(loadShellConfig(dir).oauthGrants?.["openai-codex"]).toEqual(first);
  });

  test("two accounts refreshing at once both complete, each with its own rotated token", async () => {
    const dir = configDir();
    saveOAuthGrant("openai-codex", expiredGrant("first-access", "first-refresh", { accountId: "account-first" }), dir);
    const second = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(second, expiredGrant("second-access", "second-refresh", { accountId: "account-second" }), dir);
    // Neither token endpoint answers until both refreshes are in flight: one
    // shared lock or one shared in-flight refresh would never get there.
    let release: () => void = () => {};
    const bothInFlight = new Promise<void>((resolve) => { release = resolve; });
    let arrived = 0;
    const { fetch } = recordingFetch(async (_url, body) => {
      arrived += 1;
      if (arrived === 2) release();
      await bothInFlight;
      const account = body.includes("second-refresh") ? "second" : "first";
      return Response.json({ access_token: jwt(`account-${account}`), refresh_token: `${account}-rotated`, expires_in: 3600 });
    });

    const [a, b] = await Promise.all([
      refreshOpenAiCodexGrant({ fetch, now: () => NOW, configDir: dir }),
      refreshOpenAiCodexGrant({ account: second, fetch, now: () => NOW, configDir: dir }),
    ]);

    expect(a.refresh).toBe("first-rotated");
    expect(b.refresh).toBe("second-rotated");
    expect(loadOAuthGrant("openai-codex", dir)?.refresh).toBe("first-rotated");
    expect(loadOAuthGrant(second, dir)?.refresh).toBe("second-rotated");
  });

  test("a failed refresh of a second account names that account's login command", async () => {
    const dir = configDir();
    const second = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(second, expiredGrant("second-access", "second-refresh"), dir);
    const { fetch } = recordingFetch(() => Response.json({ error: "invalid_grant" }, { status: 400 }));
    await expect(refreshOpenAiCodexGrant({ account: second, fetch, now: () => NOW, configDir: dir })).rejects.toThrow(
      `keryx auth login ${second}`,
    );
  });
});

describe("grants per account", () => {
  test("a codex account's grant is enriched from its JWT and never falls back to the legacy openai grant", () => {
    const dir = configDir();
    saveOAuthGrant("openai", expiredGrant("legacy-access", "legacy-refresh"), dir);
    const second = addProviderAccount("openai-codex", {}, dir);
    expect(loadOAuthGrant(second, dir)).toBeUndefined();
    saveOAuthGrant(second, { method: "device-code", access: jwt("account-second"), obtainedAt: new Date(NOW).toISOString() }, dir);
    expect(loadOAuthGrant(second, dir)?.accountId).toBe("account-second");
    expect(loadOAuthGrant("openai-codex", dir)?.access).toBe("legacy-access");
  });

  test("only the first account's grant is copied into the env", () => {
    const dir = configDir();
    const second = addProviderAccount("grok", {}, dir);
    saveOAuthGrant(second, expiredGrant("grok-second-access", "grok-second-refresh"), dir);
    expect(envWithOAuthAccess({}, dir).XAI_API_KEY).toBeUndefined();
    saveOAuthGrant("grok", expiredGrant("grok-first-access", "grok-first-refresh"), dir);
    expect(envWithOAuthAccess({}, dir).XAI_API_KEY).toBe("grok-first-access");
  });

  test("logging out one account deletes that account's grant only", () => {
    const dir = configDir();
    saveOAuthGrant("openai-codex", expiredGrant("first-access", "first-refresh"), dir);
    const second = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(second, expiredGrant("second-access", "second-refresh"), dir);
    logoutProvider(second, dir);
    expect(loadOAuthGrant(second, dir)).toBeUndefined();
    expect(loadOAuthGrant("openai-codex", dir)?.access).toBe("first-access");
  });
});

describe("GitHub Copilot refresh per account", () => {
  test("refreshing github-copilot-2 posts only to GitHub and saves its plan endpoint under github-copilot-2", async () => {
    const dir = configDir();
    const first = expiredGrant("copilot-first-access", "ghu_first");
    saveOAuthGrant("github-copilot", first, dir);
    const second = addProviderAccount("github-copilot", {}, dir);
    saveOAuthGrant(second, expiredGrant("copilot-second-access", "ghu_second"), dir);
    const { fetch, seen } = recordingFetch(() =>
      Response.json({ token: "copilot-second-rotated", refresh_in: 1500, endpoints: { api: "https://api.business.githubcopilot.com" } }),
    );

    const next = await refreshProviderGrant(second, { fetch, now: () => NOW }, dir);

    expect(seen.map((row) => row.url)).toEqual([COPILOT_TOKEN_URL]);
    expect(seen[0]?.authorization).toBe("token ghu_second");
    expect(seen.some((row) => row.url.includes("x.ai"))).toBe(false);
    expect(next?.access).toBe("copilot-second-rotated");
    expect(loadOAuthGrant(second, dir)?.access).toBe("copilot-second-rotated");
    expect(loadShellConfig(dir).oauthGrants?.["github-copilot"]).toEqual(first);
    expect(loadShellConfig(dir).baseUrls?.[second]).toBe("https://api.business.githubcopilot.com");
    expect(loadShellConfig(dir).baseUrls?.["github-copilot"]).toBeUndefined();
  });

  test("a stale grant of a type with no defined token refresh is refused, never sent to xAI", async () => {
    const dir = configDir();
    saveOAuthGrant("deepseek", expiredGrant("deepseek-access", "deepseek-refresh"), dir);
    const { fetch, seen } = recordingFetch(() => Response.json({ access_token: "never" }));
    await expect(refreshProviderGrant("deepseek", { fetch, now: () => NOW }, dir)).rejects.toThrow("deepseek");
    expect(seen).toEqual([]);
  });
});

describe("refreshSavedGrants over accounts", () => {
  function tokenEndpoints(): { fetch: OAuthFetch; seen: Seen[] } {
    return recordingFetch((url, body) => {
      if (url === COPILOT_TOKEN_URL) return Response.json({ token: "copilot-rotated", refresh_in: 1500 });
      if (url === OPENAI_TOKEN_URL) return Response.json({ access_token: jwt("account-second"), refresh_token: "codex-rotated", expires_in: 3600 });
      if (url.includes("x.ai") && body.includes("grok-second-refresh")) {
        return Response.json({ access_token: "grok-rotated", refresh_token: "grok-next", expires_in: 3600 });
      }
      return Response.json({ error: "unexpected" }, { status: 500 });
    });
  }

  test("the default run also refreshes every stored account whose type is session-refreshed", async () => {
    const dir = configDir();
    const grok = addProviderAccount("grok", {}, dir);
    const copilot = addProviderAccount("github-copilot", {}, dir);
    const codex = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(grok, expiredGrant("grok-second-access", "grok-second-refresh"), dir);
    saveOAuthGrant(copilot, expiredGrant("copilot-second-access", "ghu_second"), dir);
    saveOAuthGrant(codex, expiredGrant("codex-second-access", "codex-second-refresh", { accountId: "account-second" }), dir);
    const { fetch } = tokenEndpoints();

    expect(await refreshSavedGrants({ fetch, now: () => NOW }, dir)).toEqual([]);

    expect(loadOAuthGrant(grok, dir)?.access).toBe("grok-rotated");
    expect(loadOAuthGrant(copilot, dir)?.access).toBe("copilot-rotated");
    expect(loadOAuthGrant(codex, dir)?.refresh).toBe("codex-rotated");
  });

  test("a run named for one account refreshes that account alone", async () => {
    const dir = configDir();
    saveOAuthGrant("github-copilot", expiredGrant("copilot-first-access", "ghu_first"), dir);
    const copilot = addProviderAccount("github-copilot", {}, dir);
    saveOAuthGrant(copilot, expiredGrant("copilot-second-access", "ghu_second"), dir);
    const { fetch, seen } = tokenEndpoints();

    expect(await refreshSavedGrants({ fetch, now: () => NOW }, dir, [copilot])).toEqual([]);

    expect(seen.map((row) => row.authorization)).toEqual(["token ghu_second"]);
    expect(loadOAuthGrant("github-copilot", dir)?.access).toBe("copilot-first-access");
  });
});

describe("subscription catalogue per account", () => {
  test("concurrent catalogue fetches of two accounts are not shared, each authorized by its own grant", async () => {
    const dir = configDir();
    const expires = Date.now() + 3_600_000;
    saveOAuthGrant("openai-codex", { method: "device-code", access: "codex-first-access", accountId: "account-first", expires, obtainedAt: new Date().toISOString() }, dir);
    const second = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(second, { method: "device-code", access: "codex-second-access", accountId: "account-second", expires, obtainedAt: new Date().toISOString() }, dir);
    const modelCalls: { authorization: string | null; account: string | null }[] = [];
    const fetchFn = Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith("https://registry.npmjs.org/")) return Response.json({ name: "@openai/codex", version: "0.99.0" });
        const headers = new Headers(init?.headers);
        modelCalls.push({ authorization: headers.get("authorization"), account: headers.get("chatgpt-account-id") });
        return Response.json({ models: [{ slug: "gpt-live", visibility: "list" }] });
      },
      { preconnect: (_input: string | URL) => {} },
    ) as typeof fetch;

    const [first, other] = await Promise.all([
      fetchOpenAiCodexCatalog(fetchFn, { configDir: dir }),
      fetchOpenAiCodexCatalog(fetchFn, { configDir: dir, account: second }),
    ]);

    expect(first.models).toEqual(["gpt-live"]);
    expect(other.models).toEqual(["gpt-live"]);
    expect(modelCalls).toHaveLength(2);
    expect(modelCalls).toContainEqual({ authorization: "Bearer codex-first-access", account: "account-first" });
    expect(modelCalls).toContainEqual({ authorization: "Bearer codex-second-access", account: "account-second" });
  });

  test("the live codex list fills every openai-codex-type row and no other", () => {
    const dir = configDir();
    const second = addProviderAccount("openai-codex", {}, dir);
    const deepseek = addProviderAccount("deepseek", {}, dir);
    const merged = mergeLiveCodexModels(
      [{ name: "openai-codex", models: ["old"] }, { name: second, models: ["old"] }, { name: deepseek, models: ["deepseek-chat"] }],
      ["gpt-live"],
      undefined,
      dir,
    );
    expect(merged.map((row) => row.models)).toEqual([["gpt-live"], ["gpt-live"], ["deepseek-chat"]]);
  });
});

describe("device login per account", () => {
  test("a device login for openai-codex-2 saves under that id and leaves the first account alone", async () => {
    const dir = configDir();
    const second = addProviderAccount("openai-codex", {}, dir);
    const access = jwt("account-second");
    const { fetch } = recordingFetch((url) => {
      if (url.endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "device", user_code: "CODE", interval: 1 });
      if (url.endsWith("/deviceauth/token")) return Response.json({ authorization_code: "code", code_verifier: "verifier" });
      if (url.endsWith("/oauth/token")) return Response.json({ access_token: access, expires_in: 3600 });
      return Response.json({ error: "unexpected" }, { status: 500 });
    });

    const result = await loginDeviceCode({ provider: second, fetch, dir, sleep: async () => {}, onChallenge: () => {} });

    expect(result).toEqual({ ok: true, provider: second });
    expect(loadOAuthGrant(second, dir)).toMatchObject({ access, accountId: "account-second" });
    expect(Object.keys(loadShellConfig(dir).oauthGrants ?? {})).toEqual([second]);
  });

  test("a device login for github-copilot-2 saves its plan endpoint under github-copilot-2", async () => {
    const dir = configDir();
    const second = addProviderAccount("github-copilot", {}, dir);
    const { fetch } = recordingFetch((url) => {
      if (url.includes("/login/device/code")) {
        return Response.json({ device_code: "dev", user_code: "WXYZ-9", verification_uri: "https://github.com/login/device", interval: 1, expires_in: 60 });
      }
      if (url.includes("/login/oauth/access_token")) return Response.json({ access_token: "ghu_second" });
      if (url === COPILOT_TOKEN_URL) {
        return Response.json({ token: "copilot-second", refresh_in: 1500, endpoints: { api: "https://api.individual.githubcopilot.com" } });
      }
      return Response.json({ error: "unexpected" }, { status: 500 });
    });

    const result = await loginDeviceCode({ provider: second, fetch, dir, sleep: async () => {}, onChallenge: () => {} });

    expect(result).toEqual({ ok: true, provider: second });
    expect(loadOAuthGrant(second, dir)?.refresh).toBe("ghu_second");
    expect(loadShellConfig(dir).baseUrls?.[second]).toBe("https://api.individual.githubcopilot.com");
    expect(loadShellConfig(dir).baseUrls?.["github-copilot"]).toBeUndefined();
    expect(loadOAuthGrant("github-copilot", dir)).toBeUndefined();
  });
});
