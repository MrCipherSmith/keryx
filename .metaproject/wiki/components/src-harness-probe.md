# Module src/harness/probe

Version: 0.1.0
Type: component
Status: draft

## Summary

`src/harness/probe` groups 6 file(s). Depends on `src/learning`, `src/lib`, `src/harness/provider`. Exposes 17 public symbol(s).

## Overview

`src/harness/probe` runs the "probe" A/B comparison that the learning system uses to validate a learned pattern: it executes the same task on a `base` arm (plain baseline instructions) and a `probe` arm (baseline plus the pattern under test), each in an isolated git worktree pinned to a fixed commit, and scores the outcome. It owns the execution-policy layer (budgeting, redaction, transcript persistence) and the two backends that fulfil it: a real git-worktree isolation backend and a real model-provider turn backend.

## How it works

`runner.ts` holds the orchestration core: `executeProbe` drives a `ProbeSession`'s checkpoint (reconcile, prepare, iterate arms/seeds, publish a score via `scoreProbe`), and `executeSeed` reserves budget on the session, calls the backend's `turn`, judges the answer with `answeredCorrectly`, redacts the transcript with `redactTranscript`, and writes it with `writeContained`. Both functions depend only on the `ProbeRunnerPort` interface (`reconcile`, `prepare`, `turn`, `cleanup`), never on a concrete backend, and the port's comment says side effects stay outside the durable execution policy and implementations must be read-only.

`git-port.ts` implements `ProbeRunnerPort` for real git worktrees: `createProbeGitPort` validates the probe id and commit hash, resolves a worktree directory per arm under `options.worktreesDir`, and writes an `owner.json` marker so `cleanup`/`reconcile` can tell an owned probe directory from a stray one before deleting anything. `prepare` creates the `base` and `probe` worktrees at the pinned commit, binds each to the shared Metaproject via `bindWorktreeMetaproject` (excluding `memory`), and strips the task's gold artifacts out of both checkouts so the agent cannot read the answer.

`native-turn.ts` implements the `turn` side against a real model: `nativeProbeTurn` wraps the provider in `boundedProbeProvider` (a `ProviderPort` decorator that caps request count, serialized request size, and output tokens) and runs `runAgentTurn` with read-only tools (`builtinReadOnlyTools`), a timeout (`PROBE_TURN_TIMEOUT_MS`), and an `AbortController`, rejecting with `ProbeTurnFailedError` unless the turn ends in a terminal, tool-free assistant message. `runNativeProbe` is the composition root: it builds a `createProbeGitPort` wired to `nativeProbeTurn`, computes the per-turn budget reservation from `probePrices`/`probeReservationUsd`, and calls `executeProbe` with `PROBE_BASELINE`, wiring `SIGINT`/`SIGTERM` to the same `AbortController`.

## Key concepts

- `ProbeArm` - `"base"` or `"probe"`, the two sides of the comparison.
- `ProbeRunnerPort` - the backend contract (`reconcile`, `prepare`, `turn`, `cleanup`) that `executeProbe` drives without knowing the implementation.
- `ProbeTurnInput` / `ProbeTurnResult` - the request/response shape for one model turn.
- `PROBE_BASELINE` / `probeInstructions` - the baseline system instruction and the function that appends a `<learned-pattern>` block for the `probe` arm only.
- `probePrices` / `ProbePrices` / `probeReservationUsd` - looks up per-token prices via `loadModelProfiles`/`profileKey` and turns them into a per-turn USD reservation bound by `REQUEST_LIMIT`, `INPUT_BYTES`, and `OUTPUT_TOKENS`.
- `boundedProbeProvider` / `ProbeTurnLimitError` - a `ProviderPort` wrapper that throws once a turn exceeds its reserved request/byte/token bounds.
- `PROBE_TURN_TIMEOUT_MS` / `ProbeTurnFailedError` - the turn deadline and the error raised when a turn aborts, times out, or does not end in a clean terminal answer.
- `ProbeIsolationError` - raised by `git-port.ts` on an invalid probe id/commit, an unsafe gold-artifact path, or an unowned/unregistered worktree directory.
- owner marker (`owner.json`) - written under the probe's worktree parent directory so `checkOwner` can prove which probe process may reconcile or delete that directory.
- `NOT_IN_AN_ARM` - Metaproject components (currently `memory`) excluded when binding a worktree, so neither arm inherits the pattern under test through shared memory.

## Main flows

1. **Running a probe end to end**: `runNativeProbe` (`native-turn.ts`) builds a `ProbeGitPort` via `createProbeGitPort` (`git-port.ts`) bound to `nativeProbeTurn`, derives the reservation from `probeReservationUsd(probePrices(provider, model))`, and calls `executeProbe` (`runner.ts`) with `PROBE_BASELINE` and an `AbortController` tied to `SIGINT`/`SIGTERM`.
2. **Preparing isolated worktrees**: inside `executeProbe`, `port.prepare(task)` calls into `git-port.ts`'s `prepare`, which checks `HEAD` against the pinned commit, verifies the task's gold artifacts exist at that commit, runs `git worktree add --detach` for each arm, calls `bindWorktreeMetaproject`, and removes the gold artifacts from both checkouts before returning `{ roots, goldClean, environmentMatches }`.
3. **One seed, one turn**: `executeProbe`'s per-arm/per-seed loop calls `executeSeed` (`runner.ts`), which reserves budget via `s.reserve`, calls `port.turn(input)` (`nativeProbeTurn` in `native-turn.ts`, itself guarded by `boundedProbeProvider` and `PROBE_TURN_TIMEOUT_MS`), judges the answer with `answeredCorrectly`, redacts the transcript with `redactTranscript`, persists it with `writeContained`, and records the outcome with `s.complete`; `executeProbe`'s `finally` then calls `port.cleanup()`, which removes the owned git worktrees and the probe's worktree directory.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `PROBE_BASELINE`
- `ProbePrices` (interface)
- `probeReservationUsd` (function)
- `probePrices` (function)
- `ProbeTurnLimitError` (class)
- `boundedProbeProvider` (function)
- `PROBE_TURN_TIMEOUT_MS`
- `ProbeTurnFailedError` (class)
- `NativeProbeTurnOptions` (interface)
- `nativeProbeTurn` (function)
- `runNativeProbe` (function)
- `ProbeArm`
- `ProbeTurnInput` (interface)
- `ProbeTurnResult` (interface)
- `ProbeRunnerPort` (interface)
- `probeInstructions` (function)
- `executeProbe` (function)

### Key files

- `src/harness/probe/native-turn.ts` - imported by 2, imports 9
- `src/harness/probe/runner.ts` - imported by 4, imports 5
- `src/harness/probe/git-port.ts` - imported by 2, imports 5
- `src/harness/probe/runner.test.ts` - imported by 0, imports 6
- `src/harness/probe/native-turn.test.ts` - imported by 0, imports 3
- `src/harness/probe/git-port.test.ts` - imported by 0, imports 1

### Depends on

- `src/learning` - 6 import(s)
- `src/lib` - 3 import(s)
- `src/harness/provider` - 2 import(s)
- `src/worktree` - 1 import(s)
- `src/commands` - 1 import(s)
- `src/harness/routing` - 1 import(s)

### Depended on by

- `src/commands` - 1 import(s)

### Dependency basis

- Production imports only: 6 import(s) from test file(s) (e.g. `src/harness/probe/native-turn.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 6
- Cross-module imports: 16

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/learning](src-learning.md)
- [Module src/lib](src-lib.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/worktree](src-worktree.md)
- [Module src/commands](src-commands.md)
- [Module src/harness/routing](src-harness-routing.md)

## Changelog

- 0.1.0 - Generated by `keryx wiki collect` at 2026-12-14T15:50:25.782Z. Prose sections are drafts for the gdwiki enrich workflow.
