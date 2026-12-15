---
Title: Module src/wiki
Version: 1.0.3
Type: component
Status: accepted
VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:d927834182b09c63e4578e76b2340f5dd74607f04ddcee1dc261bd2b16aa5946
---

# Module src/wiki

## Summary

`src/wiki` owns the keryx project knowledge base: Markdown pages stored under `.metaproject/wiki/`. It provides CLI-facing logic for creating and indexing pages, checking links, validating the collection, generating graph-driven drafts, and answering questions using wiki and memory content. It also includes utilities for enriching pages and finding pages that reference a source file.

## Overview

`src/wiki` owns the project knowledge base stored under `.metaproject/wiki/`: creating pages, generating the index, checking links, validating structure, collecting graph-driven draft pages, answering questions over wiki and memory content, and enriching draft prose through a model. It exists so architectural and domain knowledge survives past a single task, with deterministic scaffolding kept separate from the prose a human or model owns.

## How it works

The module is split by responsibility:

| File | Responsibility |
|---|---|
| `service.ts`, `types.ts` | Core wiki operations and the shared data structures |
| `ask.ts`, `section-index.ts` | Retrieve and rank wiki sections and memory entries for a question; `section-index.ts` builds the section records and the BM25 ranking (`buildSectionIndex`, `rankSections`) |
| `backlinks.ts` | Invert outgoing links into a reverse index |
| `templates.ts` | Render page and index scaffolds, explanation templates |
| `collect.ts` | List and parse pages on disk; derive per-module key files |
| `enrich.ts`, `deep-enrich.ts` | Rewrite draft prose through a model provider |

`service.ts` assembles the operations into the `GdWikiService` facade returned by `createGdWikiService`: `status`, `createPage`, `generateIndex`, `checkLinks`, `validate`, `collect`, `ask`, and `evidence`. `wikiStatus` reports page counts by type and flags pages whose content still contains a leaked `<think>`/`<thinking>` tag. `wikiCreatePage` validates the page type against `WIKI_PAGE_TYPES` and the slug against a lowercase-hyphen pattern, then writes a scaffold from `renderWikiPage`. `wikiGenerateIndex` rewrites the section of `wiki/index.md` delimited by the `WIKI_INDEX_BEGIN`/`WIKI_INDEX_END` sentinel comments (from `templates.ts`), leaving surrounding hand-written content untouched. `wikiCheckLinks` walks the wiki tree (skipping `templates/`), extracts Markdown link targets, resolves local ones against disk, and writes a report to `.metaproject/data/gdwiki/link-check/latest.md`.

Pages are loaded through `collectPages` (`collect.ts`), which reads each page-type folder under the wiki root, parses frontmatter fields (`Version`, `Type`, `Status`, `ValidFrom`/`Valid-From`, `ValidTo`/`Valid-To`, `SupersededBy`/`Superseded-By`) and the `## Summary` section, and throws a `WikiCollectionError` if a folder exists but cannot be read — distinct from a folder simply not existing. `collect.ts` also exports `computeModuleKeyFiles`, a pure function over `GraphData` that ranks each module's files by combined incoming/outgoing edge count, mirroring the same ranking `collectGraphWikiCandidates` (`service.ts`) renders into a page's "Key files" section.

`wikiCollect` (`service.ts`) is the deterministic scaffolding path: `collectGraphWikiCandidates` reads `nodes.jsonl`/`edges.jsonl` from the gdgraph store, groups files into modules, ranks modules by file count, and renders one "Project Map" architecture page plus one component page per module, with Public API, Key files, Depends on/Depended on by, and Graph signals sections. Edges from a test file (matched by `isTestSourceFile`) are excluded from the production dependency counts and reported separately under "Dependency basis". `collectHealthWikiCandidates` and `collectTestingWikiCandidates` add a Quality Map and Testing Map page when their respective data files exist. A candidate page is written only when it does not already exist, or (`--force`) when the existing page is still an unmodified generated draft; `mergeGeneratedSections` then regenerates only the Reference/Related-Wiki sections, preserving prose, frontmatter and changelog. Every write passes through `guardOutput`/`prepareOutputForPersistence` from `src/security/guard` before reaching disk. `wikiPruneOrphans` removes component pages whose module no longer appears in the graph, but only when the page is still an unmodified generated draft; a page a human edited or accepted is reported, never deleted.

`wikiAsk` (`ask.ts`) answers a question from the project's own wiki and memory content. `wikiCandidates` builds a `SectionIndex` (`section-index.ts`) over admitted pages — a page is admitted if `computeLifecycle` finds it current, or, in historical mode (`asOf`), if `isAdmittedAtAsOf` accepts its validity interval — and `memoryCandidates` does the same over `collectEntries` from `src/memory`, filtered by `filterEntriesForHarness`. Both candidate sets are ranked together through the shared BM25 scorer `rankSections`, so a wiki section and a memory entry compete on one scale. `classifyOutcome` turns the ranking into one of three statuses — `ok`, `no-match`, or `insufficient-evidence` — rather than always returning a confident-looking answer. It returns `no-match` when the question has no content terms or no citation survives, and `insufficient-evidence` when every match is on a term common across the corpus or the only matching sections are scaffold or reference content. An optional embedding rerank (`rerankCitations`, gated on the `memory.embedding` capability resolving) reorders the already-ranked citation set but never changes which candidates were retrieved. `wikiEvidence` wraps `wikiAsk` and `assembleEvidencePackage` to render the agreed evidence envelope around the same citations, without a second retrieval path.

`backlinks.ts` inverts the links wiki pages already have: `buildBacklinkIndex` scans each page for Markdown link targets (`extractLinks`) and inline-code source-file references (`extractCodePaths`), resolves each to a repo-relative path (`resolveLink`), and `backlinksFor` looks up which pages reference a given target. `wikiPagesForFile` (`service.ts`) is the convenience wrapper most callers use.

`enrich.ts` rewrites prose through a model. `wikiEnrich` selects pages with `selectPages` (an explicit `page`/`pages` list, else every page with `--force`, else draft pages only), fails closed and skips every selected page when no provider credential is available, and otherwise sends each page through `runModelTurn` with a system prompt that requires preserving the YAML frontmatter and keeps writing the page's pre-existing `Status` regardless of what the model returns (`setFrontmatterStatus`/`extractFrontmatterStatus`) — promoting a page to `accepted` stays a separate, human act. Output is checked with `validateEnrichedMarkdown`, stripped of stray `<think>` tags, and reconciled against invariants (`preserveEnrichInvariants`, `checkPageInvariants`) before `guardOutput` and `writeWikiPage`. Pages can run through one worker per page or, with `--group related`/`--pages`, one worker per group of related pages whose prompts name each other (`groupPagesForEnrich`, `page-groups.ts`). When `.metaproject/wiki.config.json` sets `rlm.enabled`, `wikiEnrich` instead runs `runRlmPipeline`, which classifies each page into a `skip`/`light`/`deep` tier; a `deep` page is handed to `enrichPageDeep` (`deep-enrich.ts`), a bounded, non-recursive child turn (via `spawnSubagent` and `runAgentTurn`) granted only a read-only subset of metaproject tools (`graph_query`, `graph_path`, `graph_symbol`, `graph_affected`, `repomap`, `read_wiki`) so it cannot spawn a grandchild; `enrichPageDeep` never throws, degrading to a `{ fallback: true }` result on any admission or provider failure instead of failing the whole batch.

`templates.ts` also defines the four explanation-template contracts (`WIKI_TEMPLATE_CONTRACTS`: `scenario`, `rule`, `decision`, `change-guide`), each with its own mandatory headings and a "Questions this page must close" coverage table that `renderWikiPage` injects for the page types that select a template (`templateKindForPageType`).

## Key Concepts

- **Page type** — one of `WIKI_PAGE_TYPES` (`architecture`, `domain-model`, `business-rule`, `user-scenario`, `component`, `service`, `integration`, `decision`), each mapped to its own wiki folder. A page's `Type` frontmatter must agree with the folder it lives in.
- **`WikiPage`** — the in-memory representation `collectPages` produces: path, page type, title, frontmatter fields, summary, and the lifecycle fields (`validFrom`, `validTo`, `supersededBy`).
- **`WikiCollectedPage`** — a page type, slug, and rendered Markdown content `wikiCollect` either writes or skips.
- **Draft vs. accepted** — a generated page starts `Status: draft` with a "Generated by `keryx wiki collect`" marker; only an unmodified draft is eligible for silent regeneration or pruning.
- **`WikiAskCitation`** — one ranked wiki section or memory entry, carrying its `sectionRef`, `sectionStability`, `contentClass`, and (in historical mode) `historical`/`lifecycleState`/`lifecycleReasons`.
- **`WikiAskStatus`** — `ok`, `no-match`, or `insufficient-evidence`: the outcome code `wikiAsk` always sets, so a zero-evidence answer never looks like a confident one.
- **Backlink index** — the `Map<string, string[]>` `buildBacklinkIndex` returns: target repo path to the pages that reference it.
- **RLM tier** — `skip`/`light`/`deep`, the per-page classification `wikiEnrich`'s RLM pipeline uses to decide whether a page needs only a single-turn rewrite or a bounded child turn with graph tools.

## Main Flows

### Collect pages (`keryx wiki collect`)

1. `wikiCollect` reads `nodes.jsonl`/`edges.jsonl` and calls `collectGraphWikiCandidates`, which groups files into modules, ranks them, and renders a Project Map page plus one component-page candidate per module (excluding test-file edges from the dependency counts).
2. It also gathers Quality Map and Testing Map candidates from health and testing artifacts when present.
3. `writeCollectedPage` writes each candidate unless it already exists and is not an unmodified draft; with `--force` it merges only the generated sections via `mergeGeneratedSections` and checks `checkPageInvariants`.
4. Each write passes through `guardOutput`/`prepareOutputForPersistence` before `writeWikiPage`.
5. `wikiGenerateIndex` rewrites the sentinel-delimited section of `wiki/index.md`.
6. If the graph source is fresh, `recordProvenance` stamps the collection run's revision for `gdwiki`.

### Validate the wiki (`keryx wiki validate`)

1. `wikiValidate` calls `collectPages` and checks each page for a `Version`, `Type` matching its folder, and a `Status`.
2. `validateStructure` and `validatePageInvariants` apply the managed-block, `Describes`, and changelog structural rules.
3. `wikiCheckLinks` scans Markdown files under the wiki root (excluding `templates/`) and reports unresolved local link targets.
4. `isIndexStale` compares the current index's managed section against a freshly rendered one.
5. Issues from all four checks are returned together; link-check results are also written to the latest report file.

### Answer a question (`keryx wiki ask`)

1. `wikiAsk` builds wiki candidates (`wikiCandidates`, admitting only lifecycle-current pages unless `asOf` is set) and memory candidates (`memoryCandidates`, filtered by harness identity).
2. `scoreQuestion` ranks both sets together through the shared BM25 scorer `rankSections`; a Cyrillic question that scores nothing is retried once through a small RU→EN token translation.
3. `classifyOutcome` turns the ranking into `ok`, `no-match`, or `insufficient-evidence`: no content terms or no citations gives `no-match`; matches only on corpus-wide terms, or only on scaffold or reference sections, gives `insufficient-evidence`.
4. One citation per owner page (its best-scoring section) is kept, optionally reordered by `rerankCitations` when `--rerank` is set and the embedding capability resolves.
5. `assembleAnswer` renders the citations into Markdown, with a visible `[HISTORICAL]` marker on any non-current citation admitted under `asOf`.

---

<!-- keryx:reference:begin v=1 hash=7de2c2230353c85bc78139efac13a2456069991a48b06b1a18c0c6ef14a5294d -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `wikiStatus` (function)
- `wikiCreatePage` (function)
- `wikiGenerateIndex` (function)
- `wikiCheckLinks` (function)
- `wikiValidate` (function)
- `wikiCollect` (function)
- `WikiPruneResult` (interface)
- `wikiPruneOrphans` (function)
- `validModuleNames` (function)
- `WikiEvidenceInput`
- `wikiEvidence` (function)
- `GdWikiEvidenceService`
- `createGdWikiService` (function)
- `collectGraphWikiCandidates` (function)
- `isTestSourceFile` (function)
- `listWikiRuns`
- `openWikiWriteContext`
- `pageHistoryDir`
- `parseVersionLabel`
- `printWikiUndoHint`

### Key files

- `src/wiki/service.ts` - imported by 31, imports 21
- `src/wiki/enrich.ts` - imported by 9, imports 21
- `src/wiki/types.ts` - imported by 22, imports 3
- `src/wiki/collect.ts` - imported by 19, imports 5
- `src/wiki/ask.ts` - imported by 9, imports 11
- `src/wiki/deep-enrich.ts` - imported by 2, imports 15

### Depends on

- `src/gdgraph` - 14 import(s)
- `src/lib` - 14 import(s)
- `src/memory` - 7 import(s)
- `src/harness/provider` - 4 import(s)
- `src/harness/tool` - 3 import(s)
- `src/memory/embedding` - 2 import(s)

### Depended on by

- `src/commands` - 16 import(s)
- `src/harness/tool` - 10 import(s)
- `src/review` - 6 import(s)
- `src/forgetting` - 5 import(s)
- `src/gdgraph` - 4 import(s)
- `src/wiki/freshness` - 4 import(s)

### Dependency basis

- Production imports only: 48 import(s) from test file(s) (e.g. `src/commands/sync-forgetting.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 58
- Cross-module imports: 56
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/memory](src-memory.md)
- [Module src/memory/embedding](src-memory-embedding.md)
- [Module src/lib](src-lib.md)
- [Module src/capability](src-capability.md)
- [Module src/security](src-security.md)
- [Module src/sync](src-sync.md)
- [Module src/commands](src-commands.md)
- [Module src/gdskills](src-gdskills.md)

## Changelog

- 1.0.3 - Reference refreshed from the code graph (1675e433).
- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
