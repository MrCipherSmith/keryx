# Handoff: flow 536, state at 2026-12-13

Read first: `.metaproject/index.md`, then this file, then `journal.md` of this flow (sections "Review round 1" and "T5"-"T12 results").

## What this is

Desktop **Run** menu gets Setup (Init, Refresh, Repair), Graph build, Sync and a Check group. The shell `/setup` Run also learns the `diagnostic` flag. PR: https://github.com/MrCipherSmith/keryx/pull/1489 (branch `feat/flow-536-desktop-run-setup`, base `main`).
Pushed head before T13: `c8c4cc720` (CI green). Review-round/handoff commit: `915bec4f6`. T13 fix commit follows on the same PR branch.

## Rules from the operator (do not break)

- **No local test runs.** CI on the PR is the test signal. Allowed: type-checks, `bun run src/cli.ts setup` before/after. The worktree has no `node_modules`; type-check through a scratch tsconfig that resolves packages from the main checkout (see T6/T12 results for the command).
- No commit, push or merge without an explicit ask. **Merge only after the operator's separate "ok".** `keryx review complete` and `keryx review publish` are the operator's own act in their terminal.
- No AI attribution in commits or PR text. Use the per-command token for pushes: `GH_TOKEN=$(gh auth token --user MrCipherSmith) git -c credential.helper= -c credential.helper='!gh auth git-credential' push ...` (memory: gh-account-switch-allowed).
- Auto-fix on the PR could not be enabled (the app refused). Read CI yourself.

## Flow state (`keryx flow status 536`)

Done: T1-T13 (context, red tests, implementation, TUI diagnostic, CI green, tsc, review fix round 1).
Open:
- T9 review rounds (round 1 done; **delta review round 2** next after the T13 push), T10 operator live check (AC12).
Acceptance criteria: 15, frozen. AC14 and AC15 were added for the fix round; AC12 is judged and waits for the operator.

## Review round 1 (PR 1489, head c8c4cc72): result

0 blocker, 0 major, 21 minor, ~26 info. Premise judge: 20 upheld, 1 owner-decision (answered: dismiss, keep the uniform `failed` toast). Mutation pass: waived by the operator (69 candidates unrun, report says `Not run: mutation pass`).
The review package is **local and untracked**: `.metaproject/reviews/2026-12-12-review-flow-mrciphersmith-keryx-pr-1489/` (raw results in `raw/`, premises in `research-evidence/premises.json`, mutants in `research-evidence/mutants.json`, plan in `plan.json`). It holds absolute home-directory paths, so it was not committed; the operator has not decided on that (finding SEC-001).
The tail is NOT done: no `ledger build`, no `ingest`, no report, no `readiness`. The interim verdict file says "no findings" only because nothing was ingested. Do not trust it.

## Next steps, in order

1. ~~T13 fix round~~ **done** (result `results/T13.json`, validated).
2. Fix the PR body if still present: the claim "`standard doctor` exits 1 exactly when Repair is needed" is an overstatement (it exits 1 on any Standard error, including a project with no `.metaproject`).
3. Push T13, read CI (`gh pr checks 1489 --repo MrCipherSmith/keryx`), then a **delta review round**: `keryx review plan --target https://github.com/MrCipherSmith/keryx/pull/1489 --head <new sha> --host claude-code` and follow `.metaproject/skills/gdskills/review/review-orchestrator/SKILL.md` (round 2 of 5). Pass the prior findings; the verifier is optional (no blocker/major).
4. Then the tail (ledger, ingest with `--premises`, report with the `keryx:findings` block, readiness) and hand `review complete` and publishing to the operator.
5. T10: the operator checks Run > Refresh and Run > Init in Keryx Desktop (AC12). Then `keryx flow ac confirm`, `flow implemented --pr`, `flow complete`, only after the operator says merge.

## Left for issues (not in the fix round)

Menu headers not grouped for screen readers (`Menu.tsx`, pre-existing); desktop-check `paths` is a hand-kept list; the shell runner has no Init guard; three copies of the required-step selection (menu count, toast detail, script); agent prompt still says "stop at the first failed required step"; `keryx setup -h` text; two different keryx builds overlapping `update`; absolute home path in dispatch records (operator decides); Run menu height (17 rows, needs a render to measure).
