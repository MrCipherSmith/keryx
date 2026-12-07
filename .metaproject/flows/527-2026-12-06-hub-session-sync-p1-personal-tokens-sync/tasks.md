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
| T5 | implement | Wire contract module, digest vectors test and protocol.md draft (AC9, AC12) |
| T6 | implement | Personal tokens: storage, routes, bearer resolution and tests (AC1, AC2) |
| T7 | implement | Synced-session tables, additive migration, repository and frozen-dump migration test (AC3) |
| T8 | test | Failing authorization-matrix tests for every synced-session route (AC5) |
| T9 | implement | Synced-session routes, settings, limits, retention and protocol tests (AC4-AC8) |
| T10 | implement | Hub web personal-tokens page and regenerated assets (AC10, AC11) |
| T11 | docs | Reconcile protocol.md, README index and Version lines with the implementation (AC12) |
| T12 | verify | Run targeted Hub tests, check:hub-web, web asset check and typecheck |
| T13 | review | Review the diff with review-orchestrator and fix blocker and major findings |

T2, T3 and T4 are scaffold rows superseded by T5-T13.
