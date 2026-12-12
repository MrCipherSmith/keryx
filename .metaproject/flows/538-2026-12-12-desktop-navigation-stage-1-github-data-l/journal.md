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
- 2026-12-12T08:57:40.531Z - task-done: T2: Implement per plan
