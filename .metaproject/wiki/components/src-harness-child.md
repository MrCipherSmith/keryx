---
Title: Module src/harness/child
Version: 0.1.3
Type: component
Status: accepted
VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:531a97b381d9f85f78380c19209a7ca3293f4bfb7013a88c77a03e74bef2ab3e
Summary: "Child subagent harness: budget and policy inheritance, provenance, dispatch extension, and result canonicalization."
---
```markdown
---
Title: Module src/harness/child
Version: 0.1.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:6b80b90c52dd6cfe6f9f89a5cef07ad0b1b53d84df8db1f82cb8d508a3f82185
Summary: "Child subagent harness: budget and policy inheritance, provenance, dispatch extension, and result canonicalization."
---
# Module src/harness/child

## Overview

`src/harness/child` owns the rules a parent harness uses to hand bounded work to a child subagent. A child is a run under a parent: it gets a share of the parent's budget and policy, a provenance link back to the parent, and a result shape the parent can read. Its guards and builders are pure functions that return values and write no flow state, so the caller decides what runs. The one exception is `git-worktree-port.ts`, which runs `git` commands.

The module answers the questions a parent faces when it delegates. `inheritBudget` and `inheritPolicy` in `isolation.ts` decide whether the child's requested budget and policy fit under the parent's, and deny rather than clamp. `childProvenance` records the derived link to the parent. `buildChildDispatchExtension` in `contract.ts` shapes the child contract metadata, and `parseChildResult` normalizes the child's reply into a `CanonicalSubagentResult`. The code graph lists dependents in `scripts/benchmark`, `src/harness/extension`, `src/commands`, `src/harness/external`, `src/harness/tool/builtin` and `src/bus`.

## How it works

The module has four groups: contract types, guards, spawn and orchestration, and a worktree adapter.

### Contract types

`contract.ts` defines `ChildContractExtension`, the harness metadata layered over a canonical `subagent-dispatch` or `subagent-result` contract, and `CanonicalSubagentResult`, the normalized result shape. `buildChildDispatchExtension` assembles the extension and sets `schemaVersion` to 1. Nothing loads the frozen JSON schema, so the TypeScript types are the only check on the shape.

### Guards

`isolation.ts` holds three pure, fail-closed functions:

- `inheritBudget(parentRemaining, childRequest)` grants the reservation only when `maxRuntimeMs`, and `maxToolCalls` if requested, fit within the parent's remaining budget. A child that asks for tool calls under a parent with no tool-call budget is denied.
- `inheritPolicy(parent, childRequest)` checks the trust mode, each capability in `read`, `write`, `shell`, `network` and `delegate`, and the isolation control. Any escalation, or any unrecognized value, is denied.
- `childProvenance(parent, deps)` marks the child `derived` and appends the parent's `provenanceId` to `taintIds`.

`isKnownCapability` reports whether a string is one of the five capability keys. `ledger.ts` provides `RemainingBudgetLedger`, the run-scoped record of remaining budget and child counts.

### Spawn and orchestration

`spawn.ts` (`spawnChild`) runs the structural caps, then the budget, policy and model guards, in that order. Any denial returns `{ ok: false, reason }` with nothing built. The model step runs only when the parent supplies `parentModel`. On success `spawnChild` returns the extension, a `branch_metadata` session entry and append options, which the parent writes into its own session. `childRunModel` turns the chosen selection into the `provider` and `model` a child run uses. `childResultToEvidence` maps any canonical disposition into an `EvidenceRecord`.

`orchestrate.ts` (`spawnSubagent`) composes these for one call. It applies `DEFAULT_MAX_TREE_DEPTH` (3) and `DEFAULT_MAX_CHILDREN` (16) when config leaves a cap unset, takes the remaining budget and child count from the `RemainingBudgetLedger`, and admits the reservation to the ledger only after the spawn is granted. `foldChildSummary` runs a child's summary through `quarantineChildSummary`.

`git-worktree-port.ts` (`createGitWorktreePort`) is a real `WorktreePort`. `create` runs `git worktree add --detach` and binds the project's Metaproject, removing the worktree again if binding fails. `remove` force-removes the worktree and prunes. `merge` reports success only when the worktree has no uncommitted changes outside a copied Metaproject. Otherwise it refuses and does not merge.

## Key concepts

### Budget reservation

`BudgetReservation` is the slice of budget granted to a child: a `reservationId`, `maxRuntimeMs` and an optional `maxToolCalls`. `inheritBudget` never clamps a request up, and it ignores any `costUnits` estimate. Totals across several children are the caller's job, tracked through the ledger.

### Policy escalation

`inheritPolicy` compares the child's `PolicyProfile` with the parent's on three layers: `trustMode` (`read-only` < `trusted-local` < `untrusted`), each capability default (`deny` < `ask` < `allow`), and `requiredControls.isolation`. The capability check runs whatever the trust modes are, so a narrower trust mode does not excuse a more permissive capability.

### Provenance

A child's provenance is `derived`. Its `taintIds` hold the parent's own taints followed by the parent's `provenanceId`, so the link to the parent can be followed.

### Dispatch extension

`ChildContractExtension` carries the run, session, attempt, branch, context manifest hash, policy fingerprint, budget reservation and durable result artifact. The optional `modelSelection` records a provider, a model and a `source` of `env`, `explicit`, `tier` or `inherited`. It is absent on the legacy path, where the parent supplies no model context.

### Canonical child results

A worker's reply must start with `STATUS: <TOKEN>`, where the token is `DONE`, `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT`, `BLOCKED` or `FAILED`. `parseChildResult` throws on any other first line or token, and the rest of the reply becomes the `summary`. Given an already-normalized object, it passes the value through unchanged. `serializeChildResult` writes JSON that parses back to the same value.

## Main flows

### 1. Budget and policy inheritance

A parent calls `spawnSubagent` with a request and a `SubagentContext`. The facade builds the provider allowlist from detected providers and runs `spawnChild`. If the request sets `expectedModel` and the routed model differs, the call fails with `kind: "model-mismatch"`. Only after the spawn is granted does `ledger.admit` commit the reservation.

### 2. Worker result back to the parent

Before the orchestrator folds a child's summary into evidence, `foldChildSummary` marks instruction-shaped text. `parseChildResult` then turns the STATUS-first reply into a canonical result, and `childResultToEvidence` records it as an evidence entry with `artifact.kind` set to `child-result:<status>`. For `NEEDS_CONTEXT` the missing artifact is named in `artifact.path`. `serializeChildResult` produces the persisted JSON.

### 3. Isolated worktree for a run

`createGitWorktreePort` gives a run its own detached worktree at a shared base commit. Its file header says the M1 ablation runner uses it, so the context-on and context-off runs cannot see each other's files.

---

<!-- keryx:reference:begin v=1 hash=d731a8112af659e38f10d638bdf1d949e6da8b66c3b8ce5f1b603d7d06bfc1de -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `GitWorktreePortOptions` (interface)
- `createGitWorktreePort` (function)
- `BudgetReservation` (interface)
- `ParentRemainingBudget` (interface)
- `InheritBudgetResult`
- `inheritBudget` (function)
- `InheritPolicyResult`
- `isKnownCapability` (function)
- `inheritPolicy` (function)
- `ChildProvenanceDeps` (interface)
- `childProvenance` (function)

### Key files

- `src/harness/child/git-worktree-port.ts` - imported by 17, imports 1
- `src/harness/child/isolation.ts` - imported by 15, imports 3
- `src/harness/child/worktree.ts` - imported by 14, imports 1
- `src/harness/child/orchestrate.ts` - imported by 5, imports 7
- `src/harness/child/spawn.ts` - imported by 5, imports 7
- `src/harness/child/contract.ts` - imported by 11, imports 0

### Depends on

- `src/harness/policy` - 7 import(s)
- `src/harness/session` - 4 import(s)
- `src/commands` - 1 import(s)
- `src/harness/hooks` - 1 import(s)
- `src/harness/evidence` - 1 import(s)

### Depended on by

- `scripts/benchmark` - 11 import(s)
- `src/harness/extension` - 5 import(s)
- `src/commands` - 4 import(s)
- `src/harness/external` - 4 import(s)
- `src/harness/tool/builtin` - 3 import(s)
- `src/bus` - 2 import(s)

### Dependency basis

- Production imports only: 37 import(s) from test file(s) (e.g. `src/commands/agents-external-antigravity.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 25
- Cross-module imports: 14
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/commands](src-commands.md)
- [Module scripts/benchmark](scripts-benchmark.md)
- [Module src/harness/tool/builtin](src-harness-tool-builtin.md)

## Changelog

- 0.1.3 - Reference refreshed from the code graph (1675e433).
- 0.1.2 - Reference refreshed from the code graph (4e80355f).
- 0.1.1 - Reference refreshed from the code graph (5886c474).
- 0.1.0 - Generated by `keryx wiki collect` at 2026-08-13T11:45:47.763Z. Prose sections are drafts for the gdwiki enrich workflow.
- 0.1.0 - Prose enriched and accepted for the `src/harness/child` module wiki page.
```
