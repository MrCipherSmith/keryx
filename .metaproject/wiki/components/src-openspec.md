# Module src/openspec

Version: 0.1.0
Type: component
Status: draft

## Summary

`src/openspec` groups 7 file(s). Depends on `src/lib`. Exposes 20 public symbol(s).

## Overview

`src/openspec` owns reading an OpenSpec checkout (`openspec/specs`, `openspec/changes`, `openspec/changes/archive`) off disk and turning it into a typed, paginated read surface for the rest of keryx. It discovers specs, in-flight change proposals and archived history, parses their markdown into requirements and scenarios, links a change's delta back to the current spec, and serves list/detail/history/search queries with byte and entry budgets so a caller gets partial-but-safe results instead of an unbounded or failing read. `src/commands` and `src/integrations` consume it rather than touching the filesystem directly.

## How it works

- `catalog.ts` is the filesystem layer. `scanOpenSpec` resolves and authenticates the checkout root (`realpath`, `lstatSync`, `sameNode`), then `CheckoutScan` walks `openspec/specs` (`currentSpecs`), `openspec/changes` and `openspec/changes/archive` (`changes`), reading each markdown file through `readDescriptorChain` (from `../lib/descriptor-read`) so a file can't be swapped mid-read; any detected change throws `SourceChanged` and the scan is discarded as a unit. It enforces `MAX_DISCOVERY_ENTRIES`, `MAX_FILE_BYTES`, `MAX_TOTAL_BYTES` and `MAX_DEPTH`, parses declared links from `.metaproject/openspec/links.json` (`declaredLinks`/`parseLinks`), and returns an `OpenSpecCatalog` with a content-hash `snapshotId`, an `availability` state, and `diagnostics` for anything skipped.
- `markdown.ts` is the parsing layer. `parseOpenSpecMarkdown` strips frontmatter, code fences and HTML comments (`readMarkdown`), splits the document into level-1/2 `sections`, recognizes delta operation headings ("Added/Modified/Removed/Renamed Requirements" via `operationFor`), and inside each section extracts `### Requirement:` blocks (`requirementsInSection`) and their `#### Scenario:` children (`scenarios`), plus `renames` for the renamed-requirements section's FROM/TO pairs. Structural problems become `OpenSpecMarkdownDiagnostic` entries rather than thrown errors.
- `service.ts` is the query layer. `readOpenSpec` calls `scanOpenSpec`, rescans once if the result carries a `source-changed` diagnostic, and wraps the catalog in `CheckoutOpenSpec` (implementing `OpenSpecSnapshot`). It indexes entries by id and path, computes change-to-spec relationships (`indexDeltaPaths`, `deltaTarget`), caches parsed markdown per artifact (`parse`), resolves a changed requirement's `baseline` against the current spec's requirement titles, and exposes `list`/`detail`/`history`/`search`/`searchHits` with cursor pagination (`openPage`, `cursorOffset`, `page`) and byte budgets (`boundedItems`, `boundedMarkdown`) that flip a `partial` flag instead of failing. Invalid or stale requests raise `OpenSpecReadError`.

## Key concepts

- `OpenSpecEntry` / `OpenSpecEntrySummary` - one spec, change or archive item; the summary form (used in lists and hits) omits the `artifacts` array.
- `OpenSpecArtifact` - one markdown file belonging to an entry: `path`, `markdown`, and a sha256 `digest`.
- `OpenSpecSourceRef` - a pointer into an artifact (`path`, `digest`, optional `startLine`/`endLine`) attached to results so callers can cite exact text.
- `OpenSpecRequirement` / `OpenSpecScenario` - parsed `### Requirement:` / `#### Scenario:` blocks, carrying `operation` (added/modified/removed/renamed), `renamedTo`, and for changes a `baseline` (`matched`/`absent`/`unresolved`) against the current spec.
- `OpenSpecEntryDelta` / `OpenSpecDeltaRelationship` - the link from a change's `openspec/changes/<id>/specs/<capability>/spec.md` artifact to the corresponding `openspec/specs/<capability>/spec.md`, computed by `deltaTarget`.
- `OpenSpecSnapshot`, `OpenSpecCatalog`, `OpenSpecDetail`, `OpenSpecHistoryItem`, `OpenSpecSearchHit`, `OpenSpecPage<T>` - the service-level read surface, identified by a hash `snapshotId` so pagination and retries stay pinned to one point-in-time view.
- `OpenSpecReadError` - thrown with one of `invalid-input`, `stale-snapshot`, `stale-section`, `not-found`, `source-changed` when a request can't be satisfied against the current snapshot.
- `OpenSpecAvailability` (`missing`/`empty`/`ready`/`partial`/`unavailable`) and `OpenSpecDiagnostic` - how a scan or a bounded read reports trouble instead of throwing.

## Main flows

1. **Scan and list.** `readOpenSpec(root)` calls `scanOpenSpec`, which walks `openspec/specs` via `currentSpecs()` and `openspec/changes`/`openspec/changes/archive` via `changes()`, reading each `spec.md` through `artifact()`/`read()` into an `OpenSpecCatalog`. `CheckoutOpenSpec.list({ kind: "spec" })` filters `catalog.entries` by kind, maps each to its summary, and pages the result with `page()`/`boundedItems()` under `PAGE_SIZE`/`MAX_PAGE_BYTES`.
2. **Detail with delta baseline.** `CheckoutOpenSpec.detail({ path, artifactPath })` picks the entry (`chooseEntry`) and artifact (`chooseArtifact`), then `detailArtifact()` runs `parse()` (`parseOpenSpecMarkdown` plus `indexSections`) to get the artifact's `OpenSpecRequirement[]`. For a change requirement, `baseline()` resolves `deltaTarget` to the current spec's artifact and matches the requirement's title against that spec's parsed requirement titles to mark it `matched`, `absent` or `unresolved`.
3. **History.** `CheckoutOpenSpec.history({ id })` reads archived rows that `indexDeltaPaths()` grouped into `this.archived` by spec path while scanning `openspec/changes/archive` entries (sorted by `compareArchives`/`archiveDate` in `catalog.ts`), re-parses each archived artifact's requirements, and pages them under `MAX_HISTORY_ITEM_BYTES`.
4. **Search.** `CheckoutOpenSpec.search`/`searchHits` normalize the query (`normalizeQuery`/`normalizeOpenSpecSearchText`) and scope (`normalizeScope`), then `entryHits()` checks each entry's title and path for a match and, for artifacts whose markdown contains the query, `searchArtifact()` walks the `indexSections()` output line by line to yield `OpenSpecSearchHit`s with `matchType` `title`/`path`/`heading`/`body`, ordered by `compareHits` and capped at `MAX_HITS_PER_KIND`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `OpenSpecEntrySummary`
- `OpenSpecSourceRef` (interface)
- `OpenSpecScenario` (interface)
- `OpenSpecRequirement` (interface)
- `OpenSpecDeltaRelationship` (interface)
- `OpenSpecEntryDelta` (interface)
- `OpenSpecHistoryItem` (interface)
- `OpenSpecSearchHit` (interface)
- `OpenSpecArtifactDetail` (interface)
- `OpenSpecDetail` (interface)
- `OpenSpecPage` (interface)
- `OpenSpecReadError` (class)
- `OpenSpecSnapshot` (interface)
- `normalizeOpenSpecSearchText` (function)
- `readOpenSpec` (function)
- `OpenSpecKind`
- `OpenSpecAvailability`
- `OpenSpecArtifact` (interface)
- `OpenSpecEntry` (interface)
- `OpenSpecDiagnostic` (interface)

### Key files

- `src/openspec/service.ts` - imported by 5, imports 2
- `src/openspec/catalog.ts` - imported by 3, imports 1
- `src/openspec/fixture.ts` - imported by 4, imports 0
- `src/openspec/history.test.ts` - imported by 0, imports 3
- `src/openspec/catalog.test.ts` - imported by 0, imports 2
- `src/openspec/markdown.ts` - imported by 2, imports 0

### Depends on

- `src/lib` - 1 import(s)

### Depended on by

- `src/integrations` - 2 import(s)
- `src/commands` - 1 import(s)

### Dependency basis

- Production imports only: 2 import(s) from test file(s) (e.g. `src/commands/openspec.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 7
- Cross-module imports: 1

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/integrations](src-integrations.md)
- [Module src/commands](src-commands.md)

## Changelog

- 0.1.0 - Generated by `keryx wiki collect` at 2026-12-14T15:50:25.782Z. Prose sections are drafts for the gdwiki enrich workflow.
