// Whether this machine can run the provider and model a session stored on the Team Hub was recorded with
// (owner decision 3 of the hub session sync review): a restore asks it once, before anything is written, and a
// session whose model is not here starts on this machine's default model with one line saying so.
//
// "Can run" is the shell's own notion of a connected provider and model: the provider catalog the shell loads at
// start-up and `/model` and routing read (`loadOrRefreshProviderCatalog`, served from its cache while that is fresh),
// as the flat picker list (`catalogToFlatPickerProviders`), judged by `connectedPredicateFrom`. No second registry.

import { catalogToFlatPickerProviders, loadOrRefreshProviderCatalog } from "../harness/provider-catalog";
import { connectedPredicateFrom } from "../harness/routing/table";
import { envWithSavedApiKeys } from "../lib/shell-config";
import type { SessionRecordedModel } from "../session/store";

export interface HubRestoreModelCheckOptions {
  /** The environment keys are read from; saved keys are added the way the shell adds them. */
  readonly env?: Record<string, string | undefined>;
  /** The keryx config directory; the real one when not given. */
  readonly dir?: string;
  readonly fetch?: typeof fetch;
}

/**
 * The check a restore takes as `isModelConfigured`. A pair with an empty half is not a pair this machine can run.
 * Throws only when the catalog cannot be loaded at all; the restore then treats the model as unknown and keeps it.
 */
export function hubRestoreModelCheck(options: HubRestoreModelCheckOptions = {}): (recorded: SessionRecordedModel) => Promise<boolean> {
  return async (recorded) => {
    if (recorded.provider.length === 0 || recorded.model.length === 0) return false;
    const catalog = await loadOrRefreshProviderCatalog({
      fetch: options.fetch ?? globalThis.fetch,
      env: envWithSavedApiKeys(options.env ?? process.env, options.dir),
      ...(options.dir !== undefined ? { dir: options.dir } : {}),
    });
    return connectedPredicateFrom(catalogToFlatPickerProviders(catalog))(recorded.provider, recorded.model);
  };
}
