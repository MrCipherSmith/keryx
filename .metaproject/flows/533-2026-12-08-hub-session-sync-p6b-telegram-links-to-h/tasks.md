# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

These four are created by `keryx flow init` as a default checklist. Add your
own with `keryx flow task add`; a scaffold row your plan supersedes is closed
with `--disposition skipped --reason "<why>"`, not left open.

| ID | Kind | Title |
|----|------|-------|
| T1 | context | Collect remaining context |
| T2 | implement | Implement per plan |
| T3 | test | Add/adjust tests and make them pass |
| T4 | review | Self-review and prepare draft PR |

## Task definitions of this flow

The work ran as T5 to T11; the scaffold rows T2 to T4 were superseded by them. Statuses live in flow.json. The files and criteria of each task are in the journal and the task results.

| ID | Kind | Title |
|----|------|-------|
| T5 | implement | Live share reports the stored session identifier: contract, client transport, stored-copy helper, terminal and desktop wiring (tests first) |
| T6 | implement | Hub accepts and filters syncedSessionId on live shells; AC-32 end-to-end HTTP test (tests first) |
| T7 | implement | Web live shell view: Open in library; rebuild embedded bundle (tests first) |
| T8 | implement | Telegram link to the Hub session: builder, client, serve record, status notes, terminal and desktop wiring (tests first) |
| T9 | docs | Plan, specification, wiki and guide name P6b for AC-25 and AC-32 |
| T10 | verify | Whole-project typecheck, lint, related tests, web bundle check, native coverage inventory |
| T11 | review | Review round on the PR, fix round, independent delta review |
