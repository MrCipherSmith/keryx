# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title |
|----|------|-------|
| T1 | context | Collect remaining context |
| T2 | implement | Turn-completed and session-finalized signal, emit points, tests |
| T3 | test | (scaffold row; tests are written inside each implement task) |
| T4 | review | Review round and pull request against docs/hub-session-sync |
| T5 | implement | Canonical line form, prefix digest, upload serializer, git state, fixture builder |
| T6 | implement | Per-session sync state file and installation identifier |
| T7 | verify | Typecheck, targeted tests, shell source audit, native coverage inventory |
