---
Title: Module src/gdgraph
Version: 1.0.3
Type: component
Status: accepted
Summary: The code-graph engine for keryx. Collects source files, resolves imports into a dependency graph, persists it as JSONL, and answers navigation queries such as affected files, orphans, and cycles. Optionally enriches the graph with tree-sitter symbol and call edges.
---
# Module src/gdgraph

VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:d90e2218ba8f37d82ac41c5bcc31615c19feebb084dcce6d7cddf7c291cf8afe

## Summary

`src/gdgraph` builds and queries keryx’s code graph. Its pipeline collects source files, resolves imports, writes persistent graph data, and answers navigation queries. When the tree-sitter capability is available, an optional second pass adds symbols and call edges.

The module provides a transport-independent service facade used by `src/commands` and `src/mcp`.

## Overview

`src/gdgraph` builds and persists keryx's code graph and answers structural and freshness questions about it. It owns the import-resolution pipeline that turns TypeScript, JavaScript, Java and Python source files into a node/edge graph, two optional additive enrichment passes (tree-sitter symbols and calls, and a wiki-describes layer), and the read-side operations — affected, cycles, orphans, repomap, staleness, plus lexical file and symbol search, shortest paths and dangling-edge reporting — that other modules reach through one service facade rather than through direct imports. Everything reads from files written by the last build, so answers are only as fresh as that build; `checkGraphStaleness` exists to say how fresh.

## How it works

### Configuration

`config.ts`'s `loadGdgraphConfig` loads `.metaproject/gdgraph.config.json` and `mergeGdgraphConfig` merges it field by field over `DEFAULT_GDGRAPH_CONFIG`. Missing or malformed settings fall back individually, so a broken config file never makes graph commands fail. Configuration controls the default `affected` depth, the repomap token budget, token estimator and PageRank parameters (damping, iterations, tolerance, call weight), and the tree-sitter grammar path/language set.

### Build

`build.ts`'s `buildGraph` builds the file-level graph:

1. `collectSourceFiles` walks `.ts`, `.tsx`, `.js`, `.jsx`, `.java`, and `.py` files, skipping `IGNORE_DIRS` (`node_modules`, build/cache output, `.metaproject`) and any directory that looks like a nested git checkout (its own `.git` marker) — so a worktree or submodule under the project is never indexed twice.
2. Per file, `extractImportRecords` gets specifiers. For TS/JS it unions Bun's `Transpiler#scanImports` with a regex fallback (`extractImportSpecifiersFallback`): a specifier the transpiler sees keeps its real `ImportKind`; one the fallback alone finds is `TYPE_ONLY_IMPORT_KIND` when the transpiler parsed the file but omitted it (a type-only import), or `UNKNOWN_IMPORT_KIND` when the transpiler could not parse the file at all. Java and Python always use the regex fallback and are tagged `UNKNOWN_IMPORT_KIND`.
3. Resolution is per-language: TS/JS goes through a tsconfig-aware `ImportResolver` (`loadTsconfigResolver`/`createTsconfigResolver`) that walks a config's `extends` chain for `baseUrl`/`paths`; Java goes through `createJavaResolver`, whose source roots come from `pom.xml`/`build.gradle(.kts)` or the Maven convention; Python goes through `createPythonResolver`, which handles both dotted and relative (`from . import x`) imports.
4. Edges are classified `imports` (resolved source-to-source), `asset` (resolved source-to-asset, by extension), or `unresolved`, each carrying the `importKind` from step 2.
5. `writeGraph`/`writeSummary` write `storage/nodes.jsonl`, `storage/edges.jsonl`, `artifacts/module-map.json`, and `artifacts/summary.md`.

After that file-level build is written, `buildGraph` tries two further, independent, defensively-caught enrichment passes, each dynamically imported so a build still succeeds if either is unavailable:
- `enrich.ts`'s `enrichBuildWithSymbols` resolves the `src/gdgraph/treesitter` capability and, if available, writes `storage/symbols.jsonl` / `storage/calls.jsonl`.
- `wiki-layer.ts`'s `enrichBuildWithWikiLayer` reads the wiki (via `src/wiki`) and writes `storage/wiki-pages.jsonl` / `storage/describes.jsonl`, plus a per-file content-hash manifest, `storage/build-manifest.json`.

Either pass failing, or finding nothing to add, leaves the four core artifacts byte-identical.

### Query, affected ranking, and target resolution

`query.ts`'s `loadGraph` reads `nodes.jsonl`/`edges.jsonl` and, only if present, the optional symbols/calls and wiki-pages/describes layers — a graph built before a layer existed loads the same as before. `getCycles` runs depth-first search over `imports`-kind edges, excluding `dynamic-import` and type-only edges (neither closes a real load-order cycle), and dedupes cycles by their lexicographically smallest rotation. `getOrphans` finds nodes with no resolved inbound or outbound edge, excluding any caller-supplied `roots` such as `bunfigPreloadRoots` (files loaded only through `bunfig.toml`'s `preload`, which no `import` statement can see). `getPagesDescribing`/`getFilesDescribedBy` read the wiki-describes layer in each direction. `getAffected` is the original one-hop dependency/dependent lookup.

`affected.ts`'s `computeAffected` is a BFS over the reverse-dependent relation to a configurable depth, used by the service's `affected()` and by the repomap's required-entry set; it returns the one-hop `dependencies`/`dependents` plus a `ranked` blast radius ordered hop ascending, fan-in descending, path ascending. Both it and `getAffected` resolve the user-supplied target through `target.ts`'s `resolveGraphTarget` — exact match first, then a `/`-boundary-aware suffix match that throws rather than guessing when more than one file matches.

### Search, symbols, paths and dangling edges

Four further read-side modules work on the in-memory `GraphData` and are called from `src/commands` and `src/mcp` (the `gdgraph.find` MCP tool is one caller). `find.ts` provides `findNodes`, `findSymbols` and `findCandidates`: a deterministic lexical search that weights each query term by how few file paths contain it (terms in more than `UBIQUITY_FRACTION` of paths carry no weight), uses fan-in only as a tie-break, and returns a `FindOutcome` with a retrieval `code`, a reason and next actions rather than a bare empty list. `symbol.ts` resolves a name in three tiers (`exact-name`, `case-insensitive-name`, `name-contains-query`) through `resolveSymbolCandidates`, answers `querySymbol`, and walks callers with `transitiveCallers`. `path.ts`'s `findPath` runs an undirected breadth-first search over file, call and defines edges together, with endpoints given as file paths or symbol names. `dangling.ts` adds what `computeAffected`, `getAffected` and `getOrphans` drop on purpose: `getDanglingEdges` reports `unresolved` edges (classified by `classifyDanglingScope` as `in-project` or `external`), and `explainOrphans` gives a cause per orphan. `affected-report.ts`'s `buildAffectedReport` builds the single JSON shape shared by `keryx gdgraph affected --json` and the security impact evidence. `data-dir.ts` (`gdgraphDataDir`, `gdgraphStorageDir`, `gdgraphArtifactsDir`) lets a caller point these readers at another graph directory, such as a review package's.

### Repomap and staleness

`repomap.ts`'s `computeRepomap` ranks file nodes with a personalized PageRank (`pagerank.ts`) over `imports` edges (weight 1.0) plus, when the symbol layer exists, `calls`/`defines` edges. A seed path and its direct dependents form a protected "required" set that is never evicted for budget; remaining entries fill the token budget in rank order, and anything dropped is named in `omittedOptional` rather than only counted. `writeRepomap` persists the result to `artifacts/repomap.md`.

`staleness.ts`'s `checkGraphStaleness` compares the persisted graph against live git state: a moved `HEAD` (recorded build provenance vs `git rev-parse HEAD`, falling back to `.git/logs/HEAD`'s mtime when no provenance was recorded), untracked/deleted/renamed/modified files from `git status --porcelain=v1 -z`, and a `gdgraph.config.json` newer than the graph. It returns a tri-state `fresh`/`stale`/`unknown` — any git failure is `unknown`, never silently `fresh`.

### Service facade

`service.ts`'s `createGdgraphService` composes `build`, `loadGraph`, `affected` (loads config, calls `computeAffected`, and throws `UnknownGraphTargetError` when the resolved target is not a real node in the graph), `repomap`, and `query` (`cycles`/`orphans`) behind one transport-independent `GdgraphService` interface. It also re-exports `buildAffectedReport`, `checkGraphStaleness`, `estimateTokens`, and the symbol-reach source readers (`gitSourceReader`, `parseDiffHunks`, `workingTreeSourceReader`), so other modules (`src/commands`, `src/mcp`, `src/wiki`) reach them through this one facade instead of importing those files directly.

## Key concepts

| Concept | Description |
|---------|-------------|
| **GraphNode** | A project-relative path representing a source file (`kind: "file"`) or a non-source import target (`kind: "asset"`). |
| **GraphEdge** | A directed edge, classified `imports`, `asset`, or `unresolved`, carrying an `importKind` (`TranspilerImportKind`, `UNKNOWN_IMPORT_KIND`, or `TYPE_ONLY_IMPORT_KIND`). |
| **GraphData** | The in-memory graph: `nodes`/`edges`, plus optional `symbols`/`calls` (tree-sitter layer) and `wikiPages`/`describes` (wiki layer). |
| **SymbolNode** / **CallEdge** | A named declaration and a call/defines relationship between declarations, supplied by tree-sitter enrichment. |
| **WikiPageNode** / **DescribesEdge** | A wiki page and the page→file relation that documents it, supplied by the wiki layer; `DescribesOrigin` records whether the relation came from frontmatter, related-code, or key-files. |
| **FileFingerprint** | A per-file content hash + mtime written to `storage/build-manifest.json` by the wiki layer, for a future incremental rebuild. |
| **GdgraphConfig** | Typed configuration for affected-query depth, repomap settings, and tree-sitter settings. |
| **AffectedResult** / **RankedDependent** | `computeAffected`'s output: one-hop dependency/dependent sets plus a hop- and fan-in-ranked blast radius. |
| **RepomapEntry** / **RepomapResult** | A ranked, optionally "required" repomap row, and the budget-fitted result (`omittedOptional`, `overflow` when even the required set does not fit). |
| **StalenessCheck** | `checkGraphStaleness`'s tri-state (`fresh`/`stale`/`unknown`) result with human-readable reasons. |
| **Capability seam** | The integration point with `src/capability` for resolving the tree-sitter adapter at runtime; enrichment is skipped when unavailable. |
| **GdgraphService** | The transport-independent facade for build, query, affected, repomap, and graph-loading, used by `src/commands` and `src/mcp`. |
| **FindOutcome** | `findCandidates`' result: ranked `files` and `symbols`, the query terms, the terms too common to count, and a retrieval `code` with a reason and next actions. |
| **DanglingEdge** | An `unresolved` import edge reported by `getDanglingEdges`; the answer to "this file imports something that does not exist", which `affected` and `orphans` deliberately do not give. |
| **UnknownGraphTargetError** | Thrown by the service's `affected()` when the resolved target is not a node, so an unindexed path is not mistaken for an indexed file with no edges. |

## Main flows

### Build a graph

```text
CLI: keryx gdgraph build
  → GdgraphService.build(cwd)
    → buildGraph(cwd)
      - collectSourceFiles walks TS/JS/Java/Python source
      - extractImportRecords: Bun's transpiler + regex fallback (TS/JS), regex only (Java/Python)
      - Per-language ImportResolver resolves each specifier
      - writeGraph/writeSummary: nodes.jsonl, edges.jsonl, module-map.json, summary.md
    → enrichBuildWithSymbols (./enrich.ts, when the treesitter capability is available)
      - Write symbols.jsonl and calls.jsonl
    → enrichBuildWithWikiLayer (./wiki-layer.ts, when the wiki is readable)
      - Write wiki-pages.jsonl, describes.jsonl, build-manifest.json
```

### Query affected files

```text
CLI: keryx gdgraph affected <file>
  → GdgraphService.affected(cwd, target)
    → loadGdgraphConfig for the default depth
    → loadGraph(cwd)
    → resolveGraphTarget(graph, target) — exact match, then boundary-aware suffix match
    → computeAffected(graph, resolvedTarget, { depth }) — BFS over reverse-dependent edges
    → throws UnknownGraphTargetError if the resolved target is not a node in the graph
```

### Find seed files for a question

```text
CLI or MCP: gdgraph find "<words>"
  → loadGraph(cwd)
  → findCandidates(graph, query)
    - tokenize the query, weight each term by rarity across file paths
    - rank files (and symbols, when the symbol layer exists); break ties by fan-in
    - return FindOutcome with a code, reason and next actions
  → pick a file, then run affected <file> for its blast radius
```

### Find cycles or orphans

```text
CLI: keryx gdgraph query cycles|orphans
  → GdgraphService.query(cwd, "cycles"|"orphans")
    → loadGraph(cwd)
    → getCycles (DFS over "imports" edges, excluding dynamic-import/type-only) or
      getOrphans (nodes with no resolved inbound/outbound edge, minus bunfigPreloadRoots)
```

---

<!-- keryx:reference:begin v=1 hash=d9ac0ee6f040eb18ff50b097cd8d2b0a35842c7ba73714961c0618d735bb7cbc -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `GraphNode`
- `TranspilerImportKind`
- `UNKNOWN_IMPORT_KIND`
- `TYPE_ONLY_IMPORT_KIND`
- `ImportKind`
- `GraphEdge`
- `GraphData`
- `SymbolKind`
- `SymbolNode`
- `CallEdge`
- `SymbolLayer`
- `DescribesOrigin`
- `WikiPageNode`
- `DescribesEdge`
- `WikiLayer`
- `FileFingerprint`
- `loadGraph` (function)
- `getPagesDescribing` (function)
- `getFilesDescribedBy` (function)
- `getOrphans` (function)

### Key files

- `src/gdgraph/types.ts` - imported by 63, imports 0
- `src/gdgraph/query.ts` - imported by 26, imports 3
- `src/gdgraph/build.ts` - imported by 16, imports 4
- `src/gdgraph/service.ts` - imported by 7, imports 8
- `src/gdgraph/repomap.ts` - imported by 9, imports 5
- `src/gdgraph/staleness.ts` - imported by 12, imports 2

### Depends on

- `src/lib` - 5 import(s)
- `src/wiki` - 4 import(s)
- `src/gdgraph/treesitter` - 2 import(s)
- `src/forgetting` - 1 import(s)
- `src/capability` - 1 import(s)
- `src/ctx` - 1 import(s)

### Depended on by

- `src/commands` - 18 import(s)
- `src/wiki` - 14 import(s)
- `src/harness/tool` - 9 import(s)
- `src/review` - 7 import(s)
- `src/wiki/freshness` - 7 import(s)
- `src/forgetting` - 5 import(s)

### Dependency basis

- Production imports only: 47 import(s) from test file(s) (e.g. `src/commands/gdgraph-freshness.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 44
- Cross-module imports: 15
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived — regenerated by `keryx wiki collect --force`. Only pages that exist are linked.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/capability](src-capability.md)
- [Module src/gdgraph/treesitter](src-gdgraph-treesitter.md)
- [Module src/commands](src-commands.md)
- [Module src/mcp](src-mcp.md)

## Changelog

- 1.0.3 - Reference refreshed from the code graph (1675e433).
- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- **1.0.1** — Reference refreshed from the code graph (5886c474)
- **1.0.0** — Prose sections enriched by gdwiki enrich workflow
- **0.1.0** — Generated by `keryx wiki collect`
