---
Title: Module src/gdgraph/treesitter
Version: 1.0.2
Type: component
Status: accepted
Summary: "Provides optional TypeScript and JavaScript symbol enrichment for the code graph using web-tree-sitter. Parses source files to extract typed symbol nodes (functions, methods, classes, interfaces) and records call edges between them, with graceful fallback when the runtime is unavailable."
---
# Module src/gdgraph/treesitter

VerifiedAt: 4e80355f1b9fa8576742d151d54397abbd527b38
VerifiedScope: sha256:6ec0f3354d12d15bbde85c75e187ee5a879be69dc9bcf2704cf2594f15e8aee6

## Summary

`src/gdgraph/treesitter` provides optional TypeScript and JavaScript symbol enrichment for the code graph. It depends on `src/assets` and `src/gdgraph` and exposes public symbols for configuring and resolving the tree-sitter capability.

## Overview

The module parses TypeScript, TSX, JavaScript, Java and Python source with `web-tree-sitter` and adds typed symbol nodes and call edges to `src/gdgraph`'s graph. The five grammar languages are the `GrammarLanguage` union in `grammars.ts`. It isolates the optional parser runtime and its WASM grammars behind `src/capability`'s capability seam, so graph construction proceeds without a symbol layer when the runtime, a grammar, or both are unavailable.

`adapter.ts` owns capability resolution, runtime integration, and the per-file parse flow. `extract.ts` walks syntax trees through a minimal `TsNode` interface, keeping extraction logic free of any dependency on the parser package. `grammars.ts` resolves per-language WASM grammar assets through `src/assets`'s resolver.

## How it works

`adapter.ts`'s `createTreesitterSpec` builds the `gdgraph.treesitter` capability spec; `resolveTreesitterCapability` resolves it. It first tries a literal `await import("web-tree-sitter")` — a compiled binary cannot trace the seam's own dynamic `await import(spec.optionalDependency)`, so the literal form is the path that actually bundles the dependency in that build — and only falls back to the generic `resolveCapability` in `src/capability/seam.ts` when that literal import fails (package genuinely not installed).

`TreesitterAdapter.isAvailable()` resolves each configured language's grammar via `grammars.ts`'s `resolveGrammar`/`resolveGrammars` (WASM assets pinned in `.metaproject/assets.lock.json`, verified through `src/assets`'s `resolveAsset`) and loads it through `normalizeParserApi`, a version-tolerant shim over `web-tree-sitter`'s two shipped shapes (0.22's default-exported `Parser` class vs 0.25's named `Parser`/`Language` exports). Each language gets its own `GrammarDiagnosis`: `missing` when the dependency or the grammar asset never resolved, `incompatible` when the asset resolved and verified but the installed runtime refused to load it (an ABI/version mismatch) — two distinct outcomes with two distinct remedies, summarized into one line by `describeGrammarDiagnoses`. The capability is available once at least one language reaches `ok`.

`TreesitterAdapter.run()` then parses each file with the grammar `grammars.ts`'s `grammarForFile` selects by extension, and hands the parsed root to `extract.ts`'s `extractSymbolLayer`. That walk tracks the enclosing class/interface container and nearest enclosing symbol (for call attribution), recognizes functions, arrow/const-assigned functions, methods, classes, and interfaces across the TS/JS/Java/Python node-type sets, and emits a `defines` edge from the file to each symbol. A call is resolved to a same-file symbol by name during this per-file pass — unless the callee's name is one of `BUILTIN_METHOD_NAMES` (the frozen set of `Object`/`Array`/`String`/`Math`/`Map`/`Promise`/`RegExp`/`console`, etc. method names) reached through a receiver other than `this`/`self`/`super`, in which case it is left `unresolved-call` rather than wrongly matched to an unrelated project symbol of the same name. After all files are extracted, `resolveCrossFileCalls` makes one further pass over the aggregated symbols and calls, upgrading an `unresolved-call` to a resolved `calls` edge only when its name maps to exactly one symbol in the whole set; an ambiguous or unmatched name stays unresolved, and any resulting self-edge is dropped.

## Key concepts

- **Symbol node:** A graph node for one extracted declaration (`function`, `method`, `class`, or `interface`). Its id is `<path>#<Container>.<name>`, or `<path>#<name>` with no container. Ids that collide within one file are disambiguated after extraction. A node carries its kind, path, container, start and end line, language, and a rendered signature.
- **Call edge:** A directed relationship: `defines` (file to its symbol, always resolved), `calls` (symbol to a resolved target symbol), or `unresolved-call` (a call whose target could not be identified, carrying the raw callee expression).
- **Built-in method guard (`BUILTIN_METHOD_NAMES`):** A call on a non-self receiver whose method name matches a frozen list of ECMAScript intrinsic / `console` methods is never resolved by name — it stays `unresolved-call` so `x.get(...)` on an unknown receiver is not wrongly matched to an unrelated project symbol named `get`. A bare call, or one on `this`/`self`/`super`, is always eligible for name resolution.
- **Grammar asset / `GrammarDiagnosis`:** A language's WASM grammar, resolved and sha256-verified through `src/assets`. Diagnosis is `ok`, `missing` (never resolved), or `incompatible` (resolved but the runtime rejected it) — distinct outcomes with distinct remedies.
- **Capability seam:** `createTreesitterSpec`/`resolveTreesitterCapability` expose the `gdgraph.treesitter` capability for `src/gdgraph/enrich.ts` to resolve; a compiled-binary fast path tries a literal `import("web-tree-sitter")` before falling back to the generic seam.

## Main flows

### Parse and extract

`TreesitterAdapter.run()` processes input files in path order, selects a parser via `grammarForFile` for each file's language, and parses it. `extractSymbolLayer` walks the resulting root node, collecting symbols and call candidates while tracking enclosing containers/symbols, and returns the per-file, per-file-resolved symbols and call edges (same-file calls resolved by name; others left as `unresolved-call`).

### Resolve calls across files

After every file's `extractSymbolLayer` call, `TreesitterAdapter.run()` passes the aggregated symbols and calls to `resolveCrossFileCalls`. It resolves an `unresolved-call` by name only when that name identifies exactly one symbol across all processed files (skipping names in `BUILTIN_METHOD_NAMES` the same way the per-file pass does); ambiguous or unmatched names remain unresolved, and self-edges are dropped from the final result.

### Check capability availability

`src/gdgraph/enrich.ts`'s `enrichBuildWithSymbols` calls `resolveTreesitterCapability`, which tries the literal `web-tree-sitter` import, then `TreesitterAdapter.isAvailable()`, which resolves grammars and attempts to load each one, recording a `GrammarDiagnosis` per language. If none reach `ok`, `resolveTreesitterCapability` returns `null`, the build logs a single warn-once via `describeGrammarDiagnoses`, and `buildGraph` proceeds without writing `symbols.jsonl`/`calls.jsonl`.

---

<!-- keryx:reference:begin v=1 hash=3c473b1613edead8ebf325e8ce4a87684551955a3a7b664b5570f141982c3bef -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `FileRecord` (interface)
- `BuildInput` (interface)
- `TreesitterAdapterConfig` (interface)
- `GrammarDiagnosisStatus`
- `GrammarDiagnosis` (interface)
- `describeGrammarDiagnoses` (function)
- `createTreesitterSpec` (function)
- `resolveTreesitterCapability` (function)
- `vs`

### Key files

- `src/gdgraph/treesitter/adapter.ts` - imported by 8, imports 5
- `src/gdgraph/treesitter/adapter.test.ts` - imported by 0, imports 6
- `src/gdgraph/treesitter/extract.ts` - imported by 5, imports 1
- `src/gdgraph/treesitter/grammars.ts` - imported by 1, imports 2
- `src/gdgraph/treesitter/builtin-method-calls.test.ts` - imported by 0, imports 2
- `src/gdgraph/treesitter/extract.test.ts` - imported by 0, imports 2

### Depends on

- `src/capability` - 2 import(s)
- `src/gdgraph` - 2 import(s)
- `src/assets` - 2 import(s)

### Depended on by

- `src/gdgraph` - 2 import(s)
- `src/wiki/freshness` - 2 import(s)
- `src/commands` - 1 import(s)

### Dependency basis

- Production imports only: 8 import(s) from test file(s) (e.g. `src/gdgraph/symbols-capability.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 9
- Cross-module imports: 6
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/assets](src-assets.md)
- [Module src/gdgraph](src-gdgraph.md)

## Changelog

- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 1.0.0 - Prose enriched: Overview, How it works, Key concepts, Main flows written from extract.ts and adapter.ts. Status set to accepted.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
