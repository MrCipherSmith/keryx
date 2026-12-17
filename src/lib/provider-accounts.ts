// Several accounts of one provider type (flow 542).
//
// An account IS a provider id. The first account of a type keeps the type id
// (`deepseek`, `openai-codex`) and needs no record; every further account gets
// an id `<type>-<n>` and a record in `auth.json` (`ShellConfig.providerAccounts`)
// naming its type. The mapping is stored, never derived from the id: a custom
// provider named `foo-2` is legal and is not an account. An id is never issued
// twice: `ShellConfig.providerAccountCounters` keeps the highest `n` per type.
//
// A non-first account's API key lives only in its record — never in `apiKeys`,
// never in `process.env` — and reaches a provider through `accountCredentialEnv`,
// which hands the account's own credential to that one construction and deletes
// the type's env key when the account has none, so it can never fall back to the
// first account's key. Every write goes through `updateShellConfig`
// (read-modify-write at write time), like `saveOAuthGrant`.
//
// Layering: this module reads the built-in registry from `./provider-registry`
// and the read-only record lookups from `./provider-account-records` (a leaf the
// grant store and the auth catalogue can import without a cycle). It never
// imports `src/commands/` (review finding ARC-W1-F-005). Every record lookup is
// by own property, so `constructor` or `__proto__` is never an account.
import { loadOAuthGrant, oauthEnvKeyFor } from "./oauth/grants";
import { isFurtherAccount, isFurtherRecord, ownAccountRecord, providerAccountName, providerTypeOf } from "./provider-account-records";
import { loadCustomCompatProviders } from "./provider-config";
import { OPENAI_COMPAT_PROVIDERS } from "./provider-registry";
import {
  loadShellConfig,
  shellConfigPath,
  updateShellConfig,
  type ProviderAccountRecord,
  type ShellConfig,
} from "./shell-config";
import { OPENAI_CODEX_TYPE as CODEX_TYPE } from "./codex-type";

export { isFurtherAccount, providerAccountName, providerTypeOf };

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
 * Read through {@link providerEnvKeys}; never copy this table.
 */
const NATIVE_ENV_KEYS: Readonly<Record<string, readonly string[]>> = {
  anthropic: ["ANTHROPIC_API_KEY"],
  openai: ["OPENAI_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  [CODEX_TYPE]: [],
};

/** Built-in providers that have no credential to tell two accounts apart. */
const KEYLESS_BUILTINS: readonly string[] = ["ollama", "fake"];


function accountableTypes(): ReadonlySet<string> {
  const keyed = OPENAI_COMPAT_PROVIDERS.filter((p) => p.envKey !== undefined).map((p) => p.name);
  return new Set([...keyed, ...Object.keys(NATIVE_ENV_KEYS)]);
}

/**
 * Every provider name an account id must never take: built-ins (registry,
 * native and keyless) and custom providers. Exported so the reservation can be
 * tested against the registry it is built from (review finding LOG-R2-W9-F-001).
 */
export function reservedProviderNames(dir?: string): ReadonlySet<string> {
  return new Set([
    ...OPENAI_COMPAT_PROVIDERS.map((p) => p.name),
    ...Object.keys(NATIVE_ENV_KEYS),
    ...KEYLESS_BUILTINS,
    ...loadCustomCompatProviders(dir).map((p) => p.name),
  ]);
}

/**
 * The env keys provider type `type` reads its credential from, primary first,
 * fallbacks after (gemini: `GEMINI_API_KEY`, then `GOOGLE_API_KEY`): the
 * registry entry's `envKey` for a registry type, else the native table. Empty
 * for a type that reads none (`openai-codex`, `ollama`, an unknown type). The
 * one answer to "which env keys hold this type's credential" (review finding
 * ARC-W4-F-014): a further account's credential replaces the primary and every
 * fallback is deleted.
 */
export function providerEnvKeys(type: string): readonly string[] {
  const registered = OPENAI_COMPAT_PROVIDERS.find((p) => p.name === type)?.envKey;
  if (registered !== undefined) return [registered];
  return Object.hasOwn(NATIVE_ENV_KEYS, type) ? (NATIVE_ENV_KEYS[type] ?? []) : [];
}

function storedAccounts(dir?: string): Readonly<Record<string, ProviderAccountRecord>> {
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
 * The highest index `n` ever issued to an account of `type`: the stored counter
 * (`providerAccountCounters[type]`), or 0 when it is absent or not a positive
 * safe integer (a hand edit). Own property only.
 */
function issuedCounter(config: ShellConfig, type: string): number {
  const counters = config.providerAccountCounters;
  if (counters === null || typeof counters !== "object" || !Object.hasOwn(counters, type)) return 0;
  const value: unknown = counters[type];
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value < Number.MAX_SAFE_INTEGER ? value : 0;
}

/**
 * The id the next account of `type` gets: the first `<type>-<n>` above every
 * index already issued — `counter` (the highest `n` ever handed out, see
 * `ShellConfig.providerAccountCounters`) and every stored account of the type,
 * so a config written before the counter existed starts from its highest `n` —
 * that is not a reserved provider name nor another account's name (a name equal
 * to an id would make two accounts read alike). Never below `<type>-2`. An id is
 * never handed out twice (operator decision, review finding LOG-W1-F-002): a
 * removed account's routing pins, tiers, pools, selection and model profiles
 * stay with its id and are never inherited by a new account. Exported as the
 * seam the reservation is tested through.
 */
export function allocateAccountId(
  type: string,
  accounts: Readonly<Record<string, ProviderAccountRecord>>,
  reserved: ReadonlySet<string>,
  counter: number,
): string {
  let highest = counter;
  for (const [id, record] of Object.entries(accounts)) {
    // An index past the safe-integer range (a hand edit) is not counted: `n + 1` would no longer move.
    const index = record.type === type ? accountIndex(id, type) : Number.POSITIVE_INFINITY;
    if (Number.isSafeInteger(index) && index < Number.MAX_SAFE_INTEGER && index > highest) highest = index;
  }
  const names = new Set(Object.values(accounts).map((record) => nameKey(record.name)));
  for (let n = Math.max(2, highest + 1); ; n += 1) {
    const candidate = `${type}-${n}`;
    if (ownAccountRecord(accounts, candidate) === undefined && !reserved.has(candidate) && !names.has(nameKey(candidate))) {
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

/**
 * Unicode format characters (`\p{Cf}`): zero-width spaces and joiners, bidi
 * embeddings, overrides and isolates, the BOM. They render as nothing or
 * reorder what is around them, so "Work" and "Work" + U+200B would read alike
 * (review follow-up SEC-W1-F-002). A ZWJ emoji sequence is refused with them.
 */
const FORMAT_CHARACTER = /\p{Cf}/u;

/** U+2028 and U+2029 are neither control nor format characters, yet end a line in many renderers (LOG-R4-W10-F-001). */
const LINE_SEPARATOR = /[\p{Zl}\p{Zp}]/u;

/**
 * The form a name is stored and compared in: NFC, so "é" and "e" + U+0301, which
 * render alike, are one name (LOG-R4-W10-F-002); the comparison is case-insensitive.
 */
const nameKey = (name: string): string => name.normalize("NFC").toLowerCase();

/** Pure form of {@link validateAccountName} over an already loaded account map. */
function checkAccountName(
  name: string,
  accounts: Readonly<Record<string, ProviderAccountRecord>>,
  exceptId: string | undefined,
): AccountNameCheck {
  const trimmed = name.trim().normalize("NFC");
  if (trimmed.length === 0) return { ok: false, reason: "account name is empty" };
  if ([...trimmed].length > MAX_ACCOUNT_NAME_LENGTH) {
    return { ok: false, reason: `account name is longer than ${MAX_ACCOUNT_NAME_LENGTH} characters` };
  }
  if (hasControlCharacter(trimmed)) return { ok: false, reason: "account name contains a control character" };
  if (FORMAT_CHARACTER.test(trimmed)) return { ok: false, reason: "account name contains an invisible formatting character" };
  if (LINE_SEPARATOR.test(trimmed)) return { ok: false, reason: "account name contains a line or paragraph separator" };
  const lower = nameKey(trimmed);
  for (const [id, record] of Object.entries(accounts)) {
    if (id !== exceptId && nameKey(record.name) === lower) {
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

/** Every stored account, without its key, sorted by type then index. */
export function listProviderAccounts(dir?: string): ProviderAccountSummary[] {
  return Object.entries(storedAccounts(dir))
    .map(([id, record]) => ({ id, type: record.type, name: record.name, createdAt: record.createdAt }))
    .sort(compareAccounts);
}

/**
 * Every further account ({@link isFurtherAccount}), without its key, sorted by
 * type then index: {@link listProviderAccounts} without the record of a renamed
 * first account, which every surface already lists as its type's own row.
 */
export function listFurtherAccounts(dir?: string): ProviderAccountSummary[] {
  return listProviderAccounts(dir).filter((account) => account.id !== account.type);
}

/** The account ids of `type`: the type id first, then its stored accounts by index. */
export function accountsOfType(type: string, dir?: string): string[] {
  const further = listFurtherAccounts(dir)
    .filter((account) => account.type === type)
    .map((account) => account.id);
  return [type, ...further];
}

/** The id the next account of `type` would get (see {@link allocateAccountId}). */
export function nextAccountId(type: string, dir?: string): string {
  const config = loadShellConfig(dir);
  return allocateAccountId(type, config.providerAccounts ?? {}, reservedProviderNames(dir), issuedCounter(config, type));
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
 * Validate a display name: trimmed, 1–64 characters, no control or Unicode
 * format characters, unique among account names case-insensitively, and not
 * another account's id. `exceptId` is the account being named, whose own name
 * and id stay free.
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
 * The id is never one issued before ({@link allocateAccountId}); the type's
 * counter is advanced in the same write. Anything already stored under the new
 * id outside the account map — an endpoint, a grant or model params left by a
 * hand edit ({@link withoutIdEntries}) — is dropped in that write too, so a new
 * account never adopts it (review follow-up SEC-W2-F-002). Throws
 * {@link ProviderAccountError}; nothing is saved on a refusal, and the counter
 * does not move.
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
    const id = allocateAccountId(type, accounts, reserved, issuedCounter(current, type));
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
    const counters = current.providerAccountCounters;
    const keptCounters = counters !== null && typeof counters === "object" && !Array.isArray(counters) ? counters : {};
    return {
      ...withoutIdEntries(current, id),
      providerAccounts: { ...accounts, [id]: record },
      providerAccountCounters: { ...keptCounters, [type]: accountIndex(id, type) },
    };
  }, dir);
  if (refusal !== undefined) throw new ProviderAccountError(refusal);
  if (outcome === "failed" || added === undefined) throw failedWrite(`save the new ${type} account`, dir);
  return added;
}

/**
 * `config` without what auth.json holds under further account `id` outside the
 * account map: `oauthGrants[id]`, `baseUrls[id]` and `modelParams[id]` — that id
 * only; a map with no own entry for it is kept as is. The one statement of what
 * an account id owns there (review finding ARC-R2-W6-F-001): an add drops it so
 * a new id adopts nothing, a removal drops it so nothing is left behind.
 */
function withoutIdEntries(config: ShellConfig, id: string): ShellConfig {
  let out = config;
  if (config.oauthGrants !== undefined && Object.hasOwn(config.oauthGrants, id)) {
    const { [id]: _grant, ...oauthGrants } = config.oauthGrants;
    out = { ...out, oauthGrants };
  }
  if (config.baseUrls !== undefined && Object.hasOwn(config.baseUrls, id)) {
    const { [id]: _baseUrl, ...baseUrls } = config.baseUrls;
    out = { ...out, baseUrls };
  }
  if (config.modelParams !== undefined && Object.hasOwn(config.modelParams, id)) {
    const { [id]: _params, ...modelParams } = config.modelParams;
    out = { ...out, modelParams };
  }
  return out;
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
    const existing = ownAccountRecord(accounts, id);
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
    const record = ownAccountRecord(current.providerAccounts, id);
    if (record === undefined) {
      refusal = `${id} is not a provider account`;
      return undefined;
    }
    if (!isFurtherRecord(record, id)) {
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
 * The API key further account `id` carries in its own record, if any. The one
 * read of where a further account's key lives (review finding ARC-W2-F-010):
 * `undefined` for the first account of a type (its key is the provider's own,
 * in `apiKeys` or the env), for an id that is not an account and for an
 * account signed in with a grant.
 */
export function accountApiKey(id: string, dir?: string): string | undefined {
  const record = ownAccountRecord(storedAccounts(dir), id);
  if (!isFurtherRecord(record, id)) return undefined;
  return record.apiKey !== undefined && record.apiKey.length > 0 ? record.apiKey : undefined;
}

/**
 * Remove account `id`: its record, and for a non-first account also what
 * auth.json holds under its id ({@link withoutIdEntries}: grant, endpoint,
 * model params) — that id only, in one write. For the first account only the
 * name record goes; the type's credentials are removed by the existing
 * disconnect path. The type's id counter is kept, so the id is never handed out
 * again. A no-op for an id with no record. Throws {@link ProviderAccountError}
 * when the write fails.
 */
export function removeProviderAccount(id: string, dir?: string): void {
  const outcome = updateShellConfig((current) => {
    const record = ownAccountRecord(current.providerAccounts, id);
    if (record === undefined) return undefined;
    const { [id]: _account, ...accounts } = current.providerAccounts ?? {};
    if (!isFurtherRecord(record, id)) return { ...current, providerAccounts: accounts };
    return { ...withoutIdEntries(current, id), providerAccounts: accounts };
  }, dir);
  if (outcome === "failed") throw failedWrite(`remove ${id}`, dir);
}

/**
 * The credential a non-first account carries: its own key, else its OAuth
 * access token when the grant store maps its type's grant onto an env key
 * (`oauthEnvKeyFor`: grok, github-copilot). The grant store owns that list
 * (review finding ARC-W4-F-015).
 */
function accountCredential(id: string, record: ProviderAccountRecord, dir?: string): AccountCredential | undefined {
  if (record.apiKey !== undefined && record.apiKey.length > 0) return { value: record.apiKey, source: "api-key" };
  if (oauthEnvKeyFor(record.type) === undefined) return undefined;
  const access = loadOAuthGrant(id, dir)?.access;
  return access === undefined ? undefined : { value: access, source: "grant" };
}

/** A further account's credential and where it is stored: its own key, or the access token of its own grant. */
export interface AccountCredential {
  value: string;
  source: "api-key" | "grant";
}

/**
 * The credential further account `id` carries itself, with its source: what
 * {@link accountCredentialEnv} would put on the type's env key. `undefined` for
 * the first account, an id that is not an account, an account with none, and a
 * type that reads no env key.
 */
export function ownAccountCredential(id: string, dir?: string): AccountCredential | undefined {
  const record = ownAccountRecord(storedAccounts(dir), id);
  if (!isFurtherRecord(record, id) || providerEnvKeys(record.type)[0] === undefined) return undefined;
  const credential = accountCredential(id, record, dir);
  return credential !== undefined && credential.value.length > 0 ? credential : undefined;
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
  const record = ownAccountRecord(storedAccounts(dir), id);
  if (!isFurtherRecord(record, id)) return out;
  const [primary, ...fallbacks] = providerEnvKeys(record.type);
  if (primary === undefined) return out;
  for (const key of fallbacks) delete out[key];
  const credential = accountCredential(id, record, dir);
  if (credential === undefined) delete out[primary];
  else out[primary] = credential.value;
  return out;
}

/**
 * The `account` option the ChatGPT subscription helpers take: a further
 * `openai-codex` account names itself; the first account and every other type
 * pass nothing, so their calls stay as they were.
 */
export function codexAccountOption(id: string, type: string): { account?: string } {
  return type === CODEX_TYPE && id !== type ? { account: id } : {};
}

// ---------------------------------------------------------------------------
// Accounts in provider rows: one presentation for the CLI, ACP and auth
// commands (moved from src/commands/providers.ts, review finding ARC-W2-F-007).
// ---------------------------------------------------------------------------

/** An account as listing surfaces name it. Never carries the key. */
export interface ProviderAccountRef {
  id: string;
  name: string;
  type: string;
}

/**
 * `{ id, name, type }` of `id` when its row names an account: a further
 * account, or a first account renamed away from its id. `undefined` for every
 * other id, whose row stays exactly as it was before accounts existed.
 */
export function providerAccountRef(id: string, dir?: string): ProviderAccountRef | undefined {
  const type = providerTypeOf(id, dir);
  const name = providerAccountName(id, dir);
  return type === id && name === id ? undefined : { id, name, type };
}

/** A row's subject: `<id>  <name>  (<type>)`, `<id>  (<type>)` while the name is the id, or the bare id for a non-account. */
export function formatAccountRow(id: string, dir?: string): string {
  const ref = providerAccountRef(id, dir);
  if (ref === undefined) return id;
  return ref.name === ref.id ? `${ref.id}  (${ref.type})` : `${ref.id}  ${ref.name}  (${ref.type})`;
}

/** `row` with `account: { id, name, type }` added when `id` is an account; `row` itself otherwise (byte-identical JSON). */
export function withAccountRef<T extends object>(row: T, id: string, dir?: string): T | (T & { account: ProviderAccountRef }) {
  const account = providerAccountRef(id, dir);
  return account === undefined ? row : { ...row, account };
}
