---
Title: Module src/harness/provider
Version: 0.1.3
Type: component
Status: accepted
VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:29ef3e306b9e4509b23a13aa918ead13fadf03d3b8c2126304c3a7041a58b8c3
Summary: "`src/harness/provider` groups 9 file(s). Provides the provider-abstraction layer of the harness: normalized model vocabulary, `ProviderPort` contract, factory for concrete providers, and a fake provider for tests. Exposes 20 public symbol(s)."
---

# Module src/harness/provider

## Summary

`src/harness/provider` provides the abstraction layer between the harness and model
providers. It defines normalized request, event, usage, and error vocabulary; the
`ProviderPort` contract; a factory for concrete providers; and a fake provider for tests.

The module exposes 20 public symbols. It connects to provider adapters, including
Anthropic and Ollama, and is used by `src/commands` and other harness consumers.

## Overview

`src/harness/provider` is the boundary between the harness and any model backend.
`types.ts` defines a provider-neutral vocabulary (requests, messages, streaming events,
usage, capabilities, errors) and imports no adapter SDK. Each backend directory
(`anthropic`, `compat`, `gemini`, `ollama`, `openai`, `openai-codex`) maps its own wire
protocol onto those shapes. Callers such as `src/commands` drive any backend through the
single `ProviderPort` contract.

## How it works

`types.ts` defines the normalized vocabulary and the `ProviderPort` interface
(`describe()` and `stream()`). `provider-port.ts` adds pure helpers on top of those types.
`assertRequestValid` and `assertEventValid` check payloads against the
`model-request.schema.json` and `harness-event.schema.json` schemas through
`validateAgainstSchema`. `toolCallExecutable` allows a tool call to run only after a
`tool_call_end` event with parseable JSON input. `defaultRetryable` and `retryableFor`
encode the retry policy for each error kind. `withRetryAfter` and `isTransportFailure`
are shared error helpers.

`make-provider.ts` is the construction point. `makeProvider(name, model, opts)` picks an
adapter by name: `AnthropicProvider`, `OpenAiProvider`, `GeminiProvider`,
`OllamaProvider`, `OpenAiCodexProvider`, or an `OpenAiCompatEngine` for a gateway found
through `providerByName` in `src/commands/providers`. For `anthropic`, `openai`, `gemini`
and keyed gateways, a missing key returns a `FakeProvider` with no transcripts, so no
adapter is built without a credential. `ollama` and `openai-codex` are built without that
key check here. `single-turn.ts`'s `runModelTurn` wraps this factory for one-shot,
non-agentic commands. It resolves a provider and model (`resolveAutoProvider`,
`hasCredential`, `defaultModelFor`), builds one `NormalizedRequest`, and folds the
events of `ProviderPort.stream()` into one `ModelTurnResult`.

`fake-provider.ts`'s `FakeProvider` is a `ProviderPort` too. It finds the
`FakeProviderTranscript` whose `requestHash` equals `requestHashOf(request)` and replays
its events as `NormalizedEvent`s, offline and deterministically. A request with no
matching transcript makes `stream()` throw. It is the test double used across the suite
and the object `makeProvider` returns when no credential is present.

Two stateless helpers sit beside the port. `context-guard.ts` estimates the size of the
next request body (`estimateRequestTokens`, `estimateWithUsageAnchor`), decides whether
to compact history (`needsCompaction`, which trips at 85% of a known window), and reads
a provider's context-overflow rejection (`isContextOverflowError`, `parseOverflowLimits`,
`overflowTargetTokens`). `tool-call-linking.ts`'s `linkToolCalls` pairs assistant tool
calls with the tool results that answer them inside one request, so an adapter can drop
an unpaired half instead of sending a request the provider would reject.

## Responsibilities

The module groups together:

- **Normalized types** for provider requests, responses, events, usage, capabilities,
  and errors.
- **`ProviderPort`**, the contract used to communicate with a provider.
- **Provider construction**, through `makeProvider`.
- **Single-turn orchestration**, for coordinating a request and its result.
- **A fake provider**, for exercising provider flows without a live endpoint.

Using this shared contract keeps callers working with normalized types rather than
provider-specific details.

## Key concepts

- **Normalized vocabulary** (`types.ts`) — `NormalizedRequest`, `NormalizedMessage`,
  `NormalizedToolDefinition`, `NormalizedToolCall`, `NormalizedEvent`,
  `NormalizedUsage`, `NormalizedError`, `NormalizedBudget`, `NormalizedRequestOptions`.
  `NormalizedEventKind` enumerates the streaming event kinds (`model_start`,
  `text_delta`, `reasoning_delta`, `reasoning_replay`, `tool_call_start`,
  `tool_call_delta`, `tool_call_end`, `usage_update`, `model_end`, `provider_error`);
  `ProviderErrorKind` classifies failures (`authentication`, `invalid_request`,
  `rate_limit`, `overloaded`, `context_overflow`, `unavailable`, `cancelled`,
  `malformed`, `unknown`); `AttemptOutcome` is `complete | failed | cancelled | abandoned`.
- **`ProviderPort`** — the contract (`describe()` + `stream(request, opts)`) every
  concrete adapter implements; `Attempt` and `StreamOptions` scope one call to an
  `attemptId`.
- **Provider descriptors** — `ProviderDescription`, `ProviderDescriptorSummary`, and
  `ProviderCapabilities` (the 9-flag capability matrix: `streaming`, `toolCalls`,
  `parallelToolCalls`, `structuredOutput`, `reasoningMetadata`, `promptCaching`,
  `vision`, `tokenCounting`, `modelListing`) are what `describe()` returns.
- **Reasoning replay** — `ProviderReplayItem` carries an opaque, provider-owned
  payload (scoped by `providerId`) that must be echoed back verbatim on a later
  request to keep a reasoning round valid; `MessageReasoning` attaches accumulated
  reasoning text and replay items to an assistant `NormalizedMessage`.
- **Construction** — `makeProvider`/`MakeProviderOpts` (`make-provider.ts`) build a
  `ProviderPort` by name. A keyed provider with no credential gets a `FakeProvider` instead.
- **Single-turn helper** — `runModelTurn`/`ModelTurnInput`/`ModelTurnResult`,
  `resolveAutoProvider`, `hasCredential`, `defaultModelFor` (`single-turn.ts`).
- **Fake provider** — `FakeProvider` is a scripted test double; its transcript type
  `FakeProviderTranscript` holds raw events, and `requestHashOf` is the canonical
  sha256 hash used to match a `NormalizedRequest` to a transcript.
- **Port-level helpers** — `toolCallExecutable`, `assertRequestValid`,
  `assertEventValid`, `defaultRetryable`, `retryableFor`, `withRetryAfter`,
  `isTransportFailure` (`provider-port.ts`).
- **Context sizing** — `estimateRequestTokens`, `estimateWithUsageAnchor`,
  `needsCompaction`, `isContextOverflowError`, `parseOverflowLimits`,
  `overflowTargetTokens` (`context-guard.ts`).
- **Tool-call linking** — `linkToolCalls`/`LinkedMessage` (`tool-call-linking.ts`)
  pair assistant calls with their answering tool results within one request.

## Main flows

### Creating a provider

A caller passes a provider name and `MakeProviderOpts` to `makeProvider` in
`make-provider.ts`. For `"anthropic"` it reads `env.ANTHROPIC_API_KEY`: with no key
it returns `new FakeProvider([])`; with a key it returns `new AnthropicProvider(...)`.
`"openai"` and `"gemini"` follow the same fail-closed pattern against their own env
keys. An unrecognized name is looked up with `providerByName` (from
`src/commands/providers`); a match constructs `OpenAiCompatEngine` with the
registry's base URL/headers/reasoning preset, again falling back to `FakeProvider`
when the entry requires a key that is missing. The returned value is used only
through the `ProviderPort` interface from `types.ts`.

### Running a single-turn model request

`runModelTurn` in `single-turn.ts` resolves a provider/model (explicit input, or
`resolveAutoProvider` reading `loadShellConfig`/`hasCredential`), checks
`hasCredential` and returns an empty `credentialAvailable: false` result if none is
present and no `providerFactory` was injected. Otherwise it calls `makeProvider` (or
the injected factory) for a `ProviderPort`, builds one `NormalizedRequest`, and
iterates `port.stream(request, { attemptId, signal })`: `text_delta` events append to
`text`, `reasoning_delta` sets `reasoning`, `usage_update` sets `usage`, and
`provider_error` sets `error`; the loop's result is returned as a `ModelTurnResult`.

### Replaying a scripted transcript

A test constructs `new FakeProvider(transcripts)` and calls `stream(request, opts)`.
`stream` computes `requestHashOf(request)`, finds the `FakeProviderTranscript` whose
`requestHash` matches, and replays its raw `text_delta`/`tool_call`/`finish`/`error`
events into normalized `NormalizedEvent`s — always yielding `model_start` first, a
`tool_call` payload becoming a `tool_call_start`/`tool_call_end` pair (or a single
`provider_error` of kind `malformed` when its `input` is not a JSON object), and
`finish` yielding an optional `usage_update` followed by `model_end`.

---

<!-- keryx:reference:begin v=1 hash=f80aaf51be72cf572bcb87d3443f06c7312017d5228b9ea29747c0cf850a02ff -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `NormalizedEventKind`
- `ProviderErrorKind`
- `AttemptOutcome`
- `NormalizedError` (interface)
- `NormalizedEvent` (interface)
- `NormalizedUsage` (interface)
- `NormalizedToolCall` (interface)
- `ProviderReplayItem` (interface)
- `MessageReasoning` (interface)
- `NormalizedMessage` (interface)
- `NormalizedToolDefinition` (interface)
- `NormalizedRequestOptions` (interface)
- `NormalizedBudget` (interface)
- `NormalizedRequest` (interface)
- `ProviderCapabilities` (interface)
- `ProviderDescriptorSummary` (interface)
- `ProviderDescription` (interface)
- `StreamOptions` (interface)
- `Attempt` (interface)
- `ProviderPort` (interface)

### Key files

- `src/harness/provider/types.ts` - imported by 203, imports 0
- `src/harness/provider/single-turn.ts` - imported by 32, imports 5
- `src/harness/provider/make-provider.ts` - imported by 16, imports 11
- `src/harness/provider/fake-provider.ts` - imported by 20, imports 2
- `src/harness/provider/provider-port.ts` - imported by 11, imports 2
- `src/harness/provider/context-guard.ts` - imported by 11, imports 1

### Depends on

- `src/lib/oauth` - 3 import(s)
- `src/commands` - 2 import(s)
- `src/harness/provider/anthropic` - 1 import(s)
- `src/harness/provider/compat` - 1 import(s)
- `src/harness/provider/gemini` - 1 import(s)
- `src/harness/provider/ollama` - 1 import(s)

### Depended on by

- `src/commands` - 22 import(s)
- `scripts/benchmark` - 17 import(s)
- `src/session` - 13 import(s)
- `src/tui` - 9 import(s)
- `src/acp` - 4 import(s)
- `src/lib` - 4 import(s)

### Dependency basis

- Production imports only: 173 import(s) from test file(s) (e.g. `scripts/benchmark/long-metrics.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 17
- Cross-module imports: 13
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are
linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/commands](src-commands.md)

## Changelog

- 0.1.3 - Reference refreshed from the code graph (1675e433).
- 0.1.2 - Reference refreshed from the code graph (4e80355f).
- **0.1.1** — Reference refreshed from the code graph (5886c474).
- **0.1.0** — Generated by `keryx wiki collect` at 2026-08-11T07:37:30.932Z. Prose
  sections are drafts for the gdwiki enrich workflow.
- **0.1.0** — Prose sections enriched by documentation pass; status set to accepted.
