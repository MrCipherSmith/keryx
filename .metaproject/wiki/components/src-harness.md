---
Title: Module src/harness
Version: 1.0.3
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:addfd1ceb6a0fe385058f24b228b593d8ea5499f3ed59168f1e16c8aeea60da5
Summary: `src/harness` provides a framework for spawning and managing test harness subprocesses. Exposes 8 public symbols. Depends on `src/harness/external`, `src/harness/child`, `src/harness/session`, `src/harness/provider`, `src/harness/run`, `src/harness/tool`.
---

# Module src/harness

## Summary

`src/harness` provides a framework for spawning and managing test harness subprocesses. It exposes interfaces for configuration, resource budgets, network policy, and RPC communication between the host and harness processes. The module is a foundational dependency for `src/commands`, `src/tui`, `src/lib`, and the harness sub-modules (`replay`, `resume`).

## Overview

`src/harness` holds the top-level files of the Keryx agent harness. They define the contracts a run starts from (`HarnessConfig`, `HarnessRunInput`), the offline startup decision, the JSONL framing used by the RPC transport, the factory that builds the external-agent hook for `spawn_subagent`, a version probe for external CLIs, and the live provider catalog with its on-disk cache. The run loop is in `src/harness/run`, and the other subdirectories hold the parts it uses. The files here make policy and availability decisions but contain no run loop of their own.

## How it works

The top-level files form four groups that barely depend on each other.

**Contracts.** `config.ts` and `types.ts` hold only types. `HarnessConfig` carries the `enabled` floor and optional defaults. `HarnessRunInput` carries the request, role, policy name and per-run budget. `startup.ts` and `rpc.ts` consume them.

**Startup and transport.** `startRun` in `startup.ts` is a pure function: all non-determinism arrives through `StartupDeps` (`clock`, `idSeq`). `rpc.ts` wraps a run request in an `RpcEnvelope` and hands the result to `runOffline` from `./run/run`, the same entry the CLI transport uses.

**External agents.** `run-external-factory.ts` builds the `runExternal` hook. Behind the hook it checks the dispatch's runtime block, per-agent config, vendor gates and approval, then calls `runExternalChild` from `./external/runtime` with a spawn port and a git worktree port. `external-agent-probe.ts` supplies a `VersionProbe` that runs an agent's `detect` argv, which is `--version`, and returns a `DetectionOutcome`.

**Provider catalog.** `provider-catalog.ts` builds one `ProviderCatalogEntry` per connected provider by fetching its live model list and, where available, its balance. `provider-catalog-cache.ts` stores the result in `provider-catalog.json` in the Keryx config directory. It is kept as a leaf so that `commands/providers` can patch the cache without an import cycle.

## Key concepts

- **HarnessConfig, HarnessLimits, HarnessNetworkPolicy** (`config.ts`). `HarnessConfig` mirrors `harness-config.schema.json`. When `enabled` is false the harness does nothing. `HarnessLimits` bounds run time, concurrent children, tool output bytes and retries. `HarnessNetworkPolicy` has `enabled` and `allowedHosts`.
- **HarnessRunInput, HarnessRole, HarnessTransport, HarnessBudget, HarnessScope** (`types.ts`). `HarnessRole` is one of `plan`, `build`, `review`, `verify`, `research` or `orchestrator`. `HarnessTransport` is `cli`, `rpc`, `json` or `test`. `HarnessBudget` has `maxSeconds`, `maxToolCalls` and `maxRetries`. `HarnessScope` holds optional `paths`, `base`, `head` and `query`. `HarnessRunInput` also has a local-only `credentialRef` that is never schema-validated.
- **StartupResult** (`startup.ts`). One of `disabled`, `environment_blocked` (with the `missing` names) or `started`, which carries a `ContextManifest` and a `StartupEvent`.
- **RpcEnvelope** (`rpc.ts`). One JSONL line with `schemaVersion`, `messageId`, `correlationId`, `kind` (`request`, `event`, `response` or `error`) and a `payload`.
- **RunExternalFn** (`run-external-factory.ts`). The type of the hook `spawn_subagent` accepts, derived from `SpawnSubagentToolDeps["runExternal"]`. `DEFAULT_MAX_EXTERNAL_DEPTH` is 1. `createRunExternal` resolves to `undefined` when the capability gate refuses. `createLazyRunExternal` returns a hook that re-runs the gate on every dispatch.
- **DetectionOutcome and PROBE_TIMEOUT_MS** (`external-agent-probe.ts`). A missing binary yields `binaryFound: false`, which is a state and not an error. A probe that times out after `PROBE_TIMEOUT_MS` (10 seconds) still reports the binary as found.
- **ProviderCatalogEntry and ProviderCatalogStatus** (`provider-catalog-cache.ts`). Status is `ok`, `auth-failed`, `unreachable`, `timeout` or `not-supported`. An entry keeps live `models` and curated `fallbackModels` apart. `CATALOG_CACHE_TTL_MS` is five minutes. `CATALOG_FETCH_TIMEOUT_MS` in `provider-catalog.ts` is 8 seconds per fetch.

## Main flows

1. **Startup decision.** The caller passes a `HarnessRunInput` and a `HarnessConfig` to `startRun`. A disabled config returns `disabled` before anything is built. A missing provider, model or `credentialRef`, after falling back to the config defaults, returns `environment_blocked` with the missing names. Otherwise `buildContextManifest` produces the manifest and the result is `started`, with a `StartupEvent` carrying the context hash and policy.
2. **RPC run.** `runViaRpc` encodes the input in a request envelope with `encodeRpc`, decodes it with `decodeRpc`, and passes the recovered input to `runOffline`. The transport frames bytes only and changes no policy.
3. **External child dispatch.** `spawn_subagent` calls the hook with a `RunExternalRequest`. The hook resolves the agent id, announces the run to the observer, then refuses if the agent is disabled in config or a vendor gate fails. When `spawnDecision` is `ask` it needs an `approve` callback and refuses without one. It then reads the working diff, calls `runExternalChild`, and maps the outcome to a `StructuredSubagentResult` through `toStructuredResult`.
4. **Catalog refresh.** `loadOrRefreshProviderCatalog` serves a fresh, non-empty cache when it can. Otherwise it takes `withCatalogRefreshLock` and calls `refreshProviderCatalog`. That runs `detectProviders`, and `buildCatalogEntry` fetches models and balance for each connected provider in parallel. A non-empty result goes to `saveProviderCatalogCache`, which merges with any newer per-provider entry on disk. An empty result removes the cache file with `clearProviderCatalogCache`. `catalogToFlatPickerProviders` then turns the catalog into picker rows, marking curated fallback lists as offline.

## Dependencies

`src/harness` is composed of several sub-modules:

| Sub-module | Import count | Role |
|------------|--------------|------|
| `src/harness/external` | 11 | Manages external process lifecycle |
| `src/harness/child` | 4 | Low-level child process utilities |
| `src/harness/session` | 3 | Tracks harness session state |
| `src/harness/provider` | 3 | Provides runtime capabilities to harness |
| `src/harness/run` | 3 | Runner logic (also depends back on this module) |
| `src/harness/tool` | 3 | Tool invocation within harness context |

## Dependents

Other modules consume `src/harness` to spawn and control harness processes:

| Consumer | Import count |
|----------|--------------|
| `src/harness/run` | 11 |
| `src/commands` | 7 |
| `src/harness/replay` | 4 |
| `src/harness/resume` | 4 |
| `src/lib` | 4 |
| `src/tui` | 2 |

## Graph signals

- Files in module: 13
- Cross-module imports: 40

---

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/health/metrics](src-health-metrics.md)
- [Module src/health](src-health.md)
- [Module src/testing](src-testing.md)
- [Module src/lib](src-lib.md)
- [Module src/security/detect](src-security-detect.md)

## Changelog

- 1.0.3 - Unwrapped the page from a ```markdown fence an earlier enrich wrote it into (flow 367); the duplicate front matter inside it removed, its enriched Summary kept. No prose changed.
- 1.0.2 - Reconciled prose with actual code graph; documented HarnessConfig, types, run-external-factory, and RPC architecture.
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 1.0.0 - Prose enriched by gdwiki enrich workflow.
- 0.1.0 - Generated by `keryx wiki collect`.
