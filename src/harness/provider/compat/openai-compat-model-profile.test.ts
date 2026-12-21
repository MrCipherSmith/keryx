// Flow 563 (ADR-0001 P4): what the Chat Completions engine takes from a model's capability profile, read
// off the request bodies a fake endpoint gets. The replay loops go through `makeProvider` and the shipped
// curated rows; the cache key and quirk cases own their profile values.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelQuirks, PartialCapabilities } from "../../routing/model-capability";
import { resolveModelCapability } from "../../routing/model-capability-resolve";
import { setModelCapabilityField } from "../../routing/model-profile";
import { makeProvider } from "../make-provider";
import type { NormalizedMessage, NormalizedRequest, NormalizedUsage, ProviderPort, ProviderReplayItem } from "../types";
import { BYTE_IDENTITY_CASES, byteIdentityRun, fixtureKeys, writeByteIdentityProviders } from "./byte-identity.test-support";
import { OpenAiCompatEngine, type OpenAiCompatCapabilityGrant, type OpenAiCompatIdentity } from "./openai-compat-provider";
import { chatStream, collect, historyOf, LOOP_TOOLS, loopRequest, runToolLoop, scriptedEndpoint, toolCallDelta } from "./replay-loop.test-support";

const CONFIG_DIR = mkdtempSync(path.join(tmpdir(), "keryx-compat-profile-"));
writeByteIdentityProviders(CONFIG_DIR);
const DIRS = [CONFIG_DIR];
afterAll(() => DIRS.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

type Json = Record<string, unknown>;

const build = (provider: string, model: string, fetchImpl: typeof fetch, configDir = CONFIG_DIR): ProviderPort =>
  makeProvider(provider, model, { fetch: fetchImpl, env: fixtureKeys(), configDir });

const assistantsOf = (body: string): Json[] => (JSON.parse(body) as { messages: Json[] }).messages.filter((message) => message.role === "assistant");

/** The request a history gives, sent by the built-in `provider`. */
async function requestAfter(provider: string, model: string, history: NormalizedMessage[], extra: Partial<NormalizedRequest> = { tools: LOOP_TOOLS }): Promise<string> {
  const endpoint = scriptedEndpoint([]);
  await collect(build(provider, model, endpoint.fetch), loopRequest(provider, model, [{ role: "user", content: "look at a.ts" }, ...history], extra));
  return endpoint.sent[0]?.body ?? "";
}

/** The history one round of `model` leaves. */
async function roundOf(provider: string, model: string, stream: string): Promise<NormalizedMessage[]> {
  const endpoint = scriptedEndpoint([stream]);
  return historyOf(await collect(build(provider, model, endpoint.fetch), loopRequest(provider, model, [{ role: "user", content: "look at a.ts" }], { tools: LOOP_TOOLS })));
}

// --- Byte identity -------------------------------------------------------------

describe("requests and events are byte-identical to those before the step", () => {
  const golden = JSON.parse(readFileSync(path.join(import.meta.dir, "fixtures", "p4-byte-identity.json"), "utf8")) as Record<string, unknown>;

  test("the fixture covers every case", () => {
    expect(BYTE_IDENTITY_CASES.map((c) => c.name)).toEqual(Object.keys(golden));
  });

  test.each(BYTE_IDENTITY_CASES.map((c) => [c.name, c] as const))("%s", async (name, c) => {
    let sent = JSON.stringify(await byteIdentityRun(c, CONFIG_DIR));
    if (c.provider === "grok") {
      // The one intended change: grok-4.7 gained an effort row after the fixture was recorded, and the loop asks `high`.
      const effort = ',\\"reasoning_effort\\":\\"high\\"';
      expect(sent.split(effort)).toHaveLength(sent.split('"body":').length);
      sent = sent.replaceAll(effort, "");
    }
    expect(JSON.parse(sent)).toEqual(golden[name]);
  });
});

// --- Replay loops ----------------------------------------------------------------

const THOUGHT = "First «thought».\n\n<think>a tag</think> ";
const DETAILS_ROUND = chatStream(
  [
    { reasoning: "Let ", reasoning_details: [{ type: "reasoning.text", text: "Let ", index: 0, format: "anthropic-claude-v1" }] },
    { reasoning: "me see.", reasoning_details: [{ type: "reasoning.text", text: "me see.", index: 0 }] },
    { reasoning_details: [{ type: "reasoning.text", signature: "c2lnbmF0dXJl", index: 0 }] },
    { reasoning_details: [{ type: "reasoning.encrypted", data: "ZW5j", id: "rs_1", index: 1 }] },
    { reasoning_details: [{ type: "reasoning.encrypted", data: "cnlwdA==", index: 1, format: "openai-responses-v1" }] },
    { content: "Looking </think> now." },
    toolCallDelta("call_1"),
  ],
  "tool_calls",
);
const DETAILS = [
  { type: "reasoning.text", text: "Let me see.", index: 0, format: "anthropic-claude-v1", signature: "c2lnbmF0dXJl" },
  { type: "reasoning.encrypted", data: "ZW5jcnlwdA==", id: "rs_1", index: 1, format: "openai-responses-v1" },
];
const fieldRound = (field: string): string =>
  chatStream([{ [field]: THOUGHT.slice(0, 7) }, { [field]: THOUGHT.slice(7) }, { content: "Looking." }, toolCallDelta("call_1")], "tool_calls");
const NO_REASONING_ROUND = chatStream([toolCallDelta("call_2")], "tool_calls");

// [provider, model, round one, the field round two sends back, its value]
const STRICT_LOOPS = [
  ["moonshot", "kimi-k3", fieldRound("reasoning_content"), "reasoning_content", THOUGHT],
  ["zai", "glm-5.4", fieldRound("reasoning_content"), "reasoning_content", THOUGHT],
  ["cerebras", "qwen-3.8-27b", fieldRound("reasoning"), "reasoning", THOUGHT],
  ["openrouter", "anthropic/claude-sonnet-4.5", DETAILS_ROUND, "reasoning_details", DETAILS],
] as const;
const REPLAY_FIELDS = ["reasoning_content", "reasoning", "reasoning_details"];
const replayFieldsOf = (message: Json | undefined): string[] => REPLAY_FIELDS.filter((field) => message !== undefined && field in message);

describe("a tool loop returns each round's reasoning", () => {
  test.each(STRICT_LOOPS.map((c) => [`${c[0]} ${c[1]}`, c] as const))("%s", async (_name, [provider, model, first, field, value]) => {
    const { sent } = await runToolLoop((fetchImpl) => build(provider, model, fetchImpl), provider, model, [first, NO_REASONING_ROUND]);
    expect(sent).toHaveLength(4);
    expect(assistantsOf(sent[0]!.body)).toEqual([]);
    const [round] = assistantsOf(sent[1]!.body);
    expect(round?.[field]).toEqual(value as unknown as string);
    expect(sent[1]!.body).toContain(`"${field}":${JSON.stringify(value).slice(0, 12)}`);
    // The message is otherwise what the model said; nothing else of its reasoning is written.
    expect(replayFieldsOf(round)).toEqual([field]);
    expect(round?.content).toBe(field === "reasoning_details" ? "Looking </think> now." : "Looking.");
    expect(round?.tool_calls).toHaveLength(1);
    expect(sent.some(({ body }) => body.includes("reasoning_split"))).toBe(false);
    // A round without reasoning carries no field, and the last request has no tools but still returns round one's.
    const [again, silent] = assistantsOf(sent[3]!.body);
    expect(JSON.parse(sent[3]!.body).tools).toBeUndefined();
    expect(again?.[field]).toEqual(value as unknown as string);
    expect(replayFieldsOf(silent)).toEqual([]);
  });

  test("the bytes of a merged reasoning_details block follow the order its fields arrived in", async () => {
    const body = await requestAfter("openrouter", "anthropic/claude-sonnet-4.5", await roundOf("openrouter", "anthropic/claude-sonnet-4.5", DETAILS_ROUND));
    expect(body).toContain(`"reasoning_details":${JSON.stringify(DETAILS)}`);
  });

  test("a round that is cut off leaves no item", async () => {
    const broken = `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "half" } }] })}\n\ndata: {"error":{"message":"overloaded","code":503}}\n\n`;
    const endpoint = scriptedEndpoint([broken]);
    const events = await collect(build("cerebras", "kimi-k3", endpoint.fetch), loopRequest("cerebras", "kimi-k3", [{ role: "user", content: "q" }]));
    expect(events.at(-1)?.kind).toBe("provider_error");
    expect(events.some((event) => event.kind === "reasoning_replay")).toBe(false);
  });
});

describe("a replay item goes back only to the model that produced it", () => {
  test("OpenRouter: another model gets the turn without the item, the first model gets it back", async () => {
    const history = await roundOf("openrouter", "anthropic/claude-sonnet-4.5", DETAILS_ROUND);
    const [other] = assistantsOf(await requestAfter("openrouter", "openai/gpt-5.6", history));
    expect(replayFieldsOf(other)).toEqual([]);
    expect(other?.content).toBe("Looking </think> now.");
    expect(other?.tool_calls).toHaveLength(1);
    const [back] = assistantsOf(await requestAfter("openrouter", "anthropic/claude-sonnet-4.5", history));
    expect(back?.reasoning_details).toEqual(DETAILS);
  });

  test("the same model id on another provider does not get it", async () => {
    const history = await roundOf("zai", "glm-5.4", fieldRound("reasoning_content"));
    expect(replayFieldsOf(assistantsOf(await requestAfter("zai", "glm-5.4", history))[0])).toEqual(["reasoning_content"]);
    expect(replayFieldsOf(assistantsOf(await requestAfter("zai-coding", "glm-5.4", history))[0])).toEqual([]);
  });

  test("an item stored without a producer is not sent by a model that needs the match", async () => {
    const stored = (kind: string, data: unknown): NormalizedMessage[] => [
      { role: "assistant", content: "Hm.", provenance: "model", reasoning: { replay: [{ providerId: "openai-compat", kind, data }] } },
    ];
    expect(replayFieldsOf(assistantsOf(await requestAfter("moonshot", "kimi-k3", stored("reasoning_content", "x")))[0])).toEqual([]);
    expect(replayFieldsOf(assistantsOf(await requestAfter("openrouter", "openai/gpt-5.6", stored("reasoning_details", [{ text: "x" }])))[0])).toEqual([]);
    // DeepSeek keeps reading what it always read.
    expect(assistantsOf(await requestAfter("deepseek", "deepseek-v4-pro", stored("reasoning_content", "x")))[0]?.reasoning_content).toBe("x");
  });

  test("DeepSeek takes reasoning text of any compat model; MiniMax takes no item of the other modes", async () => {
    const kimi = await roundOf("moonshot", "kimi-k3", fieldRound("reasoning_content"));
    expect(assistantsOf(await requestAfter("deepseek", "deepseek-v4-pro", kimi))[0]?.reasoning_content).toBe(THOUGHT);
    const claude = await roundOf("openrouter", "anthropic/claude-sonnet-4.5", DETAILS_ROUND);
    expect(replayFieldsOf(assistantsOf(await requestAfter("p4-minimax", "MiniMax-M4", claude))[0])).toEqual([]);
  });

  test("the item names its provider type and model", async () => {
    const [assistant] = await roundOf("cerebras", "kimi-k3", fieldRound("reasoning"));
    const expected: ProviderReplayItem = { providerId: "openai-compat", kind: "reasoning", data: THOUGHT, producer: { provider: "cerebras", model: "kimi-k3" } };
    expect(assistant?.reasoning?.replay).toEqual([expected]);
  });
});

// --- describe ----------------------------------------------------------------------

describe("describe(modelId) follows the model", () => {
  const noFetch = scriptedEndpoint([]).fetch;
  const described = (provider: string, model: string, modelId?: string): unknown => {
    const { requiresToolReplay = false, capabilities } = build(provider, model, noFetch).describe(modelId);
    return { requiresToolReplay, reasoningMetadata: capabilities.reasoningMetadata };
  };

  test.each([
    ["deepseek", "deepseek-v4-pro", true, true],
    ["p4-explicit-deepseek", "m", true, true],
    ["p4-minimax", "MiniMax-M4", false, true],
    ["p4-explicit-minimax", "m", false, true],
    ["openrouter", "deepseek/deepseek-v4-pro", false, true],
    ["moonshot", "kimi-k3", false, true],
    ["moonshot", "kimi-k2.7-code", false, false],
    ["zai", "glm-5.4", false, true],
    ["grok", "grok-4.7", false, false],
    ["groq", "openai/gpt-oss-120b", false, false],
    ["p4-custom", "m", false, false],
  ] as const)("%s %s", (provider, model, requiresToolReplay, reasoningMetadata) => {
    expect(described(provider, model, model)).toEqual({ requiresToolReplay, reasoningMetadata });
  });

  test("without a model id it answers what holds for every model of the provider", () => {
    expect(described("deepseek", "deepseek-v4-pro")).toEqual({ requiresToolReplay: true, reasoningMetadata: true });
    expect(described("moonshot", "kimi-k3")).toEqual({ requiresToolReplay: false, reasoningMetadata: false });
  });

  test("the model asked about decides, not the one the provider was built for", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-compat-describe-"));
    DIRS.push(dir);
    await setModelCapabilityField("groq", "strict", { path: "quirks", value: { requiresToolReplay: true } }, dir);
    const provider = build("groq", "other", noFetch, dir);
    expect(provider.describe("strict").requiresToolReplay).toBe(true);
    expect(provider.describe("other").requiresToolReplay).toBeUndefined();
  });
});

// --- Cache key and quirks ------------------------------------------------------------

const IDENTITY: OpenAiCompatIdentity = {
  providerId: "fixture",
  providerRevision: "test",
  defaultBaseUrl: "http://localhost:43127",
  defaultModel: { modelId: "m", revision: "test" },
  providerLabel: "Fixture",
};

/** One request of an engine whose model has exactly `values`. */
async function send(values: PartialCapabilities, grant: Partial<OpenAiCompatCapabilityGrant> = {}, extra: Partial<NormalizedRequest> = {}): Promise<{ body: Json; headers: Record<string, string>; raw: string }> {
  const endpoint = scriptedEndpoint([]);
  const rows = [{ provider: "fixture", model: "*", values, mirrors: "test fixture" }];
  const engine = new OpenAiCompatEngine(
    {
      fetch: endpoint.fetch,
      grant: { network: true, baseUrl: IDENTITY.defaultBaseUrl, allowLoopback: true, modelProfile: (modelId) => resolveModelCapability({ providerId: "fixture", modelId, rows }), ...grant },
    },
    IDENTITY,
  );
  const events = await collect(engine, loopRequest("fixture", "m", [{ role: "user", content: "hi" }], { promptCacheKey: "session-1", options: { temperature: 0.4 }, ...extra }));
  expect(events.at(-1)?.kind).toBe("model_end");
  const { body, headers } = endpoint.sent[0]!;
  return { body: JSON.parse(body) as Json, headers, raw: body };
}

describe("cache key transport", () => {
  const key = (transport: { body?: string; headers?: string[] }, quirks?: ModelQuirks): PartialCapabilities => ({
    "cache.keyTransport": transport as PartialCapabilities["cache.keyTransport"] & object,
    ...(quirks === undefined ? {} : { quirks }),
  });

  test("body, headers, both", async () => {
    const inBody = await send(key({ body: "prompt_cache_key" }));
    expect(inBody.body.prompt_cache_key).toBe("session-1");
    expect(inBody.headers["x-session"]).toBeUndefined();
    const inHeaders = await send(key({ headers: ["X-Session", "x-other"] }));
    expect([inHeaders.headers["x-session"], inHeaders.headers["x-other"]]).toEqual(["session-1", "session-1"]);
    expect(inHeaders.raw).not.toContain("session-1");
    const both = await send(key({ body: "session_id", headers: ["x-session"] }));
    expect([both.body.session_id, both.headers["x-session"]]).toEqual(["session-1", "session-1"]);
  });

  test("none without a transport, without a key, or when the gateway rejects unknown fields", async () => {
    const seen = async (values: PartialCapabilities, extra: Partial<NormalizedRequest> = {}): Promise<boolean> => {
      const { raw, headers } = await send(values, {}, extra);
      return raw.includes("session-1") || raw.includes("prompt_cache_key") || "x-session" in headers;
    };
    const transport = { body: "prompt_cache_key", headers: ["x-session"] };
    expect(await seen(key(transport))).toBe(true);
    expect(await seen({})).toBe(false);
    expect(await seen(key(transport), { promptCacheKey: "" })).toBe(false);
    expect(await seen(key(transport), { promptCacheKey: undefined } as unknown as Partial<NormalizedRequest>)).toBe(false);
    // A transport the profile names is a field the gateway knows, so refusing unknown ones does not drop it.
    expect(await seen(key(transport, { rejectsUnknownFields: true }))).toBe(true);
  });

  test("the key is cut to 64 characters in both places", async () => {
    const long = "k".repeat(60) + "0123456789";
    const { body, headers } = await send(key({ body: "session_id", headers: ["x-session"] }), {}, { promptCacheKey: long });
    expect(body.session_id).toBe(long.slice(0, 64));
    expect(headers["x-session"]).toBe(long.slice(0, 64));
  });

  test("a requestParams field and a provider header of the same name win", async () => {
    const grant = { reasoning: { requestParams: { session_id: "operator" } }, headers: { "X-SESSION": "provider" } };
    const { body, headers } = await send(key({ body: "session_id", headers: ["x-session"] }), grant);
    expect(body.session_id).toBe("operator");
    expect(headers["x-session"]).toBe("provider");
  });

  test.each(["model", "messages", "stream", "tools", "max_tokens", "__proto__", "constructor", "prototype"])("the payload key %s is never written", async (name) => {
    const { body, raw } = await send(key({ body: name }), {}, { tools: LOOP_TOOLS });
    expect(raw).not.toContain("session-1");
    expect(body).toMatchObject({ model: "m", stream: true, max_tokens: 256 });
    expect(Array.isArray(body.messages) && Array.isArray(body.tools)).toBe(true);
  });

  test("authorization and content-type are never written, with or without a credential", async () => {
    const values = key({ headers: ["Authorization", "Content-Type", "x-session"] });
    const open = await send(values);
    expect(open.headers.authorization).toBeUndefined();
    expect(open.headers["content-type"]).toContain("application/json");
    expect(open.headers["x-session"]).toBe("session-1");
    expect((await send(values, { apiKey: "fixture-key" })).headers.authorization).toBe("Bearer fixture-key");
  });

  test("a header name or value fetch would refuse is left out, and the request still goes", async () => {
    const { headers } = await send(key({ headers: ["bad name", "bad:name", "", "naïve", "x-session"] }));
    expect(Object.values(headers).filter((value) => value === "session-1")).toHaveLength(1);
    expect(headers["x-session"]).toBe("session-1");
    const unprintable = await send(key({ body: "session_id", headers: ["x-session"] }), {}, { promptCacheKey: "сессия\n" });
    expect(unprintable.headers["x-session"]).toBeUndefined();
    expect(unprintable.body.session_id).toBe("сессия\n");
  });
});

describe("quirks", () => {
  test("maxTokensField names the output limit, and only that field is sent", async () => {
    const renamed = (await send({ quirks: { maxTokensField: "max_completion_tokens" } })).body;
    expect(renamed.max_completion_tokens).toBe(256);
    expect("max_tokens" in renamed).toBe(false);
    expect((await send({})).body.max_tokens).toBe(256);
  });

  test("temperature: false leaves the temperature out; an explicit requestParams temperature stays", async () => {
    expect("temperature" in (await send({ quirks: { temperature: false } })).body).toBe(false);
    expect((await send({ quirks: { temperature: true } })).body.temperature).toBe(0.4);
    expect((await send({})).body.temperature).toBe(0.4);
    expect((await send({ quirks: { temperature: false } }, { reasoning: { requestParams: { temperature: 1 } } })).body.temperature).toBe(1);
  });

  test("a Kimi K3 request has the session key and no temperature; the same model through OpenRouter has both", async () => {
    const extra = { options: { temperature: 0.4 }, promptCacheKey: "session-1" };
    const kimi = JSON.parse(await requestAfter("moonshot", "kimi-k3", [], extra)) as Json;
    expect(kimi.prompt_cache_key).toBe("session-1");
    expect("temperature" in kimi).toBe(false);
    const routed = JSON.parse(await requestAfter("openrouter", "moonshotai/kimi-k3", [], extra)) as Json;
    expect(routed).toMatchObject({ session_id: "session-1", temperature: 0.4 });
    expect("prompt_cache_key" in routed).toBe(false);
  });
});

// --- Tokens ------------------------------------------------------------------------------

describe("output tokens include reasoning exactly once", () => {
  const usageOf = async (usage: Json): Promise<NormalizedUsage | undefined> => {
    const stream = `data: ${JSON.stringify({ choices: [{ delta: { content: "x" }, finish_reason: "stop" }] })}\n\ndata: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`;
    const events = await collect(build("grok", "grok-4.7", scriptedEndpoint([stream]).fetch), loopRequest("grok", "grok-4.7", [{ role: "user", content: "q" }]));
    return events.find((event) => event.kind === "usage_update")?.usage;
  };
  const counts = (completion: number, reasoning: number, total?: number): Json => ({
    prompt_tokens: 1724,
    completion_tokens: completion,
    completion_tokens_details: { reasoning_tokens: reasoning },
    ...(total === undefined ? {} : { total_tokens: total }),
  });

  test("reasoning outside completion_tokens is added (xAI, measured)", async () => {
    expect(await usageOf(counts(11, 89, 1824))).toMatchObject({ inputTokens: 1724, outputTokens: 100, totalTokens: 1824 });
  });

  test("reasoning inside completion_tokens is not counted again", async () => {
    expect(await usageOf(counts(100, 89, 1824))).toMatchObject({ outputTokens: 100, totalTokens: 1824 });
  });

  test("a missing total, or one that fits neither sum, keeps the completion count", async () => {
    expect(await usageOf(counts(11, 89))).toMatchObject({ outputTokens: 11 });
    expect(await usageOf(counts(11, 89, 9999))).toMatchObject({ outputTokens: 11, totalTokens: 9999 });
    expect(await usageOf(counts(11, 0, 1735))).toMatchObject({ outputTokens: 11, totalTokens: 1735 });
  });
});
