// Every outgoing request settles exactly once — including the ones the client
// never answers (flow 285, T9). A pending promise here is a hung turn.

import { describe, expect, test } from "bun:test";
import { AcpClientRequests } from "./client-requests";
import { errorResponse, successResponse, type JsonRpcNotificationMessage, type JsonRpcRequestMessage } from "./jsonrpc";

function harness(): { requests: AcpClientRequests; sent: JsonRpcRequestMessage[] } {
  const sent: JsonRpcRequestMessage[] = [];
  let n = 0;
  const requests = new AcpClientRequests({
    send: (message) => {
      sent.push(message);
    },
    idSeq: () => `${n++}`,
  });
  return { requests, sent };
}

describe("AcpClientRequests", () => {
  test("an answered request resolves with its result", async () => {
    const { requests, sent } = harness();
    const pending = requests.request("session/request_permission", { sessionId: "s1" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.method).toBe("session/request_permission");
    expect(requests.pendingCount).toBe(1);

    requests.resolve(successResponse(sent[0]!.id, { outcome: { outcome: "cancelled" } }));
    expect(await pending).toEqual({ kind: "result", result: { outcome: { outcome: "cancelled" } } });
    expect(requests.pendingCount).toBe(0);
  });

  test("an error answer resolves as an error, not a throw", async () => {
    const { requests, sent } = harness();
    const pending = requests.request("session/request_permission", {});
    requests.resolve(errorResponse(sent[0]!.id, { code: -32601, message: "Method not found" }));
    const outcome = await pending;
    expect(outcome.kind).toBe("error");
    expect(outcome.kind === "error" ? outcome.error.code : undefined).toBe(-32601);
  });

  test("close settles everything still open, and nothing is left pending", async () => {
    const { requests } = harness();
    const first = requests.request("session/request_permission", {});
    const second = requests.request("session/request_permission", {});
    requests.close("stdin ended");
    expect(await first).toEqual({ kind: "closed", reason: "stdin ended" });
    expect(await second).toEqual({ kind: "closed", reason: "stdin ended" });
    expect(requests.pendingCount).toBe(0);
  });

  test("after close a new request answers immediately and writes nothing", async () => {
    const { requests, sent } = harness();
    requests.close("stdin ended");
    expect(await requests.request("session/request_permission", {})).toEqual({
      kind: "closed",
      reason: "stdin ended",
    });
    expect(sent).toHaveLength(0);
  });

  test("a response nobody asked for is reported, not swallowed into a pending slot", () => {
    const { requests } = harness();
    expect(requests.resolve(successResponse("not-ours", {}))).toBe(false);
    expect(requests.resolve(successResponse(null, {}))).toBe(false);
  });

  test("a duplicate answer to the same id is refused the second time", async () => {
    const { requests, sent } = harness();
    const pending = requests.request("session/request_permission", {});
    expect(requests.resolve(successResponse(sent[0]!.id, { first: true }))).toBe(true);
    expect(requests.resolve(successResponse(sent[0]!.id, { second: true }))).toBe(false);
    expect(await pending).toEqual({ kind: "result", result: { first: true } });
  });

  test("a write that throws settles the request instead of stranding it", async () => {
    const requests = new AcpClientRequests({
      send: () => {
        throw new Error("EPIPE");
      },
      idSeq: () => "x",
    });
    const outcome = await requests.request("session/request_permission", {});
    expect(outcome.kind).toBe("closed");
    expect(requests.pendingCount).toBe(0);
  });
});

// External child channel §7.3: a child's permission request keryx withdraws (timeout, child stopped) must close
// the dialog it raised, so the client is told with `$/cancel_request`. Before, `cancel` settled it only locally.
test("withdraw settles one request as closed and tells the client with $/cancel_request; a crossing answer is dropped quietly", async () => {
  const sent: JsonRpcRequestMessage[] = [];
  const notices: JsonRpcNotificationMessage[] = [];
  let n = 0;
  const requests = new AcpClientRequests({ send: (m) => void sent.push(m), notify: (m) => void notices.push(m), idSeq: () => `${n++}` });
  const withdrawn = requests.request("session/request_permission", { sessionId: "s1" });
  const other = requests.request("session/request_permission", { sessionId: "s1" });
  const id = String(sent[0]!.id);

  expect(requests.withdraw(id, "the child was stopped")).toBe(true);
  expect(await withdrawn).toEqual({ kind: "closed", reason: "the child was stopped" });
  expect(notices).toEqual([{ jsonrpc: "2.0", method: "$/cancel_request", params: { requestId: id } }]);
  expect(requests.pendingCount).toBe(1);

  // The client's answer was already on its way: claimed (not unsolicited), once.
  expect(requests.resolve(successResponse(id, { outcome: { outcome: "cancelled" } }))).toBe(true);
  expect(requests.resolve(successResponse(id, { outcome: { outcome: "cancelled" } }))).toBe(false);
  // Nothing pending under that id any more: nothing is sent.
  expect(requests.withdraw(id, "again")).toBe(false);
  expect(notices).toHaveLength(1);

  requests.resolve(successResponse(sent[1]!.id, { ok: true }));
  expect(await other).toEqual({ kind: "result", result: { ok: true } });
});

// Review r1 F-034 (owner decision 2026-12-16): the answer to a send keryx stopped waiting for is not dropped silently.
// The withdrawer may ask to hear it; one that did not ask is claimed quietly, as before.
test("F-034: a late answer to a withdrawn request reaches the withdrawer that asked for it, once, result or error", async () => {
  const sent: JsonRpcRequestMessage[] = [];
  let n = 0;
  const requests = new AcpClientRequests({ send: (m) => void sent.push(m), notify: () => undefined, idSeq: () => `${n++}` });
  const heard: unknown[] = [];
  void requests.request("_keryx/assistant/send_to_project", { project: "/work/alpha" });
  void requests.request("_keryx/assistant/send_to_project", { project: "/work/beta" });
  void requests.request("session/request_permission", {});
  const [result, error, quiet] = sent.map((m) => String(m.id));

  expect(requests.withdraw(result!, "the wait ran out", (late) => heard.push(late))).toBe(true);
  expect(requests.withdraw(error!, "the turn was cancelled", (late) => heard.push(late))).toBe(true);
  expect(requests.withdraw(quiet!, "the child was stopped")).toBe(true);

  expect(requests.resolve(successResponse(result!, { opened: true, sessionId: "p-1" }))).toBe(true);
  expect(requests.resolve(errorResponse(error!, { code: -32000, message: "whether it was sent is unknown" }))).toBe(true);
  expect(requests.resolve(successResponse(quiet!, { outcome: { outcome: "cancelled" } }))).toBe(true);
  expect(heard).toEqual([
    { kind: "result", result: { opened: true, sessionId: "p-1" } },
    { kind: "error", error: { code: -32000, message: "whether it was sent is unknown" } },
  ]);
  // A second answer to the same id is unsolicited, and nobody hears it again.
  expect(requests.resolve(successResponse(result!, { opened: true }))).toBe(false);
  expect(heard).toHaveLength(2);
});

// Review r2 highload F-001: a withdrawn entry holds the withdrawer's listener until a late answer; the host may never
// answer, so a closed connection releases it and a still-open one forgets it after a bound.
test("close forgets the withdrawn requests and their listeners; a later answer is unsolicited", () => {
  const sent: JsonRpcRequestMessage[] = [];
  let n = 0;
  const requests = new AcpClientRequests({ send: (m) => void sent.push(m), notify: () => undefined, idSeq: () => `${n++}` });
  const heard: unknown[] = [];
  void requests.request("_keryx/assistant/send_to_project", { project: "/work/alpha" });
  const id = String(sent[0]!.id);
  requests.withdraw(id, "the turn was cancelled", (late) => heard.push(late));
  expect(requests.withdrawnCount).toBe(1);

  requests.close("the connection ended");
  expect(requests.withdrawnCount).toBe(0);
  expect(requests.resolve(successResponse(id, { opened: true, sessionId: "p-1" }))).toBe(false);
  expect(heard).toEqual([]);
});

test("a withdrawn request nobody answers is forgotten after its time to live", async () => {
  const sent: JsonRpcRequestMessage[] = [];
  let n = 0;
  const requests = new AcpClientRequests({ send: (m) => void sent.push(m), notify: () => undefined, idSeq: () => `${n++}`, withdrawnTtlMs: 20 });
  const heard: unknown[] = [];
  void requests.request("_keryx/assistant/send_to_project", {});
  const id = String(sent[0]!.id);
  requests.withdraw(id, "the wait ran out", (late) => heard.push(late));
  expect(requests.withdrawnCount).toBe(1);

  const end = Date.now() + 2_000;
  while (requests.withdrawnCount > 0) {
    if (Date.now() > end) throw new Error("the withdrawn entry was not forgotten within its time to live");
    await Bun.sleep(5);
  }
  expect(requests.resolve(successResponse(id, { opened: true }))).toBe(false);
  expect(heard).toEqual([]);
});
