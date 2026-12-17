// Flow 542 T10: several accounts of one provider type in the TUI `/connect`
// dialog. The pure half (`provider-accounts-flow.ts`) is tested directly; the
// dialog half mounts the real `selectProviderModelInTui` inside the real shell
// chrome, the same harness as `connect-modal.test.ts`, with a temp config dir
// and a fake fetch — never the real home, never the network.
import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandsForMode } from "../commands/agent-commands";
import type { DetectedProvider } from "../commands/select";
import type { NormalizedRequest } from "../harness/provider/types";
import { CODEX_VERSION_REGISTRY_URL } from "../lib/oauth/codex-catalog-version";
import { modelsFailureLine } from "../commands/providers";
import { saveOAuthGrant } from "../lib/oauth/grants";
import * as openUrlLayer from "../lib/oauth/open-url";
import * as accountLayer from "../lib/provider-accounts";
import { addProviderAccount, listProviderAccounts, setProviderAccountKey } from "../lib/provider-accounts";
import { customProviderAccountRefusal, removeNewAccount, withNewProviderAccount } from "../lib/provider-account-rules";
import { saveCustomCompatProvider } from "../lib/provider-config";
import * as shellConfigLayer from "../lib/shell-config";
import { loadShellConfig, saveApiKey, saveProviderBaseUrl, shellConfigPath } from "../lib/shell-config";
import {
  accountRowLabel,
  addAccountOfferTypes,
  addAccountRowType,
  hasConnectCredential,
  heldApiKey,
  loadAccountIndex,
  newAccountNameOption,
  newAccountRow,
  renameAccountForConnect,
  stepConnectRowAction,
} from "./provider-accounts-flow";
import { createShellChrome, type ShellChrome } from "./shell-chrome";
import { filterConnectedDetectedProviders, selectProviderModelInTui } from "./tui-shell";

const FIRST_KEY = "sk-first-account-key";
const SECOND_KEY = "sk-second-account-key";
const ENV_KEYS = ["DEEPSEEK_API_KEY"] as const;

/** Rows as `detectProviders` lists them: a registry type carries its endpoint (`resolveProviderBaseUrl`). */
const DEEPSEEK: DetectedProvider = {
  name: "deepseek", label: "DeepSeek", models: ["deepseek-chat"], envKey: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com",
};
const GROQ: DetectedProvider = { name: "groq", label: "Groq", models: ["llama-3.3-70b-versatile"], envKey: "GROQ_API_KEY", baseUrl: "https://api.groq.com/openai/v1" };
const OPENAI: DetectedProvider = { name: "openai", label: "OpenAI API", models: ["gpt-x"], envKey: "OPENAI_API_KEY", baseUrl: "https://api.openai.com" };
const GROK: DetectedProvider = { name: "grok", label: "xAI (Grok)", models: ["grok-x"], envKey: "XAI_API_KEY", baseUrl: "https://api.x.ai/v1" };
const ANTHROPIC: DetectedProvider = { name: "anthropic", label: "Anthropic", models: ["claude-x"], envKey: "ANTHROPIC_API_KEY" };
const CODEX: DetectedProvider = { name: "openai-codex", label: "ChatGPT / Codex", models: [] };

/**
 * A further account's row, as `detectProviders` lists it: the type's row under the account id and
 * name, with the endpoint saved for the account, else the type's default.
 */
function accountRow(id: string, name = id, baseUrl = DEEPSEEK.baseUrl): DetectedProvider {
  return { ...DEEPSEEK, name: id, label: name, ...(baseUrl !== undefined ? { baseUrl } : {}) };
}

let configDir: string;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), "keryx-connect-accounts-"));
  for (const k of ENV_KEYS) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  rmSync(configDir, { recursive: true, force: true });
});

/**
 * Answers a live model list only for the first or the second account's key; anything else is refused.
 * `empty` keys are accepted with no models.
 */
function keyedFetch(
  accepted: readonly string[] = [FIRST_KEY, SECOND_KEY],
  empty: readonly string[] = [],
): { fetchFn: typeof fetch; bearers: string[]; urls: string[]; headers: Headers[] } {
  const bearers: string[] = [];
  const urls: string[] = [];
  const headers: Headers[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = new Headers(init?.headers);
    const auth = sent.get("authorization") ?? "";
    bearers.push(auth);
    urls.push(String(input));
    headers.push(sent);
    if (empty.some((key) => auth === `Bearer ${key}`)) return { ok: true, json: async () => ({ data: [] }) } as Response;
    if (!accepted.some((key) => auth === `Bearer ${key}`)) return { ok: false, status: 401, text: async () => "" } as Response;
    return { ok: true, json: async () => ({ data: [{ id: "m1" }, { id: "m2" }] }) } as Response;
  }) as unknown as typeof fetch;
  return { fetchFn, bearers, urls, headers };
}

/**
 * Make the next write of auth.json fail at the file system, as a full or read-only disk would: it
 * becomes a link into a directory that turns read-only. Returns the undo. (The account layer re-opens
 * the config dir itself, so the read-only directory is the link's target.)
 */
function lockAuthJson(dir: string): () => void {
  const locked = join(dir, "locked");
  mkdirSync(locked);
  renameSync(shellConfigPath(dir), join(locked, "auth.json"));
  symlinkSync(join(locked, "auth.json"), shellConfigPath(dir));
  chmodSync(locked, 0o500);
  return () => chmodSync(locked, 0o700);
}

/** Root ignores directory permissions; Windows has no POSIX modes. */
const CAN_LOCK_DIRECTORIES = process.getuid?.() !== 0 && process.platform !== "win32";

// ---------------------------------------------------------------------------
// The pure half
// ---------------------------------------------------------------------------

describe("creating, naming and abandoning an account", () => {
  /** Create a further account of `type` from the name step's entry, verified by nothing: it stays. */
  const create = (type: string, entered: string, suggested: string) =>
    withNewProviderAccount(type, newAccountNameOption(entered, suggested), async () => ({ ok: true, value: undefined }), configDir);

  test("a named deepseek account is stored with its type and name; an empty or unchanged name takes the id", async () => {
    expect(newAccountNameOption("  work ", "deepseek-2")).toEqual({ name: "work" });
    expect(newAccountNameOption("   ", "deepseek-2")).toEqual({});
    expect(newAccountNameOption("deepseek-2", "deepseek-2")).toEqual({});
    expect(await create("deepseek", "  work ", "deepseek-2")).toMatchObject({ kind: "kept", id: "deepseek-2" });
    expect(await create("deepseek", "", "deepseek-3")).toMatchObject({ kind: "kept", id: "deepseek-3" });
    expect(await create("deepseek", "deepseek-4", "deepseek-4")).toMatchObject({ kind: "kept", id: "deepseek-4" });
    expect(listProviderAccounts(configDir).map((a) => [a.id, a.type, a.name])).toEqual([
      ["deepseek-2", "deepseek", "work"],
      ["deepseek-3", "deepseek", "deepseek-3"],
      ["deepseek-4", "deepseek", "deepseek-4"],
    ]);
  });

  test("a duplicate, control-character or type-id name is refused as worded and saves nothing", async () => {
    expect((await create("deepseek", "work", "deepseek-2")).kind).toBe("kept");
    expect(await create("deepseek", "Work", "deepseek-3")).toEqual({ kind: "refused", reason: 'account name "Work" is already used by deepseek-2' });
    expect(await create("deepseek", "a\u0007b", "deepseek-3")).toEqual({ kind: "refused", reason: "account name contains a control character" });
    expect(await create("deepseek", "groq", "deepseek-3")).toEqual({ kind: "refused", reason: 'account name "groq" is the id of another account (groq)' });
    expect(listProviderAccounts(configDir).map((a) => a.id)).toEqual(["deepseek-2"]);
  });

  test("a type that cannot have accounts is refused", async () => {
    const refused = await create("ollama", "", "ollama-2");
    expect(refused.kind).toBe("refused");
    expect(refused.kind === "refused" ? refused.reason : "").toContain("ollama cannot have more than one account");
    expect(listProviderAccounts(configDir)).toEqual([]);
  });

  test("the key goes onto the account record only: not apiKeys, not process.env", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const id = addProviderAccount("deepseek", { name: "work" }, configDir);
    setProviderAccountKey(id, SECOND_KEY, configDir);
    const config = loadShellConfig(configDir);
    expect(config.providerAccounts?.[id]?.apiKey).toBe(SECOND_KEY);
    expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });
    expect(Object.values(process.env)).not.toContain(SECOND_KEY);
  });

  test("saving a key on something that is not a further account throws and writes nothing, a renamed first account included", () => {
    expect(() => setProviderAccountKey("deepseek", SECOND_KEY, configDir)).toThrow("deepseek is not a provider account");
    expect(loadShellConfig(configDir).providerAccounts).toBeUndefined();
    // Renaming the first account gives it a record whose type is its own id: still not a further account.
    expect(renameAccountForConnect("deepseek", "main", configDir)).toEqual({ ok: true, value: "main" });
    expect(() => setProviderAccountKey("deepseek", SECOND_KEY, configDir)).toThrow("first account of its type");
    expect(loadShellConfig(configDir).providerAccounts?.["deepseek"]?.apiKey).toBeUndefined();
  });

  test("an account whose connect does not finish is removed with its grant and endpoint, and nothing of the first account", async () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    saveProviderBaseUrl("deepseek", "https://first.example", configDir);
    const run = await withNewProviderAccount("deepseek", { apiKey: SECOND_KEY }, async (id) => {
      saveProviderBaseUrl(id, "https://second.example", configDir);
      saveOAuthGrant(id, { method: "device-code", access: "second-access", obtainedAt: new Date().toISOString() }, configDir);
      return { ok: false, value: "gave up" };
    }, configDir);
    expect(run).toEqual({ kind: "removed", id: "deepseek-2", value: "gave up" });
    const config = loadShellConfig(configDir);
    expect(config.providerAccounts).toEqual({});
    expect(config.oauthGrants?.["deepseek-2"]).toBeUndefined();
    expect(config.baseUrls).toEqual({ deepseek: "https://first.example" });
    expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });
  });

  test("rename changes the name; a refusal changes nothing; the first account can be renamed too", () => {
    const id = addProviderAccount("deepseek", { name: "work" }, configDir);
    expect(renameAccountForConnect(id, " personal ", configDir)).toEqual({ ok: true, value: "personal" });
    expect(renameAccountForConnect("deepseek", "Personal", configDir)).toEqual({
      ok: false,
      reason: 'account name "Personal" is already used by deepseek-2',
    });
    expect(renameAccountForConnect("deepseek", "main", configDir)).toEqual({ ok: true, value: "main" });
    expect(listProviderAccounts(configDir).map((a) => [a.id, a.name])).toEqual([
      ["deepseek", "main"],
      ["deepseek-2", "personal"],
    ]);
  });

  test("an unexpected rename failure is thrown, never shown as a refusal", () => {
    const spy = spyOn(accountLayer, "renameProviderAccount").mockImplementation(() => {
      throw new TypeError("unexpected");
    });
    try {
      expect(() => renameAccountForConnect("deepseek", "main", configDir)).toThrow(TypeError);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("a new account's row", () => {
  test("carries its type's env key even where the type row leaves it out", () => {
    expect(newAccountRow({ name: "gemini", models: [] }, "gemini-2", "x").envKey).toBe("GEMINI_API_KEY");
    expect(newAccountRow({ name: "deepseek", models: [] }, "deepseek-2", "x").envKey).toBe("DEEPSEEK_API_KEY");
    expect(newAccountRow(DEEPSEEK, "deepseek-2", "work (DeepSeek)")).toEqual({ ...DEEPSEEK, name: "deepseek-2", label: "work (DeepSeek)" });
  });
});

describe("the credential guard looks at THIS account", () => {
  test("a new account holds no key even when the first account has one in the env and on disk", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const env = { DEEPSEEK_API_KEY: FIRST_KEY };
    const id = addProviderAccount("deepseek", {}, configDir);
    expect(heldApiKey("deepseek", "DEEPSEEK_API_KEY", env, configDir)).toBe(FIRST_KEY);
    expect(heldApiKey(id, "DEEPSEEK_API_KEY", env, configDir)).toBeUndefined();
    expect(hasConnectCredential(id, "DEEPSEEK_API_KEY", env, configDir)).toBe(false);

    setProviderAccountKey(id, SECOND_KEY, configDir);
    expect(heldApiKey(id, "DEEPSEEK_API_KEY", env, configDir)).toBe(SECOND_KEY);
    expect(hasConnectCredential(id, "DEEPSEEK_API_KEY", env, configDir)).toBe(true);
  });

  test("a renamed first account keeps its key from the env or the saved slot; an empty env value is no key", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    renameAccountForConnect("deepseek", "main", configDir);
    expect(heldApiKey("deepseek", "DEEPSEEK_API_KEY", { DEEPSEEK_API_KEY: SECOND_KEY }, configDir)).toBe(SECOND_KEY);
    expect(heldApiKey("deepseek", "DEEPSEEK_API_KEY", {}, configDir)).toBe(FIRST_KEY);
    expect(heldApiKey("groq", "GROQ_API_KEY", { GROQ_API_KEY: "" }, configDir)).toBeUndefined();
    expect(hasConnectCredential("groq", "GROQ_API_KEY", { GROQ_API_KEY: "" }, configDir)).toBe(false);
  });

  test("the legacy ChatGPT grant saved under openai is not an OpenAI platform key", () => {
    saveOAuthGrant("openai", { method: "device-code", access: "legacy-chatgpt", obtainedAt: new Date().toISOString() }, configDir);
    expect(hasConnectCredential("openai", "OPENAI_API_KEY", {}, configDir)).toBe(false);
  });

  test("a device-code account counts its own grant only", () => {
    saveOAuthGrant("openai-codex", { method: "device-code", access: "first", obtainedAt: new Date().toISOString() }, configDir);
    const id = addProviderAccount("openai-codex", {}, configDir);
    expect(hasConnectCredential("openai-codex", undefined, {}, configDir)).toBe(true);
    expect(hasConnectCredential(id, undefined, {}, configDir)).toBe(false);
    saveOAuthGrant(id, { method: "device-code", access: "second", obtainedAt: new Date().toISOString() }, configDir);
    expect(hasConnectCredential(id, undefined, {}, configDir)).toBe(true);
  });
});

describe("rows, offers and navigation", () => {
  test("an account row reads 'name (Type)'; a provider with no record keeps its label", () => {
    const id = addProviderAccount("deepseek", { name: "work" }, configDir);
    const index = loadAccountIndex(configDir);
    expect(accountRowLabel(DEEPSEEK, "DeepSeek", index)).toBe("DeepSeek");
    expect(accountRowLabel(accountRow(id, "work"), "DeepSeek", index)).toBe("work (DeepSeek)");
    renameAccountForConnect("deepseek", "DeepSeek", configDir);
    expect(accountRowLabel(DEEPSEEK, "DeepSeek", loadAccountIndex(configDir))).toBe("DeepSeek");
  });

  test("a further account named like its type's label still shows the type, so it never reads like the first account's row", () => {
    const id = addProviderAccount("openai", { name: "OpenAI API" }, configDir);
    const index = loadAccountIndex(configDir);
    const further = { ...OPENAI, name: id, label: "OpenAI API" };
    expect(accountRowLabel(OPENAI, "OpenAI API", index)).toBe("OpenAI API");
    expect(accountRowLabel(further, "OpenAI API", index)).toBe("OpenAI API (OpenAI API)");
    // The first account, once renamed to its type's label, still collapses.
    renameAccountForConnect("openai", "OpenAI API", configDir);
    expect(accountRowLabel(OPENAI, "OpenAI API", loadAccountIndex(configDir))).toBe("OpenAI API");
  });

  test("only a connected accountable type offers another account", () => {
    const id = addProviderAccount("deepseek", {}, configDir);
    const index = loadAccountIndex(configDir);
    const ollama: DetectedProvider = { name: "ollama", models: ["llama3"] };
    const all = [DEEPSEEK, GROQ, ollama, accountRow(id)];
    expect([...addAccountOfferTypes(all, [GROQ, ollama], index)]).toEqual(["groq"]);
    // A connected further account makes its type offer one too; the account row itself never does.
    expect([...addAccountOfferTypes(all, [accountRow(id)], index)]).toEqual(["deepseek"]);
    expect(addAccountRowType("__add_account__:deepseek")).toBe("deepseek");
    expect(addAccountRowType("deepseek")).toBeUndefined();
  });

  test("a renamable row cycles through Rename; any other row keeps the three-target cycle", () => {
    expect(stepConnectRowAction("disconnect", "right", true)).toBe("rename");
    expect(stepConnectRowAction("rename", "right", true)).toBe("label");
    expect(stepConnectRowAction("label", "left", true)).toBe("rename");
    expect(stepConnectRowAction("disconnect", "right", false)).toBe("label");
    expect(stepConnectRowAction("label", "left", false)).toBe("disconnect");
    // A stale Rename highlight on a row with no [Rename] button steps as if it were on Disconnect (TST-R5-W6-F-001).
    for (const direction of ["left", "right"] as const) {
      expect(stepConnectRowAction("rename", direction, false)).toBe(stepConnectRowAction("disconnect", direction, false));
    }
    expect(stepConnectRowAction("rename", "right", false)).toBe("label");
  });

  test("the custom-provider name check refuses account ids and <accountable type>-<n>", () => {
    expect(customProviderAccountRefusal("deepseek-2", configDir)).toBe('"deepseek-2" is reserved for deepseek accounts — choose another name');
    expect(customProviderAccountRefusal("openai-codex-7", configDir)).toContain("reserved for openai-codex accounts");
    const id = addProviderAccount("deepseek", { name: "work" }, configDir);
    expect(customProviderAccountRefusal(id.toUpperCase(), configDir)).toBe(`"${id.toUpperCase()}" is the id of a deepseek account`);
    expect(customProviderAccountRefusal("foo-2", configDir)).toBeUndefined();
    expect(customProviderAccountRefusal("ollama-2", configDir)).toBeUndefined();
    expect(customProviderAccountRefusal("my-deepseek", configDir)).toBeUndefined();
  });
});

describe("filterConnectedDetectedProviders checks each account's own credential", () => {
  test("a further account without its own key is not connected, even when the first account's key works", async () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const keyless = addProviderAccount("deepseek", {}, configDir);
    const keyed = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, configDir);
    const { fetchFn, bearers } = keyedFetch();
    const connected = await filterConnectedDetectedProviders([DEEPSEEK, accountRow(keyless), accountRow(keyed)], {
      fetch: fetchFn,
      env: {},
      configDir,
    });
    expect(connected.map((d) => d.name)).toEqual(["deepseek", keyed]);
    expect(bearers).toEqual([`Bearer ${FIRST_KEY}`, `Bearer ${SECOND_KEY}`]);
  });

  test("a further anthropic account is connected by its own key only, never ANTHROPIC_API_KEY", async () => {
    const keyless = addProviderAccount("anthropic", {}, configDir);
    const keyed = addProviderAccount("anthropic", { apiKey: SECOND_KEY }, configDir);
    const rows = [ANTHROPIC, { ...ANTHROPIC, name: keyless, label: keyless }, { ...ANTHROPIC, name: keyed, label: keyed }];
    const connected = await filterConnectedDetectedProviders(rows, { fetch: keyedFetch().fetchFn, env: { ANTHROPIC_API_KEY: FIRST_KEY }, configDir });
    expect(connected.map((d) => d.name)).toEqual(["anthropic", keyed]);
  });

  const grantOf = (access: string) => ({ method: "device-code" as const, access, obtainedAt: new Date().toISOString() });

  test("a further Copilot account signed in by device login: its grant is the bearer, and the probe carries Copilot's headers", async () => {
    // GitHub Copilot is device-code only: the account holds a grant, never a key.
    const id = addProviderAccount("github-copilot", {}, configDir);
    saveOAuthGrant(id, grantOf(SECOND_KEY), configDir);
    const { fetchFn, headers } = keyedFetch();
    const row: DetectedProvider = { name: id, label: id, models: [], envKey: "GITHUB_COPILOT_TOKEN", baseUrl: "https://api.githubcopilot.com" };
    const connected = await filterConnectedDetectedProviders([row], { fetch: fetchFn, env: {}, configDir });
    expect(connected.map((d) => d.name)).toEqual([id]);
    expect(headers[0]?.get("Copilot-Integration-Id")).toBe("vscode-chat");
    expect(headers[0]?.get("authorization")).toBe(`Bearer ${SECOND_KEY}`);
  });

  test("a further grok account is connected by its own grant only", async () => {
    saveApiKey("XAI_API_KEY", FIRST_KEY, configDir);
    const without = addProviderAccount("grok", {}, configDir);
    const withGrant = addProviderAccount("grok", {}, configDir);
    saveOAuthGrant(withGrant, grantOf(SECOND_KEY), configDir);
    const { fetchFn, bearers } = keyedFetch();
    const rows = [GROK, { ...GROK, name: without, label: without }, { ...GROK, name: withGrant, label: withGrant }];
    const connected = await filterConnectedDetectedProviders(rows, { fetch: fetchFn, env: {}, configDir });
    expect(connected.map((d) => d.name)).toEqual(["grok", withGrant]);
    expect(bearers).toEqual([`Bearer ${FIRST_KEY}`, `Bearer ${SECOND_KEY}`]);
  });

  test("a further codex account is connected by its own grant, and its model list is fetched with that grant", async () => {
    const grant = (access: string, accountId: string) => ({
      method: "device-code" as const, access, accountId, expires: Date.now() + 3_600_000, obtainedAt: new Date().toISOString(),
    });
    saveOAuthGrant("openai-codex", grant("first-access", "first-account"), configDir);
    const without = addProviderAccount("openai-codex", {}, configDir);
    const withGrant = addProviderAccount("openai-codex", {}, configDir);
    saveOAuthGrant(withGrant, grant("second-access", "second-account"), configDir);
    const modelCalls: { authorization: string | null; account: string | null }[] = [];
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === CODEX_VERSION_REGISTRY_URL) return Response.json({ name: "@openai/codex", version: "0.159.2" });
      const headers = new Headers(init?.headers);
      modelCalls.push({ authorization: headers.get("authorization"), account: headers.get("chatgpt-account-id") });
      return Response.json({ models: [{ slug: "gpt-6-sol", visibility: "list" }] });
    }) as typeof fetch;
    const rows = [CODEX, { ...CODEX, name: without, label: without }, { ...CODEX, name: withGrant, label: withGrant }];
    const connected = await filterConnectedDetectedProviders(rows, { fetch: fetchFn, env: {}, configDir });
    expect(connected.map((d) => d.name)).toEqual(["openai-codex", withGrant]);
    expect(modelCalls.at(-1)).toEqual({ authorization: "Bearer second-access", account: "second-account" });
  });
});

// ---------------------------------------------------------------------------
// The dialog
// ---------------------------------------------------------------------------

async function loadOpenTui(): Promise<{
  core: typeof import("@opentui/core");
  testing: typeof import("@opentui/core/testing");
} | undefined> {
  try {
    // SEQUENTIAL, never `Promise.all` — see `shell-chrome.test.ts`'s own loader.
    const core = await import("@opentui/core");
    const testing = await import("@opentui/core/testing");
    return { core, testing };
  } catch {
    return undefined;
  }
}

type OtuiBundle = NonNullable<Awaited<ReturnType<typeof loadOpenTui>>>;
type TestSetup = Awaited<ReturnType<OtuiBundle["testing"]["createTestRenderer"]>>;
type Mounted = TestSetup & { chrome: ShellChrome; destroy: () => void };

const OTUI = await loadOpenTui();
const otuiTest = test.skipIf(OTUI === undefined);
const otuiLockedTest = test.skipIf(OTUI === undefined || !CAN_LOCK_DIRECTORIES);

function requireOtui(): OtuiBundle {
  if (OTUI === undefined) throw new Error("unreachable: otuiTest skips without @opentui/core");
  return OTUI;
}

const ESC_PARSER_TIMEOUT_MS = 50;

async function mountChrome(otui: OtuiBundle, size: { width: number; height: number } = { width: 120, height: 40 }): Promise<Mounted> {
  const setup = await otui.testing.createTestRenderer(size);
  const chrome = await createShellChrome(otui.core, setup.renderer, {
    title: "keryx · chrome",
    status: "s/m",
    footerHint: "/ commands",
    placeholder: "ask keryx",
    commands: commandsForMode("agent"),
  });
  await setup.flush();
  return {
    ...setup,
    chrome,
    destroy: () => {
      chrome.destroy();
      setup.renderer.destroy();
    },
  };
}

async function pressEscape(h: TestSetup): Promise<void> {
  h.mockInput.pressEscape();
  await new Promise((resolve) => setTimeout(resolve, ESC_PARSER_TIMEOUT_MS * 3));
  await h.flush();
}

/** Wait for a frame matching `predicate`; throws with the last frame when the deadline passes. */
async function waitFor(h: TestSetup, predicate: (frame: string) => boolean, deadlineMs = 3_000): Promise<string> {
  const until = Date.now() + deadlineMs;
  for (;;) {
    await h.flush();
    const frame = h.captureCharFrame();
    if (predicate(frame)) return frame;
    if (Date.now() >= until) throw new Error(`no matching frame within ${deadlineMs} ms; the last frame was:\n${frame}`);
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

/** Zero-based `{ row, col }` of `needle` within the frame line containing `rowNeedle` (col + 1: inside the text). */
function locate(frame: string, rowNeedle: string, needle: string): { row: number; col: number } {
  const lines = frame.split("\n");
  const row = lines.findIndex((line) => line.includes(rowNeedle));
  if (row < 0) return { row: -1, col: -1 };
  const col = lines[row]!.indexOf(needle);
  return { row, col: col < 0 ? -1 : col + 1 };
}

/** Replace the focused input's text: the name steps open prefilled. */
async function retype(h: TestSetup, text: string): Promise<void> {
  for (let i = 0; i < 40; i += 1) h.mockInput.pressBackspace();
  await h.mockInput.typeText(text);
  await h.flush();
}

/** Keep the endpoint the new account's base-URL step offers (a type with an endpoint shows one). */
async function keepEndpoint(h: TestSetup, accountLabel: string): Promise<void> {
  await waitFor(h, (f) => f.includes(`${accountLabel} endpoint URL`));
  h.mockInput.pressEnter();
  await h.flush();
}

/** Open the Add tab and highlight the "another account" row (the one right under its type's row). */
async function openAddAnotherAccount(h: TestSetup, typeLabel: string): Promise<void> {
  await waitFor(h, (f) => f.includes("[Disconnect]"));
  await h.mockInput.pressKeys(["a"]);
  await waitFor(h, (f) => f.includes(`Another ${typeLabel} account`));
  h.mockInput.pressArrow("down");
  await h.flush();
}

describe("Add tab — another account of a connected provider", () => {
  otuiTest("names the account, asks for ITS key although the first has one, and stores the key on the account only", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn, bearers } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      const nameStep = await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      expect(nameStep).toContain("deepseek-2"); // prefilled with the id it gets

      await retype(h, "work");
      h.mockInput.pressEnter();
      await keepEndpoint(h, "work (DeepSeek)");
      // The guard asked although DEEPSEEK_API_KEY (the first account's) is saved, and says where the key goes.
      const keyStep = await waitFor(h, (f) => f.includes("Kept on account deepseek-2 only"));
      expect(keyStep).not.toContain("Set as DEEPSEEK_API_KEY");
      await h.mockInput.typeText(SECOND_KEY);
      h.mockInput.pressEnter();

      const done = await waitFor(h, (f) => f.includes("connected —") && f.includes("[Disconnect]"));
      expect(done).toContain("work (DeepSeek) connected — 2 model(s)");
      expect(done).toContain("work (DeepSeek)");
      expect(done).not.toContain(SECOND_KEY);
      expect(bearers.at(-1)).toBe(`Bearer ${SECOND_KEY}`);

      const config = loadShellConfig(configDir);
      expect(config.providerAccounts?.["deepseek-2"]).toMatchObject({ type: "deepseek", name: "work", apiKey: SECOND_KEY });
      expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });
      expect(config.baseUrls).toEqual({ "deepseek-2": "https://api.deepseek.com" });
      expect(process.env.DEEPSEEK_API_KEY).toBeUndefined();

      // Disconnecting the account just added takes it off the Add tab too.
      const disc = locate(done, "work (DeepSeek)  ", "[Disconnect]");
      await h.mockMouse.click(disc.col, disc.row);
      const armed = await waitFor(h, (f) => f.includes("disconnect 'work (DeepSeek)'?"));
      const again = locate(armed, "work (DeepSeek)  ", "[Disconnect]");
      await h.mockMouse.click(again.col, again.row);
      await waitFor(h, (f) => f.includes("1 connected") && !f.includes("work (DeepSeek)  "));
      await h.mockInput.pressKeys(["a"]);
      const add = await waitFor(h, (f) => f.includes("Add custom provider"));
      expect(add).not.toContain("work");
      expect(loadShellConfig(configDir).providerAccounts).toEqual({});

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("a refused name is shown inline and asked again; nothing is saved until a name is accepted", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      await retype(h, "groq");
      h.mockInput.pressEnter();
      const refused = await waitFor(h, (f) => f.includes("is the id of another account"));
      expect(refused).toContain('account name "groq" is the id of another account (groq)');
      expect(listProviderAccounts(configDir)).toEqual([]);

      await pressEscape(h); // back out of the name step: nothing created
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("Name the new"));
      expect(listProviderAccounts(configDir)).toEqual([]);

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  // TST-R3-W2-F-002: the retry is code of its own: the typed key replaces the candidate and is re-probed.
  otuiTest("a rejected key, then a corrected one, saves the account with the key that passed", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn, bearers } = keyedFetch([FIRST_KEY, SECOND_KEY]);
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      h.mockInput.pressEnter();
      await keepEndpoint(h, "deepseek-2 (DeepSeek)");
      await waitFor(h, (f) => f.includes("API key"));
      await h.mockInput.typeText("sk-wrong");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("rejected the credential"));
      expect(listProviderAccounts(configDir)).toEqual([]);

      await h.mockInput.typeText(SECOND_KEY);
      h.mockInput.pressEnter();
      const done = await waitFor(h, (f) => f.includes("connected —") && f.includes("[Disconnect]"));
      expect(done).toContain("deepseek-2 (DeepSeek) connected — 2 model(s)");
      // Both keys were probed, in order, and the account holds the one that passed.
      expect(bearers.filter((b) => b === "Bearer sk-wrong" || b === `Bearer ${SECOND_KEY}`)).toEqual([
        "Bearer sk-wrong",
        `Bearer ${SECOND_KEY}`,
      ]);
      const config = loadShellConfig(configDir);
      expect(config.providerAccounts?.["deepseek-2"]).toMatchObject({ type: "deepseek", apiKey: SECOND_KEY });
      expect(JSON.stringify(config)).not.toContain("sk-wrong");
      expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  // TST-R3-W2-F-003: the id is chosen only when the record is written, after a check that can take a while.
  otuiTest("an account added elsewhere during the check is refused as 'try again' and nothing of the new dialog remains", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const base = keyedFetch();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let inFlight = false;
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new Headers(init?.headers).get("authorization") === `Bearer ${SECOND_KEY}`) {
        inFlight = true;
        await gate;
      }
      return base.fetchFn(input, init);
    }) as typeof fetch;
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      h.mockInput.pressEnter();
      await keepEndpoint(h, "deepseek-2 (DeepSeek)");
      await waitFor(h, (f) => f.includes("API key"));
      await h.mockInput.typeText(SECOND_KEY);
      h.mockInput.pressEnter();
      for (const until = Date.now() + 3_000; !inFlight; await h.flush()) {
        if (Date.now() >= until) throw new Error("the live check of the new key never started");
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      // Another keryx process takes the id the dialog labelled.
      expect(addProviderAccount("deepseek", { name: "elsewhere" }, configDir)).toBe("deepseek-2");
      release();

      const failed = await waitFor(h, (f) => f.includes("Add custom provider") && f.includes("try again"));
      expect(failed.replace(/\s+/g, " ")).toContain("deepseek-2 (DeepSeek): the new account got the id deepseek-3 instead of");
      expect(failed).not.toContain("connected —");
      const config = loadShellConfig(configDir);
      expect(listProviderAccounts(configDir).map((a) => [a.id, a.name])).toEqual([["deepseek-2", "elsewhere"]]);
      expect(JSON.stringify(config)).not.toContain(SECOND_KEY);
      expect(config.baseUrls?.["deepseek-2"]).toBeUndefined();
      expect(config.baseUrls?.["deepseek-3"]).toBeUndefined();

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      release();
      h.destroy();
    }
  });

  otuiTest("a rejected key, then backing out, removes the new account", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch([FIRST_KEY]);
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      h.mockInput.pressEnter(); // keep the suggested id
      await keepEndpoint(h, "deepseek-2 (DeepSeek)");
      await waitFor(h, (f) => f.includes("API key"));
      expect(loadShellConfig(configDir).baseUrls?.["deepseek-2"]).toBeUndefined(); // held until a key passes the check
      await h.mockInput.typeText("sk-wrong");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("rejected the credential"));
      expect(listProviderAccounts(configDir)).toEqual([]); // no record while asked again

      await pressEscape(h);
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("API key"));
      const config = loadShellConfig(configDir);
      expect(config.providerAccounts ?? {}).toEqual({});
      expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });
      expect(config.baseUrls?.["deepseek-2"]).toBeUndefined(); // no endpoint left behind (AC9)

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("the new account's key is checked live BEFORE the account or its key is saved (SEC-R2-W1-F-001)", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const base = keyedFetch();
    // The check of the new key is held open; what auth.json holds at that moment is what a crash would leave.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let inFlight: { raw: string; accounts: unknown } | undefined;
    const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (new Headers(init?.headers).get("authorization") === `Bearer ${SECOND_KEY}`) {
        inFlight = { raw: readFileSync(shellConfigPath(configDir), "utf8"), accounts: loadShellConfig(configDir).providerAccounts };
        await gate;
      }
      return base.fetchFn(input, init);
    }) as typeof fetch;
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      h.mockInput.pressEnter();
      await keepEndpoint(h, "deepseek-2 (DeepSeek)");
      await waitFor(h, (f) => f.includes("API key"));
      await h.mockInput.typeText(SECOND_KEY);
      h.mockInput.pressEnter();
      // Wait for the condition: the check of the new key is in flight.
      for (const until = Date.now() + 3_000; inFlight === undefined; await h.flush()) {
        if (Date.now() >= until) throw new Error("the live check of the new key never started");
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      expect(inFlight.raw).not.toContain(SECOND_KEY);
      expect(inFlight.raw).not.toContain("deepseek-2");
      expect(inFlight.accounts ?? {}).toEqual({});
      release();

      const done = await waitFor(h, (f) => f.includes("connected —") && f.includes("[Disconnect]"));
      expect(done).toContain("deepseek-2 (DeepSeek) connected");
      expect(loadShellConfig(configDir).providerAccounts?.["deepseek-2"]).toMatchObject({ type: "deepseek", apiKey: SECOND_KEY });
      expect(loadShellConfig(configDir).baseUrls).toEqual({ "deepseek-2": "https://api.deepseek.com" });

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      release();
      h.destroy();
    }
  });

  otuiTest("a key the check refuses leaves no account record and no key, while asked again and after", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch([FIRST_KEY]);
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      h.mockInput.pressEnter();
      await keepEndpoint(h, "deepseek-2 (DeepSeek)");
      await waitFor(h, (f) => f.includes("API key"));
      await h.mockInput.typeText("sk-wrong");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("rejected the credential"));
      const asked = readFileSync(shellConfigPath(configDir), "utf8");
      expect(asked).not.toContain("sk-wrong");
      expect(asked).not.toContain("deepseek-2");
      expect(listProviderAccounts(configDir)).toEqual([]);

      await pressEscape(h);
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("API key"));
      const left = readFileSync(shellConfigPath(configDir), "utf8");
      expect(left).not.toContain("sk-wrong");
      expect(left).not.toContain("deepseek-2");

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("a key that lists no models removes the new account and says why", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch([FIRST_KEY], [SECOND_KEY]);
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      h.mockInput.pressEnter();
      await keepEndpoint(h, "deepseek-2 (DeepSeek)");
      await waitFor(h, (f) => f.includes("API key"));
      await h.mockInput.typeText(SECOND_KEY);
      h.mockInput.pressEnter();
      const failed = await waitFor(h, (f) => f.includes("Add custom provider") && f.includes("deepseek-2 (DeepSeek)") && !f.includes("API key"));
      expect(failed).not.toContain("connected —");
      // The reason the live check gave (an empty list), not a generic line.
      const reason = modelsFailureLine("deepseek-2 (DeepSeek)", { kind: "empty" });
      expect(failed.replace(/\s+/g, " ")).toContain(reason.replace(/\s+/g, " "));
      expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});
      expect(loadShellConfig(configDir).baseUrls?.["deepseek-2"]).toBeUndefined();

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("a throw in the middle of adding removes the new account and reports the error", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    // The record is written only after the check passes; its endpoint goes right after it.
    const spy = spyOn(shellConfigLayer, "saveProviderBaseUrl").mockImplementation(() => {
      throw new TypeError("unexpected");
    });
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      h.mockInput.pressEnter();
      await keepEndpoint(h, "deepseek-2 (DeepSeek)");
      await waitFor(h, (f) => f.includes("API key"));
      await h.mockInput.typeText(SECOND_KEY);
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("could not finish (TypeError)"));
      const config = loadShellConfig(configDir);
      expect(config.providerAccounts ?? {}).toEqual({});
      expect(config.baseUrls?.["deepseek-2"]).toBeUndefined();

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      spy.mockRestore();
      h.destroy();
    }
  });

  /**
   * A frame's text with the box border and scrollbar glyphs dropped and every run of whitespace
   * collapsed, so a notice that wrapped inside the box reads as one line whatever the terminal
   * width. A break right after a hyphen of an id (`deepseek-` / `2`) is joined again too: where it
   * falls depends on the length of the temp dir's path in the same notice.
   */
  function unwrapped(frame: string): string {
    return frame
      .replace(/[\u2500-\u259f]/g, " ")
      .replace(/\s+/g, " ")
      .replace(/(\w)- (?=\w)/g, "$1-");
  }

  /** Run the add flow up to the key step of a new DeepSeek account named `typed` (the suggested id when omitted). */
  async function reachKeyStep(h: Mounted, typed?: string): Promise<void> {
    await openAddAnotherAccount(h, "DeepSeek");
    h.mockInput.pressEnter();
    await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
    if (typed !== undefined) await retype(h, typed);
    h.mockInput.pressEnter();
    await keepEndpoint(h, `${typed ?? "deepseek-2"} (DeepSeek)`);
    await waitFor(h, (f) => f.includes("API key"));
  }

  otuiLockedTest("a throw while adding, with a removal that fails too, names the account left behind", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    // The endpoint write right after the record throws, and auth.json goes unwritable at that moment:
    // the removal then fails at the file system, in the account layer's own words (TST-R3-W2-F-004).
    let unlock: (() => void) | undefined;
    const keySpy = spyOn(shellConfigLayer, "saveProviderBaseUrl").mockImplementation(() => {
      unlock = lockAuthJson(configDir);
      throw new TypeError("unexpected");
    });
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await reachKeyStep(h);
      await h.mockInput.typeText(SECOND_KEY);
      h.mockInput.pressEnter();
      const notice = await waitFor(h, (f) => f.includes("could not finish, and could not remove"));
      // The account layer's own words for the failed removal, then where to clear it.
      const text = unwrapped(notice);
      expect(text).toContain("deepseek-2 (DeepSeek): could not finish, and could not remove deepseek-");
      expect(text).toContain("kept changing or could not be written");
      expect(text).toContain("providers remove deepseek-2 clears it");
      // The record the removal could not take is still there, and the notice said so.
      expect(listProviderAccounts(configDir).map((a) => a.id)).toEqual(["deepseek-2"]);

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      unlock?.();
      keySpy.mockRestore();
      h.destroy();
    }
  });

  // TST-R4-W8-F-002: the same notice through a seam that works on every host (root, win32), not only a locked directory.
  otuiTest("a throw while adding, with a removal that fails at the account layer, names the account left behind", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    const endpointSpy = spyOn(shellConfigLayer, "saveProviderBaseUrl").mockImplementation(() => {
      throw new TypeError("unexpected");
    });
    const removeSpy = spyOn(accountLayer, "removeProviderAccount").mockImplementation(() => {
      throw new accountLayer.ProviderAccountError("could not remove deepseek-2: auth.json kept changing or could not be written");
    });
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await reachKeyStep(h);
      await h.mockInput.typeText(SECOND_KEY);
      h.mockInput.pressEnter();
      const notice = await waitFor(h, (f) => f.includes("could not finish, and could not remove"));
      const text = unwrapped(notice);
      expect(text).toContain("deepseek-2 (DeepSeek): could not finish, and could not remove deepseek-2");
      expect(text).toContain("providers remove deepseek-2 clears it");
      expect(removeSpy).toHaveBeenCalledWith("deepseek-2", configDir);
      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      removeSpy.mockRestore();
      endpointSpy.mockRestore();
      h.destroy();
    }
  });
  // TST-R4-W8-F-001: the positive control for the spy below — it does see the removal the rules module makes.
  test("the removal spy sees removeNewAccount's call (control for the back-out test below)", () => {
    const id = addProviderAccount("deepseek", {}, configDir);
    const removeSpy = spyOn(accountLayer, "removeProviderAccount");
    try {
      expect(removeNewAccount(id, configDir)).toBeUndefined();
      expect(removeSpy).toHaveBeenCalledWith(id, configDir);
    } finally {
      removeSpy.mockRestore();
    }
  });
  otuiTest("backing out of the key step creates nothing, so there is nothing for a removal to fail on", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    const removeSpy = spyOn(accountLayer, "removeProviderAccount");
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await reachKeyStep(h);
      expect(listProviderAccounts(configDir)).toEqual([]);
      await pressEscape(h);
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("API key"));
      expect(removeSpy).not.toHaveBeenCalled();
      expect(listProviderAccounts(configDir)).toEqual([]);

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      removeSpy.mockRestore();
      h.destroy();
    }
  });

  otuiLockedTest("a cancelled device login with a removal that fails names the account left behind", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveOAuthGrant("openai-codex", {
      method: "device-code", access: "first-access", accountId: "first-account",
      expires: Date.now() + 3_600_000, obtainedAt: new Date().toISOString(),
    }, configDir);
    const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === CODEX_VERSION_REGISTRY_URL) return Promise.resolve(Response.json({ name: "@openai/codex", version: "0.159.2" }));
      if (url.includes("client_version")) return Promise.resolve(Response.json({ models: [{ slug: "gpt-6-sol", visibility: "list" }] }));
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }) as typeof fetch;
    let unlock: (() => void) | undefined;
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [CODEX], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "ChatGPT / Codex");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new ChatGPT / Codex account"));
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Device login"));
      // The record exists now (the login stores its grant under it); the disk then refuses the removal.
      expect(listProviderAccounts(configDir).map((a) => a.id)).toEqual(["openai-codex-2"]);
      unlock = lockAuthJson(configDir);
      await pressEscape(h);
      const notice = await waitFor(h, (f) => f.includes("not connected, and could not remove"));
      expect(unwrapped(notice)).toContain("openai-codex-2 (ChatGPT / Codex): not connected, and could not remove");
      // The record the removal could not take is still there, and the notice said so.
      expect(listProviderAccounts(configDir).map((a) => a.id)).toEqual(["openai-codex-2"]);

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      unlock?.();
      h.destroy();
    }
  });

  // TST-R3-W6-F-002: the kept path of a device login: the record is written without a key, the grant is
  // saved under the new id, and the account is returned as connected.
  otuiTest("a completed device login keeps the account with its own grant and leaves the first account alone", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "second-account" }, exp: Math.floor(Date.now() / 1000) + 3600 };
    const secondAccess = `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
    saveOAuthGrant("openai-codex", {
      method: "device-code", access: "first-access", accountId: "first-account",
      expires: Date.now() + 3_600_000, obtainedAt: new Date().toISOString(),
    }, configDir);
    const fetchFn = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === CODEX_VERSION_REGISTRY_URL) return Response.json({ name: "@openai/codex", version: "0.159.2" });
      if (url.includes("client_version")) return Response.json({ models: [{ slug: "gpt-6-sol", visibility: "list" }] });
      if (url.endsWith("/deviceauth/usercode")) return Response.json({ device_auth_id: "device", user_code: "ABCD-1234", interval: 1 });
      if (url.endsWith("/deviceauth/token")) return Response.json({ authorization_code: "code", code_verifier: "verifier" });
      if (url.endsWith("/oauth/token")) return Response.json({ access_token: secondAccess, expires_in: 3600 });
      return Response.json({ error: "unexpected" }, { status: 500 });
    }) as typeof fetch;
    // The login would open the verification page in a real browser.
    const openSpy = spyOn(openUrlLayer, "openVerificationUrl").mockImplementation(() => {});
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [CODEX], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "ChatGPT / Codex");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new ChatGPT / Codex account"));
      h.mockInput.pressEnter();

      const done = await waitFor(h, (f) => f.includes("connected —") && f.includes("[Disconnect]"), 10_000);
      expect(done).toContain("openai-codex-2 (ChatGPT / Codex) connected — 1 model(s)");
      const config = loadShellConfig(configDir);
      expect(listProviderAccounts(configDir).map((a) => [a.id, a.type])).toEqual([["openai-codex-2", "openai-codex"]]);
      expect(config.providerAccounts?.["openai-codex-2"]?.apiKey).toBeUndefined();
      expect(config.oauthGrants?.["openai-codex-2"]?.access).toBe(secondAccess);
      expect(config.oauthGrants?.["openai-codex"]).toMatchObject({ access: "first-access", accountId: "first-account" });
      expect(config.apiKeys ?? {}).toEqual({});

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      openSpy.mockRestore();
      h.destroy();
    }
  });

  otuiTest("skipping the key says 'no key entered' and removes the new account", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await reachKeyStep(h);
      h.mockInput.pressEnter(); // an empty key: skipped
      const notice = await waitFor(h, (f) => f.includes("Add custom provider") && f.includes("no key entered"));
      expect(notice).toContain("deepseek-2 (DeepSeek): no key entered");
      expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("a refused name keeps what was typed, so the operator edits it instead of retyping", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      await retype(h, "groq");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("is the id of another account"));
      // The field still holds "groq": one more character makes it "groqq", which is free.
      await h.mockInput.typeText("q");
      h.mockInput.pressEnter();
      await keepEndpoint(h, "groqq (DeepSeek)");
      await waitFor(h, (f) => f.includes("API key"));
      expect(listProviderAccounts(configDir)).toEqual([]); // named, but nothing is written until a key passes the check

      await pressEscape(h);
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("API key"));
      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("another account of a locked-endpoint type asks no endpoint", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("OPENAI_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [OPENAI], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "OpenAI API");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new OpenAI API account"));
      h.mockInput.pressEnter();
      const next = await waitFor(h, (f) => f.includes("endpoint URL") || f.includes("Paste your"));
      expect(next).toContain("Paste your");
      expect(next).not.toContain("endpoint URL");

      await pressEscape(h); // back out of the key step: the account goes
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("Paste your"));
      expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});
      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("another grok account offers grok's own device login by name", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("XAI_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [GROK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "xAI (Grok)");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new xAI (Grok) account"));
      h.mockInput.pressEnter();
      await keepEndpoint(h, "grok-2 (xAI (Grok))");
      const picker = await waitFor(h, (f) => f.includes("How to connect"));
      expect(picker).toContain("SuperGrok Subscription");

      await pressEscape(h);
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("How to connect"));
      expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});
      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("by keyboard: the another-account row has [Connect] only, and right then Enter still names the account", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn, urls } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "DeepSeek");
      const frame = await waitFor(h, (f) => f.includes("Another DeepSeek account"));
      const row = frame.split("\n").find((line) => line.includes("Another DeepSeek account")) ?? "";
      expect(row).toContain("[Connect]");
      expect(row).not.toContain("[Test]");
      const before = urls.length;
      h.mockInput.pressArrow("right");
      await h.flush();
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new DeepSeek account"));
      expect(urls.length).toBe(before); // nothing was probed

      await pressEscape(h);
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("Name the new"));
      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("a cancelled device login for a new codex account removes it and leaves the first login", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveOAuthGrant("openai-codex", {
      method: "device-code", access: "first-access", accountId: "first-account",
      expires: Date.now() + 3_600_000, obtainedAt: new Date().toISOString(),
    }, configDir);
    let deviceRequests = 0;
    const fetchFn = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === CODEX_VERSION_REGISTRY_URL) return Promise.resolve(Response.json({ name: "@openai/codex", version: "0.159.2" }));
      if (url.includes("client_version")) return Promise.resolve(Response.json({ models: [{ slug: "gpt-6-sol", visibility: "list" }] }));
      // The device login: never answers, until the step's Esc aborts it.
      deviceRequests += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      });
    }) as typeof fetch;
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [CODEX], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await openAddAnotherAccount(h, "ChatGPT / Codex");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Name the new ChatGPT / Codex account"));
      h.mockInput.pressEnter();
      // The login is titled by the account's TYPE, found through the config dir.
      await waitFor(h, (f) => f.includes("Device login") && f.includes("ChatGPT Plus/Pro (headless)"));
      expect(listProviderAccounts(configDir).map((a) => a.id)).toEqual(["openai-codex-2"]);

      await pressEscape(h);
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("Device login"));
      expect(deviceRequests).toBeGreaterThan(0);
      const config = loadShellConfig(configDir);
      expect(config.providerAccounts).toEqual({});
      expect(Object.keys(config.oauthGrants ?? {})).toEqual(["openai-codex"]);

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });
});

describe("Connected tab — account rows", () => {
  otuiTest("rows show the account name and type; Rename refuses inline, then renames", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK, accountRow(id)], {
        onlyConnected: true, fetch: fetchFn, env: {}, configDir,
      });
      const frame = await waitFor(h, (f) => f.includes("deepseek-2 (DeepSeek)"));
      const rename = locate(frame, "deepseek-2 (DeepSeek)", "[Rename]");
      expect(rename.col).toBeGreaterThan(0);
      await h.mockMouse.click(rename.col, rename.row);
      const step = await waitFor(h, (f) => f.includes("Rename deepseek-2 (DeepSeek)"));
      expect(step).toContain("deepseek-2");

      await retype(h, "deepseek");
      h.mockInput.pressEnter();
      const refused = await waitFor(h, (f) => f.includes("is the id of another account"));
      expect(refused).toContain('account name "deepseek" is the id of another account (deepseek)');

      await retype(h, "work");
      h.mockInput.pressEnter();
      const renamed = await waitFor(h, (f) => f.includes("work (DeepSeek)") && f.includes("[Disconnect]"));
      expect(renamed).toContain("deepseek-2 (DeepSeek) renamed to work");
      const rows = renamed.split("\n").filter((line) => line.includes("[Disconnect]"));
      expect(rows.some((line) => line.includes("work (DeepSeek)"))).toBe(true);
      expect(rows.some((line) => line.includes("deepseek-2"))).toBe(false);
      expect(listProviderAccounts(configDir).map((a) => [a.id, a.name])).toEqual([[id, "work"]]);

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("confirming Rename on the first account's unchanged prefill changes nothing", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      const frame = await waitFor(h, (f) => f.includes("[Rename]"));
      const rename = locate(frame, "[Rename]", "[Rename]");
      await h.mockMouse.click(rename.col, rename.row);
      await waitFor(h, (f) => f.includes("Rename DeepSeek"));
      h.mockInput.pressEnter(); // the prefill (the id) accepted as it stands
      const back = await waitFor(h, (f) => f.includes("[Rename]") && !f.includes("Rename DeepSeek"));
      expect(back).not.toContain("renamed to");
      expect(back).toContain("DeepSeek"); // the row keeps its label, not the bare id
      expect(listProviderAccounts(configDir)).toEqual([]);
      expect(loadShellConfig(configDir).providerAccounts ?? {}).toEqual({});

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("at 80x24 [Rename] moves to the row's second line, keeps the label whole, and still opens the rename step", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui, { width: 80, height: 24 });
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      const frame = await waitFor(h, (f) => f.includes("[Rename]"));
      const labelRow = locate(frame, "[Disconnect]", "DeepSeek");
      const rename = locate(frame, "[Rename]", "[Rename]");
      expect(labelRow.col).toBeGreaterThan(0); // "DeepSeek" whole, on the buttons' line
      // Below the row's own line (its note may wrap first at this width), never beside the label.
      expect(rename.row).toBeGreaterThan(labelRow.row);
      expect(rename.row).toBeLessThanOrEqual(labelRow.row + 2);
      await h.mockMouse.click(rename.col, rename.row);
      await waitFor(h, (f) => f.includes("Rename DeepSeek"));

      await pressEscape(h); // back to the list, nothing renamed
      await waitFor(h, (f) => f.includes("[Rename]") && !f.includes("Rename DeepSeek"));
      expect(listProviderAccounts(configDir)).toEqual([]);
      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("disconnecting the second account removes only it; the first account and its key stay", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const id = addProviderAccount("deepseek", { name: "work", apiKey: SECOND_KEY }, configDir);
    saveProviderBaseUrl(id, "https://second.example", configDir);
    const { fetchFn } = keyedFetch();
    const disconnected: string[] = [];
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK, accountRow(id, "work")], {
        onlyConnected: true, fetch: fetchFn, env: {}, configDir,
        onDisconnected: (name) => disconnected.push(name),
      });
      const frame = await waitFor(h, (f) => f.includes("work (DeepSeek)") && f.includes("[Disconnect]"));
      const disc = locate(frame, "work (DeepSeek)", "[Disconnect]");
      await h.mockMouse.click(disc.col, disc.row);
      const armed = await waitFor(h, (f) => f.includes("disconnect 'work (DeepSeek)'?"));
      const again = locate(armed, "work (DeepSeek)", "[Disconnect]");
      await h.mockMouse.click(again.col, again.row);

      const after = await waitFor(h, (f) => !f.includes("work (DeepSeek)") && f.includes("DeepSeek"));
      expect(after).toContain("[Disconnect]"); // the first account's row is still here
      expect(disconnected).toEqual([id]);
      const config = loadShellConfig(configDir);
      expect(config.providerAccounts).toEqual({});
      expect(config.baseUrls?.[id]).toBeUndefined();
      expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });

      // The removed account no longer appears on the Add tab either.
      await h.mockInput.pressKeys(["a"]);
      const add = await waitFor(h, (f) => f.includes("Add custom provider"));
      expect(add).not.toContain("work");

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("picking another account's model asks for nothing and builds the provider for that account", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    // The shell's own factory reads the DEFAULT config dir: point it at a temp one for this test.
    const savedXdg = process.env.XDG_DATA_HOME;
    const savedAppData = process.env.APPDATA; // the config dir's root on win32
    const savedFetch = globalThis.fetch;
    const xdgRoot = mkdtempSync(join(tmpdir(), "keryx-connect-accounts-xdg-"));
    process.env.XDG_DATA_HOME = xdgRoot;
    process.env.APPDATA = xdgRoot;
    rmSync(configDir, { recursive: true, force: true });
    configDir = join(xdgRoot, "keryx");
    mkdirSync(configDir, { recursive: true });
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const id = addProviderAccount("deepseek", { name: "work", apiKey: SECOND_KEY }, configDir);
    saveProviderBaseUrl(id, "https://second.example", configDir);
    const { fetchFn, bearers, urls } = keyedFetch();
    const frames: string[] = [];
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK, accountRow(id, "work", "https://second.example")], {
        onlyConnected: true, fetch: fetchFn, env: {}, configDir,
      });
      const frame = await waitFor(h, (f) => f.includes("work (DeepSeek)"));
      const label = locate(frame, "work (DeepSeek)", "work (DeepSeek)");
      await h.mockMouse.click(label.col, label.row);
      frames.push(await waitFor(h, (f) => f.includes("m1") && f.includes("m2")));
      expect(bearers.at(-1)).toBe(`Bearer ${SECOND_KEY}`); // the model list came from the account's own key
      expect(urls.at(-1)).toBe("https://second.example/v1/models"); // at the account's own endpoint
      h.mockInput.pressEnter();
      const selection = await pending;
      expect(selection?.provider).toBe(id);
      expect(selection?.baseUrl).toBe("https://second.example");
      for (const f of frames) {
        expect(f).not.toContain("API key");
        expect(f).not.toContain("Device login");
      }

      // `switchTo` hands this selection to the shell's provider factory (`realMakeProvider`),
      // the one `makeAgentDeps` builds from: the request carries the account's key and goes to
      // the account's endpoint, not the first account's.
      const seen: { url: string; headers: Headers }[] = [];
      globalThis.fetch = Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => {
        seen.push({ url: String(url), headers: new Headers(init?.headers) });
        return new Response("{}", { status: 401 });
      }, { preconnect: (_input: string | URL) => {} }) as typeof fetch;
      const { realMakeProvider } = await import("../commands/shell");
      const model = selection?.model ?? "m1";
      const provider = realMakeProvider(() => {})(selection?.provider ?? id, model, selection?.baseUrl);
      const request: NormalizedRequest = {
        providerId: id, modelId: model, systemInstruction: "fixture",
        messages: [{ role: "user", content: "hello" }],
        budget: { maxOutputTokens: 32, runReservation: 32 },
        stream: true, requestId: "accounts-tui-1", parentRunId: "accounts-tui-1",
      };
      for await (const _event of provider.stream(request, { attemptId: "accounts-tui-1" })) {
        // drained only for the request it sends
      }
      expect(seen).toHaveLength(1);
      expect(seen[0]!.url.startsWith("https://second.example/")).toBe(true);
      expect(seen[0]!.headers.get("authorization")).toBe(`Bearer ${SECOND_KEY}`);
    } finally {
      globalThis.fetch = savedFetch;
      if (savedXdg === undefined) delete process.env.XDG_DATA_HOME;
      else process.env.XDG_DATA_HOME = savedXdg;
      if (savedAppData === undefined) delete process.env.APPDATA;
      else process.env.APPDATA = savedAppData;
      rmSync(xdgRoot, { recursive: true, force: true });
      h.destroy();
    }
  });
});

describe("Connected tab — by keyboard", () => {
  otuiTest("right three times then Enter on an account row opens its rename step", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK, accountRow(id)], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await waitFor(h, (f) => f.includes("deepseek-2 (DeepSeek)") && f.includes("[Disconnect]"));
      h.mockInput.pressArrow("down");
      await h.flush();
      for (let i = 0; i < 3; i += 1) h.mockInput.pressArrow("right");
      await h.flush();
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Rename deepseek-2 (DeepSeek)"));

      await pressEscape(h);
      await waitFor(h, (f) => f.includes("[Disconnect]") && !f.includes("Rename deepseek-2"));
      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("a row without [Rename] never keeps or reaches Rename: Enter picks its model", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, configDir);
    saveCustomCompatProvider({ name: "mine", label: "mine", baseUrl: "http://127.0.0.1:8123/v1", apiKey: FIRST_KEY, models: [], requiresApiKey: false }, configDir);
    const MINE: DetectedProvider = { name: "mine", label: "mine", models: [], baseUrl: "http://127.0.0.1:8123/v1" };
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK, accountRow(id), MINE], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await waitFor(h, (f) => f.includes("mine") && f.includes("deepseek-2 (DeepSeek)"));
      // Rename highlighted on the account row, then down to the custom provider: the highlight goes back to its label.
      h.mockInput.pressArrow("down");
      await h.flush();
      for (let i = 0; i < 3; i += 1) h.mockInput.pressArrow("right");
      await h.flush();
      h.mockInput.pressArrow("down");
      await h.flush();
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("m1") && f.includes("m2"));
      await pressEscape(h); // back to the list

      // On the custom provider itself, right three times cycles Test → Disconnect → label, never Rename.
      await waitFor(h, (f) => f.includes("[Disconnect]") && !f.includes("m2"));
      for (let i = 0; i < 3; i += 1) h.mockInput.pressArrow("right");
      await h.flush();
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("m1") && f.includes("m2"));
      h.mockInput.pressEnter();
      expect((await pending)?.provider).toBe("mine");
    } finally {
      h.destroy();
    }
  });
});

describe("custom-provider wizard — account names are refused", () => {
  otuiTest("deepseek-2 is refused with the reason and nothing is saved", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await waitFor(h, (f) => f.includes("Add custom provider"));
      h.mockInput.pressArrow("down");
      await h.flush();
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("Provider name"));
      await h.mockInput.typeText("deepseek-2");
      h.mockInput.pressEnter();
      const refused = await waitFor(h, (f) => f.includes("reserved for deepseek accounts"));
      expect(refused).toContain("Provider name");
      expect(refused).not.toContain("Base URL");

      await pressEscape(h);
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("Provider name"));
      expect(existsSync(join(configDir, "llm-providers.json"))).toBe(false);

      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  /** Open the wizard from the Add tab and submit `name` at its first step. */
  async function submitWizardName(h: TestSetup, name: string): Promise<void> {
    await waitFor(h, (f) => f.includes("Add custom provider"));
    h.mockInput.pressArrow("down");
    await h.flush();
    h.mockInput.pressEnter();
    await waitFor(h, (f) => f.includes("Provider name"));
    await h.mockInput.typeText(name);
    h.mockInput.pressEnter();
  }

  otuiTest("a stored account's id is refused with the reason, not silently asked again", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    const id = addProviderAccount("deepseek", { name: "work" }, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await submitWizardName(h, id);
      // The reason wraps at this width: match its tail.
      const refused = await waitFor(h, (f) => f.includes(`"${id}" is the`) && f.includes("id of a deepseek account"));
      expect(refused).not.toContain("Base URL");
      await pressEscape(h);
      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });

  otuiTest("the name of a custom provider in this config dir is asked again", async () => {
    const otui = requireOtui();
    const h = await mountChrome(otui);
    saveCustomCompatProvider({ name: "mine", label: "mine", baseUrl: "http://127.0.0.1:8123/v1", models: ["m1"], requiresApiKey: false }, configDir);
    const { fetchFn } = keyedFetch();
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK], { onlyConnected: true, fetch: fetchFn, env: {}, configDir });
      await submitWizardName(h, "mine");
      // Positive signal: the name step is on screen again with an empty input — the typed
      // "mine" is gone. The pre-submit frame (name step holding "mine") cannot match.
      const again = await waitFor(h, (f) => f.includes("Provider name") && !f.includes("mine"));
      expect(again).not.toContain("Base URL");
      await pressEscape(h);
      await pressEscape(h);
      expect(await pending).toBeUndefined();
    } finally {
      h.destroy();
    }
  });
});
