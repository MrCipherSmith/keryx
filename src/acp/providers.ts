// `_keryx/providers/*` and `_keryx/search_providers/*` (Keryx Desktop Client M2a,
// specification §3.9.3, decision D-11): the `/connect` and `/search-provider`
// dialogs as requests, so a desktop client needs no terminal to connect a model
// provider.
//
// Nothing here is a second implementation. Every step is a function the TUI's
// `/connect` already calls — `detectProviders`, `PROVIDER_AUTH_CATALOG`,
// `resolveModelsForPicker`, `testProviderConnection`, `disconnectProvider`,
// `saveApiKey` (+ `noteSavedCredentialEnv`), `saveProviderBaseUrl`,
// `loginDeviceCode`/`applyOAuthAccessToEnv`, `saveCustomCompatProvider`, the
// search-provider controller. Only `runProviderConnectSequence`'s orchestration
// is re-expressed: the prompts become request parameters, the live `/models`
// check after the credential is the verdict, and a rejected credential or a
// wrong endpoint is answered with `retry` instead of re-asking.
//
// THE API KEY. It arrives once, inside `connect`'s params, over the private
// stdio pipe. It is written to `auth.json` (0600) by `saveApiKey` and nowhere
// else: never echoed, never logged, never part of a reply. Everything that
// leaves this module — an `error` string, a provider's own error body — passes
// `redactSecrets` first, because a gateway may repeat the credential it was sent.
//
// The server owns what the model list is: after a connect or a disconnect it is
// told (`onProvidersChanged`) and sends `config_option_update` to every held
// session.
//
// ACCOUNTS (flow 542). A further account of a provider type is a provider id of
// its own (`deepseek-2`) with a record in `auth.json` (`../lib/provider-accounts`).
// `list` shows one row per account under its name, with `accountOf` naming the
// type; every per-type decision (auth methods, locked endpoint, codex) asks the
// account's TYPE. `connect` with `newAccount` checks the key live first and
// saves the account only when it passed; `login` with `newAccount` creates the
// account, then signs it in, and a failed or cancelled login removes it again,
// so a failed add leaves nothing. A new account's API key goes
// into its record only — never `saveApiKey`, never the env. An api-key connect
// to an existing further account replaces that account's key, after the new
// key passed the live check. Rules every surface shares (the locked endpoints,
// a custom provider's account-id refusal, an account's own credential, the
// add-verify-remove of a new account) come from `../lib/provider-account-rules`.

import { randomUUID } from "node:crypto";
import { httpUrl, isCustomProviderName } from "./provider-input";
import { detectProviders, type DetectedProvider } from "../commands/select";
import { GEMINI_MODELS } from "../lib/curated-model-lists";
import {
  ANTHROPIC_PICKER,
  connectionProviderByName,
  customCompatProviders,
  disconnectProvider,
  modelsFailureLine,
  modelsForCandidateKey,
  providerByName,
  resolveModelsForPicker,
  resolveProviderBaseUrl,
  testProviderConnection,
  type ModelsFailure,
  type ModelsResolveResult,
} from "../commands/providers";
import type { SearchProviderController } from "../harness/search";
import { removeCustomCompatProvider, saveCustomCompatProvider } from "../lib/provider-config";
import { authCatalogEntry, catalogMethods, catalogRefusal, type AuthMethodKind } from "../lib/oauth/catalog";
import type { OAuthFetch } from "../lib/oauth/device-code";
import { applyOAuthAccessToEnv, envWithOAuthAccess, oauthAccessToken } from "../lib/oauth/grants";
import { loginDeviceCode } from "../lib/oauth/login";
import {
  isAccountableType,
  isFurtherAccount,
  listProviderAccounts,
  nextAccountId,
  ProviderAccountError,
  providerTypeOf,
  removeProviderAccount,
  renameProviderAccount,
  setProviderAccountKey,
  validateAccountName,
  type ProviderAccountSummary,
} from "../lib/provider-accounts";
import {
  customProviderAccountRefusal,
  furtherAccountCredential,
  furtherAccountHasCredential,
  isEndpointLockedType,
  withNewProviderAccount,
} from "../lib/provider-account-rules";
import {
  envWithSavedApiKeys,
  loadShellConfig,
  noteSavedCredentialEnv,
  removeApiKey,
  removeProviderBaseUrl,
  saveApiKey,
  saveProviderBaseUrl,
  updateShellConfig,
  withProviderBaseUrl,
} from "../lib/shell-config";
import { AcpError, invalidParams } from "./jsonrpc";
import { requireObjectParams, requireStringField } from "./protocol";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";

export type ProviderAuthMethod = "api-key" | "device-code" | "none";

/** One row of `_keryx/providers/list`. */
export interface ProviderRow {
  readonly id: string;
  /** The display name: an account's name when it has a record, else the provider's label. */
  readonly label: string;
  /** The display name of the row's provider TYPE (`DeepSeek`), never an account's name: what a renamed account is "of". */
  readonly typeLabel: string;
  /** A further account (`deepseek-2`): the provider type it is an account of. Absent on a type's own row. */
  readonly accountOf?: string;
  /**
   * A connected type that can have more accounts: the id the next one would get, to prefill its name.
   * Also a contract the client relies on: with `accountOf`, it marks a row whose account record may be
   * renamed (a type row without it, or a custom provider, has no record to rename).
   */
  readonly nextAccountId?: string;
  readonly connected: boolean;
  readonly authMethods: readonly ProviderAuthMethod[];
  readonly needsBaseUrl: boolean;
  readonly baseUrl?: string;
  readonly refusal?: string;
}

/** One row of `_keryx/search_providers/list`. */
export interface SearchProviderRow {
  readonly id: string;
  readonly label: string;
  readonly connected: boolean;
  readonly selected?: boolean;
  readonly needsKey?: boolean;
  readonly refusal?: string;
}

/** Test seams: production passes none and gets the real network, environment and config directory. */
export interface AcpProvidersSeams {
  /** The user-global config directory (`auth.json`, `llm-providers.json`). The default one otherwise. */
  readonly configDir?: string;
  /** The environment credentials are read from and written to. `process.env` otherwise. */
  readonly env?: Record<string, string | undefined>;
  /** `/models` and `/api/tags` probes. `globalThis.fetch` otherwise. */
  readonly fetch?: typeof fetch;
  /** The device-code endpoints' transport. `globalThis.fetch` otherwise. */
  readonly oauthFetch?: OAuthFetch;
  /** The device-code poll's wait. Real time otherwise. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface AcpProvidersHost extends AcpProvidersSeams {
  readonly searchController: () => SearchProviderController;
  readonly requireInitialized: (method: string) => void;
  /** Sends one JSON-RPC notification to the client. */
  readonly notify: (method: string, params: unknown) => void;
  /** After a connect, a login or a disconnect: the server refreshes its model list and tells every held session. */
  readonly onProvidersChanged: () => void;
  readonly newId?: () => string;
}

export type AcpExtensionHandler = (params: unknown) => Promise<unknown>;

export interface AcpProvidersHandlers {
  readonly requests: Readonly<Record<string, AcpExtensionHandler>>;
  /** Aborts every device login still polling (the connection ended). */
  readonly close: () => void;
}

const DEFAULT_OLLAMA_URL = "http://localhost:11434";
/** How long one provider's reachability probe may take while listing. */
const LIST_PROBE_TIMEOUT_MS = 3_000;
const REDACTED = "[redacted]";

/** `text` with every secret removed, longest first so a secret that contains another goes whole. */
export function redactSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  const ordered = secrets.filter((s): s is string => typeof s === "string" && s.length > 0).sort((a, b) => b.length - a.length);
  for (const secret of ordered) out = out.split(secret).join(REDACTED);
  return out;
}

function refuse(message: string, data?: unknown): never {
  const error = invalidParams(message, data);
  throw new AcpError(error.code, error.message, error.data);
}

function optionalString(obj: Record<string, unknown>, field: string, method: string): string | undefined {
  const value = obj[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") refuse(`${method}: ${field} must be a string`, { field });
  return value;
}

/** `newAccount: { name? }` of `connect`/`login`; absent (or null) is the request as it always was. */
function newAccountOf(obj: Record<string, unknown>, method: string): NewAccountRequest | undefined {
  const value = obj["newAccount"];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) refuse(`${method}: newAccount must be an object`, { field: "newAccount" });
  const name = optionalString(value as Record<string, unknown>, "name", method);
  return name !== undefined && name.trim().length > 0 ? { name } : {};
}

const errorMessage = (error: unknown, fallback: string): string => (error instanceof Error ? error.message : fallback);

/** How `provider` signs in; an account id answers with its type's methods (`dir` scopes the account lookup). */
function methodsOf(provider: string, fallback: readonly ProviderAuthMethod[], dir?: string): ProviderAuthMethod[] {
  if (authCatalogEntry(provider, dir) === undefined) return [...fallback];
  const kinds: readonly AuthMethodKind[] = catalogMethods(provider, dir);
  return kinds.filter((kind): kind is ProviderAuthMethod => kind === "api-key" || kind === "device-code" || kind === "none");
}

/**
 * Gemini is only "detected" once its key is set; the Add tab must offer it before that. It has no
 * live model list, so its curated models answer the connect check, as `/connect` in the TUI does
 * (`detectProviders`); with none, every Gemini connect would answer "no models returned".
 */
const GEMINI_ENTRY: DetectedProvider = { name: "gemini", models: [...GEMINI_MODELS], label: "Google Gemini", envKey: "GEMINI_API_KEY" };

/** Names a custom provider may not take: built-ins win over a custom entry of the same name, so it would never be used. */
const RESERVED_NAMES: readonly string[] = ["fake", "ollama", "anthropic", "gemini", "openai", "openai-codex"];

/** What `newAccount` asks for: a further account of the request's provider type, optionally named. */
interface NewAccountRequest {
  readonly name?: string;
}

interface LoginRun {
  readonly providerId: string;
  /**
   * The client's own tag for this login (`login`'s `requestId`): echoed in its challenge, and a
   * `login_cancel` may name the login by it before the challenge has told the client its `loginId`.
   */
  readonly requestId?: string;
  readonly controller: AbortController;
}

export function createProvidersHandlers(host: AcpProvidersHost): AcpProvidersHandlers {
  const env = host.env ?? process.env;
  const dir = host.configDir;
  const fetchImpl: typeof fetch = host.fetch ?? globalThis.fetch;
  const newId = host.newId ?? (() => randomUUID());
  const logins = new Map<string, LoginRun>();
  /** New accounts whose device login is still running: ids that exist only for that login. */
  const unfinishedAccounts = new Set<string>();

  /** Env with saved keys and grants merged in, the way the shell reads credentials. */
  const credentialEnv = (): Record<string, string | undefined> => envWithOAuthAccess(envWithSavedApiKeys(env, dir), dir);
  const timeoutFetch =
    (ms: number): typeof fetch =>
    ((input: string | URL | Request, init?: RequestInit) =>
      fetchImpl(input, { ...init, signal: AbortSignal.timeout(ms) })) as typeof fetch;

  const savedBaseUrl = (name: string): string | undefined => {
    const saved = loadShellConfig(dir).baseUrls?.[name];
    return typeof saved === "string" && saved.length > 0 ? saved : undefined;
  };

  /** The provider type of `id`: an account's stored type, else `id` itself. */
  const typeOf = (id: string): string => providerTypeOf(id, dir);
  /** An account other than the first of its type (it has a record naming another type). */
  const furtherAccount = (id: string): boolean => isFurtherAccount(id, dir);
  /** Endpoints fixed by the vendor are fixed for every account of the type. */
  const endpointLocked = (id: string): boolean => isEndpointLockedType(typeOf(id));
  const accountsById = (): Map<string, ProviderAccountSummary> => new Map(listProviderAccounts(dir).map((account) => [account.id, account]));

  /**
   * The picker entry of `id` before any saved endpoint: the one place that knows how each kind of
   * provider (ollama, gemini, a registry type) is listed. `account` names the entry after an account.
   */
  function entryFor(id: string, account: ProviderAccountSummary | undefined): DetectedProvider | undefined {
    let found: DetectedProvider | undefined;
    if (id === "ollama") {
      found = { name: "ollama", models: [], label: "Ollama", baseUrl: DEFAULT_OLLAMA_URL };
    } else if (typeOf(id) === "gemini") {
      found = account === undefined ? GEMINI_ENTRY : { ...GEMINI_ENTRY, name: id, label: account.name };
    } else {
      const registry = connectionProviderByName(id, dir, env) ?? (id === "anthropic" ? ANTHROPIC_PICKER : undefined);
      if (registry === undefined) return undefined;
      found = {
        name: registry.name,
        models: [...registry.models],
        label: account?.name ?? registry.label,
        // A further account's entry already carries its endpoint (saved, else the type's).
        baseUrl: furtherAccount(id) ? registry.baseUrl : resolveProviderBaseUrl(registry, env),
        ...(registry.chatPath !== undefined ? { chatPath: registry.chatPath } : {}),
        ...(registry.modelsPath !== undefined ? { modelsPath: registry.modelsPath } : {}),
        ...(registry.note !== undefined ? { note: registry.note } : {}),
        ...(registry.envKey !== undefined ? { envKey: registry.envKey } : {}),
      };
    }
    return found;
  }

  /** The provider as the picker would list it, with the endpoint the shell saved for it. */
  function lookup(id: string): DetectedProvider | undefined {
    const found = entryFor(id, accountsById().get(id));
    if (found === undefined) return undefined;
    const saved = savedBaseUrl(id);
    return saved === undefined || endpointLocked(id) ? found : { ...found, baseUrl: saved };
  }

  function requireProvider(method: string, id: string): DetectedProvider {
    // A new account whose device login is still running is not a provider yet: it exists only for that login.
    if (unfinishedAccounts.has(id)) refuse(`${method}: the account "${id}" is still signing in`, { providerId: id });
    const provider = lookup(id);
    if (provider === undefined) refuse(`${method}: keryx does not know a provider "${id}"`, { providerId: id });
    return provider;
  }

  const labelOf = (provider: DetectedProvider): string => provider.label ?? provider.name;

  /** Secrets a provider's reply could repeat: the key the shell holds for it, and an in-file custom key. */
  function secretsFor(provider: DetectedProvider, extra: readonly (string | undefined)[] = []): (string | undefined)[] {
    const registry = providerByName(provider.name, dir, env);
    const held = provider.envKey === undefined ? undefined : credentialEnv()[provider.envKey];
    // A further account's own key or access token.
    const own = furtherAccountCredential(provider.name, dir);
    return [...extra, held, own, registry?.apiKey];
  }

  /** The display name of provider TYPE `type` (`DeepSeek`), whatever its accounts are called: the type's own entry, never an account's. */
  function typeLabelOf(type: string): string {
    const entry = entryFor(type, undefined);
    return entry === undefined ? type : labelOf(entry);
  }

  // ---- list ----------------------------------------------------------------

  async function rowFor(provider: DetectedProvider, probed: boolean, accounts: ReadonlyMap<string, ProviderAccountSummary>): Promise<ProviderRow> {
    const account = accounts.get(provider.name);
    const accountOf = account !== undefined && furtherAccount(provider.name) ? account.type : undefined;
    // A first account renamed `Main` has a record too: its label is the name, its type label the type's.
    const typeLabel = typeLabelOf(accountOf ?? provider.name);
    const registry = providerByName(provider.name, dir, env);
    const custom = accountOf === undefined && customCompatProviders(dir).some((entry) => entry.name === provider.name);
    const keyless = provider.name === "ollama" || registry?.requiresApiKey === false;
    const fallback: readonly ProviderAuthMethod[] = keyless ? ["none"] : provider.envKey !== undefined ? ["api-key"] : [];
    const authMethods = custom ? (["none"] as ProviderAuthMethod[]) : methodsOf(provider.name, fallback, dir);
    let connected: boolean;
    if (provider.name === "ollama") {
      connected = probed; // detected = it answered on `/api/tags`
    } else if (accountOf !== undefined) {
      connected = furtherAccountHasCredential(provider.name, dir);
    } else if (provider.name === "openai-codex") {
      connected = oauthAccessToken("openai-codex", dir) !== undefined;
    } else if (custom) {
      connected = true; // writing it into `llm-providers.json` was the operator's act
    } else if (registry?.requiresApiKey === false) {
      connected = await probeKeyless(provider);
    } else {
      const key = provider.envKey === undefined ? undefined : credentialEnv()[provider.envKey];
      connected = (typeof key === "string" && key.length > 0) || (provider.name === "gemini" && hasGeminiKey());
    }
    const needsBaseUrl = authMethods.includes("none") && !authMethods.includes("api-key") && !custom;
    const offersAccount = accountOf === undefined && connected && isAccountableType(provider.name);
    return {
      id: provider.name,
      label: account?.name ?? labelOf(provider),
      typeLabel,
      ...(accountOf !== undefined ? { accountOf } : {}),
      ...(offersAccount ? { nextAccountId: nextAccountId(provider.name, dir) } : {}),
      connected,
      authMethods,
      needsBaseUrl,
      ...(provider.baseUrl !== undefined ? { baseUrl: provider.baseUrl } : {}),
      ...(authMethods.length === 0
        ? { refusal: authCatalogEntry(provider.name, dir)?.refusal ?? "keryx has no way to connect this provider from the app" }
        : {}),
    };
  }

  const hasGeminiKey = (): boolean => {
    const merged = credentialEnv();
    return [merged["GEMINI_API_KEY"], merged["GOOGLE_API_KEY"]].some((v) => typeof v === "string" && v.length > 0);
  };

  /** A keyless local provider (Rapid-MLX) is connected when its live model list answers. */
  async function probeKeyless(provider: DetectedProvider): Promise<boolean> {
    try {
      const result = await resolveModelsForPicker(timeoutFetch(LIST_PROBE_TIMEOUT_MS), provider, credentialEnv(), {
        timeoutMs: LIST_PROBE_TIMEOUT_MS,
        ...(dir !== undefined ? { configDir: dir } : {}),
      });
      return result.failure === undefined && result.models.length > 0;
    } catch {
      return false;
    }
  }

  async function handleList(params: unknown): Promise<{ providers: ProviderRow[] }> {
    const method = KERYX_ACP_EXTENSION_METHODS.providersList;
    host.requireInitialized(method);
    void params;
    const detected = await detectProviders({
      fetch: timeoutFetch(LIST_PROBE_TIMEOUT_MS),
      env: credentialEnv(),
      platform: process.platform,
      ...(dir !== undefined ? { configDir: dir } : {}),
      ...(savedBaseUrl("ollama") !== undefined ? { baseUrl: savedBaseUrl("ollama") as string } : {}),
    });
    const ollamaAnswered = detected.some((entry) => entry.name === "ollama");
    // An unfinished new account (its login is running) is not listed: it may still be removed.
    const entries = detected.filter((entry) => entry.name !== "fake" && !unfinishedAccounts.has(entry.name));
    if (!entries.some((entry) => entry.name === "gemini")) entries.push(GEMINI_ENTRY);
    if (!entries.some((entry) => entry.name === "ollama")) {
      // Not running now: still offered, so its endpoint can be set.
      entries.unshift({ name: "ollama", models: [], label: "Ollama", baseUrl: savedBaseUrl("ollama") ?? DEFAULT_OLLAMA_URL });
    }
    const accounts = accountsById();
    const rows = await Promise.all(
      entries.map((entry) => {
        const saved = savedBaseUrl(entry.name);
        const withSaved = saved === undefined || endpointLocked(entry.name) ? entry : { ...entry, baseUrl: saved };
        return rowFor(withSaved, entry.name === "ollama" && ollamaAnswered, accounts);
      }),
    );
    return { providers: rows };
  }

  // ---- test / disconnect ---------------------------------------------------

  async function handleTest(params: unknown): Promise<{ ok: boolean; models?: number; error?: string }> {
    const method = KERYX_ACP_EXTENSION_METHODS.providersTest;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const providerId = requireStringField(obj, "providerId", method);
    const provider = requireProvider(method, providerId);
    const label = labelOf(provider);
    try {
      if (provider.name === "ollama") {
        const detected = await detectProviders({
          fetch: timeoutFetch(LIST_PROBE_TIMEOUT_MS),
          env: credentialEnv(),
          platform: process.platform,
          ...(dir !== undefined ? { configDir: dir } : {}),
          baseUrl: provider.baseUrl ?? DEFAULT_OLLAMA_URL,
        });
        const found = detected.find((entry) => entry.name === "ollama");
        return found === undefined
          ? { ok: false, error: `${label} could not be reached` }
          : { ok: true, models: found.models.length };
      }
      const registry = connectionProviderByName(provider.name, dir, env);
      if (registry === undefined) return { ok: false, error: `${label} has no model list to test` };
      const result = await testProviderConnection(registry, fetchImpl, credentialEnv(), dir !== undefined ? { dir } : undefined);
      return verdict(label, result, secretsFor(provider));
    } catch (error) {
      return { ok: false, error: redactSecrets(error instanceof Error ? error.message : "the connection test failed", secretsFor(provider)) };
    }
  }

  function verdict(label: string, result: ModelsResolveResult, secrets: readonly (string | undefined)[]): { ok: boolean; models?: number; error?: string } {
    if (result.failure === undefined && result.models.length > 0) return { ok: true, models: result.models.length };
    const text = result.failure !== undefined ? modelsFailureLine(label, result.failure) : `${label}: no models returned`;
    return { ok: false, error: redactSecrets(text, secrets) };
  }

  async function handleDisconnect(params: unknown): Promise<{ sharedEnvWith: string[] }> {
    const method = KERYX_ACP_EXTENSION_METHODS.providersDisconnect;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const providerId = requireStringField(obj, "providerId", method);
    requireProvider(method, providerId);
    const result = disconnectProvider(providerId, env, dir);
    if (!result.ok) {
      refuse(`${method}: ${result.reason ?? "this provider cannot be disconnected from here"}`, { providerId, kind: result.kind });
    }
    host.onProvidersChanged();
    return { sharedEnvWith: result.sharedWith };
  }

  // ---- connect -------------------------------------------------------------

  /**
   * `providerId` answers a `newAccount` connect: the id the new account got. `checked: false` says
   * the key was saved without a live check, because keryx has no live model list for the type
   * (gemini: its curated list answered), as `providers add` prints "Not checked" (flow 542, T8).
   */
  type ConnectResult = {
    ok: boolean;
    error?: string;
    retry?: "credential" | "base-url";
    models?: number;
    providerId?: string;
    checked?: false;
  };

  /** What a failed live check says to do next. `locked` endpoints are never the user's to fix. */
  function failureOutcome(label: string, failure: ModelsFailure | undefined, locked: boolean, secrets: readonly (string | undefined)[]): ConnectResult {
    const error = redactSecrets(failure !== undefined ? modelsFailureLine(label, failure) : `${label}: no models returned`, secrets);
    if (failure?.kind === "rejected") return { ok: false, error, retry: "credential" };
    if ((failure?.kind === "unreachable" || failure?.kind === "http") && !locked) return { ok: false, error, retry: "base-url" };
    return { ok: false, error };
  }

  /** Whether a model list refuses the key: a failure, or no models at all. */
  const refusesKey = (models: ModelsResolveResult): boolean => models.failure !== undefined || models.models.length === 0;

  /** The success reply for `models`; a list no live request produced (gemini's curated one) checked nothing. */
  const connectedReply = (models: ModelsResolveResult): ConnectResult => ({
    ok: true,
    models: models.models.length,
    ...(models.source === "live" ? {} : { checked: false as const }),
  });

  async function connectApiKey(provider: DetectedProvider, apiKey: string, baseUrlRaw: string | undefined): Promise<ConnectResult> {
    const label = labelOf(provider);
    const envKey = provider.envKey;
    if (!catalogMethods(provider.name, dir).includes("api-key") || envKey === undefined) {
      return { ok: false, error: `${label} does not take an API key` };
    }
    if (apiKey.length === 0) return { ok: false, error: "An API key is required.", retry: "credential" };
    // Its key lives in its own record; the path below would save it as the FIRST account's key.
    if (furtherAccount(provider.name)) return replaceAccountKey(provider, apiKey);
    const locked = endpointLocked(provider.name);
    let baseUrl = provider.baseUrl;
    if (baseUrlRaw !== undefined && baseUrlRaw.trim().length > 0 && !locked) {
      baseUrl = httpUrl(baseUrlRaw.trim());
      if (baseUrl === undefined) return { ok: false, error: "The base URL must start with http:// or https://", retry: "base-url" };
    }
    const secrets = [apiKey, ...secretsFor(provider)];
    // What to put back if the live check refuses it: a credential that does not work is not "connected".
    const previous = { saved: loadShellConfig(dir).apiKeys?.[envKey], env: env[envKey], baseUrl: loadShellConfig(dir).baseUrls?.[provider.name] };
    const restore = (): void => {
      if (previous.saved === undefined) removeApiKey(envKey, dir);
      else saveApiKey(envKey, previous.saved, dir);
      if (previous.env === undefined) delete env[envKey];
      else env[envKey] = previous.env;
      if (baseUrl !== provider.baseUrl || previous.baseUrl !== undefined) {
        if (previous.baseUrl === undefined) removeProviderBaseUrl(provider.name, dir);
        else saveProviderBaseUrl(provider.name, previous.baseUrl, dir);
      }
    };
    try {
      if (baseUrl !== undefined && baseUrl !== provider.baseUrl) saveProviderBaseUrl(provider.name, baseUrl, dir);
      // Set here, not exported by the operator: `shell_exec` withholds it (K-015).
      env[envKey] = apiKey;
      noteSavedCredentialEnv([envKey]);
      saveApiKey(envKey, apiKey, dir);
      // The key first, THEN `/models`: most gateways answer 401 without a Bearer key.
      const probe = baseUrl === undefined ? provider : { ...provider, baseUrl };
      const models = await resolveModelsForPicker(fetchImpl, probe, env, { ...(dir !== undefined ? { configDir: dir } : {}) });
      if (refusesKey(models)) {
        restore();
        return failureOutcome(label, models.failure, locked, secrets);
      }
      host.onProvidersChanged();
      return connectedReply(models);
    } catch (error) {
      restore();
      return { ok: false, error: redactSecrets(error instanceof Error ? error.message : `${label} could not be connected`, secrets) };
    }
  }

  /**
   * `provider`'s live model list fetched with `apiKey` rather than the key saved for it, so a key can
   * be checked before it is stored. The probe is the account's TYPE row at the account's own
   * endpoint, with `apiKey` on the type's env key: `resolveModelsForPicker` then dispatches by type
   * as it does for every other list (a type with no live list here, gemini, answers its curated one),
   * and no stored account credential can stand in for the key under test.
   */
  async function modelsWithKey(provider: DetectedProvider, apiKey: string): Promise<ModelsResolveResult> {
    return modelsForCandidateKey(fetchImpl, { ...provider, name: typeOf(provider.name) }, apiKey, env, {
      ...(dir !== undefined ? { configDir: dir } : {}),
    });
  }

  /**
   * Replace the key of an existing further account (operator decision, flow 542): the new key is
   * checked live at the account's own endpoint FIRST and stored on that account's record only on
   * success. Its id, name, endpoint and routing pins stay; `apiKeys` and the env are never touched.
   * A rejected key leaves the old one, answered with the usual retry hint. A type with no live list
   * (gemini) is saved unchecked and answered `checked: false`, as a new account of it is.
   */
  async function replaceAccountKey(provider: DetectedProvider, apiKey: string): Promise<ConnectResult> {
    const label = labelOf(provider);
    const secrets = [apiKey, ...secretsFor(provider)];
    try {
      const models = await modelsWithKey(provider, apiKey);
      if (refusesKey(models)) {
        // The endpoint is not editable here (a key replacement never changes it), so a failed
        // check never answers "check the base URL": a corrected URL would be dropped.
        return failureOutcome(label, models.failure, true, secrets);
      }
      setProviderAccountKey(provider.name, apiKey, dir);
      host.onProvidersChanged();
      return connectedReply(models);
    } catch (error) {
      return { ok: false, error: redactSecrets(errorMessage(error, `${label} could not be connected`), secrets) };
    }
  }

  /** The sentence appended to an error when a failed new account could not be removed again. */
  const leftoverSentence = (id: string, leftover: string | undefined): string =>
    leftover === undefined ? "" : ` The unfinished account ${id} could not be removed: ${leftover}`;

  /**
   * Add a further account of `provider`'s type with `apiKey` (flow 542). The key is checked live
   * BEFORE anything is saved, as `providers add` does (SEC-R2-W1-F-001): the type's own probe with
   * exactly this key, at the endpoint the new account will have — the given one, else the type's
   * default under the type's env override, never the first account's saved endpoint. Only a key
   * that passed is saved, into the account's record only, with the endpoint under the account id.
   * A process that ends during the check leaves nothing behind; a failed endpoint write removes
   * the account again (`withNewProviderAccount`).
   */
  async function connectNewAccount(provider: DetectedProvider, apiKey: string, baseUrlRaw: string | undefined, request: NewAccountRequest): Promise<ConnectResult> {
    const type = provider.name;
    const label = labelOf(provider);
    const accountable = isAccountableType(type);
    if (accountable && (!catalogMethods(type, dir).includes("api-key") || provider.envKey === undefined)) {
      return { ok: false, error: `${label} does not take an API key` };
    }
    if (apiKey.length === 0) return { ok: false, error: "An API key is required.", retry: "credential" };
    const locked = endpointLocked(type);
    let baseUrl: string | undefined;
    if (baseUrlRaw !== undefined && baseUrlRaw.trim().length > 0 && !locked) {
      baseUrl = httpUrl(baseUrlRaw.trim());
      if (baseUrl === undefined) return { ok: false, error: "The base URL must start with http:// or https://", retry: "base-url" };
    }
    const secrets = [apiKey, ...secretsFor(provider)];
    let checked: ModelsResolveResult | undefined;
    // The endpoint a new account of this type gets when none is given: the type's default under
    // the type's env override, never the first account's saved endpoint. Derived once: the check
    // below and the decision to save an override both read it.
    const registry = connectionProviderByName(type, dir, env);
    const defaultEndpoint = registry === undefined ? undefined : resolveProviderBaseUrl(registry, env);
    // A type that cannot have accounts is refused by the add below, in the account layer's words.
    if (accountable) {
      // A refused name costs no request to the vendor.
      if (request.name !== undefined) {
        const name = validateAccountName(request.name, dir);
        if (!name.ok) return { ok: false, error: redactSecrets(name.reason, secrets) };
      }
      const endpoint = baseUrl ?? defaultEndpoint;
      const { baseUrl: _typeEndpoint, ...typeRow } = provider;
      checked = await modelsWithKey(endpoint === undefined ? typeRow : { ...typeRow, baseUrl: endpoint }, apiKey);
      if (refusesKey(checked)) return failureOutcome(label, checked.failure, locked, secrets);
    }
    const models = checked;
    const run = await withNewProviderAccount<ConnectResult>(
      type,
      { apiKey, ...(request.name !== undefined ? { name: request.name } : {}) },
      async (id) => {
        // Compared with the endpoint THIS account gets by default, not the type row's: that one is
        // the first account's saved endpoint, which a new account never inherits. The write's
        // outcome is read: a failed write throws, so the account is removed again instead of
        // being kept without the endpoint its key was checked at.
        if (baseUrl !== undefined && baseUrl !== defaultEndpoint) {
          const written = updateShellConfig((current) => withProviderBaseUrl(current, id, baseUrl), dir);
          if (written === "failed") throw new Error("The endpoint of the new account could not be saved.");
        }
        return { ok: true, value: { ...(models === undefined ? { ok: true } : connectedReply(models)), providerId: id } };
      },
      dir,
    );
    switch (run.kind) {
      case "refused":
        return { ok: false, error: redactSecrets(run.reason, secrets) };
      case "kept":
        host.onProvidersChanged();
        return run.value;
      // The key was checked before the add, so only the endpoint write can fail here: it threw
      // (a failed write included), and the account was removed again. `removed` (a verdict that
      // refuses) cannot happen.
      case "removed":
      case "threw": {
        const cause = run.kind === "threw" ? errorMessage(run.error, `${label} could not be connected`) : `${label} could not be connected`;
        return { ok: false, error: redactSecrets(`${cause}${leftoverSentence(run.id, run.leftover)}`, secrets) };
      }
    }
  }

  async function connectKeyless(provider: DetectedProvider, baseUrlRaw: string | undefined): Promise<ConnectResult> {
    const label = labelOf(provider);
    if (!catalogMethods(provider.name, dir).includes("none")) return { ok: false, error: `${label} needs a credential` };
    let baseUrl = provider.baseUrl;
    if (baseUrlRaw !== undefined && baseUrlRaw.trim().length > 0) {
      baseUrl = httpUrl(baseUrlRaw.trim());
      if (baseUrl === undefined) return { ok: false, error: "The base URL must start with http:// or https://", retry: "base-url" };
    }
    const previous = loadShellConfig(dir).baseUrls?.[provider.name];
    const restore = (): void => {
      if (previous === undefined) removeProviderBaseUrl(provider.name, dir);
      else saveProviderBaseUrl(provider.name, previous, dir);
    };
    try {
      if (baseUrl !== undefined) saveProviderBaseUrl(provider.name, baseUrl, dir);
      let failure: ModelsFailure | undefined;
      let count = 0;
      if (provider.name === "ollama") {
        const detected = await detectProviders({
          fetch: timeoutFetch(LIST_PROBE_TIMEOUT_MS),
          env: credentialEnv(),
          platform: process.platform,
          ...(dir !== undefined ? { configDir: dir } : {}),
          baseUrl: baseUrl ?? DEFAULT_OLLAMA_URL,
        });
        const found = detected.find((entry) => entry.name === "ollama");
        if (found === undefined) failure = { kind: "unreachable" };
        else count = found.models.length;
      } else {
        const probe = baseUrl === undefined ? provider : { ...provider, baseUrl };
        const models = await resolveModelsForPicker(fetchImpl, probe, credentialEnv(), { ...(dir !== undefined ? { configDir: dir } : {}) });
        failure = models.failure ?? (models.models.length === 0 ? { kind: "empty" } : undefined);
        count = models.models.length;
      }
      if (failure !== undefined) {
        restore();
        return failureOutcome(label, failure, false, []);
      }
      host.onProvidersChanged();
      return { ok: true, models: count };
    } catch (error) {
      restore();
      return { ok: false, error: error instanceof Error ? error.message : `${label} could not be connected` };
    }
  }

  async function connectCustom(custom: Record<string, unknown>): Promise<ConnectResult> {
    const name = typeof custom["name"] === "string" ? custom["name"].trim() : "";
    const baseUrlRaw = typeof custom["baseUrl"] === "string" ? custom["baseUrl"].trim() : "";
    const apiKey = typeof custom["apiKey"] === "string" && custom["apiKey"].length > 0 ? custom["apiKey"] : undefined;
    if (!isCustomProviderName(name)) {
      return { ok: false, error: "A provider name is letters, digits, '.', '_' or '-' (up to 64, starting with a letter or digit)." };
    }
    // The TUI wizard's rule, from one place: a stored account id or `<accountable type>-<n>`, any case.
    const accountRefusal = customProviderAccountRefusal(name, dir);
    if (accountRefusal !== undefined) return { ok: false, error: accountRefusal };
    if (RESERVED_NAMES.includes(name) || providerByName(name, dir) !== undefined) {
      return { ok: false, error: `"${name}" is already a provider; choose another name` };
    }
    const baseUrl = httpUrl(baseUrlRaw);
    if (baseUrl === undefined) return { ok: false, error: "The base URL must start with http:// or https://", retry: "base-url" };
    const secrets = [apiKey];
    try {
      saveCustomCompatProvider({ name, label: name, baseUrl, ...(apiKey !== undefined ? { apiKey } : {}), models: [], requiresApiKey: false }, dir);
      const entry = providerByName(name, dir);
      if (entry === undefined) return { ok: false, error: "keryx could not save the provider" };
      const probed = await resolveModelsForPicker(
        fetchImpl,
        { name, models: [], baseUrl },
        credentialEnv(),
        { ...(dir !== undefined ? { configDir: dir } : {}) },
      );
      if (probed.failure !== undefined || probed.models.length === 0) {
        removeCustomCompatProvider(name, dir);
        return failureOutcome(name, probed.failure, false, secrets);
      }
      // The live list becomes the provider's offline fallback, as the TUI wizard's model list does.
      saveCustomCompatProvider(
        { name, label: name, baseUrl, ...(apiKey !== undefined ? { apiKey } : {}), models: probed.models, requiresApiKey: false },
        dir,
      );
      host.onProvidersChanged();
      return { ok: true, models: probed.models.length };
    } catch (error) {
      removeCustomCompatProvider(name, dir);
      return { ok: false, error: redactSecrets(error instanceof Error ? error.message : "the provider could not be connected", secrets) };
    }
  }

  async function handleConnect(params: unknown): Promise<ConnectResult> {
    const method = KERYX_ACP_EXTENSION_METHODS.providersConnect;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const custom = obj["custom"];
    if (custom !== undefined) {
      if (typeof custom !== "object" || custom === null || Array.isArray(custom)) refuse(`${method}: custom must be an object`, { field: "custom" });
      return connectCustom(custom as Record<string, unknown>);
    }
    const providerId = requireStringField(obj, "providerId", method);
    const provider = requireProvider(method, providerId);
    const how = requireStringField(obj, "method", method);
    const baseUrl = optionalString(obj, "baseUrl", method);
    const newAccount = newAccountOf(obj, method);
    if (newAccount !== undefined) {
      if (how !== "api-key") {
        refuse(`${method}: a new account connects with method "api-key" (device-code providers use ${KERYX_ACP_EXTENSION_METHODS.providersLogin})`, { method: how });
      }
      return connectNewAccount(provider, (optionalString(obj, "apiKey", method) ?? "").trim(), baseUrl, newAccount);
    }
    if (how === "api-key") {
      const apiKey = optionalString(obj, "apiKey", method) ?? "";
      return connectApiKey(provider, apiKey.trim(), baseUrl);
    }
    if (how === "none") return connectKeyless(provider, baseUrl);
    refuse(`${method}: method must be "api-key" or "none" (device-code providers use ${KERYX_ACP_EXTENSION_METHODS.providersLogin})`, { method: how });
  }

  // ---- device login --------------------------------------------------------

  type LoginResult = { outcome: "connected" | "cancelled" | "failed"; error?: string; providerId?: string };

  /**
   * One device login under account id `providerId`, answered as the request's reply. `requestId`
   * (the client's tag for this login) is echoed in the challenge and lets `login_cancel` name the
   * login before its challenge arrives.
   */
  async function runLogin(providerId: string, requestId: string | undefined): Promise<LoginResult> {
    // One login per account id at a time; two accounts of one type may log in side by side. A
    // cancelled login no longer counts while it unwinds, so a retry right after a cancel is accepted.
    if ([...logins.values()].some((run) => run.providerId === providerId && !run.controller.signal.aborted)) {
      return { outcome: "failed", error: "A login for this provider is already in progress." };
    }
    const accountOf = furtherAccount(providerId) ? typeOf(providerId) : undefined;
    const loginId = newId();
    const controller = new AbortController();
    logins.set(loginId, { providerId, ...(requestId !== undefined ? { requestId } : {}), controller });
    try {
      const result = await loginDeviceCode({
        provider: providerId,
        fetch: host.oauthFetch ?? ((input, init) => globalThis.fetch(input, init)),
        signal: controller.signal,
        ...(host.sleep !== undefined ? { sleep: host.sleep } : {}),
        ...(dir !== undefined ? { dir } : {}),
        onChallenge: (challenge) => {
          // A login cancelled while its vendor answered shows no code: nobody waits for it.
          if (controller.signal.aborted) return;
          host.notify(KERYX_ACP_EXTENSION_METHODS.providersLoginChallenge, {
            loginId,
            providerId,
            ...(accountOf !== undefined ? { accountOf } : {}),
            ...(requestId !== undefined ? { requestId } : {}),
            userCode: challenge.userCode,
            verificationUri: challenge.verificationUri,
            ...(challenge.verificationUriComplete !== undefined ? { verificationUriComplete: challenge.verificationUriComplete } : {}),
            instructions: challenge.instructions,
          });
        },
      });
      if (controller.signal.aborted) return { outcome: "cancelled" };
      if (!result.ok) return { outcome: "failed", error: result.error };
      applyOAuthAccessToEnv(dir);
      host.onProvidersChanged();
      return { outcome: "connected" };
    } catch (error) {
      if (controller.signal.aborted) return { outcome: "cancelled" };
      return { outcome: "failed", error: errorMessage(error, "device authorization failed") };
    } finally {
      logins.delete(loginId);
    }
  }

  /**
   * `newAccount` login: create an account of type `type`, run the device login under its id, and
   * remove it again unless the login connected (`withNewProviderAccount`), so a failed or cancelled
   * login leaves nothing. The reply names the account.
   */
  async function loginNewAccount(type: string, request: NewAccountRequest, requestId: string | undefined): Promise<LoginResult> {
    if (isAccountableType(type) && !catalogMethods(type, dir).includes("device-code")) {
      return { outcome: "failed", error: catalogRefusal(type, dir) ?? `${type} has no device login` };
    }
    const run = await withNewProviderAccount<LoginResult>(
      type,
      request.name !== undefined ? { name: request.name } : {},
      async (id) => {
        unfinishedAccounts.add(id);
        try {
          const result = await runLogin(id, requestId);
          return { ok: result.outcome === "connected", value: result };
        } finally {
          unfinishedAccounts.delete(id);
        }
      },
      dir,
    );
    switch (run.kind) {
      case "refused":
        return { outcome: "failed", error: run.reason };
      case "kept":
        return { ...run.value, providerId: run.id };
      case "removed": {
        const left = leftoverSentence(run.id, run.leftover);
        return { ...run.value, ...(left.length > 0 ? { error: `${run.value.error ?? "The account was not added."}${left}` } : {}), providerId: run.id };
      }
      case "threw":
        return { outcome: "failed", error: `${errorMessage(run.error, "device authorization failed")}${leftoverSentence(run.id, run.leftover)}`, providerId: run.id };
    }
  }

  async function handleLogin(params: unknown): Promise<LoginResult> {
    const method = KERYX_ACP_EXTENSION_METHODS.providersLogin;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const requested = requireStringField(obj, "providerId", method);
    requireProvider(method, requested);
    const requestId = optionalString(obj, "requestId", method);
    const newAccount = newAccountOf(obj, method);
    return newAccount === undefined ? runLogin(requested, requestId) : loginNewAccount(requested, newAccount, requestId);
  }

  // ---- rename --------------------------------------------------------------

  async function handleRename(params: unknown): Promise<{ ok: boolean; error?: string }> {
    const method = KERYX_ACP_EXTENSION_METHODS.providersRename;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const providerId = requireStringField(obj, "providerId", method);
    const name = requireStringField(obj, "name", method);
    requireProvider(method, providerId);
    try {
      renameProviderAccount(providerId, name, dir);
    } catch (error) {
      // A refused name or a provider that is not an account: the message is shown as worded.
      if (error instanceof ProviderAccountError) return { ok: false, error: error.message };
      throw error;
    }
    host.onProvidersChanged();
    return { ok: true };
  }

  async function handleLoginCancel(params: unknown): Promise<Record<string, never>> {
    const method = KERYX_ACP_EXTENSION_METHODS.providersLoginCancel;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    // `loginId` from the challenge, or the `requestId` the login was sent with: a client that leaves a
    // login before its challenge arrives knows only the latter (LOG-R2-W6-F-001).
    const loginId = optionalString(obj, "loginId", method);
    const requestId = optionalString(obj, "requestId", method);
    if (loginId === undefined && requestId === undefined) refuse(`${method}: loginId or requestId is required`, { field: "loginId" });
    // An unknown id is a login that already ended: cancelling it is a no-op, not an error.
    if (loginId !== undefined) logins.get(loginId)?.controller.abort();
    if (requestId !== undefined) {
      for (const run of logins.values()) if (run.requestId === requestId) run.controller.abort();
    }
    return {};
  }

  // ---- search providers ----------------------------------------------------

  const SEARCH_REASONS: Readonly<Record<string, string>> = {
    "missing-credential": "This search provider needs an API key.",
    "invalid-credential": "The search provider rejected the API key.",
    "transport-failed": "The search provider could not be reached.",
    "incompatible-response": "The search provider answered something keryx does not understand.",
    "rate-limited": "The search provider is rate limiting this key; try again later.",
    "insufficient-balance": "The search provider accepted the key but the account has no balance.",
    "not-configurable": "keryx does not know this search provider.",
    "not-configured": "This search provider is not configured yet; connect it first.",
    "not-connected": "This search provider is not connected; connect it first.",
  };
  const searchReason = (reason: string): string => SEARCH_REASONS[reason] ?? "The search provider could not be used.";

  async function handleSearchList(params: unknown): Promise<{ providers: SearchProviderRow[] }> {
    host.requireInitialized(KERYX_ACP_EXTENSION_METHODS.searchProvidersList);
    void params;
    const controller = host.searchController();
    const selectable = new Set<string>(controller.selectable().map((descriptor) => descriptor.id));
    const active = controller.active()?.id;
    return {
      providers: controller.configurable().map((descriptor) => ({
        id: descriptor.id,
        label: descriptor.displayName,
        connected: selectable.has(descriptor.id),
        selected: active === descriptor.id,
        needsKey: descriptor.credentialSchema.required,
      })),
    };
  }

  async function handleSearchConnect(params: unknown): Promise<{ ok: boolean; error?: string }> {
    const method = KERYX_ACP_EXTENSION_METHODS.searchProvidersConnect;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const providerId = requireStringField(obj, "providerId", method);
    const apiKey = optionalString(obj, "apiKey", method);
    const controller = host.searchController();
    const descriptor = controller.configurable().find((entry) => entry.id === providerId);
    if (descriptor === undefined) refuse(`${method}: keryx does not know a search provider "${providerId}"`, { providerId });
    const secret = apiKey !== undefined && apiKey.trim().length > 0 ? apiKey.trim() : undefined;
    if (descriptor.credentialSchema.required && secret === undefined) {
      return { ok: false, error: searchReason("missing-credential") };
    }
    const fieldsRaw = obj["fields"];
    const fields: Record<string, string> = {};
    if (typeof fieldsRaw === "object" && fieldsRaw !== null && !Array.isArray(fieldsRaw)) {
      for (const [key, value] of Object.entries(fieldsRaw)) if (typeof value === "string") fields[key] = value;
    }
    try {
      // `/search-provider` makes a connect the active provider; here Select is its own request.
      const result = await controller.connect(descriptor.id, fields, secret, { activate: false });
      return result.ok ? { ok: true } : { ok: false, error: searchReason(result.reason) };
    } catch (error) {
      return { ok: false, error: redactSecrets(error instanceof Error ? error.message : "the search provider could not be connected", [secret]) };
    }
  }

  async function handleSearchSelect(params: unknown): Promise<{ ok: boolean; error?: string }> {
    const method = KERYX_ACP_EXTENSION_METHODS.searchProvidersSelect;
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const providerId = requireStringField(obj, "providerId", method);
    const controller = host.searchController();
    if (!controller.configurable().some((entry) => entry.id === providerId)) {
      refuse(`${method}: keryx does not know a search provider "${providerId}"`, { providerId });
    }
    const result = await controller.select(providerId as Parameters<SearchProviderController["select"]>[0]);
    return result.ok ? { ok: true } : { ok: false, error: searchReason(result.reason) };
  }

  return {
    requests: {
      [KERYX_ACP_EXTENSION_METHODS.providersList]: handleList,
      [KERYX_ACP_EXTENSION_METHODS.providersTest]: handleTest,
      [KERYX_ACP_EXTENSION_METHODS.providersDisconnect]: handleDisconnect,
      [KERYX_ACP_EXTENSION_METHODS.providersConnect]: handleConnect,
      [KERYX_ACP_EXTENSION_METHODS.providersRename]: handleRename,
      [KERYX_ACP_EXTENSION_METHODS.providersLogin]: handleLogin,
      [KERYX_ACP_EXTENSION_METHODS.providersLoginCancel]: handleLoginCancel,
      [KERYX_ACP_EXTENSION_METHODS.searchProvidersList]: handleSearchList,
      [KERYX_ACP_EXTENSION_METHODS.searchProvidersConnect]: handleSearchConnect,
      [KERYX_ACP_EXTENSION_METHODS.searchProvidersSelect]: handleSearchSelect,
    },
    close: () => {
      for (const run of logins.values()) run.controller.abort();
      // The aborted login removes its account when it unwinds, which a process that exits right
      // after this call may never reach: do it now. A second removal of the same id is a no-op.
      for (const id of unfinishedAccounts) {
        try {
          removeProviderAccount(id, dir);
        } catch {
          // The unwinding login reports a removal that failed; nobody is left to tell here.
        }
      }
    },
  };
}
