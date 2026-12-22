---
Title: Module src/harness/branch
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/branch` implements append-only session branching (`forkBranch`, with `mergeBranches` as a v1 rejection) and typed, non-authoritative context compaction (`compact`, `assertEvidencePreserved`, `rebuildBoundedContext`). Both are pure with respect to their input snapshot and depend on the resume and session modules."
---

# Module src/harness/branch

## Overview

`src/harness/branch` records append-only session-tree branches and context compaction for a harness session. `forkBranch` in `branch.ts` starts a branch at an existing entry, and `compact` in `compaction.ts` records a compacted range as a derived summary. Neither removes or rewrites source entries. Both return typed records plus a marker `SessionEntry` for the caller to persist, and neither writes anything itself.

## How it works

`branch.ts` and `compaction.ts` follow the same pattern.

- `forkBranch` and `compact` take a `deps` object with `clock` and `idSeq`, the only sources of time and ids, so output is deterministic for a given clock and id source. Each returns a deep-frozen record and a marker `SessionEntry`. Ids and hashes are content addresses computed with `node:crypto` over a key-sorted `canonicalStringify`.
- Branching: `forkBranch` calls `collectAncestorIds`, which walks `causal.parentEventId` back to the root. The walk includes the fork entry and stops on a repeated id. The branch's `leafEntryId` is the appended `branch_metadata` marker, and `currentLeaf` reads it back. A branch id is generated from `deps.idSeq` when the caller does not pass one.
- Compaction: `compact` hashes the summary text, derives a `compactionId`, and creates a `compaction` marker parented on the last source entry. `CompactionEntry.derivedEntryId` points at that marker. The caller enforces the evidence guarantee with `assertEvidencePreserved`, which throws `EvidenceDeletionError` if any entry from before the compaction is missing afterwards. `rebuildBoundedContext` returns the deduplicated `references` and carries `summaryHash` through.
- Merge is not implemented. `mergeBranches` always returns `{ kind: "rejected", reason }` and changes neither branch.

## Key concepts

- **BranchMetadata**: the immutable branch record (`branchId`, `sessionId`, `forkEntryId`, `leafEntryId`, `immutableAncestorIds`, `createdAt`). `immutableAncestorIds` always includes `forkEntryId`, so it is never empty.
- **Fork entry and leaf entry**: the fork entry is the immutable parent the branch grows from. The leaf is the newly appended `branch_metadata` marker that becomes the tip.
- **CompactionEntry**: the provenance record for one compaction (`compactionId`, `sourceEntryIds`, `derivedEntryId`, `summaryHash`, `evidenceLedgerCursor`, `createdAt`).
- **Derived, non-authoritative summary**: the compaction record keeps only the sha256 of the summary text, and the source entries stay in place.
- **SessionSnapshot and SessionEntry**: the shared inputs, typed in `resume/store` and `session/types`. `ArtifactRef.kind` distinguishes `branch_metadata` from `compaction`.
- **Deps seam** (`BranchDeps`, `CompactionDeps`): the only place where time and ids enter, which keeps the functions testable.

## Main flows

1. **Forking a branch.** The caller passes `snapshot`, `sessionId` and `forkEntryId` to `forkBranch`. The function collects ancestors, hashes the stable fork identity into an artifact ref, and content-addresses the marker `entryId` over its payload and parent. It returns a frozen `branch` and `entry`, and the caller persists `entry`. Later, `currentLeaf(branch)` gives the tip to continue from.
2. **Compacting a range, then checking it.** `compact` receives `sourceEntryIds`, `summary` and `evidenceLedgerCursor`, and returns a `compaction` record and its marker `entry`. The caller persists the entry and then runs `assertEvidencePreserved(before, afterEntries)`, which must not throw. `rebuildBoundedContext` then yields `references`, built from the source range plus the `artifactId` of every `evidence_link` entry, together with `summaryHash`.
3. **Requesting a merge.** A call to `mergeBranches` returns a typed rejection with a human-readable reason. The reason directs the caller to re-fork from a shared immutable ancestor instead.

## Dependencies

The module integrates with the broader harness system through:

- `src/harness/session` — session state management
- `src/harness/resume` — resumable execution support
- `src/contracts` — shared type and behavioral contracts

## Consumer

`src/harness` imports from this module, using it as the primary interface for branch-related capabilities within the harness system.

## Key files

| File | Purpose |
|------|---------|
| `branch.ts` | Primary branch behavior implementation |
| `compaction.ts` | Supporting compaction logic |
| `branch.test.ts` | Unit tests for branch behavior |
| `compaction.test.ts` | Unit tests for compaction logic |

## Design notes

- **Narrow scope**: The module is intentionally focused on branch-related concerns, with compaction separated as its own distinct responsibility.
- **Testable units**: Branch and compaction behaviors are independently tested.
- **Layered integration**: The module is not a standalone entry point; it is a supporting component consumed by `src/harness`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Key files

- `src/harness/branch/branch.test.ts` - imported by 0, imports 5
- `src/harness/branch/compaction.test.ts` - imported by 0, imports 5
- `src/harness/branch/compaction.ts` - imported by 2, imports 2
- `src/harness/branch/branch.ts` - imported by 1, imports 2

### Depends on

- `src/harness/resume` - 2 import(s)
- `src/harness/session` - 2 import(s)

### Dependency basis

- Production imports only: 9 import(s) from test file(s) (e.g. `src/harness/branch/branch.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 4
- Cross-module imports: 4

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/resume](src-harness-resume.md)
- [Module src/harness/session](src-harness-session.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z.
