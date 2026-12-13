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
