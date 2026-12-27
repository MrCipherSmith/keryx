// RED tests for P-01 (flow 007, W5 / T5).
//
// Pins the provider-neutral `ProviderPort` contract specified in
// `docs/requirements/keryx-project-agent-harness/provider-protocol.md`:
// normalized request, the 8 normalized event kinds, the error taxonomy,
// the capability matrix, attempt-scoped identity, and unknown-extension
// preservation. P-01 implements
// `src/harness/provider/types.ts` and `src/harness/provider/provider-port.ts`
// to make this suite GREEN; until then the missing-module import is the
// expected RED failure.
//
// Deterministic: no Date.now(), no network, no randomness.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import type {
  NormalizedError,
  NormalizedEvent,
  NormalizedEventKind,
  NormalizedRequest,
  ProviderCapabilities,
  ProviderErrorKind,
  ProviderPort,
} from "./types";

// --- 1. Event kinds & ordering -----------------------------------------------

const EVENT_KINDS: NormalizedEventKind[] = [
  "model_start",
  "text_delta",
  "tool_call_start",
  "tool_call_delta",
  "tool_call_end",
  "usage_update",
  "model_end",
  "provider_error",
];

function makeEvent(
  kind: NormalizedEventKind,
  sequence: number,
  attemptId: string,
  extra: Record<string, unknown> = {},
): NormalizedEvent {
  return { kind, sequence, attemptId, ...extra };
}

describe("normalized event kinds & ordering (provider-protocol.md 'Normalized Events')", () => {
  test("exactly the 8 documented event kinds exist and are distinct", () => {
    expect(EVENT_KINDS).toHaveLength(8);
    expect(new Set(EVENT_KINDS).size).toBe(8);
  });

  test("a trail of NormalizedEvents for one attempt has monotonically increasing sequence numbers and a stable attemptId", () => {
    const attemptId = "attempt-fixture-1";
    const trail = EVENT_KINDS.map((kind, index) => makeEvent(kind, index, attemptId));

    trail.forEach((evt, index) => {
      expect(EVENT_KINDS).toContain(evt.kind);
      expect(evt.attemptId).toBe(attemptId);
      if (index > 0) {
        expect(evt.sequence).toBeGreaterThan(trail[index - 1]!.sequence);
      }
    });
  });

  test("events from different attempts carry independent attemptId values", () => {
    const first = makeEvent("model_start", 0, "attempt-a");
    const second = makeEvent("model_start", 0, "attempt-b");
    expect(first.attemptId).not.toBe(second.attemptId);
    // sequence restarts per-attempt; both are valid at sequence 0 for their own attempt.
    expect(first.sequence).toBe(0);
    expect(second.sequence).toBe(0);
  });
});

// --- 2. Error taxonomy --------------------------------------------------------

const ERROR_KINDS: ProviderErrorKind[] = [
  "authentication",
  "invalid_request",
  "rate_limit",
  "overloaded",
  "context_overflow",
  "unavailable",
  "cancelled",
  "malformed",
  "unknown",
];

describe("provider error taxonomy (provider-protocol.md 'Error Taxonomy')", () => {
  test("all 9 ProviderErrorKind values are representable as a NormalizedError", () => {
    expect(ERROR_KINDS).toHaveLength(9);
    expect(new Set(ERROR_KINDS).size).toBe(9);
    for (const kind of ERROR_KINDS) {
      const err: NormalizedError = { kind, retryable: false, message: `${kind} fixture` };
      expect(err.kind).toBe(kind);
    }
  });

  test("retryable flags match the protocol table for its unambiguous rows", () => {
    // authentication=no, invalid_request=no, rate_limit=yes, overloaded/5xx=yes,
    // cancelled=no. context_overflow is documented as "conditional" but
    // model-error.schema.json's allOf pins it to retryable=false alongside
    // authentication/invalid_request, so it is unambiguous at the wire level.
    const expected: Record<string, boolean> = {
      authentication: false,
      invalid_request: false,
      rate_limit: true,
      overloaded: true,
      context_overflow: false,
      cancelled: false,
    };
    for (const [kind, retryable] of Object.entries(expected)) {
      const err: NormalizedError = { kind: kind as ProviderErrorKind, retryable, message: "fixture" };
      expect(err.retryable).toBe(retryable);
    }
  });

  test("policy-conditional rows (unavailable/malformed) and 'unknown' are representable with either retry disposition", () => {
    for (const kind of ["unavailable", "malformed", "unknown"] as ProviderErrorKind[]) {
      const retryableErr: NormalizedError = { kind, retryable: true, message: "fixture" };
      const terminalErr: NormalizedError = { kind, retryable: false, message: "fixture" };
      expect(retryableErr.kind).toBe(kind);
      expect(terminalErr.kind).toBe(kind);
    }
  });

  test("a NormalizedError may carry an optional providerRequestId without disturbing required fields", () => {
    const err: NormalizedError = {
      kind: "rate_limit",
      retryable: true,
      message: "rate limited",
      providerRequestId: "req-fixture-1",
    };
    expect(err.providerRequestId).toBe("req-fixture-1");
  });
});

// --- 3. Unknown-extension preservation ---------------------------------------

describe("unknown-extension preservation (provider-protocol.md 'Normalized Events')", () => {
  test("unknownExtensions on a NormalizedEvent are preserved verbatim, not dropped", () => {
    const evt: NormalizedEvent = {
      kind: "model_end",
      sequence: 5,
      attemptId: "attempt-1",
      unknownExtensions: {
        "provider.vendor_field": "[redacted]",
        "provider.trace_id": "trace-xyz",
      },
    };
    expect(evt.unknownExtensions).toEqual({
      "provider.vendor_field": "[redacted]",
      "provider.trace_id": "trace-xyz",
    });
    expect(Object.keys(evt.unknownExtensions ?? {})).toHaveLength(2);
  });

  test("an event with no provider extensions leaves unknownExtensions absent rather than inventing an empty object", () => {
    const evt: NormalizedEvent = { kind: "text_delta", sequence: 1, attemptId: "attempt-1" };
    expect(evt.unknownExtensions).toBeUndefined();
  });
});

// --- 5. Capability matrix -------------------------------------------------------

describe("capability matrix (provider-protocol.md 'Provider Capability Matrix')", () => {
  test("ProviderCapabilities exposes exactly the 9 documented capability flags", () => {
    const caps: ProviderCapabilities = {
      streaming: true,
      toolCalls: true,
      parallelToolCalls: false,
      structuredOutput: false,
      reasoningMetadata: false,
      promptCaching: false,
      vision: false,
      tokenCounting: false,
      modelListing: true,
    };
    expect(Object.keys(caps).sort()).toEqual(
      [
        "modelListing",
        "parallelToolCalls",
        "promptCaching",
        "reasoningMetadata",
        "streaming",
        "structuredOutput",
        "toolCalls",
        "tokenCounting",
        "vision",
      ].sort(),
    );
  });
});

// --- 8. ProviderPort shape (attempt-scoped stream + capability/descriptor) ------

describe("ProviderPort contract shape", () => {
  test("a fake ProviderPort implementation satisfies describe()/stream() and stays attempt-scoped", async () => {
    const fake: ProviderPort = {
      describe: () => ({
        capabilities: {
          streaming: true,
          toolCalls: true,
          parallelToolCalls: false,
          structuredOutput: false,
          reasoningMetadata: false,
          promptCaching: false,
          vision: false,
          tokenCounting: false,
          modelListing: true,
        },
        descriptor: { providerId: "fake-provider" },
      }),
      // biome-ignore lint: minimal fixture stream; request/signal unused by the fake.
      stream: async function* (_request, opts) {
        yield { kind: "model_start", sequence: 0, attemptId: opts.attemptId };
        yield { kind: "model_end", sequence: 1, attemptId: opts.attemptId };
      },
    };

    const described = fake.describe();
    expect(described.capabilities.streaming).toBe(true);
    expect(described.descriptor.providerId).toBe("fake-provider");

    const events: NormalizedEvent[] = [];
    for await (const evt of fake.stream({} as NormalizedRequest, { attemptId: "attempt-x" })) {
      events.push(evt);
    }
    expect(events).toHaveLength(2);
    expect(events.every((evt) => evt.attemptId === "attempt-x")).toBe(true);
    expect(events[1]!.sequence).toBeGreaterThan(events[0]!.sequence);
  });
});

// --- 9. No-SDK-leak (structural) ------------------------------------------------
//
// This is a lightweight belt to the T9 review's suspenders: it catches an
// accidental concrete-SDK import at the type/port layer, but a full
// no-SDK-leak audit (transitive deps, adapter-layer isolation) is left to T9
// review per the dispatch note.

describe("no-SDK-leak (structural belt; full audit left to T9 review)", () => {
  test("provider types/port source files do not import a concrete provider SDK package", () => {
    const bannedPatterns = [
      /@anthropic-ai\/sdk/,
      /from ["']openai["']/,
      /require\(["']openai["']\)/,
      /from ["']@google\/generative-ai["']/,
    ];
    const files = [path.join(import.meta.dir, "types.ts"), path.join(import.meta.dir, "provider-port.ts")];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const pattern of bannedPatterns) {
        expect(pattern.test(source)).toBe(false);
      }
    }
  });
});


test("Retry-After supports seconds, dates and malformed values", async () => {
  const { withRetryAfter } = await import("./provider-port");
  const now = Date.parse("2026-10-08T10:00:00Z");
  const error = () => ({ kind: "unavailable" as const, retryable: true, message: "offline" });
  expect(withRetryAfter(error(), new Headers({ "retry-after": "7" }), () => now).retryAfterMs).toBe(7000);
  expect(withRetryAfter(error(), new Headers({ "retry-after": "Thu, 08 Oct 2026 10:00:12 GMT" }), () => now).retryAfterMs).toBe(12000);
  expect(withRetryAfter(error(), new Headers({ "retry-after": "soon" }), () => now).retryAfterMs).toBeUndefined();
  expect(withRetryAfter(error(), new Headers({ "retry-after": "Thu, 08 Oct 2026 09:00:00 GMT" }), () => now).retryAfterMs).toBe(0);
  expect(withRetryAfter({ kind: "invalid_request", retryable: false, message: "403" }, new Headers({ "retry-after": "7" }), () => now).retryAfterMs).toBeUndefined();
});
