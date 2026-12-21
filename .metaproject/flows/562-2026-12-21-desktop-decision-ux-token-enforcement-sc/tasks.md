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
| T5 | implement | Lane A `feat/dux-toast-undo`: undo toasts (AC1) — Sonnet |
| T6 | implement | Lane B `feat/dux-flow-next-step`: one primary next step, actionable Blocked badge (AC2, AC3) — Sonnet |
| T7 | implement | Lane C `feat/dux-token-guard`: token guard test and stray colour literals (AC4) — Sonnet |
| T8 | implement | Lane D `feat/dux-ask-no-preselect`: no pre-checked recommended answer (AC5) — Haiku |
| T9 | implement | Lane E `feat/dux-turn-guard-action`: unbacked action claims (AC6) — Sonnet |
| T10 | implement | Lane F `feat/dux-schedule-gate`: schedule gate and gate guard (AC7, AC8) — Opus |
| T11 | implement | Lane G `feat/dux-what-waits`: what-waits line, Needs-you list (AC9), after T6 — Sonnet |
| T12 | implement | Lane H `feat/dux-run-report`: structured run report (AC10), after T10 — Sonnet |
| T13 | implement | Lane I `feat/dux-ui-canon`: Desktop UI rule and canon (AC11), after T7 — Sonnet |
| T14 | verify | CHANGELOG/docs consistency across lanes (AC12) — Haiku |
| T15 | verify | CI green on the PR into main (AC13) |
