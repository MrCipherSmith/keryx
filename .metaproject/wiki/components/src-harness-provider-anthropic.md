---
Title: Module src/harness/provider/anthropic
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/provider/anthropic` groups 5 file(s). Depends on `src/harness/provider`, `src/contracts`, `src/harness/mutation`. Exposes 7 public symbol(s)."
---
```markdown
---
Title: Module src/harness/provider/anthropic
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/provider/anthropic` groups 5 file(s). Depends on `src/harness/provider`, `src/contracts`, `src/harness/mutation`. Exposes 7 public symbol(s)."
---

# Module src/harness/provider/anthropic

## Overview

This module is the Anthropic implementation of the harness `ProviderPort`. It is a thin adapter over the Anthropic Messages API (`POST /v1/messages` with `stream: true`). It uses the injected `fetch` and no Anthropic SDK, and it turns the API's wire events into the harness's normalized events and errors.

It is gated. Egress needs a network grant with an `apiKey` (`AnthropicCapabilityGrant`), and the module fails closed without one. Requests to private, loopback, link-local or metadata hosts are denied before any fetch, using the mutation guard's `isPrivateEgressHost`. The adapter is storage-off: its descriptor pins `remoteState` storage, retention and continuation to `false`, and it persists nothing.

## Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `AnthropicProvider` | class | Central provider implementation for Anthropic |
| `AnthropicProviderDeps` | interface | Dependencies required to construct or configure the provider |
| `AnthropicModelDescriptor` | interface | Model metadata descriptor |
| `AnthropicProviderDescriptorDocument` | interface | Provider metadata descriptor |
| `AnthropicCapabilityGrant` | interface | Capability or permission information |
| `AnthropicSSEEvent` | interface | Structured Server-Sent Event type |
| `AnthropicSSEParser` | class | Parser for streaming SSE payloads |

## Key files

| File | Purpose | Import count |
|------|---------|--------------|
| `anthropic-provider.ts` | Primary provider implementation | 4 downstream, 5 upstream |
| `sse.ts` | SSE parsing and event types | 5 downstream, 0 upstream |
| `anthropic-provider.test.ts` | Provider behavior tests | 0 downstream, 4 upstream |
| `anthropic-negatives.hardening.test.ts` | Edge case and hardening tests | 0 downstream, 2 upstream |
| `sse.test.ts` | Streaming parser tests | 0 downstream, 1 upstream |

## How it works

The module has three layers: a pure SSE parser (`sse.ts`), pure request-shaping/classification helpers, and the `AnthropicProvider` class that drives them through one `fetch` call per attempt.

- **`AnthropicSSEParser`** (`sse.ts`) is a deterministic, side-effect-free incremental parser over `text/event-stream` text fed at any chunk boundary: `push(chunk)` returns every record whose blank-line terminator has arrived, and `flush()` surfaces a still-open trailing record at EOF (a torn stream) for the caller to treat as malformed.
- Request-shaping helpers in `anthropic-provider.ts` turn a `NormalizedRequest` into the wire payload: `toAnthropicMessages` serializes the conversation into Anthropic content blocks (`text`, `tool_use`, `tool_result`, and replayed `thinking`/`redacted_thinking` blocks via `ownedThinkingBlocks`); `buildThinkingParams` resolves the `thinking`/`output_config`/`max_tokens` fields for the model's `AnthropicModelFamily` (classified by `anthropicModelFamily`), using `adaptiveMaxTokens` to add thinking "room" to `max_tokens` for adaptive-family models; `withCacheBreakpoints` places up to four ephemeral `cache_control` breakpoints across the last tool, the system prompt and the last two messages' final blocks.
- Error-classification helpers cover the wire's two distinct failure surfaces: `classifyHttpError` for a non-2xx HTTP response, `classifySseErrorType` for a mid-stream SSE `error` event on an already-200'd connection. `mergeUsage` folds Anthropic's split token counts (input, output, cache-read, cache-write) into one exact `NormalizedUsage`.
- **`AnthropicProvider`** implements `ProviderPort`. `describe()` reports the capability flags (streaming, tool calls, parallel tool calls, reasoning metadata) under provider id `anthropic`. `descriptorDocument()` adds the pinned model `claude-3-5-sonnet-20241022` (revision `20241022`) and provider revision `anthropic-2024-10-22`. Neither method makes a network call. `stream()` is the whole request lifecycle: grant check, egress guard, payload build, `fetch`, incremental SSE read via `response.body.getReader()`, and normalization into `NormalizedEvent`s, each stamped with a `sequence` number and the caller's `attemptId`.

## Key concepts

- **Provider port adaptation** — `AnthropicProvider` implements the harness `ProviderPort` and emits `NormalizedEvent` values: `model_start`, `text_delta`, `tool_call_start` / `tool_call_delta` / `tool_call_end`, `reasoning_delta`, `reasoning_replay`, `usage_update`, `model_end` and `provider_error`.
- **Capability grant** — `AnthropicCapabilityGrant` (`network: true`, `apiKey`, optional `baseUrl`). Without a valid grant, `stream()` yields an `authentication` error and never calls `fetch`. The API key is redacted from any message that leaves the module.
- **Thinking families** — `anthropicModelFamily` sorts model ids into a "budget" family (Claude 2 and 3, and the 4-5 generation), which sends `thinking: { type: "enabled", budget_tokens }`, and an "adaptive" family for all other ids, which sends `thinking: { type: "adaptive", display: "summarized" }` plus `output_config.effort`. Effort maps to a token figure through `BUDGET_TOKENS_BY_EFFORT`. `clampAnthropicEffort` raises `minimal` to `low`, and `xhigh` becomes `high` on the 4.6 models (`NO_XHIGH_PATTERN`). Adaptive thinking has no budget of its own and is charged to `max_tokens`, so `adaptiveMaxTokens` adds room for it on top of the requested output budget. That room is capped at `ADAPTIVE_ROOM_CEILING_TOKENS`, and a small budget (1024 or less) is sent unchanged.
- **Reasoning replay** — `thinking` blocks accumulate `thinking_delta` and `signature_delta` fragments and are emitted as a single `reasoning_replay`, tagged with `providerId: "anthropic"`, on `content_block_stop`. `redacted_thinking` blocks carry their opaque `data` the same way.
- **Stream termination** — `message_stop` normally ends the attempt with `model_end`, flagged `outputLimitReached: true` when the preceding `message_delta`'s `stop_reason` was `max_tokens`. A mid-stream SSE `error` event, a torn trailing record at EOF (`AnthropicSSEParser.flush`), and a stream that reached `message_start` but never `message_stop` are all reported as a terminal `provider_error` instead, with no `model_end`.
- **Cancellation** — `drainAndCheckAbort` checks `opts.signal` before every event it yields, so an aborted attempt ends with exactly one trailing `cancelled` error and no further output.
- **Descriptor and storage-off contract** — The descriptor document pins `remoteState` storage, retention and continuation to `false`, which matches the adapter's refusal to persist or continue remote state.
- **Provider descriptor** — `AnthropicProviderDescriptorDocument` and `AnthropicModelDescriptor` describe the provider and its model to the harness without exposing implementation details.

## Main flows

### Provider construction and metadata exposure

The harness constructs `AnthropicProvider` with `AnthropicProviderDeps`, where `fetch` is mandatory and never taken from the global. `describe()` returns the capability flags, and `descriptorDocument()` returns the descriptor document with the pinned model. Neither method makes a network call.

### Request and error path

`stream()` checks the grant and then the egress host. Either failure yields a single `provider_error` and returns before `fetch` runs. The payload combines the thinking parameters (from `request.options.reasoning` and the output budget, via `buildThinkingParams`), the cache-breakpointed system prompt and messages (`withCacheBreakpoints` over `toAnthropicMessages`), and any tools. It is sent as `POST {baseUrl}/v1/messages` with `x-api-key` and `anthropic-version: 2023-06-01`. A fetch rejection becomes a retryable `unavailable` error, or `cancelled` if the signal was aborted. A non-2xx response is classified by `classifyHttpError`. Its message comes from the JSON error body when one is present, and `request_id` is kept as `providerRequestId`. The stream then ends with `provider_error` and no `model_end`.

### Streaming response parsing

On success the body is read incrementally from `response.body.getReader()`, guarded by a first-byte deadline and then an idle deadline between chunks (`raceReadAgainstDeadline`, both defaulting to 120s); a timeout cancels the reader and yields one retryable `unavailable` error. Each chunk goes through `AnthropicSSEParser.push`, and the JSON `type` of each completed record drives a switch inside `stream()`. `message_start` records input usage and emits `model_start`. `content_block_start`, `content_block_delta` and `content_block_stop` build per-index `BlockState` for tool, text, thinking and redacted-thinking blocks, including `reasoning_delta`/`reasoning_replay` for thinking content. `message_delta` emits `usage_update` (via `mergeUsage`) and records the `stop_reason`, and `message_stop` emits `model_end`. A record whose data is not valid JSON becomes a `malformed` error; a terminal SSE `error` event is classified by `classifySseErrorType` into the matching `provider_error` kind. At natural EOF, `parser.flush()` surfaces any torn trailing record, and a stream that started (`message_start`) but never reached `message_stop` is likewise reported `malformed`. Throughout, queued events are drained and the abort signal is checked before each yield (`drainAndCheckAbort`), so cancellation always ends the attempt with exactly one trailing `cancelled` error.

## Dependencies

### Direct imports

- `src/harness/provider` — 6 imports (provider base layer and contracts)
- `src/contracts` — 1 import (shared contract definitions)
- `src/harness/mutation` — 1 import (mutation-related types or helpers)

### Consumed by

- `src/harness/provider` — 2 imports (core provider layer)
- `src/harness/provider/compat` — 1 import
- `src/harness/provider/gemini` — 1 import
- `src/harness/provider/openai` — 1 import

## Related pages

- [Wiki Index](../index.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/contracts](src-contracts.md)
- [Module src/harness/mutation](src-harness-mutation.md)
- [Module src/harness/provider/compat](src-harness-provider-compat.md)
- [Module src/harness/provider/gemini](src-harness-provider-gemini.md)
- [Module src/harness/provider/openai](src-harness-provider-openai.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- **0.1.0** — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections are drafts for the gdwiki enrich workflow.
```

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `AnthropicCapabilityGrant`
- `AnthropicProviderDeps`
- `AnthropicModelDescriptor`
- `AnthropicProviderDescriptorDocument`
- `AnthropicModelFamily`
- `anthropicModelFamily`
- `toAnthropicMessages`
- `withCacheBreakpoints`
- `AnthropicProvider`
- `AnthropicSSEEvent`
- `AnthropicSSEParser`

### Key files

- `src/harness/provider/anthropic/anthropic-provider.ts` - imported by 7, imports 5
- `src/harness/provider/anthropic/sse.ts` - imported by 5, imports 0
- `src/harness/provider/anthropic/anthropic-provider.test.ts` - imported by 0, imports 4
- `src/harness/provider/anthropic/anthropic-negatives.hardening.test.ts` - imported by 0, imports 2
- `src/harness/provider/anthropic/anthropic-reasoning.test.ts` - imported by 0, imports 2
- `src/harness/provider/anthropic/anthropic-streaming.test.ts` - imported by 0, imports 2

### Depends on

- `src/harness/provider` - 3 import(s)
- `src/harness/mutation` - 1 import(s)

### Depended on by

- `src/harness/provider/compat` - 1 import(s)
- `src/harness/provider/gemini` - 1 import(s)
- `src/harness/provider` - 1 import(s)
- `src/harness/provider/openai` - 1 import(s)

### Dependency basis

- Production imports only: 8 import(s) from test file(s) (e.g. `src/harness/provider/anthropic/anthropic-negatives.hardening.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 7
- Cross-module imports: 4

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/harness/mutation](src-harness-mutation.md)
- [Module src/harness/provider/compat](src-harness-provider-compat.md)
- [Module src/harness/provider/gemini](src-harness-provider-gemini.md)
- [Module src/harness/provider/openai](src-harness-provider-openai.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
