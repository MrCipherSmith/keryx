// Flow 542 T8: the CLI account surface. `keryx providers add|rename` and
// `keryx auth login <type> --new` create and name further accounts; `list`,
// `status`, `test` and `remove` show them as `<id>  <name>  (<type>)` and carry
// `{ id, name, type }` in `--json`. A failed add — a key the live check rejects,
// a cancelled or failed device login — leaves nothing behind (AC9), and removing
// an account touches nothing of the first account (AC8). Temp config dirs, a
// fake fetch and the commands' own seams only: no network, no TTY, no browser.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadOAuthGrant, saveOAuthGrant } from "../lib/oauth/grants";
import {
  addProviderAccount,
  listProviderAccounts,
  providerAccountName,
  renameProviderAccount,
  validateAccountName,
} from "../lib/provider-accounts";
import { loadShellConfig, saveApiKey, saveProviderBaseUrl, saveProviderModelParams } from "../lib/shell-config";
import { loadModelProfiles, setModelProfileField } from "../harness/routing/model-profile";
import { authCommand, type AuthCommandDeps } from "./auth";
import { classifyProviderConnection, configuredProviders, disconnectProvider, providersCommand, type ProvidersCommandDeps } from "./providers";
import { furtherAccountHasCredential } from "../lib/provider-account-rules";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function configDir(): string {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-providers-accounts-"));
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

/** A `/models` endpoint that accepts only `validKeys`, recording every Authorization header. */
function modelsFetch(validKeys: readonly string[]): { fetch: typeof fetch; authorizations: string[] } {
  const authorizations: string[] = [];
  const fn = async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const header = new Headers(init?.headers).get("authorization") ?? "";
    authorizations.push(header);
    if (validKeys.includes(header.replace(/^Bearer /, ""))) {
      return Response.json({ data: [{ id: "deepseek-chat" }, { id: "deepseek-reasoner" }] });
    }
    return new Response("", { status: 401 });
  };
  return { fetch: fn as unknown as typeof fetch, authorizations };
}

/** `providers add` seams: no TTY, the key handed in as if piped on stdin. */
function keyFromStdin(key: string, extra: Partial<ProvidersCommandDeps> = {}): Partial<ProvidersCommandDeps> {
  return {
    stdinIsTTY: false,
    readKey: async (source) => {
      if (source !== "stdin") throw new Error(`unexpected key source ${source}`);
      return key;
    },
    ...extra,
  };
}

function jwt(accountId: string): string {
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: accountId }, exp: Math.floor(Date.now() / 1000) + 3600 };
  return `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
}

type LoginFetch = NonNullable<AuthCommandDeps["fetch"]>;

/** A ChatGPT device login that succeeds with `access`. */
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

describe("keryx providers add (API-key type)", () => {
  test("adds a second deepseek account from a key on stdin, checks it live with its own key, and never touches the first key", async () => {
    const dir = configDir();
    saveApiKey("DEEPSEEK_API_KEY", "sk-first", dir);
    const { fetch, authorizations } = modelsFetch(["sk-second"]);

    const result = await capture(() =>
      providersCommand(["add", "deepseek", "--key-stdin"], { dir, env: {}, fetch, ...keyFromStdin("sk-second\n") }),
    );

    expect(result.exitCode).toBe(0);
    expect(result.out).toContain("Added deepseek-2 (deepseek-2)");
    expect(`${result.out}\n${result.err}`).not.toContain("sk-second");
    expect(authorizations).toEqual(["Bearer sk-second"]);
    const config = loadShellConfig(dir);
    expect(config.providerAccounts?.["deepseek-2"]).toMatchObject({ type: "deepseek", name: "deepseek-2", apiKey: "sk-second" });
    expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: "sk-first" });
  });

  test("--name sets the new account's name", async () => {
    const dir = configDir();
    const { fetch } = modelsFetch(["sk-work"]);

    const result = await capture(() =>
      providersCommand(["add", "deepseek", "--name", "Work", "--key-stdin"], { dir, env: {}, fetch, ...keyFromStdin("sk-work") }),
    );

    expect(result.exitCode).toBe(0);
    expect(result.out).toContain("Added deepseek-2 (Work)");
    expect(providerAccountName("deepseek-2", dir)).toBe("Work");
  });

  test("a key the live check rejects leaves no record and no key, and says why (AC9)", async () => {
    const dir = configDir();
    saveApiKey("DEEPSEEK_API_KEY", "sk-first", dir);
    const before = loadShellConfig(dir);
    const { fetch } = modelsFetch([]);

    const result = await capture(() =>
      providersCommand(["add", "deepseek", "--key-stdin"], { dir, env: {}, fetch, ...keyFromStdin("sk-bad") }),
    );

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("401");
    expect(result.err).toContain("No account was saved");
    expect(`${result.out}\n${result.err}`).not.toContain("sk-bad");
    expect(listProviderAccounts(dir)).toEqual([]);
    expect(loadShellConfig(dir).apiKeys).toEqual(before.apiKeys);
    expect(JSON.stringify(loadShellConfig(dir))).not.toContain("sk-bad");
  });

  test("nothing is saved while the live check runs: the key is checked before the account exists", async () => {
    const dir = configDir();
    const seenDuringCheck: unknown[] = [];
    const urls: string[] = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      urls.push(String(input));
      seenDuringCheck.push(loadShellConfig(dir).providerAccounts);
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-second");
      return Response.json({ data: [{ id: "deepseek-chat" }] });
    }) as unknown as typeof globalThis.fetch;

    const result = await capture(() =>
      providersCommand(["add", "deepseek", "--key-stdin"], { dir, env: {}, fetch, ...keyFromStdin("sk-second") }),
    );

    expect(result.exitCode).toBe(0);
    expect(seenDuringCheck).toEqual([undefined]);
    // The type's default endpoint: a new id has no endpoint of its own.
    expect(urls).toEqual(["https://api.deepseek.com/v1/models"]);
    expect(loadShellConfig(dir).providerAccounts?.["deepseek-2"]?.apiKey).toBe("sk-second");
  });

  test("the live check runs at the type's env override, where the new account will be built (TST-R2-W1-F-006)", async () => {
    const dir = configDir();
    const urls: string[] = [];
    const fetch = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return Response.json({ data: [{ id: "deepseek-chat" }] });
    }) as unknown as typeof globalThis.fetch;

    const result = await capture(() =>
      providersCommand(["add", "deepseek", "--key-stdin"], {
        dir,
        env: { KERYX_DEEPSEEK_BASE_URL: "https://gw.example/deepseek" },
        fetch,
        ...keyFromStdin("test-only-second"),
      }),
    );

    expect(result.exitCode).toBe(0);
    expect(urls).toEqual(["https://gw.example/deepseek/v1/models"]);
  });

  test("the live check never uses the first account's saved key or saved endpoint", async () => {
    const dir = configDir();
    saveApiKey("DEEPSEEK_API_KEY", "test-only-first", dir);
    saveProviderBaseUrl("deepseek", "https://first.example", dir);
    const seen: Array<{ url: string; authorization: string | null }> = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
      return Response.json({ data: [{ id: "deepseek-chat" }] });
    }) as unknown as typeof globalThis.fetch;

    const result = await capture(() =>
      providersCommand(["add", "deepseek", "--key-stdin"], {
        dir,
        env: { DEEPSEEK_API_KEY: "test-only-exported" },
        fetch,
        ...keyFromStdin("test-only-second"),
      }),
    );

    expect(result.exitCode).toBe(0);
    expect(seen).toEqual([{ url: "https://api.deepseek.com/v1/models", authorization: "Bearer test-only-second" }]);
  });

  test("an interrupted live check leaves nothing behind: nothing is on disk while it waits", async () => {
    const dir = configDir();
    let checking: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      checking = resolve;
    });
    let answer: (response: Response) => void = () => {};
    const fetch = (async () => {
      checking();
      return new Promise<Response>((resolve) => {
        answer = resolve;
      });
    }) as unknown as typeof globalThis.fetch;

    const run = capture(() => providersCommand(["add", "deepseek", "--key-stdin"], { dir, env: {}, fetch, ...keyFromStdin("sk-cancelled") }));
    await started;

    // Ctrl+C (or a kill) here ends the process: what is on disk is what stays.
    expect(loadShellConfig(dir).providerAccounts).toBeUndefined();
    expect(JSON.stringify(loadShellConfig(dir))).not.toContain("sk-cancelled");

    answer(new Response("", { status: 401 }));
    const result = await run;
    expect(result.exitCode).toBe(1);
    expect(listProviderAccounts(dir)).toEqual([]);
  });

  test("a new anthropic account's key is checked against Anthropic before it is saved", async () => {
    const dir = configDir();
    const seen: Array<{ url: string; key: string | null; saved: unknown }> = [];
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({ url: String(input), key: new Headers(init?.headers).get("x-api-key"), saved: loadShellConfig(dir).providerAccounts });
      return Response.json({ data: [{ id: "claude-sonnet-5" }] });
    }) as unknown as typeof globalThis.fetch;

    const result = await capture(() =>
      providersCommand(["add", "anthropic", "--key-stdin"], { dir, env: {}, fetch, ...keyFromStdin("sk-ant-second") }),
    );

    expect(result.exitCode).toBe(0);
    expect(result.out).toContain("Added anthropic-2 (anthropic-2): ok — 1 model(s).");
    expect(seen).toEqual([{ url: "https://api.anthropic.com/v1/models?limit=1000", key: "sk-ant-second", saved: undefined }]);
    expect(loadShellConfig(dir).providerAccounts?.["anthropic-2"]?.apiKey).toBe("sk-ant-second");
  });

  test("with no terminal and no --key-stdin it refuses before saving anything", async () => {
    const dir = configDir();
    let asked = false;
    const result = await capture(() =>
      providersCommand(["add", "deepseek"], {
        dir,
        env: {},
        fetch: modelsFetch([]).fetch,
        stdinIsTTY: false,
        readKey: async () => {
          asked = true;
          return "never";
        },
      }),
    );

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("--key-stdin");
    expect(asked).toBe(false);
    expect(listProviderAccounts(dir)).toEqual([]);
  });

  test("on a terminal it prompts for the key instead of reading stdin", async () => {
    const dir = configDir();
    const sources: string[] = [];
    const { fetch } = modelsFetch(["sk-typed"]);
    const result = await capture(() =>
      providersCommand(["add", "deepseek"], {
        dir,
        env: {},
        fetch,
        stdinIsTTY: true,
        readKey: async (source) => {
          sources.push(source);
          return "sk-typed";
        },
      }),
    );

    expect(result.exitCode).toBe(0);
    expect(sources).toEqual(["prompt"]);
    expect(loadShellConfig(dir).providerAccounts?.["deepseek-2"]?.apiKey).toBe("sk-typed");
  });

  test("a refused name is printed as worded and nothing is saved, without asking for a key", async () => {
    const dir = configDir();
    addProviderAccount("deepseek", { name: "Work" }, dir);
    let asked = false;
    const result = await capture(() =>
      providersCommand(["add", "deepseek", "--name", "work", "--key-stdin"], {
        dir,
        env: {},
        fetch: modelsFetch([]).fetch,
        stdinIsTTY: false,
        readKey: async () => {
          asked = true;
          return "sk-x";
        },
      }),
    );

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain('account name "work" is already used by deepseek-2');
    expect(asked).toBe(false);
    expect(listProviderAccounts(dir).map((account) => account.id)).toEqual(["deepseek-2"]);
  });

  test("a type that cannot have accounts is refused with the account layer's own words", async () => {
    const dir = configDir();
    const result = await capture(() => providersCommand(["add", "ollama", "--key-stdin"], { dir, env: {}, ...keyFromStdin("unused") }));

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("ollama cannot have more than one account");
    expect(listProviderAccounts(dir)).toEqual([]);
  });

  test("a type with no live model-list probe is saved unchecked, says so, and can be removed again", async () => {
    const dir = configDir();
    const added = await capture(() => providersCommand(["add", "gemini", "--key-stdin"], { dir, env: {}, ...keyFromStdin("gm-second") }));

    expect(added.exitCode).toBe(0);
    expect(added.out).toContain("Added gemini-2 (gemini-2). Not checked");
    expect(loadShellConfig(dir).providerAccounts?.["gemini-2"]?.apiKey).toBe("gm-second");

    const removed = await capture(() => providersCommand(["remove", "gemini-2", "--yes"], { dir, env: {} }));
    expect(removed.exitCode).toBe(0);
    expect(listProviderAccounts(dir)).toEqual([]);
  });

  test("an unknown flag is refused", async () => {
    const dir = configDir();
    await expect(providersCommand(["add", "deepseek", "--key"], { dir, env: {}, ...keyFromStdin("sk") })).rejects.toThrow("--key");
    expect(listProviderAccounts(dir)).toEqual([]);
  });
});

describe("keryx providers add (device-code type)", () => {
  test("delegates to the device login of a new account", async () => {
    const dir = configDir();
    const access = jwt("account-team");
    const result = await capture(() =>
      providersCommand(["add", "openai-codex", "--name", "Team"], { dir, env: {}, login: loginDeps(dir, codexLoginFetch(access)) }),
    );

    expect(result.exitCode).toBe(0);
    expect(result.out).toContain("Signed in as openai-codex-2 (Team)");
    expect(loadOAuthGrant("openai-codex-2", dir)?.access).toBe(access);
  });

  test("--key-stdin is refused for a device-code type", async () => {
    const dir = configDir();
    const result = await capture(() => providersCommand(["add", "openai-codex", "--key-stdin"], { dir, env: {}, ...keyFromStdin("sk") }));

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("keryx auth login openai-codex --new");
    expect(listProviderAccounts(dir)).toEqual([]);
  });
});

describe("the account helpers have one public home (ARC-R2-W5-F-001)", () => {
  test("commands/providers does not re-export the account-row helpers or positionalArgs", async () => {
    const commands: Record<string, unknown> = await import("./providers");
    for (const name of ["formatAccountRow", "positionalArgs", "providerAccountRef", "withAccountRef"]) {
      expect([name, Object.hasOwn(commands, name)]).toEqual([name, false]);
    }
  });
});

describe("keryx providers rename", () => {
  test("renames a further account and the first account of a type", async () => {
    const dir = configDir();
    const second = addProviderAccount("deepseek", {}, dir);

    const renamed = await capture(() => providersCommand(["rename", second, "Work"], { dir }));
    const first = await capture(() => providersCommand(["rename", "deepseek", "Personal"], { dir }));

    expect(renamed.exitCode).toBe(0);
    expect(renamed.out).toContain("Renamed deepseek-2 to Work.");
    expect(first.exitCode).toBe(0);
    expect(providerAccountName(second, dir)).toBe("Work");
    expect(loadShellConfig(dir).providerAccounts?.deepseek).toMatchObject({ type: "deepseek", name: "Personal" });
  });

  test("a duplicate, empty or control-character name is refused with a message (AC3)", async () => {
    const dir = configDir();
    addProviderAccount("deepseek", { name: "Work" }, dir);
    const third = addProviderAccount("deepseek", {}, dir);

    const duplicate = await capture(() => providersCommand(["rename", third, "WORK"], { dir }));
    const empty = await capture(() => providersCommand(["rename", third, "  "], { dir }));
    const control = await capture(() => providersCommand(["rename", third, "a\u0007b"], { dir }));

    expect(duplicate.exitCode).toBe(1);
    expect(duplicate.err).toContain("already used by deepseek-2");
    expect(empty.exitCode).toBe(1);
    expect(empty.err).toContain("account name is empty");
    expect(control.exitCode).toBe(1);
    expect(control.err).toContain("control character");
    expect(providerAccountName(third, dir)).toBe(third);
  });

  test("without both arguments it prints usage and exits 1", async () => {
    const result = await capture(() => providersCommand(["rename", "deepseek-2"], { dir: configDir() }));
    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("Usage: keryx providers rename <id> <name>");
  });
});

describe("a further account's connection state is one rule (ARC-W1-F-003)", () => {
  test("status, the configured list and the shared rule agree for keyed, keyless and signed-in accounts", () => {
    const dir = configDir();
    saveApiKey("DEEPSEEK_API_KEY", "test-only-first", dir);
    const keyed = addProviderAccount("deepseek", { apiKey: "test-only-second" }, dir);
    const keyless = addProviderAccount("deepseek", {}, dir);
    const grokGrant = addProviderAccount("grok", {}, dir);
    saveOAuthGrant(grokGrant, { method: "device-code", access: "test-only-grok", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    // A ChatGPT subscription account signed in with its own grant: the case keryx
    // produces whose grant maps onto no env key (TST-R2-W5-F-001), and one not signed in.
    const codexGrant = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant(codexGrant, { method: "device-code", access: jwt("account-codex"), accountId: "account-codex", obtainedAt: new Date().toISOString() }, dir);
    const codexSignedOut = addProviderAccount("openai-codex", {}, dir);
    const configured = new Set(configuredProviders({}, dir).map((entry) => entry.name));
    const expected: Record<string, boolean> = {
      [keyed]: true,
      [keyless]: false,
      [grokGrant]: true,
      [codexGrant]: true,
      [codexSignedOut]: false,
    };
    for (const [id, held] of Object.entries(expected)) {
      expect([id, furtherAccountHasCredential(id, dir)]).toEqual([id, held]);
      expect([id, classifyProviderConnection(id, {}, dir).kind !== "no-credential"]).toEqual([id, held]);
      expect([id, configured.has(id)]).toEqual([id, held]);
    }
  });
});

describe("account rows in list, status, test and remove", () => {
  function twoDeepseekAccounts(): string {
    const dir = configDir();
    saveApiKey("DEEPSEEK_API_KEY", "sk-first", dir);
    addProviderAccount("deepseek", { name: "Work", apiKey: "sk-second" }, dir);
    return dir;
  }

  test("providers list shows `<id>  <name>  (<type>)` and --json carries { id, name, type }; the first account's row is unchanged", async () => {
    const dir = twoDeepseekAccounts();

    const text = await capture(() => providersCommand(["list"], { dir, env: {} }));
    const json = await capture(() => providersCommand(["list", "--json"], { dir, env: {} }));

    expect(text.out).toContain("- deepseek-2  Work  (deepseek): family");
    expect(text.out).toMatch(/^- deepseek: family/m);
    const configured = (JSON.parse(json.out) as { configured: Array<Record<string, unknown>> }).configured;
    expect(configured.find((row) => row.provider === "deepseek-2")).toMatchObject({
      provider: "deepseek-2",
      account: { id: "deepseek-2", name: "Work", type: "deepseek" },
    });
    expect(configured.find((row) => row.provider === "deepseek")).not.toHaveProperty("account");
  });

  test("a first account renamed away from its id carries its account in list and --json (TST-R2-W2-F-003)", async () => {
    const dir = configDir();
    saveApiKey("DEEPSEEK_API_KEY", "test-only-first", dir);
    renameProviderAccount("deepseek", "Personal", dir);

    const text = await capture(() => providersCommand(["list"], { dir, env: {} }));
    const json = await capture(() => providersCommand(["list", "--json"], { dir, env: {} }));

    expect(text.out).toMatch(/^- deepseek {2}Personal {2}\(deepseek\): family/m);
    const configured = (JSON.parse(json.out) as { configured: Array<Record<string, unknown>> }).configured;
    expect(configured.find((row) => row.provider === "deepseek")).toMatchObject({
      account: { id: "deepseek", name: "Personal", type: "deepseek" },
    });
  });

  test("an account still named by its id is shown as `<id>  (<type>)`", async () => {
    const dir = configDir();
    addProviderAccount("deepseek", { apiKey: "sk-second" }, dir);
    const text = await capture(() => providersCommand(["list"], { dir, env: {} }));
    expect(text.out).toContain("- deepseek-2  (deepseek): family");
  });

  test("providers status shows the account row with name and type", async () => {
    const dir = twoDeepseekAccounts();
    const { fetch } = modelsFetch(["sk-first", "sk-second"]);

    const text = await capture(() => providersCommand(["status", "--refresh"], { dir, env: {}, fetch }));
    const json = await capture(() => providersCommand(["status", "--json"], { dir, env: {}, fetch }));

    expect(text.out).toContain("- deepseek-2  Work  (deepseek): ok");
    expect(text.out).toMatch(/^- deepseek \(DeepSeek\): ok/m);
    const rows = (JSON.parse(json.out) as { providers: Array<Record<string, unknown>> }).providers;
    expect(rows.find((row) => row.name === "deepseek-2")).toMatchObject({ account: { id: "deepseek-2", name: "Work", type: "deepseek" } });
    expect(rows.find((row) => row.name === "deepseek")).not.toHaveProperty("account");
  });

  test("providers test <accountId> probes with that account's key and labels the row", async () => {
    const dir = twoDeepseekAccounts();
    const { fetch, authorizations } = modelsFetch(["sk-second"]);

    const text = await capture(() => providersCommand(["test", "deepseek-2"], { dir, env: {}, fetch }));
    const json = await capture(() => providersCommand(["test", "deepseek-2", "--json"], { dir, env: {}, fetch }));

    expect(text.out).toContain("deepseek-2  Work  (deepseek): ok — 2 model(s)");
    expect(authorizations.every((header) => header === "Bearer sk-second")).toBe(true);
    expect(JSON.parse(json.out)).toMatchObject({ provider: "deepseek-2", ok: true, account: { id: "deepseek-2", name: "Work", type: "deepseek" } });
  });

  test("providers remove <accountId> deletes that account only and keeps the first account's key (AC8)", async () => {
    const dir = twoDeepseekAccounts();
    const third = addProviderAccount("deepseek", { apiKey: "sk-third" }, dir);

    const result = await capture(() => providersCommand(["remove", "deepseek-2", "--yes"], { dir, env: {} }));

    expect(result.exitCode).toBe(0);
    expect(result.out).toContain("deepseek-2  Work  (deepseek) disconnected");
    const config = loadShellConfig(dir);
    expect(config.providerAccounts?.["deepseek-2"]).toBeUndefined();
    expect(config.providerAccounts?.[third]?.apiKey).toBe("sk-third");
    expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: "sk-first" });
  });

  test("providers remove of a renamed first account removes its key and its name record (AC8)", async () => {
    const dir = configDir();
    saveApiKey("DEEPSEEK_API_KEY", "sk-first", dir);
    const second = addProviderAccount("deepseek", { name: "Second", apiKey: "sk-second" }, dir);
    await capture(() => providersCommand(["rename", "deepseek", "Work"], { dir }));

    const result = await capture(() => providersCommand(["remove", "deepseek", "--yes"], { dir, env: {} }));

    expect(result.exitCode).toBe(0);
    const config = loadShellConfig(dir);
    expect(config.apiKeys?.DEEPSEEK_API_KEY).toBeUndefined();
    expect(config.providerAccounts?.deepseek).toBeUndefined();
    expect(providerAccountName("deepseek", dir)).toBe("deepseek");
    // The name is free again, and the further account is untouched.
    expect(validateAccountName("Work", dir).ok).toBe(true);
    expect(listProviderAccounts(dir).map((account) => account.id)).toEqual([second]);
    expect(config.providerAccounts?.[second]?.apiKey).toBe("sk-second");
  });

  test("disconnecting a renamed first account held by an OAuth grant removes its grant and its name record (AC8)", () => {
    const dir = configDir();
    saveOAuthGrant("grok", { method: "device-code", access: "first-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    renameProviderAccount("grok", "Personal", dir);

    const result = disconnectProvider("grok", {}, dir);

    expect(result).toMatchObject({ ok: true, kind: "oauth-grant" });
    expect(loadOAuthGrant("grok", dir)).toBeUndefined();
    expect(loadShellConfig(dir).providerAccounts?.grok).toBeUndefined();
    expect(providerAccountName("grok", dir)).toBe("grok");
  });

  test("an env-var-only first account is not disconnected, and keeps its name", () => {
    const dir = configDir();
    renameProviderAccount("deepseek", "Work", dir);

    const result = disconnectProvider("deepseek", { DEEPSEEK_API_KEY: "sk-exported" }, dir);

    expect(result).toMatchObject({ ok: false, kind: "env-var-only" });
    expect(providerAccountName("deepseek", dir)).toBe("Work");
  });

  test("an account added after a removal gets a new id and its type's profiles, never the removed one's (LOG-R2-W4-F-001, LOG-W1-F-002)", async () => {
    const dir = configDir();
    await setModelProfileField("deepseek", "deepseek-chat", { field: "contextLength", value: 64_000 }, dir);
    const removed = addProviderAccount("deepseek", { apiKey: "test-only-removed" }, dir);
    saveProviderModelParams(removed, { temperature: 0.1 }, dir);
    // An operator correction stores the removed account's own profile set.
    await setModelProfileField(removed, "deepseek-chat", { field: "contextLength", value: 1_234 }, dir);

    const result = await capture(() => providersCommand(["remove", removed, "--yes"], { dir, env: {} }));
    expect(result.exitCode).toBe(0);
    expect(loadShellConfig(dir).modelParams?.[removed]).toBeUndefined();

    const added = addProviderAccount("deepseek", { apiKey: "test-only-added" }, dir);
    expect(added).not.toBe(removed);
    expect(added).toBe("deepseek-3");
    const profiles = Object.values(loadModelProfiles(dir));
    const ofType = profiles.filter((profile) => profile.providerId === "deepseek").map((profile) => ({ ...profile, providerId: added }));
    const ofAdded = profiles.filter((profile) => profile.providerId === added);
    expect(ofType.length).toBeGreaterThan(0);
    expect(ofAdded).toEqual(ofType);
    expect(ofAdded.some((profile) => profile.contextLength.value === 1_234)).toBe(false);
  });

  test("providers remove --json carries the removed account", async () => {
    const dir = twoDeepseekAccounts();
    const result = await capture(() => providersCommand(["remove", "deepseek-2", "--yes", "--json"], { dir, env: {} }));
    expect(JSON.parse(result.out)).toMatchObject({ provider: "deepseek-2", ok: true, account: { id: "deepseek-2", name: "Work", type: "deepseek" } });
  });
});

describe("keryx auth login --new / <accountId>", () => {
  test("`auth login openai-codex --new --name Work` creates openai-codex-2 named Work with its own grant", async () => {
    const dir = configDir();
    saveOAuthGrant("openai-codex", { method: "device-code", access: jwt("account-first"), accountId: "account-first", obtainedAt: new Date().toISOString() }, dir);
    const firstGrant = loadOAuthGrant("openai-codex", dir);
    const access = jwt("account-work");

    const result = await capture(() => authCommand(["login", "openai-codex", "--new", "--name", "Work"], loginDeps(dir, codexLoginFetch(access))));

    expect(result.exitCode).toBe(0);
    expect(result.out).toContain("Signed in as openai-codex-2 (Work)");
    expect(listProviderAccounts(dir)).toMatchObject([{ id: "openai-codex-2", type: "openai-codex", name: "Work" }]);
    expect(loadOAuthGrant("openai-codex-2", dir)).toMatchObject({ access, accountId: "account-work" });
    expect(loadOAuthGrant("openai-codex", dir)).toEqual(firstGrant);
  });

  test("a cancelled login leaves no account record and no grant (AC9)", async () => {
    const dir = configDir();
    const controller = new AbortController();
    const fetch: LoginFetch = async (url) => {
      if (url.endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "device", user_code: "CODE", interval: 1 });
      controller.abort();
      throw new DOMException("The operation was aborted.", "AbortError");
    };

    const result = await capture(() =>
      authCommand(["login", "openai-codex", "--new", "--name", "Work"], loginDeps(dir, fetch, { signal: controller.signal })),
    );

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("cancelled");
    const config = loadShellConfig(dir);
    expect(config.providerAccounts ?? {}).toEqual({});
    expect(config.oauthGrants ?? {}).toEqual({});
  });

  test("a failed login leaves nothing behind either", async () => {
    const dir = configDir();
    const fetch: LoginFetch = async () => Response.json({ error: "denied" }, { status: 403 });

    const result = await capture(() => authCommand(["login", "openai-codex", "--new"], loginDeps(dir, fetch)));

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("403");
    expect(loadShellConfig(dir).providerAccounts ?? {}).toEqual({});
  });

  test("--new on a type without a device-code login refuses and points at `keryx providers add`", async () => {
    const dir = configDir();
    const result = await capture(() => authCommand(["login", "deepseek", "--new"], loginDeps(dir, codexLoginFetch("unused"))));

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("keryx providers add deepseek");
    expect(listProviderAccounts(dir)).toEqual([]);
  });

  test("`auth login openai --new` is a new OpenAI API account: it points at `providers add openai` and starts no ChatGPT login (LOG-R2-W7-F-001)", async () => {
    const dir = configDir();
    let called = 0;
    const fetch: LoginFetch = async (url) => {
      called += 1;
      return codexLoginFetch(jwt("account-other"))(url);
    };

    const result = await capture(() => authCommand(["login", "openai", "--new", "--name", "Work"], loginDeps(dir, fetch)));

    expect(result.exitCode).toBe(1);
    expect(result.err).toContain("keryx providers add openai");
    expect(result.err).not.toContain("openai-codex");
    expect(called).toBe(0);
    expect(loadShellConfig(dir).providerAccounts).toBeUndefined();
  });

  for (const signal of ["SIGTERM", "SIGHUP"] as const) {
    test(`${signal} during a --new login cancels it and leaves no account record (LOG-R2-W4-F-002)`, async () => {
      // Invoke the production listener directly — never process.emit, which can
      // kill the whole suite (see the Ctrl+C test in auth.test.ts).
      const dir = configDir();
      const before = process.listenerCount(signal);
      const tracked = new Set<() => void>();
      const originalOn = process.on.bind(process);
      const originalOff = process.off.bind(process);
      const onSpy = spyOn(process, "on").mockImplementation(((event: string | symbol, listener: (...args: unknown[]) => void) => {
        if (event === signal) tracked.add(listener as () => void);
        return originalOn(event, listener as never);
      }) as typeof process.on);
      const offSpy = spyOn(process, "off").mockImplementation(((event: string | symbol, listener: (...args: unknown[]) => void) => {
        if (event === signal) tracked.delete(listener as () => void);
        return originalOff(event, listener as never);
      }) as typeof process.off);
      let recordDuringLogin: unknown;
      let listenersDuringLogin = 0;
      const fetch: LoginFetch = async (url, init) => {
        if (url.endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "device", user_code: "CODE", interval: 1 });
        recordDuringLogin = loadShellConfig(dir).providerAccounts?.["openai-codex-2"];
        listenersDuringLogin = tracked.size;
        // The signal arrives while the poll waits.
        for (const listener of [...tracked]) listener();
        if (init?.signal?.aborted === true) throw new DOMException("The operation was aborted.", "AbortError");
        // Not cancelled: end the login with a hard failure instead of polling on.
        return Response.json({ error: "server_error" }, { status: 500 });
      };
      try {
        const result = await capture(() => authCommand(["login", "openai-codex", "--new", "--name", "Work"], loginDeps(dir, fetch)));
        expect(recordDuringLogin).toMatchObject({ type: "openai-codex", name: "Work" });
        expect(listenersDuringLogin).toBe(1);
        expect(result.err).toContain("cancelled");
        expect(result.exitCode).toBe(1);
        expect(loadShellConfig(dir).providerAccounts ?? {}).toEqual({});
        expect(loadShellConfig(dir).oauthGrants ?? {}).toEqual({});
        expect(process.listenerCount(signal)).toBe(before);
      } finally {
        onSpy.mockRestore();
        offSpy.mockRestore();
      }
    });
  }

  test("a misspelt --new or an extra word is refused before any login runs", async () => {
    const dir = configDir();
    saveOAuthGrant("openai-codex", { method: "device-code", access: jwt("account-first"), accountId: "account-first", obtainedAt: new Date().toISOString() }, dir);
    const firstGrant = loadOAuthGrant("openai-codex", dir);
    let called = 0;
    const fetch: LoginFetch = async (url) => {
      called += 1;
      return codexLoginFetch(jwt("account-other"))(url);
    };

    for (const args of [
      ["login", "openai-codex", "-new"],
      ["login", "openai-codex", "--New"],
      ["login", "openai-codex", "--new=1"],
      ["login", "openai-codex", "--news"],
    ]) {
      await expect(authCommand(args, loginDeps(dir, fetch))).rejects.toThrow(/keryx auth login/);
    }
    const extra = await capture(() => authCommand(["login", "openai-codex", "new"], loginDeps(dir, fetch)));
    expect(extra.exitCode).toBe(1);
    expect(extra.err).toContain("Usage: keryx auth login");

    expect(called).toBe(0);
    expect(loadOAuthGrant("openai-codex", dir)).toEqual(firstGrant);
    expect(listProviderAccounts(dir)).toEqual([]);
  });

  test("logout and status refuse an unknown flag or a second provider word", async () => {
    const dir = configDir();
    saveOAuthGrant("grok", { method: "device-code", access: "first-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);

    await expect(authCommand(["logout", "grok", "--all"], { dir })).rejects.toThrow(/keryx auth logout/);
    await expect(authCommand(["status", "grok", "--verbose"], { dir })).rejects.toThrow(/keryx auth status/);
    const logout = await capture(() => authCommand(["logout", "grok", "github-copilot"], { dir }));
    const status = await capture(() => authCommand(["status", "grok", "github-copilot"], { dir }));

    expect(logout.exitCode).toBe(1);
    expect(logout.err).toContain("Usage: keryx auth logout <provider>");
    expect(status.exitCode).toBe(1);
    expect(status.err).toContain("Usage: keryx auth status <provider>");
    expect(loadOAuthGrant("grok", dir)?.access).toBe("first-access");
  });

  test("`auth login <accountId>` signs an existing account in again, under its own id", async () => {
    const dir = configDir();
    const second = addProviderAccount("openai-codex", { name: "Work" }, dir);
    const access = jwt("account-work");

    const result = await capture(() => authCommand(["login", second], loginDeps(dir, codexLoginFetch(access))));

    expect(result.exitCode).toBe(0);
    expect(loadOAuthGrant(second, dir)?.access).toBe(access);
    expect(loadOAuthGrant("openai-codex", dir)).toBeUndefined();
    expect(listProviderAccounts(dir).map((account) => account.id)).toEqual([second]);
  });
});

describe("keryx auth logout / status / list with accounts", () => {
  function twoCodexGrants(): { dir: string; second: string } {
    const dir = configDir();
    const second = addProviderAccount("openai-codex", { name: "Work" }, dir);
    const grant = { method: "device-code" as const, access: jwt("account"), accountId: "account", obtainedAt: new Date().toISOString() };
    saveOAuthGrant("openai-codex", grant, dir);
    saveOAuthGrant(second, grant, dir);
    return { dir, second };
  }

  test("logout of an account removes only its grant and keeps its record", async () => {
    const { dir, second } = twoCodexGrants();

    const result = await capture(() => authCommand(["logout", second], { dir }));

    expect(result.exitCode).toBe(0);
    expect(loadOAuthGrant(second, dir)).toBeUndefined();
    expect(loadOAuthGrant("openai-codex", dir)).toBeDefined();
    expect(listProviderAccounts(dir).map((account) => account.id)).toEqual([second]);
  });

  test("status <accountId> reports that account's grant and names it", async () => {
    const { dir, second } = twoCodexGrants();

    const text = await capture(() => authCommand(["status", second], { dir }));
    const json = await capture(() => authCommand(["status", second, "--json"], { dir }));

    expect(text.out).toContain("openai-codex-2  Work  (openai-codex): device-code active");
    expect(JSON.parse(json.out)).toMatchObject({
      status: { provider: second, state: "active" },
      account: { id: second, name: "Work", type: "openai-codex" },
    });
  });

  test("list shows accounts with name and type; the first account's row is unchanged", async () => {
    const { dir, second } = twoCodexGrants();

    const text = await capture(() => authCommand(["list"], { dir }));
    const json = await capture(() => authCommand(["list", "--json"], { dir }));

    expect(text.out).toMatch(/^- openai-codex: device-code \(active\)$/m);
    expect(text.out).toContain("- openai-codex-2  Work  (openai-codex): device-code (active)");
    const authorized = (JSON.parse(json.out) as { authorized: Array<Record<string, unknown>> }).authorized;
    expect(authorized.find((row) => row.provider === second)).toMatchObject({ account: { id: second, name: "Work", type: "openai-codex" } });
    expect(authorized.find((row) => row.provider === "openai-codex")).not.toHaveProperty("account");
  });
});
