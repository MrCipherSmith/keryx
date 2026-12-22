---
Title: Module src/harness/context
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/context` groups 2 file(s). Depends on `src/contracts`. Exposes 12 public symbol(s)."
---

# Module src/harness/context

## Summary

`src/harness/context` owns the Release 0 trusted-context manifest: a bounded, deterministic record of which context sources were loaded for a run, how each one is fingerprinted, and whether it may be trusted as policy. Its single builder, `buildContextManifest`, turns caller-supplied source descriptions into a `ContextManifest` object that can be inspected and validated.

## Overview

`src/harness/context` owns the trusted-context manifest. A manifest records which context sources a run loaded, how each one is fingerprinted, and whether it may act as policy. The module is one file, `manifest.ts`, and it does no I/O: callers pass source descriptions in and get a `ContextManifest` back.

## How it works

`buildContextManifest` runs a fixed pipeline in `manifest.ts`:

1. **Normalize.** `normalizeSource` coerces each entry of the opaque `sources` array into a `ContextSourceInput`. Malformed fields fall back to safe values: `kind` becomes `"unknown"`, and `available` is true only when it is exactly `true`. Bad input therefore cannot count as loaded.
2. **Map.** `mapSource` produces a `ContextManifestSource`. An available source is hashed with sha256 over its content, graded `reliability: "exact"`, and marked `trustedAsPolicy: true`. An unavailable source is kept, not dropped. It gets a fingerprint over its kind and path, takes `skipReason` as its summary, and is graded `"unknown"` with `trustedAsPolicy: false`.
3. **Scope.** Distinct non-empty source paths become `scope.paths`. `scope.scopeHash` is a sha256 of that list.
4. **Limits.** `actualBytes` is the UTF-8 length of the available content. `estimatedTokens` is that count divided by four, rounded up. `maxBytes` and `maxTokens` are copied from the caller's `limits`. The builder does not compare them with `MAX_CONTEXT_BYTES` or `MAX_CONTEXT_TOKENS`, so enforcing the ceilings is left to the caller.
5. **Hash and stamp.** `contextHash` is a sha256 over `projectRoot`, scope, sources and limits, with no timestamp in it. `createdAt` comes from `deps.clock()`, the only time source. Identical input and clock output give a byte-identical manifest.

The file imports only `node:crypto`.

## Key concepts

- **ContextManifest**: the output, with `schemaVersion`, `contextHash`, `projectRoot`, `createdAt`, `scope`, `sources` and `limits`. The optional `worktree` and `freshness` fields are in the type, but this builder never sets them.
- **ContextSourceInput**: the caller-facing description of one source. It is either available with `content`, or unavailable with a `skipReason`.
- **ContextManifestSource**: the normalized record. Its trust is the pair `reliability` (`SourceReliability`) and `trustedAsPolicy`. This file produces only `exact` and `unknown`. The type also allows `estimated`, but nothing here assigns it.
- **SourceRedaction**: an exported type. The builder never sets a `redaction` field.
- **ContextManifestScope** and **ContextManifestLimits**: the covered paths with their `scopeHash`, and the declared ceilings with the measured `actualBytes` and `estimatedTokens`. The builder never sets `base` or `head`.
- **BuildContextManifestDeps**: carries only `clock`. `MAX_CONTEXT_BYTES` (2 MiB) and `MAX_CONTEXT_TOKENS` (200,000) are exported for callers and are not read here.

## Main flows

### Build a manifest from loaded and skipped sources

1. The caller passes a `BuildContextManifestInput` (`projectRoot`, `sources`, `limits`) and a `BuildContextManifestDeps` with `clock`.
2. `buildContextManifest` normalizes and maps every entry. Loaded sources come out trusted, and skipped ones come out recorded and untrusted.
3. It computes scope, limits and `contextHash`, then returns the manifest with `createdAt` from the clock.

### Record an unavailable optional artifact

1. A source arrives with `available: false` and a `skipReason`.
2. `mapSource` emits it with `trustedAsPolicy: false`, `reliability: "unknown"` and the skip reason as `summary`. Its path still counts in `scope.paths` and in the hash, so the skip stays visible in the record.

## Dependencies

- **Depends on:** `src/contracts` (1 import)

## Dependents

- `src/harness/budget` — 2 imports
- `src/harness` — 1 import

## Public API

### Constants

- `MAX_CONTEXT_BYTES` — global byte cap for context representation
- `MAX_CONTEXT_TOKENS` — global token cap for context representation

### Interfaces

- `ContextManifest` — primary output; normalized representation of context state
- `ContextManifestSource` — manifest-facing form of a context source
- `ContextManifestScope` — describes what context applies to
- `ContextManifestLimits` — describes capacity boundaries
- `ContextSourceInput` — raw source data provided to the builder
- `BuildContextManifestInput` — full input accepted by the builder
- `BuildContextManifestDeps` — dependency-injected dependencies for the builder

### Supporting Types

- `SourceReliability` — classifies trust or confidence level of source material
- `SourceRedaction` — classifies whether source content is sanitized or restricted

### Functions

- `buildContextManifest` — assembles a `BuildContextManifestInput` into a `ContextManifest`

## Related Pages

- [Wiki Index](../index.md)
- [Module src/contracts](src-contracts.md)
- [Module src/harness/budget](src-harness-budget.md)
- [Module src/harness](src-harness.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
