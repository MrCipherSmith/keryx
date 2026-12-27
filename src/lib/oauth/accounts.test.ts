// Flow 542 T6: OAuth grants per account. Every account keeps, refreshes and logs
// in its own grant; a refresh never reads or rewrites a sibling's grant, never
// shares a lock or an in-flight refresh with it, and a Copilot account's GitHub
// token only ever goes to GitHub. Temp config dirs and a fake fetch only.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mergeLiveCodexModels } from "../../commands/live-codex-models";
import { fetchOpenAiCodexCatalog } from "../../commands/subscription-models";
import { accountCredentialEnv, addProviderAccount, ownAccountCredential, removeProviderAccount } from "../provider-accounts";
import { loadShellConfig } from "../shell-config";
import { COPILOT_TOKEN_URL } from "./copilot";
import type { OAuthFetch } from "./device-code";
import { envWithOAuthAccess, loadOAuthGrant, saveOAuthGrant, saveOAuthGrantIf, type OAuthGrant } from "./grants";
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
/** A promise the test opens by hand, to hold a fake endpoint's answer mid-flight. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open: () => void = () => {};
  const wait = new Promise<void>((resolve) => { open = resolve; });
  return { wait, open };
}
/** `reached` resolves when the fake endpoint calls `seen`: the request is in flight. */
function arrival(): { seen: () => void; reached: Promise<void> } {
  let seen: () => void = () => {};
  const reached = new Promise<void>((resolve) => { seen = resolve; });
  return { seen, reached };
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

  test("a second account with no grant is told to sign in as itself", async () => {
    const dir = configDir();
    const second = addProviderAccount("openai-codex", {}, dir);
    const { fetch, seen } = recordingFetch(() => Response.json({ error: "unexpected" }, { status: 500 }));
    await expect(refreshOpenAiCodexGrant({ account: second, fetch, now: () => NOW, configDir: dir })).rejects.toThrow(
      `not signed in. Run \`keryx auth login ${second}\``,
    );
    expect(seen).toEqual([]);
  });

  test("the first account refreshes under the historical lock name an older keryx also takes", async () => {
    const dir = configDir();
    saveOAuthGrant("openai-codex", expiredGrant("first-access", "first-refresh", { accountId: "account-first" }), dir);
    const locks: boolean[] = [];
    const { fetch } = recordingFetch(() => {
      locks.push(existsSync(path.join(dir, ".openai-codex-refresh.lock")));
      return Response.json({ access_token: jwt("account-first"), refresh_token: "first-rotated", expires_in: 3600 });
    });

    await refreshOpenAiCodexGrant({ fetch, now: () => NOW, configDir: dir });

    expect(locks).toEqual([true]);
    expect(existsSync(path.join(dir, ".openai-codex-refresh.openai-codex.lock"))).toBe(false);
  });

  test("an account id that is not a provider id is refused before any request or lock file", async () => {
    const dir = configDir();
    // A hand-edited auth.json can hold any key; the id must still never name a path.
    saveOAuthGrant("../escape", expiredGrant("escape-access", "escape-refresh"), dir);
    const { fetch, seen } = recordingFetch(() => Response.json({ access_token: "never", expires_in: 3600 }));

    await expect(refreshOpenAiCodexGrant({ account: "../escape", fetch, now: () => NOW, configDir: dir })).rejects.toThrow(
      "invalid account id",
    );
    expect(seen).toEqual([]);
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

  test("logging out a second ChatGPT account keeps the first account's grant under the legacy openai key", () => {
    const dir = configDir();
    saveOAuthGrant("openai", expiredGrant("legacy-access", "legacy-refresh"), dir);
    const second = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(second, expiredGrant("second-access", "second-refresh"), dir);
    logoutProvider(second, dir);
    expect(loadOAuthGrant(second, dir)).toBeUndefined();
    expect(loadOAuthGrant("openai-codex", dir)?.access).toBe("legacy-access");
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

  test("a second ChatGPT account's grant with no expiry is refreshed once, with its own refresh token", async () => {
    const dir = configDir();
    const codex = addProviderAccount("openai-codex", {}, dir);
    // Not a JWT, so no expiry can be read from it: only a forced refresh learns one.
    saveOAuthGrant(codex, { method: "device-code", access: "opaque-second-access", refresh: "codex-second-refresh", obtainedAt: new Date(NOW).toISOString() }, dir);
    const { fetch, seen } = tokenEndpoints();

    expect(await refreshSavedGrants({ fetch, now: () => NOW }, dir, [codex])).toEqual([]);

    expect(seen.filter((row) => row.url === OPENAI_TOKEN_URL).map((row) => row.body.includes("codex-second-refresh"))).toEqual([true]);
    expect(loadOAuthGrant(codex, dir)?.refresh).toBe("codex-rotated");
  });
});

describe("an account removed while its token refresh is in flight", () => {
  test("a Copilot refresh writes neither the grant nor the plan endpoint back", async () => {
    const dir = configDir();
    const second = addProviderAccount("github-copilot", {}, dir);
    saveOAuthGrant(second, expiredGrant("copilot-old", "ghu_second"), dir);
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async (url) => {
      if (url !== COPILOT_TOKEN_URL) return Response.json({ error: "unexpected" }, { status: 500 });
      inFlight.seen();
      await held.wait;
      return Response.json({ token: "copilot-rotated", refresh_in: 1500, endpoints: { api: "https://api.business.githubcopilot.com" } });
    });

    const pending = refreshProviderGrant(second, { fetch, now: () => NOW }, dir);
    await inFlight.reached;
    removeProviderAccount(second, dir);
    held.open();

    expect(await pending).toBeUndefined();
    const config = loadShellConfig(dir);
    expect(config.oauthGrants?.[second]).toBeUndefined();
    expect(config.baseUrls?.[second]).toBeUndefined();
  });

  test("a grok refresh does not write the grant back", async () => {
    const dir = configDir();
    const second = addProviderAccount("grok", {}, dir);
    saveOAuthGrant(second, expiredGrant("grok-old", "grok-second-refresh"), dir);
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async () => {
      inFlight.seen();
      await held.wait;
      return Response.json({ access_token: "grok-rotated", refresh_token: "grok-next", expires_in: 3600 });
    });

    const pending = refreshProviderGrant(second, { fetch, now: () => NOW }, dir);
    await inFlight.reached;
    removeProviderAccount(second, dir);
    held.open();

    expect(await pending).toBeUndefined();
    expect(loadShellConfig(dir).oauthGrants?.[second]).toBeUndefined();
  });

  test("a refresh whose grant was replaced meanwhile by a fresh login adopts it and writes nothing", async () => {
    const dir = configDir();
    saveOAuthGrant("grok", expiredGrant("grok-old", "grok-old-refresh"), dir);
    const newer = expiredGrant("grok-newer", "grok-newer-refresh", { expires: NOW + 3_600_000 });
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async () => {
      inFlight.seen();
      await held.wait;
      return Response.json({ access_token: "grok-rotated", refresh_token: "grok-next", expires_in: 3600 });
    });

    const pending = refreshProviderGrant("grok", { fetch, now: () => NOW }, dir);
    await inFlight.reached;
    saveOAuthGrant("grok", newer, dir);
    held.open();

    expect(await pending).toEqual(newer);
    expect(loadShellConfig(dir).oauthGrants?.grok).toEqual(newer);
  });

  test("a refresh whose grant was replaced meanwhile by one that is itself expired reports the change", async () => {
    const dir = configDir();
    saveOAuthGrant("grok", expiredGrant("grok-old", "grok-old-refresh"), dir);
    const replaced = expiredGrant("grok-other", "grok-other-refresh");
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async () => {
      inFlight.seen();
      await held.wait;
      return Response.json({ access_token: "grok-rotated", refresh_token: "grok-next", expires_in: 3600 });
    });

    const pending = refreshProviderGrant("grok", { fetch, now: () => NOW }, dir);
    await inFlight.reached;
    saveOAuthGrant("grok", replaced, dir);
    held.open();

    await expect(pending).rejects.toThrow("login changed during token refresh");
    expect(loadShellConfig(dir).oauthGrants?.grok).toEqual(replaced);
  });

  // Each half of the usable-replacement test decides one case (review finding
  // TST-R3-W2-F-001): "already expired" is the only thing that refuses a
  // replacement without a refresh token; "due for a refresh" is the only thing
  // that refuses one that has not expired yet.
  async function refreshRacedBy(replacement: OAuthGrant): Promise<{ outcome: Promise<unknown>; dir: string }> {
    const dir = configDir();
    saveOAuthGrant("grok", expiredGrant("grok-old", "grok-old-refresh"), dir);
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async () => {
      inFlight.seen();
      await held.wait;
      return Response.json({ access_token: "grok-rotated", refresh_token: "grok-next", expires_in: 3600 });
    });
    const pending = refreshProviderGrant("grok", { fetch, now: () => NOW }, dir);
    await inFlight.reached;
    saveOAuthGrant("grok", replacement, dir);
    held.open();
    return { outcome: pending, dir };
  }

  test("a replacement that is expired and has no refresh token is not adopted", async () => {
    const replaced: OAuthGrant = { method: "device-code", access: "grok-other", expires: NOW - 1000, obtainedAt: new Date(NOW - 3_600_000).toISOString() };
    const { outcome, dir } = await refreshRacedBy(replaced);
    await expect(outcome).rejects.toThrow("login changed during token refresh");
    expect(loadShellConfig(dir).oauthGrants?.grok).toEqual(replaced);
  });

  test("a replacement that has not expired but is inside the refresh skew is not adopted", async () => {
    const replaced = expiredGrant("grok-other", "grok-other-refresh", { expires: NOW + 30_000 });
    const { outcome, dir } = await refreshRacedBy(replaced);
    await expect(outcome).rejects.toThrow("login changed during token refresh");
    expect(loadShellConfig(dir).oauthGrants?.grok).toEqual(replaced);
  });

  // Each half of the token compare decides one case: a Copilot refresh token is
  // the GitHub token, which a refresh never rotates (review finding TST-R2-W2-F-001).
  test("a Copilot grant replaced meanwhile with the same GitHub token and a new access token is not overwritten", async () => {
    const dir = configDir();
    saveOAuthGrant("github-copilot", expiredGrant("copilot-old", "ghu_first"), dir);
    const replaced = expiredGrant("copilot-other-session", "ghu_first", { expires: NOW + 3_600_000 });
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async () => {
      inFlight.seen();
      await held.wait;
      return Response.json({ token: "copilot-rotated", refresh_in: 1500 });
    });

    const pending = refreshProviderGrant("github-copilot", { fetch, now: () => NOW }, dir);
    await inFlight.reached;
    saveOAuthGrant("github-copilot", replaced, dir);
    held.open();

    expect(await pending).toEqual(replaced);
    expect(loadShellConfig(dir).oauthGrants?.["github-copilot"]).toEqual(replaced);
  });

  test("a grok grant replaced meanwhile with the same access token and a new refresh token is not overwritten", async () => {
    const dir = configDir();
    saveOAuthGrant("grok", expiredGrant("grok-old", "grok-old-refresh"), dir);
    const replaced = expiredGrant("grok-old", "grok-other-refresh", { expires: NOW + 3_600_000 });
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async () => {
      inFlight.seen();
      await held.wait;
      return Response.json({ access_token: "grok-rotated", refresh_token: "grok-next", expires_in: 3600 });
    });

    const pending = refreshProviderGrant("grok", { fetch, now: () => NOW }, dir);
    await inFlight.reached;
    saveOAuthGrant("grok", replaced, dir);
    held.open();

    expect(await pending).toEqual(replaced);
    expect(loadShellConfig(dir).oauthGrants?.grok).toEqual(replaced);
  });

  test("a first account logged out mid-refresh is not signed back in", async () => {
    const dir = configDir();
    saveOAuthGrant("github-copilot", expiredGrant("copilot-old", "ghu_first"), dir);
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async () => {
      inFlight.seen();
      await held.wait;
      return Response.json({ token: "copilot-rotated", refresh_in: 1500, endpoints: { api: "https://api.business.githubcopilot.com" } });
    });

    const pending = refreshProviderGrant("github-copilot", { fetch, now: () => NOW }, dir);
    await inFlight.reached;
    logoutProvider("github-copilot", dir);
    held.open();

    await expect(pending).rejects.toThrow("login changed during token refresh");
    expect(loadShellConfig(dir).oauthGrants?.["github-copilot"]).toBeUndefined();
    expect(loadShellConfig(dir).baseUrls?.["github-copilot"]).toBeUndefined();
  });

  // Review finding ARC-R2-W2-F-001: the ChatGPT refresh writes through the same
  // guarded write, and a removed account is answered as grok and Copilot answer it.
  test("a ChatGPT refresh writes nothing back and does not ask to sign in to the removed id", async () => {
    const dir = configDir();
    const second = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(second, expiredGrant("codex-old", "codex-second-refresh", { accountId: "account-second" }), dir);
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async () => {
      inFlight.seen();
      await held.wait;
      return Response.json({ access_token: jwt("account-second"), refresh_token: "codex-rotated", expires_in: 3600 });
    });

    const pending = refreshSavedGrants({ fetch, now: () => NOW }, dir, [second]);
    await inFlight.reached;
    removeProviderAccount(second, dir);
    held.open();

    expect(await pending).toEqual([]);
    expect(loadShellConfig(dir).oauthGrants?.[second]).toBeUndefined();
  });
});

describe("two refreshes of one grant at once", () => {
  /** Holds every token request until `expected` of them are in flight, then answers each with its own tokens. */
  function racingEndpoint(expected: number, answer: (n: number) => Response): { fetch: OAuthFetch; seen: Seen[] } {
    let release: () => void = () => {};
    const allInFlight = new Promise<void>((resolve) => { release = resolve; });
    let arrived = 0;
    return recordingFetch(async () => {
      arrived += 1;
      const n = arrived;
      if (arrived === expected) release();
      await allInFlight;
      return answer(n);
    });
  }

  test("two grok refreshes both end with the grant the first one stored, and neither throws", async () => {
    const dir = configDir();
    saveOAuthGrant("grok", expiredGrant("grok-old", "grok-old-refresh"), dir);
    const { fetch } = racingEndpoint(2, (n) =>
      Response.json({ access_token: `grok-rotated-${n}`, refresh_token: `grok-next-${n}`, expires_in: 3600 }));

    const [a, b] = await Promise.all([
      refreshProviderGrant("grok", { fetch, now: () => NOW }, dir),
      refreshProviderGrant("grok", { fetch, now: () => NOW }, dir),
    ]);

    const stored = loadOAuthGrant("grok", dir);
    expect(stored?.access).toMatch(/^grok-rotated-[12]$/);
    expect(a).toEqual(stored);
    expect(b).toEqual(stored);
  });

  test("two Copilot refreshes of a further account both end with the stored grant and its plan endpoint", async () => {
    const dir = configDir();
    const second = addProviderAccount("github-copilot", {}, dir);
    saveOAuthGrant(second, expiredGrant("copilot-old", "ghu_second"), dir);
    const { fetch } = racingEndpoint(2, (n) =>
      Response.json({ token: `copilot-rotated-${n}`, refresh_in: 1500, endpoints: { api: "https://api.business.githubcopilot.com" } }));

    const [a, b] = await Promise.all([
      refreshProviderGrant(second, { fetch, now: () => NOW }, dir),
      refreshProviderGrant(second, { fetch, now: () => NOW }, dir),
    ]);

    const stored = loadOAuthGrant(second, dir);
    expect(stored?.access).toMatch(/^copilot-rotated-[12]$/);
    expect(stored?.refresh).toBe("ghu_second");
    expect(a).toEqual(stored);
    expect(b).toEqual(stored);
    expect(loadShellConfig(dir).baseUrls?.[second]).toBe("https://api.business.githubcopilot.com");
  });

  test("two session starts refreshing the same grok grant report no warning", async () => {
    const dir = configDir();
    saveOAuthGrant("grok", expiredGrant("grok-old", "grok-old-refresh"), dir);
    const { fetch } = racingEndpoint(2, (n) =>
      Response.json({ access_token: `grok-rotated-${n}`, refresh_token: `grok-next-${n}`, expires_in: 3600 }));

    const warnings = await Promise.all([
      refreshSavedGrants({ fetch, now: () => NOW }, dir, ["grok"]),
      refreshSavedGrants({ fetch, now: () => NOW }, dir, ["grok"]),
    ]);

    expect(warnings).toEqual([[], []]);
    expect(loadOAuthGrant("grok", dir)?.access).toMatch(/^grok-rotated-[12]$/);
  });

  test("a grok refresh whose spent refresh token the vendor refuses adopts the grant the winner stored", async () => {
    const dir = configDir();
    saveOAuthGrant("grok", expiredGrant("grok-old", "grok-old-refresh"), dir);
    const loserInFlight = arrival();
    let winner: Promise<unknown> = Promise.resolve();
    let calls = 0;
    const { fetch } = recordingFetch(async () => {
      calls += 1;
      if (calls === 1) {
        await loserInFlight.reached;
        return Response.json({ access_token: "grok-winner", refresh_token: "grok-winner-refresh", expires_in: 3600 });
      }
      loserInFlight.seen();
      // xAI rotates the refresh token: once the winner has spent it, the loser's request is refused.
      await winner;
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    });

    winner = refreshProviderGrant("grok", { fetch, now: () => NOW }, dir);
    const loser = refreshProviderGrant("grok", { fetch, now: () => NOW }, dir);

    expect((await winner as OAuthGrant | undefined)?.access).toBe("grok-winner");
    expect((await loser)?.access).toBe("grok-winner");
    expect(loadOAuthGrant("grok", dir)?.access).toBe("grok-winner");
  });
});

// Review finding LOG-R2-W8-F-001: a write the guarded grant store reports as
// failed is a failure the operator is told about, never a silent success.
describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("a grant write that cannot reach auth.json", () => {
  /** `dir/auth.json` is a link to a file in a directory nobody may write: reads work, every write fails. */
  function unwritableAuthJson(dir: string, seed: () => void): () => void {
    const locked = path.join(dir, "locked");
    mkdirSync(locked, { mode: 0o700 });
    const target = path.join(locked, "auth.json");
    seed();
    renameSync(path.join(dir, "auth.json"), target);
    symlinkSync(target, path.join(dir, "auth.json"));
    chmodSync(locked, 0o500);
    return () => chmodSync(locked, 0o700);
  }

  test("a Copilot sign-in that could not be saved is reported as failed", async () => {
    const dir = configDir();
    const restore = unwritableAuthJson(dir, () => saveOAuthGrant("grok", expiredGrant("unrelated", "unrelated-refresh"), dir));
    try {
      const { fetch } = recordingFetch((url) => {
        if (url.includes("/login/device/code")) {
          return Response.json({ device_code: "dev", user_code: "WXYZ-9", verification_uri: "https://github.com/login/device", interval: 1, expires_in: 60 });
        }
        if (url.includes("/login/oauth/access_token")) return Response.json({ access_token: "ghu_first" });
        if (url === COPILOT_TOKEN_URL) return Response.json({ token: "copilot-first", refresh_in: 1500 });
        return Response.json({ error: "unexpected" }, { status: 500 });
      });

      const result = await loginDeviceCode({ provider: "github-copilot", fetch, dir, sleep: async () => {}, onChallenge: () => {} });

      expect(result.ok).toBe(false);
      expect(result.ok === false ? result.error : "").toContain("could not be written");
      expect(loadOAuthGrant("github-copilot", dir)).toBeUndefined();
    } finally {
      restore();
    }
  });

  test("a grok refresh that could not be saved is reported by the session-start refresh", async () => {
    const dir = configDir();
    const restore = unwritableAuthJson(dir, () => saveOAuthGrant("grok", expiredGrant("grok-old", "grok-old-refresh"), dir));
    try {
      const { fetch } = recordingFetch(() => Response.json({ access_token: "grok-rotated", refresh_token: "grok-next", expires_in: 3600 }));

      const warnings = await refreshSavedGrants({ fetch, now: () => NOW }, dir, ["grok"]);

      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("could not save the refreshed login");
      expect(loadOAuthGrant("grok", dir)?.access).toBe("grok-old");
    } finally {
      restore();
    }
  });
});

describe("the guarded grant write", () => {
  // Review findings ARC-R2-W1-F-001 / TST-R2-W2-F-007: the account check is by own property.
  test("an id that names an Object.prototype member is not an account, so a further-account write is refused", () => {
    const dir = configDir();
    addProviderAccount("grok", {}, dir);
    const grant = expiredGrant("never", "never-refresh");

    expect(saveOAuthGrantIf("toString", grant, { account: true }, dir)).toBe("account-removed");
    expect(Object.hasOwn(loadShellConfig(dir).oauthGrants ?? {}, "toString")).toBe(false);
  });

  test("the first ChatGPT account's grant under the legacy openai key is refreshed through the guarded write", async () => {
    const dir = configDir();
    saveOAuthGrant("openai", expiredGrant("legacy-access", "legacy-refresh", { accountId: "account-first" }), dir);
    const { fetch } = recordingFetch(() =>
      Response.json({ access_token: jwt("account-first"), refresh_token: "legacy-rotated", expires_in: 3600 }));

    const refreshed = await refreshOpenAiCodexGrant({ fetch, now: () => NOW, configDir: dir });

    expect(refreshed.refresh).toBe("legacy-rotated");
    expect(loadOAuthGrant("openai-codex", dir)?.refresh).toBe("legacy-rotated");
  });
});

describe("an account removed while its device login waits for the code", () => {
  test("a Copilot login saves neither the grant nor the plan endpoint and reports the removal", async () => {
    const dir = configDir();
    const second = addProviderAccount("github-copilot", {}, dir);
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async (url) => {
      if (url.includes("/login/device/code")) {
        return Response.json({ device_code: "dev", user_code: "WXYZ-9", verification_uri: "https://github.com/login/device", interval: 1, expires_in: 60 });
      }
      if (url.includes("/login/oauth/access_token")) {
        inFlight.seen();
        await held.wait;
        return Response.json({ access_token: "ghu_second" });
      }
      if (url === COPILOT_TOKEN_URL) {
        return Response.json({ token: "copilot-second", refresh_in: 1500, endpoints: { api: "https://api.individual.githubcopilot.com" } });
      }
      return Response.json({ error: "unexpected" }, { status: 500 });
    });

    const pending = loginDeviceCode({ provider: second, fetch, dir, sleep: async () => {}, onChallenge: () => {} });
    await inFlight.reached;
    removeProviderAccount(second, dir);
    held.open();
    const result = await pending;

    expect(result).toEqual({ ok: false, error: `${second} was removed while signing in; nothing was saved.` });
    const config = loadShellConfig(dir);
    expect(config.oauthGrants?.[second]).toBeUndefined();
    expect(config.baseUrls?.[second]).toBeUndefined();
  });

  test("a ChatGPT login saves no grant and reports the removal", async () => {
    const dir = configDir();
    const second = addProviderAccount("openai-codex", {}, dir);
    const held = gate();
    const inFlight = arrival();
    const { fetch } = recordingFetch(async (url) => {
      if (url.endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "device", user_code: "CODE", interval: 1 });
      if (url.endsWith("/deviceauth/token")) {
        inFlight.seen();
        await held.wait;
        return Response.json({ authorization_code: "code", code_verifier: "verifier" });
      }
      if (url.endsWith("/oauth/token")) return Response.json({ access_token: jwt("account-second"), expires_in: 3600 });
      return Response.json({ error: "unexpected" }, { status: 500 });
    });

    const pending = loginDeviceCode({ provider: second, fetch, dir, sleep: async () => {}, onChallenge: () => {} });
    await inFlight.reached;
    removeProviderAccount(second, dir);
    held.open();
    const result = await pending;

    expect(result).toEqual({ ok: false, error: `${second} was removed while signing in; nothing was saved.` });
    expect(loadShellConfig(dir).oauthGrants?.[second]).toBeUndefined();
  });

  // LOG-R3-W10-F-001: a key stored on the account used to win over a newer device
  // grant, so the login reported success and every request kept the old key.
  test("a device login on an account that holds an API key makes the new grant the credential", async () => {
    const dir = configDir();
    const second = addProviderAccount("github-copilot", { apiKey: "test-only-old-key" }, dir);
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
    expect(ownAccountCredential(second, dir)?.source).not.toBe("api-key");
    expect(accountCredentialEnv(second, {}, dir).GITHUB_COPILOT_TOKEN).toBe("copilot-second");
  });

  test("a first-account login, which has no record to lose, still saves", async () => {
    const dir = configDir();
    const { fetch } = recordingFetch((url) => {
      if (url.includes("/login/device/code")) {
        return Response.json({ device_code: "dev", user_code: "WXYZ-9", verification_uri: "https://github.com/login/device", interval: 1, expires_in: 60 });
      }
      if (url.includes("/login/oauth/access_token")) return Response.json({ access_token: "ghu_first" });
      if (url === COPILOT_TOKEN_URL) {
        return Response.json({ token: "copilot-first", refresh_in: 1500, endpoints: { api: "https://api.individual.githubcopilot.com" } });
      }
      return Response.json({ error: "unexpected" }, { status: 500 });
    });

    const result = await loginDeviceCode({ provider: "github-copilot", fetch, dir, sleep: async () => {}, onChallenge: () => {} });

    expect(result).toEqual({ ok: true, provider: "github-copilot" });
    expect(loadOAuthGrant("github-copilot", dir)?.refresh).toBe("ghu_first");
    expect(loadShellConfig(dir).baseUrls?.["github-copilot"]).toBe("https://api.individual.githubcopilot.com");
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

  test("a failed ChatGPT login of openai-codex-2 tells the operator to retry as openai-codex-2", async () => {
    const dir = configDir();
    const second = addProviderAccount("openai-codex", {}, dir);
    const fetch: OAuthFetch = async () => {
      throw new Error("network unreachable");
    };

    const result = await loginDeviceCode({ provider: second, fetch, dir, sleep: async () => {}, onChallenge: () => {} });

    expect(result).toEqual({ ok: false, error: `ChatGPT device authorization failed. Run \`keryx auth login ${second}\` to retry.` });
  });
});
