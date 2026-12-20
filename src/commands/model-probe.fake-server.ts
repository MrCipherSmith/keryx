// Test support for `keryx model probe` (ADR-0001 model profiles, flow P5): an
// in-process fake OpenAI-compatible server behind an injected `fetch`. Each
// option switches one behaviour the probe has to tell apart.

export interface FakeServerOptions {
  readonly modelId?: string;
  /** `context_length` the `/models` entry reports; absent = none reported. */
  readonly window?: number;
  /** `unauthorized` answers every chat request with 401; `missing` with 404. */
  readonly chat?: "ok" | "missing" | "unauthorized";
  /** Refuse `max_tokens` with OpenAI's "use max_completion_tokens" 400. */
  readonly requireMaxCompletionTokens?: boolean;
  /** 400 on any body field outside the known set. */
  readonly rejectUnknownFields?: boolean;
  /** Effort values accepted; `ignore` accepts any value, the bogus one included. */
  readonly efforts?: readonly string[] | "ignore";
  /** `auto`: a repeated prefix is cached; `key`: only with `prompt_cache_key`; `none`: never. */
  readonly cache?: "auto" | "key" | "none";
  /** Whether `/v1/responses` exists; `payment-required` answers it with 402. */
  readonly responses?: boolean | "payment-required";
  /** Reasoning tokens reported per effort value. */
  readonly reasoningTokens?: Readonly<Record<string, number>>;
  /** Answer the n-th chat request (0-based) with 429. */
  readonly rateLimitChatRequest?: number;
}

export interface FakeRequest {
  readonly method: string;
  readonly path: string;
  readonly body: Record<string, unknown> | undefined;
  readonly authorization: string | null;
}

const KNOWN_FIELDS = new Set(["model", "stream", "max_tokens", "max_completion_tokens", "messages", "reasoning_effort", "prompt_cache_key"]);

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function error(status: number, message: string): Response {
  return json(status, { error: { message } });
}

export function fakeOpenAiServer(options: FakeServerOptions = {}): { fetch: typeof fetch; requests: FakeRequest[] } {
  const modelId = options.modelId ?? "test-model";
  const cacheMode = options.cache ?? "auto";
  const seen = new Set<string>();
  const requests: FakeRequest[] = [];
  let chatCount = 0;

  const cached = (prefix: string, key: unknown): number => {
    if (cacheMode === "none") return 0;
    if (cacheMode === "key" && typeof key !== "string") return 0;
    const id = `${prefix}\u0000${cacheMode === "key" ? String(key) : ""}`;
    const hit = seen.has(id);
    seen.add(id);
    return hit ? 1024 : 0;
  };

  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    const headers = new Headers(init?.headers);
    requests.push({ method, path: url.pathname, body, authorization: headers.get("authorization") });

    if (method === "GET" && url.pathname === "/v1/models") {
      return json(200, { data: [{ id: modelId, ...(options.window !== undefined ? { context_length: options.window } : {}) }] });
    }
    if (method === "POST" && url.pathname === "/v1/chat/completions" && body !== undefined) {
      const n = chatCount;
      chatCount += 1;
      if (options.chat === "unauthorized") return error(401, "invalid api key");
      if (options.chat === "missing") return error(404, "not found");
      if (options.rateLimitChatRequest === n) return error(429, "rate limited");
      if (options.requireMaxCompletionTokens === true && "max_tokens" in body) {
        return error(400, "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.");
      }
      if (options.rejectUnknownFields === true) {
        const unknown = Object.keys(body).filter((key) => !KNOWN_FIELDS.has(key));
        if (unknown.length > 0) return error(400, `Unrecognized request argument supplied: ${unknown.join(", ")}`);
      }
      const effort = body.reasoning_effort;
      if (effort !== undefined && options.efforts !== "ignore" && !(options.efforts ?? []).includes(String(effort))) {
        return error(400, `Invalid value for reasoning_effort: ${String(effort)}`);
      }
      const messages = body.messages as { role: string; content: string }[];
      const prefix = messages.find((message) => message.role === "system")?.content ?? "";
      const cachedTokens = prefix.length > 0 ? cached(prefix, body.prompt_cache_key) : 0;
      const reasoning = typeof effort === "string" ? options.reasoningTokens?.[effort] : undefined;
      return json(200, {
        choices: [{ message: { role: "assistant", content: "ok" } }],
        usage: {
          prompt_tokens: 1600,
          completion_tokens: 2,
          prompt_tokens_details: { cached_tokens: cachedTokens },
          ...(reasoning !== undefined ? { completion_tokens_details: { reasoning_tokens: reasoning } } : {}),
        },
      });
    }
    if (method === "POST" && url.pathname === "/v1/responses" && body !== undefined) {
      if (options.responses === "payment-required") return error(402, "insufficient credits");
      if (options.responses !== true) return error(404, "not found");
      const input = body.input as { role: string; content: string }[];
      const prefix = input.find((message) => message.role === "system")?.content ?? "";
      return json(200, {
        output: [],
        usage: { input_tokens: 1600, output_tokens: 2, input_tokens_details: { cached_tokens: cached(prefix, body.prompt_cache_key) } },
      });
    }
    return error(404, "not found");
  };
  return { fetch: handler as typeof fetch, requests };
}

/** Deterministic nonces: `n0`, `n1`, ... */
export function counterNonce(): () => string {
  let n = 0;
  return () => `n${n++}`;
}
