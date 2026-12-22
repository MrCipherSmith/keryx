// Flow 563 (ADR-0001 P4): one tool loop against a fake Chat Completions endpoint, for tests that compare
// request bodies. Each round's events become the next request's assistant message the way the agent loop
// builds it (`src/commands/agent.ts`), so what round one streamed is what round two may send back.
import type { MessageReasoning, NormalizedEvent, NormalizedMessage, NormalizedRequest, NormalizedToolDefinition, ProviderPort, ProviderReplayItem } from "../types";

export const LOOP_TOOLS: NormalizedToolDefinition[] = [
  { name: "read_file", description: "Read a file", inputSchema: { type: "object", properties: { path: { type: "string" } } } },
];

/** One request as the endpoint saw it: the raw body text and its headers. */
export interface SentRequest {
  readonly body: string;
  readonly headers: Record<string, string>;
}

/** A Chat Completions stream: one record per delta, then the finish reason. */
export function chatStream(deltas: readonly Record<string, unknown>[], finish: "tool_calls" | "stop" = "stop"): string {
  const records = [...deltas.map((delta) => ({ choices: [{ delta }] })), { choices: [{ delta: {}, finish_reason: finish }] }];
  return `${records.map((record) => `data: ${JSON.stringify(record)}\n\n`).join("")}data: [DONE]\n\n`;
}

export const toolCallDelta = (id: string): Record<string, unknown> => ({
  tool_calls: [{ index: 0, id, type: "function", function: { name: "read_file", arguments: '{"path":"a.ts"}' } }],
});

/** A fetch that answers with `streams` in order and records what it was sent. */
export function scriptedEndpoint(streams: readonly string[]): { fetch: typeof fetch; sent: SentRequest[] } {
  const sent: SentRequest[] = [];
  const fetchStub = (async (_input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const stream = streams[sent.length] ?? chatStream([{ content: "done" }]);
    // `new Headers` throws on a name or value a real fetch refuses, so this stub does too.
    sent.push({ body: String(init?.body), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  }) as unknown as typeof fetch;
  return { fetch: fetchStub, sent };
}

export async function collect(provider: ProviderPort, request: NormalizedRequest): Promise<NormalizedEvent[]> {
  const events: NormalizedEvent[] = [];
  for await (const event of provider.stream(request, { attemptId: "attempt" })) events.push(event);
  return events;
}

/** The assistant message a round's events leave in the history, and the tool results that answer its calls. */
export function historyOf(events: readonly NormalizedEvent[]): NormalizedMessage[] {
  const names = new Map(events.filter((e) => e.kind === "tool_call_start").map((e) => [e.toolCallId ?? "", e.toolName ?? ""]));
  const calls = events
    .filter((e) => e.kind === "tool_call_end")
    .map((e) => ({ id: e.toolCallId ?? "", name: names.get(e.toolCallId ?? "") ?? "", arguments: e.input ?? "" }));
  const text = events.filter((e) => e.kind === "reasoning_delta").map((e) => e.text ?? "").join("");
  const replay = events.map((e) => e.replay).filter((item): item is ProviderReplayItem => item !== undefined);
  const reasoning: MessageReasoning = { ...(text.length > 0 ? { text } : {}), ...(replay.length > 0 ? { replay } : {}) };
  return [
    {
      role: "assistant",
      content: events.filter((e) => e.kind === "text_delta").map((e) => e.text ?? "").join(""),
      provenance: "model",
      ...(calls.length > 0 ? { toolCalls: calls } : {}),
      ...(Object.keys(reasoning).length > 0 ? { reasoning } : {}),
    },
    ...calls.map((call): NormalizedMessage => ({ role: "tool", content: `result of ${call.id}`, provenance: "tool", toolCallId: call.id })),
  ];
}

export function loopRequest(
  providerId: string,
  modelId: string,
  messages: NormalizedMessage[],
  extra: Partial<Pick<NormalizedRequest, "tools" | "options" | "promptCacheKey">> = {},
): NormalizedRequest {
  return {
    providerId,
    modelId,
    systemInstruction: "fixture",
    messages,
    budget: { maxOutputTokens: 256, runReservation: 256 },
    stream: true,
    requestId: "loop",
    parentRunId: "loop",
    ...extra,
  };
}

export interface LoopRun {
  readonly sent: readonly SentRequest[];
  /** What each round yielded. */
  readonly rounds: readonly (readonly NormalizedEvent[])[];
}

/** Three rounds with tools, then one request without: `streams` answers them in order, then a plain "done". */
export async function runToolLoop(
  build: (fetchImpl: typeof fetch) => ProviderPort,
  providerId: string,
  modelId: string,
  streams: readonly string[],
): Promise<LoopRun> {
  const endpoint = scriptedEndpoint(streams);
  const provider = build(endpoint.fetch);
  const history: NormalizedMessage[] = [{ role: "user", content: "look at a.ts" }];
  const rounds: NormalizedEvent[][] = [];
  const common = { options: { temperature: 0.4, reasoning: "high" }, promptCacheKey: "session-1" };
  for (const tools of [LOOP_TOOLS, LOOP_TOOLS, LOOP_TOOLS, undefined]) {
    const events = await collect(provider, loopRequest(providerId, modelId, [...history], { ...common, ...(tools === undefined ? {} : { tools }) }));
    rounds.push(events);
    history.push(...historyOf(events));
  }
  return { sent: endpoint.sent, rounds };
}
