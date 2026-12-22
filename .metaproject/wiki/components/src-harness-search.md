---
Title: Module src/harness/search
Version: 1.5.0
Type: component
Status: accepted
Summary: "`src/harness/search` is the harness-side search layer. It defines the search provider contracts, a registry of six built-in providers, and a controller that runs only the provider the operator explicitly selected. Provider adapters never reach the network directly: every request goes through the sandboxed web transport, and the default factory is the trusted composition root that wires the two together."
---

# Module src/harness/search

## Summary

`src/harness/search` is the harness-side search layer. It defines the search provider contracts, a registry of six built-in providers, and a controller that runs only the provider the operator explicitly selected. Provider adapters never reach the network directly: every request goes through the sandboxed web transport, and the default factory is the trusted composition root that wires the two together.

## Overview

This module owns how the app finds and runs web search. It holds the registry of the six built-in providers (DuckDuckGo, SearXNG, Brave, Tavily, Exa and DeepSeek), the controller that reads and writes search configuration and records the active provider, and the shared types for providers and their normalized results. It draws no UI and opens no sockets. The controller returns descriptors and states to the surfaces that draw them, and every HTTP request goes out through the sandboxed transport the module is given.

It depends on `src/lib` for search configuration and credential storage, on `src/harness/web` for the sandboxed transport and the web worker runner, and on `src/commands/providers` for the chat-model API key DeepSeek's search borrows.

## How it works

The module has four layers: contracts, a registry of provider descriptors, a controller, and a composition root.

- **Contracts (`types.ts`).** `SearchProviderDescriptor` is the shape every provider exposes: its id, display name, `local` or `remote` kind, credential schema, and the methods that test a connection and run a search. `SearchProviderId` is the six-member union, and `DEFAULT_SEARCH_PROVIDER_ID` is `"duckduckgo"`. `SearchConnectionResult.reason` takes one of six values, including `insufficient-balance` for a paid API that accepts the key but has no credit. An optional `fetchPage` marks a provider that can retrieve a page itself.

- **Registry (`registry.ts`).** `createSearchProviderRegistry(transport, resolveCredential)` builds the six descriptors in a fixed order. `SearchProviderRegistry` exposes `get` and `descriptors`, and `connectedProviderIds` reduces connection states to the IDs that are connected. Adapters receive the sandboxed transport and do not call `fetch` themselves. Only DeepSeek defines `fetchPage`; it sends `Authorization: Bearer <key>` and reports HTTP 402 as an insufficient balance. The DuckDuckGo adapter caps results at `DUCKDUCKGO_MAX_RESULTS` (10). When its anomaly page persists after backoff, it throws `RATE_LIMITED_SEARCH_ERROR`, so the caller does not retry at once.

- **Controller (`controller.ts`).** `SearchProviderController` stores search configuration, records the active provider, and provides `configure`, `test`, `select`, `search` and `fetchPage`. `connect()` runs configure, test and select as one operation, so the argument path and the wizard share one policy. `configurable()` lists all six descriptors. `selectable()` lists DuckDuckGo plus the providers whose stored status is connected. A permanent refusal caused by the account (`scope: "account"`, such as HTTP 402) is remembered for `REFUSAL_TTL_MS`, five minutes. The controller returns descriptors and states and writes no terminal output.

- **Composition root (`default-controller.ts`).** `createDefaultSearchProviderController(configDir?)` builds the sandboxed transport and the registry, then returns a controller. `searchCredentialResolver(configDir, env = process.env)` is the only function here that reads `process.env`. It checks the environment first and then the saved keys, both through `providerApiKey` from `src/commands/providers`. That module is the source of the chat-model key that DeepSeek's search also uses.

- **Public entry point (`index.ts`).** Re-exports `connectedProviderIds`, `createSearchProviderRegistry`, `SearchProviderRegistry`, `createDefaultSearchProviderController`, `searchCredentialResolver`, `DEFAULT_SEARCH_PROVIDER_ID` and `SearchRefusalError`. It is the import path for consumers.

## Key concepts

- **Search provider descriptor**: the object each provider exposes. The controller and the surfaces iterate descriptors instead of switching on provider IDs.
- **Sandboxed transport**: a request carries a `capability` of `public-search` or `local-search`. The `local-search` capability is for loopback endpoints (SearXNG). Credentials are injected at the transport boundary as a header or a JSON-body field, never into the URL.
- **Provider kind**: `local` or `remote`, as declared on the descriptor.
- **Normalized result**: `NormalizedSearchResult`, the result shape adapters return.
- **Connection state and reason**: `SearchProviderConnectionState` holds the stored status. Its reason is one of the six `SearchConnectionResult.reason` values, which include `missing-credential`, `invalid-credential`, `rate-limited` and `insufficient-balance` (a paid provider accepted the key and refused for lack of credit).
- **Provider page retrieval**: `ProviderPageResult`, returned by a descriptor's optional `fetchPage`. Its Markdown is passed to the caller, which sanitizes it with `sanitizeWebContent` (see [src/harness/web](src-harness-web.md)). `no-fetch-provider` means the caller keeps its own transport path. `provider-disconnected` means the operator selected a provider that is not connected.
- **Default provider**: DuckDuckGo, given by `DEFAULT_SEARCH_PROVIDER_ID`. It needs no credential and runs when no provider is selected. It is never a fallback after another provider fails.

## Main flows

### Wire default search behavior

1. Application code calls `createDefaultSearchProviderController(configDir?)`, which returns a controller over the sandboxed transport and the registry.
2. The controller is passed to the command handlers, tools and UI flows that need search.
3. `configurable()` lists all six descriptors. `selectable()` narrows them to DuckDuckGo plus any provider whose stored status is connected.

### Configure, test and select a provider

1. `configure` stores a provider's fields and an optional credential.
2. `test` runs that descriptor's connection test against the stored fields and records the result.
3. `select` makes a provider active only if it is connected. Selecting DuckDuckGo always succeeds.

### Coordinate a search

1. A consumer calls `search(query, signal)` on the controller.
2. With no active provider, or with DuckDuckGo active, the controller runs DuckDuckGo. Otherwise it requires the active provider's stored status to be connected, or returns `provider-disconnected`.
3. The adapter makes its request through the transport. A hosted adapter with no stored key refuses with reconnect wording, not with an empty result set.
4. If the adapter throws, the controller returns `search-failed` with the error message as `detail`. It does not try another provider.

### Fetch a page through the active provider

1. The caller calls `SearchProviderController.fetchPage`. It validates the URL with `parsePublicHttpsUrl`.
2. If no provider is selected, or the selected provider has no `fetchPage`, the controller answers `no-fetch-provider`, and the caller keeps its own transport path.
3. If the selected provider is not connected, the controller answers `provider-disconnected`.
4. An active provider that refuses returns `fetch-failed` with its own detail and a `retryable` flag. The controller does not fall back to another provider.

## Notes for maintainers

- Keep `index.ts` as the primary consumer-facing surface.
- Put new shared contracts in `types.ts` before moving them into runtime modules.
- If a new provider implementation is added, prefer exposing only the factory and type surface unless the provider needs to be part of the stable API.
- Treat `src/lib` and `src/harness/web` as the current external module dependency surface; avoid widening this module's dependencies without a clear need. The one deliberate exception is `src/commands/providers`: DeepSeek's search key is borrowed from the chat-model provider, and that registry is the single source of the env-var name. It is a directory-level cycle (`src/commands` already imports this module), accepted because six other harness modules already import it and `src/lib/import-policy.ts` does not forbid `client → adapter`; the alternative — every caller injecting a resolver — would spread the rule across four surfaces.

## Reference

### Public API

- `connectedProviderIds`
- `createSearchProviderRegistry`
- `SearchProviderRegistry`
- `SearchProviderController`
- `createDefaultSearchProviderController`
- `searchCredentialResolver`
- `connectedMessage`
- `SearchRefusalError` (with its `scope`)

### Key files

| File | Imports | Importers |
|------|---------|-----------|
| `src/harness/search/index.ts` | 4 | 9 |
| `src/harness/search/default-controller.ts` | 8 | 1 |
| `src/harness/search/types.ts` | 0 | 6 |
| `src/harness/search/controller.ts` | 3 | 2 |
| `src/harness/search/registry.ts` | 1 | 3 |
| `src/harness/search/search.test.ts` | 1 | 0 |

### Module dependencies

**Depends on:**
- `src/lib` (3 imports)
- `src/harness/web` (2 imports)
- `src/commands` (1 import)

**Depended on by:**
- `src/commands` (5 imports)
- `src/tui` (4 imports)
- `src/harness/tool/builtin` (1 import)
- `src/harness/web` (1 import)

### Entry points

- `src/harness/search/index.ts`

## Related pages

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/harness/web](src-harness-web.md)
- [Module src/commands](src-commands.md)
- [Module src/tui](src-tui.md)
- [Module src/harness/tool/builtin](src-harness-tool-builtin.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 1.1.0 — DeepSeek Search added as the sixth provider; credential borrowing from the chat-model key and the `insufficient-balance` reason documented.
- 1.2.0 — Optional provider page retrieval (`fetchPage`) and the `web_fetch` provider path documented.
- 1.3.0 — `connect()`, the permanent-refusal breaker, `provider-disconnected`/`retryable` page results and the deliberate `src/commands/providers` edge documented.
- 1.4.0 — Round-2 fixes: shared refusal store, bounded target lookup, cancellation as its own outcome, no fetch-side 429 ladder, capability-first `web_fetch` and a wizard routed through `connect()`.
- 1.5.0 — Round-3 fixes: the breaker caches only ACCOUNT refusals and is keyed per operation; request-scoped 4xx keeps `permanent` for advice but is never cached; the markdown scan is linear and index-safe; DeepSeek's 429 has its own wording; `SearchRefusalError.scope` and `connectedMessage` are public; `web_fetch` has one transport-fallback helper.
