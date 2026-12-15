---
Title: Module src/job
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/job` owns the job package behind `keryx job`: the persisted `state.json` vocabulary, the phase, step and completion-gate rules, the default plan per intent, and a service that serializes every change to a job package under a file lock and validates it against the job-orchestrator-state schema before writing."
---

# Module src/job

## Summary

`src/job` owns the record of a job package under `.metaproject/jobs/<name>/`. It defines the shared vocabulary of phases, intents, steps, metrics, documents and status reports, the rules that govern their transitions, and the service that writes each change to `state.json` and `journal.md`.

## Overview

`src/job` owns the state of a job package under `.metaproject/jobs/<name>/`. It defines the phases, intents, steps, metrics and documents, the rules for moving between them, and the service that records each change in `state.json` and `journal.md`. Every change goes through one service that holds a per-job file lock and validates the state against the `job-orchestrator-state` schema before writing it. `keryx job status` reads the next open step from disk, so a resuming agent does not depend on memory.

## How it works

The module has five files, each with one job:

- **Contract (`types.ts`)**: the type definitions. Field names are snake_case because the root of `state.json` has `additionalProperties: false`. A step status is stored as `in_progress` and accepted on the command line as `in-progress`.
- **Rules (`machine.ts`)**: pure functions. `PHASE_TRANSITIONS` allows PLAN to EXECUTION and EXECUTION to COMPLETION. `STEP_TRANSITIONS` lists the legal step moves. `isTerminalStep` treats `completed` and `skipped` as terminal, and `failed` is not terminal. `firstOpenStep` and `evaluateJobGate` are here too.
- **Templates (`plans.ts`)**: `defaultPlan(intent)` returns fresh pending steps for `implement`, `analyze`, `review` or `custom`. A conditional step stays in the plan, and one that did not run must be recorded as `skipped`.
- **Persistence (`store.ts`)**: checks the job name against `JOB_NAME_PATTERN` before any path is built. `writeJob` validates the state against the schema loaded through `loadSchema("job-orchestrator-state")` and then writes it atomically. `appendJournal` adds lines to `journal.md`.
- **Service (`service.ts`)**: `createJobService` takes an injected `now`. Each mutation runs through `mutate`, which takes a per-job lock with `withFileLock`, loads the state, applies the change, sets `updated_at`, writes the state, and appends a journal line.

Two behaviours matter. The retry counter lives in `metrics.steps[].retries`, so a loop bound survives a restart: the first attempt leaves it at 0 and each re-entry into `in_progress` adds one. The package moves from PLAN to EXECUTION on the first step change, so status never reports PLAN while work is under way.

## Key concepts

- **JobPhase**: `CONTEXT`, `PLAN`, `EXECUTION` or `COMPLETION`. `init` opens a package in `PLAN`.
- **JobIntent**: `implement`, `analyze`, `review` or `custom`. It selects the default plan, and `parseIntent` treats an absent value as `implement`.
- **JobStep**: `id`, `type`, `agent` and `status`, with optional `depends` and `conditional`. `JobStepStatusFlag` lists the `--status` values the CLI accepts.
- **JobPlan**: the ordered `steps` plus `current_step`, which is the first non-terminal step. Completion removes it.
- **Documents**: `DOCUMENT_TYPES` is `analysis`, `implementation-report`, `review` and `verification-report`. The type is carried in the file name, because the schema types `documents_created` as an array of strings.
- **JobStepMetric**: one row per step with `retries`, `status`, timestamps and `duration_ms`. `total_tokens` is declared in the types, but this module does not write it.
- **JobStatusReport**: what `status` returns, including `nextStep`, `open`, `failed`, `retries` and `documents`.

## Main flows

1. **Initialization.** `init` rejects an existing package directory and parses the intent. It creates `.metaproject/jobs/<name>/`, builds a `JobState` in `PLAN` from `defaultPlan(intent)`, sets `plan.current_step` to the first open step, writes `journal.md`, and then writes `state.json` through `writeJob`.
2. **Step changes.** `step` parses `--status` before it opens the package, so a bad value leaves the disk untouched. Inside `mutate`, `assertStepTransition` checks the move against `STEP_TRANSITIONS`. Re-entering `in_progress` after an earlier start adds a retry. A terminal status or `failed` sets `completed_at` and `duration_ms`. The phase moves to `EXECUTION`, `current_step` is recomputed, and the journal gets a `step:` line with the retry count.
3. **Completion and documents.** `complete` runs `evaluateJobGate` and refuses while any step is open or failed, naming them in the error. Otherwise it moves the package to `COMPLETION` and removes `current_step`. `document` copies the file into the package as `<type><extension>` and records the name once in `documents_created`. `list` skips any package whose `state.json` cannot be read.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `JobPhase`
- `JobIntent`
- `JOB_INTENTS`
- `JobStepStatus`
- `STEP_STATUS_FLAGS`
- `JobStepStatusFlag`
- `DOCUMENT_TYPES`
- `JobDocumentType`
- `JobStep`
- `JobStepMetric`
- `JobIssueRef`
- `JobContext`
- `JobPlan`
- `JobDocumentation`
- `JobMetrics`
- `JobState`
- `JobSummary`
- `JobStatusReport`
- `JobServiceDeps`
- `JobInitInput`

### Key files

- `src/job/types.ts` - imported by 8, imports 0
- `src/job/service.ts` - imported by 2, imports 5
- `src/job/store.ts` - imported by 2, imports 4
- `src/job/job.e2e.test.ts` - imported by 0, imports 5
- `src/job/machine.ts` - imported by 3, imports 1
- `src/job/plans.ts` - imported by 3, imports 1

### Depends on

- `src/lib` - 2 import(s)
- `src/contracts` - 1 import(s)
- `src/gdskills` - 1 import(s)

### Depended on by

- `src/commands` - 3 import(s)
- `src` - 1 import(s)

### Dependency basis

- Production imports only: 5 import(s) from test file(s) (e.g. `src/gdskills/agent-catalogue-xref.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 7
- Cross-module imports: 4

## Related pages

- [Wiki Index](../index.md)
- [Module src/commands](src-commands.md)
- [Module src/gdskills](src-gdskills.md)
- [Module src/lib](src-lib.md)
- [Module src/contracts](src-contracts.md)
- [Module src](src.md)

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/contracts](src-contracts.md)
- [Module src/gdskills](src-gdskills.md)
- [Module src/commands](src-commands.md)
- [Module src](src.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections are drafts for the gdwiki enrich workflow.
