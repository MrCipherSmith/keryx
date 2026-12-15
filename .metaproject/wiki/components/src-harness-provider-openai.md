---
Title: Module src/harness/provider/openai
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/provider/openai` groups 2 file(s). Depends on `src/harness/provider`, `src/harness/mutation`, `src/harness/provider/anthropic`. Exposes 5 public symbol(s)."
---
# Module src/harness/provider/openai

## Summary

`src/harness/provider/openai` is the native OpenAI provider adapter. It is a thin `fetch` and SSE client for the OpenAI Responses API that implements the harness `ProviderPort` and normalizes streamed output into `NormalizedEvent`s. Egress requires an explicit network capability grant, and no vendor SDK is imported.

## Overview

`src/harness/provider/openai` is the harness adapter for OpenAI. It implements `ProviderPort` against the Responses API (`POST /v1/responses`, streamed) and turns the streamed output into `NormalizedEvent`s. The same class also drives the ChatGPT subscription transport (the Codex branch) when `deps.codex` is set. Every request needs an explicit network grant, and the adapter injects `fetch` so tests can run offline.

## How it works

`OpenAiProvider` (`openai-provider.ts`) is built from an `OpenAiProviderDeps` bag. It exposes `describe()`, `descriptorDocument()` and `stream()`. `stream()` is an async generator that runs one guarded attempt. A private `providerId` getter returns `"openai"`, or `"openai-codex"` when `deps.codex` is set. That id is the one stamped on reasoning replay items and checked when reasoning items are sent back.

Helpers in the same file do the work inside `stream()`. `toResponsesInput` builds the flat Responses `input` array and pairs tool calls with their outputs through `linkToolCalls` from `../tool-call-linking`. `ownedReasoningItems` returns only the reasoning items whose provider id matches the current one. `extractErrorFields` and `classifyHttpError` map a failed response to the neutral error kinds. `mergeUsage` folds the split token counts into one usage record. The body is framed with `AnthropicSSEParser` from `../anthropic/sse`. `raceReadAgainstDeadline` races each read against a first-byte or idle deadline, and `drainAndCheckAbort` yields queued events while it checks the caller's abort signal. `isTransportFailure`, `retryableFor` and `withRetryAfter` from `../provider-port` classify and annotate the errors.

Two wire branches share this code, chosen by whether `deps.codex` is set. The native branch posts to `<baseUrl>/v1/responses`, with the default base `https://api.openai.com`, and sends `max_output_tokens`. The Codex branch posts to `https://chatgpt.com/backend-api/codex/responses`, sends a `ChatGPT-Account-ID` header, and sends `store: false`, `tool_choice: "auto"` and `parallel_tool_calls: true` in place of `max_output_tokens`. When `promptCacheKey` is set, the body carries `prompt_cache_key`, clamped to 64 characters. Requested reasoning effort goes through `clampOpenAiReasoningEffort`. Before either branch calls `fetch`, `isPrivateEgressHost` from `../../mutation/guard` checks the base URL host.

## Key concepts

- **`OpenAiProvider`**: the `ProviderPort` implementation. `stream()` stamps each event with a per-attempt `sequence` and the `attemptId`, and redacts the API key from any error message before it is yielded.
- **`OpenAiProviderDeps`**: the injected dependencies. It holds `fetch` (required), `grant`, `codex` (`accountId`, which selects the subscription transport), `clock` (used for retry-after dates), and `firstByteTimeoutMs` and `idleTimeoutMs`. Both timeouts default to `DEFAULT_STREAM_TIMEOUT_MS`, 120 s.
- **`OpenAiCapabilityGrant`**: the network grant, with `network: true`, an `apiKey` and an optional `baseUrl`. Without `network: true` and a non-empty key, `stream()` yields an `authentication` error and never calls `fetch`.
- **`OpenAiModelDescriptor`**: a `modelId` and `revision` pair. `DEFAULT_MODEL` is `gpt-4.1`. The Codex branch reports `gpt-5.4` in `descriptorDocument()`.
- **`OpenAiProviderDescriptorDocument`**: the durable descriptor that `descriptorDocument()` returns, with the provider id, models and capabilities.
- **Reasoning replay item**: the `reasoning_replay` event. It carries the raw reasoning output item, stamped with the adapter's provider id, so a later turn can resend it. Items stamped with another id are skipped.

## Main flows

1. **Guarded attempt.** `stream()` checks the grant first. A missing grant, `network` not `true`, or an empty key yields an `authentication` error, and `fetch` is never called. Next it checks the base URL host with `isPrivateEgressHost`. A loopback, private, link-local or metadata host yields `invalid_request`. Only then is `fetch` called, with the header wait under its own deadline. A header timeout yields a retryable `unavailable`, and an abort yields `cancelled`.

2. **Error responses.** A non-2xx response is parsed with `extractErrorFields` and classified by `classifyHttpError`. 401 becomes `authentication` and 429 `rate_limit`. A 400 with `context_length_exceeded` becomes `context_overflow`, and other 400s `invalid_request`. A 5xx becomes `unavailable`. A 404 with `model_not_found` becomes `invalid_request` with `detail.modelNotFound`. A 403 whose message is the exact overload text becomes `overloaded`. The message is credential-redacted before it is yielded.

3. **Streaming normalization.** The read loop switches on each SSE record's `type`. `response.output_text.delta` becomes `text_delta`, and `response.reasoning_summary_text.delta` becomes `reasoning_delta`. A `function_call` item becomes `tool_call_start`, `tool_call_delta` and `tool_call_end`, keyed on `call_id`. `response.completed` yields `usage_update` and then `model_end`. `response.failed` and `response.incomplete` each yield a `provider_error`. A stream that ends without a terminal event is `malformed` and gets no `model_end`.

4. **Reasoning round trip.** On `response.output_item.done` for a reasoning item, the adapter emits a redacted `reasoning_delta` only when no visible summary arrived and `encrypted_content` is present. It then emits `reasoning_replay`. On the next turn, `toResponsesInput` places the owned reasoning items before that turn's message and function call items, so reasoning survives a tool-call round trip.

## Reference

### Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `OpenAiCapabilityGrant` | interface | Authorized capability or grant for OpenAI provider usage |
| `OpenAiProviderDeps` | interface | Dependencies required by the OpenAI provider layer |
| `OpenAiModelDescriptor` | interface | OpenAI model metadata or provider information |
| `OpenAiProviderDescriptorDocument` | interface | Document-style provider configuration description |
| `OpenAiProvider` | class | Concrete OpenAI provider implementation |

### Key Files

| File | Imports In | Imports From |
|------|-----------|--------------|
| `src/harness/provider/openai/openai-provider.ts` | 3 | 5 |
| `src/harness/provider/openai/openai-provider.test.ts` | 0 | 2 |

### Dependency Graph

**Depends on:**
- `src/harness/provider` — 4 imports (generic provider contracts)
- `src/harness/mutation` — 1 import (mutation abstractions)
- `src/harness/provider/anthropic` — 1 import (shared modeling conventions)

**Depended on by:**
- `src/harness/provider` — 2 imports

### Statistics
- Source files: 2
- Cross-module imports: 6

## Related Pages

- [Wiki Index](../index.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/harness/mutation](src-harness-mutation.md)
- [Module src/harness/provider/anthropic](src-harness-provider-anthropic.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 — Initial draft generated by `keryx wiki collect` (2026-09-16)
