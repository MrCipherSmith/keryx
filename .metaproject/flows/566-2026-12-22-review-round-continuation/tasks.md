# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title | ACs | Files (owner) |
|----|------|-------|-----|---------------|
| T1 | context | Collect remaining context | — | context.md |
| T2 | implement | (scaffold, superseded by T5–T9) | — | — |
| T3 | test | (scaffold, tests live in each implement task) | — | — |
| T4 | review | (scaffold, superseded by T11) | — | — |
| T5 | implement | Core: round-continuation rules, review.json passes, store pass column, session options, R6 settings, R4 advance gate, catch-up command | 1, 2, 3, 5, 6, 7, 12 | src/review/round-continuation.ts (new), review-state.ts, desk-run-store.ts, desk-run-types.ts, session-attempt.ts, review-advance.ts, update-round.ts, review-catch-up.ts (new); src/commands/review-advance.ts, review-catch-up.ts (new), review-state.ts, review.ts, review-desk-provider.ts; src/lib/group-subcommands.ts; their tests |
| T6 | implement | Publication: R2/R3, answers by finding id | 4, 9 | src/review/desk-publication.ts, desk-publication-types.ts, publication-guard.ts, publish.ts, review-entity.ts (freshness only); their tests |
| T7 | implement | Watcher routing, on_head_move | 10, 11 | src/review/watcher-follow.ts, watcher.ts, head-move.ts, review-rule-queue.ts, src/commands/review-watch.ts; their tests |
| T8 | implement | Desktop surfaces + Rust allow-list | 8, 13 | apps/desktop/src/**, apps/desktop/src-tauri/src/review.rs |
| T9 | implement | Skill § Head moved | 14 | src/gdskills/bundled/skills/review/review-orchestrator/*, .metaproject/skills/gdskills/review/review-orchestrator/*, src/gdskills/review-orchestrator-preflight.test.ts, src/review/autonomous-profile.ts |
| T10 | docs | CHANGELOG + guides | 15 | CHANGELOG.md, docs/docs/** |
| T11 | verify | AC→test map, push, draft PR, CI green | 16 | — |
