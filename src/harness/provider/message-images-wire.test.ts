// How each adapter family writes the picture of a tool result.

import { expect, test } from "bun:test";
import { AnthropicProvider } from "./anthropic/anthropic-provider";
import { OpenAiCompatEngine } from "./compat/openai-compat-provider";
import { GeminiProvider } from "./gemini/gemini-provider";
import { OpenAiProvider } from "./openai/openai-provider";
import type { NormalizedMessage, ProviderPort } from "./types";

const picture = (mime: "image/png" | "image/gif" = "image/png") => ({ mime, width: 1, height: 1, data: "QUJD" });
const history = (mime?: "image/gif"): NormalizedMessage[] => [
  { role: "user", content: "look" },
  { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }, { id: "c2", name: "read_file", arguments: "{}" }] },
  { role: "tool", content: "Picture", toolCallId: "c1", images: [picture(mime)] },
  { role: "tool", content: "text", toolCallId: "c2" },
];

type Fetch = typeof globalThis.fetch;
const grant = { network: true as const, apiKey: "test-key" };

async function wire(build: (fetch: Fetch) => ProviderPort, field: string, messages: NormalizedMessage[], modelId = "m"): Promise<unknown[]> {
  let body = "";
  const fetch = (async (_input: unknown, init?: RequestInit) => {
    body = String(init?.body);
    return new Response("", { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as Fetch;
  const request = {
    providerId: "p", modelId, systemInstruction: "", messages, budget: { maxOutputTokens: 32, runReservation: 32 }, stream: true, requestId: "r", parentRunId: "run",
  };
  for await (const _event of build(fetch).stream(request, { attemptId: "a" })) {
    // drain
  }
  return (JSON.parse(body, (key, value) => (key === "cache_control" ? undefined : value)) as Record<string, unknown[]>)[field]!;
}

test("Anthropic: inside the tool_result", async () => {
  const messages = await wire((fetch) => new AnthropicProvider({ fetch, grant }), "messages", history());
  expect(JSON.stringify(messages)).toContain(
    JSON.stringify({
      type: "tool_result",
      tool_use_id: "c1",
      content: [{ type: "text", text: "Picture" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "QUJD" } }],
    }),
  );
});

test("OpenAI Responses: inside the function_call_output", async () => {
  const input = await wire((fetch) => new OpenAiProvider({ fetch, grant }), "input", history());
  expect(input).toContainEqual({
    type: "function_call_output",
    call_id: "c1",
    output: [{ type: "input_text", text: "Picture" }, { type: "input_image", detail: "auto", image_url: "data:image/png;base64,QUJD" }],
  });
  expect(input).toContainEqual({ type: "function_call_output", call_id: "c2", output: "text" });
});

test("OpenAI-compatible: one user message after every result of the batch", async () => {
  const build = (fetch: Fetch): ProviderPort =>
    new OpenAiCompatEngine({ fetch, grant: { ...grant, baseUrl: "https://gateway.example" } }, { providerId: "p", providerRevision: "test", defaultBaseUrl: "https://gateway.example" });
  const next: NormalizedMessage = { role: "assistant", content: "seen" };
  const messages = (await wire(build, "messages", [...history(), next])) as { role: string; content: unknown }[];
  expect(messages.map(({ role }) => role)).toEqual(["user", "assistant", "tool", "tool", "user", "assistant"]);
  expect(messages[4]!.content).toEqual([
    { type: "text", text: expect.stringContaining("tool call c1") },
    { type: "image_url", image_url: { url: "data:image/png;base64,QUJD" } },
  ]);
  expect(((await wire(build, "messages", history())) as { role: string }[]).at(-1)!.role).toBe("user");
});

test("Gemini: inside the functionResponse from Gemini 3, next to it before, and never a GIF", async () => {
  const parts = async (modelId: string, mime?: "image/gif"): Promise<Record<string, unknown>[]> => {
    const contents = (await wire((fetch) => new GeminiProvider({ fetch, grant }), "contents", history(mime), modelId)) as { parts: Record<string, unknown>[] }[];
    return contents[2]!.parts;
  };
  const inline = { inlineData: { mimeType: "image/png", data: "QUJD" } };
  const three = await parts("gemini-3.1-pro");
  expect(three).toHaveLength(1);
  expect((three[0]!.functionResponse as { parts: unknown }).parts).toEqual([inline]);
  const two = await parts("gemini-2.5-pro");
  expect((two[0]!.functionResponse as object)).not.toHaveProperty("parts");
  expect(two[1]).toEqual(inline);
  expect(JSON.stringify(await parts("gemini-2.5-pro", "image/gif"))).not.toContain("QUJD");
});
