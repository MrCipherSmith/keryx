---
Title: Module src/harness/evidence
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/evidence` defines the evidence record shapes the harness links its actions to, and the pure redaction gate that keeps protected content out of persisted evidence."
---
# Module src/harness/evidence

## Summary

`src/harness/evidence` owns the evidence vocabulary for the harness: the `EvidenceRecord` shape that ties a harness action to a hash-addressed artifact, and `redactForPersistence`, a pure gate that masks protected content before anything is persisted. The types in `types.ts` mirror the frozen `evidence-record.schema.json`; the only runtime code is the redaction helper in `redaction.ts`.

## Overview

This module owns the shape of harness evidence and the rule that keeps protected content out of stored evidence. Evidence lets a harness action point at a hash-addressed artifact instead of an unverifiable free-text claim. `types.ts` holds the record types, which mirror the frozen `evidence-record.schema.json`. `redaction.ts` holds the only runtime code, `redactForPersistence`, which decides what may be written to storage.

## How it works

The two files do not depend on each other at runtime. `types.ts` is declarations only. A record is assembled from four parts:

- `EvidenceCausalIds` links the record to a run, with required `runId`, `sessionId` and `correlationId`, and optional `parentEventId`, `attemptId` and `branchId`.
- `EvidenceArtifactRef` names the artifact by `artifactId`, `kind`, an optional `path` and a sha-256 `hash`.
- `EvidenceProvenance` records a `trustLevel` (`trusted`, `untrusted`, `derived` or `unknown`) and a `sourceKind`, with optional `sourceHash` and `taintIds`.
- `kind` classifies the record with the closed `EvidenceKind` union.

`redactForPersistence(content, deps)` is a pure function of its inputs. It calls the injected `deps.scan` exactly once, which returns a `ScanResult`, and branches in a fixed order. A `scanFailed` result is terminal: it returns `{ blocked: true, reason }` and nothing else. A flagged result replaces the preview with `[redacted:<category>] N chars withheld` and sets provenance `redaction: "full"`. A clean result keeps the preview verbatim, with category `"none"` and `redaction: "none"`. Every non-blocked result also carries the sha-256 `hash` of the raw content.

## Key concepts

### Evidence identity

- **`EvidenceRecord`** — The immutable unit of evidence: `schemaVersion` (always 1), `evidenceId`, `causal`, `kind`, `artifact`, `provenance`, and an RFC3339 `recordedAt`.
- **`EvidenceKind`** — A closed union: `context`, `tool-result`, `receipt`, `test`, `health`, `security`, `review`, `completion-gate` and `custom`.
- **`EvidenceCausalIds`** — The linkage back to a run, with `runId`, `sessionId` and `correlationId` required.

### Provenance and artifacts

- **`EvidenceProvenance`** — Trust and source metadata for a record, identified by `provenanceId`.
- **`EvidenceArtifactRef`** — The hash-addressed reference to the artifact the record describes.

### Scanning and redaction

- **`ScanResult`** — What the injected scanner returns: `hasSecret`, an optional `category`, and `scanFailed`. The scanner reports categories only, not spans.
- **`RedactionDeps`** — Holds only `scan: (content: string) => ScanResult`.
- **`RedactionResult`** — A union discriminated on `blocked`. The non-blocked branch carries `preview`, `hash`, `category` and `provenance`; the blocked branch carries only `reason`.
- **`RedactionProvenance`** — Non-sensitive metadata about the redaction: `source: "harness-redaction"`, `category`, and `redaction: "full" | "none"`.

## Main flows

### Redacting content before persistence

1. The caller supplies a `scan` function in `RedactionDeps`. The module does not choose a scanner.
2. `redactForPersistence(content, deps)` calls `deps.scan(content)` once.
3. If the scan reports `scanFailed`, the result is `{ blocked: true, reason }`, and the reason says persistence is blocked.
4. Otherwise the preview is masked when `hasSecret` is true and kept verbatim when it is not. The hash and provenance are attached in both cases.

### Building a validated evidence record

This module does not construct `EvidenceRecord` values or run a schema validator. A caller that builds a record takes the `hash` from a non-blocked redaction result and fills in `causal`, `kind` and `provenance` itself.

## Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `EvidenceCausalIds` | interface | Identifiers for evidence causal relationships |
| `EvidenceArtifactRef` | interface | Reference to a related artifact |
| `EvidenceProvenance` | interface | Origin metadata for evidence |
| `EvidenceKind` | type | Evidence classification |
| `EvidenceRecord` | interface | Main evidence record shape |
| `ScanResult` | interface | Result of evidence scanning |
| `RedactionDeps` | interface | Dependencies for redaction |
| `RedactionResult` | type | Output of redaction operation |
| `RedactionProvenance` | interface | Metadata about applied redaction |
| `redactForPersistence` | function | Prepares evidence for safe storage |

## Dependents

This module is consumed by:

- `src/harness/child` — 2 imports
- `src/harness/extension` — 2 imports
- `src/security` — 2 imports
- `src/harness/flow` — 1 import
- `src/harness/process` — 1 import
- `src/harness/run` — 1 import

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/contracts](src-contracts.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/harness/extension](src-harness-extension.md)
- [Module src/security](src-security.md)
- [Module src/harness/flow](src-harness-flow.md)
- [Module src/harness/process](src-harness-process.md)
- [Module src/harness/run](src-harness-run.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 — Initial documentation generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z.
