// keryx's request registry as Desktop hears it (assistant v2 P2; keryx
// docs/decisions/assistant-v2/ADR-0001-request-registry.md). With the request registry on (the default) keryx announces each
// settled question or permission request once as a `_keryx/request` session update; the view that raised the card
// (the assistant chat since slice 1, a project session's view since slice 2) drops it.
//
// Slice 5: a view that was not attached when a request settled missed that update. After an attach or a load it asks
// keryx (`_keryx/requests`) for the state of the requests behind its open cards and drops the settled ones the same
// way, through `settledRegistryRequest`.

import type { SessionUpdate } from "./types";

export const REQUEST_REGISTRY_UPDATE = "_keryx/request";
/** Client → keryx: the registry state of the named requests of one session (keryx `KERYX_REQUESTS_METHOD`). */
export const REQUEST_REGISTRY_QUERY = "_keryx/requests";

/** The client request id whose card should go: a `_keryx/request` update in any state but `open`. Null otherwise. */
export function settledRegistryRequest(update: SessionUpdate): string | null {
  if (update.sessionUpdate !== REQUEST_REGISTRY_UPDATE) return null;
  const { requestId, request } = update as { requestId?: unknown; request?: unknown };
  if (typeof requestId !== "string" || typeof request !== "object" || request === null) return null;
  const state = (request as { state?: unknown }).state;
  return state === "answered" || state === "withdrawn" || state === "expired" ? requestId : null;
}

/** The request ids a `_keryx/requests` answer says are settled: each entry read as the live update would be. */
export function settledFromQuery(result: unknown): string[] {
  const requests = (result as { requests?: unknown } | null | undefined)?.requests;
  if (!Array.isArray(requests)) return [];
  const settled: string[] = [];
  for (const entry of requests) {
    if (typeof entry !== "object" || entry === null) continue;
    const { requestId, request } = entry as { requestId?: unknown; request?: unknown };
    const id = settledRegistryRequest({ sessionUpdate: REQUEST_REGISTRY_UPDATE, requestId, request } as SessionUpdate);
    if (id !== null) settled.push(id);
  }
  return settled;
}

/**
 * Asks keryx what became of the requests `requestIds` of `sessionId` (the ids of the view's open cards) and returns
 * those that are no longer open. Never throws: a keryx without the registry (or too old for the method) answers
 * -32601, a connection that went answers nothing; either way the view keeps its cards and goes by the live updates.
 */
export async function settledRequestsAfterAttach(
  client: { request<T>(method: string, params?: unknown): Promise<T> },
  sessionId: string,
  requestIds: readonly string[],
): Promise<string[]> {
  if (requestIds.length === 0) return [];
  try {
    return settledFromQuery(await client.request<unknown>(REQUEST_REGISTRY_QUERY, { sessionId, requestIds }));
  } catch {
    return [];
  }
}
