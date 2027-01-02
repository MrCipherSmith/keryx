// Provider-neutral normalized types for the Keryx harness (flow 007, W5 / P-01).
//
// These types pin the provider boundary specified in
// `docs/requirements/keryx-project-agent-harness/provider-protocol.md`. They are
// deliberately SDK-free: no concrete provider client package (Anthropic,
// OpenAI-compatible, Google, or any other) is imported here. A provider adapter
// maps its wire protocol onto these neutral shapes; unknown provider fields are
// preserved (namespaced/redacted) in `unknownExtensions` rather than discarded.
import type { ReasoningEffortLevel } from "../../lib/reasoning-effort";
import type { ReasoningEffortSupport } from "../routing/reasoning-effort-support";
import type { ImageMime } from "../../lib/image-file";

/**
 * The 8 documented normalized event kinds (`provider-protocol.md` -> "Normalized
 * Events"), plus `reasoning_delta`/`reasoning_replay` (flow 268 T11), added after
 * that doc froze to carry reasoning/chain-of-thought support without touching
 * the frozen 8-kind contract `provider-port.test.ts` pins.
 */
export type NormalizedEventKind =
  | "model_start"
  | "text_delta"
  /**
   * Chain-of-thought text from a reasoning-capable model, carried in `text`.
   * `redacted: true` on this event means the provider produced reasoning here
   * but withheld its plain text (e.g. Anthropic's `redacted_thinking` block) —
   * `text` is absent or empty in that case; the opaque bytes needed to send it
   * back, if any, arrive separately as a `reasoning_replay` event.
   */
  | "reasoning_delta"
  /**
   * An opaque, provider-specific payload (`replay`) that a later request must
   * echo back verbatim to keep a reasoning round valid (a `thinking` block's
   * `signature`, an OpenAI Responses reasoning item's `encrypted_content`, a
   * Gemini `thoughtSignature`, MiniMax `reasoning_details`, …). Never carries
   * visible text; not redacted/edited/shown — see {@link ProviderReplayItem}.
   */
  | "reasoning_replay"
  | "tool_call_start"
  | "tool_call_delta"
  | "tool_call_end"
  | "usage_update"
  | "model_end"
  | "provider_error";

/**
 * The 9 provider error classifications (`provider-protocol.md` -> "Error
 * Taxonomy"). `malformed` is the in-memory name for the wire schema's
 * "malformed response" row; the durable `model-error.schema.json` enum folds it
 * into `unknown`, but the neutral runtime taxonomy keeps it distinct so retry
 * policy ("retry once, then fail provider task") can be expressed.
 */
export type ProviderErrorKind =
  | "authentication"
  | "invalid_request"
  | "rate_limit"
  | "overloaded"
  | "context_overflow"
  | "unavailable"
  | "cancelled"
  | "malformed"
  | "unknown";

/**
 * A normalized, provider-neutral error. `retryable` is the runtime's retry
 * disposition for this specific occurrence (the taxonomy fixes it for the
 * unambiguous rows; policy decides the conditional rows). `message` is
 * already redacted of any credential material by the adapter.
 */
export interface NormalizedError {
  kind: ProviderErrorKind;
  retryable: boolean;
  message: string;
  /** Optional provider-supplied request id for correlation/debugging. */
  providerRequestId?: string;
  /** Optional bounded backoff hint (ms) for retryable rows. */
  retryAfterMs?: number;
  /**
   * Structured, kind-specific extra data. `incompleteStream` marks an empty/truncated
   * transport response for interactive recovery without changing adapter retry disposition. `pendingToolCallId`
   * (flow 354, L-1): the id of the tool call still accumulating when the
   * stream ended mid tool-call — a `malformed` EOF, never a completed
   * `tool_call_end`. Absent for every other error.
   */
  detail?: {
    pendingToolCallId?: string;
    incompleteStream?: boolean;
    /** The model may have run, and been charged, although the attempt failed: it timed out, or ended unfinished. */
    maybeBilled?: boolean;
    /** A local server accepted the request and then sent nothing until the wait limit: it hangs, and retries will too. */
    serverSilent?: boolean;
    /** Exact OpenAI HTTP 403 overload response; interactive recovery is bounded. */
    transientOverload403?: boolean;
    /** Confirmed HTTP/provider model-not-found response; safe routing may choose another pair. */
    modelNotFound?: boolean;
  };
}

/**
 * A single normalized streaming event. `kind`, `sequence`, and `attemptId` are
 * always present; the remaining fields are populated per-kind. Unknown provider
 * extensions are preserved verbatim in `unknownExtensions` (namespaced,
 * redacted) and never dropped.
 */
export interface NormalizedEvent {
  kind: NormalizedEventKind;
  /** Monotonically increasing within a single attempt; restarts per attempt. */
  sequence: number;
  /** Stable identity of the attempt that produced this event. */
  attemptId: string;
  /** `text_delta` payload; also `reasoning_delta`'s visible chain-of-thought text. */
  text?: string;
  /**
   * `reasoning_delta` only: true when this delta's reasoning content was
   * withheld by the provider (no meaningful `text`). See the `reasoning_delta`
   * kind doc on {@link NormalizedEventKind}. Absent/false elsewhere.
   */
  redacted?: boolean;
  /**
   * `reasoning_replay` payload: the opaque bytes an adapter must send back
   * verbatim to keep this reasoning round valid on the next request. See
   * {@link ProviderReplayItem}.
   */
  replay?: ProviderReplayItem;
  /** Correlates `tool_call_start`/`tool_call_delta`/`tool_call_end`. */
  toolCallId?: string;
  /** Tool name announced on `tool_call_start`. */
  toolName?: string;
  /** Partial JSON input fragment on `tool_call_delta` — never executable. */
  inputDelta?: string;
  /** Complete raw JSON input string on `tool_call_end`. */
  input?: string;
  /** `usage_update` counters (exact only when the provider reported them). */
  usage?: NormalizedUsage;
  /** `provider_error` payload. */
  error?: NormalizedError;
  /**
   * `model_end` only: the provider stopped the reply at the request's
   * output-token ceiling, so what it was writing is cut short. Absent for a
   * reply that ended on its own. Only the Anthropic adapter reports it today
   * (`stop_reason: "max_tokens"`), and only the agent turn loop reads it, for a
   * cut reply that carries no tool call; a cut inside a tool call and the
   * budget wrap-up round are handled as before.
   */
  outputLimitReached?: boolean;
  /**
   * Provider-specific fields with no neutral mapping, preserved as-is under a
   * namespaced key (e.g. `provider.trace_id`) with sensitive values redacted.
   */
  unknownExtensions?: Record<string, unknown>;
}

/** Normalized token usage. Fields are absent when the provider did not report them. */
export interface NormalizedUsage {
  /** Charge reported by the provider for this request. */
  cost?: { amount: number; currency: string };
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  /**
   * Cache-read (prompt-cache hit) input tokens. Filled by the OpenAI adapter
   * from `usage.input_tokens_details.cached_tokens` (flow 354, L-11), which
   * OpenAI documents as a SUBSET of `inputTokens` (never additional to it —
   * a cache hit is still an input token, just billed at a discount).
   * Absent when the provider did not report it. Anthropic's own cache-read
   * count (`cache_read_input_tokens`) is ADDITIONAL to its `input_tokens` on
   * the wire; the Anthropic adapter folds it into `inputTokens` (flow 387 T15)
   * so this field is a subset there too.
   */
  cacheReadTokens?: number;
  /**
   * Cache-write (prompt-cache creation) input tokens (flow 387 T15). Filled by
   * the Anthropic adapter from `cache_creation_input_tokens`; like
   * `cacheReadTokens` it is a SUBSET of `inputTokens` (the adapter folds
   * Anthropic's additional counts into `inputTokens`).
   */
  cacheWriteTokens?: number;
  /** True only when the counts above are provider-reported exact values. */
  exact?: boolean;
}

/** One tool call an assistant turn emitted, as the provider reported it. */
export interface NormalizedToolCall {
  /** Provider-assigned call id; the anchor a tool result references. */
  id: string;
  name: string;
  /** Raw JSON argument text as emitted — NOT parsed or validated here. */
  arguments: string;
}

/**
 * An opaque, JSON-serialisable payload a SPECIFIC provider adapter must send
 * back verbatim to keep a reasoning round valid on a later request (flow 268
 * T11, foundation for T12–T15's adapters). `providerId` scopes it — an adapter
 * for a different provider must ignore an item it does not own rather than
 * guess at its shape. `kind` is adapter-defined (e.g. `"thinking_signature"`,
 * `"encrypted_content"`, `"reasoning_details"`, `"thought_signature"`) so one
 * provider can carry more than one replay shape per round. `data` is never
 * shown to the user, never edited by the agent loop or by redaction (mutating
 * it — even whitespace-preserving masking — would invalidate a provider
 * signature and break the round), and never parsed/interpreted outside the
 * owning adapter.
 */
export interface ProviderReplayItem {
  providerId: string;
  kind: string;
  data: unknown;
  /**
   * The provider type and model id that produced the item (flow 563), set by an adapter
   * that serves many models under one `providerId` and must send the item back to the
   * same one only. Absent on an item of an adapter that does not need it, and on items
   * stored before the field existed.
   */
  producer?: { provider: string; model: string };
  /**
   * What the item was written after, set for a model whose thinking is tied to it
   * (`bound-thinking.ts`): a digest of everything before it, and of the thinking block before it.
   */
  boundTo?: { prefix: string; previous?: string };
}

/**
 * Reasoning metadata attached to an assistant {@link NormalizedMessage} (flow
 * 268 T11). Provider-neutral by construction: the agent loop stores this
 * without knowing what a specific provider's `replay` payloads contain.
 *
 * - `text`: accumulated visible chain-of-thought for the round, if any (same
 *   text `io.onReasoning` was already given — this is what makes that
 *   forwarding-only behavior ALSO durable in history/session storage).
 * - `redacted`: true when at least part of this round's reasoning was
 *   withheld by the provider (see `reasoning_delta`'s `redacted` field).
 * - `replay`: opaque items, in event order, a later request replays verbatim
 *   to the SAME provider (see {@link ProviderReplayItem}) — untouched by
 *   redaction/display formatting.
 * - `durationMs`/`tokens`: optional display metadata for a later TUI (T17).
 *   `durationMs` is filled here (cheap: two `deps.now()` reads bracketing the
 *   round's reasoning span) since `deps.now` is always available (defaults to
 *   `() => new Date().toISOString()`); `tokens` is left for T17, which has a
 *   provider-reported reasoning-token count to use that this layer does not.
 */
export interface MessageReasoning {
  text?: string;
  redacted?: boolean;
  replay?: ProviderReplayItem[];
  durationMs?: number;
  tokens?: number;
}

/** A picture a tool result opened (`src/harness/images/message-images.ts`). */
export interface MessageImage {
  mime: ImageMime;
  width: number;
  height: number;
  /** The copy in the session's folder. Stored with the message. */
  path?: string;
  /** Base64. In a request, or in history when there is no session folder; never stored. Adapters send only a picture that has it. */
  data?: string;
}

/** A single message in a normalized request, with provenance class. */
export interface NormalizedMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /**
   * Display provenance of a user message the operator did not type in this session. Store-only. `telegram`: an
   * authenticated Telegram operator message. `assistant`: a text the operator's assistant chat sent to this session
   * through Keryx Desktop (flow 542, review r1 F-024); it never names the session. `project`: keryx's prompt that hands
   * the assistant chat a project session's reply; a replay shows one line naming the project, not the prompt.
   */
  source?: "telegram" | "assistant" | "project";
  /**
   * Trust provenance of the content (trusted policy vs. project/model output).
   *
   * `"harness"` (flow 347 T6, AC9) is distinct from `"project"`: both are
   * `role: "user"` (providers require strict user/assistant alternation, so
   * a synthetic nudge cannot use its own role), but `"harness"` marks content
   * the keryx shell itself synthesized and injected into history — a control
   * nudge like the toolless reprompt or the plan follow-through — rather than
   * anything the operator typed. See `harnessEnvelopePrefix` in
   * `src/commands/agent.ts` for the matching visible, nonce-bearing envelope. Any switch on
   * this union should treat an unhandled `"harness"` as "untrusted, not the
   * operator" — the same bucket `"project"`/`"model"`/`"tool"` already fall
   * into wherever only `"trusted"` is special-cased.
   */
  provenance?: "trusted" | "project" | "model" | "tool" | "harness";
  /**
   * Flow 387 T8: `true` on a `role: "user"` message the harness injected (an
   * `Anchors:` block or delta, a compaction summary) rather than something the
   * operator typed. Those share provenance `"project"` with operator input, so
   * provenance alone cannot tell them apart; compaction counts only unmarked
   * `"project"`/`"trusted"` user messages as operator turns. Store-only
   * bookkeeping like `ts`: persisted in `context.jsonl`, never sent to a
   * provider (request builders construct payloads field by field). A session
   * saved before this field existed is classified by content instead — see
   * `isOperatorMessage` in `src/session/compact.ts`.
   */
  injected?: true;
  /**
   * Harness-made: the execution plan, or the reminder that it is stale, as the model was shown it
   * (`src/session/plan-notes.ts`). Stored like `injected`; never shown in a transcript and never
   * uploaded. `content` holds no control marker: the request adds it.
   */
  planNote?: "plan" | "reminder";
  /**
   * Request-only: `true` on the wire form of a plan note that does not follow a user message. It
   * is never stored in history. An adapter whose wire format wants alternating turns merges it
   * into the preceding user-role turn.
   */
  requestNote?: true;
  /**
   * Assistant only: the tool calls this turn emitted.
   *
   * Without this the assistant's own turn was absent from every subsequent
   * request — a tool-call-only round wrote nothing to history — so the model was
   * asked to continue a transcript in which it had never called a tool and the
   * results appeared as if a human had pasted them. Both adapters degrade to the
   * old text-only form when a call cannot be linked to its result, so the field
   * is safe to omit and safe to ignore.
   */
  toolCalls?: NormalizedToolCall[];
  /** Tool only: the id of the assistant call this message answers. */
  toolCallId?: string;
  /**
   * Flow 387 T18: tool only; `true` when the tool reported failure. Store-only
   * bookkeeping (never sent to a provider): lets a collapsed old tool exchange say
   * `ok` or `error` without guessing from the output text.
   */
  isError?: true;
  /**
   * Flow 387 review r1 F-002: tool only; the file holding this result's full text,
   * recorded by the harness when it spilled the output (or, after a prune, when it
   * saved it). Store-only bookkeeping like `isError`: persisted in `context.jsonl`,
   * never sent to a provider (request builders construct payloads field by field).
   * Prune takes the path ONLY from here and never parses it out of `content`, which
   * a page, an MCP result or a committed file controls.
   */
  spillPath?: string;
  /** Tool only: the pictures this result shows the model. Never uploaded. */
  images?: MessageImage[];
  /**
   * Flow 387 review r2 F-025: assistant only; `true` on the record prune writes when it
   * collapses an old tool exchange. Store-only like `spillPath` (persisted in
   * `context.jsonl`, never sent to a provider). It is the ONLY thing that marks a message
   * as a harness-made record: a model-authored message that merely contains the record
   * header is not one, so nothing (compaction, the /goal verifier) may read it as evidence.
   */
  collapsed?: true;
  /**
   * Flow 393: tool only; the Trail step (`slate.json#trail[].step`) this result was
   * recorded under. Store-only like `spillPath`: lets an observation pack and the
   * recall tools name the step. Never sent to a provider.
   */
  trailStep?: number;
  /**
   * Flow 393: tool only; `true` on a result the harness replaced with a fixed
   * observation pack (size, first and last line, a reference to the saved full
   * output). Store-only; marks it so it is never packed twice.
   */
  packed?: true;
  /**
   * Flow 393: user only; `true` on the harness-built working-memory frame (the
   * rebuilt Anchors block and the Notes/Trail section). The next rebuild REPLACES
   * every message carrying it instead of appending another. Store-only.
   */
  slateFrame?: true;
  /**
   * Flow 523 review AR2-001: user only; `true` on keryx's own continuation line, the user line of a
   * turn a Run's result started (`RunAgentTurnOptions.origin: "terminal-results"`). Such a line is
   * `provenance: "harness"` and `injected`, so nothing reads it as the operator's; this marker is what
   * still makes it a turn boundary (ACP replay, compaction keeps its result notes). Store-only like
   * `slateFrame`: persisted in `context.jsonl`, never sent to a provider. Read from this field, never
   * from the text, so a later rewording of the line cannot break replay.
   */
  terminalContinuation?: true;
  /**
   * Flow 534: `true` on a line that came from a session restored from the Team Hub. Such a line
   * was uploaded without its reasoning, so it never carries provider replay data, which is what
   * tells it from a line this machine wrote. Store-only like `slateFrame`: persisted, never sent
   * to a provider, and never uploaded.
   */
  restored?: true;
  /**
   * Flow 534: tool only; `true` when the result's spilled output stayed on the machine the
   * session was written on, so the text is all there is and no file holds the rest. Set by a
   * restore; store-only, and uploaded again so the line keeps the form the Hub holds.
   */
  outputWithheld?: true;
  /**
   * ISO timestamp of when this message first entered history (set at the
   * `history.push(...)` call site, not at whatever checkpoint later flushes
   * it to disk). Optional and store-only bookkeeping: no request builder
   * reads it (they construct provider payloads field by field — see
   * `toAnthropicMessages`/`toGeminiContents`/`toResponsesInput`/the compat
   * provider's inline builder — so an extra field here never reaches the
   * wire), and a caller that omits it is unaffected: `session/store.ts`
   * falls back to the checkpoint-flush time for any message without one,
   * which is the pre-existing behavior.
   */
  ts?: string;
  /**
   * Assistant only: chain-of-thought metadata for the round that produced
   * this message (flow 268 T11). Attached alongside `toolCalls` on a
   * tool-call-only round, and on a text round, so neither shape loses it.
   * Never set to an empty object — absent means "no reasoning this round",
   * matching every pre-existing message. See {@link MessageReasoning}.
   */
  reasoning?: MessageReasoning;
}

/** A neutral tool definition surfaced to the provider. */
export interface NormalizedToolDefinition {
  name: string;
  description?: string;
  /** JSON Schema for the tool input. */
  inputSchema: Record<string, unknown>;
  /** Risk metadata used by policy resolution. */
  risk?: string;
}

/** Optional sampling/decoding options, only set when the provider supports them. */
export interface NormalizedRequestOptions {
  temperature?: number;
  reasoning?: string;
  verbosity?: string;
}

/** Output/run token budget for a request. */
export interface NormalizedBudget {
  maxOutputTokens: number;
  /** Total run reservation this request draws against. */
  runReservation: number;
}

/**
 * The in-memory runtime request (`provider-protocol.md` -> "Normalized
 * Request"): content, provenance, budget, and stream mode. This is distinct
 * from the durable, hashed wire record described by `model-request.schema.json`
 * (attemptId/causal/contentHash/toolRegistryHash); an adapter serializes this
 * in-memory shape into that wire shape before persisting/validating.
 */
export interface NormalizedRequest {
  providerId: string;
  modelId: string;
  /** System instruction assembled from trusted Keryx policy + project context. */
  systemInstruction: string;
  /** Ordered messages with provenance class. */
  messages: NormalizedMessage[];
  /** Tool definitions with schemas and risk metadata. */
  tools?: NormalizedToolDefinition[];
  options?: NormalizedRequestOptions;
  /**
   * Flow 387 T5: a stable key for the provider's prompt-prefix cache — the
   * shell session id. keryx re-sends the full history every round, so a
   * provider that routes by this key (OpenAI Responses / Codex
   * `prompt_cache_key`) can serve the shared prefix from cache. Absent when
   * the caller has no session (never invented by an adapter); adapters that
   * have no such field ignore it.
   */
  promptCacheKey?: string;
  budget: NormalizedBudget;
  /** Stream mode. */
  stream: boolean;
  /** Cancellation signal for the in-flight request. */
  signal?: AbortSignal;
  requestId: string;
  /** Parent run id for correlation. */
  parentRunId: string;
}

/**
 * Provider capability matrix (`provider-protocol.md` -> "Provider Capability
 * Matrix"). Exactly these 9 flags; an absent capability degrades to a
 * documented fallback.
 */
export interface ProviderCapabilities {
  streaming: boolean;
  toolCalls: boolean;
  parallelToolCalls: boolean;
  structuredOutput: boolean;
  reasoningMetadata: boolean;
  promptCaching: boolean;
  vision: boolean;
  tokenCounting: boolean;
  modelListing: boolean;
}

/** A neutral, minimal provider descriptor surfaced by `ProviderPort.describe()`. */
export interface ProviderDescriptorSummary {
  providerId: string;
  providerRevision?: string;
}

/** The value returned by `ProviderPort.describe()`. */
export interface ProviderDescription {
  capabilities: ProviderCapabilities;
  descriptor: ProviderDescriptorSummary;
  /**
   * Flow 534: `true` when the remote API refuses a request that carries tools if an earlier
   * assistant turn with tool calls comes without the replay data that turn was answered with.
   * A session restored from the Team Hub has no replay data on any line, so for such a provider
   * the restored tool rounds are sent as plain text (`simplifyRestoredToolRounds` in
   * `src/session/restored-history.ts`). Absent means the provider either has no replay data or
   * accepts a history without it. It is not one of the capability flags: it states a rule of the
   * remote API, not something the adapter can do. It can differ between the models of one
   * provider, so a host asks `describe` about the model the request goes to.
   */
  requiresToolReplay?: true;
}

/** Options passed to a single attempt-scoped `stream()` invocation. */
export interface StreamOptions {
  /** Stable identity for this attempt; stamped on every yielded event. */
  attemptId: string;
  /** Cancellation signal for the attempt. */
  signal?: AbortSignal;
  /**
   * Optional per-provider chat-call abort timeout in ms (flow 268), resolved
   * from `resolveProviderModelParams`. An adapter that honors this races its
   * own internal timer against `signal` — whichever fires first aborts —
   * without weakening `signal`'s own independent cancellation. Absent (the
   * default, unconfigured case) preserves exactly today's caller-signal-only
   * behavior; not every adapter implements this yet (see
   * `OpenAiCompatEngine.stream()`).
   */
  timeoutMs?: number;
}

/**
 * The context window a local server gives the model it runs, which is often far below the model's
 * own maximum. `current` answers from the last `refresh`, `undefined` while it is not known.
 */
export interface ServedWindow {
  current(modelId: string): number | undefined;
  /** How many parameters the loaded model has, when the server says so. */
  parameters?(modelId: string): number | undefined;
  /** Ask the server; loads the model when it is not loaded yet (`onLoad` is called first). Never throws. */
  refresh(modelId: string, options?: { readonly signal?: AbortSignal | undefined; readonly onLoad?: () => void }): Promise<void>;
}

/**
 * The provider-neutral port. A concrete adapter implements it without leaking
 * any SDK type across this boundary.
 */
export interface ProviderPort {
  /**
   * Advertise capabilities and identity as data. `modelId` asks about requests for that
   * model; without it the answer is what holds for every model of the provider. A
   * decorator passes `modelId` on.
   */
  describe(modelId?: string): ProviderDescription;
  /**
   * Open an attempt-scoped normalized event stream. Every yielded event carries
   * `opts.attemptId`; `opts.signal` cancels the in-flight request.
   */
  stream(request: NormalizedRequest, opts: StreamOptions): AsyncIterable<NormalizedEvent>;
  /**
   * What a request for `modelId` whose `options.reasoning` is `requested` puts on the
   * wire as its reasoning effort (flow 550), decided by the same code `stream` builds
   * the request with, so `/reasoning` reports what is sent instead of a second guess.
   * Absent on a provider that cannot say (a test double, the offline stand-in): a
   * host then reports nothing.
   */
  reasoningEffortSent?(modelId: string, requested: ReasoningEffortLevel): ReasoningEffortSupport;
  /** Present on a provider whose server runs the model itself and can say with which window (Ollama). */
  readonly servedWindow?: ServedWindow;
}
