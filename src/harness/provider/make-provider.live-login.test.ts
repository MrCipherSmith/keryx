// A provider built from a saved login keeps answering after its access token expires (soak run, 2026-12-21: the
// assistant chat got `HTTP 403: The OAuth2 access token could not be validated` hours after it started).
// Temp config dirs and a fake fetch only.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadOAuthGrant, saveOAuthGrant } from "../../lib/oauth/grants";
import { addProviderAccount } from "../../lib/provider-accounts";
import { applySavedApiKeys } from "../../lib/shell-config";
import { makeProvider } from "./make-provider";
import type { NormalizedEvent, NormalizedRequest } from "./types";

const HOUR = 3_600_000;
const textStream = readFileSync(path.join(import.meta.dir, "openai/fixtures/text-stream.SYNTHETIC.sse"), "utf8");

let dir: string;
let savedEnv: string | undefined;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-live-login-"));
  savedEnv = process.env.XAI_API_KEY;
  delete process.env.XAI_API_KEY;
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  if (savedEnv === undefined) delete process.env.XAI_API_KEY;
  else process.env.XAI_API_KEY = savedEnv;
});

function login(access: string, expiresIn: number, account = "grok", refresh: string | undefined = `${access}-refresh`): void {
  saveOAuthGrant(account, {
    method: "device-code",
    access,
    ...(refresh !== undefined ? { refresh } : {}),
    expires: Date.now() + expiresIn,
    obtainedAt: new Date().toISOString(),
  }, dir);
}

interface Wire {
  fetch: typeof fetch;
  /** The bearer of every model request, in order. */
  bearers: (string | null)[];
  /** The refresh token of every token request, in order. */
  refreshes: (string | null)[];
}
function wire(token: () => Response | Promise<Response> = () => Response.json({ access_token: "renewed", refresh_token: "next", expires_in: 21_600 })): Wire {
  const bearers: (string | null)[] = [];
  const refreshes: (string | null)[] = [];
  const fn = async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const form = new URLSearchParams(typeof init?.body === "string" && !init.body.startsWith("{") ? init.body : "");
    if (form.get("grant_type") === "refresh_token") {
      refreshes.push(form.get("refresh_token"));
      return token();
    }
    bearers.push(new Headers(init?.headers).get("authorization"));
    return new Response(textStream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  return { fetch: Object.assign(fn, { preconnect: () => {} }) as typeof fetch, bearers, refreshes };
}

function build(net: Wire, credential: string, account = "grok") {
  return makeProvider(account, "grok-4", { fetch: net.fetch, configDir: dir, env: { XAI_API_KEY: credential } });
}

const request: NormalizedRequest = {
  providerId: "grok",
  modelId: "grok-4",
  systemInstruction: "fixture",
  messages: [{ role: "user", content: "hello" }],
  budget: { maxOutputTokens: 32, runReservation: 32 },
  stream: true,
  requestId: "live-1",
  parentRunId: "live-1",
};
async function ask(provider: ReturnType<typeof makeProvider>, signal?: AbortSignal): Promise<NormalizedEvent["error"]> {
  let error: NormalizedEvent["error"];
  for await (const event of provider.stream(request, { attemptId: "a", ...(signal !== undefined ? { signal } : {}) })) error ??= event.error;
  return error;
}

describe("a provider built from a saved login", () => {
  test("renews the token that expired while it lived, once, and saves it", async () => {
    login("first", HOUR);
    const net = wire();
    const provider = build(net, "first");
    await ask(provider);
    login("first", -1);
    await ask(provider);
    await ask(provider);
    expect(net.bearers).toEqual(["Bearer first", "Bearer renewed", "Bearer renewed"]);
    expect(net.refreshes).toEqual(["first-refresh"]);
    expect(loadOAuthGrant("grok", dir)?.refresh).toBe("next");
  });

  test("requests running at once share one refresh", async () => {
    login("first", -1);
    const net = wire();
    await Promise.all([ask(build(net, "first")), ask(build(net, "first")), ask(build(net, "first"))]);
    expect(net.refreshes).toHaveLength(1);
    expect(net.bearers).toEqual(["Bearer renewed", "Bearer renewed", "Bearer renewed"]);
  });

  test("uses a token another process saved, without a refresh of its own", async () => {
    login("first", HOUR);
    const net = wire();
    const provider = build(net, "first");
    login("from-elsewhere", HOUR);
    await ask(provider);
    expect(net.bearers).toEqual(["Bearer from-elsewhere"]);
    expect(net.refreshes).toEqual([]);
  });

  test("a revoked login ends the request with the command that signs in again, and no token in the text", async () => {
    login("first", -1);
    const net = wire(() => Response.json({ error: "invalid_grant", error_description: "refresh token revoked" }, { status: 400 }));
    const error = await ask(build(net, "first"));
    expect(error?.kind).toBe("authentication");
    expect(error?.retryable).toBe(false);
    expect(error?.message).toContain("refresh token revoked");
    expect(error?.message).toContain("keryx auth login grok");
    expect(error?.message).not.toContain("first");
    expect(net.bearers).toEqual([]);
  });

  test("an expired login with no refresh token says so", async () => {
    login("first", HOUR);
    const net = wire();
    const provider = build(net, "first");
    saveOAuthGrant("grok", { method: "device-code", access: "first", expires: Date.now() - 1, obtainedAt: new Date().toISOString() }, dir);
    const error = await ask(provider);
    expect(error?.kind).toBe("authentication");
    expect(error?.message).toContain("holds no refresh token");
  });

  test("no network for the refresh is retryable, not a refused login", async () => {
    login("first", -1);
    const error = await ask(build(wire(() => { throw new TypeError("offline"); }), "first"));
    expect(error?.kind).toBe("unavailable");
    expect(error?.retryable).toBe(true);
  });

  test("a failed early refresh does not cost the request while the token is still good", async () => {
    login("first", 60_000);
    const net = wire(() => { throw new TypeError("offline"); });
    expect(await ask(build(net, "first"))).toBeUndefined();
    expect(net.refreshes).toHaveLength(1);
    expect(net.bearers).toEqual(["Bearer first"]);
  });

  test("cancelling while the login is being renewed cancels the request", async () => {
    login("first", -1);
    const stop = new AbortController();
    const net = wire(async () => {
      stop.abort();
      await Bun.sleep(20);
      return Response.json({ access_token: "renewed", expires_in: 21_600 });
    });
    expect((await ask(build(net, "first"), stop.signal))?.kind).toBe("cancelled");
    expect(net.bearers).toEqual([]);
    // The renewed login is still saved: a cancelled turn must not lose a rotated refresh token.
    await Bun.sleep(60);
    expect(loadOAuthGrant("grok", dir)?.access).toBe("renewed");
  });

  test("a second account renews its own login and leaves the first one's alone", async () => {
    login("first", HOUR);
    const second = addProviderAccount("grok", {}, dir);
    login("second", -1, second);
    const net = wire();
    await ask(build(net, "first", second));
    expect(net.refreshes).toEqual(["second-refresh"]);
    expect(net.bearers).toEqual(["Bearer renewed"]);
    expect(loadOAuthGrant("grok", dir)?.access).toBe("first");
  });
});

describe("the copy of a login's token in the env", () => {
  test("follows the login, so a provider built later is current too", async () => {
    login("first", HOUR);
    applySavedApiKeys(dir);
    expect(process.env.XAI_API_KEY).toBe("first");
    const net = wire();
    const provider = makeProvider("grok", "grok-4", { fetch: net.fetch, configDir: dir });
    login("first", -1);
    await ask(provider);
    expect(process.env.XAI_API_KEY).toBe("renewed");
  });

  test("a stale copy is still recognised as the login", async () => {
    login("first", HOUR);
    applySavedApiKeys(dir);
    login("from-elsewhere", HOUR);
    const net = wire();
    await ask(makeProvider("grok", "grok-4", { fetch: net.fetch, configDir: dir }));
    expect(net.bearers).toEqual(["Bearer from-elsewhere"]);
  });
});

test("an API key is sent as it is, whatever the saved login says", async () => {
  login("first", -1);
  const net = wire();
  await ask(build(net, "exported-key"));
  expect(net.bearers).toEqual(["Bearer exported-key"]);
  expect(net.refreshes).toEqual([]);
});
