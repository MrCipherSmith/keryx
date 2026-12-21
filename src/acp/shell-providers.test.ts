// AC14 (specification §8): `_keryx/providers/*` and `_keryx/search_providers/*` over the real
// pipe — list, api-key connect with the key absent from every outbound frame and stderr line,
// device-code login with its challenge and cancel against a fake OAuth transport, disconnect, and
// the `config_option_update` every held session gets afterwards.
//
// Every test runs against a private config directory and a private environment object: nothing
// reads or writes the developer's real `auth.json`, and `process.env` keeps what it had.

import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { shellModelSource } from "../commands/acp";
import * as providersCommands from "../commands/providers";
import { detectProviders } from "../commands/select";
import type { ProviderPort } from "../harness/provider/types";
import type { SearchProviderController } from "../harness/search";
import { loadCustomCompatProviders } from "../lib/provider-config";
import { loadOAuthGrant } from "../lib/oauth/grants";
import { addProviderAccount } from "../lib/provider-accounts";
import { OPENAI_COMPAT_PROVIDERS } from "../lib/provider-registry";
import * as shellConfigModule from "../lib/shell-config";
import { envWithSavedApiKeys, loadShellConfig, saveApiKey, saveProviderBaseUrl, shellConfigPath } from "../lib/shell-config";
import { acpModelChoice, type AcpModelChoice } from "./models";
import { createProvidersHandlers } from "./providers";
import { KERYX_ACP_EXTENSION_METHODS as M } from "./profile";
import { ACP_CLIENT_METHODS } from "./protocol";
import { driveTurn, recordingProvider, shellHarness, textRound, updateOf, type ShellHarness } from "./shell-profile.test-helpers";
import { setModelCapabilityField } from "../harness/routing/model-profile";
import * as capabilityResolveModule from "../harness/routing/model-capability-resolve";
import type { Frame } from "./server-harness.test-helpers";

const KEY = "sk-secret-KEY-0123456789-abcdef";

let configDir: string;
let env: Record<string, string | undefined>;
let savedProcessEnv: Record<string, string | undefined>;
const open: ShellHarness[] = [];

const WATCHED_ENV = ["XAI_API_KEY", "GITHUB_COPILOT_TOKEN"];

beforeEach(() => {
  configDir = mkdtempSync(path.join(tmpdir(), "keryx-acp-providers-"));
  env = {};
  savedProcessEnv = Object.fromEntries(WATCHED_ENV.map((key) => [key, process.env[key]]));
});

afterEach(async () => {
  for (const h of open.splice(0)) await h.end();
  for (const key of WATCHED_ENV) {
    if (savedProcessEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedProcessEnv[key];
  }
});

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

interface Fetched {
  readonly url: string;
  readonly authorization: string | null;
}

/** A model-list fake: `/api/tags` is Ollama's, every other URL a `/models` endpoint behind `behave`. */
function modelsFetch(behave: (call: Fetched) => Response | Promise<Response>, seen: Fetched[] = []): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("Authorization");
    const call = { url, authorization };
    seen.push(call);
    if (url.endsWith("/api/tags")) return json(404, {});
    return behave(call);
  }) as typeof fetch;
}

const liveModels = (...ids: string[]) => () => json(200, { data: ids.map((id) => ({ id })) });

/** The model source the server lists from: grows by `extra` once `connected.value` is true. */
function movingModelSource(connected: { value: boolean }, extra: AcpModelChoice): NonNullable<Parameters<typeof shellHarness>[0]>["serverOptions"] {
  return {
    models: {
      choices: async () => [acpModelChoice("test", "test-model"), ...(connected.value ? [extra] : [])],
      bind: async () => "no binding in this test",
    },
  };
}

async function start(
  serverOptions: NonNullable<Parameters<typeof shellHarness>[0]>["serverOptions"] = {},
  seams: { fetch?: typeof fetch; oauthFetch?: (input: string, init?: RequestInit) => Promise<Response>; sleep?: (ms: number) => Promise<void> } = {},
): Promise<ShellHarness> {
  const h = shellHarness({
    serverOptions: {
      shellConfigDir: configDir,
      providers: { configDir, env, ...seams },
      ...serverOptions,
    },
  });
  open.push(h);
  await h.initialize();
  return h;
}

async function call(h: ShellHarness, method: string, params: Record<string, unknown>): Promise<Frame> {
  const id = h.request(method, params);
  return h.waitFor((f) => f.id === id && f.method === undefined);
}

const outbound = (h: ShellHarness): string => JSON.stringify(h.frames) + h.stderr.join("\n");

const configUpdates = (h: ShellHarness): Frame[] =>
  h.frames.filter((f) => f.method === ACP_CLIENT_METHODS.sessionUpdate && f.params?.update?.sessionUpdate === "config_option_update");

const modelValues = (frame: Frame): string[] => {
  const options = (frame.params?.update as unknown as { configOptions: { options: { value: string }[] }[] }).configOptions;
  return options[0]?.options.map((o) => o.value) ?? [];
};

test("list: every provider with its auth methods; nothing is connected on an empty machine", async () => {
  const h = await start({}, { fetch: modelsFetch(() => json(401, {})) });
  const reply = await call(h, M.providersList, {});
  const rows = (reply.result as { providers: Record<string, unknown>[] }).providers;
  const byId = new Map(rows.map((row) => [row["id"] as string, row]));
  expect(byId.get("grok")?.["authMethods"]).toEqual(["device-code", "api-key"]);
  expect(byId.get("openai-codex")?.["authMethods"]).toEqual(["device-code"]);
  expect(byId.get("groq")?.["authMethods"]).toEqual(["api-key"]);
  expect(byId.get("ollama")).toMatchObject({ authMethods: ["none"], needsBaseUrl: true, connected: false });
  expect(byId.get("gemini")?.["authMethods"]).toEqual(["api-key"]);
  expect(byId.has("fake")).toBe(false);
  expect(rows.filter((row) => row["connected"] === true)).toEqual([]);
  expect(typeof byId.get("groq")?.["label"]).toBe("string");
});

test("list: a saved key makes its provider connected", async () => {
  env["GROQ_API_KEY"] = KEY;
  const h = await start({}, { fetch: modelsFetch(() => json(401, {})) });
  const reply = await call(h, M.providersList, {});
  const rows = (reply.result as { providers: { id: string; connected: boolean }[] }).providers;
  expect(rows.find((row) => row.id === "groq")?.connected).toBe(true);
  expect(rows.find((row) => row.id === "openrouter")?.connected).toBe(false);
  expect(outbound(h)).not.toContain(KEY);
});

test("connect api-key: saved 0600, key in no frame or log line, config_option_update to every held session", async () => {
  const seen: Fetched[] = [];
  const connected = { value: false };
  const h = await start(movingModelSource(connected, acpModelChoice("groq", "llama-x")), {
    fetch: modelsFetch(liveModels("llama-x", "llama-y"), seen),
  });
  const first = await h.newSession();
  const second = await h.newSession();
  const before = configUpdates(h).length;
  connected.value = true;

  const reply = await call(h, M.providersConnect, { providerId: "groq", method: "api-key", apiKey: KEY });
  expect(reply.result).toMatchObject({ ok: true, models: 2 });
  // The live check was made with the key just typed.
  expect(seen.some((s) => s.authorization === `Bearer ${KEY}`)).toBe(true);

  const authFile = path.join(configDir, "auth.json");
  expect(loadShellConfig(configDir).apiKeys?.["GROQ_API_KEY"]).toBe(KEY);
  expect(statSync(authFile).mode & 0o777).toBe(0o600);
  expect(env["GROQ_API_KEY"]).toBe(KEY);

  await h.waitFor(() => configUpdates(h).length >= before + 2);
  const updates = configUpdates(h).slice(before);
  expect(updates.map((u) => u.params?.sessionId).sort()).toEqual([first.sessionId, second.sessionId].sort());
  for (const update of updates) expect(modelValues(update)).toContain("groq/llama-x");

  // The session itself was not switched.
  expect((updates[0]?.params?.update as unknown as { configOptions: { currentValue: string }[] }).configOptions[0]?.currentValue).toBe("test/test-model");

  expect(outbound(h)).not.toContain(KEY);
});

// Gemini has no live model list: like `/connect` in the TUI, its curated list answers the check, so a
// first account, a new account and a key replacement each connect instead of "no models returned".
// Nothing checked the key, and the reply says so (`checked: false`), as `providers add` prints
// "Not checked" for the same case (operator decision, flow 542 T8; LOG-R2-W1-F-001).
test("connect api-key: Gemini is saved on its curated models, unchecked and saying so, as the first account, a new account and a key replacement", async () => {
  const seen: Fetched[] = [];
  const h = await start({}, { fetch: modelsFetch(() => json(500, {}), seen) });

  const first = await call(h, M.providersConnect, { providerId: "gemini", method: "api-key", apiKey: KEY });
  expect(first.result).toMatchObject({ ok: true, checked: false });
  expect((first.result as { models: number }).models).toBeGreaterThan(0);
  expect(loadShellConfig(configDir).apiKeys?.["GEMINI_API_KEY"]).toBe(KEY);

  const added = await call(h, M.providersConnect, { providerId: "gemini", method: "api-key", apiKey: `${KEY}-second`, newAccount: { name: "Work" } });
  expect(added.result).toMatchObject({ ok: true, providerId: "gemini-2", checked: false });
  expect(loadShellConfig(configDir).providerAccounts?.["gemini-2"]).toMatchObject({ type: "gemini", name: "Work", apiKey: `${KEY}-second` });

  const replaced = await call(h, M.providersConnect, { providerId: "gemini-2", method: "api-key", apiKey: `${KEY}-third` });
  expect(replaced.result).toMatchObject({ ok: true, checked: false });
  expect(loadShellConfig(configDir).providerAccounts?.["gemini-2"]?.apiKey).toBe(`${KEY}-third`);
  // The first account's key is untouched by the account's connect and key replacement.
  expect(loadShellConfig(configDir).apiKeys?.["GEMINI_API_KEY"]).toBe(KEY);
  // No request was made with any of the keys: there was nothing to check them against.
  expect(seen.filter((s) => s.authorization?.includes(KEY))).toEqual([]);
  expect(outbound(h)).not.toContain(KEY);
});

test("connect api-key: a key checked live is answered without the unchecked marker, on all three paths", async () => {
  const OLD = "sk-second-account-OLD-KEY-7";
  const second = addProviderAccount("groq", { name: "Lab", apiKey: OLD }, configDir);
  const h = await start({}, { fetch: modelsFetch(liveModels("llama-x")) });
  const replies = [
    await call(h, M.providersConnect, { providerId: "groq", method: "api-key", apiKey: KEY }),
    await call(h, M.providersConnect, { providerId: "groq", method: "api-key", apiKey: KEY, newAccount: {} }),
    await call(h, M.providersConnect, { providerId: second, method: "api-key", apiKey: KEY }),
  ];
  for (const reply of replies) {
    expect(reply.result).toMatchObject({ ok: true, models: 1 });
    expect((reply.result as { checked?: boolean }).checked).toBeUndefined();
  }
});

test("connect api-key: a rejected key is answered with retry credential, rolled back, and never echoed", async () => {
  const connected = { value: false };
  const h = await start(movingModelSource(connected, acpModelChoice("groq", "llama-x")), {
    // A gateway that repeats the credential it was sent in its error.
    fetch: modelsFetch((call) => json(401, { error: `Incorrect API key provided: ${call.authorization?.replace("Bearer ", "")}` })),
  });
  await h.newSession();
  const before = configUpdates(h).length;
  const reply = await call(h, M.providersConnect, { providerId: "groq", method: "api-key", apiKey: KEY });
  expect(reply.result).toMatchObject({ ok: false, retry: "credential" });
  expect((reply.result as { error: string }).error).toContain("rejected the credential");
  expect(loadShellConfig(configDir).apiKeys?.["GROQ_API_KEY"]).toBeUndefined();
  expect(env["GROQ_API_KEY"]).toBeUndefined();
  expect(configUpdates(h).length).toBe(before);
  expect(outbound(h)).not.toContain(KEY);
});

test("connect api-key: an unreachable endpoint asks for the base URL again and saves nothing", async () => {
  const h = await start({}, {
    fetch: modelsFetch(() => {
      throw new Error("connect ECONNREFUSED");
    }),
  });
  const reply = await call(h, M.providersConnect, {
    providerId: "groq",
    method: "api-key",
    apiKey: KEY,
    baseUrl: "https://gateway.invalid/openai/v1",
  });
  expect(reply.result).toMatchObject({ ok: false, retry: "base-url" });
  expect(loadShellConfig(configDir).baseUrls?.["groq"]).toBeUndefined();
  expect(loadShellConfig(configDir).apiKeys?.["GROQ_API_KEY"]).toBeUndefined();
  expect(outbound(h)).not.toContain(KEY);
});

test("connect api-key: refusals are answers, not crashes", async () => {
  const h = await start({}, { fetch: modelsFetch(() => json(401, {})) });
  expect((await call(h, M.providersConnect, { providerId: "groq", method: "api-key", apiKey: "  " })).result).toMatchObject({
    ok: false,
    retry: "credential",
  });
  // Ollama takes no key; a device-code-only provider is not connected with one.
  expect((await call(h, M.providersConnect, { providerId: "ollama", method: "api-key", apiKey: KEY })).result).toMatchObject({ ok: false });
  expect((await call(h, M.providersConnect, { providerId: "openai-codex", method: "api-key", apiKey: KEY })).result).toMatchObject({ ok: false });
  const unknown = await call(h, M.providersConnect, { providerId: "no-such", method: "api-key", apiKey: KEY });
  expect(unknown.error?.code).toBe(-32602);
  const badMethod = await call(h, M.providersConnect, { providerId: "groq", method: "device-code" });
  expect(badMethod.error?.code).toBe(-32602);
  expect(existsSync(path.join(configDir, "auth.json"))).toBe(false);
  expect(outbound(h)).not.toContain(KEY);
});

test("connect none: a base-URL-only endpoint (Ollama) is saved and checked at that URL", async () => {
  const urls: string[] = [];
  const fake = (async (input: string | URL | Request) => {
    const url = String(input);
    urls.push(url);
    return url === "http://127.0.0.1:9911/api/tags" ? json(200, { models: [{ name: "qwen3:8b" }] }) : json(404, {});
  }) as typeof fetch;
  const h = await start({}, { fetch: fake });
  const reply = await call(h, M.providersConnect, { providerId: "ollama", method: "none", baseUrl: "http://127.0.0.1:9911" });
  expect(reply.result).toMatchObject({ ok: true, models: 1 });
  expect(urls).toContain("http://127.0.0.1:9911/api/tags");
  expect(loadShellConfig(configDir).baseUrls?.["ollama"]).toBe("http://127.0.0.1:9911");

  const wrong = await call(h, M.providersConnect, { providerId: "ollama", method: "none", baseUrl: "http://127.0.0.1:1" });
  expect(wrong.result).toMatchObject({ ok: false, retry: "base-url" });
  // The failed attempt put the earlier endpoint back.
  expect(loadShellConfig(configDir).baseUrls?.["ollama"]).toBe("http://127.0.0.1:9911");
});

test("connect custom: the endpoint is checked live, saved, and listed; a dead one is not kept", async () => {
  const live = { up: true };
  const h = await start({}, {
    fetch: modelsFetch(() => {
      if (!live.up) throw new Error("connect ECONNREFUSED");
      return json(200, { data: [{ id: "local-1" }] });
    }),
  });
  const reply = await call(h, M.providersConnect, {
    custom: { name: "my-gateway", baseUrl: "http://127.0.0.1:8123/v1", apiKey: "custom-secret-key-777" },
  });
  expect(reply.result).toMatchObject({ ok: true, models: 1 });
  const stored = JSON.parse(readFileSync(path.join(configDir, "llm-providers.json"), "utf8")) as { providers: Record<string, { models: string[] }> };
  expect(stored.providers["my-gateway"]?.models).toEqual(["local-1"]);
  const listed = await call(h, M.providersList, {});
  expect((listed.result as { providers: { id: string; connected: boolean }[] }).providers.find((p) => p.id === "my-gateway")?.connected).toBe(true);

  live.up = false;
  const dead = await call(h, M.providersConnect, { custom: { name: "dead-one", baseUrl: "http://127.0.0.1:1/v1", apiKey: "custom-secret-key-777" } });
  expect(dead.result).toMatchObject({ ok: false, retry: "base-url" });
  const after = JSON.parse(readFileSync(path.join(configDir, "llm-providers.json"), "utf8")) as { providers: Record<string, unknown> };
  expect(Object.keys(after.providers)).toEqual(["my-gateway"]);

  const taken = await call(h, M.providersConnect, { custom: { name: "groq", baseUrl: "http://127.0.0.1:1/v1" } });
  expect(taken.result).toMatchObject({ ok: false });
  expect(outbound(h)).not.toContain("custom-secret-key-777");
});

test("test: a connected provider reports its model count, a refused one the reason", async () => {
  env["GROQ_API_KEY"] = KEY;
  let reject = false;
  const h = await start({}, {
    fetch: modelsFetch((call) =>
      reject ? json(401, { error: `bad key ${call.authorization}` }) : json(200, { data: [{ id: "a" }, { id: "b" }, { id: "c" }] }),
    ),
  });
  expect((await call(h, M.providersTest, { providerId: "groq" })).result).toEqual({ ok: true, models: 3 });
  reject = true;
  const failed = (await call(h, M.providersTest, { providerId: "groq" })).result as { ok: boolean; error: string };
  expect(failed.ok).toBe(false);
  expect(failed.error).toContain("rejected the credential");
  expect((await call(h, M.providersTest, { providerId: "nope" })).error?.code).toBe(-32602);
  expect(outbound(h)).not.toContain(KEY);
});

test("disconnect: removes the saved key, names the providers sharing it, and refreshes the sessions", async () => {
  const connected = { value: false };
  const h = await start(movingModelSource(connected, acpModelChoice("zai", "glm-x")), { fetch: modelsFetch(liveModels("glm-x")) });
  await h.newSession();
  connected.value = true;
  expect((await call(h, M.providersConnect, { providerId: "zai", method: "api-key", apiKey: KEY })).result).toMatchObject({ ok: true });
  await h.waitFor(() => configUpdates(h).length >= 1);
  const before = configUpdates(h).length;
  connected.value = false;

  const reply = await call(h, M.providersDisconnect, { providerId: "zai" });
  expect(reply.result).toEqual({ sharedEnvWith: ["zai-coding"] });
  expect(loadShellConfig(configDir).apiKeys?.["ZAI_API_KEY"]).toBeUndefined();
  await h.waitFor(() => configUpdates(h).length > before);
  expect(modelValues(configUpdates(h).at(-1) as Frame)).not.toContain("zai/glm-x");
  expect(outbound(h)).not.toContain(KEY);
});

test("disconnect: a key the user exported themselves cannot be removed from here", async () => {
  env["GROQ_API_KEY"] = KEY;
  const h = await start({}, { fetch: modelsFetch(() => json(401, {})) });
  const reply = await call(h, M.providersDisconnect, { providerId: "groq" });
  expect(reply.error?.code).toBe(-32602);
  expect(reply.error?.message).toContain("GROQ_API_KEY");
  expect(outbound(h)).not.toContain(KEY);
});

/** The device-code endpoints of `grok`: pending until `grant` is true, then a token. */
function deviceFake(state: { grant: boolean }): (input: string, init?: RequestInit) => Promise<Response> {
  return async (input) => {
    if (input.includes("/device/code")) {
      return json(200, {
        device_code: "dev-secret",
        user_code: "WXYZ-9",
        verification_uri: "https://auth.example/verify",
        verification_uri_complete: "https://auth.example/verify?code=WXYZ-9",
        interval: 1,
        expires_in: 60,
      });
    }
    return state.grant
      ? json(200, { access_token: "grok-access-token", refresh_token: "grok-refresh", expires_in: 3600 })
      : json(400, { error: "authorization_pending" });
  };
}

test("login: the challenge is sent while polling, the grant is saved, and the login request answers connected", async () => {
  const state = { grant: false };
  const connected = { value: false };
  const h = await start(movingModelSource(connected, acpModelChoice("grok", "grok-4")), {
    oauthFetch: deviceFake(state),
    sleep: async () => {
      state.grant = true;
    },
  });
  await h.newSession();
  connected.value = true;
  const id = h.request(M.providersLogin, { providerId: "grok" });
  const challenge = await h.waitFor((f) => f.method === M.providersLoginChallenge);
  expect(challenge.params).toMatchObject({
    providerId: "grok",
    userCode: "WXYZ-9",
    verificationUri: "https://auth.example/verify",
    verificationUriComplete: "https://auth.example/verify?code=WXYZ-9",
  });
  expect(typeof (challenge.params as { loginId?: unknown }).loginId).toBe("string");
  const reply = await h.waitFor((f) => f.id === id && f.method === undefined);
  expect(reply.result).toEqual({ outcome: "connected" });
  expect(loadOAuthGrant("grok", configDir)?.access).toBe("grok-access-token");
  expect(statSync(path.join(configDir, "auth.json")).mode & 0o777).toBe(0o600);
  await h.waitFor(() => configUpdates(h).length >= 1);
  // The device code the vendor issued never reaches the client.
  expect(outbound(h)).not.toContain("dev-secret");
  expect(outbound(h)).not.toContain("grok-access-token");
});

test("login_cancel: stops the poll, the login answers cancelled, and no grant is written", async () => {
  const state = { grant: false };
  const h = await start({}, {
    oauthFetch: deviceFake(state),
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
  });
  const id = h.request(M.providersLogin, { providerId: "grok" });
  const challenge = await h.waitFor((f) => f.method === M.providersLoginChallenge);
  const loginId = (challenge.params as { loginId: string }).loginId;
  const cancel = await call(h, M.providersLoginCancel, { loginId });
  expect(cancel.result).toEqual({});
  const reply = await h.waitFor((f) => f.id === id && f.method === undefined);
  expect(reply.result).toEqual({ outcome: "cancelled" });
  expect(loadOAuthGrant("grok", configDir)).toBeUndefined();
  // A cancel for a login that is over is a no-op.
  expect((await call(h, M.providersLoginCancel, { loginId })).result).toEqual({});
});

test("login: a provider with no device login is refused with the vendor's reason, and one login per provider at a time", async () => {
  const state = { grant: false };
  const h = await start({}, { oauthFetch: deviceFake(state), sleep: () => new Promise((resolve) => setTimeout(resolve, 5)) });
  const refused = await call(h, M.providersLogin, { providerId: "anthropic" });
  expect(refused.result).toMatchObject({ outcome: "failed" });
  expect((refused.result as { error: string }).error).toContain("Claude Pro/Max");

  const first = h.request(M.providersLogin, { providerId: "grok" });
  const challenge = await h.waitFor((f) => f.method === M.providersLoginChallenge);
  const second = await call(h, M.providersLogin, { providerId: "grok" });
  expect(second.result).toMatchObject({ outcome: "failed" });
  await call(h, M.providersLoginCancel, { loginId: (challenge.params as { loginId: string }).loginId });
  expect((await h.waitFor((f) => f.id === first && f.method === undefined)).result).toEqual({ outcome: "cancelled" });
});

// ---- several accounts of one provider type (flow 542) -------------------------------------------

const FIRST = "sk-first-account-KEY-555666777";

interface Row {
  id: string;
  label: string;
  connected: boolean;
  accountOf?: string;
  nextAccountId?: string;
}

const rowsOf = (frame: Frame): Row[] => (frame.result as { providers: Row[] }).providers;

const optionsOf = (frame: Frame): { value: string; description?: string }[] =>
  (frame.params?.update as unknown as { configOptions: { options: { value: string; description?: string }[] }[] }).configOptions[0]?.options ?? [];

/**
 * The shell's own model source over this test's config directory and env: detection lists every
 * account, each provider's curated list stands in for its live one, and every provider is runnable.
 */
function accountModelSource(fetchImpl: typeof fetch): NonNullable<Parameters<typeof shellHarness>[0]>["serverOptions"] {
  return {
    models: shellModelSource(
      { providerId: "deepseek", modelId: "deepseek-chat" },
      {
        configDir,
        detect: () => detectProviders({ fetch: fetchImpl, env: envWithSavedApiKeys(env, configDir), platform: process.platform, configDir }),
        modelsFor: async (provider) => provider.models,
        makeProvider: () => ({}) as ProviderPort,
      },
    ),
  };
}

test("accounts: a second deepseek account by key is named, listed and offered as models; its key reaches no frame, env or apiKeys", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  const seen: Fetched[] = [];
  const fetchImpl = modelsFetch(liveModels("deepseek-chat"), seen);
  const h = await start(accountModelSource(fetchImpl), { fetch: fetchImpl });
  await h.newSession();
  const before = configUpdates(h).length;

  const first = rowsOf(await call(h, M.providersList, {})).find((row) => row.id === "deepseek");
  expect(first).toMatchObject({ connected: true, nextAccountId: "deepseek-2" });
  expect(first?.accountOf).toBeUndefined();

  const reply = await call(h, M.providersConnect, { providerId: "deepseek", method: "api-key", apiKey: KEY, newAccount: { name: "Work" } });
  expect(reply.result).toMatchObject({ ok: true, providerId: "deepseek-2" });
  // The live check ran with the new account's own key.
  expect(seen.some((s) => s.authorization === `Bearer ${KEY}`)).toBe(true);

  const config = loadShellConfig(configDir);
  expect(config.providerAccounts?.["deepseek-2"]).toMatchObject({ type: "deepseek", name: "Work" });
  expect(config.apiKeys?.["DEEPSEEK_API_KEY"]).toBeUndefined();
  expect(env["DEEPSEEK_API_KEY"]).toBe(FIRST);

  const rows = rowsOf(await call(h, M.providersList, {}));
  expect(rows.find((row) => row.id === "deepseek-2")).toMatchObject({ label: "Work", accountOf: "deepseek", connected: true });
  expect(rows.find((row) => row.id === "deepseek")).toMatchObject({ connected: true, nextAccountId: "deepseek-3" });
  expect(rows.find((row) => row.id === "deepseek-2")?.nextAccountId).toBeUndefined();

  await h.waitFor(() => configUpdates(h).length > before);
  const accountOptions = optionsOf(configUpdates(h).at(-1) as Frame).filter((option) => option.value.startsWith("deepseek-2/"));
  expect(accountOptions.length).toBeGreaterThan(0);
  for (const option of accountOptions) expect(option.description).toBe("Work");
  // The first account's choices keep its id as their label.
  expect(optionsOf(configUpdates(h).at(-1) as Frame).find((option) => option.value === "deepseek/deepseek-chat")?.description).toBe("deepseek");

  expect(outbound(h)).not.toContain(KEY);
  expect(outbound(h)).not.toContain(FIRST);
});

test("accounts: a rejected key, a refused name or type leaves no account, key or endpoint behind", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  const h = await start({}, {
    // A gateway that repeats the credential it was sent in its error.
    fetch: modelsFetch((c) =>
      c.authorization === `Bearer ${KEY}` ? json(401, { error: `Incorrect API key provided: ${KEY}` }) : json(200, { data: [{ id: "deepseek-chat" }] }),
    ),
  });
  await h.newSession();
  const before = configUpdates(h).length;

  const rejected = await call(h, M.providersConnect, {
    providerId: "deepseek",
    method: "api-key",
    apiKey: KEY,
    baseUrl: "https://gateway.example/v1",
    newAccount: { name: "Work" },
  });
  expect(rejected.result).toMatchObject({ ok: false, retry: "credential" });
  expect((rejected.result as { error: string }).error).toContain("rejected the credential");

  const named = await call(h, M.providersConnect, { providerId: "deepseek", method: "api-key", apiKey: KEY, newAccount: { name: "deepseek" } });
  expect(named.result).toMatchObject({ ok: false });
  expect((named.result as { error: string }).error).toContain("id of another account");

  const ollama = await call(h, M.providersConnect, { providerId: "ollama", method: "api-key", apiKey: KEY, newAccount: {} });
  expect(ollama.result).toMatchObject({ ok: false });
  expect((ollama.result as { error: string }).error).toContain("cannot have more than one account");

  const config = loadShellConfig(configDir);
  expect(config.providerAccounts ?? {}).toEqual({});
  expect(config.baseUrls?.["deepseek-2"]).toBeUndefined();
  expect(config.apiKeys?.["DEEPSEEK_API_KEY"]).toBeUndefined();
  expect(env["DEEPSEEK_API_KEY"]).toBe(FIRST);
  expect(configUpdates(h).length).toBe(before);
  expect(outbound(h)).not.toContain(KEY);
});

test("accounts: replacing the second account's key checks the new key live, then keeps its id, name and endpoint; a rejected key keeps the old one", async () => {
  saveApiKey("DEEPSEEK_API_KEY", FIRST, configDir);
  const OLD = "sk-second-account-OLD-KEY-1";
  const BAD = "sk-rejected-new-KEY-2";
  const second = addProviderAccount("deepseek", { name: "Work", apiKey: OLD }, configDir);
  saveProviderBaseUrl(second, "https://gateway.example/v1", configDir);
  const before = loadShellConfig(configDir).providerAccounts?.[second];
  const seen: Fetched[] = [];
  const h = await start({}, {
    // A gateway that repeats the credential it was sent in its error.
    fetch: modelsFetch((c) => (c.authorization === `Bearer ${BAD}` ? json(401, { error: `Incorrect API key provided: ${BAD}` }) : json(200, { data: [{ id: "deepseek-chat" }] })), seen),
  });
  await h.newSession();

  const rejected = await call(h, M.providersConnect, { providerId: second, method: "api-key", apiKey: BAD });
  expect(rejected.result).toMatchObject({ ok: false, retry: "credential" });
  expect(loadShellConfig(configDir).providerAccounts?.[second]?.apiKey).toBe(OLD);

  const replaced = await call(h, M.providersConnect, { providerId: second, method: "api-key", apiKey: KEY });
  expect(replaced.result).toMatchObject({ ok: true, models: 1 });
  // Checked at the account's own endpoint, with the new key.
  expect(seen.some((s) => s.url.startsWith("https://gateway.example/v1") && s.authorization === `Bearer ${KEY}`)).toBe(true);
  const config = loadShellConfig(configDir);
  expect(config.providerAccounts?.[second]).toEqual({ ...before!, apiKey: KEY });
  expect(config.baseUrls?.[second]).toBe("https://gateway.example/v1");
  expect(config.apiKeys?.["DEEPSEEK_API_KEY"]).toBe(FIRST);
  expect(env["DEEPSEEK_API_KEY"]).toBeUndefined();
  expect(rowsOf(await call(h, M.providersList, {})).find((row) => row.id === second)).toMatchObject({ label: "Work", accountOf: "deepseek", connected: true });

  const out = outbound(h);
  for (const secret of [KEY, OLD, BAD, FIRST]) expect(out).not.toContain(secret);
});

test("accounts: rename changes the listed name; a duplicate or empty name is refused with a message", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  const second = addProviderAccount("deepseek", { name: "Work", apiKey: KEY }, configDir);
  const fetchImpl = modelsFetch(liveModels("deepseek-chat"));
  const h = await start(accountModelSource(fetchImpl), { fetch: fetchImpl });
  await h.newSession();
  const before = configUpdates(h).length;

  expect((await call(h, M.providersRename, { providerId: second, name: "Personal" })).result).toEqual({ ok: true });
  expect(rowsOf(await call(h, M.providersList, {})).find((row) => row.id === second)).toMatchObject({ label: "Personal", accountOf: "deepseek" });
  // The model picker shows the new name.
  await h.waitFor(() => configUpdates(h).length > before);
  const renamed = optionsOf(configUpdates(h).at(-1) as Frame).filter((option) => option.value.startsWith(`${second}/`));
  expect(renamed.length).toBeGreaterThan(0);
  for (const option of renamed) expect(option.description).toBe("Personal");

  const empty = (await call(h, M.providersRename, { providerId: second, name: "   " })).result as { ok: boolean; error: string };
  expect(empty.ok).toBe(false);
  expect(empty.error).toContain("empty");
  const duplicate = (await call(h, M.providersRename, { providerId: "deepseek", name: "personal" })).result as { ok: boolean; error: string };
  expect(duplicate.ok).toBe(false);
  expect(duplicate.error).toContain("already used");

  // The first account of a type can be named too; its id stays.
  expect((await call(h, M.providersRename, { providerId: "deepseek", name: "Main" })).result).toEqual({ ok: true });
  expect(rowsOf(await call(h, M.providersList, {})).find((row) => row.id === "deepseek")).toMatchObject({ label: "Main", connected: true });
  expect(loadShellConfig(configDir).providerAccounts?.[second]?.name).toBe("Personal");

  const keyless = (await call(h, M.providersRename, { providerId: "ollama", name: "Box" })).result as { ok: boolean; error: string };
  expect(keyless.ok).toBe(false);
  expect((await call(h, M.providersRename, { providerId: "no-such", name: "X" })).error?.code).toBe(-32602);
  expect((await call(h, M.providersRename, { providerId: second })).error?.code).toBe(-32602);

  const info = await call(h, "_keryx/info", {});
  expect((info.result as { extensions: string[] }).extensions).toContain(M.providersRename);
  expect(outbound(h)).not.toContain(KEY);
});

test("accounts: disconnecting the second account removes its key, endpoint and record and keeps the first", async () => {
  saveApiKey("DEEPSEEK_API_KEY", FIRST, configDir);
  const second = addProviderAccount("deepseek", { name: "Work", apiKey: KEY }, configDir);
  saveProviderBaseUrl(second, "https://gateway.example/v1", configDir);
  const fetchImpl = modelsFetch(liveModels("deepseek-chat"));
  const h = await start(accountModelSource(fetchImpl), { fetch: fetchImpl });
  const session = await h.newSession();
  const before = configUpdates(h).length;
  expect(JSON.stringify(session.result)).toContain(`${second}/`);

  expect((await call(h, M.providersDisconnect, { providerId: second })).result).toEqual({ sharedEnvWith: [] });
  const config = loadShellConfig(configDir);
  expect(config.providerAccounts?.[second]).toBeUndefined();
  expect(config.baseUrls?.[second]).toBeUndefined();
  expect(config.apiKeys?.["DEEPSEEK_API_KEY"]).toBe(FIRST);
  const rows = rowsOf(await call(h, M.providersList, {}));
  expect(rows.some((row) => row.id === second)).toBe(false);
  expect(rows.find((row) => row.id === "deepseek")?.connected).toBe(true);
  await h.waitFor(() => configUpdates(h).length > before);
  expect(optionsOf(configUpdates(h).at(-1) as Frame).some((option) => option.value.startsWith(`${second}/`))).toBe(false);
  expect(outbound(h)).not.toContain(KEY);
  expect(outbound(h)).not.toContain(FIRST);
});

/** ChatGPT's device-auth endpoints, never approving: the login waits until it is cancelled. */
function codexPendingDevice(): (input: string, init?: RequestInit) => Promise<Response> {
  return async (input) => {
    if (input.endsWith("/deviceauth/usercode")) return json(200, { device_auth_id: "device-secret", user_code: "CODE-22", interval: 1 });
    if (input.endsWith("/deviceauth/token")) return json(403, {});
    return json(500, { error: "unexpected" });
  };
}

test("accounts: a new codex account's login carries the new id; a concurrent login of the first runs beside it; cancel leaves nothing", async () => {
  const h = await start({}, { oauthFetch: codexPendingDevice(), sleep: () => new Promise((resolve) => setTimeout(resolve, 5)) });
  const added = h.request(M.providersLogin, { providerId: "openai-codex", newAccount: { name: "Team" } });
  const challenge = await h.waitFor((f) => f.method === M.providersLoginChallenge);
  expect(challenge.params).toMatchObject({ providerId: "openai-codex-2", accountOf: "openai-codex", userCode: "CODE-22" });
  expect(loadShellConfig(configDir).providerAccounts?.["openai-codex-2"]).toMatchObject({ type: "openai-codex", name: "Team" });

  // The first account may log in at the same time; its challenge is routed by its own id.
  const firstLogin = h.request(M.providersLogin, { providerId: "openai-codex" });
  const firstChallenge = await h.waitFor(
    (f) => f.method === M.providersLoginChallenge && (f.params as { providerId?: string } | undefined)?.providerId === "openai-codex",
  );
  expect((firstChallenge.params as { accountOf?: string }).accountOf).toBeUndefined();

  await call(h, M.providersLoginCancel, { loginId: (challenge.params as { loginId: string }).loginId });
  expect((await h.waitFor((f) => f.id === added && f.method === undefined)).result).toEqual({ outcome: "cancelled", providerId: "openai-codex-2" });
  const config = loadShellConfig(configDir);
  expect(config.providerAccounts ?? {}).toEqual({});
  expect(config.oauthGrants?.["openai-codex-2"]).toBeUndefined();

  await call(h, M.providersLoginCancel, { loginId: (firstChallenge.params as { loginId: string }).loginId });
  expect((await h.waitFor((f) => f.id === firstLogin && f.method === undefined)).result).toEqual({ outcome: "cancelled" });
  expect(outbound(h)).not.toContain("device-secret");
});

test("accounts: a new grok account's login saves the grant under its id only; a denied login leaves no account", async () => {
  const state = { grant: false, deny: false };
  const device = deviceFake(state);
  const h = await start({}, {
    oauthFetch: async (input, init) => (state.deny && !input.includes("/device/code") ? json(400, { error: "access_denied" }) : device(input, init)),
    sleep: async () => {
      state.grant = true;
    },
  });
  const id = h.request(M.providersLogin, { providerId: "grok", newAccount: {} });
  const challenge = await h.waitFor((f) => f.method === M.providersLoginChallenge);
  expect(challenge.params).toMatchObject({ providerId: "grok-2", accountOf: "grok" });
  expect((await h.waitFor((f) => f.id === id && f.method === undefined)).result).toEqual({ outcome: "connected", providerId: "grok-2" });
  expect(loadOAuthGrant("grok-2", configDir)?.access).toBe("grok-access-token");
  expect(loadOAuthGrant("grok", configDir)).toBeUndefined();
  expect(process.env["XAI_API_KEY"]).not.toBe("grok-access-token");
  const row = rowsOf(await call(h, M.providersList, {})).find((entry) => entry.id === "grok-2");
  expect(row).toMatchObject({ label: "grok-2", accountOf: "grok", connected: true });

  state.grant = false;
  state.deny = true;
  const denied = await call(h, M.providersLogin, { providerId: "grok", newAccount: { name: "Spare" } });
  expect(denied.result).toMatchObject({ outcome: "failed", providerId: "grok-3" });
  expect(loadShellConfig(configDir).providerAccounts?.["grok-3"]).toBeUndefined();
  expect(Object.keys(loadShellConfig(configDir).providerAccounts ?? {})).toEqual(["grok-2"]);
  expect(outbound(h)).not.toContain("grok-access-token");
});

test("accounts: a custom provider cannot take an account's id or one an account could be given", async () => {
  const second = addProviderAccount("deepseek", { name: "Work" }, configDir);
  const h = await start({}, { fetch: modelsFetch(liveModels("local-1")) });
  for (const name of [second, "deepseek-7", "openai-codex-3"]) {
    const reply = await call(h, M.providersConnect, { custom: { name, baseUrl: "http://127.0.0.1:8123/v1" } });
    expect(reply.result).toMatchObject({ ok: false });
    expect((reply.result as { error: string }).error).toContain("account");
  }
  // The same rule as the TUI wizard's: case does not matter (ARC-W1-F-001).
  for (const name of [second.toUpperCase(), "DeepSeek-7"]) {
    const reply = await call(h, M.providersConnect, { custom: { name, baseUrl: "http://127.0.0.1:8123/v1" } });
    expect(reply.result).toMatchObject({ ok: false });
    expect((reply.result as { error: string }).error).toContain("account");
  }
  expect(existsSync(path.join(configDir, "llm-providers.json"))).toBe(false);
  // A name that only looks numbered is still a custom provider's to take.
  expect((await call(h, M.providersConnect, { custom: { name: "my-gateway-2", baseUrl: "http://127.0.0.1:8123/v1" } })).result).toMatchObject({ ok: true });
});

test("accounts: a new account's endpoint is saved under its own id even when it equals the first account's; the first account's stays", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  saveProviderBaseUrl("deepseek", "https://gw.example", configDir);
  const seen: Fetched[] = [];
  const h = await start({}, { fetch: modelsFetch(liveModels("deepseek-chat"), seen) });

  // The same endpoint the first account uses (LOG-W2-F-008): still the NEW account's own.
  const same = await call(h, M.providersConnect, {
    providerId: "deepseek", method: "api-key", apiKey: KEY, baseUrl: "https://gw.example", newAccount: {},
  });
  expect(same.result).toMatchObject({ ok: true, providerId: "deepseek-2" });
  expect(seen.filter((s) => s.authorization === `Bearer ${KEY}`).map((s) => s.url)).toEqual(["https://gw.example/v1/models"]);

  // Another endpoint: saved under the new id, never under the type (the first account's).
  seen.length = 0;
  const other = await call(h, M.providersConnect, {
    providerId: "deepseek", method: "api-key", apiKey: KEY, baseUrl: "https://second.example", newAccount: {},
  });
  expect(other.result).toMatchObject({ ok: true, providerId: "deepseek-3" });
  expect(seen.filter((s) => s.authorization === `Bearer ${KEY}`).map((s) => s.url)).toEqual(["https://second.example/v1/models"]);

  const config = loadShellConfig(configDir);
  expect(config.baseUrls).toEqual({
    deepseek: "https://gw.example",
    "deepseek-2": "https://gw.example",
    "deepseek-3": "https://second.example",
  });
  expect(outbound(h)).not.toContain(KEY);
});

test("accounts: a rejected key with an endpoint leaves the first account's endpoint as it was", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  saveProviderBaseUrl("deepseek", "https://first.example/v1", configDir);
  const h = await start({}, { fetch: modelsFetch((c) => (c.authorization === `Bearer ${KEY}` ? json(401, {}) : json(200, { data: [{ id: "deepseek-chat" }] }))) });
  const rejected = await call(h, M.providersConnect, {
    providerId: "deepseek", method: "api-key", apiKey: KEY, baseUrl: "https://gateway.example/v1", newAccount: {},
  });
  expect(rejected.result).toMatchObject({ ok: false, retry: "credential" });
  const config = loadShellConfig(configDir);
  expect(config.baseUrls).toEqual({ deepseek: "https://first.example/v1" });
  expect(config.providerAccounts ?? {}).toEqual({});
});

test("accounts: a new account's key is checked live BEFORE anything is saved, at the endpoint it will get (SEC-R2-W1-F-001)", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  // The first account's own endpoint is never the new account's.
  saveProviderBaseUrl("deepseek", "https://first.example", configDir);
  env["KERYX_DEEPSEEK_BASE_URL"] = "https://override.example";
  const atCheck: { url: string; accounts: unknown; endpoints: unknown }[] = [];
  const h = await start({}, {
    fetch: modelsFetch((c) => {
      if (c.authorization === `Bearer ${KEY}`) {
        const config = loadShellConfig(configDir);
        atCheck.push({ url: c.url, accounts: config.providerAccounts ?? {}, endpoints: config.baseUrls ?? {} });
      }
      return json(200, { data: [{ id: "deepseek-chat" }] });
    }),
  });

  // No endpoint given: the type's default under the type's env override.
  const plain = await call(h, M.providersConnect, { providerId: "deepseek", method: "api-key", apiKey: KEY, newAccount: { name: "Work" } });
  expect(plain.result).toMatchObject({ ok: true, providerId: "deepseek-2" });
  // An endpoint given: checked there, and nothing of the new account existed while it was checked.
  const gateway = await call(h, M.providersConnect, {
    providerId: "deepseek", method: "api-key", apiKey: KEY, baseUrl: "https://gw.example", newAccount: { name: "Lab" },
  });
  expect(gateway.result).toMatchObject({ ok: true, providerId: "deepseek-3" });
  expect(atCheck).toEqual([
    { url: "https://override.example/v1/models", accounts: {}, endpoints: { deepseek: "https://first.example" } },
    {
      url: "https://gw.example/v1/models",
      accounts: { "deepseek-2": expect.objectContaining({ name: "Work" }) },
      endpoints: { deepseek: "https://first.example" },
    },
  ]);
  const config = loadShellConfig(configDir);
  expect(config.providerAccounts?.["deepseek-3"]).toMatchObject({ type: "deepseek", name: "Lab", apiKey: KEY });
  expect(config.baseUrls).toEqual({ deepseek: "https://first.example", "deepseek-3": "https://gw.example" });
  expect(outbound(h)).not.toContain(KEY);
});

test("accounts: a new account whose check answers no models is refused and leaves nothing (TST-R2-W1-F-001)", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  const h = await start({}, { fetch: modelsFetch(() => json(200, { data: [] })) });
  const empty = await call(h, M.providersConnect, { providerId: "deepseek", method: "api-key", apiKey: KEY, newAccount: { name: "Work" } });
  expect(empty.result).toMatchObject({ ok: false });
  expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});

  // The gate itself, not the vendor's failure kind: a check answering no models and no failure is a refusal too.
  const spy = spyOn(providersCommands, "resolveModelsForPicker").mockImplementation(async () => ({ models: [], source: "live" }));
  try {
    const none = await call(h, M.providersConnect, { providerId: "deepseek", method: "api-key", apiKey: KEY, newAccount: { name: "Work" } });
    expect(none.result).toMatchObject({ ok: false });
    expect((none.result as { error: string }).error).toContain("no models returned");
  } finally {
    spy.mockRestore();
  }
  expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});
  expect(outbound(h)).not.toContain(KEY);
});

// Root ignores directory permissions; Windows has no POSIX modes.
const canLockFiles = process.getuid?.() !== 0 && process.platform !== "win32";

/**
 * Makes `auth.json` unwritable for real: it becomes a link into a read-only directory, so the
 * account layer's read still works and its write fails at the file system. Returns the undo.
 */
function lockAuthJson(): () => void {
  const locked = path.join(configDir, "locked");
  mkdirSync(locked);
  renameSync(shellConfigPath(configDir), path.join(locked, "auth.json"));
  symlinkSync(path.join(locked, "auth.json"), shellConfigPath(configDir));
  chmodSync(locked, 0o500);
  return () => chmodSync(locked, 0o700);
}

/** `updateShellConfig`, with the `nth` call (1-based) answered `"failed"` instead of running; `before` runs first. */
function failWriteNumber(nth: number, before: () => void = () => {}) {
  const original = shellConfigModule.updateShellConfig;
  let calls = 0;
  return spyOn(shellConfigModule, "updateShellConfig").mockImplementation((mutate, dir) => {
    calls += 1;
    if (calls !== nth) return original(mutate, dir);
    before();
    return "failed";
  });
}

test("accounts: a failed write of the new account's endpoint leaves no account, key or endpoint (SEC-R3-W2-F-001)", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  const h = await start({}, { fetch: modelsFetch(liveModels("deepseek-chat")) });
  // Write 1 is the account, write 2 its endpoint.
  const writes = failWriteNumber(2);
  try {
    const reply = await call(h, M.providersConnect, {
      providerId: "deepseek", method: "api-key", apiKey: KEY, baseUrl: "https://gw.example", newAccount: {},
    });
    expect(reply.result).toMatchObject({ ok: false });
    expect((reply.result as { error: string }).error).not.toContain("could not be removed");
    expect((reply.result as { providerId?: string }).providerId).toBeUndefined();
  } finally {
    writes.mockRestore();
  }
  const config = loadShellConfig(configDir);
  expect(config.providerAccounts ?? {}).toEqual({});
  expect(config.baseUrls?.["deepseek-2"]).toBeUndefined();
  expect(outbound(h)).not.toContain(KEY);
});

test.skipIf(!canLockFiles)(
  "accounts: a new account that cannot be finished, nor removed again, says it was left behind, in the account layer's words (TST-R3-W1-F-001)",
  async () => {
    env["DEEPSEEK_API_KEY"] = FIRST;
    const h = await start({}, { fetch: modelsFetch(liveModels("deepseek-chat")) });
    let unlock = () => {};
    // The endpoint write fails, and so does the removal after it: auth.json is read-only by then.
    const writes = failWriteNumber(2, () => {
      unlock = lockAuthJson();
    });
    try {
      const reply = await call(h, M.providersConnect, {
        providerId: "deepseek", method: "api-key", apiKey: KEY, baseUrl: "https://gw.example", newAccount: {},
      });
      expect(reply.result).toMatchObject({ ok: false });
      const error = (reply.result as { error: string }).error;
      expect(error).toContain("The unfinished account deepseek-2 could not be removed: could not remove deepseek-2: ");
      expect(error).not.toContain(KEY);
    } finally {
      writes.mockRestore();
      unlock();
    }
    expect(outbound(h)).not.toContain(KEY);
  },
);

test.skipIf(!canLockFiles)(
  "disconnect: a renamed first account whose name record cannot be removed is refused and keeps its key (TST-R3-W1-F-001)",
  async () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST, configDir);
    const h = await start({}, { fetch: modelsFetch(liveModels("deepseek-chat")) });
    expect((await call(h, M.providersRename, { providerId: "deepseek", name: "Main" })).result).toEqual({ ok: true });
    const unlock = lockAuthJson();
    try {
      const reply = await call(h, M.providersDisconnect, { providerId: "deepseek" });
      expect(reply.error?.code).toBe(-32602);
      expect(reply.error?.message).toContain("could not remove deepseek: ");
    } finally {
      unlock();
    }
    const config = loadShellConfig(configDir);
    expect(config.apiKeys?.["DEEPSEEK_API_KEY"]).toBe(FIRST);
    expect(config.providerAccounts?.["deepseek"]).toMatchObject({ name: "Main" });
    expect(outbound(h)).not.toContain(FIRST);
  },
);

async function waitUntil(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("the condition did not become true in time");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test("accounts: ending the connection during a new account's device login removes the account at once (LOG-R2-W4-F-002)", async () => {
  const notifications: { method: string; params: unknown }[] = [];
  const handlers = createProvidersHandlers({
    configDir,
    env,
    oauthFetch: codexPendingDevice(),
    sleep: () => new Promise((resolve) => setTimeout(resolve, 5)),
    searchController: () => {
      throw new Error("no search controller in this test");
    },
    requireInitialized: () => {},
    notify: (method, params) => notifications.push({ method, params }),
    onProvidersChanged: () => {},
  });
  const login = handlers.requests[M.providersLogin]?.({ providerId: "openai-codex", newAccount: { name: "Team" } });
  await waitUntil(() => notifications.some((n) => n.method === M.providersLoginChallenge));
  expect(loadShellConfig(configDir).providerAccounts?.["openai-codex-2"]).toMatchObject({ name: "Team" });

  handlers.close();
  // Nothing awaited: a process that exits right after `close` must not leave the record behind.
  expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});
  expect(await login).toMatchObject({ outcome: "cancelled" });
  expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});
});

test("accounts: a new account whose device login is running is neither listed nor open to connect, rename, test or disconnect (REG-R4-W4-F-001)", async () => {
  const h = await start({}, { oauthFetch: codexPendingDevice(), sleep: () => new Promise((resolve) => setTimeout(resolve, 5)) });
  const added = h.request(M.providersLogin, { providerId: "openai-codex", newAccount: { name: "Team" } });
  const challenge = await h.waitFor((f) => f.method === M.providersLoginChallenge);
  expect(loadShellConfig(configDir).providerAccounts?.["openai-codex-2"]).toMatchObject({ name: "Team" });

  expect(rowsOf(await call(h, M.providersList, {})).map((row) => row.id)).not.toContain("openai-codex-2");
  const id = "openai-codex-2";
  const refusals = [
    await call(h, M.providersRename, { providerId: id, name: "Other" }),
    await call(h, M.providersDisconnect, { providerId: id }),
    await call(h, M.providersTest, { providerId: id }),
    await call(h, M.providersConnect, { providerId: id, method: "api-key", apiKey: KEY }),
  ];
  for (const reply of refusals) expect(reply.error?.code).toBe(-32602);
  // The refused calls changed nothing: the account is still the login's own, under its own name.
  expect(loadShellConfig(configDir).providerAccounts?.[id]).toMatchObject({ name: "Team" });

  await call(h, M.providersLoginCancel, { loginId: (challenge.params as { loginId: string }).loginId });
  expect((await h.waitFor((f) => f.id === added && f.method === undefined)).result).toMatchObject({ outcome: "cancelled" });
  expect(outbound(h)).not.toContain(KEY);
});
test("accounts: a new account given its type's default endpoint, or the type's env override, saves no endpoint of its own (TST-R4-W4-F-002)", async () => {
  const defaultUrl = (OPENAI_COMPAT_PROVIDERS.find((entry) => entry.name === "deepseek") as { baseUrl: string }).baseUrl;
  const seen: Fetched[] = [];
  const h = await start({}, { fetch: modelsFetch(liveModels("deepseek-chat"), seen) });
  const byDefault = await call(h, M.providersConnect, { providerId: "deepseek", method: "api-key", apiKey: KEY, baseUrl: defaultUrl, newAccount: {} });
  expect(byDefault.result).toMatchObject({ ok: true, providerId: "deepseek-2" });
  expect(seen.some((s) => s.authorization === `Bearer ${KEY}` && s.url.startsWith(defaultUrl))).toBe(true);
  expect(loadShellConfig(configDir).baseUrls?.["deepseek-2"]).toBeUndefined();

  // The type's env override is the endpoint such an account gets by default, so it is not saved either.
  env["KERYX_DEEPSEEK_BASE_URL"] = "https://override.example";
  const byOverride = await call(h, M.providersConnect, {
    providerId: "deepseek", method: "api-key", apiKey: KEY, baseUrl: "https://override.example", newAccount: {},
  });
  expect(byOverride.result).toMatchObject({ ok: true, providerId: "deepseek-3" });
  expect(loadShellConfig(configDir).baseUrls?.["deepseek-3"]).toBeUndefined();

  // Another endpoint is the account's own and is saved.
  const other = await call(h, M.providersConnect, {
    providerId: "deepseek", method: "api-key", apiKey: KEY, baseUrl: "https://second.example", newAccount: {},
  });
  expect(other.result).toMatchObject({ ok: true, providerId: "deepseek-4" });
  expect(loadShellConfig(configDir).baseUrls?.["deepseek-4"]).toBe("https://second.example");
});
test("accounts: a new account of a locked-endpoint type ignores a client-chosen base URL (TST-R4-W4-F-001)", async () => {
  const seen: Fetched[] = [];
  const h = await start({}, { fetch: modelsFetch(liveModels("gpt-x"), seen) });
  const reply = await call(h, M.providersConnect, {
    providerId: "openai", method: "api-key", apiKey: KEY, baseUrl: "https://elsewhere.example", newAccount: {},
  });
  expect(reply.result).toMatchObject({ ok: true, providerId: "openai-2" });
  // The key went to the type's own endpoint only, and no endpoint was recorded for the account.
  const withKey = seen.filter((s) => s.authorization === `Bearer ${KEY}`);
  expect(withKey.length).toBeGreaterThan(0);
  for (const call of withKey) expect(call.url).not.toContain("elsewhere.example");
  expect(loadShellConfig(configDir).baseUrls?.["openai-2"]).toBeUndefined();
  expect(outbound(h)).not.toContain(KEY);
});
test("accounts: list — an account that took the name of a custom provider is the account's row, not the custom one's (TST-R4-W4-F-003)", async () => {
  const id = addProviderAccount("deepseek", { name: "Work", apiKey: KEY }, configDir);
  expect(id).toBe("deepseek-2");
  // A custom provider with the same name arrives later (a hand-edited file); the account owns the id.
  writeFileSync(
    path.join(configDir, "llm-providers.json"),
    JSON.stringify({
      schemaVersion: 1,
      providers: { "deepseek-2": { name: "deepseek-2", baseUrl: "http://127.0.0.1:8123/v1", models: ["local-1"] } },
    }),
  );
  // The fixture is a file the loader accepts, so the custom entry really exists beside the account.
  expect(loadCustomCompatProviders(configDir).map((entry) => entry.name)).toEqual(["deepseek-2"]);
  const h = await start({}, { fetch: modelsFetch(liveModels("deepseek-chat")) });
  const rows = rowsOf(await call(h, M.providersList, {})) as (Row & { authMethods: string[] })[];
  const matching = rows.filter((row) => row.id === id);
  expect(matching).toHaveLength(1);
  expect(matching[0]).toMatchObject({ accountOf: "deepseek", label: "Work", connected: true, authMethods: ["api-key"] });
});
test("accounts: a further account's type endpoint override is read from the host env, not process.env (LOG-R4-W1-F-002)", async () => {
  const second = addProviderAccount("deepseek", { name: "Work", apiKey: KEY }, configDir);
  env["KERYX_DEEPSEEK_BASE_URL"] = "https://host-override.example";
  expect(process.env["KERYX_DEEPSEEK_BASE_URL"]).toBeUndefined();
  const seen: Fetched[] = [];
  const h = await start({}, { fetch: modelsFetch(liveModels("deepseek-chat"), seen) });
  expect((await call(h, M.providersTest, { providerId: second })).result).toMatchObject({ ok: true });
  expect(seen.filter((s) => s.authorization === `Bearer ${KEY}`).map((s) => s.url)).toEqual(["https://host-override.example/v1/models"]);
});
test("accounts: a further account's key check goes to its own endpoint, not to an override keyed by its id (TST-R5-W3-F-001)", async () => {
  const second = addProviderAccount("deepseek", { name: "Work", apiKey: "sk-second-account-OLD-KEY-6" }, configDir);
  // The override env key is per account id: it would redirect the check if the account's entry did not already carry its endpoint.
  env["KERYX_DEEPSEEK_2_BASE_URL"] = "https://id-override.example";
  const seen: Fetched[] = [];
  const h = await start({}, { fetch: modelsFetch(liveModels("deepseek-chat"), seen) });
  const reply = await call(h, M.providersConnect, { providerId: second, method: "api-key", apiKey: KEY });
  expect(reply.result).toMatchObject({ ok: true });
  const urls = seen.filter((s) => s.authorization === `Bearer ${KEY}`).map((s) => s.url);
  expect(urls.length).toBeGreaterThan(0);
  for (const url of urls) expect(url).not.toContain("id-override.example");
});
test("accounts: a failed reconnect of a further account never asks for a base URL it would ignore (LOG-R3-W6-F-001)", async () => {
  const second = addProviderAccount("deepseek", { name: "Work", apiKey: "sk-second-account-OLD-KEY-5" }, configDir);
  const h = await start({}, {
    fetch: modelsFetch(() => {
      throw new Error("connect ECONNREFUSED");
    }),
  });
  const reply = await call(h, M.providersConnect, { providerId: second, method: "api-key", apiKey: KEY, baseUrl: "https://moved.example/v1" });
  expect(reply.result).toMatchObject({ ok: false });
  expect((reply.result as { retry?: string }).retry).toBeUndefined();
  // The endpoint stays as it was: a key replacement never changes it.
  expect(loadShellConfig(configDir).baseUrls?.[second]).toBeUndefined();
  expect(outbound(h)).not.toContain(KEY);
});

test("accounts: new-account gates answer with their own refusal before anything is saved or fetched", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  const seen: Fetched[] = [];
  const h = await start({}, { fetch: modelsFetch(liveModels("deepseek-chat"), seen) });

  // A new account connects with "api-key" only.
  const keyless = await call(h, M.providersConnect, { providerId: "deepseek", method: "none", newAccount: {} });
  expect(keyless.error?.code).toBe(-32602);

  // A device-code-only type takes no key, for a new account either.
  const codex = await call(h, M.providersConnect, { providerId: "openai-codex", method: "api-key", apiKey: KEY, newAccount: {} });
  expect(codex.result).toEqual({ ok: false, error: "ChatGPT / Codex does not take an API key" });

  // A blank key is asked for again, without a live check.
  const blank = await call(h, M.providersConnect, { providerId: "deepseek", method: "api-key", apiKey: "   ", newAccount: {} });
  expect(blank.result).toEqual({ ok: false, error: "An API key is required.", retry: "credential" });

  // A type with no device login is refused before an account exists: the reply names no account.
  const login = await call(h, M.providersLogin, { providerId: "deepseek", newAccount: {} });
  expect(login.result).toMatchObject({ outcome: "failed" });
  expect((login.result as { providerId?: string }).providerId).toBeUndefined();
  expect(h.frames.some((f) => f.method === M.providersLoginChallenge)).toBe(false);

  expect(seen).toEqual([]);
  expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});

  // A blank name is no name: the account is named its id.
  const unnamed = await call(h, M.providersConnect, { providerId: "deepseek", method: "api-key", apiKey: KEY, newAccount: { name: "   " } });
  expect(unnamed.result).toMatchObject({ ok: true, providerId: "deepseek-2" });
  expect(loadShellConfig(configDir).providerAccounts?.["deepseek-2"]?.name).toBe("deepseek-2");
  expect(outbound(h)).not.toContain(KEY);
});

test("accounts: replacing a key that answers no models keeps the old key", async () => {
  const OLD = "sk-second-account-OLD-KEY-3";
  const second = addProviderAccount("deepseek", { name: "Work", apiKey: OLD }, configDir);
  const h = await start({}, { fetch: modelsFetch(() => json(200, { data: [] })) });
  const reply = await call(h, M.providersConnect, { providerId: second, method: "api-key", apiKey: KEY });
  expect(reply.result).toMatchObject({ ok: false });
  expect((reply.result as { error: string }).error).toContain("Work");
  expect(loadShellConfig(configDir).providerAccounts?.[second]?.apiKey).toBe(OLD);
});

test("accounts: replacing a locked-endpoint account's key never asks for a base URL", async () => {
  const second = addProviderAccount("openai", { name: "Lab", apiKey: "sk-openai-OLD-KEY-4" }, configDir);
  const h = await start({}, {
    fetch: modelsFetch(() => {
      throw new Error("connect ECONNREFUSED");
    }),
  });
  const reply = await call(h, M.providersConnect, { providerId: second, method: "api-key", apiKey: KEY });
  expect(reply.result).toMatchObject({ ok: false });
  expect((reply.result as { retry?: string }).retry).toBeUndefined();
  expect(outbound(h)).not.toContain(KEY);
});

test("accounts: list — a further account is connected by its own credential only, with its type's sign-in methods", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  const keyless = addProviderAccount("deepseek", { name: "Empty" }, configDir);
  const grok = addProviderAccount("grok", { name: "Lab", apiKey: KEY }, configDir);
  const h = await start({}, { fetch: modelsFetch(liveModels("local-1")) });
  expect((await call(h, M.providersConnect, { custom: { name: "my-gateway", baseUrl: "http://127.0.0.1:8123/v1" } })).result).toMatchObject({ ok: true });

  const rows = rowsOf(await call(h, M.providersList, {}));
  const byId = new Map(rows.map((row) => [row.id, row as Row & { authMethods: string[] }]));
  // The first account's key is set, and still does not connect the key-less second account.
  expect(byId.get(keyless)).toMatchObject({ accountOf: "deepseek", connected: false });
  expect(byId.get("deepseek")).toMatchObject({ connected: true, nextAccountId: "deepseek-3" });
  expect(byId.get(grok)?.authMethods).toEqual(["device-code", "api-key"]);
  expect(byId.get(grok)?.connected).toBe(true);
  // Only a connected accountable type offers another account.
  expect(byId.get("openai")?.connected).toBe(false);
  expect(byId.get("openai")?.nextAccountId).toBeUndefined();
  expect(byId.get("my-gateway")?.connected).toBe(true);
  expect(byId.get("my-gateway")?.nextAccountId).toBeUndefined();
  expect(outbound(h)).not.toContain(KEY);
  expect(outbound(h)).not.toContain(FIRST);
});

test("accounts: list — every row names its type's label, a renamed first account included", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  const second = addProviderAccount("deepseek", { name: "Work", apiKey: KEY }, configDir);
  // A gemini account's own fallback label is its id: only the type branch names it (TST-R2-W1-F-005).
  const gemini = addProviderAccount("gemini", { apiKey: KEY }, configDir);
  // A running Ollama is detected with no label: only the type branch names it (TST-R2-W4-F-002).
  const fetchImpl = (async (input: string | URL | Request) =>
    String(input).endsWith("/api/tags") ? json(200, { models: [{ name: "qwen3:8b" }] }) : json(200, { data: [{ id: "deepseek-chat" }] })) as typeof fetch;
  const h = await start({}, { fetch: fetchImpl });
  expect((await call(h, M.providersRename, { providerId: "deepseek", name: "Main" })).result).toEqual({ ok: true });
  const rows = rowsOf(await call(h, M.providersList, {})) as (Row & { typeLabel?: string })[];
  expect(rows.find((row) => row.id === "deepseek")).toMatchObject({ label: "Main", typeLabel: "DeepSeek" });
  expect(rows.find((row) => row.id === second)).toMatchObject({ label: "Work", typeLabel: "DeepSeek", accountOf: "deepseek" });
  expect(rows.find((row) => row.id === "anthropic")?.typeLabel).toBe("Anthropic");
  expect(rows.find((row) => row.id === "gemini")?.typeLabel).toBe("Google Gemini");
  expect(rows.find((row) => row.id === gemini)).toMatchObject({ label: gemini, typeLabel: "Google Gemini", accountOf: "gemini" });
  expect(rows.find((row) => row.id === "ollama")).toMatchObject({ connected: true, typeLabel: "Ollama" });
});

test("accounts: a gemini account is found by its type for test and rename", async () => {
  const second = addProviderAccount("gemini", { apiKey: KEY }, configDir);
  const h = await start({}, { fetch: modelsFetch(liveModels("gemini-x")) });
  const tested = await call(h, M.providersTest, { providerId: second });
  expect(tested.error).toBeUndefined();
  expect(tested.result).toMatchObject({ ok: false });
  expect((await call(h, M.providersRename, { providerId: second, name: "Personal" })).result).toEqual({ ok: true });
  expect(outbound(h)).not.toContain(KEY);
});

test("accounts: test of a further account never repeats its own stored key", async () => {
  env["DEEPSEEK_API_KEY"] = FIRST;
  const second = addProviderAccount("deepseek", { name: "Work", apiKey: KEY }, configDir);
  // A gateway that repeats the credential it was sent in its error.
  const h = await start({}, { fetch: modelsFetch((c) => json(401, { error: `Incorrect API key provided: ${c.authorization?.replace("Bearer ", "")}` })) });
  const reply = await call(h, M.providersTest, { providerId: second });
  expect(reply.result).toMatchObject({ ok: false });
  expect((reply.result as { error: string }).error).toContain("[redacted]");
  expect(outbound(h)).not.toContain(KEY);
});

test("login: every login echoes the client's requestId in its challenge, a new account's and a type's own", async () => {
  const state = { grant: false };
  const h = await start({}, { oauthFetch: deviceFake(state), sleep: () => new Promise((resolve) => setTimeout(resolve, 5)) });
  const id = h.request(M.providersLogin, { providerId: "grok", requestId: "dialog-1", newAccount: {} });
  const challenge = await h.waitFor((f) => f.method === M.providersLoginChallenge);
  expect(challenge.params).toMatchObject({ providerId: "grok-2", accountOf: "grok", requestId: "dialog-1" });
  await call(h, M.providersLoginCancel, { loginId: (challenge.params as { loginId: string }).loginId });
  expect((await h.waitFor((f) => f.id === id && f.method === undefined)).result).toEqual({ outcome: "cancelled", providerId: "grok-2" });

  const own = h.request(M.providersLogin, { providerId: "grok", requestId: "dialog-2" });
  const ownChallenge = await h.waitFor((f) => f.method === M.providersLoginChallenge && (f.params as { providerId?: string }).providerId === "grok");
  expect(ownChallenge.params).toMatchObject({ providerId: "grok", requestId: "dialog-2" });
  expect((ownChallenge.params as { accountOf?: string }).accountOf).toBeUndefined();
  await call(h, M.providersLoginCancel, { loginId: (ownChallenge.params as { loginId: string }).loginId });
  await h.waitFor((f) => f.id === own && f.method === undefined);

  // A login without one sends none.
  const plain = h.request(M.providersLogin, { providerId: "grok" });
  const third = await h.waitFor(
    (f) => f.method === M.providersLoginChallenge && f !== ownChallenge && (f.params as { providerId?: string }).providerId === "grok",
  );
  expect((third.params as { requestId?: string }).requestId).toBeUndefined();
  await call(h, M.providersLoginCancel, { loginId: (third.params as { loginId: string }).loginId });
  await h.waitFor((f) => f.id === plain && f.method === undefined);
  expect((await call(h, M.providersLogin, { providerId: "grok", requestId: 7 })).error?.code).toBe(-32602);
  expect((await call(h, M.providersLoginCancel, {})).error?.code).toBe(-32602);
  expect((await call(h, M.providersLoginCancel, { requestId: 7 })).error?.code).toBe(-32602);
});

/**
 * A device-code transport whose FIRST device-code request hangs until `release()`, ignoring the abort:
 * the login it serves has no challenge (so no loginId) and keeps running for a while after a cancel.
 * `asked` settles once that request was made.
 */
function stalledFirstDeviceCode(state: { grant: boolean }): {
  fetch: (input: string, init?: RequestInit) => Promise<Response>;
  asked: Promise<void>;
  release: () => void;
} {
  const device = deviceFake(state);
  let markAsked!: () => void;
  const asked = new Promise<void>((resolve) => {
    markAsked = resolve;
  });
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let codes = 0;
  return {
    asked,
    release: () => release(),
    fetch: async (input, init) => {
      if (input.includes("/device/code") && ++codes === 1) {
        markAsked();
        await released;
      }
      return device(input, init);
    },
  };
}

const challengeOf = (h: ShellHarness, requestId: string): Frame | undefined =>
  h.frames.find((f) => f.method === M.providersLoginChallenge && (f.params as { requestId?: string }).requestId === requestId);

test("login_cancel by requestId ends a type's own login before its challenge, and a retry right away is accepted (LOG-R2-W6-F-001)", async () => {
  const stalled = stalledFirstDeviceCode({ grant: false });
  const h = await start({}, { oauthFetch: stalled.fetch, sleep: () => new Promise((resolve) => setTimeout(resolve, 5)) });
  const abandoned = h.request(M.providersLogin, { providerId: "grok", requestId: "dialog-old" });
  await stalled.asked;
  expect((await call(h, M.providersLoginCancel, { requestId: "dialog-old" })).result).toEqual({});

  // The abandoned login has not unwound yet, and still the retry is accepted.
  const retry = h.request(M.providersLogin, { providerId: "grok", requestId: "dialog-new" });
  const challenge = await h.waitFor((f) => f.method === M.providersLoginChallenge);
  expect(challenge.params).toMatchObject({ providerId: "grok", requestId: "dialog-new" });

  // The vendor answers the abandoned login late: it sends no challenge and answers cancelled.
  stalled.release();
  expect((await h.waitFor((f) => f.id === abandoned && f.method === undefined)).result).toEqual({ outcome: "cancelled" });
  expect(challengeOf(h, "dialog-old")).toBeUndefined();

  await call(h, M.providersLoginCancel, { loginId: (challenge.params as { loginId: string }).loginId });
  expect((await h.waitFor((f) => f.id === retry && f.method === undefined)).result).toEqual({ outcome: "cancelled" });
  expect(loadOAuthGrant("grok", configDir)).toBeUndefined();
  // A cancel naming no login that runs is a no-op.
  expect((await call(h, M.providersLoginCancel, { requestId: "dialog-old" })).result).toEqual({});
});

test("login_cancel by requestId ends a further account's login before its challenge; a retry right away is accepted (LOG-R2-W6-F-001)", async () => {
  const second = addProviderAccount("grok", { name: "Lab" }, configDir);
  const stalled = stalledFirstDeviceCode({ grant: false });
  const h = await start({}, { oauthFetch: stalled.fetch, sleep: () => new Promise((resolve) => setTimeout(resolve, 5)) });
  const abandoned = h.request(M.providersLogin, { providerId: second, requestId: "reconnect-old" });
  await stalled.asked;
  await call(h, M.providersLoginCancel, { requestId: "reconnect-old" });
  const retry = h.request(M.providersLogin, { providerId: second, requestId: "reconnect-new" });
  const challenge = await h.waitFor((f) => f.method === M.providersLoginChallenge);
  expect(challenge.params).toMatchObject({ providerId: second, accountOf: "grok", requestId: "reconnect-new" });
  stalled.release();
  expect((await h.waitFor((f) => f.id === abandoned && f.method === undefined)).result).toEqual({ outcome: "cancelled" });
  await call(h, M.providersLoginCancel, { requestId: "reconnect-new" });
  expect((await h.waitFor((f) => f.id === retry && f.method === undefined)).result).toEqual({ outcome: "cancelled" });
  // The account itself stays: only a new account's failed login removes it.
  expect(loadShellConfig(configDir).providerAccounts?.[second]).toMatchObject({ type: "grok", name: "Lab" });
});

test("login_cancel by requestId ends a new account's login before its challenge and leaves no account (LOG-R2-W6-F-001)", async () => {
  const stalled = stalledFirstDeviceCode({ grant: false });
  const h = await start({}, { oauthFetch: stalled.fetch, sleep: () => new Promise((resolve) => setTimeout(resolve, 5)) });
  const abandoned = h.request(M.providersLogin, { providerId: "grok", requestId: "add-old", newAccount: { name: "Team" } });
  await stalled.asked;
  await call(h, M.providersLoginCancel, { requestId: "add-old" });
  stalled.release();
  expect((await h.waitFor((f) => f.id === abandoned && f.method === undefined)).result).toEqual({ outcome: "cancelled", providerId: "grok-2" });
  expect(challengeOf(h, "add-old")).toBeUndefined();
  expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});
});

/** A search-provider controller over an in-memory store: what the dialog drives. */
function fakeSearch(calls: { connect: unknown[][] }): SearchProviderController {
  const connectedIds = new Set<string>(["duckduckgo"]);
  let active = "duckduckgo";
  const descriptors = [
    { id: "duckduckgo", displayName: "DuckDuckGo", credentialSchema: { required: false, secret: true } },
    { id: "brave", displayName: "Brave Search", credentialSchema: { required: true, secret: true } },
  ];
  return {
    configurable: () => descriptors,
    selectable: () => descriptors.filter((d) => connectedIds.has(d.id)),
    active: () => descriptors.find((d) => d.id === active),
    connect: async (id: string, fields: unknown, credential: string | undefined, options: unknown) => {
      calls.connect.push([id, fields, credential, options]);
      if (credential === "wrong") return { ok: false, reason: "invalid-credential" };
      connectedIds.add(id);
      return { ok: true, active: false, servesPages: false };
    },
    select: async (id: string) => {
      if (!connectedIds.has(id)) return { ok: false, reason: "not-connected" };
      active = id;
      return { ok: true };
    },
  } as unknown as SearchProviderController;
}

test("search providers: list, connect (key never echoed, not activated), select", async () => {
  const calls = { connect: [] as unknown[][] };
  const h = await start({ searchController: fakeSearch(calls) });
  const listed = (await call(h, M.searchProvidersList, {})).result as { providers: Record<string, unknown>[] };
  expect(listed.providers).toEqual([
    { id: "duckduckgo", label: "DuckDuckGo", connected: true, selected: true, needsKey: false },
    { id: "brave", label: "Brave Search", connected: false, selected: false, needsKey: true },
  ]);

  expect((await call(h, M.searchProvidersConnect, { providerId: "brave" })).result).toMatchObject({ ok: false });
  expect((await call(h, M.searchProvidersConnect, { providerId: "brave", apiKey: "wrong" })).result).toMatchObject({
    ok: false,
    error: expect.stringContaining("rejected"),
  });
  expect((await call(h, M.searchProvidersSelect, { providerId: "brave" })).result).toMatchObject({ ok: false });
  expect((await call(h, M.searchProvidersConnect, { providerId: "brave", apiKey: KEY })).result).toEqual({ ok: true });
  expect(calls.connect.at(-1)).toEqual(["brave", {}, KEY, { activate: false }]);
  expect((await call(h, M.searchProvidersSelect, { providerId: "brave" })).result).toEqual({ ok: true });
  const after = (await call(h, M.searchProvidersList, {})).result as { providers: { id: string; selected: boolean }[] };
  expect(after.providers.find((p) => p.id === "brave")?.selected).toBe(true);
  expect((await call(h, M.searchProvidersSelect, { providerId: "nope" })).error?.code).toBe(-32602);
  expect(outbound(h)).not.toContain(KEY);
});

test("the editor profile does not serve them, and the shell profile advertises them", async () => {
  const editor = shellHarness({ profile: "editor" });
  open.push(editor);
  await editor.initialize();
  expect((await call(editor, M.providersList, {})).error?.code).toBe(-32601);

  const h = await start();
  const info = await call(h, "_keryx/info", {});
  const extensions = (info.result as { extensions: string[] }).extensions;
  for (const method of [
    M.providersList,
    M.providersTest,
    M.providersDisconnect,
    M.providersConnect,
    M.providersLogin,
    M.providersLoginCancel,
    M.providersLoginChallenge,
    M.searchProvidersList,
    M.searchProvidersConnect,
    M.searchProvidersSelect,
  ]) {
    expect(extensions).toContain(method);
  }
});

test("a request before initialize is refused", async () => {
  const h = shellHarness({ serverOptions: { providers: { configDir, env } } });
  open.push(h);
  const reply = await call(h, M.providersList, {});
  expect(reply.error?.code).toBe(-32600);
});

// Flow 550 (review testing-practices F-007): `/reasoning` with no argument names the model's own default, read from
// the store this session was given (`shellConfigDir`, a temp dir here — never the real one), the store the turn reads
// too; what the model gets comes from the session's provider; and an ACP level is never said to be saved globally.
test("/reasoning: the model tier from the session's store, the provider's answer, and no 'saved' line", async () => {
  await setModelCapabilityField("test", "test-model", { path: "reasoning.defaultEffort", value: "high" }, configDir);
  const recording = recordingProvider([textRound("ok")]);
  const provider: ProviderPort = {
    ...recording.provider,
    reasoningEffortSent: (_modelId, level) => (level === "off" ? { kind: "not-sent", reason: "off" } : { kind: "sent", level }),
  };
  const h = await start({ provider, turnSettings: { reasoningEffort: "low", reasoningEffortSource: "global" } });
  const { sessionId } = await h.newSession();

  const shown = await call(h, M.command, { sessionId, name: "reasoning", args: "" });
  expect(shown.result?.["text"]).toBe(
    "Reasoning effort: high (this model's own default). test/test-model gets high. Set with /reasoning <off|minimal|low|medium|high|xhigh|max>.\n",
  );
  await driveTurn(h, sessionId, "hello");
  expect(recording.requests.map((request) => request.options?.reasoning)).toEqual(["high"]);

  const set = await call(h, M.command, { sessionId, name: "reasoning", args: "max" });
  expect(set.result?.["text"]).toBe("Reasoning effort: max, from the next turn (this session only). test/test-model gets max.\n");
  expect(set.result?.["text"]).not.toContain("saved as the global default");
  const again = await call(h, M.command, { sessionId, name: "reasoning", args: "" });
  expect(again.result?.["text"]).toContain("Reasoning effort: max (set for this session).");
});

// Flow 550 (review regression RR-002, testing-practices F-002): every ACP view of the level says what the next turn
// sends, and a session `/reasoning` is marked as the session's own choice, so it outranks the model's default on the wire.
test("/status, the model option's _meta and /settings show the level the turn sends; a session /reasoning outranks the model default", async () => {
  const savedEnv = process.env.KERYX_REASONING_EFFORT;
  delete process.env.KERYX_REASONING_EFFORT;
  try {
    shellConfigModule.saveShellConfig({ reasoningEffort: "low" }, configDir);
    await setModelCapabilityField("test", "test-model", { path: "reasoning.defaultEffort", value: "high" }, configDir);
    const recording = recordingProvider([textRound("ok"), textRound("ok")]);
    const h = await start({ provider: recording.provider, turnSettings: { reasoningEffort: "low", reasoningEffortSource: "global" } });
    const created = await h.newSession();
    const { sessionId } = created;
    const text = async (name: string, args = ""): Promise<string> => String((await call(h, M.command, { sessionId, name, args })).result?.["text"]);

    expect(created.result["configOptions"]).toContainEqual(expect.objectContaining({ id: "model", _meta: { keryx: { reasoningEffort: "high" } } }));
    expect(await text("status")).toContain("Reasoning effort: high (this model's own default)");
    const settingsRow = (await text("settings")).split("\n").find((line) => line.includes("/reasoning"));
    expect(settingsRow).toContain("high");
    expect(settingsRow).toContain("this model's own default");
    await driveTurn(h, sessionId, "hello");

    expect(await text("reasoning", "low")).toContain("Reasoning effort: low, from the next turn");
    expect(await text("status")).toContain("Reasoning effort: low\n");
    await driveTurn(h, sessionId, "again");
    expect(recording.requests.map((request) => request.options?.reasoning)).toEqual(["high", "low"]);
  } finally {
    if (savedEnv === undefined) delete process.env.KERYX_REASONING_EFFORT;
    else process.env.KERYX_REASONING_EFFORT = savedEnv;
  }
});

// Flow 550 (review architecture-w2 F-002, testing-practices-w1 F-002): ACP decides the level its views name with the rule
// the turn's request goes by (`decideTurnReasoningEffort`), from the pair the turn hands its loop. For each tier the
// shell's resolution can carry, with and without a model default, `/reasoning`, `/status` and the model option's
// `_meta` name what the next request sends. The rows are what `commands/acp.ts` can produce (env, global, default, or
// nothing named: `{}`); ACP's own session tier is `/reasoning <level>`, driven by the test after the table.
const REASONING_TIERS = [
  { tier: "unnamed", turnSettings: {} },
  { tier: "env", turnSettings: { reasoningEffort: "medium", reasoningEffortSource: "env" } },
  { tier: "global", turnSettings: { reasoningEffort: "low", reasoningEffortSource: "global" } },
  { tier: "default", turnSettings: { reasoningEffort: "off", reasoningEffortSource: "default" } },
] as const satisfies readonly { tier: string; turnSettings: { reasoningEffort?: string; reasoningEffortSource?: string } }[];

for (const { tier, turnSettings } of REASONING_TIERS) {
  for (const modelDefault of [undefined, "high"] as const) {
    test(`ACP views name the level the turn sends: ${tier} tier, ${modelDefault === undefined ? "no model default" : `model default ${modelDefault}`}`, async () => {
      if (modelDefault !== undefined) {
        await setModelCapabilityField("test", "test-model", { path: "reasoning.defaultEffort", value: modelDefault }, configDir);
      }
      const recording = recordingProvider([textRound("ok")]);
      const h = await start({ provider: recording.provider, turnSettings });
      const created = await h.newSession();
      const { sessionId } = created;
      const text = async (name: string): Promise<string> => String((await call(h, M.command, { sessionId, name, args: "" })).result?.["text"]);
      const options = created.result["configOptions"] as { id: string; _meta?: { keryx?: { reasoningEffort?: string } } }[];

      const meta = options.find((option) => option.id === "model")?._meta?.keryx?.reasoningEffort;
      const status = /^Reasoning effort: (\S+)/m.exec(await text("status"))?.[1];
      const reasoning = /^Reasoning effort: (\S+) \(([^)]+)\)/.exec(await text("reasoning"));
      await driveTurn(h, sessionId, "hello");
      const sent = recording.requests[0]?.options?.reasoning ?? "off";

      const named: string | undefined = "reasoningEffort" in turnSettings ? turnSettings.reasoningEffort : undefined;
      expect(sent).toBe(modelDefault ?? named ?? "off");
      expect({ meta, status, reasoning: reasoning?.[1] }).toEqual({ meta: sent, status: sent, reasoning: sent });
      expect(reasoning?.[2]).toBe(modelDefault !== undefined ? "this model's own default" : "keryx shell's saved setting or KERYX_REASONING_EFFORT");
    });
  }
}

// Flow 550 (review testing-practices-w1 F-002): ACP's session tier is `/reasoning <level>` (`reasoningOverrides`), the
// only way a session choice reaches turnSettings here. Driven through the ACP path with and without a model default,
// then the views and the level sent agree on the choice, which outranks the model's default.
for (const modelDefault of [undefined, "high"] as const) {
  test(`/reasoning medium through ACP: views and the level sent agree, ${modelDefault === undefined ? "no model default" : `model default ${modelDefault}`}`, async () => {
    if (modelDefault !== undefined) {
      await setModelCapabilityField("test", "test-model", { path: "reasoning.defaultEffort", value: modelDefault }, configDir);
    }
    const recording = recordingProvider([textRound("ok")]);
    const h = await start({ provider: recording.provider, turnSettings: {} });
    const { sessionId } = await h.newSession();
    const text = async (name: string, args = ""): Promise<string> => String((await call(h, M.command, { sessionId, name, args })).result?.["text"]);

    expect(await text("reasoning", "medium")).toContain("Reasoning effort: medium, from the next turn (this session only).");
    const metaUpdate = h.frames
      .map((frame) => frame.params?.update as { _meta?: { keryx?: { reasoningEffort?: string } } } | undefined)
      .filter((update) => update?._meta?.keryx?.reasoningEffort !== undefined)
      .at(-1);
    expect(metaUpdate?._meta?.keryx?.reasoningEffort).toBe("medium");
    expect(await text("status")).toContain("Reasoning effort: medium\n");
    expect(await text("reasoning")).toContain("Reasoning effort: medium (set for this session).");
    await driveTurn(h, sessionId, "hello");
    expect(recording.requests.map((request) => request.options?.reasoning)).toEqual(["medium"]);
  });
}

// Flow 550 (review performance-w1 F-001): config options are built for every session on each provider change. The
// model option's `_meta` reads the model's default through a cache keyed on the store's stamp, so while the store is
// unchanged that fan-out loads no profile, and a write to the store is read on the next build.
test("the model option's _meta loads no profile on a provider change while the store is unchanged, and reads a store write", async () => {
  await setModelCapabilityField("test", "test-model", { path: "reasoning.defaultEffort", value: "high" }, configDir);
  const connected = { value: false };
  const h = await start(
    { ...movingModelSource(connected, acpModelChoice("groq", "llama-x")), turnSettings: { reasoningEffort: "low", reasoningEffortSource: "global" } },
    { fetch: modelsFetch(liveModels("llama-x")) },
  );
  const sessions = [await h.newSession(), await h.newSession(), await h.newSession()];
  const metaOf = (frame: Frame) =>
    (frame.params?.update as unknown as { configOptions: { _meta?: { keryx?: { reasoningEffort?: string } } }[] }).configOptions[0]?._meta?.keryx?.reasoningEffort;
  const loads = spyOn(capabilityResolveModule, "loadModelCapabilityProfile");
  const testModelLoads = () => loads.mock.calls.filter(([providerId, modelId]) => providerId === "test" && modelId === "test-model").length;
  try {
    const before = configUpdates(h).length;
    connected.value = true;
    expect((await call(h, M.providersConnect, { providerId: "groq", method: "api-key", apiKey: KEY })).result).toMatchObject({ ok: true });
    await h.waitFor(() => configUpdates(h).length >= before + sessions.length);
    expect(testModelLoads()).toBe(0);
    expect(configUpdates(h).slice(before).map(metaOf)).toEqual(["high", "high", "high"]);

    await setModelCapabilityField("test", "test-model", { path: "reasoning.defaultEffort", value: "medium" }, configDir);
    const written = configUpdates(h).length;
    connected.value = false;
    await call(h, M.providersDisconnect, { providerId: "groq" });
    await h.waitFor(() => configUpdates(h).length >= written + sessions.length);
    expect(configUpdates(h).slice(written).map(metaOf)).toEqual(["medium", "medium", "medium"]);
    // One load for the three sessions on the one model.
    expect(testModelLoads()).toBe(1);
  } finally {
    loads.mockRestore();
  }
});

test("reasoning updates only its session while provider discovery is pending, superseded, or unavailable", async () => {
  const initial = [acpModelChoice("test", "test-model"), acpModelChoice("test", "first")];
  const fresh = [acpModelChoice("test", "test-model"), acpModelChoice("test", "latest")];
  let releaseOld!: (choices: AcpModelChoice[]) => void;
  const old = new Promise<AcpModelChoice[]>(resolve => { releaseOld = resolve; });
  let listings = 0;
  const h = await start({
    models: {
      choices: async () => {
        switch (++listings) {
          case 1: return initial;
          case 2: return old;
          case 3: return fresh;
          default: throw new Error("Catalog offline");
        }
      },
      bind: async () => "No binding needed",
    },
    turnSettings: { reasoningEffort: "medium" },
  }, { fetch: modelsFetch(liveModels("glm-x")) });
  const first = await h.newSession();
  const second = await h.newSession();
  expect(first.result["configOptions"]).toContainEqual(expect.objectContaining({
    id: "model", _meta: { keryx: { reasoningEffort: "medium" } },
  }));
  const connect = () => call(h, M.providersConnect, { providerId: "zai", method: "api-key", apiKey: KEY });
  try {
    expect((await connect()).result).toMatchObject({ ok: true });
    expect(listings).toBe(2);
    const update = { sessionUpdate: "session_info_update", _meta: { keryx: { reasoningEffort: "high" } } };
    const changed = await call(h, M.command, { sessionId: first.sessionId, name: "reasoning", args: "high" });
    // Flow 550 (AC7): the fixture provider cannot say what it sends, so the reply adds no support line.
    expect(changed.result?.["text"]).toBe("Reasoning effort: high, from the next turn (this session only).\n");
    expect(h.frames.filter(frame => updateOf(frame)._meta?.keryx?.["reasoningEffort"]).map(frame => frame.params))
      .toEqual([{ sessionId: first.sessionId, update }]);
    expect(configUpdates(h)).toEqual([]);

    await call(h, M.providersDisconnect, { providerId: "zai" });
    await h.waitFor(() => configUpdates(h).length === 2);
    for (const frame of configUpdates(h)) {
      expect(modelValues(frame)).toEqual(fresh.map(choice => choice.value));
      const effort = frame.params?.sessionId === second.sessionId ? "medium" : "high";
      expect(frame.params?.update).toMatchObject({ configOptions: [{ _meta: { keryx: { reasoningEffort: effort } } }] });
    }
    releaseOld(initial);
    expect((await connect()).result).toMatchObject({ ok: true });
    expect(listings).toBe(4);
    const prompt = h.prompt(second.sessionId, "/reasoning low");
    expect((await h.waitFor(frame => frame.id === prompt)).result?.["stopReason"]).toBe("end_turn");
    expect(listings).toBe(4);
    expect(configUpdates(h)).toHaveLength(2);
    expect(h.frames.some(frame => frame.params?.sessionId === second.sessionId &&
      updateOf(frame)._meta?.keryx?.["reasoningEffort"] === "low")).toBe(true);
  } finally {
    releaseOld(initial);
  }
});
