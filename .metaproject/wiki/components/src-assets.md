---
Title: Module src/assets
Version: 1.0.2
Type: component
Status: accepted
Summary: ""
---
```markdown
---
Title: Module src/assets
Version: 1.0.1
Type: component
Status: accepted
Summary: Manages the complete asset lifecycle for keryx: pinned provenance via a committed lockfile, local resolution with sha256 verification, on-demand network pull, and grammar seeding. Groups 8 files, depends on `src/lib`, and exposes 13 public symbols.
---
# Module src/assets

VerifiedAt: 4e80355f1b9fa8576742d151d54397abbd527b38
VerifiedScope: sha256:d1f3b373c3de99dd9dc1b0308cf9303d70184190984d6292aff2d6d494796262

## Summary

`src/assets` manages the complete asset lifecycle for keryx: pinned provenance via a committed lockfile, local resolution with sha256 verification, on-demand network pull, and seeding of well-known grammar entries. It groups 8 files, depends on `src/lib`, and exposes 13 public symbols. The module surfaces a single shared subcommand (`assets list | verify | pull`) that any opt-in module mounts on its own CLI surface.

## Overview

`src/assets` manages the asset lifecycle for keryx. A committed lockfile pins each asset's URL, version and sha256, local resolution checks bytes before use, and the one network path, `pullAsset`, verifies a download before writing it. The module exposes a single subcommand, `assets list | verify | pull`, that opt-in modules mount on their own CLI, and the default code path opens no socket. It also seeds the tree-sitter grammar entries that `gdgraph symbols enable` needs.

## How it works

`lock.ts` reads `.metaproject/assets.lock.json`. `normalizeLock` coerces malformed input to a safe shape without throwing, `loadAssetsLock` reads the file, and `registryFromLock` projects it into the runtime `AssetRegistry`, which carries an optional per-id `path` override.

`resolver.ts` checks two candidate paths for an asset id: the registry's `path` override, then the cache file from `cacheAssetPath`. The cache lives under `assetCacheDir()`, which uses `KERYX_ASSET_CACHE` when it is set and `~/.cache/keryx/assets` otherwise. `resolveAsset` hashes each existing candidate, returns the first one whose sha256 matches as a `ResolvedAsset`, and skips a mismatched file. It returns `null` when no candidate verifies, so the caller takes its deterministic fallback.

`pull.ts` holds `pullAsset`, the only network path in `src/assets`. It fetches the pinned URL through an injectable `AssetFetcher`, hashes the bytes, and throws without writing anything on a mismatch. A verified download is written to the cache and returned as a `ResolvedAsset`.

`seed.ts` adds the five tree-sitter grammar entries in `GRAMMAR_ASSETS` to the lock. `mergeGrammarAssets` only adds missing ids, so existing entries are kept unchanged. `seedAssetsLock` writes the file when the merge changed something or when the file did not exist. A malformed lock is treated as empty.

`command.ts` (`runAssetsSubcommand`) ties these together as a function of `(cwd, module, args)` that returns an exit code and output lines, so it can be tested without a network.

## Key concepts

- **Asset id**: a `^[a-z0-9-]+$` string that identifies an asset across the lock, registry, cache and CLI.
- **`assets.lock.json`**: the committed provenance record at `.metaproject/assets.lock.json`. Each resolvable asset appears here with its pinned sha256, URL, version and byte size.
- **`AssetLockEntry` / `AssetsLock`**: the on-disk lockfile types. `normalizeLock` maps unknown JSON onto them.
- **`AssetRegistryEntry` / `AssetRegistry`**: the in-memory projection of the lock that the resolver reads. It adds the optional `path` override.
- **Resolution candidates**: the per-id `path` override first, then the cache file. Each is verified by sha256, and a checksum mismatch causes the candidate to be skipped. A `null` result means the caller should use its fallback.
- **`ResolvedAsset`**: the resolver's return value, carrying the on-disk path, the verified sha256 and `verified: true`.
- **`AssetFetcher`**: the injectable fetch function in `pull.ts`. It separates the network from the hash-and-write logic, so tests run without a socket.
- **Grammar seed**: the five pinned tree-sitter grammar entries in `GRAMMAR_ASSETS` that `seedAssetsLock` merges into the lock.

## Main flows

**`assets list`: show each declared asset.** `runAssetsSubcommand` loads the lock with `loadAssetsLock`, builds the registry with `registryFromLock`, and calls `resolveAsset` for each id in sorted order. Each id is printed as `resolved` or `missing`. A checksum mismatch also resolves to nothing. **`assets verify`** runs the same check and prints `verified` or `unverified`, and it exits 1 when any asset fails.

**`assets pull <id>`: download, verify and cache.** `runAssetsSubcommand` hands the id to `pullAsset`, which looks up the pinned entry, calls the fetcher for the pinned URL, and hashes the bytes. A mismatch throws and nothing is written. On a match the bytes are written to the cache directory and the output reports the path. This is the only network path in `src/assets`.

**Grammar seeding.** `seed.ts` describes its seeding as the step that lets `keryx gdgraph symbols enable` and then `keryx gdgraph assets pull` fetch and verify real grammars. `seedAssetsLock` reads the existing lock, treats malformed input as empty, merges in the `GRAMMAR_ASSETS` entries, and writes the file only when the merge changed it or the file did not exist.

---

<!-- keryx:reference:begin v=1 hash=468a5189c4b18bc9aa6d2c0853faf3297b9e11334567855f858b0fee7e31d369 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `AssetLockEntry` (interface)
- `AssetsLock` (interface)
- `AssetRegistryEntry` (interface)
- `AssetRegistry` (interface)
- `EMPTY_LOCK`
- `lockPath` (function)
- `normalizeLock` (function)
- `loadAssetsLock` (function)
- `registryFromLock` (function)
- `validateAssetsLock` (function)
- `ResolvedAsset` (interface)
- `assetCacheDir` (function)
- `cacheAssetPath` (function)
- `sha256File` (function)
- `sha256Bytes` (function)
- `resolveAsset` (function)

### Key files

- `src/assets/lock.ts` - imported by 6, imports 2
- `src/assets/resolver.ts` - imported by 5, imports 2
- `src/assets/command.ts` - imported by 3, imports 3
- `src/assets/pull.ts` - imported by 3, imports 2
- `src/assets/seed.ts` - imported by 3, imports 2
- `src/assets/resolver.test.ts` - imported by 0, imports 3

### Depends on

- `src/lib` - 5 import(s)

### Depended on by

- `src/commands` - 4 import(s)
- `src/capability` - 2 import(s)
- `src/gdgraph/treesitter` - 2 import(s)

### Graph signals

- Files: 8
- Cross-module imports: 5
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)
- [Module src/capability](src-capability.md)
- [Module src/gdgraph/treesitter](src-gdgraph-treesitter.md)

## Changelog

- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 1.0.0 - Prose sections enriched by gdwiki enrich workflow (Overview, How it works, Key concepts, Main flows).
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
```
