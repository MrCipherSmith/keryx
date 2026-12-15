# Module src/harness/routing

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/harness/routing` decides which provider and model runs each kind of task. It holds a pure resolver that picks a model per task category from layered config, the trust and profile stores that feed it, a derivation step that builds defaults from the session's own provider, and a measured task-cost store that can refine those defaults. Groups 20 file(s) and exposes 20 public symbol(s).

## Overview

`src/harness/routing` chooses which provider and model runs each task category (`default`, `review`, `subagents`, `quick`, `coding`, `planning`, `docs`, `unattended`). It owns the routing settings schema and the approval gate for project-level settings, the decision engine that resolves one request against a snapshot of connected models, and the execution loop that retries a turn on a fallback target when a provider fails. It also keeps two evidence stores, per-model profiles and measured per-task cost, which the decision and derivation code read.

## How it works

`table.ts` defines `ROUTING_CATEGORIES`, the older `CategoryAssignment` shape (`session-default`, `model`, `provider-default`), and the resolvers `resolveCategory` and `resolveCategoryDetailed`. Only `review` and `subagents` are listed in `WIRED_ROUTING_CATEGORIES`. `model-class.ts` re-exports the model-class types from `src/lib/model-class.ts`.

`config.ts` defines the settings schema. A `RoutingConfigLayer` holds candidate pools and selection policy per model class, a `RoutingAssignment` per category, provider scope, a classifier chain and execution limits (max attempts, selection timeout, cost cap). `normalizeRoutingConfig` validates and merges the layers into a frozen `NormalizedRoutingConfig` that carries a `configDigest`. `settings.ts` loads the merged config (`loadRouting`) and writes one scope's layer (`setRoutingCategory`, `replaceRoutingLayer`), with the JSON key updates done in `config-file.ts`. `legacy-migration.ts` converts older persisted shapes into the current layer: `legacy-table-config.ts` validates the bare category table that earlier releases wrote, and `migrateLegacyRouting` runs the conversion once per scope.

A project layer has no effect until the operator approves it. `routingLayerFingerprint` (`trust.ts`) returns a digest of the validated layer, not of the raw file bytes, and `approveProjectRouting` in `trust.ts` records it in `routing-config-trust.json`.

The decision engine is in `resolver.ts`. `resolveRoutingDecision` takes a `RoutingRequest` (`routing-request.ts`), a `RoutingSnapshot` (`snapshot.ts`, a frozen and digested set of per-model facts) and a `NormalizedRoutingConfig`. It returns a `RoutingDecision` (`decision.ts`) that is `selected`, `blocked` with a `RoutingReason`, or `needs-classification`, together with the `RoutingExclusion`s it rejected. `buildCatalogRoutingSnapshot` (`snapshot-adapter.ts`) builds the snapshot from the live provider list and the `model-profile.ts` profiles. `resolveRoutingForRuntime` (`routing-runtime.ts`) calls the resolver, journals the decision with `appendRoutingJournal` (`routing-journal.ts`) and returns a receipt.

`executeRoutingWithFallback` (`routing-execution.ts`) drives one turn across attempts, up to `config.execution.maxAttempts`. For each selected target it calls the caller's `prepare` hook. When that fails with a reason other than `cancelled` or `config-invalid`, it records the failure on the snapshot (`updateRuntimeSnapshot`) and re-resolves with `resolveRoutingForRuntime`, passing the previous decision id and the fallback reason. `createRoutingExecutionProvider` and `createMeteredRoutingProvider` in `routing-provider.ts` expose this as a provider. Cost is reserved on a shared `RoutingBudgetLedger` (`routing-budget.ts`), and `RoutingFailureRegistry` (`routing-failure-registry.ts`) keeps in-memory failure state.

For a category assigned `auto`, when no recommendation exists yet, `buildRoutingClassifierAdapters` (`classifier-production.ts`) builds the adapters named in `config.classifier.chain`. `runRoutingClassifierChain` (`classifier-chain.ts`) runs them under one deadline and confidence floor, and falls back to the configured `classifier.onFailure` assignment when no adapter gives a confident answer. `runRoutingClassification` and `runProductionRoutingClassification` (`routing-classifier-service.ts`) are the service entry points.

`model-profile.ts` and `task-cost.ts` are the two evidence stores. `model-profile.ts` records what keryx knows about each `<providerId>/<modelId>`, and each field carries a `ProfileSource` (`reported`, `curated`, `guessed`, `operator` or `unknown`). `recordTaskCost` (`task-cost.ts`) adds a measured sample per task, and keeps at most `MAX_SAMPLES_PER_KEY` (200) samples per key.

## Key concepts

- **RoutingCategory / CategoryAssignment** (`table.ts`): the task categories in `ROUTING_CATEGORIES`, and the older `CategoryAssignment` values (`session-default`, `model`, `provider-default`).
- **ModelClass** (`src/lib/model-class.ts`, re-exported by `model-class.ts`): the model strength class that the resolver routes by.
- **RoutingConfigLayer / NormalizedRoutingConfig** (`config.ts`): the validated settings for one scope, and the merged result with a `configDigest`.
- **RoutingRequest / RoutingSnapshot** (`routing-request.ts`, `snapshot.ts`): what is being routed, and the frozen, digested facts about the candidate models at one point in time.
- **RoutingDecision / RoutingExclusion / RoutingReason** (`decision.ts`): the resolver's result, the candidates it rejected and why.
- **RoutingBudgetLedger** (`routing-budget.ts`): one shared cost cap for the reservations made by classification and execution.
- **RoutingFailureRegistry** (`routing-failure-registry.ts`): in-memory failure state for targets, used when an attempt fails.
- **ModelProfile / ProfileSource** (`model-profile.ts`): the per-model record, and the source of each field.
- **TaskCostRecord / TaskCostStats** (`task-cost.ts`): one finished task, and the per-key summary built from its samples, which is capped at `MAX_SAMPLES_PER_KEY` (200).
- **Trust fingerprint** (`trust.ts`): the digest of a validated project layer, approved per project root in `routing-config-trust.json`.

## Main flows

1. **Executing a turn.** A caller builds a `RoutingRequest` and a `RoutingSnapshot` (`buildCatalogRoutingSnapshot`), then calls `resolveRoutingForRuntime` (`routing-runtime.ts`), which calls `resolveRoutingDecision` and journals the result. The native session does this in `src/session/native-classifier.ts` and `src/session/commands/routing-categories.ts`. `executeRoutingWithFallback` (`routing-execution.ts`) then runs the attempts. If a target fails in `prepare`, the failure is recorded on the snapshot and the next target is resolved, up to `maxAttempts`.
2. **Setting and approving project routing.** `setRoutingCategory` or `replaceRoutingLayer` (`settings.ts`) writes one scope's layer through the key helpers in `config-file.ts`. A project layer is used only after `approveProjectRouting` (`trust.ts`) records its fingerprint. `migrateLegacyRouting` (`legacy-migration.ts`) converts an older bare category table, validated by `legacy-table-config.ts`, into the current layer once per scope.
3. **Classifying an `auto` category.** When the assignment is `auto` and the request has no recommendation yet, the caller builds adapters with `buildRoutingClassifierAdapters` and runs them through `runRoutingClassifierChain` (`classifier-chain.ts`). The chain reserves its cost on the shared `RoutingBudgetLedger`. The resulting `ModelClass`, or the `classifier.onFailure` fallback, is then passed back to `resolveRoutingDecision` as the request's classification.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `ROUTING_CATEGORIES`
- `RoutingCategory`
- `isRoutingCategory`
- `WIRED_ROUTING_CATEGORIES`
- `CategoryAssignment`
- `SESSION_DEFAULT_ASSIGNMENT`
- `RoutingTable`
- `RoutingLayers`
- `RoutingSource`
- `ResolvedCategory`
- `ConnectedPredicate`
- `AvailablePredicate`
- `resolveCategoryDetailed`
- `resolveCategory`
- `connectedPredicateFrom`
- `describeFallbackNotice`
- `describeUnavailableNotice`
- `describeRejectionNotice`
- `describeAssignment`
- `describeCategoryResolution`

### Key files

- `src/harness/routing/table.ts` - imported by 29, imports 1
- `src/harness/routing/model-profile.ts` - imported by 19, imports 6
- `src/harness/routing/config.ts` - imported by 16, imports 5
- `src/harness/routing/task-cost.ts` - imported by 9, imports 3
- `src/harness/routing/trust.ts` - imported by 10, imports 2
- `src/harness/routing/derive-default-table.ts` - imported by 4, imports 5

### Depends on

- `src/lib` - 11 import(s)
- `src/gdskills` - 5 import(s)
- `src/commands` - 2 import(s)
- `src/harness/child` - 1 import(s)
- `src/harness/provider` - 1 import(s)

### Depended on by

- `src/commands` - 15 import(s)
- `src/tui` - 15 import(s)
- `src/harness/decision` - 5 import(s)
- `src/harness/tool/builtin` - 3 import(s)
- `scripts` - 2 import(s)
- `src/lib` - 2 import(s)

### Dependency basis

- Production imports only: 29 import(s) from test file(s) (e.g. `src/commands/providers.model-profiles.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 20
- Cross-module imports: 20

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/gdskills](src-gdskills.md)
- [Module src/commands](src-commands.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/tui](src-tui.md)
- [Module src/harness/decision](src-harness-decision.md)
- [Module src/harness/tool/builtin](src-harness-tool-builtin.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
