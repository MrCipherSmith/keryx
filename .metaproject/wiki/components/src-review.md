---
Title: Module src/review
Version: 1.0.5
Type: component
Status: accepted
Summary: "`src/review` groups 6 file(s). Depends on `src/flow`, `src/commands`, `src/lib`. Exposes 18 public symbol(s)."
---

# Module src/review

VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:ecd960023b0f563a279052626cadfac61b2506485bca7bfe90471aa46cc731b6

## Summary

`src/review` groups six files and exposes 18 public symbols. It provides review-related types and functionality, with connections to `src/flow`, `src/commands`, and `src/lib`.

## Overview

`src/review` owns managed review packages: structured artifacts that record a review's scope, reviewer coverage, findings and decisions. A package is stored either as a standalone artifact under `.metaproject/reviews/` or attached to a flow under `.metaproject/flows/<flow>/reviews/`. The module also decides whether a review may stop: the readiness checklist, the reviewer coverage check and the completion gate all live here, and the CLI commands and the flow system call into them.

## How it works

`types.ts` defines the manifest and status vocabulary. `managed.ts` holds the package operations. `createManagedReviewPackage` (`managed.ts:364`) builds a package for the requested mode. `writeManagedReviewPackage` (`managed.ts:384`) is internal to the file and writes the package to disk. `completeManagedReview` (`managed.ts:1103`) closes a package. `findRelatedFlow` picks the flow a package belongs to: the named one, else the first that matches the target, a `closed` flow only when no other matches. `package-location.ts` gives the two roots: `reviewsRoot` (`package-location.ts:18`) and `flowReviewsRoot`, which is the `reviews` folder of one flow.

The other files cover one concern each:

- `scope.ts` decides what a review covers.
- `coverage.ts` checks reviewer coverage. It requires `review-pr-contract` when the package holds `pr-context.md`.
- `readiness.ts` holds the 12-item checklist (`READINESS_ITEMS`, `readiness.ts:36`), and `computeReadiness` (`readiness.ts:498`) evaluates it.
- `parity.ts` (`readReviewParity`, `parity.ts:94`) reports what a round left undone.
- `completion-gate.ts` decides whether a review may stop (`decideReviewGate`, `completion-gate.ts:1292`).

Manifest validation runs when a package is created and again before it is closed.

## Key concepts

- **Managed review package:** The stored review, described by `ManagedReviewManifest`. Its `manifest.json` lists the artifacts that `completeManagedReview` checks.
- **Managed review mode:** `MANAGED_REVIEW_MODES`: `attach-review`, `review-flow` and `ingest`. `ingest` is the mode that loads the project review overlay. `createManagedReviewPackage` branches on the mode.
- **Review target:** `ManagedReviewTarget`, of a kind listed in `REVIEW_TARGET_KINDS`: `pr`, `issue`, `branch`, `path` or `report`.
- **Package status:** `REVIEW_PACKAGE_STATUSES`: `draft`, `reviewed`, `decided`, `learned` and `closed`.
- **Coverage entry:** `ReviewCoverageEntry`, which records a reviewer and its status from `REVIEW_COVERAGE_STATUSES`.
- **Finding:** `REVIEW_FINDING_SEVERITIES` and `REVIEW_FINDING_CONFIDENCES` give a finding its severity and confidence, and `FINDING_CLASSIFICATIONS` gives its disposition.
- **Clean context:** `ReviewCleanContext` describes the context a review runs in.
- **Readiness waiver:** `ReadinessWaiver` records a readiness item that is deliberately waived. Each item resolves to `pass`, `fail` or `waived` (`ReadinessStatus`).

## Main flows

### Create a package

`createManagedReviewPackage` (`managed.ts:364`) builds a package for the requested mode, and validates its manifest. In `ingest` mode it also loads the project review overlay through `projectReviewOverlay` (`managed.ts:688`). The internal `writeManagedReviewPackage` (`managed.ts:384`) then writes the package to disk.

### Gate a review

`computeReadiness` (`readiness.ts:498`) evaluates the 12 items in `READINESS_ITEMS`, and each item is `pass`, `fail` or `waived`. `decideReviewGate` (`completion-gate.ts:1292`) takes that result and decides whether the review may stop.

### Close a review package

`completeManagedReview` (`managed.ts:1103`) takes a package reference, validates the manifest again, and closes the package by setting its status to `closed`.

### Review parity

A review round also records what it left undone. `parity.ts` projects three kinds of leftover from a package: mutation candidates no pass ran (`Not run: N candidates (cap C)` after `review mutate --cap`), severities held in place because only a presentation-kind mutant survived (`severity_audit.held`), and parent follow-ups, which the ledger turns into obligations `<reviewer>:fu<n>` closed only by a disposition. `review status`, `review report-parity`, the `/review parity` shell view and the sidebar read the same projection, and `completeManagedReview` warns when `report.md` names none of a kind. `coverage.ts` requires the `review-pr-contract` reviewer when `pr-context.md` is in the package; a package whose `dispatch.roles` stamp (written by `buildLedger`) lacks the role is grandfathered with the warning `review-pr-contract not run (package predates the role)`. `scope.ts` keeps a comment-only block as `kept:comment-rule` when the repository has a comment rule.

---

<!-- keryx:reference:begin v=1 hash=b36230d7098935373b4dfaa7897752a1b3184319838efc300a3219e5db4b92e3 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `MANAGED_REVIEW_MODES`
- `ManagedReviewMode`
- `REVIEW_TARGET_KINDS`
- `ReviewTargetKind`
- `REVIEW_PACKAGE_STATUSES`
- `ReviewPackageStatus`
- `REVIEW_COVERAGE_STATUSES`
- `ReviewCoverageStatus`
- `FINDING_CLASSIFICATIONS`
- `FindingClassification`
- `ManagedReviewTarget`
- `ManagedReviewFlowRef`
- `ReviewCoverageEntry`
- `ReadinessWaiver`
- `ManagedReviewManifest`
- `ReviewCleanContext`
- `REVIEW_FINDING_SEVERITIES`
- `ReviewFindingSeverity`
- `REVIEW_FINDING_CONFIDENCES`
- `ReviewFindingConfidence`

### Key files

- `src/review/types.ts` - imported by 45, imports 7
- `src/review/managed.ts` - imported by 26, imports 24
- `src/review/scope.ts` - imported by 40, imports 0
- `src/review/layers.ts` - imported by 18, imports 12
- `src/review/coverage.ts` - imported by 20, imports 5
- `src/review/readiness.ts` - imported by 11, imports 13

### Depends on

- `src/lib` - 45 import(s)
- `src/flow` - 17 import(s)
- `src/gdskills` - 12 import(s)
- `src/security` - 11 import(s)
- `src/gdgraph` - 7 import(s)
- `src/wiki` - 6 import(s)

### Depended on by

- `src/commands` - 137 import(s)
- `src/tui` - 49 import(s)
- `src/review/bot` - 9 import(s)
- `src/flow` - 7 import(s)
- `src/learning` - 5 import(s)
- `src/harness/tool/builtin` - 4 import(s)

### Dependency basis

- Production imports only: 140 import(s) from test file(s) (e.g. `src/commands/agent-fewer-prompts.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 215
- Cross-module imports: 115
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived and regenerated by `keryx wiki collect --force`. Only existing pages are linked.

- [Wiki Index](../index.md)
- [Module src/flow](src-flow.md)
- [Module src/commands](src-commands.md)
- [Module src/lib](src-lib.md)

## Changelog

- 1.0.4 - Reference refreshed from the code graph (1675e433).
- 1.0.3 - Prose: review parity (leftovers of a round, `review-pr-contract`, comment-rule scope, grandfathering of in-flight packages).
- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- 1.0.1 - Reference refreshed from the code graph (5886c474); summary updated to reflect 6 files and 18 public symbols; key files table expanded with all 6 files; Public API section reorganized into Constants and Types groups.
- 1.0.0 - Prose sections enriched by gdwiki enrich workflow. Overview, How it works, Key concepts, and Main flows filled from code reading of `src/review/types.ts` and `src/review/managed.ts`.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
