// The provider-account rules the ACP providers API, the TUI `/connect` dialog
// and the review worker share (flow 542 review round). Temp config dirs only.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveOAuthGrant } from "./oauth/grants";
import * as accountLayer from "./provider-accounts";
import { addProviderAccount, listProviderAccounts, renameProviderAccount } from "./provider-accounts";
import {
  customProviderAccountRefusal,
  furtherAccountCredential,
  furtherAccountCredentialSource,
  furtherAccountHasCredential,
  isEndpointLockedType,
  withNewProviderAccount,
} from "./provider-account-rules";
import { loadShellConfig, saveApiKey, saveProviderBaseUrl, shellConfigPath } from "./shell-config";

const roots: string[] = [];
const tempDir = (): string => {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-account-rules-"));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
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

describe("furtherAccountCredentialSource (ARC-R2-W5-F-002)", () => {
  test("the credential arrives with where it is stored, decided in one place", () => {
    const dir = tempDir();
    const keyed = addProviderAccount("grok", { apiKey: "test-only-grok-key" }, dir);
    const signedIn = addProviderAccount("grok", {}, dir);
    saveOAuthGrant(signedIn, grant("test-only-grok-access"), dir);
    const bare = addProviderAccount("grok", {}, dir);
    expect(furtherAccountCredentialSource(keyed, dir)).toEqual({ value: "test-only-grok-key", source: "api-key" });
    expect(furtherAccountCredentialSource(signedIn, dir)).toEqual({ value: "test-only-grok-access", source: "grant" });
    expect(furtherAccountCredentialSource(bare, dir)).toBeUndefined();
    expect(furtherAccountCredentialSource("grok", dir)).toBeUndefined();
    expect(furtherAccountCredential(keyed, dir)).toBe("test-only-grok-key");
    expect(furtherAccountCredential(signedIn, dir)).toBe("test-only-grok-access");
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

  test("an account removed after a failed verification never gives its id to the next add", async () => {
    const dir = tempDir();
    const failed = await withNewProviderAccount("deepseek", {}, async () => ({ ok: false, value: undefined }), dir);
    expect(failed).toMatchObject({ kind: "removed", id: "deepseek-2" });
    const kept = await withNewProviderAccount("deepseek", {}, async () => ({ ok: true, value: undefined }), dir);
    expect(kept).toMatchObject({ kind: "kept", id: "deepseek-3" });
  });

  // Root ignores directory permissions; Windows has no POSIX modes.
  test.skipIf(process.getuid?.() === 0 || process.platform === "win32")(
    "a removal that fails at the auth.json write is reported as the leftover, in the account layer's own words",
    async () => {
      const dir = tempDir();
      // auth.json becomes a link into a directory made read-only during the
      // verification: the account layer reads the record, and its write of the
      // removal fails at the file system (`ensureKeryxConfigDir` re-opens the
      // config dir itself, so the read-only directory is the link's target).
      const locked = path.join(dir, "locked");
      const run = await withNewProviderAccount(
        "deepseek",
        {},
        async () => {
          mkdirSync(locked);
          renameSync(shellConfigPath(dir), path.join(locked, "auth.json"));
          symlinkSync(path.join(locked, "auth.json"), shellConfigPath(dir));
          chmodSync(locked, 0o500);
          return { ok: false, value: undefined };
        },
        dir,
      );
      try {
        expect(run).toMatchObject({ kind: "removed", id: "deepseek-2", value: undefined });
        expect(run.kind === "removed" ? run.leftover : undefined).toStartWith("could not remove deepseek-2: ");
        expect(listProviderAccounts(dir).map((account) => account.id)).toEqual(["deepseek-2"]);
      } finally {
        chmodSync(locked, 0o700);
      }
    },
  );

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
