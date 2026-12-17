// Flow 542 T7 — every place that used to assume "provider id == provider type"
// maps an account id (`deepseek-2`, `openai-codex-2`) to its type: registry
// lookup, credentials, the child-model gate, the external block list (AC6),
// discovery, model profiles, routing (AC5), custom-provider shadowing and
// disconnect. Temp config dirs only, no network.
//
// Some callers resolve the type without a config-dir argument (the child-model
// gate's `providerClass(id)`, the external block-list checks inside the
// subagent tool), so they read the DEFAULT config dir. Each test points that
// default at its own temp dir through `XDG_DATA_HOME` and uses the same dir
// everywhere, so both paths see one `auth.json`.
//
// That alias also hides a callee that DROPS the `dir` it was handed (it reads the
// default dir and finds the same accounts). A test that passes `dir` explicitly
// therefore calls `emptyDefaultDir()` first: the default then holds no accounts,
// so a dropped `dir` answers as if the account did not exist and the test fails.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  connectionProviderByName,
  customCompatProviders,
  disconnectProvider,
  providerByName,
  resolveModelsForPicker,
} from "../commands/providers";
import { loadSessionLimits } from "../commands/model-limits";
import { detectProviders } from "../commands/select";
import { OPENAI_CODEX_PICKER } from "../commands/subscription-models";
import { providerReportsUsage } from "../commands/trigger-dispatch";
import { providerClass } from "../harness/child/model";
import { defaultModelFor, hasCredential } from "../harness/provider/single-turn";
import { loadModelProfiles, profileKey, refreshModelProfiles, setModelProfileField } from "../harness/routing/model-profile";
import { replaceRoutingLayer, setRoutingCategory } from "../harness/routing/settings";
import { makeDeskReviewProvider, resolveDeskReviewModel } from "../commands/review-desk-provider";
import { estimateTaskCostUsd, estimateTurnCostUsd } from "../harness/routing/turn-cost";
import type { NormalizedEvent, ProviderPort, StreamOptions } from "../harness/provider/types";
import { createSpawnSubagentTool } from "../harness/tool/builtin/spawn-subagent-tool";
import {
  DEFAULT_EXTERNAL_PROVIDERS_CONFIG,
  externalAllowedConnectedPredicate,
  externalBlockReason,
  isProviderIdExternal,
} from "./external-providers";
import { writeUserExternalSetting } from "./external-switch";
import {
  authCatalogEntry,
  catalogAllows,
  catalogMethods,
  catalogRefusal,
  deviceCodeMethodLabel,
  extraRequestHeaders,
  GITHUB_COPILOT_REQUEST_HEADERS,
} from "./oauth/catalog";
import { saveOAuthGrant } from "./oauth/grants";
import { addProviderAccount, providerTypeOf } from "./provider-accounts";
import { saveCustomCompatProvider } from "./provider-config";
import { loadShellConfig, saveApiKey, saveProviderBaseUrl } from "./shell-config";

const FIRST_KEY = "sk-first-account-key";
const SECOND_KEY = "sk-second-account-key";

let root: string;
let dir: string;
let savedXdg: string | undefined;
let savedDeepseekOverride: string | undefined;

/** The type's endpoint override (`providerBaseUrlEnvKey("deepseek")`). */
const DEEPSEEK_OVERRIDE_KEY = "KERYX_DEEPSEEK_BASE_URL";

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-accounts-policy-"));
  dir = path.join(root, "keryx");
  mkdirSync(dir, { recursive: true });
  savedXdg = process.env.XDG_DATA_HOME;
  process.env.XDG_DATA_HOME = root;
  savedDeepseekOverride = process.env[DEEPSEEK_OVERRIDE_KEY];
  delete process.env[DEEPSEEK_OVERRIDE_KEY];
});

afterEach(() => {
  if (savedXdg === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = savedXdg;
  if (savedDeepseekOverride === undefined) delete process.env[DEEPSEEK_OVERRIDE_KEY];
  else process.env[DEEPSEEK_OVERRIDE_KEY] = savedDeepseekOverride;
  rmSync(root, { recursive: true, force: true });
});

/** Point the DEFAULT config dir at an empty directory, apart from the explicit `dir`. */
function emptyDefaultDir(): void {
  process.env.XDG_DATA_HOME = mkdtempSync(path.join(root, "empty-default-"));
}

function codexGrant(access: string) {
  return { method: "device-code" as const, access, accountId: "acct", obtainedAt: "2026-12-16T00:00:00.000Z" };
}

describe("registry lookup by account", () => {
  test("providerByName returns the type's entry under the account id and name", () => {
    const id = addProviderAccount("deepseek", { name: "Work", apiKey: SECOND_KEY }, dir);
    const first = providerByName("deepseek", dir);
    const account = providerByName(id, dir);
    expect(first?.label).toBe("DeepSeek");
    expect(account).toEqual({ ...first!, name: "deepseek-2", label: "Work" });
    expect(providerByName("deepseek-9", dir)).toBeUndefined();
  });

  test("connectionProviderByName keeps the codex and anthropic picker entries for their accounts", () => {
    const codex = addProviderAccount("openai-codex", { name: "Personal" }, dir);
    const claude = addProviderAccount("anthropic", { apiKey: SECOND_KEY }, dir);
    expect(connectionProviderByName("openai-codex", dir)).toBe(OPENAI_CODEX_PICKER);
    expect(connectionProviderByName(codex, dir)).toMatchObject({ name: codex, label: "Personal", models: OPENAI_CODEX_PICKER.models });
    expect(connectionProviderByName(claude, dir)).toMatchObject({ name: claude, label: claude, envKey: "ANTHROPIC_API_KEY" });
  });

  test("the auth catalogue answers for an account by its type", () => {
    emptyDefaultDir();
    addProviderAccount("github-copilot", {}, dir);
    addProviderAccount("grok", {}, dir);
    expect(authCatalogEntry("grok-2", dir)?.provider).toBe("grok");
    expect(catalogMethods("grok-2", dir)).toEqual(catalogMethods("grok"));
    expect(extraRequestHeaders("github-copilot-2", dir)).toBe(GITHUB_COPILOT_REQUEST_HEADERS);
    expect(deviceCodeMethodLabel("github-copilot-2", dir)).toBe(deviceCodeMethodLabel("github-copilot"));
    expect(extraRequestHeaders("grok-2", dir)).toBeUndefined();
    // Every answer comes from the explicit dir's accounts, none from the (empty) default.
    expect(authCatalogEntry("github-copilot-2", dir)?.provider).toBe("github-copilot");
    expect(authCatalogEntry("grok-2", dir)?.methods).toEqual(catalogMethods("grok"));
    expect(catalogMethods("github-copilot-2", dir)).toEqual(catalogMethods("github-copilot"));
    expect(authCatalogEntry("github-copilot-2", dir)?.refusal).toBe(authCatalogEntry("github-copilot")?.refusal);
    expect(authCatalogEntry("grok-2", dir)?.refusal).toBe(authCatalogEntry("grok")?.refusal);
    // Allowed methods and the refusal text follow the type too.
    const deepseek = addProviderAccount("deepseek", {}, dir);
    expect(catalogAllows("grok-2", "device-code", dir)).toBe(true);
    expect(catalogAllows("github-copilot-2", "api-key", dir)).toBe(false);
    expect(catalogRefusal(deepseek, dir)).toBe(catalogRefusal("deepseek"));
    expect(catalogRefusal(deepseek, dir)).toBeDefined();
    // An id no account holds is not an account of any type.
    expect(authCatalogEntry("grok-9", dir)).toBeUndefined();
  });
});

describe("credentials per account", () => {
  test("hasCredential reads the account's own key, never the first account's", () => {
    emptyDefaultDir();
    const withKey = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    const withoutKey = addProviderAccount("deepseek", {}, dir);
    const env = { DEEPSEEK_API_KEY: FIRST_KEY };
    expect(hasCredential("deepseek", env, dir)).toBe(true);
    expect(hasCredential(withKey, {}, dir)).toBe(true);
    expect(hasCredential(withoutKey, env, dir)).toBe(false);
  });

  test("native types: anthropic and gemini accounts need their own key, codex its own grant", () => {
    emptyDefaultDir();
    const claude = addProviderAccount("anthropic", {}, dir);
    const gemini = addProviderAccount("gemini", { apiKey: SECOND_KEY }, dir);
    const codex = addProviderAccount("openai-codex", {}, dir);
    saveOAuthGrant("openai-codex", codexGrant("first-access"), dir);
    expect(hasCredential(claude, { ANTHROPIC_API_KEY: FIRST_KEY }, dir)).toBe(false);
    expect(hasCredential(gemini, {}, dir)).toBe(true);
    expect(hasCredential(codex, {}, dir)).toBe(false);
    saveOAuthGrant(codex, codexGrant("second-access"), dir);
    expect(hasCredential(codex, {}, dir)).toBe(true);
  });

  test("defaultModelFor and providerClass decide by type", () => {
    const claude = addProviderAccount("anthropic", {}, dir);
    const codex = addProviderAccount("openai-codex", {}, dir);
    const deepseek = addProviderAccount("deepseek", {}, dir);
    // `providerClass` takes no dir: it reads the default dir, which still holds the accounts here.
    expect(providerClass(claude)).toBe("network");
    expect(providerClass(codex)).toBe("network");
    expect(providerClass(deepseek)).toBe("network");
    expect(providerClass("deepseek-7")).toBe("unknown");
    // `defaultModelFor` is given `dir`: it must use it, not the default.
    emptyDefaultDir();
    expect(defaultModelFor(claude, dir)).toBe(defaultModelFor("anthropic"));
    expect(defaultModelFor(deepseek, dir)).toBe(defaultModelFor("deepseek"));
  });

  test("usage reporting and cache pricing follow the type", async () => {
    emptyDefaultDir();
    const claude = addProviderAccount("anthropic", {}, dir);
    const grok = addProviderAccount("grok", {}, dir);
    const codex = addProviderAccount("openai-codex", {}, dir);
    expect(providerReportsUsage(claude, dir)).toBe(true);
    expect(providerReportsUsage(grok, dir)).toBe(true);
    const profile = loadModelProfiles(dir)[profileKey("openai", "gpt-5.6")];
    // The pure estimate takes the TYPE; the caller resolves it in its own config dir.
    expect(estimateTaskCostUsd(profile, providerTypeOf(codex, dir), 1_000_000, 0, 1_000_000))
      .toBe(estimateTaskCostUsd(profile, "openai-codex", 1_000_000, 0, 1_000_000));
    // The cache discount is real, so an id priced as itself (a full-price estimate) is told apart.
    expect(estimateTaskCostUsd(profile, "openai-codex", 1_000_000, 0, 1_000_000))
      .toBeLessThan(estimateTaskCostUsd(profile, codex, 1_000_000, 0, 1_000_000)!);
    // The turn footer's estimate threads `userConfigDir` the same way.
    await setModelProfileField(codex, "gpt-5.6", { field: "priceInputPerMillion", value: 5 }, dir);
    await setModelProfileField(codex, "gpt-5.6", { field: "priceOutputPerMillion", value: 10 }, dir);
    const turn = { providerId: codex, modelId: "gpt-5.6", inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 1_000_000, userConfigDir: dir };
    const discounted = estimateTurnCostUsd(turn);
    expect(discounted).toBeDefined();
    expect(discounted!).toBeLessThan(5);
  });

  test("the picker's live model fetch sends the account's own key", async () => {
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    const seen: string[] = [];
    const fetchFn = (async (_url: string | URL | Request, init?: RequestInit) => {
      seen.push(new Headers(init?.headers).get("authorization") ?? "");
      return new Response(JSON.stringify({ data: [{ id: "deepseek-chat" }] }), { status: 200 });
    }) as typeof fetch;
    const row = providerByName(id, dir)!;
    const result = await resolveModelsForPicker(fetchFn, row, { DEEPSEEK_API_KEY: FIRST_KEY }, { configDir: dir });
    expect(result.models).toEqual(["deepseek-chat"]);
    expect(seen).toEqual([`Bearer ${SECOND_KEY}`]);
  });
});

describe("account endpoint", () => {
  const OVERRIDE = "https://proxy.deepseek.example";
  const SAVED = "https://saved.deepseek.example";

  /** Every request URL `loadSessionLimits` and the picker's live fetch send for `id`. */
  async function requestedUrls(id: string): Promise<{ picker: string[]; limits: string[] }> {
    const picker: string[] = [];
    const limits: string[] = [];
    const answer = (seen: string[]) => (async (input: string | URL | Request) => {
      seen.push(String(input instanceof Request ? input.url : input));
      return new Response(JSON.stringify({ data: [{ id: "deepseek-chat" }] }), { status: 200 });
    }) as typeof fetch;
    await resolveModelsForPicker(answer(picker), providerByName(id, dir)!, {}, { configDir: dir });
    // The caller's env is authoritative (LOG-R4-W7-F-002): pass the type override the way a host would.
    const env = { [DEEPSEEK_OVERRIDE_KEY]: process.env[DEEPSEEK_OVERRIDE_KEY] };
    await loadSessionLimits({ provider: id, model: "deepseek-chat", env, configDir: dir, fetch: answer(limits), timeoutMs: 1_000 });
    return { picker, limits };
  }

  test("an account with no saved endpoint uses the type's env override everywhere", async () => {
    process.env[DEEPSEEK_OVERRIDE_KEY] = OVERRIDE;
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    expect(providerByName(id, dir)?.baseUrl).toBe(OVERRIDE);
    expect(connectionProviderByName(id, dir)?.baseUrl).toBe(OVERRIDE);
    const { picker, limits } = await requestedUrls(id);
    expect(picker.length).toBeGreaterThan(0);
    expect(limits.length).toBeGreaterThan(0);
    expect([...picker, ...limits].every((url) => url.startsWith(`${OVERRIDE}/`))).toBe(true);
    const offline = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    const detected = await detectProviders({ fetch: offline, env: { [DEEPSEEK_OVERRIDE_KEY]: OVERRIDE }, configDir: dir });
    expect(detected.find((row) => row.name === id)?.baseUrl).toBe(OVERRIDE);
  });

  test("an endpoint saved for the account wins over the type's env override", async () => {
    process.env[DEEPSEEK_OVERRIDE_KEY] = OVERRIDE;
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    saveProviderBaseUrl(id, SAVED, dir);
    expect(providerByName(id, dir)?.baseUrl).toBe(SAVED);
    const { picker, limits } = await requestedUrls(id);
    expect([...picker, ...limits].every((url) => url.startsWith(`${SAVED}/`))).toBe(true);
    const offline = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    const detected = await detectProviders({ fetch: offline, env: { [DEEPSEEK_OVERRIDE_KEY]: OVERRIDE }, configDir: dir });
    expect(detected.find((row) => row.name === id)?.baseUrl).toBe(SAVED);
  });

  test("without an override the account uses the type's registry endpoint, and the first account is unchanged", () => {
    const id = addProviderAccount("deepseek", {}, dir);
    process.env[DEEPSEEK_OVERRIDE_KEY] = OVERRIDE;
    const first = providerByName("deepseek", dir)!;
    delete process.env[DEEPSEEK_OVERRIDE_KEY];
    expect(first.baseUrl).not.toBe(OVERRIDE);
    expect(providerByName(id, dir)?.baseUrl).toBe(first.baseUrl);
  });
});

describe("external block list (AC6)", () => {
  test("a listed type blocks every account of that type", () => {
    emptyDefaultDir();
    const blocked = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    const allowed = addProviderAccount("groq", { apiKey: SECOND_KEY }, dir);
    const config = DEFAULT_EXTERNAL_PROVIDERS_CONFIG;
    const deepseekReason = externalBlockReason("deepseek", undefined, config);
    expect(deepseekReason).toBeDefined();
    expect(isProviderIdExternal(blocked, config, dir)).toBe(true);
    expect(externalBlockReason(blocked, "deepseek-chat", config, dir)).toBe(deepseekReason);
    expect(isProviderIdExternal(allowed, config, dir)).toBe(false);
    // Not an account: the type is never derived from the id.
    expect(isProviderIdExternal("deepseek-7", config, dir)).toBe(false);
    const connected = externalAllowedConnectedPredicate(() => true, false, config, dir);
    expect(connected(blocked, "deepseek-chat")).toBe(false);
    expect(connected(allowed, "llama")).toBe(true);
    expect(externalAllowedConnectedPredicate(() => true, true, config, dir)(blocked)).toBe(true);
  });

  test("the default config dir is used when none is passed", () => {
    const blocked = addProviderAccount("deepseek", {}, dir);
    expect(isProviderIdExternal(blocked, DEFAULT_EXTERNAL_PROVIDERS_CONFIG)).toBe(true);
    expect(externalBlockReason(blocked, undefined, DEFAULT_EXTERNAL_PROVIDERS_CONFIG)).toBeDefined();
  });
});

describe("discovery", () => {
  test("detectProviders lists every further account with its name, models and endpoint", async () => {
    const work = addProviderAccount("deepseek", { name: "Work", apiKey: SECOND_KEY }, dir);
    const alt = addProviderAccount("deepseek", { name: "Alt" }, dir);
    const codex = addProviderAccount("openai-codex", { name: "Personal" }, dir);
    saveProviderBaseUrl(alt, "https://alt.deepseek.example", dir);
    const offline = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
    const detected = await detectProviders({ fetch: offline, env: {}, configDir: dir });
    const deepseek = detected.find((row) => row.name === "deepseek")!;
    expect(detected.find((row) => row.name === work)).toEqual({
      name: work,
      label: "Work",
      models: deepseek.models,
      baseUrl: deepseek.baseUrl!,
      envKey: "DEEPSEEK_API_KEY",
      ...(deepseek.note !== undefined ? { note: deepseek.note } : {}),
    });
    expect(detected.find((row) => row.name === alt)?.baseUrl).toBe("https://alt.deepseek.example");
    expect(detected.find((row) => row.name === codex)).toMatchObject({ label: "Personal", models: OPENAI_CODEX_PICKER.models });
    expect(detected.filter((row) => row.name === "deepseek")).toHaveLength(1);
    expect(detected.at(-1)?.name).toBe("fake");
  });

  test("model profiles alias the type's profiles for an account without its own", async () => {
    const claude = addProviderAccount("anthropic", {}, dir);
    const deepseek = addProviderAccount("deepseek", {}, dir);
    const own = addProviderAccount("deepseek", {}, dir);
    await setModelProfileField("deepseek", "deepseek-chat", { field: "contextLength", value: 64_000 }, dir);
    await refreshModelProfiles(own, ["deepseek-reasoner"], {}, { dir });
    const profiles = loadModelProfiles(dir);
    const curated = profiles[profileKey("anthropic", "claude-sonnet-5")]!;
    expect(profiles[profileKey(claude, "claude-sonnet-5")]).toEqual({ ...curated, providerId: claude });
    expect(profiles[profileKey(deepseek, "deepseek-chat")]?.contextLength).toEqual({ value: 64_000, source: "operator" });
    expect(profiles[profileKey(deepseek, "deepseek-chat")]?.providerId).toBe(deepseek);
    expect(profiles[profileKey(own, "deepseek-chat")]).toBeUndefined();
    expect(profiles[profileKey(own, "deepseek-reasoner")]?.providerId).toBe(own);
  });
});

describe("custom providers and disconnect", () => {
  test("a custom provider named like a stored account id is excluded", () => {
    saveCustomCompatProvider({ name: "deepseek-2", baseUrl: "http://127.0.0.1:9000", models: [] }, dir);
    saveCustomCompatProvider({ name: "foo-2", baseUrl: "http://127.0.0.1:9002", models: [] }, dir);
    // Allocation skips the custom name, so the account becomes deepseek-3.
    expect(addProviderAccount("deepseek", {}, dir)).toBe("deepseek-3");
    saveCustomCompatProvider({ name: "deepseek-3", baseUrl: "http://127.0.0.1:9001", models: [] }, dir);
    expect(customCompatProviders(dir).map((p) => p.name)).toEqual(["deepseek-2", "foo-2"]);
    expect(providerByName("deepseek-3", dir)?.baseUrl).toBe(providerByName("deepseek", dir)?.baseUrl);
    expect(providerByName("deepseek-2", dir)?.baseUrl).toBe("http://127.0.0.1:9000");
  });

  test("a custom provider named like an id no account holds stays listed", () => {
    saveCustomCompatProvider({ name: "deepseek-2", baseUrl: "http://127.0.0.1:9000", models: [] }, dir);
    saveCustomCompatProvider({ name: "groq-4", baseUrl: "http://127.0.0.1:9001", models: [] }, dir);
    expect(customCompatProviders(dir).map((p) => p.name)).toEqual(["deepseek-2", "groq-4"]);
  });

  test("disconnecting a further account removes only that account", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, dir);
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    saveProviderBaseUrl(id, "https://alt.deepseek.example", dir);
    const result = disconnectProvider(id, {}, dir);
    expect(result).toMatchObject({ ok: true, kind: "saved-api-key", sharedWith: [] });
    const saved = loadShellConfig(dir);
    expect(saved.apiKeys?.DEEPSEEK_API_KEY).toBe(FIRST_KEY);
    expect(saved.providerAccounts?.[id]).toBeUndefined();
    expect(saved.baseUrls?.[id]).toBeUndefined();
  });
});

/** A model id no external pattern matches, so only the provider decides a block. */
const ROUTED_MODEL = "chat-model";

function stubProvider(): ProviderPort {
  return {
    describe() {
      return {
        capabilities: {
          streaming: true, toolCalls: true, parallelToolCalls: false, structuredOutput: false,
          reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false,
        },
        descriptor: { providerId: "stub" },
      };
    },
    async *stream(_request, options: StreamOptions): AsyncIterable<NormalizedEvent> {
      yield { kind: "text_delta", sequence: 0, attemptId: options.attemptId, text: "done" };
      yield { kind: "model_end", sequence: 1, attemptId: options.attemptId };
    },
  };
}

/** The spawn-subagent tool over one routing user layer, building only stub providers. */
async function routedTool(user: Parameters<typeof replaceRoutingLayer>[2], account: string) {
  const cwd = mkdtempSync(path.join(root, "project-"));
  mkdirSync(path.join(cwd, ".metaproject"), { recursive: true });
  for (const [provider, model] of [["ollama", "medium"], [account, ROUTED_MODEL]] as const) {
    await setModelProfileField(provider, model, { field: "contextLength", value: 100_000 }, dir, () => Date.parse("2026-11-04T00:00:00.000Z"));
  }
  await replaceRoutingLayer("user", { cwd, configDir: dir }, user);
  const built: Array<{ providerId: string; modelId: string }> = [];
  const detected = [{ name: "ollama", models: ["medium"] }, { name: account, models: [ROUTED_MODEL] }];
  const tool = createSpawnSubagentTool({
    cwd,
    routingConfigDir: dir,
    getParentModel: () => ({ providerId: "ollama", modelId: "medium" }),
    getDetectedProviders: () => detected,
    makeProvider: (providerId, modelId) => {
      built.push({ providerId, modelId });
      return stubProvider();
    },
    describeProvider: () => stubProvider().describe(),
    idSeq: (() => { let value = 0; return () => `acct-${value++}`; })(),
    clock: () => "2026-11-04T00:00:00.000Z",
  });
  return { tool, built };
}

describe("routing to an account (AC5, AC6)", () => {
  test("a category pinned to <accountId>/<model> routes the child to that account", async () => {
    const id = addProviderAccount("groq", { apiKey: SECOND_KEY }, dir);
    expect(hasCredential(id, {}, dir)).toBe(true);
    const { tool, built } = await routedTool({
      schemaVersion: 2,
      categories: { subagents: { mode: "model", target: { providerId: id, modelId: ROUTED_MODEL } } },
    }, id);
    const result = await tool.invoke({ task: "route to the account", mode: "read_only" });
    expect(result.isError).toBe(false);
    expect(built).toEqual([{ providerId: id, modelId: ROUTED_MODEL }]);
  });

  test("the child-model gate classifies the account in the tool's routing config dir, not the default one", async () => {
    const id = addProviderAccount("groq", { apiKey: SECOND_KEY }, dir);
    const { tool, built } = await routedTool({
      schemaVersion: 2,
      categories: { subagents: { mode: "model", target: { providerId: id, modelId: ROUTED_MODEL } } },
    }, id);
    // From here the default dir holds no accounts: only `routingConfigDir` knows `groq-2`.
    emptyDefaultDir();
    const result = await tool.invoke({ task: "route to the account", mode: "read_only" });
    expect(result.isError).toBe(false);
    expect(built).toEqual([{ providerId: id, modelId: ROUTED_MODEL }]);
  });

  test("a model tier holding an account's model routes to that account", async () => {
    const id = addProviderAccount("groq", { apiKey: SECOND_KEY }, dir);
    const { tool, built } = await routedTool({
      schemaVersion: 2,
      classes: {
        standard: {
          candidates: [{ target: { providerId: id, modelId: ROUTED_MODEL }, enabled: true, priority: 1 }],
          selection: "priority",
          fallbackClasses: [],
        },
      },
      categories: { subagents: { mode: "class", modelClass: "standard" } },
    }, id);
    const result = await tool.invoke({ task: "route through the tier", mode: "read_only" });
    expect(result.isError).toBe(false);
    expect(built).toEqual([{ providerId: id, modelId: ROUTED_MODEL }]);
  });

  test("with external off, an account of a blocked type is never built", async () => {
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    writeUserExternalSetting("off", dir);
    const { tool, built } = await routedTool({
      schemaVersion: 2,
      categories: { subagents: { mode: "model", target: { providerId: id, modelId: ROUTED_MODEL } } },
    }, id);
    const result = await tool.invoke({ task: "must stay inside", mode: "read_only" });
    expect(result).toMatchObject({ isError: true });
    expect(built).toEqual([]);
  });
});

describe("review launch on an account (AC5, AC6)", () => {
  test("a review assignment on an account is built with that account's key and saved endpoint", async () => {
    const id = addProviderAccount("groq", { apiKey: SECOND_KEY }, dir);
    saveProviderBaseUrl(id, "https://groq-alt.example", dir);
    const cwd = mkdtempSync(path.join(root, "review-"));
    await setRoutingCategory("user", { cwd, configDir: dir }, "review", { mode: "model", target: { providerId: id, modelId: ROUTED_MODEL } });
    expect(await resolveDeskReviewModel(cwd, dir, { GROQ_API_KEY: FIRST_KEY })).toEqual({ provider: id, model: ROUTED_MODEL });

    const requests: Array<{ url: string; authorization: string | null }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      requests.push({ url: String(input instanceof Request ? input.url : input), authorization: new Headers(init?.headers).get("authorization") });
      return new Response("unauthorized", { status: 401 });
    }) as typeof fetch;
    try {
      const adapter = makeDeskReviewProvider(id, ROUTED_MODEL, dir, { GROQ_API_KEY: FIRST_KEY });
      for await (const event of adapter.stream({
        providerId: id, modelId: ROUTED_MODEL, systemInstruction: "", messages: [{ role: "user", content: "hi", provenance: "project" }],
        budget: { maxOutputTokens: 16, runReservation: 16 }, stream: true, requestId: "acct-review", parentRunId: "acct-review",
      }, { attemptId: "acct-review" })) {
        if (event.kind === "provider_error" || event.kind === "model_end") break;
      }
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(requests.length).toBeGreaterThan(0);
    expect(requests[0]!.url.startsWith("https://groq-alt.example/")).toBe(true);
    expect(requests.every((request) => request.authorization === `Bearer ${SECOND_KEY}`)).toBe(true);
  });

  test("with external off, review planning refuses an account of a blocked type", async () => {
    const id = addProviderAccount("deepseek", { apiKey: SECOND_KEY }, dir);
    writeUserExternalSetting("off", dir);
    const cwd = mkdtempSync(path.join(root, "review-"));
    await setRoutingCategory("user", { cwd, configDir: dir }, "review", { mode: "model", target: { providerId: id, modelId: ROUTED_MODEL } });
    await expect(resolveDeskReviewModel(cwd, dir, {})).rejects.toThrow("blocked by this project's external provider settings");
  });
});
