---
Title: Module src/harness/resume
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/resume` groups 7 file(s). Depends on `src/harness/session`, `src/contracts`, `src/harness`. Exposes 5 public symbol(s)."
---

# Module src/harness/resume

## Summary

`src/harness/resume` is the resumable-session layer of `src/harness`. It defines the `SessionStore` boundary that a resume reads a persisted session from, a resume path that decides whether recorded work can continue or must start a new attempt, a bounded retry wrapper over `runOffline`, and a pure crash-recovery classifier. An offline `InMemorySessionStore` backs it today.

**Key facts:**
- 7 files, 25 cross-module imports
- Depends on: [src/harness/session](src-harness-session.md), [src/contracts](src-contracts.md), [src/harness](src-harness.md)
- Exposes 5 public symbols

## Overview

This module owns how a harness session survives interruption. `resumeSessionFrom` reads a persisted session back through the `SessionStore` boundary and decides, from the worktree and toolchain fingerprints, whether recorded work continues or starts a new attempt. `runWithResume` retries retryable provider errors up to a caller-set attempt count, and `recoverFrom` classifies recovery from a crash, a torn write or a cancellation without acting on it. Time and ids are injected, and storage sits behind an interface, so a durable store can replace the in-memory one.

## Key concepts

- **SessionSnapshot** — what a store returns for a session: the append-only `manifest` and `entries`, plus an optional `checkpoint`.
- **Checkpoint** — a derived recovery view with `atEntryId`, `stateHash` and `evidenceLedgerCursor`. It never replaces history or evidence, and `resumeSessionFrom` does not read it.
- **SessionStore** — the durable boundary with `read`, `append` (idempotent by `entryId`) and `writeCheckpoint`. Implementations must not change a persisted entry.
- **InMemorySessionStore** — a `Map` seeded at construction, with no filesystem, clock or network.
- **Fingerprints** — `worktree` and `toolchain`, compared by `fingerprintsMatch`. Any drift marks the recorded work as stale.
- **ResumeReason and ResumeResult** — the reason is `continue`, `stale-fingerprint` or `new-work`. A stale resume starts an attempt one above the base attempt.
- **RecoveryDecision** — the typed, inert output of `recoverFrom`. The caller carries it out.
- **Typed errors** — `UnknownSessionError` (in `store.ts`) is thrown by `append` and `writeCheckpoint` for an unknown session id. `ResumeSessionNotFoundError` (in `resume.ts`) is thrown by `resumeSessionFrom` when the store has no snapshot.

## How it works

### Contracts

`store.ts` defines `SessionStore`, `SessionSnapshot`, `Checkpoint` (which mirrors `checkpoint.schema.json`), `UnknownSessionError` and `InMemorySessionStore`. `resume.ts` defines `ResumeInput`, `ResumeResult`, `ResumeReason` and `ResumeSessionNotFoundError`. `fingerprint.ts` defines `Fingerprints` and `fingerprintsMatch`. The snapshot's `entries` are the source of truth, and the checkpoint is an optional side view.

### Persistence

`InMemorySessionStore` keeps snapshots in a `Map` keyed by session id. `append` skips an entry whose `entryId` is already stored; otherwise it advances the manifest's `appendCursor` and `currentLeafEntryId`. `read` returns the live snapshot object, so callers must treat it as read-only.

### Resume

`resumeSessionFrom` reads the snapshot, rebuilds the session with `resumeSession` from `src/harness/session`, derives the base attempt, and compares fingerprints. It never appends, so prior entries and any pending approval are left as they were.

### Retry

`runWithResume` in `resume.ts` calls `runOffline` from `src/harness/run` once per attempt, up to `max(1, maxAttempts)`. It does not change `runOffline`. Events from every attempt are kept, so a failed `provider_error` stays in the trail.

### Recovery

`recovery.ts` holds `recoverFrom`, which maps an injected `Failpoint` to a `RecoveryDecision` and performs no action. The only input it reads beyond its arguments is the frozen `session-entry.schema.json`, which `lastIntactEntryId` uses to find the last entry that still validates.

## Main flows

### 1. Durable resume

1. `resumeSessionFrom` calls `store.read`. A missing snapshot throws `ResumeSessionNotFoundError`.
2. It rebuilds the session with `resumeSession` and sets the base attempt to the number of distinct `causal.attemptId` values on the entries, with a minimum of 1.
3. With no entries the result is `new-work`. With matching fingerprints it is `continue` at the base attempt. Otherwise it is `stale-fingerprint`, with `attempt` one higher and `startedNewAttempt` set to true.

### 2. Bounded transient retry

1. `runWithResume` runs one `runOffline` attempt and inspects its status and events.
2. It stops when the status is `completed`, or when no event is a `provider_error` with `retryable: true`.
3. Otherwise it starts another attempt while the count is below `max(1, maxAttempts)`. The result carries the events of all attempts, the attempt count, and the last attempt's output.

### 3. Crash and torn-write classification

1. `recoverFrom` receives a snapshot, a `Failpoint` and, for `crash-post-effect`, an optional `ExecutionReceipt`. It returns a decision and performs no action.
2. `crash-pre-effect` gives `safe-reexecute`. `crash-post-effect` gives `reconciled` only when the receipt's `outcome` is `effect-confirmed`. Any other outcome, or no receipt, gives `blocked-unknown-outcome` with a reason.
3. `torn-write` gives `recovered-torn-write` at the last entry that validates. `cancellation` gives `cancelled-resumable`, and `isolated-replay-reexecute` gives `replay-deferred`.

## Public API

| Symbol | Type | Location |
|--------|------|----------|
| `Checkpoint` | interface | `resume.ts` |
| `SessionSnapshot` | interface | `resume.ts` |
| `SessionStore` | interface | `store.ts` |
| `UnknownSessionError` | class | `recovery.ts` |
| `InMemorySessionStore` | class | `store.ts` |

## Key Files

| File | Imports | Purpose |
|------|---------|---------|
| `store.ts` | 11 / 1 | Session store interface and in-memory implementation |
| `recovery.ts` | 5 / 2 | Recovery logic and error types |
| `resume.ts` | 1 / 8 | Core interfaces (`SessionSnapshot`, `Checkpoint`) |
| `resume.test.ts` | 0 / 14 | Tests for core resume behavior |
| `recovery.test.ts` | 0 / 5 | Tests for recovery logic |
| `recovery.hardening.test.ts` | 0 / 5 | Hardening tests for recovery edge cases |

## Dependencies

### Module depends on

- [src/harness/session](src-harness-session.md) — 9 imports
- [src/contracts](src-contracts.md) — 4 imports
- [src/harness](src-harness.md) — 4 imports
- [src/harness/provider](src-harness-provider.md) — 3 imports
- [src/harness/run](src-harness-run.md) — 2 imports
- [src/harness/tool](src-harness-tool.md) — 2 imports

### Depended on by

- [src/harness/branch](src-harness-branch.md) — 4 imports
- [src/harness/mutation](src-harness-mutation.md) — 3 imports
- [src/harness](src-harness.md) — 1 import
- [src/harness/process](src-harness-process.md) — 1 import

## Related

- [Wiki Index](../index.md)
- [Module src/harness](src-harness.md)
- [Module src/harness/session](src-harness-session.md)
- [Module src/contracts](src-contracts.md)

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `Checkpoint`
- `SessionSnapshot`
- `SessionStore`
- `UnknownSessionError`
- `InMemorySessionStore`

### Key files

- `src/harness/resume/resume.test.ts` - imported by 0, imports 14
- `src/harness/resume/store.ts` - imported by 11, imports 1
- `src/harness/resume/resume.ts` - imported by 1, imports 8
- `src/harness/resume/recovery.ts` - imported by 5, imports 2
- `src/harness/resume/recovery.hardening.test.ts` - imported by 0, imports 5
- `src/harness/resume/recovery.test.ts` - imported by 0, imports 5

### Depends on

- `src/harness/session` - 3 import(s)
- `src/harness` - 2 import(s)
- `src/contracts` - 1 import(s)
- `src/harness/provider` - 1 import(s)
- `src/harness/run` - 1 import(s)

### Depended on by

- `src/harness/branch` - 2 import(s)
- `src/harness/mutation` - 1 import(s)
- `src/harness/process` - 1 import(s)

### Dependency basis

- Production imports only: 22 import(s) from test file(s) (e.g. `src/harness/branch/branch.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 7
- Cross-module imports: 8

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/session](src-harness-session.md)
- [Module src/harness](src-harness.md)
- [Module src/contracts](src-contracts.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/harness/run](src-harness-run.md)
- [Module src/harness/branch](src-harness-branch.md)
- [Module src/harness/mutation](src-harness-mutation.md)
- [Module src/harness/process](src-harness-process.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- **0.1.0** — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z
