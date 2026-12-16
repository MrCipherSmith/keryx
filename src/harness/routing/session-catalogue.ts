// The provider catalogue one session's dispatcher routes from, kept current.
//
// Model routing switches a child to another model only on evidence that the model is available now: a catalogue row
// observed within the availability window (`snapshot-adapter.ts`). A host that hands the dispatcher the rows it
// detected at startup therefore loses every non-session target once those rows age out, or never has one when startup
// skipped detection. This module is the one place a host keeps that catalogue: it loads the rows through the loader the
// host gives it (the shared, cached catalogue, which answers from disk while fresh), reloads before a dispatch, and
// says which rows count as evidence for a new route.

import { ROUTING_AVAILABILITY_TTL_MS } from "./snapshot-adapter";
import type { FlatPickerProvider } from "./table";

/** How long a failed load is not repeated: a provider that just timed out is not asked again by the next dispatch. */
export const ROUTING_CATALOGUE_RETRY_MS = 10_000;

export interface SessionRoutingCatalogue {
  /**
   * Load the catalogue again. Concurrent callers share one load. A recent failure skips the load; rows already held
   * and still inside the availability window do not, because the catalogue is shared with other keryx processes and
   * the loader answers from disk while it is fresh.
   */
  refresh(): Promise<void>;
  /** Providers or credentials changed: drop the rows held and force the next load past the cache. */
  invalidate(): void;
  /**
   * The rows a route may rest on, with the session's own provider always present (the session runs on it whatever
   * the catalogue lists). A new route takes only rows observed within the availability window; a route already
   * selected (`forActiveRoute`) also sees older rows, so a newer negative observation still reaches it. `undefined`
   * when no row qualifies: the host then answers with what it holds itself.
   */
  rows(sessionProviderId: string, lookup?: { forActiveRoute: true }): readonly FlatPickerProvider[] | undefined;
}

/** Whether a catalogue row was observed within the availability window ending at `at`. An undated row never was. */
export function observedWithinAvailabilityWindow(row: FlatPickerProvider, at: number): boolean {
  const age = at - Date.parse(row.observedAt ?? "");
  return age >= 0 && age < ROUTING_AVAILABILITY_TTL_MS;
}

export function createSessionRoutingCatalogue(
  load: (force: boolean) => Promise<readonly FlatPickerProvider[]>,
  options: { readonly now?: () => number; readonly onError?: () => void } = {},
): SessionRoutingCatalogue {
  const now = options.now ?? (() => Date.now());
  let held: readonly FlatPickerProvider[] | undefined;
  let loading: Promise<void> | undefined;
  let invalidated = false;
  let forceRetry = false;
  let failedAt: number | undefined;

  function refresh(): Promise<void> {
    if (loading) return loading;
    const retryAge = failedAt === undefined ? Infinity : now() - failedAt;
    if (!invalidated && retryAge >= 0 && retryAge < ROUTING_CATALOGUE_RETRY_MS) return Promise.resolve();
    const force = invalidated || forceRetry;
    invalidated = false;
    return loading = Promise.resolve().then(() => load(force)).then((rows) => {
      failedAt = rows.length === 0 ? now() : undefined;
      forceRetry = false;
      // An invalidation that arrived mid-load makes these rows stale already.
      if (!invalidated) held = rows;
    }, () => {
      failedAt = now();
      forceRetry = force;
      options.onError?.();
    }).finally(() => {
      loading = undefined;
      // Callers already waiting must also wait for a change that arrived mid-load.
      if (invalidated) return refresh();
    });
  }

  return {
    refresh,
    invalidate() {
      invalidated = true;
      held = [];
    },
    rows(sessionProviderId, lookup) {
      const at = now();
      const verified = (lookup?.forActiveRoute ? held : held?.filter((row) => observedWithinAvailabilityWindow(row, at))) ?? [];
      if (verified.length === 0) return undefined;
      return verified.some((row) => row.name === sessionProviderId) ? verified : [{ name: sessionProviderId, models: [] }, ...verified];
    },
  };
}
