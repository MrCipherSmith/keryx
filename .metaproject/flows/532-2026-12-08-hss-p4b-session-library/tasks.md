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

T1 was done by the orchestrator while writing `context.md`. T2–T4 are superseded by the tasks below.

| ID | Kind | Title | Files it owns | Criteria |
|----|------|-------|---------------|----------|
| T5 | test | Lane A: Hub test of the browser path — private by default, owner-only actions, storage outlives a live share | `src/hub/session-sync/web-library.http.test.ts` | AC5, AC6 |
| T6 | implement | Lane B: session library in the web application, tests first — list, read-only transcript, visibility control, delete, navigation, texts, styles | `apps/hub-web/src/features/session-library/**`, `apps/hub-web/src/i18n/library.*.ts`, `apps/hub-web/src/i18n/index.ts`, `apps/hub-web/src/app/App.tsx`, `apps/hub-web/src/app/navigation.ts`, `apps/hub-web/tests/session-library*.case.tsx`, tests of navigation it must adjust | AC1–AC4, AC8, AC10 (keys) |
| T7 | implement | Lane C: who can read synced history — data access panel sentences and the Hub-side pin | `apps/hub-web/src/app/data-access.tsx`, `apps/hub-web/src/i18n/common.en.ts`, `common.ru.ts`, `apps/hub-web/tests/data-access.case.tsx`, `src/hub/data-access-statement.test.ts` | AC7 |
| T8 | verify | Rebuild the generated web bundle; lint, tests and build check of the web application | `src/hub/web-assets.generated.ts` | AC10 |
| T9 | verify | Browser run of the library at 375 px and 320 px (list, transcript, visibility, delete) | `apps/hub-web/tests/mobile-pwa.e2e.mjs`, `apps/hub-web/tests/browser-support.mjs` | AC9 |
| T10 | docs | Documentation of the library and delivery state in the requirements package | `apps/hub-web/README.md`, `apps/hub-web/CONTRACTS.md`, `docs/**` | — |
| T11 | review | Review of the full diff, fix round, independent delta review | — | all |

The short form of the statement on the library page (AC7) belongs to T6; its sentences come from the `library` namespace, so T6 and T7 share no file.
