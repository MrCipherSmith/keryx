# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

Test commands run in CI (`Desktop check` runs `cd apps/desktop && bun test src`; `CI` runs `bun run build` in `apps/desktop`). Locally only the typecheck runs, plus a single file while it is being fixed (project rule). Spec criteria are named as "spec ACn".

## Criteria

- AC1: (spec AC1) The project window's menu is exactly Sessions, Flows, Reviews, Metaproject in that order; ⌘4 opens Metaproject; ⌘5 and ⌘6 open nothing (`projectViewForKey` gives undefined and the view does not change). [verify: exec `cd apps/desktop && bun test src/shell`]
- AC2: (spec AC2) The palette has "Go to" items for the four modules and none for Pull requests or Issues; "Show session panel" and "Show changed files" are always there; "Open pull requests", "Open issues", "Open pull request board" and "Open issue board" are there only while GitHub is connected, and each does what §6.2 says. [verify: exec `cd apps/desktop && bun test src/shell`]
- AC3: (spec AC3) Reviews follows §3.2. With `account.state` `ready`: `no-repository` explains the reason with no account button; `skipped` and `no-account` show "GitHub is not connected" with "Choose an account"; `ssh-host-unavailable` shows the SSH screen; on an SSH project reading through this computer, Reviews works with the host account even without `localGitHub`. While `loading` it draws nothing. After the first-read `error` (including the owner-decision D7 case: local project, no binding, failed `gh` read) it renders as today, not blocked. While connected, "Choose a pull request" opens the GitHub group on Pull requests and the module stays Reviews. [verify: exec `cd apps/desktop && bun test src/reviews src/shell`]
- AC4: (spec AC9) For every row of the §7.2 table, a test checks the following, including the two SSH "this computer" rows where the gates differ: the GitHub rail button is present exactly when `connected`; `reason` and `reviewReason` are as the table says. With the GitHub group open, `connected` turning false closes the panel. While the account is `loading` a remembered GitHub group is kept and not drawn. [verify: exec `cd apps/desktop && bun test src/github src/panels`]
- AC5: (spec AC10) In the GitHub panel: a PR lands in exactly one §7.6 section (waiting on you, yours, others) by GitHub fields only; an unread reply does not move a PR into "waiting on you" (the row gets an unread mark instead); the shown session's subject appears in the pinned "This session" strip and in its own section; "Others" is collapsed by default, and section folding persists in `githubCollapsedSections` under the `GITHUB_SECTIONS` ids; the PR list has no "Load more" while the Issues list does when there is a next page. [verify: exec `cd apps/desktop && bun test src/github`]
- AC6: (spec AC13) Expand opens the board modal (`Dialog size="full"`) for the shown sub-tab: on Issues with a Project, dragging a card changes its Project status; choosing a card opens its detail inside the board and no second modal; ⌘F inside the Pull requests board modal focuses the board's search (the board's overlay checks do not count the board modal itself), while a dialog opened over the board still turns ⌘F off; Esc in the board's PR detail closes the detail before the modal; closing the modal returns focus to Expand. [verify: exec `cd apps/desktop && bun test src/github src/components`]
- AC7: (spec AC14) With the side panel closed and the GitHub group never opened, a watcher status read with a new `lastSuccessAt` makes the layer re-read the PR snapshot, and the GitHub rail button shows the Pull requests indicator (visible dot and the accessible name "GitHub, Review or changes requested"). [verify: exec `cd apps/desktop && bun test src/github src/panels`]
- AC8: (spec AC18) The item modal opened from a row of the Pull requests list shows the next row of that same list on ↓ (and the previous on ↑). [verify: exec `cd apps/desktop && bun test src/github`]
- AC9: (spec AC20) "Mark N as read" in the item modal (the read-receipt store) removes the row's unread-replies mark and turns the indicator off when nothing else needs the viewer. [verify: exec `cd apps/desktop && bun test src/github`]
- AC10: The Pull requests and Issues screens are gone from `App.tsx`: `View` and `PROJECT_VIEWS` have no `review` or `issues`; `openBoard` opens the board modal; the title-bar GitHub account button appears only on Reviews; the PR store reads only while `connected`; the Desktop typecheck and build pass. [verify: exec `cd apps/desktop && bun run build`]
- AC11: The whole-app fixtures (navigation, work row, fix findings, issue question and permission resume, SSH project, window title) pass after moving their Pull requests and Issues steps to the board modal, with the board behaviour they assert unchanged. [verify: exec `cd apps/desktop && bun test src/shell src/App.dom.test.tsx`]
- AC12: Failure scenarios in the GitHub panel: a failed PR read keeps the last rows and shows the error with "Try again", which reads again; a failed Issues viewer or list read shows the error with "Retry"; an account re-read failure while connected keeps the group and shows the error with "Choose an account". [verify: exec `cd apps/desktop && bun test src/github`]
- AC13: `CHANGELOG.md` `[Unreleased]` says that ⌘4 is now Metaproject, that ⌘5 and ⌘6 are free, where Pull requests and Issues live now (the GitHub rail group, Expand for the full boards), and that Reviews has the new empty screens. [verify: judged]
- AC14: The PR lists what was not verified: no built app, no real SSH host or `gh`, no WKWebView; spec AC1–AC3, AC9, AC10, AC13, AC14, AC18 and AC20 are closed by tests. [verify: judged]
