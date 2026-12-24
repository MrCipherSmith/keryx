# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow`. T1 to T4 are the scaffold rows, closed as replaced.

| ID | Kind | Title | Criteria | After |
|----|------|-------|----------|-------|
| T5 | implement | Refuse the default branch as a flow or lane branch | AC1 | — |
| T6 | implement | Refuse `review start --flow` and name the command that links a round | AC2 | — |
| T7 | implement | `review loop --task` compares only that task's rounds | AC3 | T6, T8 |
| T8 | implement | Count tries, not log entries, wherever attempts are shown or capped | AC4 | — |
| T9 | implement | `flow next --ready` reports `flow.max_task_workers` | AC5 | — |
| T10 | docs | Changelog and CLI reference for the five commands | AC6 | T5 to T9 |
| T11 | review | Review of the whole flow branch before the final pull request | — | T5 to T10 |
| T12 | verify | Type check, lint and green CI of the final draft pull request | — | T5 to T10 |

Every code task writes its own tests; each new test fails on `d44f421bc`.
