# Module src/trigger

Version: 1.0.1
Type: component
Status: accepted

## Summary

`src/trigger` owns the model for trigger and scheduled-agent entries: it validates and loads them, confirms and installs OS timers for scheduled agent tasks, and records every fired run. `src/trigger` groups 30 file(s). Depends on `src/lib`, `src/review`. Exposes 20 public symbol(s).

## Overview

`src/trigger` owns the model for trigger and scheduled-agent entries. It validates and loads them, confirms and installs the OS timers for scheduled agent tasks, and keeps an append-only record of every fired run. Entries come from two places: the hand-edited, committed `.metaproject/triggers.json`, and a per-machine schedule store that keryx writes only after an operator confirms. Unattended work is kept away from anything an agent could edit.

## How it works

The module is layered around one vocabulary and a few services that depend on it.

- `config.ts` holds the entry types (`TriggerEntry`, `TriggerDispatch`, `AgentTaskAction`, `AgentTaskGrants`) and their validation. `loadTriggersConfig` (`config.ts:954`) returns the valid entries, de-duplicated by name, so one malformed entry does not drop its neighbours.
- `store.ts` writes the schedule store under a lock. `addConfirmedSchedule` (`store.ts:151`) computes `confirmedHash` from the exact entry it stores. The hash is an HMAC keyed by this machine's schedule key (`schedule-key.ts`, file `schedule-hmac.key`), not a plain hash.
- `schedules.ts` is the service behind schedule creation. `draftSchedule` (`schedules.ts:196`) builds the entry and its card and writes nothing. `confirmSchedule` (`schedules.ts:407`) stores the entry, installs the timer, and removes the stored entry again if the install throws.
- `install.ts` plans and installs the OS timer: `planInstall` (`install.ts:249`) and `installSchedule` (`install.ts:435`). It uses systemd `--user` on Linux, a LaunchAgent on macOS, and a marked crontab block as the fallback.
- `granted-tools.ts` is a fixed, read-only catalogue of `gh` tools that an agent task may be granted. `buildGrantedArgv` (`granted-tools.ts:353`) builds the argv for a grant.
- `record.ts` owns the append-only `runs.jsonl`. `appendTriggerRunRecord` (`record.ts:270`) appends one line per record. `readTriggerRuns` (`record.ts:303`) returns `absent`, `present` or `unreadable`, so a damaged history never reads as complete.
- `run.ts` resolves the trigger for a run (`resolveTriggerForRun`, `run.ts:59`), and `withTriggerRunLock` (`run.ts:151`) serialises the run. The `keryx trigger run` command in `src/commands/trigger.ts` calls both. Agent tasks are dispatched by `runAgentTaskDispatch` (`src/commands/trigger-agent-task.ts:386`), which sits in the commands layer rather than in this module.

The design keeps unattended runs away from anything an agent could edit. A committed `triggers.json` may not carry an `agent-task` (`config.ts:997`), and a name held by a local schedule wins over a committed trigger of the same name (`config.ts:973`). A schedule store that git tracks is treated as unreadable (`config.ts:958`).

## Key concepts

- **Trigger entry** (`TriggerEntry`): a named unit with a `fire` (`TriggerFire`: an event from `TRIGGER_EVENT_NAMES`, or a `schedule` with a cron string), an `action` (`TriggerAction`), an `enabled` flag, and a `source` of `config` or `store` (`TriggerEntrySource`). The name is the argument to `keryx trigger run <name>`, so it must be unique.
- **Action kinds** (`TRIGGER_ACTION_KINDS`): `reconcile`, `rebuild`, `open-flow`, `flow-next` and `agent-task`. Only `flow-next` and `agent-task` carry a `dispatch` block.
- **Agent task** (`AgentTaskAction`): a free-form scheduled agent with a `dispatch` block, `grants`, and optional `digest` or `review` blocks. It is loaded only from the schedule store.
- **Dispatch** (`TriggerDispatch`): the provider, model, `permissionMode`, token rates, `ceilingUsd`, `maxSeconds`, `maxAttempts` and `network`. A `flow-next` dispatch must give `rates` and `ceilingUsd`, and its `permissionMode` is `ask` or `trust` (`FLOW_DISPATCH_PERMISSION_MODES`). A cost that cannot be priced is refused at load. An `agent-task` may also use `auto` (`UNATTENDED_PERMISSION_MODES`). In an unattended run `ask` means deny. On an `agent-task`, `ceilingUsd` is informational: an over-ceiling run is reported and never stopped.
- **Grants** (`AgentTaskGrants`): the network mode (`AGENT_TASK_NETWORK_MODES`: `off`, `full` or `allowlist`), the granted tool ids, and the repositories those tools may touch.
- **Confirmed runner** (`ConfirmedRunner`): the `install` block the operator confirmed. `installSchedule` takes it (`schedules.ts:416`), so the timer is installed from the same invocation the operator saw.
- **Run record** (`TriggerRunRecord`): one fired run. Its `outcome` is one of `TRIGGER_RUN_OUTCOME_KINDS`: `ok`, `no-op`, `lock-refused`, `failed`, `budget-refused`, `dispatch-refused`, `reserved`, `reservation-resolved`, `skipped-no-work`, `gate-unreachable`, `gate-failed` or `flow-closed`. `flow-closed` means the operator closed the flow while a dispatched run was working on it: nothing was written to the flow, and the attempt stays open. A `reserved` record that no later record closes keeps counting against the ceilings until an operator resolves it.
- **Granted tool** (`GrantedToolSpec`): a catalogue entry for one `gh` operation. Its program and argv are fixed in code, and its parameters are typed.

These objects connect in one direction. A validated `TriggerEntry` is what the install step turns into a timer. The run record is what a later fire writes against that entry's name.

## Main flows

1. **Loading.** `loadTriggersConfig` (`config.ts:954`) reads `triggers.json` and then the schedule store. Each entry goes through `triggerEntryProblems`. An `agent-task` found in the committed file is refused (`config.ts:997`). A later entry that reuses a name is refused, and a store entry shadows a committed trigger of the same name (`config.ts:973`).

2. **Creating a schedule.** `draftSchedule` (`schedules.ts:196`) builds the entry and writes nothing. After the operator confirms, `confirmSchedule` (`schedules.ts:407`) calls `addConfirmedSchedule` (`store.ts:151`), which signs the entry and writes it under the store lock. It then calls `installSchedule` (`install.ts:435`). If that install throws, `removeStoredSchedule` removes the entry again. A digest is the exception: it has no OS timer, and `confirmSchedule` returns the `serve` backend instead.

3. **Recording a run.** `keryx trigger run` in `src/commands/trigger.ts` resolves the trigger with `resolveTriggerForRun` (`run.ts:59`) under `withTriggerRunLock` (`run.ts:151`). Each record is appended with `appendTriggerRunRecord` (`record.ts:270`) as one JSON line in `runs.jsonl`. A `reserved` record is written before the first model call. `openReservations` (`record.ts:242`) lists the reservations that no later record closed. `readTriggerRuns` (`record.ts:303`) returns `unreadable` for a damaged file instead of a partial history.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `TRIGGER_EVENT_NAMES`
- `TriggerEventName`
- `TRIGGER_ACTION_KINDS`
- `TriggerActionKind`
- `TriggerFire`
- `TriggerAction`
- `AgentTaskAction`
- `AGENT_TASK_NETWORK_MODES`
- `AgentTaskNetworkMode`
- `agentTaskDomainProblem`
- `AgentTaskGrants`
- `DEFAULT_AGENT_TASK_MAX_SECONDS`
- `DEFAULT_AGENT_TASK_REPORT_KEEP`
- `TriggerDispatch`
- `UNATTENDED_PERMISSION_MODES`
- `UnattendedPermissionMode`
- `DEFAULT_DISPATCH_MAX_SECONDS`
- `DEFAULT_DISPATCH_MAX_ATTEMPTS`
- `TriggerEntry`
- `ConfirmedRunner`

### Key files

- `src/trigger/config.ts` - imported by 40, imports 6
- `src/trigger/record.ts` - imported by 44, imports 2
- `src/trigger/schedules.ts` - imported by 13, imports 13
- `src/trigger/install.ts` - imported by 18, imports 5
- `src/trigger/granted-tools.ts` - imported by 17, imports 1
- `src/trigger/store.ts` - imported by 13, imports 5

### Depends on

- `src/lib` - 19 import(s)
- `src/review` - 1 import(s)

### Depended on by

- `src/commands` - 33 import(s)
- `src/tui` - 24 import(s)
- `src/scheduler` - 22 import(s)
- `src/intake` - 5 import(s)
- `src/governance` - 3 import(s)

### Dependency basis

- Production imports only: 80 import(s) from test file(s) (e.g. `src/commands/maintenance-lock.e2e.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 30
- Cross-module imports: 20

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/review](src-review.md)
- [Module src/commands](src-commands.md)
- [Module src/tui](src-tui.md)
- [Module src/scheduler](src-scheduler.md)
- [Module src/intake](src-intake.md)
- [Module src/governance](src-governance.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
