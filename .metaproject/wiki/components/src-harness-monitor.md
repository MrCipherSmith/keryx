---
Title: Module src/harness/monitor
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/monitor` groups 4 file(s). Depends on `src/contracts`. Exposes 8 public symbol(s)."
---

# Module src/harness/monitor

## Summary

`src/harness/monitor` is the pure accounting layer for subagent monitoring. It folds a canonical `agent-event` stream into per-dispatch snapshots, derives deltas between snapshots, and folds the same stream into an orchestrator state.

## Overview

`src/harness/monitor` owns the bookkeeping of subagent dispatches: what each dispatch is doing, what it has consumed, and how that changed between two observations. Its public surface defines the data shapes (`AgentEvent`, `AgentStatus`, `AgentUsage`, `AgentRecord`, `AgentsSnapshot`, `AgentDelta`) and the folds `reduceAgents`, `diffAgents` and `reduceState`. Nothing in the module does I/O or reads a clock: identical event arrays give identical output. [src/commands](src-commands.md) imports `reduceAgents`, and [src/harness/external](src-harness-external.md) imports the `AgentEvent` type in `agent-event-bridge.ts`, so an external child run can be folded by the same code.

## How it works

The module is two folds over one `AgentEvent` stream, plus the shared shapes.

- `reduce.ts` holds the per-dispatch accounting. `reduceAgents` walks the array in order and keys each record by `dispatch_id`; events without one are run-level and create no record. `dispatch_created` sets `running`, `dispatch_completed` sets `done`, `dispatch_blocked` sets `blocked`, and `validation_failed` or `run_failed` sets `failed`. Terminal statuses (the `TERMINAL` set, `reduce.ts:65`) are never overwritten. `model`, `source` and `budgetRemaining` are copied from any event's `data` that carries them, and usage tokens are added only from samples marked `exact: true`. Records are returned sorted by `dispatchId`.
- `diffAgents` compares two snapshots by `dispatchId`. A dispatch present only in the newer snapshot gives `spawned`; one present only in the older gives `idle`; one whose status changed gives its new status, unless that status is `unknown`. Deltas are sorted by `dispatchId`.
- `reduce-state.ts` folds the same events into an `OrchestratorState` (run status and plan steps). `initialOrchestratorState(meta)` builds the start value, and `applyEvents` is a left fold that copies its input before applying each event. `reduceState(events, meta)` is `applyEvents(initialOrchestratorState(meta), events)`; it does not call `reduceAgents`. Steps stay in first-seen dispatch order.

Both folds guard against regressions: `reduce.ts` keeps terminal dispatch statuses, and `reduce-state.ts` keeps terminal run statuses (`RUN_TERMINAL`) and terminal step statuses (`STEP_TERMINAL`).

## Key concepts

- **AgentEvent**: one event from the `agent-event` stream: `run_id`, `event_id`, an optional `dispatch_id`, a `type` from a fixed union of ten values (for example `dispatch_created`, `dispatch_completed`, `validation_failed`, `artifact_written`, `question_asked`), optional `data`, and `timestamp_utc`. Types that do not change status still create a record when they carry a `dispatch_id`.
- **AgentStatus**: the folded state of one dispatch: `running`, `done`, `blocked`, `failed` or `unknown`. `unknown` is the state of a dispatch that has produced only events with no status change so far.
- **AgentUsage**: input and output token totals plus an `exact` flag. Only exact samples are summed; the first inexact sample clears `exact`, and its tokens are not added.
- **AgentRecord**: the folded record for one dispatch (`dispatchId`, `status`, optional `model`, `source`, `budgetRemaining`, and `usage`).
- **AgentsSnapshot**: `runId` (taken from the first event) and the records sorted by `dispatchId`.
- **AgentDelta**: one change between snapshots. `kind` is `spawned` or `idle`, or the dispatch's new status (`running`, `done`, `blocked` or `failed`).
- **OrchestratorState, OrchestratorStep, RunStatus, StepStatus**: the run-level view in `reduce-state.ts`. `RunStatus` is `pending`, `in_progress`, `completed`, `blocked` or `failed`; `StepStatus` adds `skipped` to the step values.

## Main flows

### Snapshot reduction

1. A caller passes a chronologically ordered `AgentEvent` array to `reduceAgents`.
2. Each event with a `dispatch_id` creates or updates that dispatch's record, and the switch maps its `type` to a status as described above. `dispatch_created` on a record already `done`, `blocked` or `failed` leaves the status unchanged.
3. Model, source and budget are read from `data`, and `data.usage` is summed only when `exact` is `true`.
4. The function returns an `AgentsSnapshot` with records sorted by `dispatchId`.

### Change detection

1. A caller holds a previous and a current `AgentsSnapshot` and calls `diffAgents(prev, next)`.
2. A dispatch present only in `next` yields `spawned`. A dispatch present only in `prev` yields `idle`, meaning it stopped reporting. A dispatch present in both yields its new status when that status changed and is not `unknown`.
3. The caller receives the `AgentDelta` list, sorted by `dispatchId`.

### Orchestrator state fold

1. `reduceState(events, meta)` starts from `initialOrchestratorState(meta)` and folds the events through `applyEvents`.
2. `run_started` raises the run to `in_progress`, `run_completed` to `completed`, and `run_failed` to `failed`. A `dispatch_created` event creates or updates the step for its `dispatch_id`, takes the skill from `data.skill` or `data.target_skill` (default `subagent`), and sets `plan.current_step`. A run in `completed` or `failed` stays there (`RUN_TERMINAL`), and a step in `completed`, `blocked`, `failed` or `skipped` is never downgraded (`STEP_TERMINAL`).
3. `artifact_written` adds an artifact once per `path`, with `kind` from `data` (default `custom`). The result is a new state object; the input state and event array are not changed.

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `AgentEvent`
- `AgentStatus`
- `AgentUsage`
- `AgentRecord`
- `AgentsSnapshot`
- `reduceAgents`
- `AgentDelta`
- `diffAgents`

### Key files

- `src/harness/monitor/reduce.ts` - imported by 7, imports 0
- `src/harness/monitor/reduce-state.test.ts` - imported by 0, imports 3
- `src/harness/monitor/reduce-state.ts` - imported by 1, imports 1
- `src/harness/monitor/reduce.test.ts` - imported by 0, imports 1

### Depended on by

- `src/commands` - 1 import(s)
- `src/harness/external` - 1 import(s)

### Dependency basis

- Production imports only: 3 import(s) from test file(s) (e.g. `src/commands/agents.monitor.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 4
- Cross-module imports: 0

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/commands](src-commands.md)
- [Module src/harness/external](src-harness-external.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose enriched to describe public data contracts, reduction/diff helpers, and consumer boundaries.
