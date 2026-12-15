---
Title: Module src/harness/extension
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/extension` is the harness layer for extension-oriented execution. It groups 8 file(s), exposes 20 public symbol(s), and coordinates extension dispatch, grant evaluation, wave binding, and context-aware retries around lower-level child, mutation, and session primitives."
---

# Module src/harness/extension

## Summary

`src/harness/extension` is the harness that turns extension requests into canonical, grant-bounded child dispatches. It registers extensions fail-closed, decides whether an escalated capability request may proceed, plans extensions into bounded parallel waves, and retries a NEEDS_CONTEXT result with one added artifact. It builds on the child, mutation and parallel primitives beneath it rather than re-implementing their logic.

## Overview

This module decides which extensions may run, what authority a dispatch carries, and how several extension tasks are planned into waves. An unregistered extension is refused before any dispatch is built. A capability outside the closed vocabulary, or an escalation without policy, provenance and a valid approval, is denied by `evaluateExtensionGrant`. The module composes the child, mutation and parallel primitives and never writes flow state, so the parent owns completion. Its consumer named in the code graph is `src/commands`.

## How it works

The module is a set of small functions. Each takes an input object and a deps object, and returns `{ ok: true, ... }` or `{ ok: false, reason }`. A denial carries only the reason, so no partial authority leaks out. Non-determinism comes only from the injected `idSeq` and `clock`.

The code falls into four groups, one per file:

- **Registry** (`registry.ts`). `registerExtension` is the admission gate. It accepts an input only if it has a non-empty `manifest.manifestHash` and a `capabilityGrant` with at least one capability. It keeps no module-level state.
- **Provenance** (`provenance.ts`). `registerExtensionWithProvenance` calls `registerExtension` and, on success, returns an `ExtensionProvenanceRecord`: the manifest hash, the grant id, a fresh copy of the capabilities, and a `childProvenance` derived from the parent. `evaluateRegisteredExtensionCapability` checks one requested capability against that stored record by calling `evaluateExtensionGrant`.
- **Execution** (`execute.ts`). `dispatchExtension` builds a `CanonicalDispatch` whose `allowed_actions` is copied from the grant, and the extension metadata for the dispatch and result variants. The returned `parseResult` normalizes a child reply through `parseChildResult`. `evaluateExtensionGrant` is the subset check. A request inside the grant passes. An escalation needs a `policyDecision` of `allow`, a `provenance`, and an `approval` that the injected `checkApproval` reports as valid. `retryWithContext` handles the `NEEDS_CONTEXT` case.
- **Waves** (`bound-wave.ts`). `planExtensionWave` denies the whole plan if any task is unregistered, passes the tasks to `planWaves` from `src/harness/parallel/scheduler`, and for each scheduled task calls `dispatchExtension` and builds one planned `EvidenceRecord`.

`dispatchExtension` gates only on registration. A caller that needs a broader capability must run `evaluateExtensionGrant` or `evaluateRegisteredExtensionCapability` first. The dispatch and metadata are typed to the contract shapes, but the module does not validate them against the JSON schemas.

## Key concepts

### Registration and grants

An extension is admitted by presenting a pinned manifest and a capability grant. The grant is the ceiling: everything the extension may do must be a subset of the granted `capabilities`. Capabilities come from a closed vocabulary (`read`, `write`, `shell`, `network`, `delegate`), checked by `isKnownCapability` in `src/harness/child/isolation`. An unknown capability fails closed before any subset reasoning.

**Key public shapes:**

- `RegisterExtensionInput` and `RegisterExtensionResult`
- `CapabilityGrant` and `ExtensionManifest`
- `ExtensionProvenanceRecord` — the stored form of a registered extension

### Extension dispatch

Dispatch turns an admitted extension and a task into a canonical child request. `dispatchExtension` bounds the dispatch to the extension's granted capabilities and returns it with the extension metadata and a `parseResult` closure bound to the same `dispatch_id`. The dispatch and metadata are shaped to the frozen contracts but not validated against them, because neither schema is loaded on this path.

**Key public shapes:**

- `DispatchExtensionInput`, `DispatchExtensionDeps`, `DispatchExtensionResult`
- `CanonicalDispatch` — the normalized request, with `dispatch_id` and `allowed_actions` typed for direct access
- `DispatchArtifactRef` — the durable artifact a dispatch writes to

### Grant evaluation

`evaluateExtensionGrant` decides whether a requested capability set may proceed. A subset request passes. An escalation is denied unless the policy is `allow`, a provenance is present, and `checkApproval` returns a valid result. A `deny` or `ask` policy never grants an escalation, and each missing piece produces its own denial reason. A capability outside the closed vocabulary is denied whatever the subset relation.

**Key public shapes:**

- `EvaluateExtensionGrantInput`, `EvaluateExtensionGrantDeps`, `EvaluateExtensionGrantResult`

### Extension waves

A wave is a group of extension tasks that `planWaves` assigns to run together within an aggregate budget. `ExtensionWaveTask` carries one task's dependencies, registration, grant, budget request and dispatch fields. `planExtensionWave` returns `BoundWave` values, each with index-aligned `taskIds`, `dispatches` and `attemptEvidence`. Planning binds the work; it does not run it.

**Key public shapes:**

- `ExtensionWaveTask`, `PlanExtensionWaveInput`, `PlanExtensionWaveDeps`, `PlanExtensionWaveResult`
- `BoundWave`

### Artifact references

`DispatchArtifactRef` names the dispatch and result artifacts passed into `dispatchExtension`. `ArtifactRefLike` is the lighter `{ path, kind, exists }` shape used for bounded context in retries.

### Context-aware retries

`retryWithContext` handles a NEEDS_CONTEXT child result that names one missing artifact. It produces a retry that keeps the same `dispatchId` and a context list made of the prior references plus the missing one. The prior attempt is never modified.

**Key public shapes:**

- `RetryWithContextInput`, `RetryWithContextDeps`, `RetryWithContextResult`

## Main flows

### 1. Registering and dispatching an extension

```
registerExtension(input) | registerExtensionWithProvenance(input, deps)
    │  ok:false → denied, nothing built
    ▼
dispatchExtension(input, deps)
    ├─► allowed_actions = grant.capabilities (copied)
    ├─► remaining fields filled from the input
    └─► { dispatch, extension, parseResult }
             │
             ▼
   caller runs the child, then parseResult(rawReply) → canonical subagent-result
```

Steps:

1. The caller registers the extension. Registration fails closed without a pinned manifest or a non-empty grant.
2. The caller passes the registration result, the grant and the reserved budget to `dispatchExtension`. A failed registration returns `{ ok: false, reason }` and no dispatch is built.
3. The child runs outside this module. Its reply goes through `parseResult`, which normalizes a STATUS-first reply into the canonical object.

The grant check is not part of this path. A caller that needs a broader capability calls `evaluateExtensionGrant` or `evaluateRegisteredExtensionCapability` first.

### 2. Planning and binding an extension wave

1. The caller passes `PlanExtensionWaveInput`, with its tasks and a `PlanWavesConfig`. If any task is unregistered, the whole plan is denied before scheduling.
2. `planWaves` from `src/harness/parallel/scheduler` assigns tasks to waves, folds their budgets, and rejects cycles, cancellations and degenerate concurrency. Its denial is passed through unchanged.
3. For each scheduled task, `dispatchExtension` builds a grant-bounded dispatch, and a fresh planned `EvidenceRecord` is created for that attempt. The artifact kind is `extension-dispatch-planned`, so a planned attempt is never recorded as a completed one.
4. The result is one `BoundWave` per wave, in the order `planWaves` returns them.

### 3. Retrying extension work with context

1. The caller passes a `RetryWithContextInput` with the prior attempt, the one missing artifact reference, and the dispatch id.
2. The retry is refused unless the prior result is `NEEDS_CONTEXT` and the dispatch id matches the prior attempt.
3. On success the caller receives a retry dispatch with the same dispatch id and a fresh context array made of the prior references plus the missing one. The prior attempt is left unchanged.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `DispatchArtifactRef`
- `DispatchExtensionInput`
- `DispatchExtensionDeps`
- `CanonicalDispatch`
- `DispatchExtensionResult`
- `dispatchExtension`
- `EvaluateExtensionGrantInput`
- `EvaluateExtensionGrantDeps`
- `EvaluateExtensionGrantResult`
- `evaluateExtensionGrant`
- `ArtifactRefLike`
- `RetryWithContextInput`
- `RetryWithContextDeps`
- `RetryWithContextResult`
- `retryWithContext`
- `ExtensionWaveTask`
- `PlanExtensionWaveInput`
- `PlanExtensionWaveDeps`
- `BoundWave`
- `PlanExtensionWaveResult`

### Key files

- `src/harness/extension/execute.ts` - imported by 5, imports 5
- `src/harness/extension/bound-wave.ts` - imported by 2, imports 7
- `src/harness/extension/registry.ts` - imported by 8, imports 0
- `src/harness/extension/bound-wave.test.ts` - imported by 0, imports 6
- `src/harness/extension/provenance.ts` - imported by 1, imports 5
- `src/harness/extension/execute.test.ts` - imported by 0, imports 5

### Depends on

- `src/harness/child` - 5 import(s)
- `src/harness/mutation` - 3 import(s)
- `src/harness/session` - 2 import(s)
- `src/harness/evidence` - 1 import(s)
- `src/harness/parallel` - 1 import(s)

### Depended on by

- `src/commands` - 3 import(s)

### Dependency basis

- Production imports only: 8 import(s) from test file(s) (e.g. `src/harness/extension/bound-wave.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 8
- Cross-module imports: 12

## Related pages

- [Wiki Index](../index.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/harness/mutation](src-harness-mutation.md)
- [Module src/harness/session](src-harness-session.md)
- [Module src/harness/evidence](src-harness-evidence.md)
- [Module src/harness/parallel](src-harness-parallel.md)
- [Module src/contracts](src-contracts.md)
- [Module src/commands](src-commands.md)

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/harness/mutation](src-harness-mutation.md)
- [Module src/harness/session](src-harness-session.md)
- [Module src/harness/evidence](src-harness-evidence.md)
- [Module src/harness/parallel](src-harness-parallel.md)
- [Module src/commands](src-commands.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- **0.1.0** — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections enriched for the gdwiki workflow.
