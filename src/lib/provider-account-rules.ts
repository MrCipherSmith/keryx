// Rules about provider accounts (flow 542) that more than one surface applies:
// the ACP providers API (Keryx Desktop), the TUI `/connect` dialog and the
// review worker. Each lives here once, so the surfaces cannot drift apart.
//
// The account store itself (records, ids, names, keys) is
// `./provider-accounts`; this module only composes its exports.
import { OPENAI_CODEX_TYPE } from "./codex-type";
import { loadOAuthGrant } from "./oauth/grants";
import {
  addProviderAccount,
  isAccountableType,
  listProviderAccounts,
  ownAccountCredential,
  type AccountCredential,
  ProviderAccountError,
  removeProviderAccount,
} from "./provider-accounts";

/**
 * Provider types whose API endpoint is fixed by the vendor or comes from a token
 * exchange (Copilot's `endpoints.api`): no surface lets the operator save an
 * endpoint for them, so an account's credential is only ever sent to the vendor.
 */
const ENDPOINT_LOCKED_TYPES: ReadonlySet<string> = new Set(["github-copilot", "openai", OPENAI_CODEX_TYPE]);

/** Whether provider TYPE `type` has a vendor-fixed endpoint. Callers pass an account's type, never its id. */
export function isEndpointLockedType(type: string): boolean {
  return ENDPOINT_LOCKED_TYPES.has(type);
}

/**
 * The credential further account `id` carries ITSELF: its own API key, else
 * (grok, copilot) the access token of its own grant. Never the env or the
 * saved `apiKeys` slot, which belong to the first account. `undefined` for an
 * account with none, for the first account of a type and for any other id.
 */
export function furtherAccountCredential(id: string, dir?: string): string | undefined {
  return furtherAccountCredentialSource(id, dir)?.value;
}

/**
 * {@link furtherAccountCredential} with where the value is stored, as the account
 * layer chose it (`ownAccountCredential`): the one decision, so a caller never
 * re-reads the record to learn whether it got a key or a grant's access token.
 */
export function furtherAccountCredentialSource(id: string, dir?: string): AccountCredential | undefined {
  return ownAccountCredential(id, dir);
}

/** Whether further account `id` is signed in on its own: its own key, or a grant saved under its id. */
export function furtherAccountHasCredential(id: string, dir?: string): boolean {
  return loadOAuthGrant(id, dir) !== undefined || furtherAccountCredential(id, dir) !== undefined;
}

/**
 * Why a custom provider may not be called `name` because of accounts, or
 * `undefined`: a stored account id, or `<accountable built-in type>-<n>` — an
 * id an account of that type could be given (operator decision, flow 542).
 * Case does not matter: `DeepSeek-2` is refused like `deepseek-2`.
 */
export function customProviderAccountRefusal(name: string, dir?: string): string | undefined {
  const lower = name.toLowerCase();
  const taken = listProviderAccounts(dir).find((account) => account.id.toLowerCase() === lower);
  if (taken !== undefined) return `"${name}" is the id of a ${taken.type} account`;
  const match = /^(.+)-(\d+)$/.exec(lower);
  if (match !== null && isAccountableType(match[1]!)) {
    return `"${name}" is reserved for ${match[1]} accounts — choose another name`;
  }
  return undefined;
}

/** What a new account's verification decided: keep it (`ok: true`) or remove it again. */
export type NewAccountVerdict<T> = { ok: boolean; value: T };

/**
 * How {@link withNewProviderAccount} ended. `leftover` is set only when the
 * account had to be removed and even that failed: why, as the account layer
 * worded it, so the surface can tell the operator an account was left behind.
 */
export type NewAccountRun<T> =
  /** The account layer refused the add (a bad name, a type that cannot have accounts, a failed write); nothing was saved. */
  | { kind: "refused"; reason: string }
  /** Verified: the account stays. */
  | { kind: "kept"; id: string; value: T }
  /** Not verified: the account was removed again. */
  | { kind: "removed"; id: string; value: T; leftover?: string }
  /** The verification threw: the account was removed again and `error` is what it threw. */
  | { kind: "threw"; id: string; error: unknown; leftover?: string };

/** Remove a just-added account; answers what went wrong when the removal itself failed, else undefined. */
export function removeNewAccount(id: string, dir?: string): string | undefined {
  try {
    removeProviderAccount(id, dir);
    return undefined;
  } catch (error) {
    if (error instanceof Error) return error.message;
    return "the config could not be written";
  }
}

/**
 * Add a further account of `type`, verify it, and remove it again unless the
 * verification kept it (AC9: a failed add leaves nothing behind on any
 * surface). `verify` is the surface's own check — a live `/models` call, a
 * device login, an interactive connect sequence — run with the new id. The
 * account's record, key, grant and endpoint all go with a removal
 * (`removeProviderAccount`). An error other than an account refusal thrown by
 * the add itself propagates; nothing was saved then.
 */
export async function withNewProviderAccount<T>(
  type: string,
  options: { name?: string; apiKey?: string },
  verify: (id: string) => Promise<NewAccountVerdict<T>>,
  dir?: string,
): Promise<NewAccountRun<T>> {
  let id: string;
  try {
    id = addProviderAccount(type, options, dir);
  } catch (error) {
    if (error instanceof ProviderAccountError) return { kind: "refused", reason: error.message };
    throw error;
  }
  let verdict: NewAccountVerdict<T>;
  try {
    verdict = await verify(id);
  } catch (error) {
    const leftover = removeNewAccount(id, dir);
    return { kind: "threw", id, error, ...(leftover !== undefined ? { leftover } : {}) };
  }
  if (verdict.ok) return { kind: "kept", id, value: verdict.value };
  const leftover = removeNewAccount(id, dir);
  return { kind: "removed", id, value: verdict.value, ...(leftover !== undefined ? { leftover } : {}) };
}
