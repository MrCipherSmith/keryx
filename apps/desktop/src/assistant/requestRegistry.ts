// keryx's request registry as the assistant chat hears it (assistant v2 P2, slice 1; keryx
// docs/decisions/assistant-v2/ADR-0001-request-registry.md). Behind `KERYX_REQUEST_REGISTRY=1` keryx announces each
// settled request once as a `_keryx/request` session update; the chat drops the card it raised for that request.

import type { SessionUpdate } from "../acp/types";

export const REQUEST_REGISTRY_UPDATE = "_keryx/request";

/** The client request id whose card should go: a `_keryx/request` update in any state but `open`. Null otherwise. */
export function settledRegistryRequest(update: SessionUpdate): string | null {
  if (update.sessionUpdate !== REQUEST_REGISTRY_UPDATE) return null;
  const { requestId, request } = update as { requestId?: unknown; request?: unknown };
  if (typeof requestId !== "string" || typeof request !== "object" || request === null) return null;
  const state = (request as { state?: unknown }).state;
  return state === "answered" || state === "withdrawn" || state === "expired" ? requestId : null;
}
