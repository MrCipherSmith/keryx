// The account side of the TUI `/connect` dialog (flow 542 T10): which rows
// offer "another account", what a row is labelled, creating, naming and
// abandoning an account, where a new account's key goes, and which existing
// credential counts for the connect sequence's "already has one" shortcut.
//
// Kept apart from `tui-shell.ts` so it is tested without a terminal. Every
// read of the account store goes through `src/lib/provider-accounts.ts`; the
// one write it adds (an API key onto an existing account record) goes through
// `updateShellConfig`, like every other writer of `auth.json`.
import { connectionProviderByName } from "../commands/providers";
import type { DetectedProvider } from "../commands/select";
import { loadOAuthGrant } from "../lib/oauth/grants";
import {
  accountCredentialEnv,
  addProviderAccount,
  isAccountableType,
  listProviderAccounts,
  ProviderAccountError,
  removeProviderAccount,
  renameProviderAccount,
} from "../lib/provider-accounts";
import { loadShellConfig, shellConfigPath, updateShellConfig } from "../lib/shell-config";
import { stepConnectNavAction, type ConnectNavAction } from "./queue-nav";

/** Name prefix of the Add tab's synthetic "another account of <type>" rows. */
export const ADD_ACCOUNT_ROW_PREFIX = "__add_account__:";

/** A refusal shown to the operator as worded, or success with the value it settled on. */
export type AccountFlowOutcome<T> = { ok: true; value: T } | { ok: false; reason: string };

/**
 * One read of the account store, for a dialog that labels many rows per
 * repaint: `typeOf` and `recordName` answer from this snapshot, never the file.
 */
export interface AccountIndex {
  /** The provider type of `id`: its record's type, else `id` itself. */
  typeOf(id: string): string;
  /** The stored display name of `id`, or `undefined` when it has no record. */
  recordName(id: string): string | undefined;
}

export function loadAccountIndex(dir?: string): AccountIndex {
  const byId = new Map(listProviderAccounts(dir).map((account) => [account.id, account]));
  return {
    typeOf: (id) => byId.get(id)?.type ?? id,
    recordName: (id) => byId.get(id)?.name,
  };
}

/**
 * The label a Connected or Add row shows. A provider with no account record
 * keeps its own label. An account shows its name and, when the name is not
 * already the type's label, the type: `work (DeepSeek)`.
 */
export function accountRowLabel(row: DetectedProvider, typeLabel: string | undefined, index: AccountIndex): string {
  const name = index.recordName(row.name);
  if (name === undefined) return row.label ?? row.name;
  const type = typeLabel ?? index.typeOf(row.name);
  return name.toLowerCase() === type.toLowerCase() ? name : `${name} (${type})`;
}

/**
 * The types whose Add-tab row offers another account: an accountable type
 * listed under its own id (its first account) that has at least one connected
 * account. A custom provider, `ollama`, a keyless local runner and an account
 * row itself never offer one.
 */
export function addAccountOfferTypes(
  all: readonly DetectedProvider[],
  connected: readonly DetectedProvider[],
  index: AccountIndex,
): ReadonlySet<string> {
  const connectedTypes = new Set(connected.map((row) => index.typeOf(row.name)));
  const offers = new Set<string>();
  for (const row of all) {
    if (index.typeOf(row.name) === row.name && isAccountableType(row.name) && connectedTypes.has(row.name)) {
      offers.add(row.name);
    }
  }
  return offers;
}

/** The Add tab's "another account" row under `typeRow`. */
export function addAccountRow(typeRow: DetectedProvider): DetectedProvider {
  return {
    name: `${ADD_ACCOUNT_ROW_PREFIX}${typeRow.name}`,
    label: `＋ Another ${typeRow.label ?? typeRow.name} account`,
    models: [],
    note: "its own key or login, named by you",
  };
}

/** The type an "another account" row adds, or `undefined` for any other row. */
export function addAccountRowType(name: string): string | undefined {
  return name.startsWith(ADD_ACCOUNT_ROW_PREFIX) ? name.slice(ADD_ACCOUNT_ROW_PREFIX.length) : undefined;
}

/** Whether a Connected row can be renamed: every account of an accountable type, the first one included. */
export function canRenameAccount(name: string, index: AccountIndex): boolean {
  return isAccountableType(index.typeOf(name));
}

/** A Connected row's ←/→ targets: the three of every row, plus Rename for an account. */
export type ConnectRowAction = ConnectNavAction | "rename";

/**
 * Move a Connected row's highlighted action. A row that can be renamed cycles
 * Label → Test → Disconnect → Rename, wrapping; any other row keeps the
 * three-target cycle of {@link stepConnectNavAction} unchanged.
 */
export function stepConnectRowAction(selected: ConnectRowAction, direction: "left" | "right", renamable: boolean): ConnectRowAction {
  if (!renamable) return stepConnectNavAction(selected === "rename" ? "disconnect" : selected, direction);
  const order: readonly ConnectRowAction[] = ["label", "test", "disconnect", "rename"];
  const at = order.indexOf(selected);
  const next = direction === "left" ? (at > 0 ? at - 1 : order.length - 1) : at < order.length - 1 ? at + 1 : 0;
  return order[next]!;
}

function refusalOf(error: unknown): string {
  if (error instanceof ProviderAccountError) return error.message;
  throw error;
}

/**
 * Create a further account of `type` named `entered`. An empty entry, or the
 * suggested id left as it was, takes the default name (the id). A refusal
 * (`validateAccountName`, a type that cannot have accounts) comes back as
 * worded; nothing is saved then. Any other failure throws.
 */
export function createAccountForConnect(type: string, entered: string, suggestedId: string, dir?: string): AccountFlowOutcome<string> {
  const trimmed = entered.trim();
  const name = trimmed.length === 0 || trimmed === suggestedId ? undefined : trimmed;
  try {
    return { ok: true, value: addProviderAccount(type, name === undefined ? {} : { name }, dir) };
  } catch (error) {
    return { ok: false, reason: refusalOf(error) };
  }
}

/** Rename account `id`; a refusal comes back as worded and nothing changes. */
export function renameAccountForConnect(id: string, entered: string, dir?: string): AccountFlowOutcome<string> {
  try {
    renameProviderAccount(id, entered, dir);
    return { ok: true, value: entered.trim() };
  } catch (error) {
    return { ok: false, reason: refusalOf(error) };
  }
}

/**
 * Undo an account the dialog created but did not connect: its record and its
 * grant and endpoint (`removeProviderAccount`). `undefined` when it is gone,
 * else why it could not be removed.
 */
export function abandonAccount(id: string, dir?: string): string | undefined {
  try {
    removeProviderAccount(id, dir);
    return undefined;
  } catch (error) {
    return refusalOf(error);
  }
}

/**
 * Store `apiKey` on further account `id`'s own record — never in `apiKeys`,
 * never in `process.env`. Throws {@link ProviderAccountError} when `id` has no
 * record of a type other than itself, or the write fails.
 */
export function saveAccountApiKey(id: string, apiKey: string, dir?: string): void {
  let missing = false;
  const outcome = updateShellConfig((current) => {
    const record = current.providerAccounts?.[id];
    if (record === undefined || record.type === id) {
      missing = true;
      return undefined;
    }
    missing = false;
    return { ...current, providerAccounts: { ...current.providerAccounts, [id]: { ...record, apiKey } } };
  }, dir);
  if (missing) throw new ProviderAccountError(`${id} is not a further provider account; its key was not saved`);
  if (outcome === "failed") {
    throw new ProviderAccountError(`could not save the key of ${id}: ${shellConfigPath(dir)} kept changing or could not be written`);
  }
}

/** Env keys of the native types, for a type row that does not carry one. */
const NATIVE_ENV_KEYS: Readonly<Record<string, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  gemini: "GEMINI_API_KEY",
};

/**
 * The row the connect sequence runs for new account `id`: its type's row (models,
 * endpoint, paths, env key) under the account id and label. The env key is
 * always set for a keyed type, so the key step is offered even where the type's
 * own row leaves it out (gemini).
 */
export function newAccountRow(typeRow: DetectedProvider, id: string, label: string, dir?: string): DetectedProvider {
  const envKey = typeRow.envKey ?? connectionProviderByName(typeRow.name, dir)?.envKey ?? NATIVE_ENV_KEYS[typeRow.name];
  return { ...typeRow, name: id, label, ...(envKey !== undefined ? { envKey } : {}) };
}

/**
 * The API key the connect sequence already holds for `name` under `envKey`.
 * A further account answers with its OWN key or grant token only — never the
 * env or the saved `apiKeys` slot, which belong to the first account — so a
 * new account always gets asked. Any other provider: the env, then the saved key.
 */
export function heldApiKey(
  name: string,
  envKey: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  dir?: string,
): string | undefined {
  if (envKey === undefined) return undefined;
  const further = listProviderAccounts(dir).some((account) => account.id === name && account.type !== name);
  const raw = further ? accountCredentialEnv(name, {}, dir)[envKey] : env[envKey] ?? loadShellConfig(dir).apiKeys?.[envKey];
  return raw !== undefined && raw.length > 0 ? raw : undefined;
}

/**
 * The connect sequence's "already connected" shortcut: an API key held for
 * `name` (see {@link heldApiKey}) or an OAuth grant saved under `name` itself.
 * `openai`'s grant is the legacy ChatGPT one, not a platform key, so it never counts.
 */
export function hasConnectCredential(
  name: string,
  envKey: string | undefined,
  env: Readonly<Record<string, string | undefined>>,
  dir?: string,
): boolean {
  if (heldApiKey(name, envKey, env, dir) !== undefined) return true;
  return name !== "openai" && loadOAuthGrant(name, dir)?.access !== undefined;
}

/**
 * Why the custom-provider wizard refuses `name` because of accounts, or
 * `undefined`: a stored account id, or `<accountable built-in type>-<n>` — an
 * id an account of that type could be given (operator decision, flow 542).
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
