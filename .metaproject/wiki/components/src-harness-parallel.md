---
Title: Module src/harness/parallel
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/parallel` plans child tasks into bounded, dependency-ordered waves with budget reservations, then runs those waves through an injected executor. It depends on `src/harness/child` and exposes nine public symbols."
---
```markdown
---
Title: Module src/harness/parallel
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/parallel` plans child tasks into bounded, dependency-ordered waves with budget reservations, then runs those waves through an injected executor. It depends on `src/harness/child` and exposes nine public symbols."
---

# Module src/harness/parallel

## Summary

`src/harness/parallel` plans child tasks into bounded, dependency-ordered waves with budget reservations, then runs those waves through an injected executor. It depends on `src/harness/child` and exposes nine public symbols.

## Overview

`src/harness/parallel` plans child tasks into waves and runs them. A parent describes its children with `dependsOn` edges, budget requests and optional cancellation. `planWaves` turns that into waves: tasks in one wave run concurrently, and waves run in order. Each task gets a budget reservation. `executeWaves` runs a finished plan through a caller-supplied `run` function, so the module starts no children itself.

## How it works

The module has two files. `scheduler.ts` holds the planner, the executor and `WaveExecutionError`. `scheduler.test.ts` pins the behaviour.

Planning (`planWaves`) is synchronous and never calls `run`. It runs in two passes:

1. **Structure.** `computeExcluded` removes every `cancelled` task and every task that transitively depends on one. The rest are released wave by wave. A task is ready only when all its `dependsOn` entries sit in an earlier wave. Ready tasks are sorted by `taskId`, and each wave takes at most `maxConcurrency` of them. If tasks remain but none is ready, the plan is denied as a dependency cycle.
2. **Budget.** The planner folds `inheritBudget`, imported from `../child/isolation`, over the waves in order. It works against a `parentRemaining` value that decrements after each grant, and the value carries across waves. A single breach denies the whole plan, so a partial plan is never returned.

Execution (`executeWaves`) runs waves strictly in order. Within a wave it calls `deps.run` for each task under `Promise.allSettled`, so one rejection does not stop its siblings. If any task in the wave rejected, it throws `WaveExecutionError` once the wave has settled, and no later wave starts. The error carries `waveIndex`, `failedTaskIds`, `causes` and `partialResults`. The module has no retry.

## Key concepts

- **ChildTask**: `taskId`, `dependsOn`, `budgetRequest`, and optional `cancelled` and `modelRequest`. `planWaves` passes `modelRequest` through without reading it.
- **PlanWavesConfig**: `maxConcurrency`, which must be a positive integer, and `parentRemaining`, the budget ceiling for the whole plan.
- **PlanWavesDeps**: holds `idSeq`. It is accepted but unused.
- **Wave**: `taskIds` plus index-aligned `reservations`.
- **PlanWavesResult**: `{ ok: true, waves }` or `{ ok: false, reason }`. A denial carries no waves.
- **WaveExecutorDeps**: the injected `run(task, reservation)`. Ordinary child failures are expected to come back as values, not rejections.
- **WaveExecutionError**: the thrown error. `partialResults` maps each task that succeeded, from earlier waves and from the failing wave, to its result.

## Main flows

1. **Plan.** `planWaves(tasks, config)` rejects a non-positive or non-integer `maxConcurrency`, computes the exclusion set, forms the waves, folds the budget, and returns `Wave[]` or a denial reason. Identical inputs give deep-equal output.
2. **Execute.** `executeWaves(tasks, waves, { run })` looks each `taskId` up in `tasks`. A missing task, or reservations that do not line up with `taskIds`, becomes a rejected task in that wave. On success it returns a `Map` from `taskId` to the value `run` returned. On failure it throws `WaveExecutionError`.

---

## Reference

### Public API

- `ChildTask` (interface)
- `PlanWavesConfig` (interface)
- `PlanWavesDeps` (interface)
- `Wave` (interface)
- `PlanWavesResult`
- `planWaves` (function)
- `WaveExecutorDeps` (interface)
- `WaveExecutionError` (class)
- `executeWaves` (function)

### Key files

| File | Imports | Importers |
|------|---------|-----------|
| `src/harness/parallel/scheduler.ts` | 2 | 5 |
| `src/harness/parallel/scheduler.test.ts` | 2 | 0 |

### Dependency graph

```
src/harness/child
    └── src/harness/parallel
            ├── src/harness
            ├── src/harness/extension
            └── src/commands
```

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/harness/extension](src-harness-extension.md)
- [Module src/commands](src-commands.md)
- [Module src/harness](src-harness.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose enriched from code-graph reference.
```
