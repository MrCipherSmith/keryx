// Flow 534 (hub-session-sync specification 5.5, AC-9): which of the three cases applies to each
// provider adapter when it is handed a restored, tool-bearing history.
//
// A restored line has no `reasoning`, so no replay data. Every adapter the registry builds is
// constructed for real, with a stubbed `fetch` as its endpoint, and is sent the same history:
// one restored exchange (two tool calls, one of them failed), a restored answer, then a round
// made after the restore. The assertions are on the request body the adapter wrote.
//
// OFFLINE / DETERMINISTIC: no real provider endpoint is called. The table states what each
// adapter sends and what a deterministic endpoint accepts; whether the real endpoint accepts it
// is not verified here.

import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { simplifyRestoredToolRounds } from "../../session/restored-history";
import { restoreUploadedLines } from "../../session/sync/restore-lines";
import { AnthropicProvider } from "./anthropic/anthropic-provider";
import { OpenAiCompatEngine, type OpenAiCompatCapabilityGrant } from "./compat/openai-compat-provider";
import { GeminiProvider } from "./gemini/gemini-provider";
import { makeProvider } from "./make-provider";
import { OllamaProvider } from "./ollama/ollama-provider";
import { OpenAiProvider } from "./openai/openai-provider";
import { OpenAiCodexProvider } from "./openai-codex/openai-codex-provider";
import { RESTORE_REPLAY_CASES, type RestoreReplayAdapter, type RestoreReplayCase } from "./restore-replay-cases.test-support";
import type {
  NormalizedEvent,
  NormalizedMessage,
  NormalizedRequest,
  NormalizedToolDefinition,
  ProviderPort,
  ProviderReplayItem,
} from "./types";

// --- the history -------------------------------------------------------------

/** The lines as the Hub returns them: the upload form, which has no `reasoning` field at all. */
const UPLOADED_LINES: readonly unknown[] = [
  { kind: "message", role: "user", content: "List the project files", provenance: "project" },
  {
    kind: "message",
    role: "assistant",
    content: "I will look.",
    provenance: "model",
    toolCalls: [
      { id: "call_r1", name: "list_files", arguments: JSON.stringify({ path: "src" }) },
      { id: "call_r2", name: "read_file", arguments: JSON.stringify({ path: "src/missing.ts" }) },
    ],
  },
  { kind: "message", role: "tool", content: "a.ts\nb.ts", provenance: "tool", toolCallId: "call_r1" },
  { kind: "message", role: "tool", content: "read_file failed: no such file", provenance: "tool", toolCallId: "call_r2", isError: true },
  { kind: "message", role: "assistant", content: "There are two files; one read failed.", provenance: "model" },
];

/** Replay data of every adapter at once: each adapter reads only the items it owns. */
const NATIVE_REPLAY: ProviderReplayItem[] = [
  { providerId: "anthropic", kind: "thinking", data: { type: "thinking", thinking: "Counting.", signature: "signature-fixture" } },
  { providerId: "openai", kind: "reasoning_item", data: { type: "reasoning", id: "rs_fixture", summary: [], encrypted_content: "encrypted-fixture" } },
  { providerId: "openai-codex", kind: "reasoning_item", data: { type: "reasoning", id: "rs_fixture", summary: [], encrypted_content: "encrypted-fixture" } },
  { providerId: "gemini", kind: "thought_signature", data: { target: "functionCall", functionCallIndex: 0, toolCallId: "call_n1", signature: "signature-fixture" } },
  { providerId: "openai-compat", kind: "reasoning_content", data: "Counting." },
  { providerId: "openai-compat", kind: "reasoning_details", data: [{ type: "reasoning.text", text: "Counting." }] },
];

function restoredLines(): NormalizedMessage[] {
  const restored = restoreUploadedLines(UPLOADED_LINES);
  if (!restored.ok) throw new Error(`the fixture lines are not valid uploaded lines: line ${restored.error.index} ${restored.error.reason}`);
  return restored.messages;
}

/**
 * The restored lines, then what this machine added after the restore: the person's next message
 * and one tool round. `nativeReplay` says whether that round carries replay data, as a round of a
 * reasoning model does.
 */
function historyAfterRestore(nativeReplay: "with-replay" | "without-replay"): NormalizedMessage[] {
  return [
    ...restoredLines(),
    { role: "user", content: "Now count the lines of a.ts", provenance: "project" },
    {
      role: "assistant",
      content: "",
      provenance: "model",
      toolCalls: [{ id: "call_n1", name: "count_lines", arguments: JSON.stringify({ path: "src/a.ts" }) }],
      ...(nativeReplay === "with-replay" ? { reasoning: { replay: NATIVE_REPLAY } } : {}),
    },
    { role: "tool", content: "12", provenance: "tool", toolCallId: "call_n1" },
  ];
}

const RESTORED_CALL_IDS = ["call_r1", "call_r2"];
const ALL_CALL_IDS = [...RESTORED_CALL_IDS, "call_n1"];

const TOOLS: NormalizedToolDefinition[] = ["list_files", "read_file", "count_lines"].map((name) => ({
  name,
  inputSchema: { type: "object", properties: { path: { type: "string" } } },
}));

// --- the four wire forms -----------------------------------------------------

type Json = Record<string, unknown>;

const isJson = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);
const jsonList = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(isJson) : []);
const strings = (values: unknown[]): string[] => values.filter((value): value is string => typeof value === "string");

/** What a request body says about tool rounds, and which replay fields it carries. */
interface WireForm {
  /** A complete answer of this API, as a server-sent event stream. */
  answer: string;
  /** Ids of the assistant tool calls the body carries as structured calls, in order. */
  callIds(body: Json): string[];
  /** Ids the structured tool results in the body answer, in order. */
  resultIds(body: Json): string[];
  /** Names of the replay fields the body carries; empty when it carries none. */
  replayFields(body: Json): string[];
}

function fixture(...segments: string[]): string {
  return readFileSync(path.join(import.meta.dir, ...segments), "utf8");
}

const blocksOf = (body: Json): Json[] => jsonList(body.messages).flatMap((message) => jsonList(message.content));

const MESSAGES_API: WireForm = {
  answer: fixture("anthropic", "fixtures", "text-tool-usage.sse"),
  callIds: (body) => strings(blocksOf(body).filter((block) => block.type === "tool_use").map((block) => block.id)),
  resultIds: (body) => strings(blocksOf(body).filter((block) => block.type === "tool_result").map((block) => block.tool_use_id)),
  // Replay fields of this API: `thinking` and `redacted_thinking` content blocks.
  replayFields: (body) => strings(blocksOf(body).map((block) => block.type)).filter((type) => type === "thinking" || type === "redacted_thinking"),
};

const RESPONSES_API: WireForm = {
  answer: fixture("openai", "fixtures", "text-stream.SYNTHETIC.sse"),
  callIds: (body) => strings(jsonList(body.input).filter((item) => item.type === "function_call").map((item) => item.call_id)),
  resultIds: (body) => strings(jsonList(body.input).filter((item) => item.type === "function_call_output").map((item) => item.call_id)),
  // Replay fields of this API: `reasoning` input items and their `encrypted_content`.
  replayFields: (body) =>
    jsonList(body.input).flatMap((item) => [
      ...(item.type === "reasoning" ? ["reasoning item"] : []),
      ...(Object.hasOwn(item, "encrypted_content") ? ["encrypted_content"] : []),
    ]),
};

const partsOf = (body: Json): Json[] => jsonList(body.contents).flatMap((content) => jsonList(content.parts));

const GENERATE_CONTENT_API: WireForm = {
  answer: fixture("gemini", "fixtures", "text-tool-usage.sse"),
  callIds: (body) => strings(partsOf(body).filter((part) => isJson(part.functionCall)).map((part) => (part.functionCall as Json).id)),
  resultIds: (body) => strings(partsOf(body).filter((part) => isJson(part.functionResponse)).map((part) => (part.functionResponse as Json).id)),
  // Replay field of this API: `thoughtSignature`, on a part or inside its function call.
  replayFields: (body) =>
    partsOf(body).flatMap((part) =>
      Object.hasOwn(part, "thoughtSignature") || (isJson(part.functionCall) && Object.hasOwn(part.functionCall, "thoughtSignature"))
        ? ["thoughtSignature"]
        : [],
    ),
};

const CHAT_ANSWER = 'data: {"choices":[{"delta":{"content":"Twelve lines."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

const CHAT_COMPLETIONS_API: WireForm = {
  answer: CHAT_ANSWER,
  callIds: (body) => strings(jsonList(body.messages).flatMap((message) => jsonList(message.tool_calls).map((call) => call.id))),
  resultIds: (body) => strings(jsonList(body.messages).filter((message) => message.role === "tool").map((message) => message.tool_call_id)),
  // Replay fields of this API: `reasoning_content` and `reasoning_details` on an assistant message.
  replayFields: (body) =>
    jsonList(body.messages).flatMap((message) => ["reasoning_content", "reasoning_details"].filter((field) => Object.hasOwn(message, field))),
};

// --- the adapters, built by the registry ------------------------------------

const COMPAT_PLAIN = "restore-case-plain";
const COMPAT_MINIMAX = "restore-case-minimax";
const COMPAT_DEEPSEEK = "restore-case-deepseek";

const configDir = mkdtempSync(path.join(tmpdir(), "keryx-restore-replay-cases-"));
afterAll(() => rmSync(configDir, { recursive: true, force: true }));

function customProvider(name: string, reasoning?: OpenAiCompatCapabilityGrant["reasoning"]): Json {
  return { name, label: name, baseUrl: "http://127.0.0.1:9", requiresApiKey: false, models: ["m"], ...(reasoning !== undefined ? { reasoning } : {}) };
}

writeFileSync(
  path.join(configDir, "llm-providers.json"),
  JSON.stringify({
    schemaVersion: 1,
    providers: {
      [COMPAT_PLAIN]: customProvider(COMPAT_PLAIN),
      [COMPAT_MINIMAX]: customProvider(COMPAT_MINIMAX, { format: "split", replay: "minimax" }),
      [COMPAT_DEEPSEEK]: customProvider(COMPAT_DEEPSEEK, { format: "field", replay: "deepseek" }),
    },
  }),
);

interface AdapterCase {
  /** The key of this adapter in `RESTORE_REPLAY_CASES`. */
  key: RestoreReplayAdapter;
  /** The name the registry builds it under. */
  registryName: string;
  modelId: string;
  env: Record<string, string>;
  /** The class the registry must return, so a silent fall back to the offline provider fails the test. */
  adapterClass: abstract new (...args: never[]) => ProviderPort;
  wire: WireForm;
}

/**
 * Every adapter `makeProvider` can build. The registry chooses by a chain of name checks, not
 * from a table, so the list cannot be read out of it; it is pinned here, one row per branch that
 * returns a network adapter (the compatible engine three times, once per replay setting, since
 * the setting decides the case). The offline `FakeProvider` branch reaches no endpoint and has no
 * row. Each row is built through `makeProvider` and checked against its class, so a renamed or
 * removed branch fails here.
 */
const ADAPTERS: readonly AdapterCase[] = [
  { key: "anthropic", registryName: "anthropic", modelId: "claude-3-5-sonnet-20241022", env: { ANTHROPIC_API_KEY: "fake-key-not-a-secret" }, adapterClass: AnthropicProvider, wire: MESSAGES_API },
  { key: "openai", registryName: "openai", modelId: "gpt-4.1", env: { OPENAI_API_KEY: "fake-key-not-a-secret" }, adapterClass: OpenAiProvider, wire: RESPONSES_API },
  { key: "openai-codex", registryName: "openai-codex", modelId: "gpt-4.1", env: {}, adapterClass: OpenAiCodexProvider, wire: RESPONSES_API },
  { key: "gemini", registryName: "gemini", modelId: "gemini-2.5-flash", env: { GEMINI_API_KEY: "fake-key-not-a-secret" }, adapterClass: GeminiProvider, wire: GENERATE_CONTENT_API },
  { key: "ollama", registryName: "ollama", modelId: "m", env: {}, adapterClass: OllamaProvider, wire: CHAT_COMPLETIONS_API },
  { key: "compat", registryName: COMPAT_PLAIN, modelId: "m", env: {}, adapterClass: OpenAiCompatEngine, wire: CHAT_COMPLETIONS_API },
  { key: "compat:minimax", registryName: COMPAT_MINIMAX, modelId: "m", env: {}, adapterClass: OpenAiCompatEngine, wire: CHAT_COMPLETIONS_API },
  { key: "compat:deepseek", registryName: COMPAT_DEEPSEEK, modelId: "m", env: {}, adapterClass: OpenAiCompatEngine, wire: CHAT_COMPLETIONS_API },
];

function adapterCase(key: RestoreReplayAdapter): AdapterCase {
  const found = ADAPTERS.find((adapter) => adapter.key === key);
  if (found === undefined) throw new Error(`no adapter row for ${key}`);
  return found;
}

type Endpoint = (body: Json) => Response;

const sse = (text: string): Response => new Response(text, { status: 200, headers: { "content-type": "text/event-stream" } });

/** An endpoint that accepts every request and answers with a complete turn. */
const acceptingEndpoint = (wire: WireForm): Endpoint => () => sse(wire.answer);

/**
 * The documented remote rule of the `deepseek` replay mode, as the adapter's own comment states it
 * (`resolveAssistantReplay`: "thinking mode 400s on a tool-bearing request whose prior assistant
 * turns omit it"): a request that carries tools is refused with HTTP 400 when any assistant message
 * with `tool_calls` has no non-empty `reasoning_content`. Everything else gets a normal answer.
 * This is that rule written down, not the remote service.
 */
const strictReplayEndpoint: Endpoint = (body) => {
  const carriesTools = Array.isArray(body.tools) && body.tools.length > 0;
  const offending = jsonList(body.messages).findIndex(
    (message) =>
      message.role === "assistant" &&
      jsonList(message.tool_calls).length > 0 &&
      !(typeof message.reasoning_content === "string" && message.reasoning_content.length > 0),
  );
  if (carriesTools && offending !== -1) {
    return Response.json(
      { error: { message: `Missing reasoning_content in the assistant message at index ${offending}`, type: "invalid_request_error" } },
      { status: 400 },
    );
  }
  return sse(CHAT_ANSWER);
};

interface Exchange {
  provider: ProviderPort;
  /** Every request body the adapter wrote, in order. */
  bodies: Json[];
  events: NormalizedEvent[];
}

function build(adapter: AdapterCase, endpoint: Endpoint): { provider: ProviderPort; bodies: Json[] } {
  const bodies: Json[] = [];
  const fetchStub = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body: unknown = JSON.parse(String(init?.body));
    if (!isJson(body)) throw new Error("the adapter wrote a request body that is not a JSON object");
    bodies.push(body);
    return endpoint(body);
  }) as unknown as typeof fetch;
  const provider = makeProvider(adapter.registryName, adapter.modelId, {
    fetch: fetchStub,
    env: adapter.env,
    configDir,
    openAiCodexGrant: async () => ({ access: "fake-access-not-a-secret", accountId: "fake-account" }),
  });
  return { provider, bodies };
}

async function send(adapter: AdapterCase, endpoint: Endpoint, messages: NormalizedMessage[]): Promise<Exchange> {
  const { provider, bodies } = build(adapter, endpoint);
  const request: NormalizedRequest = {
    providerId: adapter.registryName,
    modelId: adapter.modelId,
    systemInstruction: "fixture",
    messages,
    tools: TOOLS,
    budget: { maxOutputTokens: 256, runReservation: 256 },
    stream: true,
    requestId: `restore-case-${adapter.key}`,
    parentRunId: `restore-case-${adapter.key}`,
  };
  const events: NormalizedEvent[] = [];
  for await (const event of provider.stream(request, { attemptId: `attempt-${adapter.key}` })) events.push(event);
  return { provider, bodies, events };
}

const kindsOf = (exchange: Exchange): string[] => exchange.events.map((event) => event.kind);

function onlyBody(exchange: Exchange): Json {
  expect(exchange.bodies).toHaveLength(1);
  return exchange.bodies[0]!;
}

// --- the table ---------------------------------------------------------------

describe("RESTORE_REPLAY_CASES: one entry per adapter the registry builds", () => {
  test("the table has exactly the pinned adapters, each with a case and a one-sentence basis", () => {
    expect(Object.keys(RESTORE_REPLAY_CASES).sort()).toEqual(ADAPTERS.map((adapter) => adapter.key).sort());
    for (const [key, entry] of Object.entries(RESTORE_REPLAY_CASES)) {
      expect(["no-replay-needed", "tolerates-missing-replay", "requires-replay"]).toContain(entry.case);
      expect(entry.basis.length, key).toBeGreaterThan(20);
      expect(entry.basis.trim().endsWith("."), key).toBe(true);
      expect(entry.basis.slice(0, -1).includes(". "), key).toBe(false);
    }
  });

  test.each(ADAPTERS.map((adapter) => [adapter.key, adapter] as const))("the registry builds a network adapter for %s", (_key, adapter) => {
    const { provider } = build(adapter, acceptingEndpoint(adapter.wire));
    expect(provider).toBeInstanceOf(adapter.adapterClass);
  });

  test("the cases are the ones the plan read from the adapters", () => {
    const cases = Object.fromEntries(Object.entries(RESTORE_REPLAY_CASES).map(([key, entry]) => [key, entry.case]));
    expect(cases).toEqual({
      anthropic: "tolerates-missing-replay",
      openai: "tolerates-missing-replay",
      "openai-codex": "tolerates-missing-replay",
      gemini: "tolerates-missing-replay",
      ollama: "no-replay-needed",
      compat: "no-replay-needed",
      "compat:minimax": "tolerates-missing-replay",
      "compat:deepseek": "requires-replay",
    });
  });
});

// --- cases 1 and 2: the restored history is sent as it is ---------------------

const SENT_AS_IS = ADAPTERS.filter((adapter) => adapter.key !== "compat:deepseek");

describe.each(SENT_AS_IS.map((adapter) => [adapter.key, adapter] as const))("%s: a restored tool-bearing history is sent structured", (_key, adapter) => {
  test("the description does not ask for the conversion, so the history reaches the adapter unchanged", async () => {
    const { provider } = build(adapter, acceptingEndpoint(adapter.wire));
    expect(provider.describe().requiresToolReplay).toBeUndefined();
    const history = historyAfterRestore("without-replay");
    expect(simplifyRestoredToolRounds(history, { requiresToolReplay: provider.describe().requiresToolReplay === true })).toBe(history);
  });

  test("the body carries the restored calls and results as structured items, no replay field, and the answer is a completed turn", async () => {
    const exchange = await send(adapter, acceptingEndpoint(adapter.wire), historyAfterRestore("without-replay"));
    const body = onlyBody(exchange);
    expect(adapter.wire.callIds(body)).toEqual(ALL_CALL_IDS);
    expect(adapter.wire.resultIds(body)).toEqual(ALL_CALL_IDS);
    expect(adapter.wire.replayFields(body)).toEqual([]);
    expect(kindsOf(exchange)).toContain("model_end");
    expect(kindsOf(exchange)).not.toContain("provider_error");
  });

  test("whether the adapter has replay data to send at all is what the table records", async () => {
    // The round made after the restore now carries replay data. An adapter that puts it on the
    // wire has a replay channel and merely tolerated its absence on the restored rounds; one that
    // still sends none needs no replay data.
    const exchange = await send(adapter, acceptingEndpoint(adapter.wire), historyAfterRestore("with-replay"));
    const body = onlyBody(exchange);
    const observed: RestoreReplayCase = adapter.wire.replayFields(body).length > 0 ? "tolerates-missing-replay" : "no-replay-needed";
    expect(RESTORE_REPLAY_CASES[adapter.key].case).toBe(observed);
    // Replay data on a native round changes nothing for the restored rounds.
    expect(adapter.wire.callIds(body)).toEqual(ALL_CALL_IDS);
    expect(adapter.wire.resultIds(body)).toEqual(ALL_CALL_IDS);
    expect(kindsOf(exchange)).toContain("model_end");
  });
});

// --- case 3: the provider refuses the history, so the restored rounds go as text ---

describe("compat:deepseek: a restored tool-bearing history is refused until its tool rounds are text", () => {
  const adapter = adapterCase("compat:deepseek");

  test("the description asks for the conversion and the table says so", () => {
    const { provider } = build(adapter, strictReplayEndpoint);
    expect(provider.describe().requiresToolReplay).toBe(true);
    expect(RESTORE_REPLAY_CASES[adapter.key].case).toBe("requires-replay");
  });

  test("the unconverted history is refused", async () => {
    const exchange = await send(adapter, strictReplayEndpoint, historyAfterRestore("with-replay"));
    const body = onlyBody(exchange);
    // It was sent structured, and the restored round is the one without replay data.
    expect(CHAT_COMPLETIONS_API.callIds(body)).toEqual(ALL_CALL_IDS);
    expect(CHAT_COMPLETIONS_API.replayFields(body)).toEqual(["reasoning_content"]);
    expect(kindsOf(exchange)).toContain("provider_error");
    expect(kindsOf(exchange)).not.toContain("model_end");
    const refusal = exchange.events.find((event) => event.kind === "provider_error");
    expect(refusal?.error?.message).toContain("400");
  });

  test("the same history after the conversion is accepted, with the restored rounds as text and the later round structured", async () => {
    const history = historyAfterRestore("with-replay");
    const { provider } = build(adapter, strictReplayEndpoint);
    const converted = simplifyRestoredToolRounds(history, { requiresToolReplay: provider.describe().requiresToolReplay === true });
    expect(converted).not.toBe(history);

    const exchange = await send(adapter, strictReplayEndpoint, converted);
    const body = onlyBody(exchange);
    expect(kindsOf(exchange)).toContain("model_end");
    expect(kindsOf(exchange)).not.toContain("provider_error");

    // No structured call or result of a restored round is left.
    expect(CHAT_COMPLETIONS_API.callIds(body)).toEqual(["call_n1"]);
    expect(CHAT_COMPLETIONS_API.resultIds(body)).toEqual(["call_n1"]);

    // The restored round is one assistant text message naming each call and carrying each result.
    const messages = jsonList(body.messages);
    const record = messages.find((message) => message.role === "assistant" && typeof message.content === "string" && message.content.includes("list_files"));
    expect(record).toBeDefined();
    expect(record?.tool_calls).toBeUndefined();
    const text = String(record?.content);
    expect(text).toContain("I will look.");
    expect(text).toContain("list_files(src) → ok");
    expect(text).toContain("a.ts");
    expect(text).toContain("b.ts");
    expect(text).toContain("read_file(src/missing.ts) → error");
    expect(text).toContain("read_file failed: no such file");

    // The round made after the restore is still a structured call with its replay data.
    const native = messages.find((message) => jsonList(message.tool_calls).length > 0);
    expect(jsonList(native?.tool_calls).map((call) => call.id)).toEqual(["call_n1"]);
    expect(native?.reasoning_content).toBe("Counting.");
    expect(messages.find((message) => message.role === "tool")).toEqual({ role: "tool", tool_call_id: "call_n1", content: "12" });
  });

  test("the endpoint's rule is the tool-bearing one: the same unconverted history without tools is not refused", async () => {
    const { provider, bodies } = build(adapter, strictReplayEndpoint);
    const events: NormalizedEvent[] = [];
    const request: NormalizedRequest = {
      providerId: adapter.registryName,
      modelId: adapter.modelId,
      systemInstruction: "fixture",
      messages: historyAfterRestore("with-replay"),
      budget: { maxOutputTokens: 256, runReservation: 256 },
      stream: true,
      requestId: "restore-case-no-tools",
      parentRunId: "restore-case-no-tools",
    };
    for await (const event of provider.stream(request, { attemptId: "attempt-no-tools" })) events.push(event);
    expect(bodies).toHaveLength(1);
    expect(events.map((event) => event.kind)).toContain("model_end");
  });
});

// --- the description flag ------------------------------------------------------

describe("ProviderDescription.requiresToolReplay on the compatible engine", () => {
  const identity = {
    providerId: "restore-case-fixture",
    providerRevision: "test",
    defaultBaseUrl: "http://127.0.0.1:9",
    defaultModel: { modelId: "m", revision: "test" },
  };
  const neverCalled = (async () => {
    throw new Error("describe() must not reach the network");
  }) as unknown as typeof fetch;
  const describeWith = (reasoning: OpenAiCompatCapabilityGrant["reasoning"]) =>
    new OpenAiCompatEngine({ fetch: neverCalled, grant: { network: true, ...(reasoning !== undefined ? { reasoning } : {}) } }, identity).describe();

  test("is set exactly when the grant's replay mode is deepseek", () => {
    expect(describeWith({ replay: "deepseek" }).requiresToolReplay).toBe(true);
    expect(Object.hasOwn(describeWith(undefined), "requiresToolReplay")).toBe(false);
    expect(Object.hasOwn(describeWith({ format: "field" }), "requiresToolReplay")).toBe(false);
    expect(Object.hasOwn(describeWith({ replay: "none" }), "requiresToolReplay")).toBe(false);
    expect(Object.hasOwn(describeWith({ replay: "minimax" }), "requiresToolReplay")).toBe(false);
  });

  test("an engine with no grant at all does not set it", () => {
    expect(Object.hasOwn(new OpenAiCompatEngine({ fetch: neverCalled }, identity).describe(), "requiresToolReplay")).toBe(false);
  });
});
