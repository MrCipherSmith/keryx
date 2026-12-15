---
Title: Module src/harness/session
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/session` groups 3 file(s). Depends on `src/contracts`. Exposes 13 public symbol(s)."
---
# Module src/harness/session

## Summary

`src/harness/session` is the append-only session core of the harness. It defines the entry, manifest and seed contracts in `types.ts`, implements the in-memory `AppendOnlySession` store in `session.ts`, and provides `resumeSession` and `migrateSession` for reloading and upgrading persisted sessions. It depends on `src/contracts` and exposes 13 public symbols.

## Overview

`src/harness/session` owns the append-only record of a harness session: the ordered `SessionEntry` values and the `SessionManifest` that points at the current head. Callers write through one deterministic in-memory store, `AppendOnlySession`, instead of handling entry ids, sequencing and resume themselves. `types.ts` defines the shapes, and `session.ts` implements the store with `resumeSession` and `migrateSession`.

## How it works

`types.ts` holds types only. `SessionEntryPayload` is a union discriminated on `type`, `SessionEntryCausal` carries `runId`, `sessionId` and `correlationId` plus optional `parentEventId`, `attemptId` and `branchId`, and `SessionManifest` is the head record. `session.ts` re-exports these types and adds `SessionDeps` and `AppendOptions`.

`AppendOnlySession` takes a `SessionSeed`, a `SessionDeps` (injected `clock()` and `idSeq()`) and an optional `{ entries, currentLeafEntryId }` for resume. It keeps entries in an array and in a `Map` keyed by `contentKey()`, which is the sha256 of `canonicalStringify({ entry, parentEventId })`. That key is also the entry's `entryId`, so `append()` returns the existing entry when the same payload is appended under the same parent. Stored entries are deep-frozen; payloads are cloned with `structuredClone` on append and on resume. `manifest()` and `currentLeaf()` are computed from the entries each time, not cached.

## Key concepts

- **AppendOnlySession** — the store class, with `append()`, `manifest()`, `entries()` and `currentLeaf()`.
- **SessionEntry** — an immutable record with `schemaVersion`, `entryId`, `sequence`, `timestamp`, `causal` and `entry`.
- **SessionEntryPayload** — a union on `type`. Message entries (`user_message`, `assistant_message`) carry `text`. Model entries (`model_request`, `model_response`, `model_error`) carry `modelAttemptId` and an `artifactRef`. Tool and approval entries (`tool_call`, `tool_result`, `policy_decision`, `approval_request`, `approval_result`) carry `toolCallId`. Lifecycle entries (`checkpoint`, `compaction`, `branch_metadata`, `evidence_link`, `run_pause`, `run_resume`, `run_end`, `hook_invocation`) carry an `artifactRef`.
- **SessionEntryCausal** — `runId`, `sessionId`, `correlationId`, and optional `parentEventId`, `attemptId` and `branchId`. The parent link is `parentEventId`.
- **SessionManifest** — the head record: `appendCursor`, `currentLeafEntryId`, `policyFingerprint`, `contextManifestHash` and the other required fields, plus optional `parentSessionId`, `branchIds` and `evidenceLedgerId`.
- **SessionSeed** — the immutable constructor input (`sessionId`, `runId`, `createdAt`, `policyFingerprint`, `contextManifestHash`, optional `parentSessionId`).
- **SessionDeps** — the injected `clock` and `idSeq` functions.
- **AppendOptions** — per-append hints: `parentEntryId`, `correlationId`, `attemptId`, `branchId` and `evidenceId`. `evidenceId` is the caller's own bookkeeping and is not written to the stored entry.
- **ArtifactRef** — `artifactId`, `kind`, optional `path`, and `hash`.
- **Provenance** — `provenanceId`, `trustLevel` (`trusted`, `untrusted`, `derived` or `unknown`), `sourceKind`, optional `sourceHash` and `taintIds`. Only message payloads can carry it.
- **SchemaMigrationError** — thrown by `migrateSession()` when the prior `schemaVersion` is not a finite number or is greater than `SCHEMA_VERSION` (1).

## Main flows

### Session start and append

A new `AppendOnlySession(seed, deps)` is empty: `manifest()` reports `appendCursor: 0` and `currentLeafEntryId: ""`. `append(payload, opts)` computes `contentKey` from the payload and `opts.parentEntryId`. If that key is already stored, the existing entry is returned with no new sequence number. Otherwise the entry gets a `causal` built from the seed plus `opts.correlationId` (or `deps.idSeq()`), a `sequence` equal to the current entry count, and `deps.clock()` as its `timestamp`. It is then frozen, appended, and becomes the current leaf.

### Resume

`resumeSession(persisted, deps)` builds a `SessionSeed` from `persisted.manifest` and passes the entries and `currentLeafEntryId` to the constructor. The constructor clones and freezes each entry and rebuilds the content-key index, so an `append()` that repeats persisted content resolves to the stored entry.

### Migration

`migrateSession(prior)` throws `SchemaMigrationError` when `prior.manifest.schemaVersion` is not a finite number or is newer than `SCHEMA_VERSION`. Otherwise it fills missing ids and timestamps with deterministic defaults (`asId()`, `asTimestamp()`), maps each raw entry to a schema-1 `SessionEntry` with `correlationId` set to `corr-<entryId>`, and derives `policyFingerprint` and `contextManifestHash` as sha256 hashes of the session and run ids. The input objects are read but not mutated.

## Public API

| Symbol | Type |
|--------|------|
| `ArtifactRef` | interface |
| `Provenance` | interface |
| `SessionEntryPayload` | type |
| `SessionEntryCausal` | interface |
| `SessionEntry` | interface |
| `SessionManifest` | interface |
| `SessionSeed` | interface |
| `SessionDeps` | interface |
| `AppendOptions` | interface |
| `AppendOnlySession` | class |
| `resumeSession` | function |
| `SchemaMigrationError` | class |
| `migrateSession` | function |

## Dependencies

**Depends on:**

- `src/contracts`

**Depended on by:**

- `src/harness/child` (9 imports)
- `src/harness/resume` (9 imports)
- `src/harness/branch` (6 imports)
- `src/harness/extension` (3 imports)
- `src/harness` (3 imports)
- `src/harness/mutation` (2 imports)

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/harness/resume](src-harness-resume.md)
- [Module src/harness/branch](src-harness-branch.md)
- [Module src/harness/extension](src-harness-extension.md)
- [Module src/harness/run](src-harness-run.md)
- [Module src/commands](src-commands.md)

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `ArtifactRef`
- `Provenance`
- `SessionEntryPayload`
- `SessionEntryCausal`
- `SessionEntry`
- `SessionManifest`
- `SessionSeed`
- `SessionDeps`
- `AppendOptions`
- `AppendOnlySession`
- `resumeSession`
- `SchemaMigrationError`
- `migrateSession`

### Key files

- `src/harness/session/types.ts` - imported by 26, imports 0
- `src/harness/session/session.ts` - imported by 14, imports 1
- `src/harness/session/session.test.ts` - imported by 0, imports 2

### Depended on by

- `src/harness/child` - 4 import(s)
- `src/harness/resume` - 3 import(s)
- `src/harness/branch` - 2 import(s)
- `src/harness/extension` - 2 import(s)
- `src/harness/run` - 2 import(s)
- `src/commands` - 1 import(s)

### Dependency basis

- Production imports only: 23 import(s) from test file(s) (e.g. `src/harness/branch/branch.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 3
- Cross-module imports: 0

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- 0.1.0 — Initial release. Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z.
