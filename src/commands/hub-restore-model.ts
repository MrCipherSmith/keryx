// Whether this machine can run the provider and model a session stored on the Team Hub was recorded with
// (owner decision 3 of the hub session sync review): a restore asks it once, before anything is written, and a
// session whose model is not here starts on this machine's default model with one line saying so.
//
// The answer is read from the provider catalog the shell loads at start-up and `/model` and routing read
// (`loadOrRefreshProviderCatalog`, served from its cache while that is fresh). Leaving the model out cannot be
// undone for the restored session, so `false` is answered only when the catalog says so for certain:
//   - the provider is not in the catalog at all, and it is one whose presence a credential decides (a provider
//     found by probing a local server, such as ollama, is absent whenever that server is stopped: that is "cannot
//     tell", not "not configured");
//   - the provider's model list was fetched live and does not hold the model.
// Everything else is "cannot tell" and throws, which the restore reads as: keep the recorded model. That covers a
// login that failed, a list that could not be fetched (unreachable, timed out, not supported), an empty live list,
// a catalog that cannot be loaded, and a catalog that does not arrive within `timeoutMs` or before `signal` stops.

import { CATALOG_FETCH_TIMEOUT_MS, loadOrRefreshProviderCatalog, type ProviderCatalog } from "../harness/provider-catalog";
import { envWithSavedApiKeys } from "../lib/shell-config";
import type { SessionRecordedModel } from "../session/store";

/** Providers found by probing a local server: absent from the catalog while the server is down. */
const PROBED_PROVIDERS: ReadonlySet<string> = new Set(["ollama"]);

/** How long the check waits for the catalog: one fetch's bound and a little more for the cache and the probe. */
export const HUB_RESTORE_MODEL_CHECK_TIMEOUT_MS = CATALOG_FETCH_TIMEOUT_MS + 2_000;

export interface HubRestoreModelCheckOptions {
  /** The environment keys are read from; saved keys are added the way the shell adds them. */
  readonly env?: Record<string, string | undefined>;
  /** The keryx config directory; the real one when not given. */
  readonly dir?: string;
  readonly fetch?: typeof fetch;
  /** Stops the wait for the catalog: the answer is then "cannot tell". */
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** The catalog loader; the shell's when not given. A test passes its own. */
  readonly loadCatalog?: () => Promise<ProviderCatalog>;
}

/** Thrown when the catalog does not say for certain; the restore keeps the recorded model. */
export class ModelAvailabilityUnknownError extends Error {
  constructor(why: string) {
    super(`whether this machine can run the recorded model is not known: ${why}`);
    this.name = "ModelAvailabilityUnknownError";
  }
}

/** The catalog's verdict on one recorded pair: `true`, `false`, or a throw for "cannot tell". */
export function recordedModelInCatalog(catalog: ProviderCatalog, recorded: SessionRecordedModel): boolean {
  if (recorded.provider.length === 0 || recorded.model.length === 0) return false;
  const entry = catalog.providers[recorded.provider];
  if (entry === undefined) {
    if (PROBED_PROVIDERS.has(recorded.provider)) throw new ModelAvailabilityUnknownError(`${recorded.provider} did not answer its probe`);
    return false;
  }
  if (entry.status !== "ok") throw new ModelAvailabilityUnknownError(`the provider's model list is ${entry.status}`);
  if (entry.models.length === 0) throw new ModelAvailabilityUnknownError("the provider listed no models");
  return entry.models.includes(recorded.model);
}

function bounded<T>(work: Promise<T>, timeoutMs: number, signal: AbortSignal | undefined): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(new ModelAvailabilityUnknownError("the restore was stopped"));
      return;
    }
    const timer = setTimeout(() => { done(); reject(new ModelAvailabilityUnknownError("the provider catalog did not arrive in time")); }, timeoutMs);
    const stop = (): void => { done(); reject(new ModelAvailabilityUnknownError("the restore was stopped")); };
    const done = (): void => { clearTimeout(timer); signal?.removeEventListener("abort", stop); };
    signal?.addEventListener("abort", stop, { once: true });
    work.then((value) => { done(); resolve(value); }, (error: unknown) => { done(); reject(error); });
  });
}

/**
 * The check a restore takes as `isModelConfigured`: `false` only when the catalog says for certain that this
 * machine cannot run the pair; a throw when it cannot tell (the restore then keeps the recorded model).
 */
export function hubRestoreModelCheck(options: HubRestoreModelCheckOptions = {}): (recorded: SessionRecordedModel) => Promise<boolean> {
  return async (recorded) => {
    const load = options.loadCatalog ?? (() => loadOrRefreshProviderCatalog({
      fetch: options.fetch ?? globalThis.fetch,
      env: envWithSavedApiKeys(options.env ?? process.env, options.dir),
      ...(options.dir !== undefined ? { dir: options.dir } : {}),
    }));
    const catalog = await bounded(load(), options.timeoutMs ?? HUB_RESTORE_MODEL_CHECK_TIMEOUT_MS, options.signal);
    return recordedModelInCatalog(catalog, recorded);
  };
}
