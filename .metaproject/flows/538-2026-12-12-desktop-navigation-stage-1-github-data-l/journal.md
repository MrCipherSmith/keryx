# Flow Journal

- 2026-12-12T08:12:27.270Z - flow created
- 2026-12-12T08:15:58.300Z - task-added: T5: CI green on the PR head: Desktop check (bun test src) and CI (bun run build)
- 2026-12-12T08:15:58.552Z - task-added: T6: Before merge: update from the feature branch (stage 0 lane) and resolve conflicts
- 2026-12-12T08:15:58.806Z - task-done: T1: Collect remaining context
- 2026-12-12T08:15:59.066Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-12T08:16:06.158Z - frozen: 10 criteria; checksum recorded
- 2026-12-12T08:16:06.413Z - started
- 2026-12-12T08:17:13.161Z - task-attempt: T2: started (attempt 1) — 538-T2

## Orchestrator notes (2026-12-12)

- Dispatched by a parent session as stage 1 of the navigation package; completion outcome A (PR into `fix-/keryx-desktop-architecture-ux-91cce8`, review loop, merge, `flow implemented`). Merge authority: the owner's words to the parent session, «они буду делать задачу и мерджить в текущую ветку через пр и ревью» — this PR into the feature branch only.
- Phase 0: `keryx flow list` shows other in-progress flows (Hub session sync 526–535); none matches this request, so a new flow was created without asking.
- Execution-metrics question skipped: this run was dispatched by another session, not a direct user run.
- Edit guard: not configured (no `.metaproject/tasks.config.json`), so not checked.
- Interpretation recorded in plan.md: SSH rows of §7.2 ignore `eligible` (spec: SSH rows coincide with today's `sshGitHubBlocked`/`browseBlocked`, which do not read it; the SSH fixture reads Reviews with `eligible: false`). D7 "active account" read literally as an entry with `active: true`; a failed `gh` list counts as no active account.
- Project rule: no local test runs; local check is `bunx tsc --noEmit` only; CI is the test signal.

## T2 (538-T2) — DONE_WITH_CONCERNS, then one fix round, DONE

- Result validates as `subagent-result` (the worker did not emit the `task-implementer-output` form; `project_context_applied` is in `metrics`, all nine `must_read` entries cited). No enforcement setting in metaproject.json, so journaled, not refused.
- Deviations accepted: (1) the watcher dialog's actions go through the layer's `watcher.request(action, observer)` (one pending/sequence state for reads and actions, as `ReviewWatcher.request` had); `applyResult` stays exposed. (2) Issues re-show restarts the collection fresh, as today's remount did; the previous rows stay on `issues.snapshot` for the layer's other readers until the read lands — this keeps the board's screen unchanged and still keeps the snapshot between visits. (3) `requestIssues` is the board's param, not a layer dep. (4) extra module `github/keyedState.ts`. (5) `badgesEqual`, `ReviewTabIndicator` moved to `github/pulls.ts`, re-exported from `ReviewBoard.tsx`. (6) `GitHubListContext` = `{ kind, items }`, unused until stage 2.
- behavior_changes `needs_operator` — "Reviews' fallback rules target" (SSH reading through this computer without a usable local account): decided by the dispatch constraint "the UI must not change" (no operator question needed): fix round restored today's behaviour — App keeps the last target reported while the layer reads PRs (`pulls.board.enabled`). The other three entries are not user-visible (fewer watcher re-reads on callback identity changes in the standalone board; `useIssueCollection` returns the reset state for the one render between a params change and its reset effect; the D7 `gh` list read).
- Not verified by the worker: any `bun test` run (rule), the `setInterval` spy and `document.hidden` override under happy-dom, `vite build`, a built app, a real SSH host and `gh`. Tests were written after the code.
- Orchestrator check: `bunx tsc --noEmit` exit 0 after the fix round.
- Deviation (7), recorded after review round 1 (pr-contract PC-001): the plan's single `issues.board.attach` became `show`, `take` and `setDenied`; see plan.md "Amendments after review round 1".

## Review round 1 (PR #1492 @ da55e2936)

- First-green gate: this run was dispatched by the parent session, which set the completion outcome (A). The standard review was taken without an operator question.
- `keryx review plan`: 12 reviewers (incl. pr-contract), 3 slices, 23 dispatches, under the threshold, so the plan was authorized without confirmation. Round cap: round 1 of 5.
- Not run: tests-to-run (project rule: no local test runs; CI `Desktop check` runs `bun test src` on the PR head). Not run: mutation pass over the 75 mutants written to `research-evidence/mutants.json`, for the same rule. Both are reported in the completion report.
- Wave 1: 0 blocker, 3 major, 18 minor, about 15 info.
  - Majors: the D7 re-read failure silently closes the gates (logic F-001); the D7 read shares an in-flight list with Connect account (regression RR-001); the Issues filter save waits for the next read (frontend F-001).
  - These went to fix round 1 (T7) together with every minor. The flow-record minors (pr-contract PC-001, logic F-003) and logic F-005 were fixed by the orchestrator in plan.md and journal.md.
- Questions for the owner before stage 4, not blocking this stage:
  - SSH rows of §7.2 ignore `eligible`; the reading is supported by spec :223, but row 1 is not marked local-only (pr-contract PC-002, logic F-006).
  - `account.state: error` for an SSH project reading through this computer hides the group although `localGitHub` would work (logic F-007).
  - For a local `!eligible && configured && !login` project, the row order says `no-repository` while the card rule (§7.2 :209) keeps today's `reviewDisconnected`, which is true (logic F-008).
  - Stage 2 needs to decide whether a side-panel Issues list reads without an IssuesBoard; this needs layer-owned params and request (architecture F-002).
  - D7 counts an active `gh` account whose `state` is `error`/`timeout` as connected, while the SSH helpers treat such an account as unusable (wave 2 logic F-202).
  - On SSH, a failed re-read of the project account, host list, desktop list or repository discovery flips the gates. This is today's behaviour, moved verbatim, but §7.2 :228 says a failed re-read must not hide the group, and :223 says the SSH rows match today (wave 2 logic F-203).
- Wave 2 so far:
  - architecture: 2 minors (the this-computer read config is split between App and the layer; the standalone-only `ReviewBoard` props are undocumented, and plan.md has been corrected) and 1 info.
  - logic: 1 minor (`watcher.request` without an observer drops failures) and 3 infos.
  - The 2 security, highload and ui-ux infos are stage-2/4 notes, recorded in the shared hand-over note.
  - The security info about an absolute home path in `resolved/T2.dispatch.json` was fixed by the orchestrator: the path is replaced with `<project-root>`.
  - regression and pr-contract: no findings.
  - degradation: 2 infos.
    - Accepted deviation (8): the board's saved-review fallback after a failed origin-session open now checks the layer's shared identity, which resets on a repository or account switch. A switch while the open is pending therefore shows only the toast, without the stale redirect to Reviews.
    - Cross-PR conflict: MrCipherSmith/keryx#1486 (`feat-pr-follow-mode`, open into main) edits the RepositoryBoard code this PR moved, and reads the removed `watchingTarget`. When the two meet, resolve with `!watcher.watching` from the layer. Keeping a `watchingTarget` state would compile, but nothing sets it any more, so the "Turn on PR watcher" toast would show on every Follow.
- 2026-12-12T08:57:40.531Z - task-done: T2: Implement per plan
- 2026-12-12T09:21:20.600Z - task-added: T7: Fix round 1: review round 1 findings on PR #1492
- 2026-12-12T09:21:20.835Z - task-attempt: T7: started (attempt 1) — 538-T7 fix round 1 (resume of 538-T2 worker)
- 2026-12-12T09:35:27.686Z - task-added: T8: Fix round 1b: review round 1 wave-2 findings
- 2026-12-12T09:35:27.948Z - task-done: T7: Fix round 1: review round 1 findings on PR #1492
- 2026-12-12T09:35:28.209Z - task-attempt: T8: started (attempt 1) — 538-T8 (resume of the T2 worker)
- 2026-12-12T09:40:23.170Z - task-done: T8: Fix round 1b: review round 1 wave-2 findings

## Review round 1 closed; round 2 held on the spend ceiling (2026-12-12)

- Round 1 coverage: 25 dispatches over all 3 slices, 0 blocker, 3 major, about 25 minor (wave 1 and wave 2). Every major and minor was fixed in 72d7f191f (fix round 1) and 4302432d8 (fix round 1b). CI `desktop check` and `Lint and typecheck` passed on da55e2936 and on f598f4ae8; 216ddc19e (the batch 1b head) is pending.
- Infos are recorded in this journal and in the shared stage-2/4 hand-over note, as owner questions or later-stage notes.
- Not done for round 1: the managed review tail (canonical findings and `keryx:findings` report, verifier wave C, premise wave D, `review ingest`, ledger dispositions for 55 obligations, readiness, the operator's `review_complete` card). Also not done: the mutation pass over 75 mutants (project rule: no local test runs), and 5 escalation dispatches that `ledger build` wants on slice-01 and slice-03, where its driver records do not match the dispatched payloads.
- Round 2: `keryx review start --prior` refuses a delta round because round 1 has no completion evidence, so round 2 would be a full review: 22 dispatches.
- `keryx review budget --spent 7` printed STOP: an estimated 7 USD spent against the 3 USD ceiling. Per flow-orchestrator Phase 3 step 5, no further fan-out was dispatched. The operator was asked (through the parent session) to raise the ceiling or to end the review.
- 2026-12-12, the owner's decision, relayed by the parent session: «Без 2-го круга, проверю сам». The formal review ends after round 1; no round 2 runs and the ceiling is not raised. The parent session re-checks the three major fixes itself instead of a review round 2:
  - logic F-001 and regression RR-001: 72d7f191f, account.ts and githubAccounts.ts;
  - frontend F-001: 72d7f191f, IssuesBoard.tsx.
- The merge waits for the parent session's "merge", which it sends once it has confirmed the fixes and CI is green on 216ddc19e or a later head.
- 2026-12-12: the user approved the merge in this session («End review, merge»). The parent session re-checked the three majors in 72d7f191f, found that they hold, and sent "merge" on one condition: every check on the PR head must have finished green, and a failing check is fixed and reported instead of merged.
- Left open for stage 4 at the parent session's request: a failed D7 first read gives `account.state = "error"` with no reasons. It stays in the owner questions.

## Merge and completion (2026-12-12)

- CI on 95c984f74: 29 pass, 1 skipping (Pages deploy), 0 failing. The parent session re-ran `opentui native (darwin-x64)` once after a runner network error in "Set up Bun"; it passed.
- PR #1492 merged into `fix-/keryx-desktop-architecture-ux-91cce8` at 2026-12-12T19:20:56Z, merge commit 5cf46fd60b26e64926ae2b37d49a12f4a7ab91d3. `keryx flow implemented 538 --pr …` recorded; AC1–AC10 confirmed with the CI evidence of runs 49013752931 and 49013753008 (signed as the agent session, stated).
- `keryx flow check-complete 538` refuses two gates, so the flow stays `implemented`, not `done`:
  - review: no ingested managed round. The owner ended the review after round 1, before the ingest/ledger tail ran.
  - health: no `keryx health run` report. It was not run, because it can run test suites locally, which the project rule forbids.
- Closing the flow needs the operator: either an explicit `flow complete --accept-gate review --reason …` with fresh operator words for that exception, plus a health report, or a managed review ingest.
- 2026-12-12T19:21:03.531Z - task-done: T5: CI green on the PR head: Desktop check (bun test src) and CI (bun run build)
- 2026-12-12T19:21:03.764Z - task-done: T6: Before merge: update from the feature branch (stage 0 lane) and resolve conflicts
- 2026-12-12T19:21:03.992Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-12T19:21:07.179Z - implemented: draft PR: https://github.com/MrCipherSmith/keryx/pull/1492 (warning: PR is not a draft)
- 2026-12-12T19:21:19.839Z - ac-confirmed: AC1: evidence: CI run 49013753008 (Lint and typecheck; Issues board and Desktop Metaproject acceptance legs, bun run build in apps/desktop) passed on PR head 95c984f74; type-level contract check in src/github/workspace.test.ts (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:21:20.098Z - ac-confirmed: AC2: evidence: CI run 49013752931 (Desktop check, bun test src in apps/desktop) passed on PR head 95c984f74; tests in src/github/workspace.test.ts and workspace.dom.test.tsx (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:21:20.363Z - ac-confirmed: AC3: evidence: CI run 49013752931 (Desktop check, bun test src in apps/desktop) passed on PR head 95c984f74; tests in src/github/workspace.test.ts and workspace.dom.test.tsx (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:21:20.607Z - ac-confirmed: AC4: evidence: CI run 49013752931 (Desktop check, bun test src in apps/desktop) passed on PR head 95c984f74; tests in src/github/workspace.test.ts and workspace.dom.test.tsx (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:21:20.849Z - ac-confirmed: AC5: evidence: CI run 49013752931 (Desktop check, bun test src in apps/desktop) passed on PR head 95c984f74; tests in src/github/workspace.test.ts and workspace.dom.test.tsx (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:21:21.082Z - ac-confirmed: AC9: evidence: CI run 49013752931 (Desktop check, bun test src in apps/desktop) passed on PR head 95c984f74; tests in src/github/workspace.test.ts and workspace.dom.test.tsx (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:21:21.321Z - ac-confirmed: AC6: evidence: CI run 49013752931 (Desktop check, bun test src in apps/desktop) passed on PR head 95c984f74; src/review, src/issues, src/github suites incl. workspace.boards.dom.test.tsx (boards inside the provider) (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:21:21.570Z - ac-confirmed: AC7: evidence: CI run 49013752931 (Desktop check, bun test src in apps/desktop) passed on PR head 95c984f74; whole-app fixtures (app-navigation, ssh-project, window-title, app-work-row, app-fix-findings) unchanged and passing (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:21:21.824Z - ac-confirmed: AC8: evidence: CI run 49013752931 (Desktop check, bun test src in apps/desktop) passed on PR head 95c984f74; ssh-project fixture (src/shell/ProjectNavigation.dom.test.tsx) and SSH layer tests (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:21:22.068Z - ac-confirmed: AC10: judged: PR #1492 body lists Spec AC prepared (AC14, AC15, AC20 -> stages 4, 2, 4) and Not verified (built app, real SSH host, real gh); evidence: PR #1492 description (signed: flow-orchestrator (agent session) [stated])
- 2026-12-12T19:34:34.960Z - completing
- 2026-12-12T19:34:42.063Z - completion-attempt-recorded: attempt 1: failed
- 2026-12-12T19:34:42.064Z - completion-failed: review: 5 of 5 conditions failed — ingested-round (unobserved): no managed review package exists under `.metaproject/flows/538-2026-12-12-desktop-navigation-stage-1-github-data-l/reviews/`. A flow with no recorded review has not been reviewed cleanly; it has not been reviewed. | terminal-dispositions (unobserved): no ingested round to read findings from | head-commit (unobserved): no ingested round to compare against the PR head | external-comments (violated): the external-comment record does not answer for this pull request: MrCipherSmith/keryx#1492 was last collected against da55e2936a7e035d0ffe1e6ba1dc3f5d35913e14 (round 1), but the PR head is 95c984f7464514db44a06f5fdc358100e36c2259. Everything anyone said after da55e2936a7e035d0ffe1e6ba1dc3f5d35913e14 is missing from this record, so "nothing outstanding" would be a statement about a pull request that no longer exists. Re-run `keryx review comments collect --repo MrCipherSmith/keryx --pr 1492 --sha <pr-head>`. | verifier-stats (unobserved): no ingested round to read verification stats from | health: no report; run `keryx health run` first | confirmation: Gate review is not currently failing.
- 2026-12-12T19:47:02.274Z - implemented: draft PR: https://github.com/MrCipherSmith/keryx/pull/1492 (warning: PR is not a draft)
- 2026-12-12T19:49:01.350Z - completing
- 2026-12-12T20:11:17.028Z - completion-attempt-recorded: attempt 2: passed
- 2026-12-12T20:11:17.030Z - done: completed with exceptions: health: no report; run `keryx health run` first; reason: Owner decision 2026-12-12: «Да, закрыть». review: the owner ended the review after round 1; the parent session re-checked the three major fixes in 72d7f191f. health: no local keryx health run (project rule: tests run in CI); full green CI on 95c984f74 (29 pass, 1 skipping).; operator: yes | review:ingested-round: no managed review package exists under `.metaproject/flows/538-2026-12-12-desktop-navigation-stage-1-github-data-l/reviews/`. A flow with no recorded review has not been reviewed cleanly; it has not been reviewed.; reason: Owner decision 2026-12-12: «Да, закрыть». review: the owner ended the review after round 1; the parent session re-checked the three major fixes in 72d7f191f. health: no local keryx health run (project rule: tests run in CI); full green CI on 95c984f74 (29 pass, 1 skipping).; operator: yes | review:terminal-dispositions: no ingested round to read findings from; reason: Owner decision 2026-12-12: «Да, закрыть». review: the owner ended the review after round 1; the parent session re-checked the three major fixes in 72d7f191f. health: no local keryx health run (project rule: tests run in CI); full green CI on 95c984f74 (29 pass, 1 skipping).; operator: yes | review:head-commit: no ingested round to compare against the PR head; reason: Owner decision 2026-12-12: «Да, закрыть». review: the owner ended the review after round 1; the parent session re-checked the three major fixes in 72d7f191f. health: no local keryx health run (project rule: tests run in CI); full green CI on 95c984f74 (29 pass, 1 skipping).; operator: yes | review:external-comments: the external-comment record does not answer for this pull request: MrCipherSmith/keryx#1492 was last collected against da55e2936a7e035d0ffe1e6ba1dc3f5d35913e14 (round 1), but the PR head is 95c984f7464514db44a06f5fdc358100e36c2259. Everything anyone said after da55e2936a7e035d0ffe1e6ba1dc3f5d35913e14 is missing from this record, so "nothing outstanding" would be a statement about a pull request that no longer exists. Re-run `keryx review comments collect --repo MrCipherSmith/keryx --pr 1492 --sha <pr-head>`.; reason: Owner decision 2026-12-12: «Да, закрыть». review: the owner ended the review after round 1; the parent session re-checked the three major fixes in 72d7f191f. health: no local keryx health run (project rule: tests run in CI); full green CI on 95c984f74 (29 pass, 1 skipping).; operator: yes | review:verifier-stats: no ingested round to read verification stats from; reason: Owner decision 2026-12-12: «Да, закрыть». review: the owner ended the review after round 1; the parent session re-checked the three major fixes in 72d7f191f. health: no local keryx health run (project rule: tests run in CI); full green CI on 95c984f74 (29 pass, 1 skipping).; operator: yes
