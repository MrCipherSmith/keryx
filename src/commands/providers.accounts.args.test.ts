// Flow 542 fix round 4, lane D: the argument and failure paths of the account
// CLI that the first suites left unpinned. A value-less --name (LOG-R3-W7-F-001,
// LOG-R2-W7-F-002), the redaction of a key a vendor quotes back
// (TST-R3-W4-F-001), the three argument-shape gates (TST-R3-W4-F-002,
// TST-R3-W1-F-002), the `threw` and leftover branches of a new-account login
// (TST-R3-W4-F-003), the candidate-key probe without an env key
// (SEC-R3-W1-F-002) and the name records of a shared-key disconnect
// (LOG-R3-W7-F-004). Temp config dirs and injected fetches: no network, no TTY.
import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadOAuthGrant, saveOAuthGrant } from "../lib/oauth/grants";
import { addProviderAccount, listProviderAccounts, ownAccountCredential, providerAccountName, renameProviderAccount } from "../lib/provider-accounts";
import { loadShellConfig, saveApiKey, shellConfigPath } from "../lib/shell-config";
import { authCommand, type AuthCommandDeps } from "./auth";
import { disconnectProvider, modelsForCandidateKey, providersCommand, type ProvidersCommandDeps } from "./providers";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    try {
      chmodSync(path.join(root, "locked"), 0o700);
    } catch {
      // not every test locks a directory
    }
    rmSync(root, { recursive: true, force: true });
  }
});

function configDir(): string {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-providers-args-"));
  roots.push(root);
  return root;
}

interface Captured {
  out: string;
  err: string;
  exitCode: number;
}

async function capture(run: () => Promise<void>): Promise<Captured> {
  const out: string[] = [];
  const err: string[] = [];
  const log = console.log;
  const error = console.error;
  const before = process.exitCode;
  process.exitCode = 0;
  console.log = (...args: unknown[]) => {
    out.push(args.map(String).join(" "));
  };
  console.error = (...args: unknown[]) => {
    err.push(args.map(String).join(" "));
  };
  try {
    await run();
  } finally {
    console.log = log;
    console.error = error;
  }
  const exitCode = Number(process.exitCode ?? 0);
  process.exitCode = before ?? 0;
  return { out: out.join("\n"), err: err.join("\n"), exitCode };
}

function jwt(accountId: string): string {
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: accountId }, exp: Math.floor(Date.now() / 1000) + 3600 };
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}

type LoginFetch = NonNullable<AuthCommandDeps["fetch"]>;

function codexLoginFetch(access: string): LoginFetch {
  return async (url) => {
    if (url.endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "device", user_code: "CODE", interval: 1 });
    if (url.endsWith("/deviceauth/token")) return Response.json({ authorization_code: "code", code_verifier: "verifier" });
    if (url.endsWith("/oauth/token")) return Response.json({ access_token: access, expires_in: 3600 });
    return Response.json({ error: "unexpected" }, { status: 500 });
  };
}

function loginDeps(dir: string, fetch: LoginFetch, extra: Partial<AuthCommandDeps> = {}): AuthCommandDeps {
  return { dir, fetch, sleep: async () => {}, openUrl: () => {}, ...extra };
}

/** A fetch that counts its calls and always accepts. */
function countingFetch(): { fetch: typeof fetch; calls: () => number } {
  let calls = 0;
  const fn = async (): Promise<Response> => {
    calls += 1;
    return Response.json({ data: [{ id: "deepseek-chat" }] });
  };
  return { fetch: fn as unknown as typeof fetch, calls: () => calls };
}

function keyReader(key: string): { deps: Partial<ProvidersCommandDeps>; reads: () => number } {
  let reads = 0;
  return {
    deps: {
      stdinIsTTY: false,
      readKey: async () => {
        reads += 1;
        return key;
      },
    },
    reads: () => reads,
  };
}

describe("a --name with no value is refused, never dropped (LOG-R3-W7-F-001, LOG-R2-W7-F-002)", () => {
  for (const args of [
    ["add", "deepseek", "--name"],
    ["add", "deepseek", "--name", "--key-stdin"],
    ["add", "deepseek", "--key-stdin", "--name"],
  ]) {
    test(`keryx providers ${args.join(" ")} saves nothing and reads no key`, async () => {
      const dir = configDir();
      const { fetch, calls } = countingFetch();
      const keys = keyReader("sk-test-only-unused");

      const result = await capture(() => providersCommand(args, { dir, env: {}, fetch, ...keys.deps }));

      expect(result.exitCode).toBe(1);
      expect(result.err).toContain("--name needs a value");
      expect(result.out).toBe("");
      expect(calls()).toBe(0);
      expect(keys.reads()).toBe(0);
      expect(listProviderAccounts(dir)).toEqual([]);
    });
  }

  for (const args of [
    ["login", "openai-codex", "--new", "--name"],
    ["login", "openai-codex", "--name"],
    ["login", "openai-codex", "--name", "--new"],
  ]) {
    test(`keryx auth ${args.join(" ")} starts no login and creates no account`, async () => {
      const dir = configDir();
      let called = 0;
      const fetch: LoginFetch = async (url) => {
        called += 1;
        return codexLoginFetch(jwt("account-other"))(url);
      };

      const result = await capture(() => authCommand(args, loginDeps(dir, fetch)));

      expect(result.exitCode).toBe(1);
      expect(result.err).toContain("--name needs a value");
      expect(called).toBe(0);
      expect(listProviderAccounts(dir)).toEqual([]);
    });
  }

  test("an explicit empty name (--name=) is still refused by the name rules, not by this gate", async () => {
    const dir = configDir();
    const { fetch } = countingFetch();
    const result = await capture(() =>
      providersCommand(["add", "deepseek", "--name=", "--key-stdin"], { dir, env: {}, fetch, ...keyReader("sk-test-only").deps }),
    );
    expect(result.exitCode).toBe(1);
    expect(result.err).not.toContain("--name needs a value");
    expect(listProviderAccounts(dir)).toEqual([]);
  });
});

describe("a rejected key is never echoed back (TST-R3-W4-F-001)", () => {
  test("a vendor error that quotes the key is printed with [key] in its place", async () => {
    const dir = configDir();
    const key = "sk-test-only-leaky-0123456789";
    const fetch = (async () =>
      Response.json({ error: { message: `Incorrect API key provided: ${key}` } }, { status: 401 })) as unknown as typeof globalThis.fetch;

    const result = await capture(() =>
      providersCommand(["add", "deepseek", "--key-stdin"], { dir, env: {}, fetch, ...keyReader(key).deps }),
    );

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("Incorrect API key provided: [key]");
    expect(result.err).toContain("No account was saved");
    expect(`${result.out}\n${result.err}`).not.toContain(key);
    expect(listProviderAccounts(dir)).toEqual([]);
  });
});

describe("argument-shape gates of the new account surface (TST-R3-W4-F-002, TST-R3-W1-F-002)", () => {
  test("`auth login <type> <extra> --new` is refused before any login runs", async () => {
    const dir = configDir();
    let called = 0;
    const fetch: LoginFetch = async (url) => {
      called += 1;
      return codexLoginFetch(jwt("account-other"))(url);
    };

    const result = await capture(() => authCommand(["login", "openai-codex", "Work", "--new"], loginDeps(dir, fetch)));

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("Usage: keryx auth login");
    expect(called).toBe(0);
    expect(listProviderAccounts(dir)).toEqual([]);
    expect(loadShellConfig(dir).providerAccounts).toBeUndefined();
  });

  test("`auth login <type> --name X` without --new is refused, not dropped", async () => {
    const dir = configDir();
    let called = 0;
    const fetch: LoginFetch = async (url) => {
      called += 1;
      return codexLoginFetch(jwt("account-other"))(url);
    };

    const result = await capture(() => authCommand(["login", "openai-codex", "--name", "Work"], loginDeps(dir, fetch)));

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("--name names a new account: use it with --new");
    expect(called).toBe(0);
    expect(loadOAuthGrant("openai-codex", dir)).toBeUndefined();
    expect(listProviderAccounts(dir)).toEqual([]);
  });

  test("`providers add <type> <extra>` is refused with the usage line and saves nothing", async () => {
    const dir = configDir();
    const { fetch, calls } = countingFetch();
    const keys = keyReader("sk-test-only-unused");

    const result = await capture(() => providersCommand(["add", "deepseek", "grok", "--key-stdin"], { dir, env: {}, fetch, ...keys.deps }));

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("Usage: keryx providers add <type>");
    expect(calls()).toBe(0);
    expect(keys.reads()).toBe(0);
    expect(listProviderAccounts(dir)).toEqual([]);
  });
});

describe("a new-account login that throws, or whose cleanup fails (TST-R3-W4-F-003)", () => {
  test("a login that throws removes the account again and rethrows the error", async () => {
    const dir = configDir();
    // `loginDeviceCode` answers its own failures as a result; what rejects is the setup around it,
    // here a signal that is not an AbortSignal (`AbortSignal.any` throws a TypeError).
    const deps = loginDeps(dir, codexLoginFetch(jwt("account-work")), { signal: "not a signal" as unknown as AbortSignal });

    await expect(capture(() => authCommand(["login", "openai-codex", "--new", "--name", "Work"], deps))).rejects.toBeInstanceOf(TypeError);

    expect(loadShellConfig(dir).providerAccounts ?? {}).toEqual({});
    expect(loadShellConfig(dir).oauthGrants ?? {}).toEqual({});
  });

  // Root ignores directory permissions; Windows has no POSIX modes.
  test.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "an account that could not be removed again is named, with the command that removes it",
    async () => {
      const dir = configDir();
      const locked = path.join(dir, "locked");
      // auth.json becomes a link into a directory made read-only while the login
      // waits, so the removal after the failed login cannot write.
      const fetch: LoginFetch = async (url) => {
        if (url.endsWith("/deviceauth/usercode")) {
          mkdirSync(locked);
          renameSync(shellConfigPath(dir), path.join(locked, "auth.json"));
          symlinkSync(path.join(locked, "auth.json"), shellConfigPath(dir));
          chmodSync(locked, 0o500);
          return Response.json({ device_auth_id: "device", user_code: "CODE", interval: 1 });
        }
        // A hard failure: a 403 on the token poll would mean "not approved yet" and keep polling.
        return Response.json({ error: "server_error" }, { status: 500 });
      };

      const result = await capture(() => authCommand(["login", "openai-codex", "--new"], loginDeps(dir, fetch)));

      expect(result.exitCode).toBe(1);
      expect(result.err).toContain("openai-codex-2 could not be removed");
      expect(result.err).toContain("keryx providers remove openai-codex-2 --yes");
      expect(result.err).toContain("500");
    },
  );

  test.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "a throwing login whose cleanup fails reports the leftover and still rethrows",
    async () => {
      const dir = configDir();
      const locked = path.join(dir, "locked");
      // The signal getter runs once the account exists: lock the store, then fail the setup.
      const deps = loginDeps(dir, codexLoginFetch(jwt("account-work")));
      Object.defineProperty(deps, "signal", {
        get(): AbortSignal {
          // Read more than once by the command: lock the store the first time only.
          if (!existsSync(locked)) {
            mkdirSync(locked);
            renameSync(shellConfigPath(dir), path.join(locked, "auth.json"));
            symlinkSync(path.join(locked, "auth.json"), shellConfigPath(dir));
            chmodSync(locked, 0o500);
          }
          return "not a signal" as unknown as AbortSignal;
        },
      });
      const err: string[] = [];
      const log = console.error;
      console.error = (...args: unknown[]) => {
        err.push(args.map(String).join(" "));
      };
      const before = process.exitCode;
      try {
        await expect(authCommand(["login", "openai-codex", "--new"], deps)).rejects.toBeInstanceOf(TypeError);
      } finally {
        console.error = log;
      }
      const exitCode = Number(process.exitCode ?? 0);
      process.exitCode = before ?? 0;

      expect(exitCode).toBe(1);
      expect(err.join("\n")).toContain("keryx providers remove openai-codex-2 --yes");
    },
  );
});

describe("modelsForCandidateKey keeps its own contract (SEC-R3-W1-F-002)", () => {
  test("a type row with no env key probes nothing and never answers with another key's list", async () => {
    const requests: string[] = [];
    const fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(new Headers(init?.headers).get("authorization") ?? "");
      return Response.json({ data: [{ id: "deepseek-chat" }] });
    }) as unknown as typeof globalThis.fetch;
    const firstAccountKey = "sk-test-only-first-account";

    const result = await modelsForCandidateKey(
      fetch,
      { name: "deepseek", models: ["curated"], baseUrl: "https://api.deepseek.test/v1" },
      "sk-test-only-candidate",
      { DEEPSEEK_API_KEY: firstAccountKey },
    );

    expect(requests).toEqual([]);
    expect(result.source).not.toBe("live");
    expect(result.models).toEqual([]);
    expect(result.failure).toBeDefined();
  });
});

describe("disconnecting a first account clears the names of the providers sharing its key (LOG-R3-W7-F-004)", () => {
  test("a renamed zai-coding loses its name record with the shared ZAI_API_KEY", () => {
    const dir = configDir();
    saveApiKey("ZAI_API_KEY", "sk-test-only-zai", dir);
    renameProviderAccount("zai-coding", "Coding plan", dir);
    expect(providerAccountName("zai-coding", dir)).toBe("Coding plan");

    const result = disconnectProvider("zai", {}, dir);

    expect(result).toMatchObject({ ok: true, kind: "saved-api-key", sharedWith: ["zai-coding"] });
    expect(loadShellConfig(dir).providerAccounts?.["zai-coding"]).toBeUndefined();
    expect(providerAccountName("zai-coding", dir)).toBe("zai-coding");
  });

  // The further-account claim is pinned by the next test; this one checks only an unrelated provider's grant (TST-R5-W4-F-001).
  test("an unrelated provider's saved grant is never touched by it", () => {
    const dir = configDir();
    saveApiKey("ZAI_API_KEY", "sk-test-only-zai", dir);
    saveOAuthGrant("grok", { method: "device-code", access: "test-only", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);

    disconnectProvider("zai", {}, dir);

    expect(loadOAuthGrant("grok", dir)?.access).toBe("test-only");
  });

  test("a further account of the key-sharing type keeps its record and its own key (TST-R4-W1-F-003)", () => {
    const dir = configDir();
    saveApiKey("ZAI_API_KEY", "sk-test-only-zai", dir);
    const further = addProviderAccount("zai", { name: "Second", apiKey: "sk-test-only-zai-second" }, dir);

    disconnectProvider("zai", {}, dir);

    expect(loadShellConfig(dir).providerAccounts?.[further]).toBeDefined();
    expect(providerAccountName(further, dir)).toBe("Second");
    expect(ownAccountCredential(further, dir)?.value).toBe("sk-test-only-zai-second");
  });
});
