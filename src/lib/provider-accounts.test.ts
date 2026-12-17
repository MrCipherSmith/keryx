import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  accountCredentialEnv,
  accountsOfType,
  addProviderAccount,
  allocateAccountId,
  isAccountableType,
  listProviderAccounts,
  nextAccountId,
  ProviderAccountError,
  providerAccountName,
  providerEnvKeys,
  providerTypeOf,
  removeProviderAccount,
  renameProviderAccount,
  reservedProviderNames,
  setProviderAccountKey,
  validateAccountName,
} from "./provider-accounts";
import { OPENAI_COMPAT_PROVIDERS } from "./provider-registry";
import { saveOAuthGrant, loadOAuthGrant } from "./oauth/grants";
import { saveCustomCompatProvider } from "./provider-config";
import {
  applySavedApiKeys,
  envWithSavedApiKeys,
  loadShellConfig,
  saveApiKey,
  saveProviderBaseUrl,
  saveProviderModelParams,
  shellConfigPath,
} from "./shell-config";

const roots: string[] = [];
function tempDir(): string {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-accounts-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const SECOND_KEY = "sk-second-account-key";
const FIRST_KEY = "sk-first-account-key";

describe("account id allocation", () => {
  test("the first further account of a type is <type>-2", () => {
    const dir = tempDir();
    expect(nextAccountId("deepseek", dir)).toBe("deepseek-2");
    expect(addProviderAccount("deepseek", {}, dir)).toBe("deepseek-2");
    expect(nextAccountId("deepseek", dir)).toBe("deepseek-3");
    expect(addProviderAccount("deepseek", {}, dir)).toBe("deepseek-3");
  });

  test("an id another account carries as its name is skipped, so the next add still succeeds", () => {
    const dir = tempDir();
    expect(addProviderAccount("deepseek", { name: "deepseek-3" }, dir)).toBe("deepseek-2");
    expect(nextAccountId("deepseek", dir)).toBe("deepseek-4");
    expect(addProviderAccount("deepseek", {}, dir)).toBe("deepseek-4");
  });

  test("a new id never adopts an endpoint or grant left under it by hand", () => {
    const dir = tempDir();
    saveProviderBaseUrl("deepseek-2", "https://stale.example/v1", dir);
    saveOAuthGrant("deepseek-2", { method: "device-code", access: "stale-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    saveProviderBaseUrl("deepseek", "https://first.example", dir);
    saveProviderModelParams("deepseek-2", { temperature: 0.1 }, dir);
    saveProviderModelParams("deepseek", { temperature: 0.7 }, dir);

    expect(addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir)).toBe("deepseek-2");

    const cfg = loadShellConfig(dir);
    expect(cfg.baseUrls?.["deepseek-2"]).toBeUndefined();
    expect(cfg.oauthGrants?.["deepseek-2"]).toBeUndefined();
    expect(cfg.modelParams?.["deepseek-2"]).toBeUndefined();
    // Nothing of any other id is touched.
    expect(cfg.baseUrls?.deepseek).toBe("https://first.example");
    expect(cfg.modelParams?.deepseek).toEqual({ temperature: 0.7 });
  });

  test("a removed id is never handed out again: the type's counter only goes up (LOG-W1-F-002)", () => {
    const dir = tempDir();
    expect(addProviderAccount("groq", {}, dir)).toBe("groq-2");
    expect(addProviderAccount("groq", {}, dir)).toBe("groq-3");
    removeProviderAccount("groq-3", dir);
    expect(nextAccountId("groq", dir)).toBe("groq-4");
    removeProviderAccount("groq-2", dir);
    expect(nextAccountId("groq", dir)).toBe("groq-4");
    expect(addProviderAccount("groq", {}, dir)).toBe("groq-4");
    expect(loadShellConfig(dir).providerAccountCounters).toEqual({ groq: 4 });
  });

  test("the counter is kept per type", () => {
    const dir = tempDir();
    addProviderAccount("groq", {}, dir);
    addProviderAccount("groq", {}, dir);
    removeProviderAccount("groq-3", dir);
    expect(addProviderAccount("deepseek", {}, dir)).toBe("deepseek-2");
    expect(loadShellConfig(dir).providerAccountCounters).toEqual({ groq: 3, deepseek: 2 });
  });

  test("a config written before the counter existed starts from the highest n present", () => {
    const dir = tempDir();
    const record = (name: string) => ({ type: "deepseek", name, createdAt: "2026-12-16T00:00:00.000Z" });
    writeFileSync(shellConfigPath(dir), JSON.stringify({ providerAccounts: { "deepseek-2": record("A"), "deepseek-5": record("B") } }), { mode: 0o600 });
    expect(nextAccountId("deepseek", dir)).toBe("deepseek-6");
    expect(addProviderAccount("deepseek", {}, dir)).toBe("deepseek-6");
    expect(loadShellConfig(dir).providerAccountCounters).toEqual({ deepseek: 6 });
  });

  test("a hand-edited index past the safe-integer range is not counted", () => {
    const dir = tempDir();
    const huge = "deepseek-100000000000000000000";
    writeFileSync(
      shellConfigPath(dir),
      JSON.stringify({ providerAccounts: { [huge]: { type: "deepseek", name: "Huge", createdAt: "2026-12-16T00:00:00.000Z" } } }),
      { mode: 0o600 },
    );
    expect(nextAccountId("deepseek", dir)).toBe("deepseek-2");
  });

  test("a counter ahead of the stored accounts wins; a malformed one is ignored", () => {
    const ahead = tempDir();
    writeFileSync(shellConfigPath(ahead), JSON.stringify({ providerAccountCounters: { deepseek: 7 } }), { mode: 0o600 });
    expect(addProviderAccount("deepseek", {}, ahead)).toBe("deepseek-8");

    for (const bad of ["9", -3, 2.5, null, Number.MAX_SAFE_INTEGER]) {
      const dir = tempDir();
      writeFileSync(shellConfigPath(dir), JSON.stringify({ providerAccountCounters: { deepseek: bad } }), { mode: 0o600 });
      expect([bad, nextAccountId("deepseek", dir)]).toEqual([bad, "deepseek-2"]);
    }
  });

  test("a refused add advances no counter", () => {
    const dir = tempDir();
    expect(() => addProviderAccount("deepseek", { name: "bad\nname" }, dir)).toThrow(ProviderAccountError);
    expect(loadShellConfig(dir).providerAccountCounters).toBeUndefined();
    expect(nextAccountId("deepseek", dir)).toBe("deepseek-2");
  });

  test("skips a custom provider name that would collide", () => {
    const dir = tempDir();
    saveCustomCompatProvider({ name: "deepseek-2", baseUrl: "http://127.0.0.1:9000", models: [] }, dir);
    expect(nextAccountId("deepseek", dir)).toBe("deepseek-3");
  });

  test("skips a custom provider name and an existing account together", () => {
    const dir = tempDir();
    saveCustomCompatProvider({ name: "zai-2", baseUrl: "http://127.0.0.1:9000", models: [] }, dir);
    expect(addProviderAccount("zai", {}, dir)).toBe("zai-3");
    expect(nextAccountId("zai", dir)).toBe("zai-4");
  });

  test("never hands out a reserved provider name: a reserved <type>-<n> is skipped (LOG-R2-W9-F-001)", () => {
    // No built-in is named `<type>-<n>` today, so the reservation is driven
    // through the seam that can collide: a reserved `deepseek-2` must be skipped.
    const accounts = {};
    expect(allocateAccountId("deepseek", accounts, new Set(["deepseek-2"]), 0)).toBe("deepseek-3");
    expect(allocateAccountId("deepseek", accounts, new Set(["deepseek-2", "deepseek-3"]), 0)).toBe("deepseek-4");
    expect(allocateAccountId("deepseek", accounts, new Set(), 0)).toBe("deepseek-2");
    // The reserved set nextAccountId uses holds every built-in and custom provider name.
    const dir = tempDir();
    saveCustomCompatProvider({ name: "my-gateway", baseUrl: "http://127.0.0.1:9000", models: [] }, dir);
    const reserved = reservedProviderNames(dir);
    for (const name of [...OPENAI_COMPAT_PROVIDERS.map((p) => p.name), "anthropic", "openai", "gemini", "openai-codex", "ollama", "fake", "my-gateway"]) {
      expect([name, reserved.has(name)]).toEqual([name, true]);
    }
  });

  test("a new account's default name is its id and it carries a createdAt", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", {}, dir);
    expect(providerAccountName(id, dir)).toBe(id);
    const record = loadShellConfig(dir).providerAccounts?.[id];
    expect(record?.type).toBe("deepseek");
    expect(record?.name).toBe(id);
    expect(Number.isNaN(Date.parse(record?.createdAt ?? ""))).toBe(false);
  });

  test("a name given when adding is stored trimmed", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", { name: "  Work  " }, dir);
    expect(providerAccountName(id, dir)).toBe("Work");
  });
});

describe("type and name resolution", () => {
  test("providerTypeOf maps an account to its type and leaves any other id alone", () => {
    const dir = tempDir();
    const id = addProviderAccount("openai-codex", {}, dir);
    expect(providerTypeOf(id, dir)).toBe("openai-codex");
    expect(providerTypeOf("openai-codex", dir)).toBe("openai-codex");
    // A custom provider named like an account is not mistaken for one: no record, no type.
    expect(providerTypeOf("foo-2", dir)).toBe("foo-2");
  });

  test("providerAccountName falls back to the id", () => {
    expect(providerAccountName("deepseek", tempDir())).toBe("deepseek");
  });

  test("listProviderAccounts never returns an apiKey and sorts by type then index", () => {
    const dir = tempDir();
    addProviderAccount("groq", { apiKey: SECOND_KEY }, dir);
    addProviderAccount("deepseek", {}, dir);
    addProviderAccount("deepseek", {}, dir);
    renameProviderAccount("deepseek", "Personal", dir);
    const listed = listProviderAccounts(dir);
    expect(listed.map((a) => a.id)).toEqual(["deepseek", "deepseek-2", "deepseek-3", "groq-2"]);
    for (const account of listed) {
      expect(Object.keys(account).sort()).toEqual(["createdAt", "id", "name", "type"]);
    }
    expect(JSON.stringify(listed)).not.toContain(SECOND_KEY);
  });

  test("accounts sort by numeric index: deepseek-2 comes before deepseek-10", () => {
    const dir = tempDir();
    for (let n = 0; n < 10; n += 1) addProviderAccount("deepseek", {}, dir);
    const ids = listProviderAccounts(dir).map((account) => account.id);
    expect(ids).toEqual(Array.from({ length: 10 }, (_, index) => `deepseek-${index + 2}`));
    expect(accountsOfType("deepseek", dir).slice(-3)).toEqual(["deepseek-9", "deepseek-10", "deepseek-11"]);
  });

  test("ids that name Object.prototype members are not accounts", () => {
    const dir = tempDir();
    addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    const before = JSON.stringify(loadShellConfig(dir));
    for (const id of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
      expect(providerTypeOf(id, dir)).toBe(id);
      expect(providerAccountName(id, dir)).toBe(id);
      expect(accountCredentialEnv(id, { X: "y" }, dir)).toEqual({ X: "y" });
      expect(() => renameProviderAccount(id, "Odd", dir)).toThrow(/not a provider account/);
      expect(() => setProviderAccountKey(id, "sk-odd", dir)).toThrow(/not a provider account/);
      removeProviderAccount(id, dir);
    }
    expect(JSON.stringify(loadShellConfig(dir))).toBe(before);
    for (const id of ["toString", "constructor", "hasOwnProperty", "__proto__"]) {
      expect([id, providerEnvKeys(id)]).toEqual([id, []]);
    }
  });

  test("removing an id named like an Object.prototype member leaves auth.json byte-identical (TST-R2-W2-F-002)", () => {
    const dir = tempDir();
    // A grant and an endpoint stored under `constructor` by hand: an inherited
    // lookup would take the further-account branch and strip them.
    writeFileSync(
      shellConfigPath(dir),
      `${JSON.stringify(
        {
          providerAccounts: { "deepseek-2": { type: "deepseek", name: "deepseek-2", createdAt: "2026-12-16T00:00:00.000Z" } },
          oauthGrants: { constructor: { method: "device-code", access: "test-only-odd", obtainedAt: "2026-12-16T00:00:00.000Z" } },
          baseUrls: { constructor: "https://odd.example" },
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
    const before = readFileSync(shellConfigPath(dir), "utf8");
    removeProviderAccount("constructor", dir);
    expect(readFileSync(shellConfigPath(dir), "utf8")).toBe(before);
  });

  test("accountsOfType lists the type id first, then its stored accounts by index", () => {
    const dir = tempDir();
    addProviderAccount("deepseek", {}, dir);
    addProviderAccount("deepseek", {}, dir);
    addProviderAccount("groq", {}, dir);
    expect(accountsOfType("deepseek", dir)).toEqual(["deepseek", "deepseek-2", "deepseek-3"]);
    expect(accountsOfType("moonshot", dir)).toEqual(["moonshot"]);
  });
});

describe("accountable types", () => {
  test("built-in key and device-code types are accountable", () => {
    const dir = tempDir();
    for (const type of ["deepseek", "openrouter", "grok", "github-copilot", "anthropic", "openai", "gemini", "openai-codex"]) {
      expect(isAccountableType(type, dir)).toBe(true);
    }
  });

  test("ollama, fake, a keyless local runner and custom providers are not", () => {
    const dir = tempDir();
    saveCustomCompatProvider({ name: "internal-qwen", baseUrl: "http://127.0.0.1:9000", models: [] }, dir);
    for (const type of ["ollama", "fake", "rapid-mlx", "internal-qwen", "deepseek-2"]) {
      expect(isAccountableType(type, dir)).toBe(false);
    }
  });

  test("adding an account of ollama is refused with a message", () => {
    const dir = tempDir();
    expect(() => addProviderAccount("ollama", {}, dir)).toThrow(ProviderAccountError);
    expect(() => addProviderAccount("ollama", {}, dir)).toThrow(/ollama.*cannot have more than one account/);
    expect(loadShellConfig(dir).providerAccounts).toBeUndefined();
  });

  test("adding an account of a custom provider is refused with a message", () => {
    const dir = tempDir();
    saveCustomCompatProvider({ name: "internal-qwen", baseUrl: "http://127.0.0.1:9000", models: [] }, dir);
    expect(() => addProviderAccount("internal-qwen", {}, dir)).toThrow(/internal-qwen.*cannot have more than one account/);
    expect(loadShellConfig(dir).providerAccounts).toBeUndefined();
  });
});

describe("name validation", () => {
  test("accepts a trimmed name and returns it", () => {
    expect(validateAccountName("  Work  ", tempDir())).toEqual({ ok: true, name: "Work" });
  });

  test("refuses an empty or whitespace-only name", () => {
    const dir = tempDir();
    expect(validateAccountName("", dir)).toEqual({ ok: false, reason: "account name is empty" });
    expect(validateAccountName("   ", dir)).toEqual({ ok: false, reason: "account name is empty" });
  });

  test("refuses a name over 64 characters and accepts exactly 64", () => {
    const dir = tempDir();
    expect(validateAccountName("a".repeat(64), dir).ok).toBe(true);
    const refused = validateAccountName("a".repeat(65), dir);
    expect(refused.ok).toBe(false);
    expect(refused.ok ? "" : refused.reason).toContain("64");
  });

  test("refuses control characters", () => {
    const dir = tempDir();
    for (const name of ["work\nhome", "tab\there", "bell\u0007", "del\u007f", "c1\u0085"]) {
      const result = validateAccountName(name, dir);
      expect(result.ok).toBe(false);
      expect(result.ok ? "" : result.reason).toContain("control character");
    }
  });

  test("refuses a duplicate name, case-insensitively", () => {
    const dir = tempDir();
    addProviderAccount("deepseek", { name: "Work" }, dir);
    const refused = validateAccountName("work", dir);
    expect(refused).toEqual({ ok: false, reason: 'account name "work" is already used by deepseek-2' });
    expect(() => addProviderAccount("groq", { name: "WORK" }, dir)).toThrow(/already used by deepseek-2/);
  });

  test("refuses another account's id as a name", () => {
    const dir = tempDir();
    addProviderAccount("deepseek", {}, dir);
    addProviderAccount("deepseek", {}, dir);
    // deepseek-2 no longer carries its id as its name, so only the id rule can refuse it.
    renameProviderAccount("deepseek-2", "Work", dir);
    const refused = validateAccountName("deepseek-2", dir, "deepseek-3");
    expect(refused).toEqual({ ok: false, reason: 'account name "deepseek-2" is the id of another account (deepseek-2)' });
    // The first account's id is an account id too.
    expect(validateAccountName("DeepSeek", dir, "deepseek-2").ok).toBe(false);
  });

  test("refuses the id of a type's first account even when no account is stored", () => {
    const refused = validateAccountName("Groq", tempDir());
    expect(refused).toEqual({ ok: false, reason: 'account name "Groq" is the id of another account (groq)' });
  });

  test("refuses Unicode format characters (zero-width, bidi, BOM), so two names cannot look alike", () => {
    const dir = tempDir();
    addProviderAccount("deepseek", { name: "Work" }, dir);
    // A BOM at either end is trimmed like whitespace; inside a name it is refused.
    for (const name of ["Work​", "‮Work", "Wo⁦rk", "Wo﻿rk", "Work‍"]) {
      const result = validateAccountName(name, dir);
      expect(result).toEqual({ ok: false, reason: "account name contains an invisible formatting character" });
    }
    expect(() => addProviderAccount("deepseek", { name: "Work​" }, dir)).toThrow(/invisible formatting character/);
    expect(listProviderAccounts(dir).map((account) => account.name)).toEqual(["Work"]);
  });

  test("refuses a line or paragraph separator (U+2028, U+2029), which would split a list row", () => {
    const dir = tempDir();
    for (const name of ["Work\u2028Two", "Work\u2029Two"]) {
      const result = validateAccountName(name, dir);
      expect(result.ok).toBe(false);
      expect(result.ok ? "" : result.reason).toContain("separator");
    }
    expect(() => addProviderAccount("deepseek", { name: "Work\u2028Two" }, dir)).toThrow(/separator/);
  });

  test("names that differ only in Unicode normalisation are one name; the stored form is NFC", () => {
    const dir = tempDir();
    const nfd = "Cafe\u0301";
    const nfc = "Caf\u00e9";
    expect(validateAccountName(nfd, dir)).toEqual({ ok: true, name: nfc });
    const id = addProviderAccount("deepseek", { name: nfd }, dir);
    expect(listProviderAccounts(dir).map((account) => account.name)).toEqual([nfc]);
    expect(validateAccountName(nfc, dir).ok).toBe(false);
    expect(validateAccountName(nfd, dir).ok).toBe(false);
    expect(() => addProviderAccount("groq", { name: nfc.toUpperCase() }, dir)).toThrow(/already used by/);
    // The account itself may keep its own name in either form.
    expect(validateAccountName(nfd, dir, id)).toEqual({ ok: true, name: nfc });
  });

  test("an account may keep or re-case its own name and id", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", { name: "Work" }, dir);
    expect(validateAccountName("work", dir, id)).toEqual({ ok: true, name: "work" });
    expect(validateAccountName(id, dir, id)).toEqual({ ok: true, name: id });
  });

  test("an invalid name given when adding is refused and nothing is saved", () => {
    const dir = tempDir();
    expect(() => addProviderAccount("deepseek", { name: "bad\nname" }, dir)).toThrow(ProviderAccountError);
    expect(loadShellConfig(dir).providerAccounts).toBeUndefined();
  });
});

describe("rename", () => {
  test("renaming the first account creates a record whose type is its id", () => {
    const dir = tempDir();
    renameProviderAccount("deepseek", "Personal", dir);
    const record = loadShellConfig(dir).providerAccounts?.deepseek;
    expect(record?.type).toBe("deepseek");
    expect(record?.name).toBe("Personal");
    expect(providerAccountName("deepseek", dir)).toBe("Personal");
    expect(providerTypeOf("deepseek", dir)).toBe("deepseek");
  });

  test("renaming a second account keeps its id, type and key", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    renameProviderAccount(id, "  Work  ", dir);
    const record = loadShellConfig(dir).providerAccounts?.[id];
    expect(record).toMatchObject({ type: "deepseek", name: "Work", apiKey: SECOND_KEY });
  });

  test("renaming to a taken name is refused with a message", () => {
    const dir = tempDir();
    addProviderAccount("deepseek", { name: "Work" }, dir);
    const other = addProviderAccount("deepseek", {}, dir);
    expect(() => renameProviderAccount(other, "work", dir)).toThrow(/already used by deepseek-2/);
    expect(providerAccountName(other, dir)).toBe(other);
  });

  test("renaming an id that is not an account is refused", () => {
    const dir = tempDir();
    expect(() => renameProviderAccount("deepseek-7", "x", dir)).toThrow(/not a provider account/);
    expect(() => renameProviderAccount("ollama", "x", dir)).toThrow(/not a provider account/);
  });
});

describe("setProviderAccountKey", () => {
  test("replaces a further account's key on its own record; id, name, type, endpoint and the first account's key stay", () => {
    const dir = tempDir();
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, dir);
    const id = addProviderAccount("deepseek", { name: "Work", apiKey: SECOND_KEY }, dir);
    saveProviderBaseUrl(id, "https://gateway.example/v1", dir);
    const before = loadShellConfig(dir).providerAccounts?.[id];
    setProviderAccountKey(id, "sk-replaced-key", dir);
    const config = loadShellConfig(dir);
    expect(config.providerAccounts?.[id]).toEqual({ ...before!, apiKey: "sk-replaced-key" });
    expect(config.baseUrls?.[id]).toBe("https://gateway.example/v1");
    expect(config.apiKeys?.["DEEPSEEK_API_KEY"]).toBe(FIRST_KEY);
    expect(accountCredentialEnv(id, {}, dir)["DEEPSEEK_API_KEY"]).toBe("sk-replaced-key");
  });

  test("refuses the first account of a type, an unknown id and an empty key, saving nothing", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    renameProviderAccount("deepseek", "Personal", dir);
    const before = JSON.stringify(loadShellConfig(dir));
    expect(() => setProviderAccountKey("deepseek", "sk-x", dir)).toThrow(ProviderAccountError);
    expect(() => setProviderAccountKey("deepseek", "sk-x", dir)).toThrow(/first account/);
    expect(() => setProviderAccountKey("groq", "sk-x", dir)).toThrow(/not a provider account/);
    expect(() => setProviderAccountKey("deepseek-9", "sk-x", dir)).toThrow(ProviderAccountError);
    expect(() => setProviderAccountKey(id, "", dir)).toThrow(/empty/);
    expect(JSON.stringify(loadShellConfig(dir))).toBe(before);
  });
});

describe("remove", () => {
  test("removing a second account drops its record, grant and endpoint only", () => {
    const dir = tempDir();
    saveApiKey("XAI_API_KEY", FIRST_KEY, dir);
    saveOAuthGrant("grok", { method: "device-code", access: "first-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    saveProviderBaseUrl("grok", "https://first.example", dir);
    const second = addProviderAccount("grok", {}, dir);
    const third = addProviderAccount("grok", {}, dir);
    saveOAuthGrant(second, { method: "device-code", access: "second-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    saveOAuthGrant(third, { method: "device-code", access: "third-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    saveProviderBaseUrl(second, "https://second.example", dir);
    saveProviderBaseUrl(third, "https://third.example", dir);
    saveProviderModelParams(second, { temperature: 0.2 }, dir);
    saveProviderModelParams(third, { temperature: 0.3 }, dir);

    removeProviderAccount(second, dir);

    const cfg = loadShellConfig(dir);
    expect(cfg.providerAccounts?.[second]).toBeUndefined();
    expect(cfg.oauthGrants?.[second]).toBeUndefined();
    expect(cfg.baseUrls?.[second]).toBeUndefined();
    expect(cfg.modelParams?.[second]).toBeUndefined();
    // Sibling untouched.
    expect(cfg.providerAccounts?.[third]?.type).toBe("grok");
    expect(loadOAuthGrant(third, dir)?.access).toBe("third-access");
    expect(cfg.baseUrls?.[third]).toBe("https://third.example");
    expect(cfg.modelParams?.[third]).toEqual({ temperature: 0.3 });
    // First account's credentials untouched.
    expect(cfg.apiKeys?.XAI_API_KEY).toBe(FIRST_KEY);
    expect(loadOAuthGrant("grok", dir)?.access).toBe("first-access");
    expect(cfg.baseUrls?.grok).toBe("https://first.example");
  });

  test("removing the first account only drops its name record", () => {
    const dir = tempDir();
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, dir);
    saveProviderBaseUrl("deepseek", "https://first.example", dir);
    renameProviderAccount("deepseek", "Personal", dir);
    const second = addProviderAccount("deepseek", {}, dir);

    removeProviderAccount("deepseek", dir);

    const cfg = loadShellConfig(dir);
    expect(cfg.providerAccounts?.deepseek).toBeUndefined();
    expect(cfg.apiKeys?.DEEPSEEK_API_KEY).toBe(FIRST_KEY);
    expect(cfg.baseUrls?.deepseek).toBe("https://first.example");
    expect(cfg.providerAccounts?.[second]?.type).toBe("deepseek");
  });

  test("removing an id that is not an account is a no-op", () => {
    const dir = tempDir();
    saveOAuthGrant("foo-2", { method: "device-code", access: "custom", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    removeProviderAccount("foo-2", dir);
    expect(loadOAuthGrant("foo-2", dir)?.access).toBe("custom");
  });
});

describe("accountCredentialEnv", () => {
  test("a second account's key replaces the type's env key", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    const env = { DEEPSEEK_API_KEY: FIRST_KEY, PATH: "/bin" };
    const out = accountCredentialEnv(id, env, dir);
    expect(out.DEEPSEEK_API_KEY).toBe(SECOND_KEY);
    expect(out.PATH).toBe("/bin");
    // The input is not mutated.
    expect(env.DEEPSEEK_API_KEY).toBe(FIRST_KEY);
  });

  test("a second account without a credential never falls back to the first account's key", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", {}, dir);
    const out = accountCredentialEnv(id, { DEEPSEEK_API_KEY: FIRST_KEY }, dir);
    expect("DEEPSEEK_API_KEY" in out).toBe(false);
    expect(Object.values(out)).not.toContain(FIRST_KEY);
  });

  test("native types use their own env key", () => {
    const dir = tempDir();
    const anthropic = addProviderAccount("anthropic", { apiKey: SECOND_KEY }, dir);
    expect(accountCredentialEnv(anthropic, { ANTHROPIC_API_KEY: FIRST_KEY }, dir).ANTHROPIC_API_KEY).toBe(SECOND_KEY);
    const openai = addProviderAccount("openai", { apiKey: SECOND_KEY }, dir);
    expect(accountCredentialEnv(openai, { OPENAI_API_KEY: FIRST_KEY }, dir).OPENAI_API_KEY).toBe(SECOND_KEY);
  });

  test("a gemini account cannot fall back to the first account's GOOGLE_API_KEY", () => {
    const dir = tempDir();
    const withKey = addProviderAccount("gemini", { apiKey: SECOND_KEY }, dir);
    const keyed = accountCredentialEnv(withKey, { GEMINI_API_KEY: FIRST_KEY, GOOGLE_API_KEY: FIRST_KEY }, dir);
    expect(keyed.GEMINI_API_KEY).toBe(SECOND_KEY);
    expect("GOOGLE_API_KEY" in keyed).toBe(false);
    const withoutKey = addProviderAccount("gemini", {}, dir);
    const keyless = accountCredentialEnv(withoutKey, { GOOGLE_API_KEY: FIRST_KEY }, dir);
    expect("GEMINI_API_KEY" in keyless).toBe(false);
    expect("GOOGLE_API_KEY" in keyless).toBe(false);
  });

  test("grok and github-copilot accounts use that account's OAuth access token", () => {
    const dir = tempDir();
    saveOAuthGrant("grok", { method: "device-code", access: "first-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    const grok = addProviderAccount("grok", {}, dir);
    saveOAuthGrant(grok, { method: "device-code", access: "grok-second-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    expect(accountCredentialEnv(grok, { XAI_API_KEY: "first-access" }, dir).XAI_API_KEY).toBe("grok-second-access");

    const copilot = addProviderAccount("github-copilot", {}, dir);
    saveOAuthGrant(copilot, { method: "device-code", access: "copilot-second-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    expect(accountCredentialEnv(copilot, { GITHUB_COPILOT_TOKEN: "first" }, dir).GITHUB_COPILOT_TOKEN).toBe("copilot-second-access");

    const unlogged = addProviderAccount("github-copilot", {}, dir);
    expect("GITHUB_COPILOT_TOKEN" in accountCredentialEnv(unlogged, { GITHUB_COPILOT_TOKEN: "first" }, dir)).toBe(false);
  });

  test("the first account and an unknown id get the env unchanged", () => {
    const dir = tempDir();
    renameProviderAccount("deepseek", "Personal", dir);
    const env = { DEEPSEEK_API_KEY: FIRST_KEY };
    expect(accountCredentialEnv("deepseek", env, dir)).toEqual(env);
    expect(accountCredentialEnv("groq", { GROQ_API_KEY: FIRST_KEY }, dir)).toEqual({ GROQ_API_KEY: FIRST_KEY });
    expect(accountCredentialEnv("foo-2", { X: "y" }, dir)).toEqual({ X: "y" });
  });
});

describe("a second account's key stays out of the shared env", () => {
  const touched: string[] = [];
  afterEach(() => {
    for (const key of touched.splice(0)) delete process.env[key];
  });

  test("never in apiKeys, never in envWithSavedApiKeys({}), never applied to process.env", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    const grok = addProviderAccount("grok", {}, dir);
    saveOAuthGrant(grok, { method: "device-code", access: "grok-second-access", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);

    expect(loadShellConfig(dir).apiKeys).toBeUndefined();
    const merged = envWithSavedApiKeys({}, dir);
    expect(Object.values(merged)).not.toContain(SECOND_KEY);
    expect(Object.values(merged)).not.toContain("grok-second-access");

    const applied = applySavedApiKeys(dir);
    touched.push(...applied);
    expect(Object.values(process.env)).not.toContain(SECOND_KEY);
    expect(Object.values(process.env)).not.toContain("grok-second-access");
    expect(loadShellConfig(dir).providerAccounts?.[id]?.apiKey).toBe(SECOND_KEY);
  });
});

describe("loadShellConfig keeps providerAccounts and drops malformed entries", () => {
  test("well-formed records survive a load; malformed ones are dropped silently", () => {
    const dir = tempDir();
    writeFileSync(
      shellConfigPath(dir),
      JSON.stringify({
        provider: "deepseek",
        providerAccounts: {
          "deepseek-2": { type: "deepseek", name: "Work", apiKey: SECOND_KEY, createdAt: "2026-12-16T00:00:00.000Z" },
          "deepseek-3": { type: "deepseek", name: "", createdAt: "2026-12-16T00:00:00.000Z" },
          "deepseek-4": { type: 7, name: "x", createdAt: "2026-12-16T00:00:00.000Z" },
          "deepseek-5": { type: "deepseek", name: "x" },
          "deepseek-6": { type: "deepseek", name: "x", apiKey: 5, createdAt: "2026-12-16T00:00:00.000Z" },
          "deepseek-7": "not an object",
          ["__proto__"]: { type: "deepseek", name: "x", createdAt: "2026-12-16T00:00:00.000Z" },
        },
      }),
      { mode: 0o600 },
    );
    const cfg = loadShellConfig(dir);
    expect(cfg.provider).toBe("deepseek");
    expect(Object.keys(cfg.providerAccounts ?? {})).toEqual(["deepseek-2"]);
    // `__proto__` was dropped, not assigned: assigning it would swap the map's
    // prototype for the record (no own key, so Object.keys alone cannot tell).
    expect(Object.getPrototypeOf(cfg.providerAccounts)).toBe(Object.prototype);
    expect((cfg.providerAccounts as Record<string, unknown>).type).toBeUndefined();
    expect(cfg.providerAccounts?.["deepseek-2"]).toEqual({
      type: "deepseek",
      name: "Work",
      apiKey: SECOND_KEY,
      createdAt: "2026-12-16T00:00:00.000Z",
    });
  });

  test("a non-object providerAccounts is dropped", () => {
    const dir = tempDir();
    writeFileSync(shellConfigPath(dir), JSON.stringify({ model: "m", providerAccounts: ["x"] }), { mode: 0o600 });
    expect(loadShellConfig(dir)).toEqual({ model: "m" });
  });
});
