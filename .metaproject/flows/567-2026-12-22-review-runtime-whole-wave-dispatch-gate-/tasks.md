# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title |
|----|------|-------|
| T1 | context | Collect remaining context |
| T2 | implement | Implement per plan (superseded by T5–T8) |
| T3 | test | Add/adjust tests (folded into T5–T8) |
| T4 | review | Self-review and prepare draft PR |
| T5 | implement | Whole-wave review dispatch: review_dispatch tool and review next --run; skill text |
| T6 | implement | Review gate runs before a toolless reply is accepted as final |
| T7 | implement | Bounded waits: permission request cap, absolute paused-time cap |
| T8 | implement | Desktop publish records the publication in review.json |
| T9 | docs | CHANGELOG and guide updates |
| T10 | verify | CI green on the draft PR |
