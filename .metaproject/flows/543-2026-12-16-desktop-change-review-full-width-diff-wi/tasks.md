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

## Plan tasks

Definitions, files, done-when checks and tiers are in
`docs/requirements/keryx-desktop-change-review/implementation-plan.md` 0.1.1.
Flow ids map to plan ids as follows:

| Flow | Plan | Kind | Tier | Depends |
|---|---|---|---|---|
| T5 | T0.2 shortcut audit | context | Light | — |
| T6 | T0.3 contracts and skeleton | implement | Strong | — |
| T7 | T0.4 shared diff renderer | implement | Middle | — |
| T8 | A1 git fixtures | test | Middle | T6 |
| T9 | A2 git_compare_bases | implement | Strong | T8 |
| T10 | A3 compare changes/diff | implement | Middle | T8 |
| T11 | A4 git_blame | implement | Middle | T8 |
| T12 | A5 git_fetch_pr_head | implement | Light | T8 |
| T13 | A6 SSH arms | implement | Middle | T9–T12 |
| T14 | B1 review mode shell | implement | Middle | T6, T7 |
| T15 | B2 changed tree | implement | Light | T6 |
| T16 | B3 hunk navigation | implement | Middle | T6 |
| T17 | B4 split rows | implement | Middle | T6, T7 |
| T18 | B5 comment rev format | implement | Light | T6 |
| T19 | B6 blame gutter | implement | Light | T6, T7 |
| T20 | C1 ask builder | implement | Middle | T6 |
| T21 | C2 affected panel | implement | Middle | T6 |
| T22 | N1 not-viewed (Rust) | implement | Strong | T6 |
| T23 | N2 not-viewed UI, ⌘J | implement | Middle | T22 |
| T24 | I1 wire-up R1–R5 | implement | Middle | T13–T19 |
| T25 | I2 wave review | review | Strong | T24 |
| T26 | I3 owner acceptance R1–R5 | verify | human | T25 |
| T27 | I4 wire Ask/Affected | implement | Middle | T24, T20, T21 |
| T28 | E1 detached window | implement | Strong | T24, T22 |
| T29 | I5 wave review | review | Strong | T27, T28, T23 |
| T30 | I6 owner acceptance R6–R9 | verify | human | T29 |
| T31 | Z1 user docs | docs | Light | T29 |
| T32 | Z2 package status, roadmap | docs | Light | T30 |
| T33 | final PR to main | review | Strong | T31, T32 |

Each implement/test task lands as its own PR from `cr/<flow-task>-<slug>` into
the integration branch `fix-/rex-keryx-comparison-65c3b9`.
