// The provider catalogue model routing reads in a `keryx acp` session, in one place.
//
// The ACP server routes a session's subagents from this catalogue: the shared, cached provider catalogue, refreshed
// by live detection when it is stale. `keryx review tier` plans the same dispatches from inside that session and used
// to build a catalogue of its own (a fresh detection, with its own rule for which providers count), so the plan could
// name a model the dispatcher would not select, or refuse one the dispatcher would run. Both now read it here.

import { catalogToFlatPickerProviders, loadOrRefreshProviderCatalogLive, CATALOG_FETCH_TIMEOUT_MS } from "../harness/provider-catalog";
import { ROUTING_AVAILABILITY_TTL_MS } from "../harness/routing/snapshot-adapter";
import { observedWithinAvailabilityWindow } from "../harness/routing/session-catalogue";
import { loadRouting } from "../harness/routing/settings";
import { ROUTING_CATEGORIES, type FlatPickerProvider } from "../harness/routing/table";
import { envWithSavedApiKeys, loadShellConfig, withSavedBaseUrls } from "../lib/shell-config";
import { detectProviders } from "./select";

/** The catalogue rows routing reads: connected providers with their models, status rows included. */
export async function loadRoutingProviders(force: boolean, options: { readonly baseUrl?: string | undefined } = {}): Promise<FlatPickerProvider[]> {
  const env = envWithSavedApiKeys(process.env);
  const catalog = await loadOrRefreshProviderCatalogLive({
    fetch: globalThis.fetch,
    env,
    redetect: async () => withSavedBaseUrls(await detectProviders({
      fetch: ((input: string | URL | Request, init?: RequestInit) =>
        globalThis.fetch(input, { ...init, signal: AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS) })) as typeof fetch,
      env,
      ...(options.baseUrl !== undefined ? { baseUrl: options.baseUrl } : {}),
    }), loadShellConfig()),
  }, { ttlMs: ROUTING_AVAILABILITY_TTL_MS, force, checkEntryDates: true });
  return catalogToFlatPickerProviders(catalog, { withStatusRows: true });
}

/**
 * Whether this project's routing can send a turn or a child anywhere but the session's own model: some category is
 * assigned something other than the baseline, or falls back to a class. The same question `spawn_subagent` asks before
 * it reloads the catalogue. False for settings that cannot be read: the dispatch that needs them reports that itself.
 */
export function routingMaySwitchModel(cwd: string, configDir?: string): boolean {
  try {
    const { categories } = loadRouting(cwd, configDir);
    return ROUTING_CATEGORIES.some((category) => categories[category].mode !== "baseline" || categories[category].fallbackClass !== undefined);
  } catch {
    return false;
  }
}

/**
 * The catalogue as a session's dispatcher sees it: the rows observed within the availability window, with the
 * session's own provider always present (the session is running on it, whatever the catalogue lists). The same rule
 * as the ACP server's `getDetectedProviders` for a new route.
 */
export function sessionRoutingCatalogue<T extends FlatPickerProvider>(
  rows: readonly T[], sessionProviderId: string, now: number = Date.now(),
): Array<T | { name: string; models: readonly string[] }> {
  const fresh = rows.filter((row) => observedWithinAvailabilityWindow(row, now));
  return fresh.some(row => row.name === sessionProviderId) ? fresh : [{ name: sessionProviderId, models: [] }, ...fresh];
}
