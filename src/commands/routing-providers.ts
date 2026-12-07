// The provider catalogue model routing reads in a `keryx acp` session, in one place.
//
// The ACP server routes a session's subagents from this catalogue: the shared, cached provider catalogue, refreshed
// by live detection when it is stale. `keryx review tier` plans the same dispatches from inside that session and used
// to build a catalogue of its own (a fresh detection, with its own rule for which providers count), so the plan could
// name a model the dispatcher would not select, or refuse one the dispatcher would run. Both now read it here.

import { catalogToFlatPickerProviders, loadOrRefreshProviderCatalogLive, CATALOG_FETCH_TIMEOUT_MS } from "../harness/provider-catalog";
import { ROUTING_AVAILABILITY_TTL_MS } from "../harness/routing/snapshot-adapter";
import type { FlatPickerProvider } from "../harness/routing/table";
import { envWithSavedApiKeys, loadShellConfig } from "../lib/shell-config";
import { detectProviders } from "./select";
import { withSavedBaseUrls } from "./shell";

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
 * The catalogue as a session's dispatcher sees it: the rows observed within the availability window, with the
 * session's own provider always present (the session is running on it, whatever the catalogue lists). The same rule
 * as the ACP server's `getDetectedProviders` for a new route.
 */
export function sessionRoutingCatalogue<T extends FlatPickerProvider>(
  rows: readonly T[], sessionProviderId: string, now: number = Date.now(),
): Array<T | { name: string; models: readonly string[] }> {
  const fresh = rows.filter((row) => {
    const age = now - Date.parse(row.observedAt ?? "");
    return age >= 0 && age < ROUTING_AVAILABILITY_TTL_MS;
  });
  return fresh.some(row => row.name === sessionProviderId) ? fresh : [{ name: sessionProviderId, models: [] }, ...fresh];
}
