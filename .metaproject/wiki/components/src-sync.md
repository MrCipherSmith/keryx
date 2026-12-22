---
Title: Module src/sync
Version: 1.0.3
Type: component
Status: accepted
Summary: "Tracks the freshness of derived artifacts against git state and manages advisory sync hooks. Groups 5 files, depends on src/lib, and exposes 15 public symbols."
---
# Module src/sync

VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:62c2b11de5c8af27969e5ffbe34783cf1da2eae4bf0bd78ee2fcd1273a24ab9f

## Overview

`src/sync` is the incremental-rebuild layer that tracks whether derived artifacts — the code graph, wiki, and memory — are current with respect to git state. It records the commit a module was last built from, and later compares that commit against the working tree to identify what changed. It also installs `post-merge`/`post-checkout` git hooks that report a sync may be needed; the hooks only advise, they never block a git operation or run a heavy rebuild on their own.

## How it works

- **`provenance.ts`** reads and writes `.provenance.json` files under `.metaproject/data/<module>/` (`provenancePath`). A `Provenance` record is `{ commit, branch, builtAt }`. `recordProvenance` stamps a module with the current `gitHead` (commit + branch); `readProvenance` loads and sanity-checks a record (the `commit` must be 4 to 64 hex characters) and returns `null` if it is missing or malformed. Git itself is run through `gitCmdResult`/`gitCmd`, which spawn `git` directly and distinguish a spawn failure from a non-zero exit from a successful-but-empty result; `resolveGitHead` and `findGitEntry` further separate "no repository" from "a repository is present but git could not answer" (an unborn repo with no commits, a corrupted object store, and so on). When the project is not a git repository, provenance operations return `null`, so callers fall back to a full rebuild.
- **`diff.ts`** computes what changed since a recorded commit. `diffSince` runs `git diff --name-status` against the base commit (via `gitCmd`) and hands the output to `parseNameStatus`, which turns each line into a `SyncDiff` of `added`/`modified`/`deleted` paths: a rename (`R...`) becomes a delete of the old path plus an add of the new one, a copy (`C...`) becomes an add of the new path, everything else (`M`, `T`, `U`, …) is a modification. `codeOnly` filters a `SyncDiff` down to paths matching the `CODE_EXT` extension list (TS/JS variants, Python, Go, Rust, Java, and more) via `isCodeFile`; `emptyDiff` and `totalChanges` are small helpers for an empty diff and its total change count.
- **`hooks.ts`** installs or removes a managed shell block in the `post-merge` and `post-checkout` hooks (`SYNC_HOOKS`), located through `resolveGitHooksRoot` from `src/lib/git-hooks.ts`. Each block is delimited by `# keryx:keryx-sync:begin` / `# keryx:keryx-sync:end` markers; `writeManagedHook` replaces an existing block in place or appends a new one, preserving any hook content outside the markers, and `stripManagedHook` removes just that block. The installed hook body runs `keryx sync` and always returns success, so a sync failure never fails the git operation; `post-checkout` additionally skips file-only checkouts (its third argument must be `"1"`). `installSyncHooks`/`uninstallSyncHooks` also manage a `commit-msg` hook through `src/lib/managed-git-hook.ts`'s `applyCommitMsgHookSetting`/`removeCommitMsgHookOrWarn`.

The module's three `*.test.ts` files cover name-status parsing (including renames and copies) and hook install/remove behavior, including preservation of unrelated hook content.

## Key concepts

- **Provenance** — The `Provenance` interface records the commit, branch, and build time associated with a generated artifact.
- **Synced modules** — `SyncedModule` identifies modules with provenance records: `gdgraph`, `gdwiki`, and `memory`. `SYNCED_MODULES` provides the list.
- **Sync diff** — `SyncDiff` represents added, modified, and deleted paths between a recorded commit and the current working tree. Renames appear as a delete-and-add pair; copies appear as additions.
- **Managed hook block** — Begin and end markers delimit the section owned by keryx. Install and uninstall operations act on that section while preserving other hook content.
- **Advisory sync** — Hooks surface potential drift without performing a heavy rebuild. A developer can run `keryx sync --apply` to reconcile artifacts.

## Main flows

### Recording provenance

After a module finishes rebuilding, a caller can use `recordProvenance` to save its build state.

1. `gitHead` obtains the current commit SHA and branch name.
2. The values are combined with the build timestamp into a `Provenance` record.
3. The record is written to the module’s `.provenance.json` file.

If the project is not a git repository, the git-state lookup returns `null` and no provenance file is written.

### Finding changes since a build

A sync caller can use the saved provenance to identify paths that have changed.

1. `readProvenance` loads the module’s record.
2. The caller passes its commit to `diffSince`.
3. `diffSince` compares that commit with the current working tree and parses the name-status output into a `SyncDiff`.
4. Callers can use `codeOnly` to exclude paths that do not match the source-code filter.

### Managing git hooks

`installSyncHooks` installs managed blocks in the `post-merge` and `post-checkout` hooks (`writeManagedHook`), replacing an existing `# keryx:keryx-sync:begin`/`end` block or appending one, preserving content outside the markers, then applies the project's `commit-msg` hook setting. The generated block runs `keryx sync` and returns success so that sync-hook failures do not interrupt the git operation. `uninstallSyncHooks` is the inverse: it strips the managed blocks (`stripManagedHook`) and removes the managed `commit-msg` hook.

`uninstallSyncHooks` removes the managed blocks while leaving unrelated hook content intact.

---

<!-- keryx:reference:begin v=1 hash=101da28fd8956e69027c3956f44756f045a4e217cc0a5f15a24967299f73f199 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `Provenance` (interface)
- `SYNCED_MODULES`
- `SyncedModule`
- `provenancePath` (function)
- `GitCmdResult`
- `gitCmdResult` (function)
- `gitCmd` (function)
- `gitHead` (function)
- `GitHeadResolution`
- `findGitEntry` (function)
- `resolveGitHead` (function)
- `recordProvenance` (function)
- `readProvenance` (function)
- `SyncDiff` (interface)
- `isCodeFile` (function)
- `emptyDiff` (function)
- `totalChanges` (function)
- `parseNameStatus` (function)
- `diffSince` (function)
- `codeOnly` (function)

### Key files

- `src/sync/provenance.ts` - imported by 24, imports 1
- `src/sync/diff.ts` - imported by 3, imports 2
- `src/sync/hooks.ts` - imported by 2, imports 2
- `src/sync/diff.test.ts` - imported by 0, imports 1
- `src/sync/hooks.test.ts` - imported by 0, imports 1
- `src/sync/provenance.test.ts` - imported by 0, imports 1

### Depends on

- `src/lib` - 4 import(s)

### Depended on by

- `src/commands` - 6 import(s)
- `src/wiki/freshness` - 2 import(s)
- `src/wiki` - 2 import(s)
- `scripts/benchmark` - 1 import(s)
- `src/gdgraph` - 1 import(s)

### Dependency basis

- Production imports only: 13 import(s) from test file(s) (e.g. `src/commands/gdgraph.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 6
- Cross-module imports: 4
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived links, regenerated by `keryx wiki collect --force`:

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)
- [Module src/wiki](src-wiki.md)

## Changelog

- 1.0.3 - Reference refreshed from the code graph (1675e433).
- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 1.0.0 - Prose sections enriched by gdwiki enrich workflow (2026-07-10). Status promoted to accepted.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
