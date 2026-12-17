// The account side of the TUI `/connect` dialog (flow 542 T10): which rows
// offer "another account", what a row is labelled, the Rename action cycle,
// the new account's name option and row, which existing credential counts for
// the connect sequence's "already has one" shortcut, and the TUI's own
// lifecycle of a new account ({@link lazyNewAccount}).
//
// `lazyNewAccount` is deliberately not `withNewProviderAccount`: the dialog
// cannot add the record first and verify inside one callback, because the key
// is typed, checked live and retried across several steps, and a check that
// fails must leave NOTHING behind (SEC-R2-W1-F-001). So the record is created
// after the check, or before a device login, and removed again through the
// same removal the shared rule uses (`removeNewAccount`).
//
// Kept apart from `tui-shell.ts` so it is tested without a terminal. Every
// read and write of the account store goes through the account layer
// (`src/lib/provider-accounts.ts`); the rules the TUI shares with the ACP
// providers API and the CLI — an account's own credential, a custom
// provider's refused names, the locked endpoints — come from
// `src/lib/provider-account-rules.ts`.
import { modelsFailureLine, type ModelsResolveResult } from "../commands/providers";
import type { DetectedProvider } from "../commands/select";
import { loadOAuthGrant } from "../lib/oauth/grants";
import { furtherAccountCredential, removeNewAccount } from "../lib/provider-account-rules";
import {
  addProviderAccount,
  isAccountableType,
  isFurtherAccount,
  listProviderAccounts,
  ProviderAccountError,
  providerEnvKeys,
  renameProviderAccount,
  setProviderAccountKey,
} from "../lib/provider-accounts";
import { loadShellConfig, saveProviderBaseUrl } from "../lib/shell-config";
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
 * keeps its own label. An account shows its name and the type: `work (DeepSeek)`.
 * Only the first account of a type drops the suffix when its name is the type's
 * label, so a further account named like the type never reads like the first.
 */
export function accountRowLabel(row: DetectedProvider, typeLabel: string | undefined, index: AccountIndex): string {
  const name = index.recordName(row.name);
  if (name === undefined) return row.label ?? row.name;
  const type = typeLabel ?? index.typeOf(row.name);
  return index.typeOf(row.name) === row.name && name.toLowerCase() === type.toLowerCase() ? name : `${name} (${type})`;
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
 * The name a new account is created with from what the name step returned: an
 * empty entry, or the suggested id left as it was, takes the default name (the
 * id); anything else is passed on as typed, for the account layer to check.
 */
export function newAccountNameOption(entered: string, suggestedId: string): { name?: string } {
  const trimmed = entered.trim();
  return trimmed.length === 0 || trimmed === suggestedId ? {} : { name: trimmed };
}

/**
 * A new account that exists only once something verified is ready to keep
 * (SEC-R2-W1-F-001): the connect sequence asks for the name, the endpoint and
 * the key with NOTHING written, checks the key live at the endpoint the
 * account will have, and calls {@link create} only on a pass — with the key
 * and the endpoint in the same step. A failed check therefore leaves no record
 * and no key, and a process that ends during the check leaves nothing either.
 * A device login is the one step that needs the record first (its grant is
 * stored under the account id): it calls {@link create} without a key.
 */
export interface LazyNewAccount {
  /** The id the account will get (the type's next free one). */
  readonly id: string;
  readonly type: string;
  /** Whether the record has been written. */
  created(): boolean;
  /** Where the account's endpoint is saved: held until the record exists, then written under its id. */
  saveBaseUrl(url: string): void;
  /** Write the record (once), with `apiKey` when one was verified; later calls only set a verified key. Throws on a refusal. */
  create(apiKey?: string): void;
  /** Remove the record again when one was written; the account layer's words when even that failed. */
  discard(): string | undefined;
  /** The account is kept: stop guarding a record written without a key against a kill or a closed terminal. */
  settle(): void;
}

/** How the process ends when a guarded record has been removed again; replaced in tests. */
export interface LazyNewAccountHooks {
  terminate?: (signal: NodeJS.Signals) => void;
}

/**
 * Signals that end the process during a device login while its account record
 * exists without a credential: a kill and a closed terminal or dropped SSH
 * session (LOG-R2-W4-F-002). Ctrl+C is a key in the TUI, not a signal.
 */
const RECORD_GUARD_SIGNALS = ["SIGTERM", "SIGHUP"] as const;

/** Whether `url` is the endpoint saved for `id` now: `saveProviderBaseUrl` never throws and reports nothing, so read it back. */
function endpointSaved(id: string, url: string, dir?: string): boolean {
  return loadShellConfig(dir).baseUrls?.[id] === url;
}

/** See {@link LazyNewAccount}. `name` is {@link newAccountNameOption}'s result. */
export function lazyNewAccount(
  type: string,
  id: string,
  name: { name?: string },
  dir?: string,
  hooks: LazyNewAccountHooks = {},
): LazyNewAccount {
  let written = false;
  let heldBaseUrl: string | undefined;
  let guards: Array<[NodeJS.Signals, () => void]> = [];
  const settle = (): void => {
    for (const [signal, handler] of guards) process.removeListener(signal, handler);
    guards = [];
  };
  const discard = (): string | undefined => {
    settle();
    if (!written) return undefined;
    const leftover = removeNewAccount(id, dir);
    if (leftover === undefined) written = false;
    return leftover;
  };
  // A record with no credential yet (a device login's) goes with a kill or a closed terminal too.
  const guard = (): void => {
    if (guards.length > 0) return;
    const terminate = hooks.terminate ?? ((signal: NodeJS.Signals) => process.kill(process.pid, signal));
    guards = RECORD_GUARD_SIGNALS.map((signal): [NodeJS.Signals, () => void] => [
      signal,
      () => {
        discard();
        terminate(signal);
      },
    ]);
    for (const [signal, handler] of guards) process.on(signal, handler);
  };
  /** Save the endpoint under the record; when it did not land the account goes again (never a key at the wrong host). */
  const saveEndpoint = (url: string): void => {
    saveProviderBaseUrl(id, url, dir);
    if (endpointSaved(id, url, dir)) return;
    const leftover = discard();
    throw new ProviderAccountError(
      `the endpoint ${url} could not be saved for ${id}${leftover === undefined ? ", so the account was not kept" : `, and ${leftover}`}`,
    );
  };
  return {
    id,
    type,
    created: () => written,
    saveBaseUrl(url) {
      if (written) saveEndpoint(url);
      else heldBaseUrl = url;
    },
    create(apiKey) {
      if (written) {
        if (apiKey !== undefined) setProviderAccountKey(id, apiKey, dir);
        return;
      }
      const added = addProviderAccount(type, { ...name, ...(apiKey !== undefined ? { apiKey } : {}) }, dir);
      if (added !== id) {
        // Another process added an account meanwhile: this record is not the one the dialog labelled.
        // The stray record already holds the key: a failed removal is named with the id left behind.
        const stray = removeNewAccount(added, dir);
        throw new ProviderAccountError(
          `the new account got the id ${added} instead of ${id}: try again` +
            (stray === undefined ? "" : `, and ${stray} (keryx providers remove ${added} clears it)`),
        );
      }
      written = true;
      if (apiKey === undefined) guard();
      // After the add: it drops anything stored under the id before.
      if (heldBaseUrl !== undefined) saveEndpoint(heldBaseUrl);
    },
    discard,
    settle,
  };
}

/** How adding another account ended (flow 542). Only `connected` leaves the account behind. */
export type AddAccountResult =
  | { kind: "back"; notice?: string }
  | { kind: "connected"; row: DetectedProvider; label: string; modelCount: number }
  | { kind: "failed"; text: string };

/** Where the connect sequence for a new account stopped (the part of its result this mapping reads). */
export type AddAccountSequenceResult =
  | { kind: "back"; notice?: string }
  | { kind: "ready"; provider: DetectedProvider; models: ModelsResolveResult };

/**
 * What a finished connect sequence means for a new account (AC9: a failed add
 * leaves nothing behind). The account is kept only when the sequence is ready,
 * its model check passed with at least one model, and the record exists;
 * anything else discards it. `threw` is what the sequence threw: an account-layer
 * refusal is worded for the operator, any other error is rethrown after the
 * discard. A removal that fails too is named with the id left behind.
 */
export function finishAddAccount(
  account: Pick<LazyNewAccount, "created" | "settle" | "discard">,
  sequence: { result?: AddAccountSequenceResult; threw?: { error: unknown } },
  label: string,
  suggestedId: string,
): AddAccountResult {
  const { result, threw } = sequence;
  if (result !== undefined && result.kind === "ready" && result.models.failure === undefined && result.models.models.length > 0 && account.created()) {
    account.settle();
    return { kind: "connected", row: { ...result.provider, models: result.models.models }, label, modelCount: result.models.models.length };
  }
  // Anything else keeps nothing: a record written by a device login goes again.
  const leftover = account.discard();
  if (threw !== undefined) {
    // Only `keryx providers remove <id>` clears a leftover: the Connected tab never lists
    // a credential-less account and the Add tab offers no Disconnect.
    const refused = threw.error instanceof ProviderAccountError ? threw.error.message : undefined;
    if (leftover === undefined) {
      if (refused === undefined) throw threw.error;
      return { kind: "failed", text: `${label}: ${refused}` };
    }
    return {
      kind: "failed",
      text: `${label}: ${refused === undefined ? "could not finish" : refused}, and ${leftover} (keryx providers remove ${suggestedId} clears it)`,
    };
  }
  if (result === undefined) return { kind: "failed", text: `${label}: not connected` };
  let outcome: AddAccountResult;
  if (result.kind === "back") {
    outcome = { kind: "back", ...(result.notice !== undefined ? { notice: `${label}: ${result.notice}` } : {}) };
  } else {
    outcome = { kind: "failed", text: result.models.failure !== undefined ? modelsFailureLine(label, result.models.failure) : `${label}: no models returned` };
  }
  return leftover === undefined ? outcome : { kind: "failed", text: `${label}: not connected, and ${leftover}` };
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
 * The row the connect sequence runs for new account `id`: its type's row (models,
 * endpoint, paths, env key) under the account id and label. The env key is
 * always set for a keyed type, so the key step is offered even where the type's
 * own row leaves it out (gemini).
 */
export function newAccountRow(typeRow: DetectedProvider, id: string, label: string): DetectedProvider {
  // The account layer's own table (`providerEnvKeys`), primary key first.
  const envKey = typeRow.envKey ?? providerEnvKeys(typeRow.name)[0];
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
  const raw = isFurtherAccount(name, dir) ? furtherAccountCredential(name, dir) : env[envKey] ?? loadShellConfig(dir).apiKeys?.[envKey];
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
