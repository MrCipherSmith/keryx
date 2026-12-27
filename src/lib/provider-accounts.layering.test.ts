// Flow 542 review round (T14): the account layer owns its rules and sits below
// the commands layer. One predicate says which ids are further accounts, one
// accessor says which env keys a type reads and where a further account's key
// lives, and neither the account layer nor the modules that only need an id's
// type import `src/commands/providers.ts` (the import cycle of review finding
// ARC-W1-F-005). Temp config dirs only.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  addProviderAccount,
  codexAccountOption,
  isFurtherAccount,
  listFurtherAccounts,
  providerEnvKeys,
  renameProviderAccount,
  accountCredentialEnv,
  ownAccountCredential,
} from "./provider-accounts";
import { oauthEnvKeyFor, saveOAuthGrant } from "./oauth/grants";
import { OPENAI_COMPAT_PROVIDERS } from "./provider-registry";
import { OPENAI_COMPAT_PROVIDERS as REEXPORTED_REGISTRY } from "../commands/providers";

const roots: string[] = [];
function tempDir(): string {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-accounts-layering-"));
  roots.push(root);
  return root;
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("isFurtherAccount / listFurtherAccounts", () => {
  test("a stored account of another type is a further account; the first account, renamed or not, is not", () => {
    const dir = tempDir();
    const second = addProviderAccount("deepseek", {}, dir);
    renameProviderAccount("deepseek", "Personal", dir);
    expect(isFurtherAccount(second, dir)).toBe(true);
    expect(isFurtherAccount("deepseek", dir)).toBe(false);
    expect(isFurtherAccount("foo-2", dir)).toBe(false);
    expect(isFurtherAccount("constructor", dir)).toBe(false);
  });

  test("listFurtherAccounts lists further accounts only, sorted, never a renamed first account", () => {
    const dir = tempDir();
    addProviderAccount("groq", {}, dir);
    addProviderAccount("deepseek", { name: "Work" }, dir);
    renameProviderAccount("deepseek", "Personal", dir);
    expect(listFurtherAccounts(dir).map((account) => [account.id, account.type, account.name])).toEqual([
      ["deepseek-2", "deepseek", "Work"],
      ["groq-2", "groq", "groq-2"],
    ]);
  });
});

describe("providerEnvKeys", () => {
  test("registry types read their registry env key; native types their own, gemini's fallback after its primary", () => {
    expect(providerEnvKeys("deepseek")).toEqual(["DEEPSEEK_API_KEY"]);
    expect(providerEnvKeys("grok")).toEqual(["XAI_API_KEY"]);
    expect(providerEnvKeys("anthropic")).toEqual(["ANTHROPIC_API_KEY"]);
    expect(providerEnvKeys("openai")).toEqual(["OPENAI_API_KEY"]);
    expect(providerEnvKeys("gemini")).toEqual(["GEMINI_API_KEY", "GOOGLE_API_KEY"]);
    expect(providerEnvKeys("openai-codex")).toEqual([]);
    expect(providerEnvKeys("ollama")).toEqual([]);
  });

  test("every registry entry with an env key answers with exactly that key", () => {
    for (const entry of OPENAI_COMPAT_PROVIDERS) {
      expect(providerEnvKeys(entry.name)).toEqual(entry.envKey === undefined ? [] : [entry.envKey]);
    }
  });
});

describe("OAuth access tokens of further accounts", () => {
  test("every type the grant store maps onto an env key carries a further account's token on that key", () => {
    const dir = tempDir();
    for (const type of ["grok", "github-copilot"]) {
      const envKey = oauthEnvKeyFor(type);
      expect(envKey).toBeDefined();
      const id = addProviderAccount(type, {}, dir);
      saveOAuthGrant(id, { method: "device-code", access: `${type}-second-access`, obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
      expect(accountCredentialEnv(id, { [envKey!]: "first" }, dir)[envKey!]).toBe(`${type}-second-access`);
    }
  });

  test("a type the grant store does not map never takes a further account's grant as its key", () => {
    const dir = tempDir();
    const id = addProviderAccount("deepseek", {}, dir);
    saveOAuthGrant(id, { method: "device-code", access: "not-a-key", obtainedAt: "2026-12-16T00:00:00.000Z" }, dir);
    expect(oauthEnvKeyFor("deepseek")).toBeUndefined();
    expect("DEEPSEEK_API_KEY" in accountCredentialEnv(id, { DEEPSEEK_API_KEY: "first" }, dir)).toBe(false);
  });
});

describe("ownAccountCredential", () => {
  test("the key a further account carries in its own record; nothing for the first account or an id that is not an account", () => {
    const dir = tempDir();
    const keyed = addProviderAccount("deepseek", { apiKey: "test-only-second" }, dir);
    const keyless = addProviderAccount("deepseek", {}, dir);
    renameProviderAccount("deepseek", "Personal", dir);
    expect(ownAccountCredential(keyed, dir)).toEqual({ value: "test-only-second", source: "api-key" });
    expect(ownAccountCredential(keyless, dir)).toBeUndefined();
    expect(ownAccountCredential("deepseek", dir)).toBeUndefined();
    expect(ownAccountCredential("groq", dir)).toBeUndefined();
    expect(ownAccountCredential("constructor", dir)).toBeUndefined();
  });
});

describe("codexAccountOption", () => {
  test("a further openai-codex account names itself; the first account and other types pass nothing", () => {
    expect(codexAccountOption("openai-codex-2", "openai-codex")).toEqual({ account: "openai-codex-2" });
    expect(codexAccountOption("openai-codex", "openai-codex")).toEqual({});
    expect(codexAccountOption("deepseek-2", "deepseek")).toEqual({});
  });
});

/** Every module specifier `file` imports at runtime (type-only imports are erased by the transpiler). */
function runtimeImports(file: string): string[] {
  const source = readFileSync(path.join(import.meta.dir, file), "utf8");
  return new Bun.Transpiler({ loader: "ts" }).scanImports(source).map((entry) => entry.path);
}

describe("import layering (no account-layer cycle through the commands layer)", () => {
  test("the account layer and its registry never import src/commands/providers", () => {
    for (const file of ["provider-accounts.ts", "provider-account-records.ts", "provider-registry.ts"]) {
      expect(runtimeImports(file).filter((specifier) => specifier.endsWith("commands/providers"))).toEqual([]);
    }
  });

  test("the registry imports no commands/ module and the curated list it reads is a leaf (ARC-R3-W5-F-002)", () => {
    expect(runtimeImports("provider-registry.ts")).toEqual(["./curated-model-lists"]);
    expect(runtimeImports("curated-model-lists.ts")).toEqual([]);
    expect(runtimeImports(path.join("..", "commands", "curated-model-lists.ts"))).toEqual(["../lib/curated-model-lists"]);
  });

  test("the record leaf reads auth.json and nothing else, so the grant store and catalogue can import it without a cycle", () => {
    expect(runtimeImports("provider-account-records.ts")).toEqual(["./shell-config"]);
  });

  test("the external block list resolves a type through the record leaf only", () => {
    const imports = runtimeImports("external-providers.ts");
    expect(imports).toContain("./provider-account-records");
    expect(imports).not.toContain("./provider-accounts");
  });

  test("the grant store, the auth catalogue and the login flow resolve a type through the record leaf, never the account layer", () => {
    for (const file of ["grants.ts", "catalog.ts", "login.ts"]) {
      const imports = runtimeImports(path.join("oauth", file));
      expect(imports).toContain("../provider-account-records");
      expect(imports).not.toContain("../provider-accounts");
    }
  });

  test("commands/providers re-exports the registry it no longer defines", () => {
    expect(REEXPORTED_REGISTRY).toBe(OPENAI_COMPAT_PROVIDERS);
  });

  test("commands/providers no longer re-exports the account layer's codexAccountOption", async () => {
    const providers = await import("../commands/providers");
    expect("codexAccountOption" in providers).toBe(false);
  });

  test("keryx auth imports nothing from keryx providers at runtime", () => {
    const imports = runtimeImports(path.join("..", "commands", "auth.ts"));
    expect(imports.filter((specifier) => specifier === "./providers")).toEqual([]);
  });
});
