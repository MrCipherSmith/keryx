// Wire shape of a request-only note (`NormalizedMessage.requestNote`, `src/session/plan-notes.ts`)
// per adapter family. A note follows a non-user history message, usually a tool result, which some
// wire formats map to a user-role turn: those merge the note into that turn.

import { describe, expect, test } from "bun:test";
import { AnthropicProvider } from "./anthropic/anthropic-provider";
import { OpenAiCompatEngine } from "./compat/openai-compat-provider";
import { GeminiProvider } from "./gemini/gemini-provider";
import { OpenAiProvider } from "./openai/openai-provider";
import type { NormalizedMessage, NormalizedRequest, ProviderPort } from "./types";

const note: NormalizedMessage = { role: "user", content: "PLAN", provenance: "harness", requestNote: true };

const afterToolResult: NormalizedMessage[] = [
  { role: "user", content: "go" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
  { role: "tool", content: "file text", toolCallId: "c1" },
  note,
];

const afterAssistant: NormalizedMessage[] = [{ role: "user", content: "go" }, { role: "assistant", content: "ok" }, note];

/** The body the adapter sends for `messages`. The response is an empty stream: only the request matters. */
async function wireBody(build: (fetch: typeof globalThis.fetch) => ProviderPort, messages: NormalizedMessage[]): Promise<Record<string, unknown>> {
  const bodies: string[] = [];
  const fetch = (async (_input: unknown, init?: RequestInit) => {
    bodies.push(String(init?.body));
    return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof globalThis.fetch;
  const request: NormalizedRequest = {
    providerId: "p",
    modelId: "m",
    systemInstruction: "sys",
    messages,
    budget: { maxOutputTokens: 32, runReservation: 32 },
    stream: true,
    requestId: "r",
    parentRunId: "run",
  };
  for await (const _event of build(fetch).stream(request, { attemptId: "a" })) {
    // drain
  }
  expect(bodies).toHaveLength(1);
  // `cache_control` marks where to cache; it is not content.
  return JSON.parse(bodies[0]!, (key, value) => (key === "cache_control" ? undefined : value)) as Record<string, unknown>;
}

const grant = { network: true as const, apiKey: "test-key" };

describe("a request note on the Anthropic wire", () => {
  const build = (fetch: typeof globalThis.fetch): ProviderPort => new AnthropicProvider({ fetch, grant });

  test("joins the tool-result turn, after the tool_result block", async () => {
    const { messages } = await wireBody(build, afterToolResult);
    expect((messages as { role: string }[]).map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect((messages as { content: unknown }[])[2]!.content).toEqual([
      { type: "tool_result", tool_use_id: "c1", content: "file text" },
      { type: "text", text: "PLAN" },
    ]);
  });

  test("joins a plain user turn as a second text block", async () => {
    const { messages } = await wireBody(build, [{ role: "system", content: "earlier" }, note]);
    expect(messages).toEqual([{ role: "user", content: [{ type: "text", text: "earlier" }, { type: "text", text: "PLAN" }] }]);
  });

  test("is its own user turn after an assistant message", async () => {
    const { messages } = await wireBody(build, afterAssistant);
    expect((messages as { role: string }[]).map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  });
});

describe("a request note on the Gemini wire", () => {
  const build = (fetch: typeof globalThis.fetch): ProviderPort => new GeminiProvider({ fetch, grant });

  test("joins the function-response turn, after the functionResponse part", async () => {
    const { contents } = await wireBody(build, afterToolResult);
    const turns = contents as { role: string; parts: Record<string, unknown>[] }[];
    expect(turns.map((turn) => turn.role)).toEqual(["user", "model", "user"]);
    expect(turns[2]!.parts).toHaveLength(2);
    expect(turns[2]!.parts[0]).toHaveProperty("functionResponse");
    expect(turns[2]!.parts[1]).toEqual({ text: "PLAN" });
  });

  test("is its own user turn after a model message", async () => {
    const { contents } = await wireBody(build, afterAssistant);
    expect((contents as unknown[])[2]).toEqual({ role: "user", parts: [{ text: "PLAN" }] });
  });
});

describe("a request note on the OpenAI wires", () => {
  test("Responses: a user message after function_call_output", async () => {
    const { input } = await wireBody((fetch) => new OpenAiProvider({ fetch, grant }), afterToolResult);
    const items = input as Record<string, unknown>[];
    expect(items.slice(-2)).toEqual([
      { type: "function_call_output", call_id: "c1", output: "file text" },
      { type: "message", role: "user", content: [{ type: "input_text", text: "PLAN" }] },
    ]);
  });

  test("compat: a user message after the tool message", async () => {
    const identity = {
      providerId: "compat-note-fixture",
      providerRevision: "test",
      defaultBaseUrl: "http://localhost:43127",
      defaultModel: { modelId: "m", revision: "test" },
      providerLabel: "Compat note fixture",
    };
    const { messages } = await wireBody(
      (fetch) => new OpenAiCompatEngine({ fetch, grant: { network: true, baseUrl: identity.defaultBaseUrl, allowLoopback: true } }, identity),
      afterToolResult,
    );
    expect((messages as unknown[]).slice(-2)).toEqual([
      { role: "tool", tool_call_id: "c1", content: "file text" },
      { role: "user", content: "PLAN" },
    ]);
  });
});
