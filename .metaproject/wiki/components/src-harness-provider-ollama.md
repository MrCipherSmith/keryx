---
Title: Module src/harness/provider/ollama
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/provider/ollama` is the Ollama provider adapter: a thin `OllamaProvider` that pins Ollama's identity (local base URL, provider id, default model) over the shared OpenAI-compatible engine in `src/harness/provider/compat`. Exposes 5 public symbol(s)."
---
# Module src/harness/provider/ollama

## Overview

`src/harness/provider/ollama` is the Ollama adapter for the harness `ProviderPort`. Its source file, `ollama-provider.ts`, is a thin `OllamaProvider` that supplies Ollama's identity (default base URL, provider id, revision and default model) to the OpenAI-compatible engine `OpenAiCompatEngine` in `src/harness/provider/compat`. Ollama needs no wire logic of its own, so a local or gateway-hosted Ollama server can be used through the same `ProviderPort` as any other OpenAI-compatible endpoint.

## How it works

The constructor of `OllamaProvider` builds one `OpenAiCompatEngine` with an identity of `defaultBaseUrl: "http://localhost:11434"`, `providerRevision: "ollama-2024-10-22"`, `providerId: "ollama"`, `providerLabel: "Ollama"` and `defaultModel: { modelId: "llama3.1:latest", revision: "latest" }`. `describe`, `descriptorDocument` and `stream` each delegate to that engine. The class keeps no other state.

The engine does the rest: SSE parsing with `AnthropicSSEParser`, the egress guard, request-side tool-result linking with `linkToolCalls`, the tool-call accumulation and the whole `stream()` body. The guard denies private, loopback, link-local and metadata hosts unless the destination is loopback and the grant sets `allowLoopback`, or the host is on a private LAN and the grant sets `allowPrivateLan`. Metadata and link-local hosts stay denied in both cases. `fetch` always comes from `deps.fetch`, and nothing is persisted.

The module re-exports four types that the harness uses, each an alias of the compat engine's type: `OllamaCapabilityGrant` (the `network: true` grant with `baseUrl`, `allowLoopback`, `allowPrivateLan`, `apiKey`, `headers`, `chatPath`, `streamUsage` and `reasoning`), `OllamaProviderDeps` (`fetch` and `grant`), `OllamaModelDescriptor` and `OllamaProviderDescriptorDocument`.

## Key concepts

- **OllamaProvider** — the `ProviderPort` implementation for Ollama; holds a private `OpenAiCompatEngine` and otherwise just forwards.
- **OpenAiCompatEngine** (`src/harness/provider/compat/openai-compat-provider.ts`) — the shared engine that performs the HTTP request, SSE parsing and normalization. Ollama's behavior is configured entirely through the `OpenAiCompatIdentity` passed to its constructor.
- **OllamaProviderDeps** — injected `fetch` (mandatory, never the global one) plus the capability `grant`.
- **OllamaCapabilityGrant** — the explicit permission to reach the network (`network: true`). A keyless grant (local Ollama) sends no `Authorization` header; a grant with `apiKey` sends `Authorization: Bearer <apiKey>`, and any `headers` are forwarded alongside it.
- **Normalized events** — `stream()` yields events with `kind` one of `model_start`, `text_delta`, `reasoning_delta`, `reasoning_replay`, `tool_call_start`, `tool_call_delta`, `tool_call_end` and `usage_update`, ending in `model_end` or a terminal `provider_error`. Every event carries the caller's `attemptId` and a monotonic `sequence` starting at 0.
- **Error kinds** — failures map onto the harness taxonomy: `authentication` (401/403), `rate_limit` (429), `context_overflow` (400 with code `context_length_exceeded`), `invalid_request` (other 4xx, including 404 model-not-found), `unavailable` (5xx or a thrown/failed fetch), `malformed` (a torn or unparseable SSE body) and `cancelled` (an aborted signal) — each carrying a `retryable` flag.

## Main flows

### Streaming a request

1. The caller invokes `OllamaProvider.stream(request, opts)` (`ollama-provider.ts`), which returns `this.engine.stream(request, opts)`.
2. The engine's `stream()` (`openai-compat-provider.ts`) builds the body with `model: request.modelId`, `stream: true`, `messages`, `max_tokens: request.budget.maxOutputTokens` and, when the request has tools, a `tools` array. It POSTs the body to `{baseUrl}{grant.chatPath ?? "/v1/chat/completions"}` through `deps.fetch`. The usage option (`stream_options.include_usage`) is added only when the grant sets `streamUsage`.
3. Each SSE record is parsed with `AnthropicSSEParser` and normalized in order. Non-empty `delta.content` becomes `text_delta`. `delta.reasoning` or `delta.reasoning_content` becomes `reasoning_delta`. Tool-call argument fragments are accumulated by index or id and closed with one `tool_call_end` carrying the full JSON input string, when a `finish_reason` or `[DONE]` arrives.
4. A usage-bearing chunk becomes `usage_update`. The stream closes with `model_end` on `[DONE]`, or at end of body after a `finish_reason`.

### Failure mapping

1. A 401 or 403 response becomes `provider_error` with kind `authentication`, not retryable; a 429 becomes `rate_limit`, retryable.
2. A 400 whose body carries `error.code: "context_length_exceeded"` becomes `context_overflow`, not retryable; other 4xx (including a 404 for an unknown model) become `invalid_request`, not retryable.
3. A 5xx response, or `deps.fetch` itself throwing (for example connection refused), becomes `unavailable`, retryable — unless the request's `signal` was already aborted, in which case it becomes `cancelled` instead.
4. A read failure partway through the SSE body becomes `unavailable` (retryable) when it is a transport failure, or `malformed` (not retryable) otherwise; events already emitted are kept and no `model_end` follows.
5. An aborted `opts.signal`, at any point in the read loop, becomes `cancelled`, not retryable.

### Message shaping for tool results

Before sending, the engine rewrites the conversation using `linkToolCalls` from `src/harness/provider/tool-call-linking`. A tool result linked to a preceding assistant call is sent as `{ role: "tool", tool_call_id, content }`. A tool result whose call is not in the same request (compaction cut the window, or a resumed transcript starts mid-turn) is sent as `{ role: "user", content: "Tool result:\n" + content }`, so the request is not rejected for a dangling link. An assistant turn with no text and no linked calls is dropped.

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `OllamaCapabilityGrant`
- `OllamaProviderDeps`
- `OllamaModelDescriptor`
- `OllamaProviderDescriptorDocument`
- `OllamaProvider`

### Key files

- `src/harness/provider/ollama/ollama-provider.ts` - imported by 5, imports 2
- `src/harness/provider/ollama/ollama-provider.test.ts` - imported by 0, imports 4

### Depends on

- `src/harness/provider/compat` - 1 import(s)
- `src/harness/provider` - 1 import(s)

### Depended on by

- `src/harness/provider` - 1 import(s)

### Dependency basis

- Production imports only: 6 import(s) from test file(s) (e.g. `src/commands/acp.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 2
- Cross-module imports: 2

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/provider/compat](src-harness-provider-compat.md)
- [Module src/harness/provider](src-harness-provider.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z
