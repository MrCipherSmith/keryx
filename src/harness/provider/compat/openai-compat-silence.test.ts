// How long a server may send nothing, and what happens to the connection when nobody reads it any more.

import { describe, expect, spyOn, test } from "bun:test";
import { ENV_MODEL_SILENCE_TIMEOUT, makeProvider } from "../make-provider";
import type { NormalizedEvent, NormalizedRequest } from "../types";
import { LOCAL_SILENCE_TIMEOUT_MS, OpenAiCompatEngine, type OpenAiCompatProviderDeps } from "./openai-compat-provider";

const identity = { defaultBaseUrl: "https://gateway.example", providerRevision: "r", providerId: "gateway", providerLabel: "Gateway" };
const CHUNK = 'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n';

const request: NormalizedRequest = {
  providerId: "gateway",
  modelId: "m",
  systemInstruction: "sys",
  messages: [{ role: "user", content: "hi", provenance: "trusted", ts: "t" }],
  tools: [],
  budget: { maxOutputTokens: 16, runReservation: 16 },
  stream: true,
  requestId: "r1",
  parentRunId: "p1",
};

/** A fetch that answers with `chunks` and then stays open and silent; without chunks the headers never come. */
function silentFetch(chunks?: string[]): { fetch: typeof fetch; signals: AbortSignal[] } {
  const signals: AbortSignal[] = [];
  const fetchFn = (_url: string, init: RequestInit): Promise<Response> => {
    signals.push(init.signal!);
    if (chunks === undefined) {
      return new Promise((_, reject) => init.signal!.addEventListener("abort", () => reject(new Error("aborted"))));
    }
    const body = new ReadableStream<Uint8Array>({
      start: (c) => {
        for (const chunk of chunks) c.enqueue(new TextEncoder().encode(chunk));
      },
    });
    return Promise.resolve(new Response(body, { headers: { "content-type": "text/event-stream" } }));
  };
  return { fetch: fetchFn as unknown as typeof fetch, signals };
}

const LOCAL = { network: true, allowLoopback: true, baseUrl: "http://localhost:8080" } as const;

async function read(deps: OpenAiCompatProviderDeps, signal?: AbortSignal): Promise<NormalizedEvent[]> {
  const events: NormalizedEvent[] = [];
  const stream = new OpenAiCompatEngine(deps, identity).stream(request, { attemptId: "a", ...(signal === undefined ? {} : { signal }) });
  for await (const event of stream) events.push(event);
  return events;
}

describe("a server that sends nothing", () => {
  test("no headers: one retryable error that says so, and the connection is closed", async () => {
    const { fetch, signals } = silentFetch();
    const events = await read({ fetch, grant: LOCAL, headersTimeoutMs: 20 });
    expect(events).toHaveLength(1);
    expect(events[0]?.error).toMatchObject({ kind: "unavailable", retryable: true, detail: { serverSilent: true } });
    expect(events[0]?.error?.message).toContain("waiting for the response to start");
    expect(signals[0]?.aborted).toBe(true);
  });

  test("silence inside the answer is marked the same way", async () => {
    const { fetch } = silentFetch([CHUNK]);
    const events = await read({ fetch, grant: LOCAL, idleTimeoutMs: 20 });
    expect(events.at(-1)?.error?.detail?.serverSilent).toBe(true);
  });

  test("a remote gateway that stalls is an outage, which the host keeps retrying as before", async () => {
    const events = await read({ fetch: silentFetch().fetch, grant: { network: true }, headersTimeoutMs: 20 });
    expect(events[0]?.error).toMatchObject({ kind: "unavailable", retryable: true, detail: { maybeBilled: true } });
    expect(events[0]?.error?.detail?.serverSilent).toBeUndefined();
  });

  test("the operator's abort is a cancellation, not a silent server", async () => {
    const controller = new AbortController();
    const { fetch } = silentFetch();
    setTimeout(() => controller.abort(), 10);
    const events = await read({ fetch, grant: { network: true } }, controller.signal);
    expect(events.map((e) => e.error?.kind)).toEqual(["cancelled"]);
  });

  test("a reader that stops half way closes the connection, so the server stops generating", async () => {
    const { fetch, signals } = silentFetch([CHUNK]);
    for await (const event of new OpenAiCompatEngine({ fetch, grant: { network: true } }, identity).stream(request, { attemptId: "a" })) {
      if (event.kind === "text_delta") break;
    }
    expect(signals[0]?.aborted).toBe(true);
  });
});

describe("the limits in force", () => {
  /** The delays of every timer set while one short answer is read. */
  async function limits(baseUrl: string, env: Record<string, string> = {}): Promise<Set<number>> {
    const { fetch } = silentFetch([`${CHUNK}data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n`]);
    const provider = makeProvider("ollama", "m", { fetch, baseUrl, env });
    const spy = spyOn(globalThis, "setTimeout");
    try {
      for await (const _ of provider.stream(request, { attemptId: "a" }));
      return new Set(spy.mock.calls.map((call) => Number(call[1])));
    } finally {
      spy.mockRestore();
    }
  }

  test("a local server gets twenty minutes everywhere, a remote one ten for the start and two inside the answer", async () => {
    expect(await limits("http://localhost:11434")).toEqual(new Set([LOCAL_SILENCE_TIMEOUT_MS]));
    expect(await limits("https://gateway.example")).toEqual(new Set([600_000, 120_000]));
  });

  test(`${ENV_MODEL_SILENCE_TIMEOUT} replaces them all; a value that is not a number of seconds changes nothing`, async () => {
    expect(await limits("http://localhost:11434", { [ENV_MODEL_SILENCE_TIMEOUT]: "90" })).toEqual(new Set([90_000]));
    for (const bad of ["", "0", "-5", "soon"]) {
      expect(await limits("http://localhost:11434", { [ENV_MODEL_SILENCE_TIMEOUT]: bad })).toEqual(new Set([LOCAL_SILENCE_TIMEOUT_MS]));
    }
  });
});
