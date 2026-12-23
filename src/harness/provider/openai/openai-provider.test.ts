// Tests for `OpenAiProvider` (flow 183, T6 / AC1, AC4, AC5, AC6).
//
// AC1 in this flow is explicitly "not fully met" (no `OPENAI_API_KEY` in this
// environment — see `.metaproject/flows/183-.../acceptance-criteria.md`): this
// suite verifies build/stream/normalize behavior against `.SYNTHETIC.`-
// caveated fixtures hand-authored from live-researched OpenAI Responses API
// documentation (see each fixture's own header comment and
// `fixtures/provider-breadth/openai/manifest.json`), NOT a real API call.
//
// Mirrors `AnthropicProvider`'s test structure/conventions
// (`../anthropic/anthropic-provider.test.ts`): offline, deterministic,
// `fetch` always injected, never touches the global.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import type { OpenAiCapabilityGrant, OpenAiProviderDeps } from "./openai-provider";
import { OpenAiProvider } from "./openai-provider";
import type { NormalizedEvent, NormalizedEventKind, NormalizedRequest, StreamOptions } from "../types";

const TEXT_FIXTURE_PATH = path.join(import.meta.dir, "fixtures", "text-stream.SYNTHETIC.sse");
const TOOL_FIXTURE_PATH = path.join(import.meta.dir, "fixtures", "tool-call-stream.SYNTHETIC.sse");
const ERROR_FIXTURE_PATH = path.join(import.meta.dir, "fixtures", "error-context-overflow.SYNTHETIC.sse");

/** A credential value distinctive enough that any leak is unambiguous. */
const API_KEY = "sk-openai-test-DO-NOT-LEAK-0000000000000000";

function loadFixtureText(fixturePath: string): string {
  return readFileSync(fixturePath, "utf8");
}

function buildRequest(requestId: string): NormalizedRequest {
  return {
    providerId: "openai",
    modelId: "gpt-4.1",
    systemInstruction: "fixture system instruction",
    messages: [{ role: "user", content: "What is the weather in New York?" }],
    tools: [
      {
        name: "get_weather",
        description: "Get the weather for a location.",
        inputSchema: { type: "object", properties: { location: { type: "string" } }, required: ["location"] },
      },
    ],
    budget: { maxOutputTokens: 1024, runReservation: 1024 },
    stream: true,
    requestId,
    parentRunId: "run-fixture",
  };
}

function validGrant(baseUrl?: string): OpenAiCapabilityGrant {
  return baseUrl === undefined ? { network: true, apiKey: API_KEY } : { network: true, apiKey: API_KEY, baseUrl };
}

interface CapturedCall {
  input: RequestInfo | URL;
  init?: RequestInit;
}

function makeFetchMock(handler: (call: CapturedCall) => Response | Promise<Response>): {
  fetch: typeof fetch;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fn = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const call: CapturedCall = init === undefined ? { input } : { input, init };
    calls.push(call);
    return handler(call);
  };
  return { fetch: fn as unknown as typeof fetch, calls };
}

function makeFixtureFetchMock(fixturePath: string): { fetch: typeof fetch; calls: CapturedCall[] } {
  return makeFetchMock(
    () =>
      new Response(loadFixtureText(fixturePath), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
  );
}

async function collectEvents(iterable: AsyncIterable<NormalizedEvent>): Promise<NormalizedEvent[]> {
  const events: NormalizedEvent[] = [];
  for await (const evt of iterable) {
    events.push(evt);
  }
  return events;
}

function kinds(events: NormalizedEvent[]): NormalizedEventKind[] {
  return events.map((evt) => evt.kind);
}

// --- AC1: normalization against SYNTHETIC fixtures --------------------------

describe("AC1 — clean text-stream SYNTHETIC fixture normalizes to the exact NormalizedEventKind sequence", () => {
  test("stream() yields model_start, 2x text_delta, usage_update, model_end", async () => {
    const { fetch: fetchMock, calls } = makeFixtureFetchMock(TEXT_FIXTURE_PATH);
    const deps: OpenAiProviderDeps = { fetch: fetchMock, grant: validGrant() };
    const provider = new OpenAiProvider(deps);
    const request = buildRequest("request-text");
    const opts: StreamOptions = { attemptId: "attempt-text" };

    const events = await collectEvents(provider.stream(request, opts));

    expect(kinds(events)).toEqual(["model_start", "text_delta", "text_delta", "usage_update", "model_end"]);
    events.forEach((evt, index) => {
      expect(evt.sequence).toBe(index);
      expect(evt.attemptId).toBe("attempt-text");
    });

    expect(events[1]).toMatchObject({ kind: "text_delta", text: "The weather in " });
    expect(events[2]).toMatchObject({ kind: "text_delta", text: "NYC is sunny." });

    const usageEvent = events[3]!;
    // Flow 354 (L-11): the fixture reports `input_tokens_details.cached_tokens: 0`
    // explicitly (a real reported value, not an absent field), so `cacheReadTokens`
    // is `0`, not omitted — see the dedicated L-11 describe block below for the
    // "genuinely absent -> omitted" case.
    expect(usageEvent.usage).toEqual({ inputTokens: 25, outputTokens: 9, totalTokens: 34, cacheReadTokens: 0, exact: true });

    // Wire-request shape (Responses API, POST /v1/responses, stream:true).
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(String(call.input).endsWith("/v1/responses")).toBe(true);
    expect(call.init?.method).toBe("POST");
    const headers = new Headers(call.init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
    expect(headers.get("content-type")).toBe("application/json");
    const body = JSON.parse(String(call.init?.body)) as Record<string, unknown>;
    expect(body.stream).toBe(true);
    expect(body.model).toBe("gpt-4.1");
    // instructions carries systemInstruction, NOT folded into input[].
    expect(body.instructions).toBe("fixture system instruction");
    // AC3 (flow 268 T6): the Responses payload carries the output token limit.
    expect(body.max_output_tokens).toBe(1024);
    expect(Array.isArray(body.input)).toBe(true);
    const inputArray = body.input as Record<string, unknown>[];
    expect(inputArray[0]).toMatchObject({ type: "message", role: "user" });
  });
});

// flow 268 (AC4-equivalent for the native Responses API adapter)
describe("flow 268 — max_output_tokens/temperature reach the Responses API payload", () => {
  test("a configured budget.maxOutputTokens/options.temperature serializes as max_output_tokens/temperature", async () => {
    const { fetch: fetchMock, calls } = makeFixtureFetchMock(TEXT_FIXTURE_PATH);
    const provider = new OpenAiProvider({ fetch: fetchMock, grant: validGrant() });
    const request: NormalizedRequest = {
      ...buildRequest("request-model-params"),
      budget: { maxOutputTokens: 4096, runReservation: 4096 },
      options: { temperature: 0.2 },
    };
    await collectEvents(provider.stream(request, { attemptId: "attempt-model-params" }));

    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.max_output_tokens).toBe(4096);
    expect(body.temperature).toBe(0.2);
  });

  test("byte-identical when unconfigured: max_output_tokens is still 1024, no temperature key at all", async () => {
    const { fetch: fetchMock, calls } = makeFixtureFetchMock(TEXT_FIXTURE_PATH);
    const provider = new OpenAiProvider({ fetch: fetchMock, grant: validGrant() });
    const request = buildRequest("request-model-params-default");
    await collectEvents(provider.stream(request, { attemptId: "attempt-model-params-default" }));

    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.max_output_tokens).toBe(1024);
    expect("temperature" in body).toBe(false);
  });
});

// L-10 (flow 354, AC2): a live probe against the ChatGPT-subscription
// Responses endpoint (recorded in the flow journal, 2026-09-28, model
// `gpt-6-luna`) returned HTTP 400 "Unsupported parameter: max_output_tokens"
// with the field and HTTP 200 without it. The Codex branch's omission is
// therefore required; the native/API-key branch keeps sending it (test above).
describe("L-10 (flow 354) — the Codex (ChatGPT-subscription) branch deliberately omits max_output_tokens", () => {
  test("the Codex branch never sends max_output_tokens, regardless of budget.maxOutputTokens", async () => {
    const { fetch: fetchMock, calls } = makeFixtureFetchMock(TEXT_FIXTURE_PATH);
    const provider = new OpenAiProvider({ fetch: fetchMock, grant: validGrant(), codex: { accountId: "acct-fixture" } });
    const request: NormalizedRequest = {
      ...buildRequest("request-codex-max-output"),
      budget: { maxOutputTokens: 4096, runReservation: 4096 },
    };
    await collectEvents(provider.stream(request, { attemptId: "attempt-codex-max-output" }));

    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect("max_output_tokens" in body).toBe(false);
    // The rest of the Codex-only payload shape is unaffected by this decision.
    expect(body.store).toBe(false);
  });

  test("the native (API-key) branch is unaffected: max_output_tokens is still sent unconditionally", async () => {
    const { fetch: fetchMock, calls } = makeFixtureFetchMock(TEXT_FIXTURE_PATH);
    const provider = new OpenAiProvider({ fetch: fetchMock, grant: validGrant() });
    const request: NormalizedRequest = {
      ...buildRequest("request-native-max-output"),
      budget: { maxOutputTokens: 4096, runReservation: 4096 },
    };
    await collectEvents(provider.stream(request, { attemptId: "attempt-native-max-output" }));

    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
    expect(body.max_output_tokens).toBe(4096);
  });
});

test.each(["openai", "openai-codex"])("%s preserves optional function arguments in Responses requests", async (providerId) => {
  const { fetch: fetchMock, calls } = makeFixtureFetchMock(TEXT_FIXTURE_PATH);
  const provider = new OpenAiProvider({
    fetch: fetchMock,
    grant: validGrant(),
    ...(providerId === "openai-codex" ? { codex: { accountId: "acct-fixture" } } : {}),
  });
  const inputSchema = {
    type: "object",
    properties: { task: { type: "string" }, project: { type: "string" }, cwd: { type: "string" } },
    required: ["task"],
    additionalProperties: false,
  };
  const request = {
    ...buildRequest("optional-function-arguments"),
    providerId,
    tools: [{ name: "spawn_subagent", inputSchema }],
  };

  await collectEvents(provider.stream(request, { attemptId: "optional-function-arguments" }));

  const body = JSON.parse(String(calls[0]?.init?.body)) as Record<string, unknown>;
  expect(body.tools).toEqual([{ type: "function", name: "spawn_subagent", parameters: inputSchema, strict: false }]);
});

describe("AC1 — tool-call round-trip SYNTHETIC fixture normalizes correctly, keyed on call_id", () => {
  test("stream() yields tool_call_start/delta/end keyed by call_id (not the item's own id)", async () => {
    const { fetch: fetchMock } = makeFixtureFetchMock(TOOL_FIXTURE_PATH);
    const deps: OpenAiProviderDeps = { fetch: fetchMock, grant: validGrant() };
    const provider = new OpenAiProvider(deps);
    const request = buildRequest("request-tool");
    const opts: StreamOptions = { attemptId: "attempt-tool" };

    const events = await collectEvents(provider.stream(request, opts));

    expect(kinds(events)).toEqual([
      "model_start",
      "tool_call_start",
      "tool_call_delta",
      "tool_call_delta",
      "tool_call_end",
      "usage_update",
      "model_end",
    ]);

    // The item's own `id` (fc_fixture0000000000000001) is NEVER the correlation
    // key — only `call_id` (call_fixtureWeather0001) is.
    expect(events[1]).toMatchObject({
      kind: "tool_call_start",
      toolCallId: "call_fixtureWeather0001",
      toolName: "get_weather",
    });
    expect(events[2]).toMatchObject({ kind: "tool_call_delta", toolCallId: "call_fixtureWeather0001" });
    expect(events[3]).toMatchObject({ kind: "tool_call_delta", toolCallId: "call_fixtureWeather0001" });

    const endEvent = events[4]!;
    expect(endEvent.kind).toBe("tool_call_end");
    expect(endEvent.toolCallId).toBe("call_fixtureWeather0001");
    expect(JSON.parse(endEvent.input as string)).toEqual({ location: "New York, NY" });
  });
});

describe("temporary OpenAI overload 403", () => {
  const message = "Our servers are currently overloaded. Please try again later.";
  for (const body of [JSON.stringify({ error: { message } }), JSON.stringify({ message }), JSON.stringify({ detail: message }), message, "Forbidden", JSON.stringify({ message: `Access denied: ${message}` })]) {
    test(`classifies 403 body: ${body}`, async () => {
      const { fetch: fetchMock } = makeFetchMock(() => new Response(body, { status: 403 }));
      const provider = new OpenAiProvider({ fetch: fetchMock, grant: validGrant() });
      const events = await collectEvents(provider.stream(buildRequest("overload"), { attemptId: "overload" }));
      const temporary = body === message || [JSON.stringify({ error: { message } }), JSON.stringify({ message }), JSON.stringify({ detail: message })].includes(body);
      expect(events).toHaveLength(1);
      expect(events[0]?.error).toMatchObject({ kind: temporary ? "overloaded" : "invalid_request", retryable: temporary });
      if (temporary) expect(events[0]?.error).toMatchObject({ message, detail: { transientOverload403: true } });
      else expect(events[0]?.error?.detail).toBeUndefined();
    });
  }
});

test("OpenAI HTTP 404 is marked as model-not-found for safe routing fallback", async () => {
  const { fetch: fetchMock } = makeFetchMock(() => new Response(JSON.stringify({ error: { code: "model_not_found", message: "model not found" } }), { status: 404 }));
  const provider = new OpenAiProvider({ fetch: fetchMock, grant: validGrant() });
  const events = await collectEvents(provider.stream(buildRequest("missing-model"), { attemptId: "missing-model" }));
  expect(events[0]?.error).toMatchObject({ kind: "invalid_request", retryable: false, detail: { modelNotFound: true } });
});

test("OpenAI generic HTTP 404 does not authorize model fallback", async () => {
  const { fetch: fetchMock } = makeFetchMock(() => new Response(JSON.stringify({ error: { message: "route not found" } }), { status: 404 }));
  const provider = new OpenAiProvider({ fetch: fetchMock, grant: validGrant() });
  const events = await collectEvents(provider.stream(buildRequest("missing-route"), { attemptId: "missing-route" }));
  expect(events[0]?.error).toMatchObject({ kind: "invalid_request", retryable: false });
  expect(events[0]?.error?.detail?.modelNotFound).not.toBe(true);
});

describe("AC1 — the documented empty-message context-overflow bug never surfaces an empty string", () => {
  test("terminal error event with empty message + context_length_exceeded code -> classified, non-empty message", async () => {
    const { fetch: fetchMock } = makeFixtureFetchMock(ERROR_FIXTURE_PATH);
    const deps: OpenAiProviderDeps = { fetch: fetchMock, grant: validGrant() };
    const provider = new OpenAiProvider(deps);
    const request = buildRequest("request-error");
    const opts: StreamOptions = { attemptId: "attempt-error" };

    const events = await collectEvents(provider.stream(request, opts));

    expect(events).toHaveLength(1);
    const errorEvent = events[0]!;
    expect(errorEvent.kind).toBe("provider_error");
    expect(errorEvent.error?.kind).toBe("context_overflow");
    expect(errorEvent.error?.message.length).toBeGreaterThan(0);
    expect(errorEvent.error?.message).not.toBe("");
  });
});

// Review finding: response.failed/response.incomplete had zero coverage —
// every other terminal-event branch (response.completed, error) already had
// a dedicated test; these two did not.
describe("AC1 — response.incomplete and response.failed terminate as provider_error, not silently dropped", () => {
  test("response.incomplete (e.g. truncated by max_output_tokens) classifies per its error code", async () => {
    const sse = [
      'event: response.created\ndata: {"type":"response.created","sequence_number":0,"response":{"id":"resp_incomplete","status":"in_progress"}}\n\n',
      'event: response.incomplete\ndata: {"type":"response.incomplete","sequence_number":1,"response":{"id":"resp_incomplete","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"error":null}}\n\n',
    ].join("");
    const { fetch: fetchMock } = makeFetchMock(
      () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    const deps: OpenAiProviderDeps = { fetch: fetchMock, grant: validGrant() };
    const provider = new OpenAiProvider(deps);
    const events = await collectEvents(provider.stream(buildRequest("request-incomplete"), { attemptId: "attempt-incomplete" }));

    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe("provider_error");
    // No error.code on this shape -> falls through to "unknown", per the
    // adapter's own classification rule (code undefined/empty -> unknown).
    expect(events[0]!.error?.kind).toBe("unknown");
    expect(events[0]!.error?.message.length).toBeGreaterThan(0);
  });

  test("what an unfinished response used is reported before the error, and one that says nothing may still have been charged", async () => {
    const run = async (response: Record<string, unknown>) => {
      const sse = `event: response.incomplete\ndata: ${JSON.stringify({ type: "response.incomplete", sequence_number: 1, response })}\n\n`;
      const { fetch: fetchMock } = makeFetchMock(() => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }));
      return collectEvents(new OpenAiProvider({ fetch: fetchMock, grant: validGrant() }).stream(buildRequest("request-incomplete"), { attemptId: "a" }));
    };
    const used = await run({ status: "incomplete", usage: { input_tokens: 90, output_tokens: 1024, input_tokens_details: { cached_tokens: 40 } } });
    expect(used.map((event) => event.kind)).toEqual(["usage_update", "provider_error"]);
    expect(used[0]!.usage).toMatchObject({ inputTokens: 90, outputTokens: 1024, cacheReadTokens: 40 });
    expect((await run({ status: "incomplete" }))[0]!.error?.detail).toEqual({ maybeBilled: true });
  });

  test("response.failed with a real error code classifies as invalid_request, not silently dropped", async () => {
    const sse = [
      'event: response.created\ndata: {"type":"response.created","sequence_number":0,"response":{"id":"resp_failed","status":"in_progress"}}\n\n',
      'event: response.failed\ndata: {"type":"response.failed","sequence_number":1,"response":{"id":"resp_failed","status":"failed","error":{"code":"server_error","message":"internal error"}}}\n\n',
    ].join("");
    const { fetch: fetchMock } = makeFetchMock(
      () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    const deps: OpenAiProviderDeps = { fetch: fetchMock, grant: validGrant() };
    const provider = new OpenAiProvider(deps);
    const events = await collectEvents(provider.stream(buildRequest("request-failed"), { attemptId: "attempt-failed" }));

    expect(events).toHaveLength(1);
    expect(events[0]!.kind).toBe("provider_error");
    expect(events[0]!.error?.kind).toBe("invalid_request");
    expect(events[0]!.error?.message).toContain("internal error");
  });
});

// Flow 354 (L-11): `promptCaching: true` (this adapter's `describe()`) was
// advertised but `usage.input_tokens_details.cached_tokens` was never read —
// cache hits reached nobody. `cacheReadTokens` is a SUBSET of `inputTokens`
// (OpenAI bills a cache hit as a discounted input token, not an extra one).
describe("L-11 (flow 354) — usage.input_tokens_details.cached_tokens populates cacheReadTokens", () => {
  test("a response.completed usage payload with cached_tokens sets the normalized usage's cacheReadTokens", async () => {
    const sse = [
      'event: response.completed\ndata: {"type":"response.completed","sequence_number":0,"response":{"id":"resp_cached","status":"completed","usage":{"input_tokens":2000,"output_tokens":50,"total_tokens":2050,"input_tokens_details":{"cached_tokens":1200}}}}\n\n',
    ].join("");
    const { fetch: fetchMock } = makeFetchMock(
      () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    const deps: OpenAiProviderDeps = { fetch: fetchMock, grant: validGrant() };
    const provider = new OpenAiProvider(deps);
    const events = await collectEvents(provider.stream(buildRequest("request-cached"), { attemptId: "attempt-cached" }));

    const usageEvent = events.find((evt) => evt.kind === "usage_update");
    expect(usageEvent?.usage).toEqual({
      inputTokens: 2000,
      outputTokens: 50,
      totalTokens: 2050,
      cacheReadTokens: 1200,
      exact: true,
    });
  });

  test("no input_tokens_details on the wire leaves cacheReadTokens absent, not zero", async () => {
    const sse = [
      'event: response.completed\ndata: {"type":"response.completed","sequence_number":0,"response":{"id":"resp_no_cache","status":"completed","usage":{"input_tokens":25,"output_tokens":9,"total_tokens":34}}}\n\n',
    ].join("");
    const { fetch: fetchMock } = makeFetchMock(
      () => new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } }),
    );
    const deps: OpenAiProviderDeps = { fetch: fetchMock, grant: validGrant() };
    const provider = new OpenAiProvider(deps);
    const events = await collectEvents(provider.stream(buildRequest("request-no-cache"), { attemptId: "attempt-no-cache" }));

    const usageEvent = events.find((evt) => evt.kind === "usage_update");
    expect(usageEvent?.usage).toEqual({ inputTokens: 25, outputTokens: 9, totalTokens: 34, exact: true });
    expect(usageEvent?.usage?.cacheReadTokens).toBeUndefined();
  });
});

// --- AC4: SSRF/egress guard --------------------------------------------------

describe("AC4 — SSRF/egress guard denies private/loopback/link-local/metadata hosts", () => {
  const deniedHosts = ["127.0.0.1", "localhost", "169.254.169.254", "10.0.0.5", "192.168.1.1"];

  for (const host of deniedHosts) {
    test(`baseUrl host ${host} is denied before any fetch`, async () => {
      const { fetch: fetchMock, calls } = makeFetchMock(() => {
        throw new Error("fetch must never be called for a denied host");
      });
      const deps: OpenAiProviderDeps = { fetch: fetchMock, grant: validGrant(`http://${host}:1234`) };
      const provider = new OpenAiProvider(deps);
      const events = await collectEvents(provider.stream(buildRequest("request-ssrf"), { attemptId: "attempt-ssrf" }));

      expect(calls).toHaveLength(0);
      expect(events).toHaveLength(1);
      expect(events[0]!.kind).toBe("provider_error");
      expect(events[0]!.error?.kind).toBe("invalid_request");
      expect(events[0]!.error?.message).toContain("egress to a private/loopback/link-local/metadata host is denied");
    });
  }

  test("no grant -> fail-closed authentication error, fetch never invoked", async () => {
    const { fetch: fetchMock, calls } = makeFetchMock(() => {
      throw new Error("fetch must never be called without a grant");
    });
    const provider = new OpenAiProvider({ fetch: fetchMock });
    const events = await collectEvents(provider.stream(buildRequest("request-nogrant"), { attemptId: "attempt-nogrant" }));

    expect(calls).toHaveLength(0);
    expect(events).toHaveLength(1);
    expect(events[0]!.error?.kind).toBe("authentication");
  });
});

// --- AC5: capability matrix --------------------------------------------------

describe("AC5 — describe() capability matrix matches plan.md, unconfirmed items declared false", () => {
  test("capabilities", () => {
    const provider = new OpenAiProvider({ fetch: (() => Promise.reject(new Error("unused"))) as unknown as typeof fetch });
    const { capabilities, descriptor } = provider.describe();

    expect(capabilities).toEqual({
      streaming: true,
      toolCalls: true,
      parallelToolCalls: true,
      structuredOutput: true,
      reasoningMetadata: true,
      promptCaching: true,
      vision: false,
      tokenCounting: false,
      modelListing: false,
    });
    expect(descriptor.providerId).toBe("openai");
  });
});

// --- AC6: no vendor SDK import audit ----------------------------------------

describe("AC6 — no OpenAI SDK / provider-wire type crosses the ProviderPort boundary", () => {
  test("source text audit: no vendor SDK import anywhere in this adapter module", () => {
    const modulePath = path.join(import.meta.dir, "openai-provider.ts");
    const source = readFileSync(modulePath, "utf8");
    // Match an actual IMPORT of an OpenAI SDK package, not the provider id
    // string literal `"openai"` this module legitimately uses for
    // `describe().descriptor.providerId`.
    const sdkImportPattern = /from\s+["']openai["']|from\s+["']@openai\/[^"']+["']|from\s+["']openai-node["']/;
    expect(sdkImportPattern.test(source)).toBe(false);
  });
});

// --- credential redaction ----------------------------------------------------

describe("credential redaction", () => {
  test("apiKey never appears in a yielded error message", async () => {
    const { fetch: fetchMock } = makeFetchMock(
      () =>
        new Response(JSON.stringify({ error: { message: `bad key ${API_KEY}`, type: "invalid_request_error" } }), {
          status: 401,
        }),
    );
    const deps: OpenAiProviderDeps = { fetch: fetchMock, grant: validGrant() };
    const provider = new OpenAiProvider(deps);
    const events = await collectEvents(provider.stream(buildRequest("request-401"), { attemptId: "attempt-401" }));

    expect(events).toHaveLength(1);
    expect(events[0]!.error?.kind).toBe("authentication");
    expect(events[0]!.error?.message).not.toContain(API_KEY);
    expect(events[0]!.error?.message).toContain("[redacted]");
  });
});

test("C-04: a non-JSON HTTP error keeps OpenAI's generic status message", async () => {
  const { fetch: fetchMock } = makeFetchMock(() => new Response("opaque upstream body", { status: 503 }));
  const provider = new OpenAiProvider({ fetch: fetchMock, grant: validGrant() });
  const events = await collectEvents(provider.stream(buildRequest("catch-c04"), { attemptId: "catch-c04" }));

  expect(events).toHaveLength(1);
  expect(events[0]?.kind).toBe("provider_error");
  expect(events[0]?.error?.kind).toBe("unavailable");
  expect(events[0]?.error?.message).toBe("OpenAI API returned HTTP 503 (untyped body)");
  expect(JSON.stringify(events)).not.toContain("opaque upstream body");
});

test("a non-JSON 403 names its media type and the edge, never its body", async () => {
  const { fetch: fetchMock } = makeFetchMock(() => new Response("<html>Just a moment...</html>",
    { status: 403, headers: { "content-type": "text/html; charset=UTF-8", "cf-ray": "8f00-AMS" } }));
  const provider = new OpenAiProvider({ fetch: fetchMock, grant: validGrant() });
  const events = await collectEvents(provider.stream(buildRequest("html-403"), { attemptId: "html-403" }));

  expect(events[0]?.error?.message).toBe("OpenAI API returned HTTP 403 (text/html body, Cloudflare)");
  expect(JSON.stringify(events)).not.toContain("Just a moment");
});
