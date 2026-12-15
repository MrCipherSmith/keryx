---
Title: Module src/memory
Version: 1.1.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:70f67d138426d3f910281d4145c140c0caae4a59a3fe0f21b5fb7f3dbc69b288
Summary: `src/memory` groups 36 file(s). Depends on `src/lib`, `src/security`, `src/memory/embedding`. Exposes 5 public symbol(s).

# Module src/memory

## Summary

`src/memory` groups 36 file(s). Depends on `src/lib`, `src/security`, `src/memory/embedding`. Exposes 5 public symbol(s).

## Overview

`src/memory` owns keryx's long-lived project knowledge: typed Markdown entries under `.metaproject/memory/`. It creates, searches, ingests, checks, transitions and supersedes those entries, and exposes them to commands, flows, wiki, SAC and MCP tools through one facade. Markdown is the only source of truth. The catalog, the embedding cache and saved reports are disposable views that can be deleted and rebuilt.

## How it works

The code is a set of small layers around the facade in `service.ts`.

- **Store (`store.ts`).** `collectEntries` walks the folders listed in `MEMORY_TYPES` under `memoryRoot(cwd)`, skips symlinked folders and non-regular files, and turns each `.md` file into a `MemoryEntry` with `parseEntry`. Parsing is plain text: header fields and named sections are split out, and the bitemporal, class, scope and harness fields are filled in. `collectEntriesStrict` does a stricter scan that returns scan problems instead of skipping them, and `memoryRootFor` can point at a user-level root as well as the project one.
- **Search (`search.ts`).** `searchEntries` works on an in-memory entry list. It validates the query and filters, drops entries that fail the status, module, entity, class or temporal filter, scores the rest with weights from `MemoryConfig.ranking`, and returns the top results as `ScoredEntry` values. `candidatePool` applies the same filters but keeps low-relevance entries, to feed the semantic reranker.
- **Recall (`relevant.ts`).** `acceptedCurrentSearchFilters` builds the accepted-and-current filter for automatic consumers and caps the result count. `relevantAcceptedMemory` returns accepted decisions, constraints and known mistakes that match a skill scope. `proceduralMemoryForScope` returns accepted, current entries of the injectable classes.
- **Writes (`write.ts`).** `writeCanonicalEntry` and `writeCanonicalPair` confine paths to the memory root, pass content through the security guard, and replace files atomically. `service.ts`, `ingest.ts` and `supersede.ts` write only through them.
- **Lifecycle (`lifecycle.ts`).** `transitionMemoryStatus` is a pure table of allowed status edges. `superseded` is terminal. `computeLifecycle` is the shared freshness classifier that wiki provenance also uses.
- **Supersession (`supersede.ts`).** `supersedeEntry` closes the old entry and links the new one, keeping both files.
- **Ingest, dedup and check.** `ingestMemory` turns tool outputs into draft entries. `dedup.ts` supplies `findDuplicates` and `findConflicts`. `checkMemory` audits entries for a missing version or summary, unknown types, missing related files, near-duplicates and conflicts.
- **Config (`config.ts`).** `loadMemoryConfig` merges `.metaproject/memory.config.json` over `DEFAULT_MEMORY_CONFIG` section by section and validates the result. The embedding index is off by default and the default `index.runtime` is empty, so recall is lexical unless a project opts in.
- **Embedding.** When semantic search is requested, `service.ts` resolves an `Embedder` through `resolveCapability` and hands reranking to `src/memory/embedding`.

## Key concepts

- **MemoryEntry.** One parsed Markdown file: type, title, status, confidence, summary, details, tags, scopes, provenance, and optional `validFrom`, `validTo`, `recordedAt`, `supersedes`, `supersededBy`, `sourceHarness` and `targetHarnesses`.
- **MemoryStatus.** `draft`, `accepted`, `deprecated`, `conflict` or `superseded`. Only accepted entries are treated as current by automatic recall.
- **MemoryType and MEMORY_TYPES.** Eleven entry kinds, each mapped to a folder, for example `lesson` to `lessons` and `known-mistake` to `known-mistakes`.
- **MemoryClass.** `semantic`, `episodic` or `procedural`. `MEMORY_CLASS_MAP` assigns one class per type and `classForType` defaults unknown types to `semantic`.
- **ScoredEntry.** An entry with its total score and per-dimension components: relevance, recency, confidence, status and scope.
- **MemoryConfig.** Ranking weights, recency decay, status boosts, dedup thresholds, ingest defaults, the embedding index settings, temporal defaults and injection limits.
- **Current.** An entry is current when it is accepted, its `Valid-From` has arrived, `Valid-To` has not passed and nothing supersedes it.
- **Harness visibility.** `filterEntriesForHarness` hides entries restricted to other harnesses, and hides any entry whose harness header is malformed.

## Main flows

**Search.** A caller invokes `search` on the service created by `createMemoryService`. It loads the config, reads entries with `collectEntries` and computes the lexical result with `searchEntries`. Only if `filters.semantic` is true or `config.index.enabled` is set does `semanticRerank` run: it resolves the embedder, builds `candidatePool`, loads the index with `loadEmbeddingIndex` and calls `rerankByEmbedding`. Any failure or missing capability returns the lexical result. Nothing is written. `writeReport` is a separate call.

**Ingest.** `ingest` calls `ingestMemory` with a source name and file path. The source selects the type (`health` gives `known-mistake`; `review`, `job` and `skill-verifier` give `lesson`). Candidate texts are extracted, near-duplicates of existing entries are reconciled with a provenance note, conflicts are reported, and new entries are written as `draft` through `writeCanonicalEntry`.

**Transition.** `transition` resolves the path inside the memory root, reads the current status, and asks `transitionMemoryStatus` whether the edge is allowed. An allowed change rewrites the `Status` header, sets `Recorded-At` if missing, updates provenance and appends a changelog line, then writes through `writeCanonicalEntry`. A repeat to the same status changes nothing.

**Supersede.** `supersedeEntry` reads both entries and returns unchanged if they already point at each other. Otherwise it sets the old entry to `superseded` with `Valid-To` and `Superseded-By`, sets `Supersedes` and, if unset, `Valid-From` on the new one, and writes both with `writeCanonicalPair`.

---
```markdown
---
Title: Module src/memory
Version: 1.1.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:70f67d138426d3f910281d4145c140c0caae4a59a3fe0f21b5fb7f3dbc69b288
Summary: `src/memory` groups 36 file(s). Depends on `src/lib`, `src/security`, `src/memory/embedding`. Exposes 5 public symbol(s).

# Module src/memory

## Summary

`src/memory` is keryx's long-lived project knowledge store. It owns the full lifecycle of typed memory entries: creating, cataloging, searching, ingesting, transitioning, and superseding Markdown files under `.metaproject/memory/`. The module provides agents and humans with a queryable, ranked, bounded record while automatic consumers receive only accepted/current scoped projections.

## Overview

`src/memory` groups 36 files and exposes 5 public symbols. It depends on:

- `src/lib`
- `src/security`
- `src/memory/embedding`

The module is consumed by:

- `src/commands`
- `src/flow`
- `src/gdskills`
- `src/harness`
- `src/mcp`
- `src/wiki`

### Design Principles

- **Markdown is canonical.** Catalogs, embedding caches, and saved reports are disposable generated views.
- **Pure recall is default.** `search()` returns results without writing files or consuming generated catalogs.
- **Explicit persistence.** Only `--save-report` writes bounded unique reports under `.metaproject/runtime/memory/`.
- **Graceful degradation.** Semantic search falls back to lexical results when embedding capability is unavailable.

## Architecture

The module is organized into three logical layers that compose from the bottom up.

### Data Layer (`store.ts`)

The source of truth.

- Walks the filesystem under `.metaproject/memory/`
- Reads every Markdown file in typed sub-folders registered in `MEMORY_TYPES`
- Parses each file into a `MemoryEntry` struct

Parsing is purely text-based with no external dependencies:

- Splits files into header fields via `field()`
- Extracts named Markdown sections via `splitSections()`
- Populates bitemporal fields (`validFrom`, `validTo`, `recordedAt`)
- Resolves scope annotations and `MemoryClass` (`semantic | episodic | procedural`)

### Search Layer (`search.ts`)

Operates entirely on in-memory `MemoryEntry` arrays. Never persists a report.

**Scoring pipeline:**

1. Filter by status, module/entity scope, knowledge class, and bitemporal validity window
2. Score across five dimensions (weights from `MemoryConfig`):
   - Relevance
   - Recency
   - Confidence
   - Status boost
   - Scope match
3. Return top-k results as `ScoredEntry` with per-dimension breakdowns

**Semantic path** (opt-in via `filters.semantic === true` or `config.index.enabled`):

- `candidatePool()` function widens bounded candidate set before embedding reranking
- Used by `service.ts` for embedding reranking
- Capability failure falls back to lexical results

### Service Layer (`service.ts`)

The single public façade created by `createMemoryService()`.

**Orchestrates:**

- Data layer (`store.ts`)
- Search layer (`search.ts`)
- Peer modules:
  - `ingest.ts`
  - `dedup.ts`
  - `check.ts`
  - `supersede.ts`
  - `templates.ts`

**Embedding integration:**

- Resolves `Embedder` through `src/capability`'s capability seam (`resolveCapability`)
- Delegates to `src/memory/embedding` for index build and cosine reranking
- Degrades silently to lexical results when capability is unavailable

**Operations:**

- `memory index` — writes optional disposable catalog/cache
- `search()` — pure, no side effects
- `--save-report` — atomically publishes bounded unique report

### Configuration (`config.ts`)

Thin layer that:

1. Reads optional `.metaproject/memory.config.json`
2. Deep-merges it over `DEFAULT_MEMORY_CONFIG`

**Tunable parameters:**

- Ranking weights
- Dedup thresholds
- Ingest defaults
- Embedding settings

### Ingest Pipeline (`ingest.ts`)

Bridges external tool outputs into memory entries.

**Supported sources:**

- Health reports → `known-mistake`
- Code reviews → `lesson`
- Job results → `lesson`
- Skill verifier → `lesson`

**Pipeline steps:**

1. Read source file
2. Extract candidate texts (JSON or Markdown)
3. Map to memory type by source
4. Check for duplicates and conflicts
5. Apply security write seam (`guardOutput`)
6. Perform reconciliation (append provenance note to existing entry rather than creating duplicate)

## Key Concepts

### MemoryEntry

The core domain object. A parsed representation of one `.md` file containing:

- Type, title, status, confidence
- Summary, details, tags, scopes
- Bitemporal fields (`validFrom`, `validTo`, `recordedAt`, `supersedes`, `supersededBy`)

### MemoryStatus

Lifecycle state: `draft | accepted | deprecated | conflict | superseded`

- Accepted entries receive highest status boost in ranking
- Superseded entries excluded from default "current" queries

### MemoryClass

Three-way knowledge classification:

| Class | Description | Example Types |
|-------|-------------|---------------|
| `semantic` | Declarative knowledge | decision |
| `episodic` | Experience-based | lesson |
| `procedural` | How-to knowledge | pattern |

Every memory type maps to exactly one class via exhaustiveness assertion in `types.ts`.

### MemoryType

Eleven named entry kinds (e.g., `lesson`, `decision`, `constraint`, `known-mistake`, `incident`). Template-able types have MVP Markdown scaffolds.

### ScoredEntry

Search result wrapper pairing `MemoryEntry` with:

- Weighted composite score
- Per-dimension breakdowns: relevance, recency, confidence, status, scope

Enables transparent ranking explanation.

### MemoryConfig

Project-local configuration controlling:

- Ranking weights
- Recency decay
- Dedup thresholds
- Ingest defaults
- Embedding index settings
- Bitemporal behavior
- Class injection limits

Loaded from `.metaproject/memory.config.json` with deep-merge fallback to `DEFAULT_MEMORY_CONFIG`.

### Bitemporal Fields

Optional `Valid-From` / `Valid-To` header fields enabling:

- Point-in-time queries (`asOf`)
- Automatic exclusion of expired or superseded entries

## Main Flows

### 1. Pure Memory Search

```bash
keryx memory search <query>
```

1. `service.ts` scans canonical Markdown via `store.ts`
2. Applies validated status/class/scope/temporal filters
3. Ranks bounded results
4. Returns without writing files or consuming generated catalog

**Options:**

- `--semantic` — reranks bounded lexical candidate pool through optional embedding seam
- `--save-report` — explicit separate operation that validates and atomically publishes unique bounded report

### 2. Automated Ingest

Process health or review artifacts automatically.

1. `service.ts` delegates to `ingestMemory()`
2. Extracts candidate text
3. Maps to type
4. Checks duplicate/conflict state
5. Applies security write seam
6. Creates or reconciles draft entries

**Note:** Never auto-accepts content.

### 3. Manual Creation and Lifecycle Transition

**Create:**

1. `create()` validates type
2. Writes draft through guarded seam

**Transition:**

1. `transition` command validates:
   - Allowed edges
   - Next headers
   - Path confinement
   - Security
2. Same-directory atomic replacement
3. Repeated transitions are idempotent
4. Invalid/terminal edges preserve bytes

### 4. Non-destructive Supersession

1. `supersede` pre-validates and guards both entries
2. Closes old validity interval
3. Records provenance/changelog metadata
4. Retains both Markdown files

Both files remain available for git-diffable history.

---

## Reference

### Public API

**Types:**

- `MemoryStatus`
- `MEMORY_STATUS_VALUES`
- `Confidence`
- `MemoryTypeConfig`
- `MEMORY_TYPES`
- `MEMORY_TYPE_VALUES`
- `MemoryClass`
- `MEMORY_CLASS_VALUES`
- `MEMORY_CLASS_MAP`
- `MemoryScopes`
- `MemoryEntry`
- `MemoryConfig`
- `SearchFilters`
- `ScoredEntry`
- `DuplicateHint`
- `ConflictHint`
- `MemoryCreateInput`
- `MemoryCreateResult`

**Functions:**

- `classForType()`
- `memoryClassOf()`

### Key Files

| File | Imported By | Imports |
|------|-------------|---------|
| `src/memory/types.ts` | 29 | 0 |
| `src/memory/service.ts` | 8 | 16 |
| `src/memory/config.ts` | 19 | 4 |
| `src/memory/store.ts` | 20 | 2 |
| `src/memory/search.ts` | 8 | 4 |
| `src/memory/relevant.ts` | 6 | 5 |

### Dependency Graph

**Depends on:**

- `src/lib` — 12 imports
- `src/memory/embedding` — 2 imports
- `src/commands` — 1 import
- `src/wiki` — 1 import
- `src/capability` — 1 import
- `src/security` — 1 import

**Depended on by:**

- `src/commands` — 12 imports
- `src/flow` — 8 imports
- `src/sac` — 7 imports
- `src/harness/tool` — 5 imports
- `src/memory/embedding` — 5 imports
- `src/wiki` — 4 imports

### Statistics

- **Files:** 37
- **Cross-module imports:** 18
- **Public symbols:** 5

## Related Pages

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/security](src-security.md)
- [Module src/memory/embedding](src-memory-embedding.md)
- [Module src/wiki](src-wiki.md)
- [Module src/capability](src-capability.md)
- [Module src/commands](src-commands.md)
- [Module src/flow](src-flow.md)
- [Module src/gdskills](src-gdskills.md)

## Changelog

| Version | Changes |
|---------|---------|
| 1.1.1 | Reference refreshed from code graph (5886c474) |
| 1.1.0 | Documented pure recall, explicit disposable reports, accepted/current projections, guarded lifecycle transitions, non-destructive supersession |
| 1.0.0 | Prose enriched from code (config.ts, store.ts, service.ts, search.ts, ingest.ts, types.ts). Status set to accepted |
| 0.1.0 | Initial draft generated by `keryx wiki collect` |
```
