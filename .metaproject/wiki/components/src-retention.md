---
Title: Module src/retention
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/retention` groups 7 file(s). Depends on `src/lib`. Exposes 15 public symbol(s)."
---
```markdown
---
Title: Module src/retention
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/retention` groups 7 file(s). Depends on `src/lib`. Exposes 15 public symbol(s)."
---

# Module src/retention

## Summary

`src/retention` owns the policy and filesystem seam for bounding two kinds of content that grow under `.metaproject/` without limit: the gdctx raw and artifact stores, and the refused-write conflict sidecars kept per workspace. It defines what a retention target is, the age and byte limits applied to each, and a sweep engine that reports every target as `ok`, `incomplete` or `empty` rather than folding failures into a clean result.

## Overview

`src/retention` bounds two stores under `.metaproject/` that grow without limit: the gdctx raw and artifact directories, and the `*-write-conflicts` directories under `.metaproject/workspaces/`. The module owns the policy, the discovery of targets and the removal. Each sweep reports every target as `ok`, `incomplete` or `empty`. A failure is never reported as a clean result.

## How it works

The module has four files.

- `fs-deps.ts` defines `RetentionFsDeps` (`readdir`, `statEntry`, `remove`), the only way sweep code touches the filesystem. `defaultFsDeps` uses `node:fs/promises`. A test can pass a fake that throws, which makes a store unreadable without depending on OS permissions.
- `policy.ts` holds the limits and discovery. `gdctxTargets` returns the two fixed gdctx targets. `discoverOwnerConflictTargets` finds `*-write-conflicts` directories under `workspaces/<id>/`. A missing `workspaces/` is not an issue. Any other unreadable path goes into `issues`. `discoverTargets` combines both sets.
- `sweep.ts` is the one place that decides eligibility. `sweepTarget` lists a directory, stats each entry and sorts oldest first. It selects entries older than `maxAgeDays` with reason `age`, then evicts the oldest survivors with reason `bytes-cap` until the total fits. A dry run makes the same decisions and reports `would-remove`. Otherwise each selected entry goes to `deps.remove`. `sweepAll` runs a list of targets, and `sweepProject` adds discovery. A discovery issue makes the report `incomplete`.
- `auto-sweep.ts` runs the same policy over the gdctx targets only, from the ctx write path. It runs at most once per `AUTO_SWEEP_INTERVAL_MS`, which is 24 hours. Its state lives in `last-auto-sweep.json` and an exclusive `last-auto-sweep.claim` file.

## Key concepts

- **RetentionUnit**: `file` or `directory`. A directory target sweeps a whole subdirectory, and its size is the recursive total.
- **RetentionEntryStat**: `bytes` and `mtimeMs`, the two facts the policy uses.
- **RetentionTarget**: `id`, `label`, `dir`, `unit`, `maxAgeDays` and `maxBytes`.
- **TargetDiscoveryResult**: `targets` and `issues`, kept apart so "nothing found" cannot be mistaken for "could not look".
- **SweepEntryOutcome and TargetSweepStatus**: an entry ends `removed`, `would-remove`, `kept` or `remove-failed`. A target ends `ok`, `incomplete` or `empty`, with `reasons` whenever it is not `ok`. `discoveryIssues` make the whole report `incomplete`. `scopeNote` states what the sweep does not touch.
- **describeError**: returns the Node error `code` when there is one, such as `EACCES`, and the message otherwise.

| Constant | Value | Applies to |
|----------|-------|------------|
| `DEFAULT_MAX_AGE_DAYS` | 14 | gdctx raw and artifacts |
| `GDCTX_RAW_MAX_BYTES` | 200 MiB | gdctx raw |
| `GDCTX_ARTIFACTS_MAX_BYTES` | 50 MiB | gdctx artifacts |
| `OWNER_CONFLICT_MAX_AGE_DAYS` | 30 | owner write-conflict directories |
| `OWNER_CONFLICT_MAX_BYTES` | 20 MiB | each owner write-conflict directory |

## Main flows

### 1. Discover targets

`discoverTargets` joins the gdctx pair from `gdctxTargets` with the results of `discoverOwnerConflictTargets`. An unreadable `workspaces/`, or an unreadable workspace under it, adds an issue, and discovery continues with the rest.

### 2. Sweep one target

`sweepTarget` stats each entry. An entry that cannot be stat'ed marks the target `incomplete` and is skipped. A failed removal is recorded as `remove-failed`, and the loop continues. An entry already gone when removal runs counts as removed.

### 3. Automatic sweep from the ctx write path

`maybeAutoSweepGdctx` does nothing when `KERYX_RETENTION_AUTO` is `0`, `off` or `false`. A stamp with `startedAtMs` inside the interval throttles the run. A stamp with `completedAtMs: null` still counts as a sweep, because a crashed sweep must not repeat on every write. `claimIsLive` checks the claim's pid with signal 0, so a live sweep is reported `in-progress` and a dead claim is not. Otherwise the process takes the `wx` claim, writes a started-only stamp, runs `sweepAll` over `gdctxTargets` with `dryRun: false`, and writes `completedAtMs` only after the sweep returns. The function does not throw and does not print.

## Reference

### Public API

**Types**
- `RetentionUnit`
- `RetentionEntryStat` (interface)
- `RetentionFsDeps` (interface)
- `RetentionTarget` (interface)
- `TargetDiscoveryResult` (interface)

**Functions**
- `describeError`
- `gdctxTargets`
- `discoverOwnerConflictTargets`
- `discoverTargets`

**Values**
- `defaultFsDeps`
- `DEFAULT_MAX_AGE_DAYS`
- `GDCTX_RAW_MAX_BYTES`
- `GDCTX_ARTIFACTS_MAX_BYTES`
- `OWNER_CONFLICT_MAX_AGE_DAYS`
- `OWNER_CONFLICT_MAX_BYTES`

### Key Files

| File | Imports | Imported By |
|------|---------|-------------|
| `src/retention/fs-deps.ts` | 0 | 8 |
| `src/retention/policy.ts` | 2 | 5 |
| `src/retention/auto-sweep.ts` | 3 | 3 |
| `src/retention/sweep.ts` | 3 | 3 |
| `src/retention/auto-sweep.test.ts` | 3 | 0 |
| `src/retention/sweep.test.ts` | 3 | 0 |

### Dependencies

- **Depends on**: [src/lib](src-lib.md) (3 imports)
- **Depended on by**: [src/commands](src-commands.md) (4 imports), [src/forgetting](src-forgetting.md) (2 imports)

## Related

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)
- [Module src/forgetting](src-forgetting.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 — Initial generation by `keryx wiki collect`; prose enriched from public API, key files, and dependency graph.
```
