// The stored account records of flow 542: which type an id is, what it is
// called, and whether it is a further account (lookups, read-only), plus
// `withoutAccountApiKey`, which returns a copy of a record with its key dropped
// (a pure edit of a config in hand, never a file write). A leaf over `auth.json`
// (`./shell-config`) and nothing else, so the modules that only need an id's
// type — the OAuth grant store, the auth catalogue, the external block list —
// can import it without loading the account layer (`./provider-accounts`, which
// imports the grant store back) or the provider registry. `./provider-accounts`
// re-exports every name here; new callers may import from either.
//
// Every lookup is by OWN property: `auth.json`'s account map is a plain object,
// so an id like `constructor` or `toString` would otherwise find an inherited
// member and read as an account (review finding SEC-W4-F-002).
import { loadShellConfig, type ProviderAccountRecord, type ShellConfig } from "./shell-config";

/** `accounts[id]` when it is an own entry of the map; never an inherited member. */
export function ownAccountRecord(
  accounts: Readonly<Record<string, ProviderAccountRecord>> | undefined,
  id: string,
): ProviderAccountRecord | undefined {
  return accounts !== undefined && Object.hasOwn(accounts, id) ? accounts[id] : undefined;
}

/** The stored record of account `id`, if any. Carries the key: callers outside the account layer read names and types only. */
export function accountRecord(id: string, dir?: string): ProviderAccountRecord | undefined {
  return ownAccountRecord(loadShellConfig(dir).providerAccounts, id);
}

/** The provider type of `id`: its record's type, else `id` itself. */
export function providerTypeOf(id: string, dir?: string): string {
  return accountRecord(id, dir)?.type ?? id;
}

/** The display name of `id`: its record's name, else `id` itself. */
export function providerAccountName(id: string, dir?: string): string {
  return accountRecord(id, dir)?.name ?? id;
}

/**
 * Whether `id` is a further account: a stored record whose type is not its id.
 * The first account of a type (`deepseek`) is not one, renamed or not, and
 * neither is any id with no record (a custom provider named `foo-2`). The one
 * statement of the rule (review finding ARC-W2-F-008).
 */
export function isFurtherAccount(id: string, dir?: string): boolean {
  return isFurtherRecord(accountRecord(id, dir), id);
}

/**
 * `config` with account `id`'s own API key dropped from its record; `config`
 * itself when `id` has no record or no key. The one place a record is edited
 * outside the account layer's own writes: a new device login makes the grant the
 * credential, so a stored key must not shadow it (`accountCredential` reads a
 * stored key first). Pure over a config in hand, for use inside a write.
 */
export function withoutAccountApiKey(config: ShellConfig, id: string): ShellConfig {
  const record = ownAccountRecord(config.providerAccounts, id);
  if (record?.apiKey === undefined) return config;
  const { apiKey: _dropped, ...rest } = record;
  return { ...config, providerAccounts: { ...config.providerAccounts, [id]: rest } };
}

/**
 * {@link isFurtherAccount} over a record already in hand (inside a config write,
 * where the record must come from the config being written): present and of a
 * type other than `id`. The single body of the rule.
 */
export function isFurtherRecord(record: ProviderAccountRecord | undefined, id: string): record is ProviderAccountRecord {
  return record !== undefined && record.type !== id;
}
