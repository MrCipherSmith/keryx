# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title | Depends |
|----|------|-------|---------|
| T1 | context | Collect remaining context (done inline; findings in context.md) | — |
| T2 | implement | Implement per plan (skipped: superseded by T6) | — |
| T3 | test | Add/adjust tests and make them pass (skipped: superseded by T5, T8) | — |
| T4 | review | Self-review and prepare draft PR (skipped: superseded by T9) | — |
| T5 | test | Red tests for setupRun, ProjectMenu and projectCommands | — |
| T6 | implement | Shared scenarios module, Desktop setupRun, runner, menu, CI paths, docs | T5 |
| T7 | verify | `bunx tsc --noEmit` in `apps/desktop` | T6 |
| T8 | verify | CI green on the PR (Desktop Check, CI) | T6 |
| T9 | review | `review-orchestrator` rounds on the PR until clean | T8 |
| T10 | verify | Operator check in Keryx Desktop (AC12) | T6 |
| T11 | test | Red tests for the shell `/setup` Run diagnostic handling (`src/tui/setup-run.test.ts`) | — |
| T12 | implement | `runSetupSteps` reads `diagnostic`; setup-guide header comment | T11 |

T8 now depends on T6 and T12.

## T5 — red tests (tests-creator)

- `apps/desktop/src/project/setupRun.test.ts`:
  - `setupRunSteps` equals the required steps of each scenario from `src/commands/setup-scenarios.ts`, in order (AC2);
  - every args word is free of `<`, `>`, quotes and shell operators, and a crafted step with a placeholder throws (AC2);
  - `setupRunArgv` shape, and the keryx path absent from the script text (AC3);
  - running the script with `/bin/sh` and a fake keryx (a temp-dir shell script that logs its argv and exits with a code chosen per subcommand) for four cases: all pass (AC3), a non-diagnostic failure (AC4), a diagnostic failure in Repair (AC5), Init with an existing `.metaproject/index.md` (AC6).
- `apps/desktop/src/project/ProjectMenu.dom.test.tsx`:
  - section order and entries (AC1, AC8);
  - a click on a Setup entry calls the runner with `/bin/sh` argv and title `Setup · <Tab>` (AC3);
  - no tab and the toast in browser mode and with no keryx path (AC7).
- `apps/desktop/src/project/projectCommands.test.ts`: the new entries and groups, and unique ids (AC8).

## T6 — implementation (task-implementer)

Approach steps 1–5 of `plan.md`. `setup-guide.ts` keeps re-exporting the moved
symbols, so its importers and their tests stay unedited (AC9).
