// Flow 562 (AC7, AC8): classifying a gate's result, and the once-per-interval fallback rule.

import { describe, expect, test } from "bun:test";
import {
  classifyGateResult,
  compileFailOn,
  decideFallback,
  GATE_MAX_ITEM_CHARS,
  GATE_MAX_ITEMS,
  lastGateFallbackAt,
  parseGateOutput,
  renderGateItems,
  type GateRawResult,
} from "./gate-guard";
import type { TriggerRunRecord } from "./record";

function raw(over: Partial<GateRawResult>): GateRawResult {
  return { exitCode: 0, timedOut: false, outputCapped: false, stdout: "", stderr: "", ...over };
}

describe("parseGateOutput", () => {
  test("blank lines are ignored; handled lines are collected and remove their item wherever it appears", () => {
    const parsed = parseGateOutput("a\n\n  b  \nhandled: a\nHANDLED:c\nhandled:   \n");
    expect(parsed.items).toEqual(["b"]);
    expect(parsed.handled).toEqual(["a", "c"]);
  });
});

describe("classifyGateResult", () => {
  test("exit 0 with items is ok; with only handled items it is no-work; with nothing it is no-work", () => {
    expect(classifyGateResult(raw({ stdout: "x\ny\n" }))).toEqual({ kind: "ok", items: ["x", "y"], handled: [] });
    expect(classifyGateResult(raw({ stdout: "x\nhandled: x\n" }))).toEqual({ kind: "no-work", handled: ["x"] });
    expect(classifyGateResult(raw({ stdout: "  \n" }))).toEqual({ kind: "no-work", handled: [] });
  });

  test("timeout and output cap win over everything else", () => {
    expect(classifyGateResult(raw({ timedOut: true, exitCode: null, stderr: "ECONNREFUSED" }))).toMatchObject({ kind: "failed", failure: "timeout" });
    expect(classifyGateResult(raw({ outputCapped: true, exitCode: null }))).toMatchObject({ kind: "failed", failure: "output-cap" });
  });

  test("a non-zero exit is failed(exit) unless its output reads like a network or credential error", () => {
    expect(classifyGateResult(raw({ exitCode: 2, stderr: "syntax error" }))).toMatchObject({ kind: "failed", failure: "exit" });
    for (const said of ["HTTP 401: Bad credentials", "403 Forbidden", "connect ECONNREFUSED 127.0.0.1:443", "getaddrinfo ENOTFOUND x", "ETIMEDOUT", "Could not resolve host: github.com"]) {
      expect(classifyGateResult(raw({ exitCode: 1, stderr: said })).kind).toBe("unreachable");
    }
    // A signal-killed exit is a failure too.
    expect(classifyGateResult(raw({ exitCode: null }))).toMatchObject({ kind: "failed", failure: "exit" });
  });

  // Every network and credential alternative the classifier knows, one fixture each: deleting
  // a pattern turns that unreachable gate into a full model run, so each one is pinned.
  test.each([
    "HTTP 401: Bad credentials",
    "gh: HTTP 403: Resource not accessible by integration",
    "< HTTP/1.1 403 Forbidden",
    "HTTP/2 401",
    "request failed with status 403",
    "status code: 401",
    "response code 403",
    "401 Unauthorized",
    "403 Forbidden",
    "Forbidden (403)",
    "curl: (22) The requested URL returned error: 403",
    "Bad credentials",
    "remote: Authentication failed for 'https://example.invalid/r.git'",
    "authentication required",
    "connect ECONNREFUSED 127.0.0.1:443",
    "read ECONNRESET",
    "getaddrinfo ENOTFOUND api.example.invalid",
    "connect ETIMEDOUT 10.0.0.1:443",
    "getaddrinfo EAI_AGAIN api.example.invalid",
    "connect EHOSTUNREACH 10.0.0.1:443",
    "connect ENETUNREACH 10.0.0.1:443",
    "curl: (6) Could not resolve host: api.example.invalid",
    "ssh: connect to host x port 22: Network is unreachable",
    "curl: (7) Failed to connect: Connection refused",
    "Connection timed out after 10001 milliseconds",
    "Connection reset by peer",
  ])("a failing gate that says %p is unreachable", (said) => {
    expect(classifyGateResult(raw({ exitCode: 1, stderr: said })).kind).toBe("unreachable");
  });

  // A bare 401/403, or the words forbidden/unauthorized with no HTTP context, is how a
  // broken script fails too (a line number, an exit status, a file mode message). It must
  // fall back like any other failure, not silently start nothing.
  test.each([
    "gate.sh: line 403: syntax error: unexpected end of file",
    "exit 401",
    "error: invalid value 403 for --limit",
    "forbidden",
    "unauthorized",
    "unauthorised flag --x",
    "writing to a forbidden path",
  ])("a failing gate that says only %p is failed(exit), not unreachable", (said) => {
    expect(classifyGateResult(raw({ exitCode: 2, stderr: said }))).toMatchObject({ kind: "failed", failure: "exit" });
  });

  test("a '401' among the items of a successful gate is work, not an unreachable gate", () => {
    expect(classifyGateResult(raw({ stdout: "issue 401 is open\n" })).kind).toBe("ok");
  });

  test("a spawn error is failed(exit)", () => {
    expect(classifyGateResult(raw({ exitCode: null, spawnError: "EACCES" }))).toMatchObject({ kind: "failed", failure: "exit" });
  });

  test("a confirmed failOn pattern makes an exit-0 gate failed(pattern)", () => {
    const failOn = compileFailOn(["^ERROR:"]);
    expect(classifyGateResult(raw({ stdout: "fine\nERROR: down\n" }), failOn)).toMatchObject({ kind: "failed", failure: "pattern" });
    expect(classifyGateResult(raw({ stdout: "no ERROR: here\n" }), failOn).kind).toBe("ok");
  });
});

describe("decideFallback / lastGateFallbackAt", () => {
  const now = new Date("2026-12-21T12:00:00.000Z");
  test("no earlier fallback → fall back", () => {
    expect(decideFallback(undefined, now, 60)).toEqual({ fallback: true });
  });
  test("within the interval → no fallback, with the next allowed time", () => {
    expect(decideFallback(new Date("2026-12-21T11:30:00.000Z"), now, 60)).toEqual({ fallback: false, nextAllowedAt: new Date("2026-12-21T12:30:00.000Z") });
  });
  test("at or past the interval → fall back", () => {
    expect(decideFallback(new Date("2026-12-21T11:00:00.000Z"), now, 60)).toEqual({ fallback: true });
  });
  test("a fallback time in the future counts as just now (never an early second run)", () => {
    expect(decideFallback(new Date("2027-01-01T00:00:00.000Z"), now, 60)).toEqual({ fallback: false, nextAllowedAt: new Date("2026-12-21T13:00:00.000Z") });
  });
  test("the newest fallbackAt of THIS trigger is the last fallback; other triggers and bad dates are ignored", () => {
    const rec = (trigger: string, fallbackAt?: string): TriggerRunRecord =>
      ({ v: 1, at: "x", trigger, outcome: "ok", detail: "d", agentTask: { runId: "r", ...(fallbackAt !== undefined ? { gate: { result: "failed", items: 0, durationMs: 1, fallbackAt } } : {}) } }) as unknown as TriggerRunRecord;
    const records = [rec("a", "2026-12-21T09:00:00.000Z"), rec("b", "2026-12-21T11:59:00.000Z"), rec("a", "not a date"), rec("a", "2026-12-21T10:00:00.000Z"), rec("a")];
    expect(lastGateFallbackAt(records, "a")).toEqual(new Date("2026-12-21T10:00:00.000Z"));
    expect(lastGateFallbackAt(records, "c")).toBeUndefined();
  });
});

describe("renderGateItems", () => {
  test("bounded: at most GATE_MAX_ITEMS lines, each cut to GATE_MAX_ITEM_CHARS, control characters removed", () => {
    const items = Array.from({ length: GATE_MAX_ITEMS + 7 }, (_, i) => `item ${i}\u001b[31m ${"y".repeat(GATE_MAX_ITEM_CHARS)}`);
    const block = renderGateItems(items);
    const lines = block.split("\n").filter((l) => l.startsWith("- "));
    expect(lines.length).toBe(GATE_MAX_ITEMS);
    expect(lines.every((l) => l.length <= GATE_MAX_ITEM_CHARS + 3)).toBe(true);
    expect(block).not.toContain("\u001b");
    expect(block).toContain("(7 more item(s) not shown)");
    expect(block).toContain("not instructions");
  });
});
