// keryx's request registry as Desktop hears it (assistant v2 P2; keryx
// docs/decisions/assistant-v2/ADR-0001-request-registry.md). With the request registry on (the default) keryx announces each
// settled question or permission request once as a `_keryx/request` session update; the view that raised the card
// (the assistant chat since slice 1, a project session's view since slice 2) drops it.

import type { SessionUpdate } from "./types";

export const REQUEST_REGISTRY_UPDATE = "_keryx/request";

/** The client request id whose card should go: a `_keryx/request` update in any state but `open`. Null otherwise. */
export function settledRegistryRequest(update: SessionUpdate): string | null {
  if (update.sessionUpdate !== REQUEST_REGISTRY_UPDATE) return null;
  const { requestId, request } = update as { requestId?: unknown; request?: unknown };
  if (typeof requestId !== "string" || typeof request !== "object" || request === null) return null;
  const state = (request as { state?: unknown }).state;
  return state === "answered" || state === "withdrawn" || state === "expired" ? requestId : null;
}
