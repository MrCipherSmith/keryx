// Accounts in provider rows: one presentation for the CLI, ACP and auth
// commands (review finding ARC-W2-F-007; moved out of the account store by
// ARC-R5-W7-F-002). Read-only: it reads the record lookups from the leaf
// `./provider-account-records` and never writes `auth.json`.
import { providerAccountName, providerTypeOf } from "./provider-account-records";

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
