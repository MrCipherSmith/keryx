// The provider-account rules the ACP providers API, the TUI `/connect` dialog
// and the review worker share (flow 542 review round). Temp config dirs only.
import { describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveOAuthGrant } from "./oauth/grants";
import * as accountLayer from "./provider-accounts";
import { addProviderAccount, listProviderAccounts, renameProviderAccount } from "./provider-accounts";
import {
  customProviderAccountRefusal,
  furtherAccountCredential,
  furtherAccountHasCredential,
  isEndpointLockedType,
  withNewProviderAccount,
} from "./provider-account-rules";
import { loadShellConfig, saveApiKey, saveProviderBaseUrl } from "./shell-config";

const tempDir = (): string => mkdtempSync(path.join(tmpdir(), "keryx-account-rules-"));
const grant = (access: string) => ({ method: "device-code" as const, access, obtainedAt: "2026-12-16T00:00:00.000Z" });

describe("isEndpointLockedType", () => {
  test("the vendor-fixed types are locked; others, and an account id, are not", () => {
    for (const type of ["github-copilot", "openai", "openai-codex"]) expect(isEndpointLockedType(type)).toBe(true);
    for (const type of ["deepseek", "grok", "anthropic", "ollama", "openai-2"]) expect(isEndpointLockedType(type)).toBe(false);
  });
});

describe("an account's own credential", () => {
  test("a further account's own key, never the first account's; nothing for the first account", () => {
    const dir = tempDir();
    saveApiKey("DEEPSEEK_API_KEY", "test-only-first", dir);
    const keyed = addProviderAccount("deepseek", { apiKey: "test-only-second" }, dir);
    const keyless = addProviderAccount("deepseek", {}, dir);
    renameProviderAccount("deepseek", "Main", dir);
    expect(furtherAccountCredential(keyed, dir)).toBe("test-only-second");
    expect(furtherAccountCredential(keyless, dir)).toBeUndefined();
    expect(furtherAccountCredential("deepseek", dir)).toBeUndefined();
    expect(furtherAccountCredential("groq", dir)).toBeUndefined();
    expect(furtherAccountHasCredential(keyed, dir)).toBe(true);
    expect(furtherAccountHasCredential(keyless, dir)).toBe(false);
  });

  test("a grok or Copilot account's access token is its credential; any account's own grant makes it signed in", () => {
    const dir = tempDir();
    const grok = addProviderAccount("grok", {}, dir);
    saveOAuthGrant(grok, grant("test-only-grok-access"), dir);
    expect(furtherAccountCredential(grok, dir)).toBe("test-only-grok-access");
    const codex = addProviderAccount("openai-codex", {}, dir);
    expect(furtherAccountHasCredential(codex, dir)).toBe(false);
    saveOAuthGrant(codex, grant("test-only-codex-access"), dir);
    expect(furtherAccountCredential(codex, dir)).toBeUndefined(); // codex reads no env key
    expect(furtherAccountHasCredential(codex, dir)).toBe(true);
  });
});

describe("customProviderAccountRefusal", () => {
  test("refuses a stored account id and <accountable type>-<n>, in any case", () => {
    const dir = tempDir();
    expect(customProviderAccountRefusal("deepseek-2", dir)).toBe('"deepseek-2" is reserved for deepseek accounts — choose another name');
    expect(customProviderAccountRefusal("DeepSeek-7", dir)).toBe('"DeepSeek-7" is reserved for deepseek accounts — choose another name');
    const id = addProviderAccount("deepseek", {}, dir);
    expect(customProviderAccountRefusal(id.toUpperCase(), dir)).toBe(`"${id.toUpperCase()}" is the id of a deepseek account`);
    for (const free of ["foo-2", "ollama-2", "my-deepseek", "my-gateway-2"]) expect(customProviderAccountRefusal(free, dir)).toBeUndefined();
  });
});

describe("withNewProviderAccount", () => {
  test("a verified account stays", async () => {
    const dir = tempDir();
    const run = await withNewProviderAccount("deepseek", { name: "Work", apiKey: "test-only-key" }, async (id) => ({ ok: true, value: id.length }), dir);
    expect(run).toEqual({ kind: "kept", id: "deepseek-2", value: 10 });
    expect(loadShellConfig(dir).providerAccounts?.["deepseek-2"]).toMatchObject({ type: "deepseek", name: "Work", apiKey: "test-only-key" });
  });

  test("an unverified account is removed with its key, grant and endpoint", async () => {
    const dir = tempDir();
    saveProviderBaseUrl("deepseek", "https://first.example", dir);
    const run = await withNewProviderAccount("deepseek", { apiKey: "test-only-key" }, async (id) => {
      saveProviderBaseUrl(id, "https://second.example", dir);
      saveOAuthGrant(id, grant("test-only-access"), dir);
      return { ok: false, value: "rejected" };
    }, dir);
    expect(run).toEqual({ kind: "removed", id: "deepseek-2", value: "rejected" });
    const config = loadShellConfig(dir);
    expect(config.providerAccounts).toEqual({});
    expect(config.oauthGrants?.["deepseek-2"]).toBeUndefined();
    expect(config.baseUrls).toEqual({ deepseek: "https://first.example" });
  });

  test("a verification that throws removes the account and hands the error back", async () => {
    const dir = tempDir();
    const boom = new TypeError("unexpected");
    const run = await withNewProviderAccount("deepseek", {}, async () => {
      throw boom;
    }, dir);
    expect(run).toEqual({ kind: "threw", id: "deepseek-2", error: boom });
    expect(listProviderAccounts(dir)).toEqual([]);
  });

  test("a removal that fails is reported as the leftover", async () => {
    const dir = tempDir();
    const spy = spyOn(accountLayer, "removeProviderAccount").mockImplementation(() => {
      throw new accountLayer.ProviderAccountError("could not remove deepseek-2: the file kept changing");
    });
    try {
      const run = await withNewProviderAccount("deepseek", {}, async () => ({ ok: false, value: undefined }), dir);
      expect(run).toEqual({ kind: "removed", id: "deepseek-2", value: undefined, leftover: "could not remove deepseek-2: the file kept changing" });
    } finally {
      spy.mockRestore();
    }
  });

  test("a refused add verifies nothing and saves nothing; any other add failure is thrown", async () => {
    const dir = tempDir();
    let verified = false;
    const verify = async () => {
      verified = true;
      return { ok: true, value: undefined };
    };
    expect(await withNewProviderAccount("ollama", {}, verify, dir)).toMatchObject({ kind: "refused" });
    expect(await withNewProviderAccount("deepseek", { name: "groq" }, verify, dir)).toEqual({
      kind: "refused",
      reason: 'account name "groq" is the id of another account (groq)',
    });
    expect(verified).toBe(false);
    expect(listProviderAccounts(dir)).toEqual([]);

    const spy = spyOn(accountLayer, "addProviderAccount").mockImplementation(() => {
      throw new TypeError("unexpected");
    });
    try {
      await expect(withNewProviderAccount("deepseek", {}, verify, dir)).rejects.toThrow(TypeError);
    } finally {
      spy.mockRestore();
    }
    expect(verified).toBe(false);
  });
});
