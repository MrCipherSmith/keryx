// Claude's prefix check, offline: `checkingApi` does what Anthropic's documentation says the
// API does. It signs each thinking block with what it received before it, and answers 400 to a
// request whose blocks no longer match. The histories are rewritten by the session's own code.
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { trimOldReplay } from "../../session/bounded-request";
import { pruneToolOutputs } from "../../session/prune";
import { resolveModelCapability } from "../routing/model-capability-resolve";
import { AnthropicProvider } from "./anthropic/anthropic-provider";
import { bindThinking } from "./bound-thinking";
import { OpenAiCompatEngine } from "./compat/openai-compat-provider";
import { chatStream, collect, historyOf, LOOP_TOOLS, toolCallDelta } from "./compat/replay-loop.test-support";
import type { NormalizedEvent, NormalizedMessage, NormalizedToolDefinition, ProviderPort } from "./types";

type Json = Record<string, unknown>;

const BOUND = "claude-opus-5-5";
const UNBOUND = "claude-opus-5";

const refusal = (message: string): Response =>
  Response.json({ type: "error", error: { type: "invalid_request_error", message } }, { status: 400 });
const mismatch = (): Response => refusal("Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block.");

/** One wire's shape: how to read a message's signatures, and how to stream a reply with a new one. */
interface Wire {
  readonly signaturesOf: (message: Json) => string[];
  readonly withoutThinking: (message: Json) => Json;
  readonly reply: (round: number, signature: string) => string;
}

const sse = (events: readonly Json[]): string => events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join("");
const thinkingEvents = (index: number, signature: string): Json[] => [
  { type: "content_block_start", index, content_block: { type: "thinking" } },
  { type: "content_block_delta", index, delta: { type: "signature_delta", signature } },
  { type: "content_block_stop", index },
];
const blocksOf = (message: Json): Json[] => (Array.isArray(message.content) ? (message.content as Json[]) : [{ type: "text", text: message.content }]);

const MESSAGES_API: Wire = {
  signaturesOf: (message) => blocksOf(message).flatMap((block) => (block.type === "thinking" ? [String(block.signature)] : [])),
  withoutThinking: (message) => ({ role: message.role, content: blocksOf(message).filter((block) => block.type !== "thinking") }),
  reply: (round, signature) =>
    sse([
      { type: "message_start", message: { usage: { input_tokens: 1 } } },
      ...thinkingEvents(0, signature),
      { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: `call_${round}`, name: "read_file" } },
      { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":"a.ts"}' } },
      { type: "content_block_stop", index: 1 },
      { type: "message_stop" },
    ]),
};

const CHAT_COMPLETIONS: Wire = {
  signaturesOf: (message) => ((message.reasoning_details as Json[] | undefined) ?? []).map((detail) => String(detail.signature)),
  withoutThinking: ({ reasoning_details: _details, ...message }) => message,
  reply: (round, signature) =>
    chatStream([{ reasoning_details: [{ type: "reasoning.text", text: "why", signature, index: 0 }] }, toolCallDelta(`call_${round}`)], "tool_calls"),
};

/** `sent` holds how many thinking blocks each request carried, `statuses` what it was answered. */
function checkingApi(wire: Wire) {
  const sent: number[] = [];
  const statuses: number[] = [];
  const recorded = new Map<string, { before: string; previous: string | undefined }>();
  const text = (value: unknown): string => JSON.stringify(value, (key, held) => (key === "cache_control" ? undefined : held));
  const fetchImpl = (async (_url: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const body = JSON.parse(String(init?.body)) as Json;
    const before: unknown[] = [body.system, body.tools];
    let previous: string | undefined;
    let count = 0;
    let valid = true;
    for (const message of body.messages as Json[]) {
      for (const signature of wire.signaturesOf(message)) {
        const record = recorded.get(signature);
        valid &&= record?.before === text(before) && (count === 0 || record.previous === previous);
        previous = signature;
        count += 1;
      }
      before.push(wire.withoutThinking(message));
    }
    sent.push(count);
    statuses.push(valid ? 200 : 400);
    if (!valid) return mismatch();
    const signature = `sig-${sent.length}`;
    recorded.set(signature, { before: text(before), previous });
    return new Response(wire.reply(sent.length, signature), { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, sent, statuses };
}

interface Surface {
  readonly name: string;
  readonly wire: Wire;
  readonly model: (id: string) => string;
  readonly build: (fetchImpl: typeof fetch) => ProviderPort;
}

const ANTHROPIC: Surface = {
  name: "the Anthropic API",
  wire: MESSAGES_API,
  model: (id) => id,
  build: (fetchImpl) => new AnthropicProvider({ fetch: fetchImpl, grant: { network: true, apiKey: "fixture" } }),
};

const OPENROUTER: Surface = {
  name: "Claude behind OpenRouter",
  wire: CHAT_COMPLETIONS,
  model: (id) => `anthropic/${id}`,
  build: (fetchImpl) =>
    new OpenAiCompatEngine(
      { fetch: fetchImpl, grant: { network: true, modelProfile: (modelId) => resolveModelCapability({ providerId: "openrouter", modelId }) } },
      { providerId: "openrouter", providerRevision: "t", defaultBaseUrl: "https://openrouter.ai/api", defaultModel: { modelId: "m", revision: "t" }, providerLabel: "OpenRouter" },
    ),
};

/** A session on one surface: `round` sends the history as it stands and adds the reply to it. */
function session(surface: Surface, modelId = BOUND) {
  const api = checkingApi(surface.wire);
  const state = {
    provider: surface.build(api.fetch),
    history: [{ role: "user", content: "read the files" }] as NormalizedMessage[],
    system: "you are keryx",
    tools: LOOP_TOOLS as NormalizedToolDefinition[] | undefined,
  };
  const round = async (): Promise<NormalizedEvent[]> => {
    const events = await collect(state.provider, {
      providerId: "p",
      modelId: surface.model(modelId),
      systemInstruction: state.system,
      messages: [...state.history],
      ...(state.tools === undefined ? {} : { tools: state.tools }),
      budget: { maxOutputTokens: 2048, runReservation: 2048 },
      stream: true,
      requestId: "r",
      parentRunId: "r",
    });
    if (!events.some((event) => event.kind === "provider_error")) state.history.push(...historyOf(events));
    return events;
  };
  const rounds = async (count: number): Promise<void> => {
    for (let i = 0; i < count; i += 1) await round();
  };
  return { api, state, round, rounds };
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe.each([ANTHROPIC, OPENROUTER, { ...OPENROUTER, name: "OpenRouter's alias of the newest Claude", model: (id: string) => (id === BOUND ? "~anthropic/claude-opus-latest" : `anthropic/${id}`) }])("a model that checks what its thinking was written after: $name", (surface) => {
  test("an untouched history keeps every block", async () => {
    const s = session(surface);
    await s.rounds(5);
    expect(s.api.sent).toEqual([0, 1, 2, 3, 4]);
    expect(s.api.statuses).toEqual([200, 200, 200, 200, 200]);
  });

  test("leaving out the oldest blocks keeps the rest", async () => {
    const s = session(surface);
    await s.rounds(5);
    s.state.history = trimOldReplay(s.state.history);
    await s.rounds(2);
    expect(s.api.sent.slice(5)).toEqual([3, 4]);
    expect(s.api.statuses.slice(5)).toEqual([200, 200]);
  });

  test("the session's own pruning drops the blocks after what it cleared, and the next ones are kept again", async () => {
    const sessionDir = mkdtempSync(join(tmpdir(), "bound-thinking-"));
    dirs.push(sessionDir);
    const s = session(surface);
    for (let i = 0; i < 6; i += 1) {
      await s.round();
      const result = s.state.history.pop()!;
      s.state.history.push({ ...result, content: `${result.content} ${"line of output\n".repeat(4000)}` });
    }
    const before = JSON.stringify(s.state.history);
    await pruneToolOutputs(s.state.history, { sessionDir });
    expect(JSON.stringify(s.state.history)).not.toBe(before);
    expect(s.state.history.filter((m) => m.reasoning?.replay !== undefined)).toHaveLength(3);
    await s.rounds(3);
    expect(s.api.sent.slice(6)).toEqual([0, 1, 2]);
    expect(s.api.statuses).toEqual(Array(9).fill(200));
  });

  test("another system instruction or tool list drops every earlier block", async () => {
    const s = session(surface);
    await s.rounds(2);
    s.state.system = "you are keryx, rebuilt";
    await s.rounds(2);
    s.state.tools = [...LOOP_TOOLS, { name: "bus_send", inputSchema: { type: "object" } }];
    await s.rounds(2);
    expect(s.api.sent).toEqual([0, 1, 0, 1, 0, 1]);
    expect(s.api.statuses).toEqual(Array(6).fill(200));
  });

  test("a request without tools between two with them: the blocks before it come back", async () => {
    const s = session(surface);
    await s.rounds(2);
    s.state.tools = undefined;
    await s.round();
    s.state.tools = LOOP_TOOLS;
    await s.rounds(2);
    expect(s.api.sent).toEqual([0, 1, 0, 2, 3]);
    expect(s.api.statuses).toEqual(Array(5).fill(200));
  });

  test("a block saved without a binding is not sent", async () => {
    const s = session(surface);
    await s.rounds(2);
    for (const message of s.state.history) for (const item of message.reasoning?.replay ?? []) delete item.boundTo;
    await s.round();
    expect(s.api.sent).toEqual([0, 1, 0]);
  });

  test("a model without the check is sent every block, and its blocks carry no binding", async () => {
    const s = session(surface, UNBOUND);
    await s.rounds(2);
    s.state.system = "you are keryx, rebuilt";
    await s.round();
    expect(s.api.sent).toEqual([0, 1, 2]);
    expect(JSON.stringify(s.state.history)).not.toContain("boundTo");
    // This endpoint checks whatever the model is: what a checking model would have answered.
    expect(s.api.statuses).toEqual([200, 200, 400]);
  });
});

describe("the Anthropic adapter", () => {
  test("a refusal its fingerprint did not foresee is answered without earlier thinking, and the session goes on", async () => {
    const s = session(ANTHROPIC);
    await s.rounds(2);
    let refused = 0;
    s.state.provider = ANTHROPIC.build((async (url: RequestInfo | URL, init?: RequestInit) => {
      if (!String(init?.body).includes("sig-1")) return s.api.fetch(url, init);
      refused += 1;
      return mismatch();
    }) as unknown as typeof fetch);
    await s.rounds(2);
    expect(refused).toBe(1);
    expect(s.api.sent).toEqual([0, 1, 0, 1]);
    expect(s.api.statuses).toEqual([200, 200, 200, 200]);
  });

  test("the refused blocks stay out, also when the second answer brought no thinking of its own", async () => {
    const s = session(ANTHROPIC);
    await s.rounds(2);
    const sent: number[] = [];
    const plain = sse([
      { type: "message_start", message: {} },
      { type: "content_block_start", index: 0, content_block: { type: "text" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "message_stop" },
    ]);
    s.state.provider = ANTHROPIC.build((async (_url: RequestInfo | URL, init?: RequestInit) => {
      sent.push((JSON.parse(String(init?.body)) as { messages: Json[] }).messages.flatMap(MESSAGES_API.signaturesOf).length);
      return sent.at(-1) === 0 ? new Response(plain) : mismatch();
    }) as unknown as typeof fetch);
    await s.rounds(3);
    expect(sent).toEqual([2, 0, 0, 0]);
  });

  test("another 400 is reported, not repeated", async () => {
    const s = session(ANTHROPIC);
    await s.round();
    let calls = 0;
    s.state.provider = ANTHROPIC.build((async () => {
      calls += 1;
      return refusal("max_tokens is too large");
    }) as unknown as typeof fetch);
    expect((await s.round()).at(-1)?.error?.message).toContain("max_tokens is too large");
    expect(calls).toBe(1);
  });

  test("a thinking block written after text gets no binding: it would be sent back before that text", async () => {
    const s = session(ANTHROPIC);
    const stream = sse([
      { type: "message_start", message: {} },
      ...thinkingEvents(0, "first"),
      { type: "content_block_start", index: 1, content_block: { type: "text" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: "so" } },
      { type: "content_block_stop", index: 1 },
      ...thinkingEvents(2, "second"),
      { type: "message_stop" },
    ]);
    s.state.provider = ANTHROPIC.build((async () => new Response(stream)) as unknown as typeof fetch);
    const replayed = (await s.round()).flatMap((event) => event.replay ?? []);
    expect(replayed.map((item) => item.boundTo !== undefined)).toEqual([true, false]);
  });

  test("a round of two thinking blocks is sent back whole", async () => {
    const s = session(ANTHROPIC);
    const bodies: string[] = [];
    s.state.provider = ANTHROPIC.build((async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(String(init?.body));
      return new Response(
        sse([
          { type: "message_start", message: {} },
          ...thinkingEvents(0, "first"),
          ...thinkingEvents(1, "second"),
          { type: "content_block_start", index: 2, content_block: { type: "text" } },
          { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "so" } },
          { type: "message_stop" },
        ]),
      );
    }) as unknown as typeof fetch);
    await s.rounds(2);
    const messages = (JSON.parse(bodies[1]!) as { messages: Json[] }).messages;
    expect(MESSAGES_API.signaturesOf(messages[1]!)).toEqual(["first", "second"]);
  });
});

test("of two unbroken runs the newer one is sent", () => {
  const messages = [{ thinking: [], rest: "question" }];
  const { next } = bindThinking("head", messages);
  const older = { providerId: "anthropic", kind: "thinking", data: "older", boundTo: next };
  const newer = { providerId: "anthropic", kind: "thinking", data: "newer", boundTo: bindThinking("head", [...messages, { thinking: [], rest: "answer" }]).next };
  const { sendable } = bindThinking("head", [...messages, { thinking: [older], rest: "answer" }, { thinking: [newer], rest: "more" }]);
  expect([...sendable]).toEqual([newer]);
});
