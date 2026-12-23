// keryx's request registry as Desktop reads it: the live `_keryx/request` update and, after an attach or a load, the
// `_keryx/requests` answer (slice 5), read the same way.

import { describe, expect, test } from "bun:test";
import { RpcError } from "./client";
import { dropSettledCard, REQUEST_REGISTRY_QUERY, settledFromQuery, settledRegistryRequest, settledRequestsAfterAttach } from "./requestRegistry";
import type { SessionUpdate } from "./types";

const entry = (requestId: unknown, state: unknown) => ({ requestId, request: { id: "reg", kind: "permission", state } });

describe("settledRegistryRequest", () => {
  test("a settled update names its card; open, foreign and malformed ones do not", () => {
    expect(settledRegistryRequest({ sessionUpdate: "_keryx/request", ...entry("r1", "answered") } as SessionUpdate)).toBe("r1");
    expect(settledRegistryRequest({ sessionUpdate: "_keryx/request", ...entry("r1", "open") } as SessionUpdate)).toBeNull();
    expect(settledRegistryRequest({ sessionUpdate: "_keryx/request", ...entry(1, "expired") } as SessionUpdate)).toBeNull();
    expect(settledRegistryRequest({ sessionUpdate: "agent_message_chunk" } as SessionUpdate)).toBeNull();
  });
});

describe("dropSettledCard (AV-2.6: the one close both views act on)", () => {
  test("a settled registry update drops its card; an open one, another update or the v1 decision update drops nothing", () => {
    const dropped: [string, string][] = [];
    const dialogs = { dropRequest: (sessionId: string, requestId: string) => void dropped.push([sessionId, requestId]) };
    const registry = (requestId: string, state: string) => ({ sessionUpdate: "_keryx/request", requestId, request: { id: "r", kind: "question", state } }) as unknown as SessionUpdate;
    dropSettledCard(dialogs, "s1", registry("a", "answered"));
    dropSettledCard(dialogs, "s1", registry("b", "open"));
    dropSettledCard(dialogs, "s1", { sessionUpdate: "_keryx/telegram/decision", requestId: "c", phase: "closed" } as unknown as SessionUpdate);
    dropSettledCard(dialogs, "s2", registry("d", "expired"));
    expect(dropped).toEqual([["s1", "a"], ["s2", "d"]]);
  });
});

describe("the catch-up after an attach (slice 5)", () => {
  test("settledFromQuery keeps the settled entries only, read as the live update is", () => {
    expect(settledFromQuery({ requests: [entry("r1", "answered"), entry("r2", "open"), entry("r3", "withdrawn"), entry("r4", "expired"), entry(5, "answered"), null, "x"] }))
      .toEqual(["r1", "r3", "r4"]);
    expect(settledFromQuery(null)).toEqual([]);
    expect(settledFromQuery({ requests: "no" })).toEqual([]);
  });

  test("asks keryx once for the named cards, and never throws: an unknown method or a lost connection keeps the cards", async () => {
    const calls: unknown[] = [];
    const answering = { request: async <T,>(method: string, params?: unknown): Promise<T> => { calls.push([method, params]); return { requests: [entry("r1", "answered"), entry("r2", "open")] } as T; } };
    expect(await settledRequestsAfterAttach(answering, "s1", ["r1", "r2"])).toEqual(["r1"]);
    expect(calls).toEqual([[REQUEST_REGISTRY_QUERY, { sessionId: "s1", requestIds: ["r1", "r2"] }]]);
    // No card: nothing is asked.
    expect(await settledRequestsAfterAttach(answering, "s1", [])).toEqual([]);
    expect(calls).toHaveLength(1);

    const old = { request: async <T,>(): Promise<T> => { throw new RpcError(-32601, "Method not found: _keryx/requests"); } };
    expect(await settledRequestsAfterAttach(old, "s1", ["r1"])).toEqual([]);
    const gone = { request: async <T,>(): Promise<T> => { throw new Error("keryx exited"); } };
    expect(await settledRequestsAfterAttach(gone, "s1", ["r1"])).toEqual([]);
  });
});
