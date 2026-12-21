import { useEffect, useState } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useHub } from "../app/hub-context";
import { remoteGet, remoteMutate, remoteProject } from "./remote";
import {
  InvalidationWindow,
  InvalidationBatch,
  parseInvalidation,
} from "./browser-invalidations";
import { ApiError, invalidateAuthentication, type NativeWorkHint } from "./client";
export function useRemoteQuery<T>(
  key: readonly unknown[],
  path: string,
  enabled: boolean | ((data: T | undefined) => boolean) = true,
) {
  const { scopeKey, projectId } = useHub();
  return useQuery({
    queryKey: [scopeKey, projectId, "remote", ...key],
    queryFn: ({ signal }) => remoteGet<T>(path, signal),
    // A function decides from the query's own cached data, so a query can stop itself and keep what it holds.
    enabled: typeof enabled === "function"
      ? (query) => !!projectId && enabled(query.state.data)
      : !!projectId && enabled,
  });
}
/** The requests of this browser that take a session's pending slot, one key for all its panels (useSessionSlot). */
const slotRequests = (scopeKey: number, projectId: string | null, sessionId: string) => [scopeKey, projectId, "remote-slot", sessionId];
const slotQuery = (sessionId: string) => ["session", sessionId, "slot"];
/**
 * `slotOf`: the session whose pending slot the request takes. It counts as sent until the slot was read again, whichever way it
 * ended: after an accepted request the refetch below reads the slot with everything else. A request that failed reads it too: one
 * whose reply was lost may have been recorded, and one refused session-busy met a slot this browser had not seen taken.
 */
export function useRemoteAction<T = unknown>({ slotOf }: { slotOf?: string } = {}) {
  const { scopeKey, projectId } = useHub();
  const client = useQueryClient();
  return useMutation({
    ...(slotOf === undefined ? {} : { mutationKey: slotRequests(scopeKey, projectId, slotOf),
      onError: () => client.invalidateQueries({ queryKey: [scopeKey, projectId, "remote", ...slotQuery(slotOf)] }) }),
    mutationFn: ({
      path,
      body,
      method = "POST",
      operationId,
      workHint,
    }: {
      path: string;
      body: unknown;
      method?: "POST" | "PUT" | "PATCH" | "DELETE";
      operationId?:string;
      workHint?:NativeWorkHint;
    }) => operationId||workHint?remoteMutate<T>(method,path,body,{operationId,workHint}):remoteMutate<T>(method, path, body),
    retry: false,
    onSuccess: () =>
      client.invalidateQueries({ queryKey: [scopeKey, projectId, "remote"] }),
  });
}
export const sessionPath = (p: string, s: string) =>
  remoteProject(p) + "/sessions/" + encodeURIComponent(s);
/**
 * Whether the Hub would refuse this session's next request session-busy: some operation holds the session's one pending slot
 * (src/hub/remote-v2/guards.ts `idleFence`). The Hub answers it (read-model.ts, `slot`); nothing here is inferred from an operation's
 * status, the session's version or a card's deadline. The slot is the session's, not a panel's, so every control that would take it
 * asks here. The read's key makes it one of the session's own, so the Hub's events for the session bring it up to date.
 * - From a click to the slot read again after it, the request itself holds (`useRemoteAction` with `slotOf`), in every panel.
 * - A controller claim holds nothing back. The panel renews its own lease about every 20 seconds, which takes the slot for a moment,
 *   and its controls would flicker with it; under somebody else's claim they are disabled for the lost lease.
 * - While the slot cannot be read nothing is held: the Hub's refusal is the answer then, and the panel shows it.
 */
export function useSessionSlot(record: import("./remote").Control["SessionRecord"]): boolean {
  const { scopeKey, projectId } = useHub();
  const read = useRemoteQuery<{ slot: { operationId: string; kind: string } | null }>(
    slotQuery(record.sessionId), sessionPath(record.projectId, record.sessionId) + "/slot");
  const sending = useIsMutating({ mutationKey: slotRequests(scopeKey, projectId, record.sessionId) }) > 0;
  const holder = read.error ? null : read.data?.slot ?? null;
  return sending || (holder !== null && holder.kind !== "claim-controller");
}
export function useRemoteEvents(authorizedProjectIds: readonly string[] = []) {
  const { scopeKey, projectId } = useHub();
  const client = useQueryClient();
  const [connected, setConnected] = useState(false);
  const global = projectId === null;
  const projectKey = JSON.stringify(
    projectId ? [projectId] : [...new Set(authorizedProjectIds)].sort(),
  );
  useEffect(() => {
    setConnected(false);
    const ids = JSON.parse(projectKey) as string[];
    if (!ids.length || typeof WebSocket === "undefined") return;
    let active = true;
    const opened = new Set<string>();
    const cleanups = ids.map((id) => {
      let socket: WebSocket | undefined;
      let reconnect: ReturnType<typeof setTimeout> | undefined;
      let coalesce: ReturnType<typeof setTimeout> | undefined;
      let delay = 1000;
      const versions = new InvalidationWindow();
      const batch = new InvalidationBatch();
      const refresh = () => {
        if (active) {
          void client.invalidateQueries({ queryKey: [scopeKey, id] });
          if (global)
            void client.invalidateQueries({
              queryKey: [scopeKey, null, "remote", "machines"],
            });
        }
      };
      const schedule = () => {
        if (coalesce) return;
        coalesce = setTimeout(() => {
          coalesce = undefined;
          const matches = batch.take(scopeKey, id);
          if (active) {
            void client.invalidateQueries({
              predicate: (query) => matches(query.queryKey),
            });
            if (global)
              void client.invalidateQueries({
                queryKey: [scopeKey, null, "remote", "machines"],
              });
          }
        }, 100);
      };
      const connect = () => {
        if (!active) return;
        const url = new URL("/hub/v2/events/socket", window.location.origin);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        url.searchParams.set("projectId", id);
        const transport = new WebSocket(url);
        socket = transport;
        transport.onopen = () => {
          if (!active || socket !== transport) return;
          opened.add(id);
          setConnected(opened.size === ids.length);
          delay = 1000;
          refresh();
        };
        transport.onmessage = (e) => {
          if (!active || socket !== transport) return;
          const frame = parseInvalidation(e.data, id);
          if (frame && versions.admit(frame)) {
            batch.add(frame);
            schedule();
          }
        };
        transport.onclose = (e) => {
          if (!active || socket !== transport) return;
          opened.delete(id);
          setConnected(false);
          if (e.code === 1008 || e.code === 4401 || e.code === 4403) {
            invalidateAuthentication();
            return;
          }
          reconnect = setTimeout(connect, delay + (Math.random() * delay) / 4);
          delay = Math.min(60000, delay * 2);
        };
        transport.onerror = () => transport.close();
      };
      connect();
      return () => {
        if (reconnect) clearTimeout(reconnect);
        if (coalesce) clearTimeout(coalesce);
        socket?.close();
      };
    });
    return () => {
      active = false;
      cleanups.forEach((cleanup) => cleanup());
    };
  }, [scopeKey, projectKey, client, global]);
  return connected;
}
export function requireController(
  binding: import("./remote").Control["ControllerBinding"] | null,
) {
  if (!binding)
    throw new ApiError(
      409,
      "controller-conflict",
      "Explicit control claim required",
    );
  return binding;
}
/**
 * Follow the immutable operation identity on invalidation; no polling or resubmission.
 * `settled` stops the following once the receipt (or the first-reported one) cannot change; the cached receipt stays.
 */
export function useAppliedReceipt<T extends { operationId: string }>(
  record: import("./remote").Control["SessionRecord"],
  initial: T | undefined,
  settled?: (receipt: T) => boolean,
) {
  return useRemoteQuery<T>(
    ["operation", record.sessionId, initial?.operationId],
    sessionPath(record.projectId, record.sessionId) +
      "/operations/" +
      encodeURIComponent(initial?.operationId ?? ""),
    (data) => {
      const latest = data ?? initial;
      return !!initial?.operationId && !(latest && settled?.(latest));
    },
  );
}
