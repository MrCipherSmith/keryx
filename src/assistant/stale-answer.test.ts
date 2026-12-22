// R10, AC12: an answer for a request whose session state changed is dropped, the row is marked
// `dropped`, and the request is asked again.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { requestStatus, resolveRequest, submitRequest } from "./broker";
import { listDecisions } from "./journal";
import { dropIfStale, isStale } from "./stale";
import type { AssistantRequest } from "./types";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-stale-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const row = (id: string, ref = "state-1"): AssistantRequest => ({
  id,
  sessionId: "s1",
  project: "/work/app",
  class: "read-only-tool",
  kind: "read",
  tool: "read_file",
  args: {},
  reason: "r",
  raisedAt: "2026-12-14T10:00:00.000Z",
  sessionStateRef: ref,
});

describe("isStale", () => {
  test("same ref is fresh, a different or missing ref is stale", () => {
    expect(isStale(row("a"), "state-1")).toBe(false);
    expect(isStale(row("a"), "state-2")).toBe(true);
    expect(isStale(row("a"), undefined)).toBe(true);
  });
});

describe("dropIfStale", () => {
  test("fresh: nothing changes and nothing is re-asked", () => {
    const request = row("fresh1");
    expect(submitRequest(request, dir)).toEqual({ ok: true });
    const asked: string[] = [];
    const result = dropIfStale(request, "state-1", { dir, reask: (r) => asked.push(r.id) });
    expect(result).toEqual({ stale: false });
    expect(asked).toEqual([]);
    expect(requestStatus("fresh1", dir)).toMatchObject({ ok: true, status: "pending" });
  });

  test("stale: the row is dropped without an answer and the request is asked again", () => {
    const request = row("old1");
    submitRequest(request, dir);
    const asked: AssistantRequest[] = [];
    const result = dropIfStale(request, "state-2", { dir, reask: (r) => asked.push(r) });
    expect(result).toEqual({ stale: true, dropped: true, reasked: true });
    expect(asked.map((r) => r.id)).toEqual(["old1"]);
    const status = requestStatus("old1", dir);
    expect(status).toMatchObject({ ok: true, status: "dropped" });
    if (status.ok) expect(status.resolution?.answer).toBeUndefined();
    // The drop is journaled like every other way the assistant gives up on a request.
    expect(listDecisions(dir)).toMatchObject([{ requestId: "old1", outcome: "dropped", decidedBy: "assistant", answer: null }]);
  });

  test("an answer that arrives after the drop cannot be applied", () => {
    const request = row("old2");
    submitRequest(request, dir);
    dropIfStale(request, "state-2", { dir });
    expect(resolveRequest("old2", { status: "answered", answer: { decision: "allow" }, decidedBy: "operator" }, dir)).toEqual({ ok: false, reason: "already-resolved" });
  });

  test("a row already resolved is not dropped and not re-asked", () => {
    const request = row("done1");
    submitRequest(request, dir);
    resolveRequest("done1", { status: "answered", answer: { decision: "deny" }, decidedBy: "operator" }, dir);
    const asked: string[] = [];
    const result = dropIfStale(request, "state-2", { dir, reask: (r) => asked.push(r.id) });
    expect(result).toEqual({ stale: true, dropped: false, reasked: false });
    expect(asked).toEqual([]);
    expect(listDecisions(dir)).toEqual([]);
  });

  test("a throwing reask does not undo the drop", () => {
    const request = row("old3");
    submitRequest(request, dir);
    const result = dropIfStale(request, "state-2", { dir, reask: () => { throw new Error("boom"); } });
    expect(result).toEqual({ stale: true, dropped: true, reasked: false });
    expect(requestStatus("old3", dir)).toMatchObject({ status: "dropped" });
  });
});
