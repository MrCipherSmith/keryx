---
Title: Module src/harness/completion
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/completion` groups 3 file(s). Depends on `src/contracts`. Exposes 6 public symbol(s)."
---

# Module src/harness/completion

## Overview

`src/harness/completion` decides whether a standalone run's completion conditions hold, and produces the result as evidence. `evaluateCompletion` in `gate.ts` takes a `CompletionInput` and `CompletionDeps` and returns a `CompletionGateResult`, which Task Manager consumes. The gate never changes managed-flow completion itself. `metrics.ts` checks metric reliability; it is a pure helper and is not part of the pass/fail decision.

`src/harness/flow`, `src/harness/child` and `src/harness/run` import this module.

## How it works

The module is two small files with no I/O.

- `gate.ts` holds `evaluateCompletion`. It builds one blocking check per required gate (`gate:<name>`), then adds `evidence:required-present`, `blockers:none-undisposed` and `final-message:emitted`. A `pass` needs every gate to pass, every required evidence ref to be present, no undisposed blocker, and a final message. If blockers remain the status is `blocked`. Otherwise, if anything else fails, it is `fail`. A final message alone never passes.
- `metrics.ts` holds `assessMetricsReliability`, which flags a metric that claims `exact` with a `null` value, or reports `estimated` or `unknown` without a `source`, and `reduceReliability`, which returns the least reliable level in a record. It is not wired into `evaluateCompletion`.

`deps.clock` supplies `evaluatedAt`, and `deps.idSeq` supplies `gateId`, called exactly once per evaluation. The module makes no `Date.now` or random calls and does no network or filesystem access. `schemaVersion` is always 1.

## Key concepts

- `RequiredGate`: a named gate whose status is `pass`, `fail`, `skipped` or `unknown`. Each one becomes a `gate:<name>` check, and only `pass` satisfies it.
- `CompletionInput`: the run being evaluated, with its required gates, required and present evidence refs, undisposed blocker ids, and whether the final message was emitted.
- `CompletionCheck`: one entry in the result. `detail` is omitted when it is `undefined`, because the frozen schema rejects an explicit undefined key.
- `CompletionGateResult`: the evidence artifact. Its `status` is `pass`, `fail`, `blocked` or `unknown` in the type, though `evaluateCompletion` itself only returns `pass`, `fail` or `blocked`. It lists `unresolvedBlockerIds`, which is empty on a `pass`.
- `CompletionDeps`: the injected `clock` and `idSeq` sources.

## Public API

### Interfaces

| Symbol | Description |
|--------|-------------|
| `RequiredGate` | Describes a gate that must be satisfied for completion. It expresses the requirement itself, not necessarily the final evaluation result. |
| `CompletionInput` | Represents the data passed into the completion evaluator — the thing being assessed for completion. |
| `CompletionDeps` | Contains the dependencies needed by completion logic, keeping evaluation separable from environment or service-specific details. |
| `CompletionCheck` | Represents a single check performed during completion evaluation. |
| `CompletionGateResult` | Represents the outcome of completion evaluation, allowing callers to react consistently. |

### Functions

| Symbol | Description |
|--------|-------------|
| `evaluateCompletion` | Runs completion evaluation against the provided input and dependencies. |

## Main flows

1. A caller in `flow`, `child` or `run` builds a `CompletionInput` from its gate states, the required and present evidence refs, the undisposed blockers and whether the final message was emitted.
2. It supplies `CompletionDeps` with a clock and an id sequence.
3. `evaluateCompletion` runs the per-gate, evidence, blocker and final-message checks and returns a `CompletionGateResult`.
4. Task Manager consumes the result as evidence. Managed-flow completion is unchanged.

A second flow covers metric reliability. `assessMetricsReliability` walks the metric names in sorted order and records a flag for each violation. `reduceReliability` returns the worst reliability across a record, so an aggregate is only as trustworthy as its least reliable member. An empty record reduces to `exact`.

## Key Files

| File | Purpose |
|------|---------|
| `src/harness/completion/gate.ts` | Core gate implementation and interfaces. Imported by 7 modules. |
| `src/harness/completion/gate.test.ts` | Unit tests for gate behavior and evaluation. |
| `src/harness/completion/metrics.ts` | Pure metric reliability helpers, `assessMetricsReliability` and `reduceReliability`. Not wired into `evaluateCompletion`'s pass/fail decision. |

## Dependencies

- **Depends on:** `src/contracts` (1 import)

## Consumers

The module is consumed by:

- `src/harness/flow` — 4 imports
- `src/harness/child` — 1 import
- `src/harness/run` — 1 import

## Related Pages

- [Wiki Index](../index.md)
- [Module src/contracts](src-contracts.md)
- [Module src/harness/flow](src-harness-flow.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/harness/run](src-harness-run.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
