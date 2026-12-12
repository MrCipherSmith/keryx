# Handoff: flow 536, state at 2026-12-13

Read first: `.metaproject/index.md`, then this file, then `journal.md` of this flow (sections "Review round 1" and "T5"-"T12 results").

## What this is

Desktop **Run** menu gets Setup (Init, Refresh, Repair), Graph build, Sync and a Check group. The shell `/setup` Run also learns the `diagnostic` flag. PR: https://github.com/MrCipherSmith/keryx/pull/1489 (branch `feat/flow-536-desktop-run-setup`, base `main`).
Pushed head: `c8c4cc720`. CI on that head: 30/30 green (one `ops-sidebar` timeout on darwin-x64 passed on rerun).

## Rules from the operator (do not break)

- **No local test runs.** CI on the PR is the test signal. Allowed: type-checks, `bun run src/cli.ts setup` before/after. The worktree has no `node_modules`; type-check through a scratch tsconfig that resolves packages from the main checkout (see T6/T12 results for the command).
- No commit, push or merge without an explicit ask. **Merge only after the operator's separate "ok".** `keryx review complete` and `keryx review publish` are the operator's own act in their terminal.
- No AI attribution in commits or PR text. Use the per-command token for pushes: `GH_TOKEN=$(gh auth token --user MrCipherSmith) git -c credential.helper= -c credential.helper='!gh auth git-credential' push ...` (memory: gh-account-switch-allowed).
- Auto-fix on the PR could not be enabled (the app refused). Read CI yourself.

## Flow state (`keryx flow status 536`)

Done: T1-T12 (context, red tests, implementation, TUI diagnostic, CI green, tsc).
Open:
- **T13** fix round 1 of the review: NOT started in code. A worker was stopped before editing any source file. Dispatch is ready and validated: `dispatch/T13.json`, resolved context `resolved/T13.implement.json`. Attempt 1 is recorded as `started`; record it as failed/closed (`keryx flow task attempt 536 T13 --outcome failed --detail "stopped before editing, operator limit"`) before re-dispatching, or just resume it as attempt 2.
- T9 review rounds (round 1 done, see below), T10 operator live check (AC12).
Acceptance criteria: 15, frozen. AC14 (exit-before-reply toast) and AC15 (exit 126/127 stops) were added for the fix round; AC12 is judged and waits for the operator.

## Review round 1 (PR 1489, head c8c4cc72): result

0 blocker, 0 major, 21 minor, ~26 info. Premise judge: 20 upheld, 1 owner-decision (answered: dismiss, keep the uniform `failed` toast). Mutation pass: waived by the operator (69 candidates unrun, report says `Not run: mutation pass`).
The review package is **local and untracked**: `.metaproject/reviews/2026-12-12-review-flow-mrciphersmith-keryx-pr-1489/` (raw results in `raw/`, premises in `research-evidence/premises.json`, mutants in `research-evidence/mutants.json`, plan in `plan.json`). It holds absolute home-directory paths, so it was not committed; the operator has not decided on that (finding SEC-001).
The tail is NOT done: no `ledger build`, no `ingest`, no report, no `readiness`. The interim verdict file says "no findings" only because nothing was ingested. Do not trust it.

## Next steps, in order

1. Dispatch T13 (`task-implementer`, see `dispatch/T13.json`: six fixes):
   1. exit-before-reply toast: in `apps/desktop/src/project/useProjectRunner.ts` run the `ptyList()` re-check for every tab still running at the reply, not only with `onExit`; DOM tests in `ProjectMenu.dom.test.tsx`;
   2. exit 126/127 stop the run in both runners (`apps/desktop/src/project/setupRun.ts` script, `src/tui/setup-run.ts`), diagnostic continues only on exit 1..125; tests;
   3. stale stop-rule text: `docs/docs/cli-reference.md` ~l.262, the `required` doc in `src/commands/setup-scenarios.ts`, the count sentence in `docs/docs/desktop-app.md` ~l.627 (`keryx setup` output must stay byte-identical, AC9);
   4. SEC-002: quote each word in `stepCommand` of `src/tui/setup-run.ts`, plus test;
   5. one `windowKeryx` const in `apps/desktop/src/App.tsx`;
   6. test for the `'` escape in `setupRun.test.ts`.
2. Validate the result (`keryx skills contracts validate results/T13.json --schema task-implementer-output --resolved resolved/T13.implement.json`), boundary commit of its `changed_files` only, `keryx flow task done 536 T13`.
3. Fix the PR body: the claim "`standard doctor` exits 1 exactly when Repair is needed" is an overstatement (it exits 1 on any Standard error, including a project with no `.metaproject`). Edit the PR description with `gh pr edit` (per-command token).
4. Push, read CI (`gh pr checks 1489 --repo MrCipherSmith/keryx`), then a **delta review round**: `keryx review plan --target https://github.com/MrCipherSmith/keryx/pull/1489 --head <new sha> --host claude-code` and follow `.metaproject/skills/gdskills/review/review-orchestrator/SKILL.md` (round 2 of 5). Pass the prior findings; the verifier is optional (no blocker/major).
5. Then the tail (ledger, ingest with `--premises`, report with the `keryx:findings` block, readiness) and hand `review complete` and publishing to the operator.
6. T10: the operator checks Run > Refresh and Run > Init in Keryx Desktop (AC12). Then `keryx flow ac confirm`, `flow implemented --pr`, `flow complete`, only after the operator says merge.

## Left for issues (not in the fix round)

Menu headers not grouped for screen readers (`Menu.tsx`, pre-existing); desktop-check `paths` is a hand-kept list; the shell runner has no Init guard; three copies of the required-step selection (menu count, toast detail, script); agent prompt still says "stop at the first failed required step"; `keryx setup -h` text; two different keryx builds overlapping `update`; absolute home path in dispatch records (operator decides); Run menu height (17 rows, needs a render to measure).
