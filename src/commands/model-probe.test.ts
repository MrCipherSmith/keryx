// `runModelProbe` (ADR-0001 model profiles, flow P5) against a fake
// OpenAI-compatible server: which measurements are stored, which are only
// reported, and when the probe stops.
import { describe, expect, test } from "bun:test";
import { counterNonce, fakeOpenAiServer, type FakeServerOptions } from "./model-probe.fake-server";
import {
  formatModelProbeReport,
  ModelProbeError,
  parseProbeUsage,
  PROBE_BOGUS_EFFORT,
  PROBE_CACHE_KEY_FIELD,
  PROBE_UNKNOWN_FIELD,
  responsesPathFor,
  runModelProbe,
  type ProbeTarget,
} from "./model-probe";

const target: ProbeTarget = {
  modelId: "test-model",
  baseUrl: "https://api.example.test",
  chatPath: "/v1/chat/completions",
  modelsPath: "/v1/models",
  apiKey: "test-key",
};

async function probe(options: FakeServerOptions) {
  const server = fakeOpenAiServer(options);
  const report = await runModelProbe(target, { fetch: server.fetch, nonce: counterNonce() });
  return { report, requests: server.requests };
}

describe("runModelProbe", () => {
  test("a validating server with an automatic prefix cache: levels, wire, cache mode and quirks are measured", async () => {
    const { report, requests } = await probe({ window: 500_000, efforts: ["low", "medium", "high", "xhigh"], rejectUnknownFields: true });
    expect(report.measured).toEqual({
      "cache.mode": "auto-prefix",
      "reasoning.levels": ["low", "medium", "high", "xhigh"],
      "reasoning.wire": { kind: "field", path: "reasoning_effort" },
      quirks: { maxTokensField: "max_tokens", rejectsUnknownFields: true },
    });
    expect(report.reported).toEqual({ "context.window": 500_000 });
    expect(report.chat.cache?.hit).toBe(true);
    expect(report.chat.cacheWithKey).toBeUndefined();
    expect(report.chat.effort?.bogus).toBe("rejected");
    expect(report.responses.available).toBe(false);
    // Never `api`: P6 decides which API a model uses.
    expect("api" in report.measured).toBe(false);
    expect(requests.every((request) => request.authorization === "Bearer test-key")).toBe(true);
  });

  test("the two cache requests repeat the same prefix, and the unknown field reaches the wire", async () => {
    const { requests } = await probe({ efforts: ["low"] });
    const chat = requests.filter((request) => request.path === "/v1/chat/completions");
    expect(chat[0]?.body).toEqual(chat[1]?.body);
    expect(chat.some((request) => request.body?.[PROBE_UNKNOWN_FIELD] === true)).toBe(true);
    expect(chat.some((request) => request.body?.reasoning_effort === PROBE_BOGUS_EFFORT)).toBe(true);
    expect(chat.every((request) => request.body?.stream === false && !("tools" in (request.body ?? {})))).toBe(true);
  });

  test("a cache that only reads with prompt_cache_key is stored as `key` with its transport", async () => {
    const { report } = await probe({ efforts: ["high"], cache: "key" });
    expect(report.chat.cache?.hit).toBe(false);
    expect(report.chat.cacheWithKey?.hit).toBe(true);
    expect(report.measured["cache.mode"]).toBe("key");
    expect(report.measured["cache.keyTransport"]).toEqual({ body: PROBE_CACHE_KEY_FIELD });
  });

  test("no cache read at all stores no cache mode and says why", async () => {
    const { report } = await probe({ efforts: ["high"], cache: "none" });
    expect(report.measured["cache.mode"]).toBeUndefined();
    expect(report.notes.join("\n")).toContain("cache.mode was not stored");
  });

  test("a server that accepts a bogus effort value stores no levels or wire", async () => {
    const { report } = await probe({ efforts: "ignore", reasoningTokens: { low: 10, high: 400 } });
    expect(report.chat.effort?.bogus).toBe("accepted");
    expect(report.measured["reasoning.levels"]).toBeUndefined();
    expect(report.measured["reasoning.wire"]).toBeUndefined();
    expect(report.chat.effort?.reasoningTokens).toMatchObject({ low: 10, high: 400 });
    expect(report.notes.join("\n")).toContain("does not validate the field");
    expect(report.measured.quirks).toEqual({ maxTokensField: "max_tokens", rejectsUnknownFields: false });
  });

  test("an effort request that fails for an unrelated reason leaves the levels unstored", async () => {
    // Chat requests: 0, 1 cache pair; 2 unknown field; 3 bogus effort; 4.. levels.
    const { report } = await probe({ efforts: ["low", "high"], rateLimitChatRequest: 5 });
    expect(report.chat.effort?.levels.low).toBe("inconclusive");
    expect(report.measured["reasoning.levels"]).toBeUndefined();
  });

  test("no effort value accepted stores no levels", async () => {
    const { report } = await probe({ efforts: [] });
    expect(report.measured["reasoning.levels"]).toBeUndefined();
    expect(report.notes.join("\n")).toContain("No reasoning_effort value was accepted");
  });

  test("a model that wants max_completion_tokens is retried with it, and the quirk is measured", async () => {
    const { report, requests } = await probe({ efforts: ["low"], requireMaxCompletionTokens: true });
    expect(report.chat.available).toBe(true);
    expect(report.measured.quirks?.maxTokensField).toBe("max_completion_tokens");
    const later = requests.filter((request) => request.path === "/v1/chat/completions").slice(1);
    expect(later.every((request) => request.body !== undefined && "max_completion_tokens" in request.body && !("max_tokens" in request.body))).toBe(true);
  });

  test("the Responses API is reported with its own keyed cache pair, never stored", async () => {
    const { report, requests } = await probe({ efforts: ["low"], cache: "key", responses: true });
    expect(report.responses.available).toBe(true);
    expect(report.responses.cache?.hit).toBe(true);
    expect(report.responses.cache?.secondCached).toBe(1024);
    const responses = requests.filter((request) => request.path === "/v1/responses");
    expect(responses).toHaveLength(2);
    expect(typeof responses[0]?.body?.[PROBE_CACHE_KEY_FIELD]).toBe("string");
    expect(report.measured.api).toBeUndefined();
  });

  test("a model Chat Completions does not serve is reported, and Responses is still tried", async () => {
    const { report } = await probe({ chat: "missing", responses: true });
    expect(report.chat.available).toBe(false);
    expect(report.responses.available).toBe(true);
    expect(report.measured).toEqual({});
  });

  test("a first chat request that fails for auth throws and measures nothing", async () => {
    await expect(probe({ chat: "unauthorized" })).rejects.toBeInstanceOf(ModelProbeError);
  });

  test("the report text names each measurement", async () => {
    const { report } = await probe({ window: 128_000, efforts: ["low", "high"], responses: true });
    const text = formatModelProbeReport(report).join("\n");
    expect(text).toContain("window from /models: 128000");
    expect(text).toContain("Chat Completions: available");
    expect(text).toContain("unknown body field: accepted");
    expect(text).toContain("low: accepted");
    expect(text).toContain("medium: rejected");
    expect(text).toContain("Responses API: available");
  });
});

describe("probe helpers", () => {
  test("a Responses request refused for credits is reported as undetermined, not missing", async () => {
    const { report } = await probe({ efforts: ["low"], responses: "payment-required" });
    expect(report.responses.available).toBeNull();
    expect(formatModelProbeReport(report).join("\n")).toContain("Responses API: could not tell (402");
  });

  test("responsesPathFor sits next to the chat path", () => {
    expect(responsesPathFor("/v1/chat/completions")).toBe("/v1/responses");
    expect(responsesPathFor("/chat/completions")).toBe("/responses");
    expect(responsesPathFor("/custom")).toBe("/v1/responses");
  });

  test("parseProbeUsage reads the cached-token fields of each provider shape", () => {
    expect(parseProbeUsage({ usage: { prompt_tokens_details: { cached_tokens: 5 }, completion_tokens_details: { reasoning_tokens: 7 } } })).toEqual({ cachedTokens: 5, reasoningTokens: 7 });
    expect(parseProbeUsage({ usage: { input_tokens_details: { cached_tokens: 3 }, output_tokens_details: { reasoning_tokens: 1 } } })).toEqual({ cachedTokens: 3, reasoningTokens: 1 });
    expect(parseProbeUsage({ usage: { prompt_cache_hit_tokens: 9 } })).toEqual({ cachedTokens: 9 });
    expect(parseProbeUsage({ usage: { cached_tokens: 2 } })).toEqual({ cachedTokens: 2 });
    expect(parseProbeUsage({})).toEqual({});
  });
});
