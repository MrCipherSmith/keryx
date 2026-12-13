# Flow Journal

- 2026-12-13T08:26:38.788Z - flow created
- 2026-12-13T08:29:45.659Z - task-added: T5: W2: App/AppShell wiring, reviewsGate, paletteNav, CHANGELOG, fixture migration (AC1-AC3, AC10, AC11, AC13)
- 2026-12-13T08:29:45.908Z - task-added: T6: CI green on the PR head: Desktop check and CI build
- 2026-12-13T08:29:46.170Z - task-added: T7: Before opening the PR into main: #1501 merged, origin/main merged in
- 2026-12-13T08:29:46.428Z - task-done: T1: Collect remaining context
- 2026-12-13T08:29:46.692Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-13T08:29:46.955Z - frozen: 14 criteria; checksum recorded
- 2026-12-13T08:29:47.217Z - started
- 2026-12-13T08:30:40.487Z - task-attempt: T2: started (attempt 1) — 539-T2

## Orchestrator notes (2026-12-13)

- Dispatched by the parent session as stage 4 of the navigation package.
  - Completion: one PR into `main`, opened only after #1501 is merged; otherwise wait for the parent.
  - No merge by this session: the owner approves merges into main.
- Phase 0: `keryx flow list` shows other sessions' in-progress flows (526–537). None matches, so a new flow was created without asking.
- The execution-metrics question is skipped: this is a dispatched run.
- Edit guard: `.metaproject/tasks.config.json` is absent, so it was not checked.
- Base: the worktree branch `fix-/nav-stage4-github-group-aa3cd8` was reset to `origin/cursor/nav-stage3-side-rail-b12c` @ c581cada3 (main + stage 3).
- Owner decision 2026-12-13, relayed by the parent: for a local project with no binding whose first `gh` read (D7) fails, the GitHub group stays hidden and Reviews renders as today.
  - Plan: `account.state = "error"` → today's Reviews expression, unchanged.
- Interpretations recorded in plan.md:
  - The PR sections use the snapshot's verified viewer. It equals `viewers.board` whenever that is set; under D7 `viewers.board` is null and the viewer is `gh`'s login.
  - The panel's Issues read the `repository` source, because the group's scope is the project repository (§3.3).
  - The board modal closes on navigation out of it: open session or Flow, Open in Reviews, review start.
  - The PR store reads only while `connected`, as the stage 1 hand-over asked of stage 4.
    - Consequence: in the D7-error case, Reviews' `rulesTarget` fallback has no board identity.
    - Accepted as a minor edge of an edge.
- Workers: W1 (T2, components) runs first. W2 (T5, App wiring and fixtures) consumes W1's exports.
- 2026-12-13T09:05:42.085Z - task-done: T2: Implement per plan

## T2 (539-T2): DONE_WITH_CONCERNS, accepted, commit a9bd7c45f

- The reply had the `STATUS:` line and prose only, with no `subagent-result` JSON file, so contract validation was not run. Journaled; no enforcement is set in metaproject.json.
- Orchestrator check:
  - `cd apps/desktop && bun run build` exit 0;
  - I read the diffs of ui.tsx, ReviewDetail, ReviewBoard, workspace/account, SideRail, SidePanel and GitHubPanel.
- Tests the worker ran alone, all green:
  - `sections.test` 12;
  - `sideGroups.test` 3;
  - `overlay.dom` 5;
  - `SideRail.dom` 24;
  - `GitHubPanel.dom` 18;
  - `GitHubBoardModal.dom` 5;
  - `workspace.dom` 25;
  - nine existing neighbours.
- Red checks: reverting the overlay/Esc checks fails the AC6 tests; reverting `pullsEnabled` fails the new workspace test.
- Deviations accepted:
  1. extra pure helpers in `sections.ts`;
  2. a `rulesCommand` test seam on `GitHubPanelContent`;
  3. the This session strip also on Issues (spec §7.6 names both);
  4. the rail dot and separator CSS in `GitHubPanel.css`;
  5. the `SideGitHubGroup` type export;
  6. the close guard only inside a GitHub layer;
  7. `useOverlayOpen` falls back to `overlayOpen()` while its own layer is not on the stack.
- `behavior_changes` marked `needs_operator`. There is no operator in this dispatched run, so the orchestrator decided under the dispatch constraints and the spec:
  - (a) Panel wording ("Waiting on you", "Yours", "Others", "Assigned to you", mark texts, empty states): kept. It is the spec's §7.6 names in English, in the existing screens' sentence case.
  - (b) Initial focus in the board modal is the header Close button (Dialog's default trap): kept, as every `Dialog` does. Focusing the board's search would be a new kit behaviour.
  - (c) An Issues viewer-read failure offers **Retry**, plus **Choose an account** only on an access refusal: kept, because AC12 asks for Retry.
- Concerns recorded, not fixed (outside T2's scope):
  - `github/pulls.ts` doc comments still call `enabled` "where the board is mounted today". Stale; left for the review round.
  - The Esc stack is in mount order, so a parent and child `Dialog` mounted in one commit register child-first (pre-existing). It does not arise for a dialog opened over an open board.
- Not verified by the worker:
  - the whole suites;
  - layout and CSS (happy-dom);
  - a built app or WKWebView;
  - a real `gh`.
- ⌘F is asserted through the `select` event, because happy-dom's `select()` does not move focus.
- Environment: the worktree has no `node_modules`. `apps/desktop/node_modules` is a symlink to the main checkout's (same `bun.lock`). It is NOT gitignored (the rule matches directories only), so it is never staged and is removed before the PR. The post-commit hook rewrites tracked `.metaproject/data/gdgraph/*` artifacts; they are never staged in this flow.
- 2026-12-13T09:05:59.956Z - task-attempt: T5: started (attempt 1) — 539-T5
- 2026-12-13T09:28:52.778Z - task-done: T5: W2: App/AppShell wiring, reviewsGate, paletteNav, CHANGELOG, fixture migration (AC1-AC3, AC10, AC11, AC13)

## T5 (539-T5): DONE_WITH_CONCERNS, accepted, commit 00130ceed

- Orchestrator check:
  - `bun run build` exit 0;
  - I read the App.tsx, AppShell.tsx and CHANGELOG diffs.
- What the worker ran, each alone, all green:
  - fixtures app-navigation, app-work-row, app-fix-findings, issue-question-resume, issue-permission-resume, ssh-project, window-title;
  - `paletteNav.test` 5;
  - `reviewsGate.dom` 9;
  - `ProjectNavigation.dom` 10 (3 runs);
  - `App.dom` 6.
- Red checks: `paletteNav` against six views, `reviewsGate` before its module existed, and six mutations of the wiring, each caught by a named fixture or test.
- Deviations accepted:
  - `showView` (closes the board modal) is used for every navigating `setView`, including `openSettings` and `go`. `closeSettings` keeps `setView`.
  - `openFlowFromBoard` is renamed `openFlow`.
  - `issueWork.chooser` is moved after the board modal, so a chooser opened from the Issues board draws over it.
  - `reviewsGate` draws nothing for a reason-less ready gate, a state `githubGates` never produces for Reviews.
  - `paletteNav.test` registers the DOM.
- `behavior_changes` marked `needs_operator`. There is no operator in this dispatched run, so the orchestrator decided under the spec:
  1. Palette groups "Side panel" (Show session panel, Show changed files) and "GitHub" (the four GitHub items); Settings follows them. Kept: §6.2 names the commands, not their groups.
  2. no-repository: the spec sentence is split into the EmptyState title "Reviews work on GitHub pull requests" and the body "This project has no GitHub repository.". Kept: the words are the spec's, with no account button.
  3. Opening Settings closes the board modal, which would otherwise cover Settings. Kept.
- Fixture surfaces replaced: the worker's list is carried into the PR body. In short:
  - the PR nav dot → the GitHub rail button's name and dot;
  - board visits → the GitHub group, then Expand;
  - the SSH title account button → Reviews only, or the project menu;
  - the SSH this-computer blocked screen → no GitHub group, Reviews working with the host account.
- Not covered by a test:
  - the item modal's `ghLogin` fallback for `issueLogin` and `onIssueWork`;
  - `openSettings` closing the board modal;
  - the chooser drawing over the board.
- Noticed, not touched (stage 2): `issueWork.chooser` renders before `GitHubItemModal`, so a chooser opened from the item modal's issue work draws under it.
- 2026-12-13T09:29:19.183Z - task-attempt: T4: started (attempt 1) — review round 1
- 2026-12-13T09:52:01.939Z - task-added: T8: Fix round 1 FA: layer, GitHub panel, kit and board tests (R1-M1,M5-M8; m4-m8,m10,m13-m16)
- 2026-12-13T09:52:02.170Z - task-added: T9: Fix round 1 FB: App, Reviews, palette and fixtures (R1-M2-M4; m1-m3,m9,m11,m12)
- 2026-12-13T09:52:02.762Z - task-attempt: T8: started (attempt 1) — 539-T8
- 2026-12-13T09:52:02.992Z - task-attempt: T9: started (attempt 1) — 539-T9

## Review round 1 (branch @ 00130ceed, base c581cada3)

- Package: `.metaproject/reviews/2026-12-13-review-flow-fix-nav-stage4-github-group-aa3cd8-r02`.
  - The first package, without `-r02`, was planned with a mistyped base ref (`c581cada3e`). The scope fell back to a wider range that included stage 3.
  - It was not dispatched, and is left in place: packages are never deleted.
- Preflight:
  - `keryx review budget`: under the 3 USD ceiling.
  - Memory search (one call, accepted only): no entry intersects the change.
  - `review plan --unattended` is refused for an agent, so the round ran attended.
- Roster: `review required --depth auto` printed 11 reviewers. The caller's brief narrowed the round to logic, frontend, ui-ux, testing practices and regression. It is not recorded as an operator override, because `override-reviewers` accepts only a plain-yes answer to a question the operator was asked.
  - Not run: architecture, degradation, highload, layout, performance, security-code.
- Dispatches not run:
  - logic over slice-01 (flow package and CHANGELOG);
  - logic and frontend over slice-05 (fixtures; testing practices covered it).
- Not run:
  - tests-to-run (project rule: CI runs the suites);
  - the mutation pass (same rule; the testing reviewers left 53 candidates in their raw results);
  - the verifier (Wave C);
  - the premise judge (Wave D). This is the proportional round the caller asked for.
- Results: 10 of 10 dispatches returned results, each written to `raw/`.
  - After deduplication: 8 major, 16 minor and 7 info.
  - Consolidated in `<package>/fix-round-1.md`.
  - Majors:
    - a failed SSH re-read closes the group and the board for good;
    - Settings discards the board;
    - palette side-panel commands do nothing on Settings;
    - Reviews dead end while not connected;
    - Flows ⌘F under the board modal;
    - stale Watching marks;
    - a `gh` error banner that sticks after binding;
    - the panel's Issues list hanging after an SSH repository switch.
- Merge: `origin/main` (#1501 merged as 2e4ace18d, plus #1504 docs and #1505 release notes) was merged as ea77fcc5d, with no conflicts, before the fix round.
- Fix round 1 is split into two parallel workers with disjoint files:
  - T8 (FA): layer, panel, kit and board tests;
  - T9 (FB): App, Reviews, palette and fixtures.
- 2026-12-13T10:07:26.605Z - task-done: T9: Fix round 1 FB: App, Reviews, palette and fixtures (R1-M2-M4; m1-m3,m9,m11,m12)
- 2026-12-13T10:14:34.287Z - task-done: T8: Fix round 1 FA: layer, GitHub panel, kit and board tests (R1-M1,M5-M8; m4-m8,m10,m13-m16)

## Fix round 1 results

- **T9 (FB), commit ed5412b1b, DONE_WITH_CONCERNS:**
  - Items fixed: R1-M2, M3, M4, m1, m2, m3, m9, m11, m12. Each was seen red without its fix except m2, which keeps the same render.
  - New fixture `reviews-account-error.fixture.tsx` (the owner-decision D7 case), registered in `ProjectNavigation.dom.test.tsx`.
  - `suggested_fix` diverged on R1-M3: the palette's board commands also leave Settings first, because the board is hidden there since R1-M2.
  - Behaviour choices, kept by the orchestrator:
    - `remoteLogin` closes a board kept under Settings, so the sign-in terminal is not covered;
    - `closeSettings` skips its focus restore while any overlay is open, the same pattern as `revealSession`.
  - Known limit, reported and not fixed: after a Settings round trip the remounted board records the Settings Back button as its opener, so closing it afterwards does not return focus to Expand.
- **T8 (FA), commit a7b07162d, DONE_WITH_CONCERNS:**
  - Items fixed: R1-M1, M5, M6, M7, M8, m4–m8, m10, m13–m16.
  - New `FlowsBoard.dom.test.tsx`, plus tests in ReviewBoard/ReviewDetail for the overlay and Esc gates inside a Dialog.
  - Red checks mostly used temporary mutant files.
  - `suggested_fix` diverged on R1-M1: the banner is scoped by source.
    - ssh-host shows `ssh.error`;
    - this-computer shows `account.error`, then `browsing.accountError` / `repositoryError`.
    - The host list's error is not shown in a this-computer group, which reads with a different account.
  - Kept: the repository sits before the account in the head; the state badge is on row line 1.
  - Concern: FA briefly swapped HEAD versions of `account.ts` / `GitHubPanel.*` into the shared worktree for red checks, and FB's fixture runs may have overlapped. The orchestrator therefore re-ran everything after both finished (below).
- Orchestrator verification on the final tree:
  - `bun run build` exit 0;
  - `bun test src/shell/ProjectNavigation.dom.test.tsx src/App.dom.test.tsx`: 17 pass, 0 fail (it runs every whole-app fixture in its own process);
  - app-navigation, ssh-project, reviews-account-error and app-work-row through a wrapper that prints a marker after the fixture's top-level await: all completed, exit 0.
- Privacy: the committed `resolved/T2.dispatch.json` and `T5.dispatch.json` carried the absolute worktree path, which contains the local username. It is replaced with `<project-root>`.
- Narrow re-check:
  - The `review plan` for round 2 did not find round 1: the round 1 package is not committed, so local-package lookup said none. It planned a fresh full round as `-r03`; that package is left undispatched.
  - Instead one `review-logic` dispatch re-checks the two fix commits (ed5412b1b, a7b07162d). It returns a disposition for every R1-* id and any regressions the fixes introduced. Result: `r02/raw/review-logic-recheck.txt`.
- 2026-12-13T10:27:26.550Z - task-added: T10: Fix round 2: palette leaves Settings without restoring the board (F-001), repository error with a saved repository (F-002), Reviews unavailable text names read failures (F-003)
- 2026-12-13T10:27:26.784Z - task-attempt: T10: started (attempt 1) — 539-T10
- 2026-12-13T10:27:27.018Z - task-attempt: T4: started (attempt 2) — re-check of fix round 1: 21 closed, 3 regressed (F-001, F-002 major; F-003 minor)

## Re-check of fix round 1 (review-logic, head a7b07162d)

- Dispositions: 21 closed. Three regressed: the original defect is gone, but the fix introduced a new one.
  - R1-M3 → F-001 (major): palette commands leave Settings through `closeSettings()`, which restores the kept board or Project Settings over the requested panel.
  - R1-M1 → F-002 (major): the this-computer banner shows the repository discovery error even when a saved repository makes discovery unused. On a host where discovery always fails, the banner never goes away.
  - R1-M4 → F-003 (minor): the Reviews unavailable text says "no account or repository" even when the reads failed.
- F-004 (info): the known limit, focus after a Settings round trip, is confirmed. Not fixed.
- The reviewer's answers on the orchestrator's questions, all clean:
  - keep-last-good never keeps another project's list (`ProjectWindow` is keyed by cwd);
  - a successful read always applies, so an account that is gone, in error or timed out still disconnects;
  - Esc on the Settings round trip;
  - a dropped connection clears the board;
  - the subscriptions re-read;
  - the Issues key matches the store key.
- Fix round 2: T10, one worker for F-001, F-002 and F-003.
- 2026-12-13T10:38:36.150Z - task-done: T10: Fix round 2: palette leaves Settings without restoring the board (F-001), repository error with a saved repository (F-002), Reviews unavailable text names read failures (F-003)
- 2026-12-13T10:46:53.161Z - task-added: T11: Fix round 3: shared account/repository helpers (F-005), clear the Project Settings return on any exit from Settings (F-006, pre-existing), displayReason in Reviews text (F-007)
- 2026-12-13T10:46:53.405Z - task-attempt: T11: started (attempt 1) — 539-T11
- 2026-12-13T10:46:53.645Z - task-attempt: T4: started (attempt 3) — re-check 2: F-001..F-003 closed; F-005 minor, F-006 major pre-existing, F-007 info
- 2026-12-13T10:52:50.677Z - task-done: T11: Fix round 3: shared account/repository helpers (F-005), clear the Project Settings return on any exit from Settings (F-006, pre-existing), displayReason in Reviews text (F-007)

## Fix round 2 and 3 results, review loop closed

- **T10 (a42da1b3c): F-001, F-002 and F-003 fixed.** Each assertion was seen red. The worker ran:
  - `reviewsGate.dom` 17 / `GitHubPanel.dom` 33;
  - `ProjectNavigation` + `App.dom` 17/17;
  - app-navigation and ssh-project through the wrapper.
- **Re-check 2 (review-logic, `r02/raw/review-logic-recheck-2.txt`):** F-001, F-002 and F-003 are closed, and a42da1b3c introduced no behavioural regression. It raised:
  - F-005 (minor): the Reviews helper duplicated the account and repository choice;
  - F-006 (major, pre-existing on main 2e4ace18d): `settingsProjectReturn` stays armed when Settings is left by any route but Back;
  - F-007 (info): the Reviews text kept the CLI's category prefix.
- **T11 (1db84b46f): F-005, F-006 and F-007 fixed.**
  - F-006 and F-007 were seen red; F-005 is behaviour-neutral.
  - F-006 uses `useLayoutEffect` rather than the suggested `useEffect`, so a pending disarm cannot run after an arming handler.
  - Kept (F-007): `displayReason` strips any leading `word:`, as in the GitHub panel banner.
- **Orchestrator check:**
  - I read the T11 diff in full;
  - `bun run build` exit 0;
  - `bun test` ProjectNavigation + App.dom + reviewsGate.dom: 34/34.
- **No reviewer re-checked T11.** The diff is small and the round is proportional, as the caller asked. Stated in the PR.
- **Review loop:**
  - No open finding at minor or above from round 1, re-check 1 or re-check 2.
  - Info items are left as owner questions: UX-005 latency, shortcuts in the board modal, Esc in board search, PR-detail Esc focus, the always-true dot check, the duplicated §7.2 table, and `--fg-subtle` contrast.
  - F-004 (known limit): after a Settings round trip, closing the re-shown board does not return focus to Expand.
- **Follow-ups seen during the work, not in scope:**
  - `ChangesPanel.tsx:92` throws when the changes command answers null.
  - `onMenuPanel` / Ctrl+\` / ⌘⇧B on Settings only change the pref (pre-existing).
  - The stage 2 `issueWork.chooser` draws under the item modal.
- **Review packages:**
  - `-r02` is round 1 and holds both re-checks.
  - `-r03` was planned and never dispatched.
  - The first package, without a suffix, had the wrong base.
  - None is committed: their payloads and raw results hold absolute local paths. They stay in the worktree.
- 2026-12-13T10:53:16.993Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-13T10:53:17.227Z - task-done: T7: Before opening the PR into main: #1501 merged, origin/main merged in
