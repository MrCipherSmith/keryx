// Several accounts of one provider type (flow 542).
//
// An account IS a provider id. The first account of a type keeps the type id
// (`deepseek`, `openai-codex`) and needs no record; every further account gets
// an id `<type>-<n>` and a record in `auth.json` (`ShellConfig.providerAccounts`)
// naming its type. The mapping is stored, never derived from the id: a custom
// provider named `foo-2` is legal and is not an account.
//
// A non-first account's API key lives only in its record — never in `apiKeys`,
// never in `process.env` — and reaches a provider through `accountCredentialEnv`,
// which hands the account's own credential to that one construction and deletes
// the type's env key when the account has none, so it can never fall back to the
// first account's key. Every write goes through `updateShellConfig`
// (read-modify-write at write time), like `saveOAuthGrant`.
import { OPENAI_COMPAT_PROVIDERS } from "../commands/providers";
import { loadOAuthGrant } from "./oauth/grants";
import { loadCustomCompatProviders } from "./provider-config";
import { loadShellConfig, shellConfigPath, updateShellConfig, type ProviderAccountRecord } from "./shell-config";

/** A refused or failed account operation; `message` is shown to the operator as is. */
export class ProviderAccountError extends Error {
  override name = "ProviderAccountError";
}

/** A stored account as listing surfaces see it: never carries the key. */
export interface ProviderAccountSummary {
  id: string;
  type: string;
  name: string;
  createdAt: string;
}

/** Outcome of {@link validateAccountName}: the trimmed name, or why it is refused. */
export type AccountNameCheck = { ok: true; name: string } | { ok: false; reason: string };

export const MAX_ACCOUNT_NAME_LENGTH = 64;

/**
 * Env keys of the native (non-registry) types, primary first. Gemini also reads
 * `GOOGLE_API_KEY` when `GEMINI_API_KEY` is empty (`makeProvider`), so both are
 * listed: an account must not inherit the first account's key through the
 * fallback. `openai-codex` signs in with a device-code grant and reads no env key.
 */
const NATIVE_ENV_KEYS: Readonly<Record<string, readonly string[]>> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  "openai-codex": [],
};

/** Types whose account credential may be an OAuth access token copied onto the env key. */
const OAUTH_ACCESS_TYPES: ReadonlySet<string> = new Set(["grok", "github-copilot"]);

/** Built-in providers that have no credential to tell two accounts apart. */
const KEYLESS_BUILTINS: readonly string[] = ["ollama", "fake"];

function accountableTypes(): ReadonlySet<string> {
  const keyed = OPENAI_COMPAT_PROVIDERS.filter((p) => p.envKey !== undefined).map((p) => p.name);
  return new Set([...keyed, ...Object.keys(NATIVE_ENV_KEYS)]);
}

/** Every provider name an account id must never take: built-ins and custom providers. */
function reservedProviderNames(dir?: string): ReadonlySet<string> {
  return new Set([
    ...OPENAI_COMPAT_PROVIDERS.map((p) => p.name),
    ...Object.keys(NATIVE_ENV_KEYS),
    ...KEYLESS_BUILTINS,
    ...loadCustomCompatProviders(dir).map((p) => p.name),
  ]);
}

function envKeysForType(type: string): readonly string[] {
  const registered = OPENAI_COMPAT_PROVIDERS.find((p) => p.name === type)?.envKey;
  return registered !== undefined ? [registered] : (NATIVE_ENV_KEYS[type] ?? []);
}

function storedAccounts(dir?: string): Record<string, ProviderAccountRecord> {
  return loadShellConfig(dir).providerAccounts ?? {};
}

/** 1 for the first account (`id === type`), `n` for `<type>-<n>`, otherwise last. */
function accountIndex(id: string, type: string): number {
  if (id === type) return 1;
  const suffix = id.startsWith(`${type}-`) ? id.slice(type.length + 1) : "";
  return /^[1-9][0-9]*$/.test(suffix) ? Number(suffix) : Number.POSITIVE_INFINITY;
}

function compareAccounts(a: { id: string; type: string }, b: { id: string; type: string }): number {
  if (a.type !== b.type) return a.type < b.type ? -1 : 1;
  const byIndex = accountIndex(a.id, a.type) - accountIndex(b.id, b.type);
  if (byIndex !== 0 && !Number.isNaN(byIndex)) return byIndex;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Smallest `<type>-<n>`, `n >= 2`, that is not an account id, a reserved
 * provider name, nor another account's name (a name equal to an id would make
 * two accounts read alike).
 */
function allocateAccountId(
  type: string,
  accounts: Readonly<Record<string, ProviderAccountRecord>>,
  reserved: ReadonlySet<string>,
): string {
  const names = new Set(Object.values(accounts).map((record) => record.name.toLowerCase()));
  for (let n = 2; ; n += 1) {
    const candidate = `${type}-${n}`;
    if (accounts[candidate] === undefined && !reserved.has(candidate) && !names.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
}

function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

/** Pure form of {@link validateAccountName} over an already loaded account map. */
function checkAccountName(
  name: string,
  accounts: Readonly<Record<string, ProviderAccountRecord>>,
  exceptId: string | undefined,
): AccountNameCheck {
  const trimmed = name.trim();
  if (trimmed.length === 0) return { ok: false, reason: "account name is empty" };
  if ([...trimmed].length > MAX_ACCOUNT_NAME_LENGTH) {
    return { ok: false, reason: `account name is longer than ${MAX_ACCOUNT_NAME_LENGTH} characters` };
  }
  if (hasControlCharacter(trimmed)) return { ok: false, reason: "account name contains a control character" };
  const lower = trimmed.toLowerCase();
  for (const [id, record] of Object.entries(accounts)) {
    if (id !== exceptId && record.name.toLowerCase() === lower) {
      return { ok: false, reason: `account name "${trimmed}" is already used by ${id}` };
    }
  }
  // Every account id: stored ones, the first account of each stored type, and
  // the first account of every type that could have one.
  const ids = new Set([...Object.keys(accounts), ...Object.values(accounts).map((r) => r.type), ...accountableTypes()]);
  for (const id of ids) {
    if (id !== exceptId && id.toLowerCase() === lower) {
      return { ok: false, reason: `account name "${trimmed}" is the id of another account (${id})` };
    }
  }
  return { ok: true, name: trimmed };
}

/** The provider type of `id`: its record's type, else `id` itself. */
export function providerTypeOf(id: string, dir?: string): string {
  return storedAccounts(dir)[id]?.type ?? id;
}

/** The display name of `id`: its record's name, else `id` itself. */
export function providerAccountName(id: string, dir?: string): string {
  return storedAccounts(dir)[id]?.name ?? id;
}

/** Every stored account, without its key, sorted by type then index. */
export function listProviderAccounts(dir?: string): ProviderAccountSummary[] {
  return Object.entries(storedAccounts(dir))
    .map(([id, record]) => ({ id, type: record.type, name: record.name, createdAt: record.createdAt }))
    .sort(compareAccounts);
}

/** The account ids of `type`: the type id first, then its stored accounts by index. */
export function accountsOfType(type: string, dir?: string): string[] {
  const further = Object.entries(storedAccounts(dir))
    .filter(([id, record]) => record.type === type && id !== type)
    .map(([id]) => ({ id, type }))
    .sort(compareAccounts)
    .map((account) => account.id);
  return [type, ...further];
}

/** The id the next account of `type` would get. */
export function nextAccountId(type: string, dir?: string): string {
  return allocateAccountId(type, storedAccounts(dir), reservedProviderNames(dir));
}

/**
 * Whether `type` may have more than one account: a built-in with an API key or
 * a device-code login (the keyed OpenAI-compatible registry entries,
 * `anthropic`, `openai`, `gemini`, `openai-codex`). False for `ollama`, `fake`,
 * a keyless local runner (`rapid-mlx`), an account id and every custom provider
 * from `llm-providers.json`. `_dir` is accepted for call-site symmetry only: a
 * custom provider can never shadow a built-in (`customCompatProviders` drops
 * it), so the built-in list alone decides.
 */
export function isAccountableType(type: string, _dir?: string): boolean {
  return accountableTypes().has(type);
}

/**
 * Validate a display name: trimmed, 1–64 characters, no control characters,
 * unique among account names case-insensitively, and not another account's
 * id. `exceptId` is the account being named, whose own name and id stay free.
 */
export function validateAccountName(name: string, dir?: string, exceptId?: string): AccountNameCheck {
  return checkAccountName(name, storedAccounts(dir), exceptId);
}

function failedWrite(action: string, dir?: string): ProviderAccountError {
  return new ProviderAccountError(`could not ${action}: ${shellConfigPath(dir)} kept changing or could not be written`);
}

/**
 * Add a further account of `type` and return its id. The name defaults to the
 * id; a given name is validated. Refuses a type that cannot have accounts.
 * Throws {@link ProviderAccountError}; nothing is saved on a refusal.
 */
export function addProviderAccount(type: string, options: { name?: string; apiKey?: string }, dir?: string): string {
  if (!isAccountableType(type)) {
    throw new ProviderAccountError(
      `${type} cannot have more than one account: only built-in providers signed in with an API key or a device-code login can`,
    );
  }
  const reserved = reservedProviderNames(dir);
  const apiKey = options.apiKey !== undefined && options.apiKey.length > 0 ? options.apiKey : undefined;
  let added: string | undefined;
  let refusal: string | undefined;
  // `mutate` may run more than once; each run decides from the file as it is then.
  const outcome = updateShellConfig((current) => {
    const accounts = current.providerAccounts ?? {};
    const id = allocateAccountId(type, accounts, reserved);
    const check = checkAccountName(options.name ?? id, accounts, id);
    if (!check.ok) {
      refusal = check.reason;
      added = undefined;
      return undefined;
    }
    refusal = undefined;
    added = id;
    const record: ProviderAccountRecord = {
      type,
      name: check.name,
      ...(apiKey !== undefined ? { apiKey } : {}),
      createdAt: new Date().toISOString(),
    };
    return { ...current, providerAccounts: { ...accounts, [id]: record } };
  }, dir);
  if (refusal !== undefined) throw new ProviderAccountError(refusal);
  if (outcome === "failed" || added === undefined) throw failedWrite(`save the new ${type} account`, dir);
  return added;
}

/**
 * Rename account `id`. Works for the first account of a type too: it gets a
 * record with `type === id`. Throws {@link ProviderAccountError} when `id` is
 * not an account or the name is refused.
 */
export function renameProviderAccount(id: string, name: string, dir?: string): void {
  let refusal: string | undefined;
  const outcome = updateShellConfig((current) => {
    const accounts = current.providerAccounts ?? {};
    const existing = accounts[id];
    if (existing === undefined && !isAccountableType(id)) {
      refusal = `${id} is not a provider account`;
      return undefined;
    }
    const check = checkAccountName(name, accounts, id);
    if (!check.ok) {
      refusal = check.reason;
      return undefined;
    }
    refusal = undefined;
    if (existing?.name === check.name) return undefined;
    const record: ProviderAccountRecord =
      existing !== undefined ? { ...existing, name: check.name } : { type: id, name: check.name, createdAt: new Date().toISOString() };
    return { ...current, providerAccounts: { ...accounts, [id]: record } };
  }, dir);
  if (refusal !== undefined) throw new ProviderAccountError(refusal);
  if (outcome === "failed") throw failedWrite(`rename ${id}`, dir);
}

/**
 * Replace the API key of further account `id` on its own record — never in
 * `apiKeys`, never in the env. Its id, name, type and endpoint stay. Throws
 * {@link ProviderAccountError} for an empty key, an id that is not an account
 * and the first account of a type (whose key is the provider's own), saving
 * nothing; the caller checks the key live before calling this.
 */
export function setProviderAccountKey(id: string, apiKey: string, dir?: string): void {
  if (apiKey.length === 0) throw new ProviderAccountError(`the new API key of ${id} is empty`);
  let refusal: string | undefined;
  const outcome = updateShellConfig((current) => {
    const record = current.providerAccounts?.[id];
    if (record === undefined) {
      refusal = `${id} is not a provider account`;
      return undefined;
    }
    if (record.type === id) {
      refusal = `${id} is the first account of its type: its key is the provider's own, not an account's`;
      return undefined;
    }
    refusal = undefined;
    if (record.apiKey === apiKey) return undefined;
    return { ...current, providerAccounts: { ...current.providerAccounts, [id]: { ...record, apiKey } } };
  }, dir);
  if (refusal !== undefined) throw new ProviderAccountError(refusal);
  if (outcome === "failed") throw failedWrite(`save the new key of ${id}`, dir);
}

/**
 * Remove account `id`: its record, and for a non-first account also
 * `oauthGrants[id]` and `baseUrls[id]` — that id only. For the first account
 * only the name record goes; the type's credentials are removed by the
 * existing disconnect path. A no-op for an id with no record. Throws
 * {@link ProviderAccountError} when the write fails.
 */
export function removeProviderAccount(id: string, dir?: string): void {
  const outcome = updateShellConfig((current) => {
    const record = current.providerAccounts?.[id];
    if (record === undefined) return undefined;
    const { [id]: _account, ...accounts } = current.providerAccounts ?? {};
    if (record.type === id) return { ...current, providerAccounts: accounts };
    const { [id]: _grant, ...oauthGrants } = current.oauthGrants ?? {};
    const { [id]: _baseUrl, ...baseUrls } = current.baseUrls ?? {};
    return {
      ...current,
      providerAccounts: accounts,
      ...(current.oauthGrants !== undefined ? { oauthGrants } : {}),
      ...(current.baseUrls !== undefined ? { baseUrls } : {}),
    };
  }, dir);
  if (outcome === "failed") throw failedWrite(`remove ${id}`, dir);
}

/** The credential a non-first account carries: its own key, else (grok, copilot) its OAuth access token. */
function accountCredential(id: string, record: ProviderAccountRecord, dir?: string): string | undefined {
  if (record.apiKey !== undefined && record.apiKey.length > 0) return record.apiKey;
  if (!OAUTH_ACCESS_TYPES.has(record.type)) return undefined;
  return loadOAuthGrant(id, dir)?.access;
}

/**
 * The env a provider for account `id` is built from. For a non-first account:
 * a copy of `env` whose type env key is the account's own credential, or is
 * DELETED when the account has none (with any fallback key, e.g. gemini's
 * `GOOGLE_API_KEY`), so it never falls back to the first account's key. For the
 * first account, or an id that is not an account, a copy of `env` unchanged.
 * Never writes `process.env`.
 */
export function accountCredentialEnv(
  id: string,
  env: Readonly<Record<string, string | undefined>>,
  dir?: string,
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = { ...env };
  const record = storedAccounts(dir)[id];
  if (record === undefined || record.type === id) return out;
  const [primary, ...fallbacks] = envKeysForType(record.type);
  if (primary === undefined) return out;
  for (const key of fallbacks) delete out[key];
  const credential = accountCredential(id, record, dir);
  if (credential === undefined) delete out[primary];
  else out[primary] = credential;
  return out;
}
