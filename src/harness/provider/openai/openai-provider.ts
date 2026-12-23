// Native OpenAI Responses-API provider adapter (flow 183, T6 / AC1/AC5/AC6).
//
// A THIN `fetch` + SSE adapter over the OpenAI **Responses API** (`POST
// /v1/responses`, `stream:true`) — NOT the older Chat Completions
// `/v1/chat/completions` shape the extracted `OpenAiCompatEngine` engine
// speaks. Built to `AnthropicProvider`'s exact template: capability-grant
// gated, NO vendor SDK, only the injected `fetch`, the neutral W5 port types,
// the reused (genuinely generic, despite its name/location)
// `AnthropicSSEParser` `text/event-stream` framer, and the reused W15
// private-egress predicate cross this module's boundary.
//
// Responses API is chosen over Chat Completions per this flow's
// `plan.md`/`description.md` research: Chat Completions stays supported, but
// new agentic features (reasoning summaries, hosted tools) land only in
// Responses — see `.metaproject/flows/183-.../plan.md`'s "OpenAI: Responses
// API" section for the sourced wire-shape research this module implements.
//
// Determinism / offline: `fetch` is always injected via `deps.fetch` (the
// global is never touched); no `Math.random`; the retry-date clock is injectable. Every yielded
// event/error is scrubbed of the credential before it leaves this module, and
// nothing is ever persisted (storage-off).

import type { ReasoningEffortLevel } from "../../../lib/reasoning-effort";
import { isPrivateEgressHost } from "../../mutation/guard";
import type { ReasoningWire } from "../../routing/model-capability";
import type { ReasoningEffortSupport } from "../../routing/reasoning-effort-support";
// A-6 (flow 356): the shared wrapper, not a local copy — see `provider-port.ts`'s doc comment.
import { nativeReasoningProfile, planNativeEffort, type NativeReasoningProfileResolver } from "../native-reasoning";
import { isTransportFailure, retryableFor, withRetryAfter } from "../provider-port";
import { linkToolCalls } from "../tool-call-linking";
import type {
  MessageReasoning,
  NormalizedError,
  NormalizedEvent,
  NormalizedMessage,
  NormalizedRequest,
  NormalizedUsage,
  ProviderCapabilities,
  ProviderDescription,
  ProviderErrorKind,
  ProviderPort,
  StreamOptions,
} from "../types";
import { AnthropicSSEParser } from "../anthropic/sse";

/** Explicit capability grant authorizing this adapter to reach the network. */
export interface OpenAiCapabilityGrant {
  readonly network: true;
  readonly apiKey: string;
  readonly baseUrl?: string;
}

/** Injected dependencies. `fetch` is mandatory (never the global); `grant` gates egress. */
export interface OpenAiProviderDeps {
  readonly fetch: typeof fetch;
  readonly grant?: OpenAiCapabilityGrant;
  /** Explicit subscription transport; never inferred from an API credential. */
  readonly codex?: { readonly accountId: string };
  readonly clock?: () => number;
  /**
   * The profile of a model on this provider (ADR-0001), which names the reasoning levels
   * it takes and the wire that carries them. Absent, or answering nothing, the curated
   * profile is used; a throw reads as no answer. The request never fails on it.
   */
  readonly reasoningProfile?: NativeReasoningProfileResolver;
  /**
   * Deadline (ms) for the first stream byte to arrive after the response
   * headers resolve. Guards a connection the API accepted but never started
   * answering. Defaults to {@link DEFAULT_STREAM_TIMEOUT_MS} (120s).
   */
  readonly firstByteTimeoutMs?: number;
  /**
   * Deadline (ms) between successive stream chunks once the first byte has
   * arrived. Guards a connection that started answering and then stalled.
   * Defaults to {@link DEFAULT_STREAM_TIMEOUT_MS} (120s).
   */
  readonly idleTimeoutMs?: number;
}

/** One model advertised by {@link OpenAiProvider.descriptorDocument}. */
export interface OpenAiModelDescriptor {
  modelId: string;
  revision: string;
}

/**
 * The durable, schema-validating descriptor document for the OpenAI provider.
 * Validates against the frozen `provider-descriptor.schema.json` with
 * storage/retention/continuation pinned to `false` (storage-off contract).
 */
export interface OpenAiProviderDescriptorDocument {
  schemaVersion: number;
  providerId: string;
  providerRevision: string;
  models: OpenAiModelDescriptor[];
  capabilities: {
    streaming: boolean;
    tools: boolean;
    parallelToolCalls: boolean;
    cancellation: boolean;
    structuredOutput?: boolean;
  };
  remoteState: { storage: false; retention: false; continuation: false };
}

/** Public OpenAI Responses API base URL used when the grant supplies none. */
const DEFAULT_BASE_URL = "https://api.openai.com";
/**
 * This adapter's provider id — advertised on `describe()`/`descriptorDocument()`
 * and the value a {@link ProviderReplayItem} must carry for
 * {@link toResponsesInput} to replay it (flow 268 T14). A replay item
 * stamped with a different provider's id is never this adapter's to
 * interpret and is ignored.
 */
const PROVIDER_ID = "openai";
/** Stable provider revision advertised by `describe()` / `descriptorDocument()`. */
const PROVIDER_REVISION = "openai-responses-2026-08";
/** The single model this adapter fixture pins. */
const DEFAULT_MODEL: OpenAiModelDescriptor = {
  modelId: "gpt-4.1",
  revision: "2026-08",
};

/** A normalized event without its per-attempt bookkeeping fields. */
type EventBody = Omit<NormalizedEvent, "sequence" | "attemptId">;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The path a field wire must name for this adapter to build the Responses API's `reasoning.effort`. */
const EFFORT_WIRE_PATH = "reasoning.effort";

/** True when this adapter can build the wire: the one `reasoning: { effort }` field. */
function canBuildEffortWire(wire: ReasoningWire): boolean {
  return wire.kind === "field" && wire.path === EFFORT_WIRE_PATH;
}

/**
 * What this adapter sends as `reasoning.effort` for `requested` on `modelId` (flow 550,
 * ADR-0001 P4): the plan {@link planNativeEffort} makes from the model's profile, which
 * `stream` follows too. `providerId` is `openai` or, for the subscription transport the
 * Codex provider builds through this adapter, `openai-codex`; `resolve` is the dependency's
 * profile resolver, absent the curated one.
 */
export function openAiReasoningEffortSent(
  providerId: string,
  modelId: string,
  requested: ReasoningEffortLevel,
  resolve?: NativeReasoningProfileResolver,
): ReasoningEffortSupport {
  return planNativeEffort(nativeReasoningProfile(providerId, modelId, resolve), requested, canBuildEffortWire).support;
}

/**
 * This turn's captured reasoning items owned by THIS provider adapter, in
 * original (event) order, as plain `Record<string, unknown>` items ready to
 * splice into `input` verbatim (flow 268 T14, AC9). `MessageReasoning.replay`
 * is provider-neutral (`ProviderReplayItem[]`) precisely so a request builder
 * can ask "which of these are mine" without knowing another provider's
 * shape: an item stamped with a different `providerId`, or one this adapter
 * did not itself produce (`kind !== "reasoning_item"`), is not this
 * adapter's to interpret and is silently skipped rather than guessed at.
 */
function ownedReasoningItems(reasoning: MessageReasoning | undefined, providerId: string): Record<string, unknown>[] {
  const replay = reasoning?.replay;
  if (replay === undefined) {
    return [];
  }
  const items: Record<string, unknown>[] = [];
  for (const item of replay) {
    if (item.providerId !== providerId || item.kind !== "reasoning_item") {
      continue;
    }
    if (isPlainObject(item.data)) {
      items.push(item.data);
    }
  }
  return items;
}

/**
 * Serialize a normalized conversation into Responses API `input` item array
 * form (NOT the Chat Completions `messages[]` shape). `systemInstruction`
 * does NOT go into `input` at all — it is sent as the top-level
 * `instructions` string field (see {@link OpenAiProvider.stream}).
 *
 * The Responses API expresses the tool loop as sibling ITEMS in the flat
 * `input` array: a `function_call` item (the assistant's call) and a
 * `function_call_output` item (the tool's result), correlated by `call_id` —
 * not content blocks nested inside one message, unlike Anthropic. Only pairs
 * that hold together inside THIS request become linked items
 * (`linkToolCalls`); a half-pair degrades to a plain message item, so a
 * compacted or resumed window cannot produce a dangling reference the API
 * would reject.
 *
 * Reasoning replay (flow 268 T14, AC9): an assistant turn that carries
 * captured, owned `reasoning_item` replay items (see
 * {@link ownedReasoningItems}) emits them FIRST, verbatim and in original
 * order, ahead of that same turn's `message`/`function_call` items — a
 * reasoning model that loses its chain-of-thought across a tool call round
 * trip degrades to a non-reasoning response, so the reasoning item(s) that
 * preceded this turn's tool calls must be replayed alongside them. A message
 * with no owned reasoning replay items (no reasoning requested, or every
 * item belongs to a different provider) injects nothing here and builds
 * exactly as before.
 */
function toResponsesInput(messages: readonly NormalizedMessage[], providerId: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const linked of linkToolCalls(messages)) {
    const message = linked.message;
    if (message.role === "tool") {
      if (linked.linkedToolCallId !== undefined) {
        out.push({ type: "function_call_output", call_id: linked.linkedToolCallId, output: message.content });
        continue;
      }
      // Half-pair: no assistant call in this request answers this result.
      // Degrade to a plain user message rather than emitting a dangling
      // function_call_output the API would reject.
      out.push({ type: "message", role: "user", content: [{ type: "input_text", text: message.content }] });
      continue;
    }
    if (message.role === "assistant" && message.content.length === 0 && linked.linkedCalls.length === 0) {
      // A tool-call turn whose calls could not be linked carries no text and
      // no calls — nothing to emit (including any reasoning that preceded
      // the now-dropped calls: a reasoning item with no accompanying
      // function_call would itself be a dangling reference).
      continue;
    }
    if (message.role === "assistant") {
      for (const item of ownedReasoningItems(message.reasoning, providerId)) {
        out.push(item);
      }
    }
    if (message.role === "assistant" && linked.linkedCalls.length > 0) {
      if (message.content.length > 0) {
        out.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: message.content }],
        });
      }
      for (const call of linked.linkedCalls) {
        out.push({ type: "function_call", call_id: call.id, name: call.name, arguments: call.arguments });
      }
      continue;
    }
    out.push({
      type: "message",
      role: message.role === "assistant" ? "assistant" : "user",
      content: [{ type: message.role === "assistant" ? "output_text" : "input_text", text: message.content }],
    });
  }
  return out;
}

/**
 * Merge the Responses API's split token counts into a single exact
 * {@link NormalizedUsage}. `NormalizedUsage` has no dedicated reasoning-token
 * field — the caller folds `output_tokens_details.reasoning_tokens` into the
 * event body's `unknownExtensions` under a namespaced key instead of
 * discarding it. `cacheReadTokens` (flow 354, L-11) is
 * `usage.input_tokens_details.cached_tokens` — a SUBSET of `inputTokens`
 * (OpenAI documents cache hits as still-counted input tokens, billed at a
 * discount), never added on top of it.
 */
function mergeUsage(
  inputTokens: number | undefined,
  outputTokens: number | undefined,
  totalTokens: number | undefined,
  cacheReadTokens: number | undefined,
): NormalizedUsage {
  const usage: NormalizedUsage = { exact: true };
  if (inputTokens !== undefined) {
    usage.inputTokens = inputTokens;
  }
  if (outputTokens !== undefined) {
    usage.outputTokens = outputTokens;
  }
  if (totalTokens !== undefined) {
    usage.totalTokens = totalTokens;
  } else if (inputTokens !== undefined || outputTokens !== undefined) {
    usage.totalTokens = (inputTokens ?? 0) + (outputTokens ?? 0);
  }
  if (cacheReadTokens !== undefined) {
    usage.cacheReadTokens = cacheReadTokens;
  }
  return usage;
}

/** The `usage_update` of a response object's `usage`, whichever terminal event carried it. */
function usageBodyOf(usage: Record<string, unknown>): EventBody {
  // L-11: `promptCaching: true` (this adapter's `describe()`) was
  // advertised but never actually read — cache hits reached nobody.
  const cacheReadTokens = asNumber(asRecord(usage.input_tokens_details).cached_tokens);
  const reasoningTokens = asNumber(asRecord(usage.output_tokens_details).reasoning_tokens);
  return {
    kind: "usage_update",
    usage: mergeUsage(asNumber(usage.input_tokens), asNumber(usage.output_tokens), asNumber(usage.total_tokens), cacheReadTokens),
    ...(reasoningTokens === undefined ? {} : { unknownExtensions: { "openai.reasoning_tokens": reasoningTokens } }),
  };
}

/**
 * Extract the vendor error object from either the DOCUMENTED terminal SSE
 * `error` event shape (fields flat on the event) or the shape actually
 * observed in the wild (fields nested under an `error` key) — research
 * (community-reported, flow 183 T6) found live responses disagree with the
 * documented reference for this one event, so both are accepted rather than
 * trusting either exclusively.
 */
interface ExtractedErrorFields {
  code?: string;
  message?: string;
  param?: string;
}

function extractErrorFields(data: Record<string, unknown>): ExtractedErrorFields {
  const nested = asRecord(data.error);
  const code = asString(nested.code) ?? asString(data.code);
  const message = asString(nested.message) ?? asString(data.message);
  const param = asString(nested.param) ?? asString(data.param);
  const out: ExtractedErrorFields = {};
  if (code !== undefined) {
    out.code = code;
  }
  if (message !== undefined) {
    out.message = message;
  }
  if (param !== undefined) {
    out.param = param;
  }
  return out;
}

/** Classify a non-2xx HTTP response into the neutral error taxonomy. */
function classifyHttpError(status: number, _headers: Headers, code: string | undefined): NormalizedError {
  if (status === 401) {
    return { kind: "authentication", retryable: retryableFor("authentication", false), message: "" };
  }
  if (status === 429) {
    const error: NormalizedError = { kind: "rate_limit", retryable: retryableFor("rate_limit", true), message: "" };
    return error;
  }
  if (status === 400) {
    // `context_length_exceeded` is the confirmed `code` string OpenAI returns
    // for an over-budget request on the non-streaming path (research, flow
    // 183 T6) — mapped to the dedicated `context_overflow` taxonomy row
    // rather than the generic `invalid_request`.
    if (code === "context_length_exceeded") {
      return { kind: "context_overflow", retryable: retryableFor("context_overflow", false), message: "" };
    }
    return { kind: "invalid_request", retryable: retryableFor("invalid_request", false), message: "" };
  }
  if (status >= 500) {
    return { kind: "unavailable", retryable: retryableFor("unavailable", true), message: "" };
  }
  if (status === 404 && code === "model_not_found") {
    return { kind: "invalid_request", retryable: retryableFor("invalid_request", false), message: "", detail: { modelNotFound: true } };
  }
  if (status >= 400) {
    return { kind: "invalid_request", retryable: retryableFor("invalid_request", false), message: "" };
  }
  return { kind: "unknown", retryable: retryableFor("unknown", false), message: "" };
}

/** In-progress `function_call` item state, keyed by the wire `item_id`. */
interface PendingToolCall {
  callId: string;
  name: string;
  arguments: string;
}

/** Default first-byte / idle stream deadline (flow 268 T5), overridable via {@link OpenAiProviderDeps}. */
const DEFAULT_STREAM_TIMEOUT_MS = 120_000;

/** Sentinel returned by {@link raceReadAgainstDeadline} when the deadline elapses first. */
const READ_TIMED_OUT = Symbol("openai-read-timed-out");
const READ_CANCELLED = Symbol("openai-read-cancelled");

/** The resolved type of `reader.read()`, derived rather than named (lib.dom's exact type differs across TS/bun-types versions). */
type ReadChunkResult = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;

/**
 * Race one `reader.read()` against a deadline timer. Resolves to the read
 * result, or the timeout sentinel when `ms` elapses first. The timer is
 * ALWAYS cleared before returning — on a successful read, a timeout, or a
 * rejected read (abort/torn socket) — so no timer outlives this call.
 */
async function raceReadAgainstDeadline(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  ms: number,
  signal?: AbortSignal,
): Promise<ReadChunkResult | typeof READ_TIMED_OUT | typeof READ_CANCELLED> {
  if (signal?.aborted === true) return READ_CANCELLED;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof READ_TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(READ_TIMED_OUT), ms);
  });
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<typeof READ_CANCELLED>((resolve) => {
    onAbort = () => resolve(READ_CANCELLED);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([reader.read(), deadline, aborted]);
  } finally {
    if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * Drain a FIFO queue of pending event bodies, yielding each as a stamped
 * `NormalizedEvent` and checking cancellation BEFORE every yield (AC1: an
 * aborted attempt ends with exactly one trailing `cancelled` error and no
 * further output). Returns `true` when the caller observed the signal
 * aborted (queue may be left partially drained) — the caller yields the
 * terminal `cancelled` error itself, since only it holds `errorEvent`.
 */
async function* drainAndCheckAbort(
  queue: EventBody[],
  signal: AbortSignal | undefined,
  stamp: (body: EventBody) => NormalizedEvent,
): AsyncGenerator<NormalizedEvent, boolean> {
  while (queue.length > 0) {
    if (signal?.aborted === true) {
      return true;
    }
    const body = queue.shift();
    if (body === undefined) {
      break;
    }
    yield stamp(body);
  }
  return signal?.aborted === true;
}

/**
 * Thin OpenAI Responses-API {@link ProviderPort}. Constructed with an
 * injected `fetch` and an optional explicit capability `grant`; `stream()`
 * performs one guarded, credential-redacted, storage-off attempt and
 * normalizes its SSE into the documented `NormalizedEvent` sequence.
 */
export class OpenAiProvider implements ProviderPort {
  private readonly deps: OpenAiProviderDeps;

  private get providerId(): string {
    return this.deps.codex === undefined ? PROVIDER_ID : "openai-codex";
  }

  constructor(deps: OpenAiProviderDeps) {
    this.deps = deps;
  }

  /** See {@link openAiReasoningEffortSent}: the level `stream` sends. */
  reasoningEffortSent(modelId: string, requested: ReasoningEffortLevel): ReasoningEffortSupport {
    return openAiReasoningEffortSent(this.providerId, modelId, requested, this.deps.reasoningProfile);
  }

  describe(): ProviderDescription {
    const capabilities: ProviderCapabilities = {
      streaming: true,
      toolCalls: true,
      parallelToolCalls: true,
      structuredOutput: true,
      // Confirmed via research (flow 183 T6): `response.reasoning_summary_text.delta`
      // streams reasoning-SUMMARY text fragments (never raw chain-of-thought),
      // corroborated by the official streaming-events reference, OpenAI SDK
      // issue tracker, and OpenAI developer community threads independently
      // describing the same event name/field shape.
      reasoningMetadata: true,
      // Automatic/opaque prompt caching, observed only via
      // `usage.input_tokens_details.cached_tokens` — no cache-object
      // management needed, an honest claim for a stateless adapter.
      promptCaching: true,
      // `input_image` content-part shape was confirmed via research (flow 183
      // T6: `{type:"input_image", image_url, detail, file_id}`), but request-
      // side image-input SERIALIZATION is not implemented by this adapter
      // (toResponsesInput only builds text parts) — claiming `true` without
      // wiring the capability would overclaim, so this stays `false` per
      // plan.md's "unconfirmed/unwired -> false" rule.
      vision: false,
      tokenCounting: false,
      modelListing: false,
    };
    return {
      capabilities,
      descriptor: { providerId: this.providerId, providerRevision: PROVIDER_REVISION },
    };
  }

  descriptorDocument(): OpenAiProviderDescriptorDocument {
    return {
      schemaVersion: 1,
      providerId: this.providerId,
      providerRevision: PROVIDER_REVISION,
      models: [{ modelId: this.deps.codex === undefined ? DEFAULT_MODEL.modelId : "gpt-5.4", revision: DEFAULT_MODEL.revision }],
      capabilities: {
        streaming: true,
        tools: true,
        parallelToolCalls: true,
        cancellation: true,
        structuredOutput: true,
      },
      remoteState: { storage: false, retention: false, continuation: false },
    };
  }

  async *stream(request: NormalizedRequest, opts: StreamOptions): AsyncIterable<NormalizedEvent> {
    let sequence = 0;
    const stamp = (body: EventBody): NormalizedEvent => ({ ...body, sequence: sequence++, attemptId: opts.attemptId });
    const errorEvent = (error: NormalizedError): NormalizedEvent => stamp({ kind: "provider_error", error });

    const grant = this.deps.grant;

    // Credential redaction: scrub the apiKey out of any string that leaves the
    // module. `grant` may be absent (no credential to scrub).
    const redact = (message: string): string =>
      grant !== undefined && grant.apiKey.length > 0 ? message.split(grant.apiKey).join("[redacted]") : message;

    // No valid grant -> fail-closed, `fetch` NEVER invoked.
    if (grant === undefined || grant.network !== true || typeof grant.apiKey !== "string" || grant.apiKey.length === 0) {
      yield errorEvent({
        kind: "authentication",
        retryable: retryableFor("authentication", false),
        message: "network capability grant with an apiKey is required to reach the OpenAI API",
      });
      return;
    }

    const codex = this.deps.codex;
    const baseUrl = codex === undefined ? grant.baseUrl ?? DEFAULT_BASE_URL : "https://chatgpt.com/backend-api/codex";

    // Guarded egress: private/loopback/link-local/metadata hosts fail closed,
    // BEFORE any fetch, reusing the W15 SSRF predicate (AC4).
    let host: string;
    try {
      host = new URL(baseUrl).hostname;
    } catch {
      host = baseUrl;
    }
    if (isPrivateEgressHost(host)) {
      yield errorEvent({
        kind: "invalid_request",
        retryable: retryableFor("invalid_request", false),
        message: redact(`egress to a private/loopback/link-local/metadata host is denied: ${host}`),
      });
      return;
    }

    const url = `${baseUrl.replace(/\/+$/, "")}${codex === undefined ? "/v1/responses" : "/responses"}`;
    const headers: Record<string, string> = {
      authorization: `Bearer ${grant.apiKey}`,
      "content-type": "application/json",
      ...(codex === undefined ? {} : {
        "ChatGPT-Account-ID": codex.accountId,
        originator: "keryx",
        "User-Agent": "keryx",
        accept: "text/event-stream",
        // Flow 387 T5: the Codex backend keys its prompt-prefix cache on the
        // `session-id`/`thread-id` HEADERS (what codex CLI sends — codex-rs
        // `build_session_headers`), not on the body `prompt_cache_key` alone.
        // Probed 2026-10-02 (gpt-6.1-sol): body key only -> second identical
        // request cacheReadTokens 0; with both headers -> 2304/2426, with or
        // without the body key. Codex branch only; same 64-char clamp.
        ...(request.promptCacheKey !== undefined && request.promptCacheKey !== ""
          ? {
              "session-id": request.promptCacheKey.slice(0, 64),
              "thread-id": request.promptCacheKey.slice(0, 64),
            }
          : {}),
      }),
    };
    // Reasoning (flow 268 T14, AC9): `request.options.reasoning` is the
    // effort level a caller opted into ("minimal"|"low"|"medium"|"high");
    // absent or the literal "off" means NOT requested. `reasoning` is only
    // sent when set — the Responses API returns HTTP 400 for a non-reasoning
    // model (gpt-4.1/gpt-4o) given a `reasoning` field at all (confirmed:
    // reasoning is accepted only by o-series/gpt-5* reasoning models), so
    // this must stay opt-in rather than always-on.
    // The level comes from the model's profile (ADR-0001 P4): clamped to what it accepts
    // BEFORE it reaches the wire, and nothing is sent when it takes none or names a wire
    // this adapter cannot build. Only then is `reasoning` (and what rides with it) sent.
    const effortPlan = planNativeEffort(
      nativeReasoningProfile(this.providerId, request.modelId, this.deps.reasoningProfile),
      request.options?.reasoning,
      canBuildEffortWire,
    );
    const reasoningRequested = effortPlan.level !== undefined;
    const payload: Record<string, unknown> = {
      model: request.modelId,
      instructions: request.systemInstruction,
      input: toResponsesInput(request.messages, this.providerId),
      stream: true,
      // Output token limit (flow 268 T6): the Responses API field is
      // `max_output_tokens`, distinct from Chat Completions' `max_tokens`.
      // `budget.maxOutputTokens` is required/always-populated on every
      // `NormalizedRequest` (every call site defaults it — see
      // `resolveAgentMaxOutputTokens`/`runShell`'s own chat-mode fallback),
      // and this engine used to silently drop it rather than serialize it on
      // the NATIVE (API-key) branch — sent unconditionally there so a
      // configured override actually reaches the wire.
      //
      // The Codex (ChatGPT-subscription) branch does NOT send it, because the
      // endpoint rejects it (flow 354, L-10, AC2). Probed 2026-09-28 against
      // `https://chatgpt.com/backend-api/codex/responses` with this adapter's
      // own request construction and a model the subscription serves
      // (`gpt-6-luna`): with the field -> HTTP 400
      // `{"detail":"Unsupported parameter: max_output_tokens"}`; the same
      // request without it -> HTTP 200. Recorded in the flow journal. A
      // configured output budget therefore cannot reach this surface; the
      // turn budget still bounds the round on the keryx side.
      ...(codex === undefined ? { max_output_tokens: request.budget.maxOutputTokens } : { store: false, tool_choice: "auto", parallel_tool_calls: true, tools: [] }),
      // Flow 387 T5: `prompt_cache_key` = the session id (from the request,
      // never invented here), so the provider routes every round of a session
      // to the same prefix cache. Sent on both branches (Codex and the native
      // Responses API both accept it); absent when the caller has no session.
      // Clamped to 64 chars — the documented ceiling (pi does the same).
      ...(request.promptCacheKey !== undefined && request.promptCacheKey !== ""
        ? { prompt_cache_key: request.promptCacheKey.slice(0, 64) }
        : {}),
      // `temperature` stays conditional: genuinely absent (not merely
      // defaulted) on every request until an operator configures one (AC3).
      // NEVER sent alongside `reasoning` below — the Responses API 400s a
      // reasoning-effort request that also carries a sampling temperature
      // (confirmed: reasoning is accepted only by o-series/gpt-5* reasoning
      // models, and those same models reject `temperature` outright) — so an
      // operator-configured temperature is silently omitted whenever
      // `reasoningRequested`, rather than sent on a request guaranteed to
      // fail with a 400.
      ...(codex === undefined && request.options?.temperature !== undefined && !reasoningRequested
        ? { temperature: request.options.temperature }
        : {}),
      ...(reasoningRequested
        ? {
            // `summary: "auto"` asks for the reasoning-summary text stream
            // this adapter already normalizes into `reasoning_delta`
            // (`response.reasoning_summary_text.delta`) — confirmed current
            // (live docs, developers.openai.com/api/docs/guides/reasoning,
            // fetched for this task): "auto" is accepted and is "equivalent
            // to detailed for most reasoning models today".
            reasoning: { effort: effortPlan.level, summary: "auto" },
            // `include: ["reasoning.encrypted_content"]`: the SAME live docs
            // page calls this the "legacy" spelling, now optional ("doesn't
            // require it") because a `store:false` turn returns
            // `encrypted_content` on the reasoning item regardless — but
            // AC9 (frozen for this task) pins its presence explicitly, and
            // sending the accepted-but-optional value is harmless, so it is
            // sent unconditionally alongside `reasoning`.
            include: ["reasoning.encrypted_content"],
            // `store: false`: the same docs page confirms `encrypted_content`
            // is populated "when store is false" — required to get the
            // opaque bytes this adapter replays, and consistent with this
            // adapter's storage-off contract (`descriptorDocument().
            // remoteState` pins storage/retention/continuation to `false`;
            // this adapter never sends a `previous_response_id`
            // continuation, only a full replayed `input` array).
            store: false,
          }
        : {}),
      ...(request.tools !== undefined
        ? {
            tools: request.tools.map((tool) => ({
              type: "function",
              name: tool.name,
              ...(tool.description !== undefined ? { description: tool.description } : {}),
              parameters: tool.inputSchema,
              // Responses can make optional properties required when strict is omitted.
              strict: false,
            })),
            parallel_tool_calls: true,
          }
        : {}),
    };
    // The wait for response headers has its own deadline: a server that accepts
    // the connection and never answers would otherwise hold the turn until the
    // caller aborts, and the body deadlines below only start after headers.
    const headersDeadlineMs = this.deps.firstByteTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS;
    const headersAbort = new AbortController();
    let headersTimedOut = false;
    const forwardAbort = (): void => headersAbort.abort();
    if (opts.signal?.aborted === true) {
      headersAbort.abort();
    } else {
      opts.signal?.addEventListener("abort", forwardAbort, { once: true });
    }
    const headersTimer = setTimeout(() => {
      headersTimedOut = true;
      headersAbort.abort();
    }, headersDeadlineMs);
    const init: RequestInit = {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      signal: headersAbort.signal,
    };

    let response: Response;
    try {
      response = await this.deps.fetch(url, init);
    } catch (cause) {
      if (headersTimedOut && opts.signal?.aborted !== true) {
        yield errorEvent({
          kind: "unavailable",
          retryable: retryableFor("unavailable", true),
          message: `OpenAI request timed out waiting for response headers (limit ${headersDeadlineMs}ms)`,
          detail: { maybeBilled: true },
        });
        return;
      }
      if (opts.signal?.aborted === true) {
        yield errorEvent({ kind: "cancelled", retryable: retryableFor("cancelled", false), message: "attempt cancelled" });
        return;
      }
      yield errorEvent({
        kind: "unavailable",
        retryable: retryableFor("unavailable", true),
        message: redact(`network request to the OpenAI API failed: ${String(cause)}`),
      });
      return;
    } finally {
      clearTimeout(headersTimer);
      opts.signal?.removeEventListener("abort", forwardAbort);
    }

    // Provider negatives: non-2xx -> typed, fail-closed error, no model_end.
    if (!response.ok) {
      let bodyRecord: Record<string, unknown> = {};
      let bodyText = "";
      try {
        bodyText = await response.text();
        bodyRecord = asRecord(JSON.parse(bodyText));
      } catch {
        // Non-JSON error body: keep the generic status message below.
      }
      const fields = extractErrorFields(bodyRecord);
      const error = withRetryAfter(classifyHttpError(response.status, response.headers, fields.code), response.headers, this.deps.clock);
      // Only this exact gateway response is a transient Forbidden error.
      const overloadMessage = "Our servers are currently overloaded. Please try again later.";
      const candidate = fields.message ?? asString(bodyRecord.detail) ?? bodyText.trim();
      if (response.status === 403 && candidate === overloadMessage) {
        error.kind = "overloaded";
        error.retryable = true;
        error.detail = { transientOverload403: true };
        fields.message = overloadMessage;
      }

      let providerMessage = `OpenAI API returned HTTP ${response.status}`;
      if (fields.message !== undefined && fields.message.length > 0) {
        providerMessage = fields.message;
      } else {
        // The opaque body itself stays out (C-04); its media type and an edge marker do not, so a bare "HTTP 403" in a
        // session log can still be told apart: a gateway's HTML page from an account refusal (2026-12-22, four 403s).
        const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
        const edge = response.headers.has("cf-ray") ? ", Cloudflare" : "";
        providerMessage += ` (${bodyText.trim() === "" ? "empty body" : `${mediaType || "untyped"} body`}${edge})`;
      }
      error.message = redact(providerMessage);
      yield stamp({ kind: "provider_error", error });
      return;
    }

    // Streaming body read (flow 268 T5): the SSE body is read INCREMENTALLY
    // via `response.body.getReader()`, not buffered whole with
    // `response.text()` — each record the parser completes is normalized and
    // yielded immediately, so a caller observes `text_delta`/`reasoning_delta`
    // while the model is still generating rather than only once the
    // connection closes. Two independent deadlines guard a stalled
    // connection: `firstByteTimeoutMs` (no byte at all since the response
    // headers arrived) and `idleTimeoutMs` (no further chunk since the last
    // one) — both default to 120s, configurable via `deps`. A timeout cancels
    // the reader and yields exactly one retryable `unavailable`
    // provider_error, never a model_end. An abort mid-read still fails closed
    // to the SAME terminal `cancelled` error the fetch()-level abort path
    // yields (flow-019 contract).
    if (response.body === null) {
      yield errorEvent({
        kind: "malformed",
        retryable: retryableFor("malformed", false),
        message: redact("empty response body"),
        detail: { incompleteStream: true },
      });
      return;
    }

    const firstByteTimeoutMs = this.deps.firstByteTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS;
    const idleTimeoutMs = this.deps.idleTimeoutMs ?? DEFAULT_STREAM_TIMEOUT_MS;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const parser = new AnthropicSSEParser();
    const cancelReader = (): void => {
      // Best-effort cleanup: the socket may already be closed/errored, and a
      // cancel() rejection here is never a second failure mode.
      reader.cancel().catch(() => undefined);
    };

    const bodies: EventBody[] = [];
    const pendingTools = new Map<string, PendingToolCall>();
    let sawStart = false;
    let sawCompleted = false;
    let receivedAnyChunk = false;
    let malformed: NormalizedError | undefined;
    let terminalError: NormalizedError | undefined;
    // Reasoning capture bookkeeping (flow 268 T14, AC9). `sawReasoningSummaryDelta`
    // tracks whether ANY `response.reasoning_summary_text.delta` arrived this
    // attempt; `hiddenReasoningRedactedEmitted` guards the one-time redacted
    // `reasoning_delta` fallback so a second hidden reasoning item in the
    // same turn (rare, but not impossible) cannot emit it twice.
    let sawReasoningSummaryDelta = false;
    let hiddenReasoningRedactedEmitted = false;

    readLoop: while (true) {
      const timeoutMs = receivedAnyChunk ? idleTimeoutMs : firstByteTimeoutMs;
      let readResult: ReadChunkResult | typeof READ_TIMED_OUT | typeof READ_CANCELLED;
      try {
        readResult = await raceReadAgainstDeadline(reader, timeoutMs, opts.signal);
      } catch (cause) {
        cancelReader();
        const aborted =
          opts.signal?.aborted === true ||
          (typeof cause === "object" && cause !== null && (cause as { name?: unknown }).name === "AbortError");
        if (aborted) {
          yield errorEvent({ kind: "cancelled", retryable: retryableFor("cancelled", false), message: "attempt cancelled" });
          return;
        }
        yield errorEvent({
          kind: isTransportFailure(cause) ? "unavailable" : "malformed",
          retryable: isTransportFailure(cause),
          message: redact(`OpenAI SSE body read failed: ${String(cause)}`),
          ...(isTransportFailure(cause) ? { detail: { incompleteStream: true } } : {}),
        });
        return;
      }

      if (readResult === READ_CANCELLED) {
        cancelReader();
        yield errorEvent({ kind: "cancelled", retryable: retryableFor("cancelled", false), message: "attempt cancelled" });
        return;
      }
      if (readResult === READ_TIMED_OUT) {
        cancelReader();
        yield errorEvent({
          kind: "unavailable",
          retryable: retryableFor("unavailable", true),
          message: `OpenAI stream timed out waiting for ${
            receivedAnyChunk ? "the next chunk" : "the first byte"
          } (limit ${timeoutMs}ms)`,
          detail: { maybeBilled: true },
        });
        return;
      }

      const { done, value } = readResult;
      if (done) {
        break readLoop;
      }
      if (value.length > 0) {
        // Only a non-empty chunk counts as "the first byte arrived": an
        // empty, non-final read (degenerate but spec-legal) must not silently
        // satisfy the first-byte deadline or flip the zero-byte-body check
        // below.
        receivedAnyChunk = true;
      }

      const chunkText = decoder.decode(value, { stream: true });
      for (const record of parser.push(chunkText)) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(record.data);
        } catch {
          malformed = {
            kind: "malformed",
            retryable: retryableFor("malformed", false),
            message: redact("OpenAI SSE data line was not valid JSON"),
          };
          break;
        }
        const data = asRecord(parsed);
        const eventType = asString(data.type) ?? asString(record.event);

        switch (eventType) {
          case "response.created": {
            // Bookkeeping only — `model_start` is emitted on the first REAL
            // content/tool event below, mirroring the compat engine's "first
            // chunk seen" convention rather than firing on this event, which
            // can precede a request that ultimately yields nothing.
            break;
          }
          case "response.output_item.added": {
            const item = asRecord(data.item);
            if (asString(item.type) === "function_call") {
              if (!sawStart) {
                sawStart = true;
                bodies.push({ kind: "model_start" });
              }
              const itemId = asString(data.item_id) ?? asString(item.id) ?? "";
              // `call_id`, NOT `id`, is the correlation key OpenAI actually uses
              // (confirmed via research, flow 183 T6) — `id` is the item's own
              // identity, `call_id` is what a later `function_call_output` item
              // must reference to answer this call.
              const callId = asString(item.call_id) ?? itemId;
              const toolName = asString(item.name);
              pendingTools.set(itemId, { callId, name: toolName ?? "", arguments: asString(item.arguments) ?? "" });
              const startBody: EventBody = { kind: "tool_call_start", toolCallId: callId };
              if (toolName !== undefined) {
                startBody.toolName = toolName;
              }
              bodies.push(startBody);
            }
            break;
          }
          case "response.output_text.delta": {
            if (!sawStart) {
              sawStart = true;
              bodies.push({ kind: "model_start" });
            }
            const text = asString(data.delta);
            const body: EventBody = { kind: "text_delta" };
            if (text !== undefined) {
              body.text = text;
            }
            bodies.push(body);
            break;
          }
          case "response.reasoning_summary_text.delta": {
            if (!sawStart) {
              sawStart = true;
              bodies.push({ kind: "model_start" });
            }
            // Any delta of this type, even an empty one, means the provider
            // is streaming visible reasoning text for this turn — disarms
            // the hidden-reasoning fallback below.
            sawReasoningSummaryDelta = true;
            const text = asString(data.delta);
            if (text !== undefined && text.length > 0) {
              bodies.push({ kind: "reasoning_delta", text });
            }
            break;
          }
          case "response.function_call_arguments.delta": {
            const itemId = asString(data.item_id) ?? "";
            const fragment = asString(data.delta) ?? "";
            const pending = pendingTools.get(itemId);
            const toolCallId = pending?.callId ?? itemId;
            if (pending !== undefined) {
              pending.arguments += fragment;
            }
            if (fragment.length > 0) {
              bodies.push({ kind: "tool_call_delta", toolCallId, inputDelta: fragment });
            }
            break;
          }
          case "response.function_call_arguments.done": {
            const itemId = asString(data.item_id) ?? "";
            const pending = pendingTools.get(itemId);
            const fullArguments = asString(data.arguments) ?? pending?.arguments ?? "";
            const toolCallId = pending?.callId ?? itemId;
            bodies.push({ kind: "tool_call_end", toolCallId, input: fullArguments });
            pendingTools.delete(itemId);
            break;
          }
          case "response.output_item.done": {
            // A `function_call` item's completion is already handled by
            // `response.function_call_arguments.done` above; this event is a
            // defensive fallback for a call whose `arguments.done` never
            // arrived (e.g. a zero-argument call some models skip the delta
            // for) so `tool_call_end` is still guaranteed.
            const item = asRecord(data.item);
            if (asString(item.type) === "function_call") {
              const itemId = asString(data.item_id) ?? asString(item.id) ?? "";
              const pending = pendingTools.get(itemId);
              if (pending !== undefined) {
                const fullArguments = asString(item.arguments) ?? pending.arguments;
                bodies.push({ kind: "tool_call_end", toolCallId: pending.callId, input: fullArguments });
                pendingTools.delete(itemId);
              }
            } else if (asString(item.type) === "reasoning") {
              // Reasoning item capture (flow 268 T14, AC9): the final
              // `reasoning` output item (id, summary[], encrypted_content)
              // arrives here — and again, verbatim, inside
              // `response.completed`'s `response.output` array, which this
              // adapter never parses for items (only for `usage`), so this
              // is the SINGLE capture point and an item is never
              // double-counted between the two events.
              if (!sawStart) {
                sawStart = true;
                bodies.push({ kind: "model_start" });
              }
              const summaryEntries = Array.isArray(item.summary) ? item.summary : [];
              const hasVisibleSummaryText = summaryEntries.some((entry) => {
                const text = isPlainObject(entry) ? asString(entry.text) : undefined;
                return text !== undefined && text.length > 0;
              });
              const encryptedContent = asString(item.encrypted_content);
              if (
                !hasVisibleSummaryText &&
                !sawReasoningSummaryDelta &&
                encryptedContent !== undefined &&
                encryptedContent.length > 0 &&
                !hiddenReasoningRedactedEmitted
              ) {
                // Hidden reasoning: the provider produced a reasoning round
                // but withheld its summary text entirely — no
                // `response.reasoning_summary_text.delta` ever arrived, and
                // the final item carries no non-empty `summary[].text`.
                // Emit exactly one redacted `reasoning_delta`, BEFORE the
                // `reasoning_replay` below, so a caller/UI learns hidden
                // reasoning occurred before it receives the opaque replay
                // payload for it (mirrors the `redacted_thinking`-style
                // contract on `NormalizedEventKind`'s `reasoning_delta` doc).
                hiddenReasoningRedactedEmitted = true;
                bodies.push({ kind: "reasoning_delta", redacted: true });
              }
              bodies.push({
                kind: "reasoning_replay",
                replay: { providerId: this.providerId, kind: "reasoning_item", data: item },
              });
            }
            break;
          }
          case "response.completed": {
            sawCompleted = true;
            bodies.push(usageBodyOf(asRecord(asRecord(data.response).usage)));
            bodies.push({ kind: "model_end" });
            break;
          }
          case "response.failed":
          case "response.incomplete": {
            // Charged like a completed one: an output limit or a filter ends a response that already ran.
            const usage = usageBodyOf(asRecord(asRecord(data.response).usage));
            if (usage.usage?.inputTokens !== undefined || usage.usage?.outputTokens !== undefined) bodies.push(usage);
            const fields = extractErrorFields(asRecord(data.response));
            const code = fields.code;
            let kind: ProviderErrorKind = "unknown";
            if (code === "context_length_exceeded") {
              kind = "context_overflow";
            } else if (code !== undefined && code.length > 0) {
              kind = "invalid_request";
            }
            let message = fields.message;
            if (message === undefined || message.length === 0) {
              // Defensive, per research: a documented bug means context-overflow
              // on this streaming path can produce a terminal error with an
              // EMPTY message. Never surface an empty string.
              message =
                kind === "context_overflow"
                  ? "OpenAI Responses API returned an error with no message; likely context-length overflow"
                  : "OpenAI Responses API returned an error with no message";
            }
            terminalError = { kind, retryable: retryableFor(kind, false), message: redact(message), detail: { maybeBilled: true } };
            break;
          }
          case "error": {
            const fields = extractErrorFields(data);
            const code = fields.code;
            let kind: ProviderErrorKind = "unknown";
            if (code === "context_length_exceeded") {
              kind = "context_overflow";
            } else if (code !== undefined && code.length > 0) {
              kind = "invalid_request";
            }
            let message = fields.message;
            if (message === undefined || message.length === 0) {
              // Defensive, per research: the documented empty-`message` bug on
              // this terminal `error` event, most commonly triggered by
              // context-length overflow. Never surface an empty string.
              message =
                kind === "context_overflow"
                  ? "OpenAI Responses API returned an error with no message; likely context-length overflow"
                  : "OpenAI Responses API returned an error with no message; likely context-length overflow (unconfirmed cause)";
            }
            terminalError = { kind, retryable: retryableFor(kind, false), message: redact(message) };
            break;
          }
          default:
            // `response.in_progress`, `response.content_part.added`/`.done`,
            // and any other unrecognized event type carry no neutral mapping.
            break;
        }
        if (terminalError !== undefined) {
          break;
        }
      }

      // A terminal event (`response.completed`, `response.failed`/
      // `.incomplete`, `error`) or a malformed record ends the attempt right
      // here (AC1): stop reading immediately rather than waiting for the
      // socket to close — a permissive endpoint may keep it open past its
      // own terminal event.
      if (malformed !== undefined || terminalError !== undefined || sawCompleted) {
        cancelReader();
        const aborted = yield* drainAndCheckAbort(bodies, opts.signal, stamp);
        if (aborted) {
          yield errorEvent({ kind: "cancelled", retryable: retryableFor("cancelled", false), message: "attempt cancelled" });
          return;
        }
        if (terminalError !== undefined) {
          yield stamp({ kind: "provider_error", error: terminalError });
          return;
        }
        if (malformed !== undefined) {
          yield stamp({ kind: "provider_error", error: malformed });
        }
        return;
      }

      // Drain whatever this chunk produced before reading the next one, so a
      // caller observes each event as soon as it is parsed (AC1) rather than
      // only once the whole body has arrived.
      const aborted = yield* drainAndCheckAbort(bodies, opts.signal, stamp);
      if (aborted) {
        cancelReader();
        yield errorEvent({ kind: "cancelled", retryable: retryableFor("cancelled", false), message: "attempt cancelled" });
        return;
      }
    }

    // Reached only via a natural EOF (reader signalled `done`) — a terminal
    // event or a malformed record always returns from inside the loop above.
    const trailing = decoder.decode();
    if (trailing.length > 0) {
      parser.push(trailing);
    }
    const torn = parser.flush();
    // Torn trailing record or a stream that started but never reached a
    // terminal event is a truncated/malformed attempt: no model_end.
    if (torn.length > 0) {
      malformed = {
        kind: "malformed",
        retryable: retryableFor("malformed", false),
        message: redact("OpenAI SSE stream ended mid-record (torn stream)"),
        detail: { incompleteStream: true },
      };
    } else if (!receivedAnyChunk) {
      // A 200 with literally zero bytes never sets `sawStart` and would
      // otherwise yield nothing — fail closed with a terminal `malformed`
      // rather than a silent-success empty iterable.
      malformed = {
        kind: "malformed",
        retryable: retryableFor("malformed", false),
        message: redact("empty response body"),
        detail: { incompleteStream: true },
      };
    } else if (sawStart && !sawCompleted) {
      malformed = {
        kind: "malformed",
        retryable: retryableFor("malformed", false),
        message: redact("OpenAI SSE stream ended before response.completed (truncated stream)"),
        detail: { incompleteStream: true },
      };
    }

    // Emit, checking cancellation before every event so an aborted attempt ends
    // with exactly one trailing `cancelled` error and no further output.
    const aborted = yield* drainAndCheckAbort(bodies, opts.signal, stamp);
    if (aborted) {
      yield errorEvent({ kind: "cancelled", retryable: retryableFor("cancelled", false), message: "attempt cancelled" });
      return;
    }
    if (malformed !== undefined) {
      yield stamp({ kind: "provider_error", error: malformed });
    }
  }
}
