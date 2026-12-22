import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveOAuthGrant } from "../lib/oauth/grants";
import { addProviderAccount } from "../lib/provider-accounts";
import { codexAccountsWithGrant, createLiveCodexModels, mergeLiveCodexModels, withLiveCodexModels } from "./live-codex-models";

const STUB = [{ name: "openai-codex", models: ["gpt-5.3-codex"] }, { name: "anthropic" }];

test("the live list replaces the stale curated codex list and leaves other providers alone", () => {
  const merged = mergeLiveCodexModels(STUB, ["gpt-6.1-sol", "gpt-6-luna"]);
  expect(merged).toEqual([
    { name: "openai-codex", models: ["gpt-6.1-sol", "gpt-6-luna"] },
    { name: "anthropic", models: [] },
  ]);
});

test("without a live list the detected catalogue is unchanged, and the provider set is never widened", () => {
  expect(mergeLiveCodexModels(STUB, undefined)[0]?.models).toEqual(["gpt-5.3-codex"]);
  expect(mergeLiveCodexModels([{ name: "anthropic" }], ["gpt-6-luna"])).toEqual([{ name: "anthropic", models: [] }]);
});

test("withLiveCodexModels awaits the fetch so a one-shot caller sees the live list", async () => {
  const live = createLiveCodexModels(undefined, {
    hasGrant: () => true,
    fetchModels: async () => ({ models: ["gpt-6.1-sol", "gpt-6-luna"], source: "live" }),
  });
  expect((await withLiveCodexModels(STUB, live))[0]?.models).toEqual(["gpt-6.1-sol", "gpt-6-luna"]);

  const offline = createLiveCodexModels(undefined, { hasGrant: () => true, fetchModels: async () => { throw new Error("offline"); } });
  expect((await withLiveCodexModels(STUB, offline))[0]?.models).toEqual(["gpt-5.3-codex"]);
});

test("a live fetch is cached; a failed or non-live one keeps the curated list", async () => {
  const live = createLiveCodexModels(undefined, {
    hasGrant: () => true,
    fetchModels: async () => ({ models: ["gpt-6.1-sol", "gpt-6-luna"], source: "live" }),
  });
  expect(live.models()).toBeUndefined();
  await live.start();
  expect(live.models()).toEqual(["gpt-6.1-sol", "gpt-6-luna"]);

  const failing = createLiveCodexModels(undefined, { hasGrant: () => true, fetchModels: async () => { throw new Error("offline"); } });
  await failing.start();
  expect(failing.models()).toBeUndefined();

  const fallback = createLiveCodexModels(undefined, { hasGrant: () => true, fetchModels: async () => ({ models: [], source: "fallback" }) });
  await fallback.start();
  expect(fallback.models()).toBeUndefined();

  let fetched = false;
  const noGrant = createLiveCodexModels(undefined, { hasGrant: () => false, fetchModels: async () => { fetched = true; return { models: ["x"], source: "live" }; } });
  await noGrant.start();
  expect(fetched).toBe(false);
});

test("live catalogue preserves metadata and records actual observation time", async () => {
  const before = Date.now();
  const live = createLiveCodexModels(undefined, {
    hasGrant: () => true,
    fetchModels: async () => ({ models: ["live-model"], source: "live" }),
  });
  const providers = [
    { name: "openai-codex", models: ["old"], observedAt: "2000-01-01T00:00:00.000Z" },
    { name: "other", models: ["model"], offline: true, observedAt: "2001-01-01T00:00:00.000Z" },
  ];
  const merged = await withLiveCodexModels(providers, live);
  expect(merged[1]).toEqual(providers[1]);
  const observedAt = (merged[0] as { observedAt?: string }).observedAt;
  expect(Date.parse(observedAt ?? "")).toBeGreaterThanOrEqual(before);
  expect(Date.parse(observedAt ?? "")).toBeLessThanOrEqual(Date.now());
  expect(merged[0]?.models).toEqual(["live-model"]);
  const failed = createLiveCodexModels(undefined, {
    hasGrant: () => true,
    fetchModels: async () => { throw new Error("offline"); },
  });
  expect(await withLiveCodexModels(providers, failed)).toEqual(providers);
});

// --- accounts (flow 542): the config dir and the account that answers --------------

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const REGISTRY_URL = "https://registry.npmjs.org/@openai%2Fcodex/latest";

function signIn(id: string, accountId: string, dir: string): void {
  const payload = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } })).toString("base64url");
  saveOAuthGrant(
    id,
    { method: "device-code", access: `header.${payload}.signature`, refresh: "refresh-test", expires: Date.now() + 3_600_000, accountId, obtainedAt: new Date().toISOString() },
    dir,
  );
}

/** Two codex accounts in a temp dir, both signed in; `answers` says what each ChatGPT account id gets from /models. */
function twoSignedInAccounts(): { dir: string; second: string } {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-live-codex-"));
  roots.push(dir);
  const second = addProviderAccount("openai-codex", {}, dir);
  signIn("openai-codex", "account-first", dir);
  signIn(second, "account-second", dir);
  return { dir, second };
}

async function withStubbedFetch<T>(answers: Record<string, Response | (() => Response)>, run: (askedAs: string[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch;
  const askedAs: string[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === REGISTRY_URL) return Response.json({ name: "@openai/codex", version: "0.159.2" });
    const account = new Headers(init?.headers).get("ChatGPT-Account-ID") ?? "";
    askedAs.push(account);
    const answer = answers[account];
    return typeof answer === "function" ? answer() : (answer ?? new Response("{}", { status: 500 })).clone();
  }) as typeof fetch;
  try {
    return await run(askedAs);
  } finally {
    globalThis.fetch = original;
  }
}

const LIVE_LIST = () => Response.json({ models: [{ slug: "gpt-live-a", visibility: "list" }, { slug: "gpt-live-b", visibility: "list" }] });

test("a revoked first account does not hide the live list: the next account with a grant answers (LOG-R3-W7-F-003)", async () => {
  const { dir } = twoSignedInAccounts();
  await withStubbedFetch({ "account-first": () => new Response("{}", { status: 401 }), "account-second": LIVE_LIST }, async (askedAs) => {
    const live = createLiveCodexModels(dir, { hasGrant: () => true });
    await live.start();
    expect(live.models()).toEqual(["gpt-live-a", "gpt-live-b"]);
    expect(askedAs).toEqual(["account-first", "account-second"]);
  });
});

test("the first account that answers live ends the search: later accounts are not asked", async () => {
  const { dir } = twoSignedInAccounts();
  await withStubbedFetch({ "account-first": LIVE_LIST, "account-second": LIVE_LIST }, async (askedAs) => {
    const live = createLiveCodexModels(dir, { hasGrant: () => true });
    await live.start();
    expect(live.models()).toEqual(["gpt-live-a", "gpt-live-b"]);
    expect(askedAs).toEqual(["account-first"]);
  });
});

test("when no account answers live the curated list stays", async () => {
  const { dir } = twoSignedInAccounts();
  const rejected = () => new Response("{}", { status: 401 });
  await withStubbedFetch({ "account-first": rejected, "account-second": rejected }, async (askedAs) => {
    const live = createLiveCodexModels(dir, { hasGrant: () => true });
    await live.start();
    expect(live.models()).toBeUndefined();
    expect(askedAs).toEqual(["account-first", "account-second"]);
  });
});

test("withLiveCodexModels fetches and merges in the config dir it is given (LOG-R3-W7-F-002)", async () => {
  const { dir, second } = twoSignedInAccounts();
  const rows = [{ name: "openai-codex", models: ["old"] }, { name: second, models: ["old"] }, { name: "anthropic" }];
  const saved = process.env["NODE_ENV"];
  const savedData = process.env["XDG_DATA_HOME"];
  // The ambient config dir is a fresh empty one, so no grant on the developer's machine (or left by another test) is read.
  const ambient = mkdtempSync(path.join(tmpdir(), "keryx-live-codex-ambient-"));
  roots.push(ambient);
  process.env["XDG_DATA_HOME"] = ambient;
  // The default grant check is off under test; this is the production path.
  process.env["NODE_ENV"] = "production";
  try {
    await withStubbedFetch({ "account-first": LIVE_LIST, "account-second": LIVE_LIST }, async () => {
      const merged = await withLiveCodexModels(rows, undefined, dir);
      expect(merged.map((row) => row.models)).toEqual([["gpt-live-a", "gpt-live-b"], ["gpt-live-a", "gpt-live-b"], []]);
    });
    // Without the dir the user's own (empty) config is read: nothing is fetched, nothing changes.
    await withStubbedFetch({ "account-first": LIVE_LIST, "account-second": LIVE_LIST }, async (askedAs) => {
      const merged = await withLiveCodexModels(rows);
      expect(merged.map((row) => row.models)).toEqual([["old"], ["old"], []]);
      expect(askedAs).toEqual([]);
    });
  } finally {
    if (saved === undefined) delete process.env["NODE_ENV"];
    else process.env["NODE_ENV"] = saved;
    if (savedData === undefined) delete process.env["XDG_DATA_HOME"];
    else process.env["XDG_DATA_HOME"] = savedData;
  }
});

test("a further account's row takes the live list when the merge is given its config dir", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-live-codex-merge-"));
  roots.push(dir);
  const second = addProviderAccount("openai-codex", {}, dir);
  const rows = [{ name: second, models: ["old"] }];
  expect(mergeLiveCodexModels(rows, ["live"], undefined, dir)[0]?.models).toEqual(["live"]);
  expect(mergeLiveCodexModels(rows, ["live"])[0]?.models).toEqual(["old"]);
});

test("only accounts that hold a grant are asked, in order (TST-R4-W1-F-002)", () => {
  const { dir, second } = twoSignedInAccounts();
  const unsigned = addProviderAccount("openai-codex", {}, dir);
  expect(codexAccountsWithGrant(dir)).toEqual(["openai-codex", second]);
  expect(codexAccountsWithGrant(dir)).not.toContain(unsigned);
});

test("a failure that is not tied to an account ends the search: the next account is not asked (LOG-R4-W1-F-001)", async () => {
  for (const down of [() => new Response("{}", { status: 503 }), () => new Response("{}", { status: 500 })]) {
    const { dir } = twoSignedInAccounts();
    await withStubbedFetch({ "account-first": down, "account-second": LIVE_LIST }, async (askedAs) => {
      const live = createLiveCodexModels(dir, { hasGrant: () => true });
      await live.start();
      expect(live.models()).toBeUndefined();
      expect(askedAs).toEqual(["account-first"]);
    });
  }
});

test("a 200 with no listable model still sends the search to the next account (TST-R5-W1-F-001)", async () => {
  const { dir } = twoSignedInAccounts();
  await withStubbedFetch({ "account-first": () => Response.json({ models: [] }), "account-second": LIVE_LIST }, async (askedAs) => {
    const live = createLiveCodexModels(dir, { hasGrant: () => true });
    await live.start();
    expect(live.models()).toEqual(["gpt-live-a", "gpt-live-b"]);
    expect(askedAs).toEqual(["account-first", "account-second"]);
  });
});

test("a rejected grant still sends the search to the next account (LOG-R4-W1-F-001 keeps LOG-R3-W7-F-003)", async () => {
  const { dir } = twoSignedInAccounts();
  await withStubbedFetch({ "account-first": () => new Response("{}", { status: 403 }), "account-second": LIVE_LIST }, async (askedAs) => {
    const live = createLiveCodexModels(dir, { hasGrant: () => true });
    await live.start();
    expect(live.models()).toEqual(["gpt-live-a", "gpt-live-b"]);
    expect(askedAs).toEqual(["account-first", "account-second"]);
  });
});
