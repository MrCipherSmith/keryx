---
Title: Module src/lib
Version: 1.0.3
Type: component
Status: accepted
VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:cda63da37f7899f85bae9feaf383be51fc126eec79d05bfb182879a147e15de7
Summary: `src/lib` groups 11 file(s). Depends on `src/testing`. Exposes 7 public symbol(s).
---
```markdown
---
Title: Module src/lib
Version: 1.0.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:c203ac8829c56db17214c587f16a589ef3199969eddc52435fa3eb0a32254ff4
Summary: `src/lib` groups 11 file(s). Depends on `src/testing`. Exposes 10 public symbol(s).
---

# Module src/lib

## Summary

`src/lib` is the shared utilities layer for keryx. It depends only on the `src/testing` module and is the foundation that all other modules (`src/commands`, `src/gdskills`, `src/security`, `src/health`, `src/memory`, `src/mcp`) build on. It provides safe filesystem operations, JSON I/O, CLI argument parsing, terminal output formatting, shell configuration helpers, and large code-generation templates. The majority of files in this module are dependency leaves with no internal cross-dependencies, making this the stable base of the system.

## Overview

`src/lib` is the shared helper layer that other keryx modules import. `fs.ts` holds the safe-write, lock and lease primitives. `contained-write.ts` writes paths that must stay inside a root, and `maintenance-lock.ts` provides `withMaintenanceLock`. Smaller files cover the keryx config directory (`config-dir.ts`), terminal rendering (`ui.ts`), and JSON and argument parsing (`json.ts`, `args.ts`).

## How it works

### Filesystem writes (`fs.ts`, `contained-write.ts`)

`writeFileAtomic` (`fs.ts:46`) creates the parent directory, writes a uniquely named temp file beside the target, and renames it over the target, so a reader never sees a partial file. It removes the temp file if the write fails. `writeContained` (`contained-write.ts:254`) takes a path relative to a root and writes it the same way. It refuses the write with a `ContainedWriteError` carrying a reason code such as `absolute-path`, `lexical-traversal`, `git-directory`, `escaping-symlink` or `not-contained`. `isPathInside` (`fs.ts:35`) is the plain containment check.

### Locks and leases (`fs.ts`, `file-lock.ts`, `maintenance-lock.ts`)

`withFileLock` (`fs.ts:115`) is async. It takes the lock by creating the lock directory with `mkdir`, then writes an `owner.json` with the pid and a token. When the directory already exists it calls `removeStaleLock`, which uses the staleness and liveness rule (`processIsAlive`, `fs.ts:306`), and retries until `timeoutMs` runs out. `acquireLeaseSync` (`fs.ts:495`) is the synchronous lease variant, which records an owner; `inspectLeaseSync` and `readLeaseOwnerSync` read that owner without taking the lease. `file-lock.ts:215` defines a different synchronous `withFileLock` that works on a lock file, so the two names do not refer to the same function. `withMaintenanceLock` (`maintenance-lock.ts:134`) runs a function under a project's maintenance lock. It is re-entrant within one async context and throws `MaintenanceLockBusyError` when another holder keeps the lock for `waitMs`.

### Paths and output (`config-dir.ts`, `ui.ts`)

`keryxConfigDir` (`config-dir.ts:67`) resolves the keryx config directory. `renderMarkdown` (`ui.ts:153`) renders Markdown for the terminal.

## Key concepts

- **Dependency leaf** — `fs.ts`, `json.ts`, `args.ts` and `config-dir.ts` import nothing else from keryx, so other modules can use them without pulling in the rest of the graph.
- **Atomic write** — a write whose content appears under the target name in one step, because the temp file is renamed onto it.
- **Directory lock** — a lock held by a directory created with `mkdir`. `DEFAULT_LOCK_STALE_MS` (30000 ms) is the default age after which a lock may be reclaimed.
- **Lease** — a lock that records its owner. `LeaseOptions`, `LeaseHandle`, `LeaseOwnership` and `LeaseLiveness` describe it, and `inspectLeaseSync` reads its state.
- **Containment** — a check that a path stays inside a root. `isPathInside` is the plain check, and `writeContained` adds symlink and `.git` refusals.

## Main flows

### Safe file write

1. A caller invokes `writeFileAtomic(filePath, content)` (`fs.ts:46`).
2. It creates the parent directory with `mkdir` (`fs.ts:52`).
3. It writes the content to a temp file beside the target, applying `mode` when one is given.
4. It renames the temp file over the target (`fs.ts:66`, or `renameSync` at `fs.ts:64` when a `signal` is passed), so readers see either the old file or the new one.

### Lock acquisition

1. `withFileLock` (`fs.ts:115`) tries to create the lock directory with `mkdir` (`fs.ts:148`) and writes `owner.json` into it.
2. If the directory already exists, `removeStaleLock` decides whether the holder is gone or stale. If the lock can be reclaimed it is removed, and the attempt is retried until `timeoutMs` (default 5000 ms) runs out, then it throws `Timed out waiting for lock`.
3. The callback runs while the lock is held.

---

<!-- keryx:reference:begin v=1 hash=198d20672d9062eef75c9077db8e42659bb9db23c4207da3a08f7bab3b125d78 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `pathExists` (function)
- `isNotFound` (function)
- `toPosix` (function)
- `isPathInside` (function)
- `writeFileAtomic` (function)
- `DEFAULT_LOCK_STALE_MS`
- `withFileLock` (function)
- `isLockHeld` (function)
- `FileLockRacePoint`
- `processIsAlive` (function)
- `LeaseOwnerBase` (interface)
- `LeaseLiveness`
- `LeaseOptions` (interface)
- `LeaseHandle` (interface)
- `LeaseOwnership`
- `AcquireLeaseResult`
- `LeaseInspection`
- `readLeaseOwnerSync` (function)
- `inspectLeaseSync` (function)
- `acquireLeaseSync` (function)

### Key files

- `src/lib/fs.ts` - imported by 247, imports 0
- `src/lib/config-dir.ts` - imported by 73, imports 0
- `src/lib/args.ts` - imported by 61, imports 0
- `src/lib/shell-config.ts` - imported by 60, imports 1
- `src/lib/contained-write.ts` - imported by 58, imports 1
- `src/lib/json.ts` - imported by 45, imports 0

### Depends on

- `src/harness/tool` - 5 import(s)
- `src/harness/provider` - 4 import(s)
- `src/harness/policy` - 4 import(s)
- `src/rules` - 2 import(s)
- `src/harness/hooks` - 2 import(s)
- `src/gdskills` - 2 import(s)

### Depended on by

- `src/commands` - 242 import(s)
- `src/review` - 45 import(s)
- `src/tui` - 44 import(s)
- `src/gdskills` - 25 import(s)
- `src/integrations` - 25 import(s)
- `src/remote` - 22 import(s)

### Dependency basis

- Production imports only: 263 import(s) from test file(s) (e.g. `src/bundle/external.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 184
- Cross-module imports: 36
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/testing](src-testing.md)
- [Module src/commands](src-commands.md)
- [Module src/gdskills](src-gdskills.md)
- [Module src/security](src-security.md)
- [Module src/health](src-health.md)
- [Module src/memory](src-memory.md)
- [Module src/mcp](src-mcp.md)

## Changelog

- 1.0.3 - Reference refreshed from the code graph (1675e433).
- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 0.1.0 - Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
```
