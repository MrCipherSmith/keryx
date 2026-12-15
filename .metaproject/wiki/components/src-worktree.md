# Module src/worktree

Version: 0.1.0
Type: component
Status: draft

## Summary

`src/worktree` groups 32 file(s). Depends on `src/lib`, `src/memory`, `src/learning`. Exposes 20 public symbol(s).

## Overview

`src/worktree` owns the lifecycle of keryx-managed linked git worktrees: creating one, preparing it so an agent can work in it, promoting what it learned, and removing it. A new worktree has no Metaproject, env files, dependency directories, ports or memory index, so `create` always runs `prepare` and binds the worktree to the project's Metaproject before anything else.

## How it works

`index.ts` re-exports the public functions; the `keryx worktree` commands in `src/commands` call them. The lifecycle is split by file:

- `create.ts` (`createWorktree`) validates the name and branch, resolves the base (`DEFAULT_BASE`, `origin/main` by default), runs `git worktree add`, then calls `prepareWorktree`. A failed prepare keeps the worktree and reports `prepare.ok === false`.
- `prepare.ts` (`prepareWorktree`) refuses the main checkout and runs `PREPARE_STEPS` in order: `metaproject`, `env`, `deps`, `ports`, `indexes`. A failing step is recorded and the remaining steps still run. Outcomes are written to `prepare.json` in the worktree's git directory.
- Step modules: `metaproject.ts` (`bindMetaproject`), `env-files.ts` (`copyEnvFiles`), `deps.ts` (`prepareDependency`), `ports.ts` (`allocatePorts`, `releasePorts`) and `memory/service` for the index. Only the `memory` index is rebuilt; other names are reported as skipped.
- `checkout.ts` labels each worktree with a UUID v4 `checkoutId`, stored in `keryx/checkout.json` under the worktree's git directory. `isMainCheckout` tells the main checkout apart by comparing its git directory with the common one.
- `promote.ts` (`listUnpromoted`, `promoteWorktree`) copies memory entries that exist only in the worktree into the user memory root, under a lock file, and never overwrites an existing entry. Learning patterns go through `promotePattern`, which needs a `confirm` callback; without one the entry is skipped. `PROMOTE_STORES` lists the two stores, `memory` and `learning`.
- `remove.ts` (`removeWorktree`) refuses a dirty or unpromoted worktree unless forced, releases its ports, and removes the worktree with `git worktree remove`. It deletes the branch with `git branch -d` only, so unmerged commits survive even under `--force`. A worktree whose directory or `.git` entry is already gone is pruned instead.
- `git.ts` lists git subcommands the module must not run: `FORBIDDEN_GIT_SUBCOMMANDS` (`stash`, `add`, `commit`, `push`).

## Key concepts

- **Checkout label.** The `checkoutId` in `keryx/checkout.json`. It names the worktree for ports and diagnostics and is not an access identity.
- **Metaproject binding.** `MetaprojectBinding` takes one of three states: `own` (the project tracks `.metaproject`), `copied` (the main checkout's copy was taken, with its `source`), or `none`. The binding is recorded in `keryx/metaproject.json`.
- **NOT_BOUND.** Top-level Metaproject entries that are a checkout's own working state: `reviews`, `data`, `runtime`, `reports`, `jobs`, `workspaces` and `health`. They are never copied into a worktree.
- **Prepare step and state.** `PrepareStep`, `PrepareReport` and `PrepareState`. The report names what was done and never carries file contents.
- **Port journal.** `worktree-ports.jsonl` under the common git directory holds one `PortRecord` per allocation. A record whose checkout label no longer exists counts as released.
- **Detached worktree.** Created with `--detach` at one base commit, with no branch. Used to read or test a single commit.
- **Promote store.** `PROMOTE_STORES` is `memory` or `learning`. Promotion copies work out of the worktree before removal.

## Main flows

1. **Create.** `createWorktree` runs `git rev-parse --verify` on the base, then `git worktree add --no-track -b <branch>` (or `--detach`, or an existing branch). It calls `realpath` on the new path and passes the path to `prepareWorktree`.
2. **Prepare.** `prepareWorktree` takes the worktree's label with `ensureCheckout`, then runs each requested step. `bindMetaproject` copies the main checkout's Metaproject when the project does not track one, because a symlink would fail the containment check that keeps file tools inside their project. Each step's outcome is merged into `prepare.json`.
3. **Remove.** `removeWorktree` matches the name against the linked worktrees from `git worktree list --porcelain`, refuses the worktree it runs in and the main checkout, and then checks for unsaved changes and unpromoted memory or learning entries (`listUnpromoted`, `hasUnsavedChanges`). It throws `WorktreeRemoveRefusal` with a reason of `dirty` or `unpromoted` unless `force` is set. Then it runs `git worktree remove --force`, releases the worktree's ports by its checkout label, and, unless `keepBranch` is set, deletes its branch with `git branch -d`. A kept branch reports its tip SHA in `branchTip`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `ensureCheckout`
- `readCheckout`
- `isMainCheckout`
- `listLiveCheckoutIds`
- `loadWorktreeConfig`
- `WorktreeConfigError`
- `WORKTREE_CONFIG_PATH`
- `resolveWorktreeContext`
- `createWorktree`
- `DEFAULT_BASE`
- `prepareWorktree`
- `readPrepareState`
- `PREPARE_STEPS`
- `allocatePorts`
- `readWorktreeEnv`
- `releasePorts`
- `listUnpromoted`
- `promoteWorktree`
- `PROMOTE_STORES`
- `removeWorktree`

### Key files

- `src/worktree/git.ts` - imported by 16, imports 1
- `src/worktree/prepare.ts` - imported by 9, imports 8
- `src/worktree/test-support.ts` - imported by 16, imports 1
- `src/worktree/create.ts` - imported by 11, imports 4
- `src/worktree/ports.ts` - imported by 8, imports 5
- `src/worktree/promote.ts` - imported by 6, imports 7

### Depends on

- `src/lib` - 9 import(s)
- `src/memory` - 4 import(s)
- `src/learning` - 2 import(s)

### Depended on by

- `src/commands` - 9 import(s)
- `src/harness/child` - 2 import(s)
- `src/review` - 2 import(s)
- `src/ctx` - 1 import(s)
- `src/harness/external` - 1 import(s)
- `src/harness/probe` - 1 import(s)

### Dependency basis

- Production imports only: 20 import(s) from test file(s) (e.g. `src/capability/external-agents-managed.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/worktree/index.ts`

### Graph signals

- Files: 32
- Cross-module imports: 15

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/memory](src-memory.md)
- [Module src/learning](src-learning.md)
- [Module src/commands](src-commands.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/review](src-review.md)
- [Module src/ctx](src-ctx.md)
- [Module src/harness/external](src-harness-external.md)

## Changelog

- 0.1.0 - Generated by `keryx wiki collect` at 2026-12-14T15:50:25.782Z. Prose sections are drafts for the gdwiki enrich workflow.
