// Flow 542 T10: several accounts of one provider type in the TUI `/connect`
// dialog. The pure half (`provider-accounts-flow.ts`) is tested directly; the
// dialog half mounts the real `selectProviderModelInTui` inside the real shell
// chrome, the same harness as `connect-modal.test.ts`, with a temp config dir
// and a fake fetch — never the real home, never the network.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commandsForMode } from "../commands/agent-commands";
import type { DetectedProvider } from "../commands/select";
import { makeProvider } from "../harness/provider/make-provider";
import type { NormalizedRequest } from "../harness/provider/types";
import { CODEX_VERSION_REGISTRY_URL } from "../lib/oauth/codex-catalog-version";
import { saveOAuthGrant } from "../lib/oauth/grants";
import { addProviderAccount, listProviderAccounts } from "../lib/provider-accounts";
import { envWithSavedApiKeys, loadShellConfig, saveApiKey, saveProviderBaseUrl } from "../lib/shell-config";
import {
  abandonAccount,
  accountRowLabel,
  addAccountOfferTypes,
  addAccountRowType,
  createAccountForConnect,
  customProviderAccountRefusal,
  hasConnectCredential,
  heldApiKey,
  loadAccountIndex,
  renameAccountForConnect,
  saveAccountApiKey,
  stepConnectRowAction,
} from "./provider-accounts-flow";
import { createShellChrome, type ShellChrome } from "./shell-chrome";
import { filterConnectedDetectedProviders, selectProviderModelInTui } from "./tui-shell";

const FIRST_KEY = "sk-first-account-key";
const SECOND_KEY = "sk-second-account-key";
const ENV_KEYS = ["DEEPSEEK_API_KEY"] as const;

const DEEPSEEK: DetectedProvider = { name: "deepseek", label: "DeepSeek", models: ["deepseek-chat"], envKey: "DEEPSEEK_API_KEY" };
const GROQ: DetectedProvider = { name: "groq", label: "Groq", models: ["llama-3.3-70b-versatile"], envKey: "GROQ_API_KEY" };
const CODEX: DetectedProvider = { name: "openai-codex", label: "ChatGPT / Codex", models: [] };

/** A further account's row, as `detectProviders` lists it: the type's row under the account id and name. */
function accountRow(id: string, name = id): DetectedProvider {
  return { ...DEEPSEEK, name: id, label: name };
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

/** Answers a live model list only for the first or the second account's key; anything else is refused. */
function keyedFetch(accepted: readonly string[] = [FIRST_KEY, SECOND_KEY]): { fetchFn: typeof fetch; bearers: string[] } {
  const bearers: string[] = [];
  const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    bearers.push(auth);
    if (!accepted.some((key) => auth === `Bearer ${key}`)) return { ok: false, status: 401, text: async () => "" } as Response;
    return { ok: true, json: async () => ({ data: [{ id: "m1" }, { id: "m2" }] }) } as Response;
  }) as unknown as typeof fetch;
  return { fetchFn, bearers };
}

// ---------------------------------------------------------------------------
// The pure half
// ---------------------------------------------------------------------------

describe("creating, naming and abandoning an account", () => {
  test("a named deepseek account is stored with its type and name; an empty or unchanged name takes the id", () => {
    const named = createAccountForConnect("deepseek", "  work ", "deepseek-2", configDir);
    expect(named).toEqual({ ok: true, value: "deepseek-2" });
    const byDefault = createAccountForConnect("deepseek", "", "deepseek-3", configDir);
    expect(byDefault).toEqual({ ok: true, value: "deepseek-3" });
    const unchanged = createAccountForConnect("deepseek", "deepseek-4", "deepseek-4", configDir);
    expect(unchanged).toEqual({ ok: true, value: "deepseek-4" });
    expect(listProviderAccounts(configDir).map((a) => [a.id, a.type, a.name])).toEqual([
      ["deepseek-2", "deepseek", "work"],
      ["deepseek-3", "deepseek", "deepseek-3"],
      ["deepseek-4", "deepseek", "deepseek-4"],
    ]);
  });

  test("a duplicate, control-character or type-id name is refused as worded and saves nothing", () => {
    expect(createAccountForConnect("deepseek", "work", "deepseek-2", configDir).ok).toBe(true);
    expect(createAccountForConnect("deepseek", "Work", "deepseek-3", configDir)).toEqual({
      ok: false,
      reason: 'account name "Work" is already used by deepseek-2',
    });
    expect(createAccountForConnect("deepseek", "a\u0007b", "deepseek-3", configDir)).toEqual({
      ok: false,
      reason: "account name contains a control character",
    });
    expect(createAccountForConnect("deepseek", "groq", "deepseek-3", configDir)).toEqual({
      ok: false,
      reason: 'account name "groq" is the id of another account (groq)',
    });
    expect(listProviderAccounts(configDir).map((a) => a.id)).toEqual(["deepseek-2"]);
  });

  test("a type that cannot have accounts is refused", () => {
    const refused = createAccountForConnect("ollama", "", "ollama-2", configDir);
    expect(refused.ok).toBe(false);
    expect(refused.ok ? "" : refused.reason).toContain("ollama cannot have more than one account");
    expect(listProviderAccounts(configDir)).toEqual([]);
  });

  test("the key goes onto the account record only: not apiKeys, not process.env", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const id = addProviderAccount("deepseek", { name: "work" }, configDir);
    saveAccountApiKey(id, SECOND_KEY, configDir);
    const config = loadShellConfig(configDir);
    expect(config.providerAccounts?.[id]?.apiKey).toBe(SECOND_KEY);
    expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });
    expect(Object.values(process.env)).not.toContain(SECOND_KEY);
  });

  test("saving a key on something that is not a further account throws and writes nothing", () => {
    expect(() => saveAccountApiKey("deepseek", SECOND_KEY, configDir)).toThrow("deepseek is not a further provider account");
    expect(loadShellConfig(configDir).providerAccounts).toBeUndefined();
  });

  test("abandoning removes the account's record, grant and endpoint and nothing of the first account", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    saveProviderBaseUrl("deepseek", "https://first.example", configDir);
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, configDir);
    saveProviderBaseUrl(id, "https://second.example", configDir);
    saveOAuthGrant(id, { method: "device-code", access: "second-access", obtainedAt: new Date().toISOString() }, configDir);

    expect(abandonAccount(id, configDir)).toBeUndefined();
    const config = loadShellConfig(configDir);
    expect(config.providerAccounts).toEqual({});
    expect(config.oauthGrants?.[id]).toBeUndefined();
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
});

describe("the credential guard looks at THIS account", () => {
  test("a new account holds no key even when the first account has one in the env and on disk", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const env = { DEEPSEEK_API_KEY: FIRST_KEY };
    const id = addProviderAccount("deepseek", {}, configDir);
    expect(heldApiKey("deepseek", "DEEPSEEK_API_KEY", env, configDir)).toBe(FIRST_KEY);
    expect(heldApiKey(id, "DEEPSEEK_API_KEY", env, configDir)).toBeUndefined();
    expect(hasConnectCredential(id, "DEEPSEEK_API_KEY", env, configDir)).toBe(false);

    saveAccountApiKey(id, SECOND_KEY, configDir);
    expect(heldApiKey(id, "DEEPSEEK_API_KEY", env, configDir)).toBe(SECOND_KEY);
    expect(hasConnectCredential(id, "DEEPSEEK_API_KEY", env, configDir)).toBe(true);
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
      // The guard asked although DEEPSEEK_API_KEY (the first account's) is saved.
      await waitFor(h, (f) => f.includes("API key"));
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
      expect(process.env.DEEPSEEK_API_KEY).toBeUndefined();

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
      await waitFor(h, (f) => f.includes("API key"));
      await h.mockInput.typeText("sk-wrong");
      h.mockInput.pressEnter();
      await waitFor(h, (f) => f.includes("rejected the credential"));
      expect(listProviderAccounts(configDir).map((a) => a.id)).toEqual(["deepseek-2"]); // exists while asked again

      await pressEscape(h);
      await waitFor(h, (f) => f.includes("Add custom provider") && !f.includes("API key"));
      const config = loadShellConfig(configDir);
      expect(config.providerAccounts).toEqual({});
      expect(config.apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });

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
      await waitFor(h, (f) => f.includes("Device login"));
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
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, configDir);
    const id = addProviderAccount("deepseek", { name: "work", apiKey: SECOND_KEY }, configDir);
    const { fetchFn, bearers } = keyedFetch();
    const frames: string[] = [];
    try {
      const pending = selectProviderModelInTui(otui.core, h.chrome, [DEEPSEEK, accountRow(id, "work")], {
        onlyConnected: true, fetch: fetchFn, env: {}, configDir,
      });
      const frame = await waitFor(h, (f) => f.includes("work (DeepSeek)"));
      const label = locate(frame, "work (DeepSeek)", "work (DeepSeek)");
      await h.mockMouse.click(label.col, label.row);
      frames.push(await waitFor(h, (f) => f.includes("m1") && f.includes("m2")));
      expect(bearers.at(-1)).toBe(`Bearer ${SECOND_KEY}`); // the model list came from the account's own key
      h.mockInput.pressEnter();
      const selection = await pending;
      expect(selection?.provider).toBe(id);
      for (const f of frames) {
        expect(f).not.toContain("API key");
        expect(f).not.toContain("Device login");
      }

      // `switchTo` hands this selection to `makeAgentDeps`, which builds the
      // provider from it: the request carries the account's key, not the first's.
      const seen: Headers[] = [];
      const capture = Object.assign(async (_url: RequestInfo | URL, init?: RequestInit) => {
        seen.push(new Headers(init?.headers));
        return new Response("{}", { status: 401 });
      }, { preconnect: (_input: string | URL) => {} }) as typeof fetch;
      const model = selection?.model ?? "m1";
      const provider = makeProvider(id, model, { fetch: capture, configDir, env: envWithSavedApiKeys({}, configDir) });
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
      expect(seen[0]!.get("authorization")).toBe(`Bearer ${SECOND_KEY}`);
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
});
