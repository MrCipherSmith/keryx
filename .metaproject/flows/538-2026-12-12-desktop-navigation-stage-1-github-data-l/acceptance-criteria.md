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

Test commands run in CI (`Desktop check` runs `cd apps/desktop && bun test src`; `CI` runs `bun run build` in `apps/desktop`); locally only the typecheck runs (project rule).

## Criteria

- AC1: `apps/desktop/src/github/workspace.tsx` exports a per-project-window provider and a `GitHubWorkspace` type with every field and signature of spec §7.3 (`connected`, `reason`, `reviewConnected`, `reviewReason`, `account { state, project, error, ssh?, browsing?, reload }`, `viewers { board, review }`, `source`, `pulls { snapshot, loading, error, refresh, noteDiscussion, noteRunSnapshot }`, `watcher { status, reload, setDialogOpen, applyResult }`, `pullsIndicator`, `issues { snapshot, loading, error, refresh, loadMore }`, `open`, `openBoard`) and `ProjectWindow` provides it; the Desktop typecheck passes. [verify: exec `cd apps/desktop && bun run build`]
- AC2: Every row of both §7.2 tables is covered by a test of the layer's gate computation for both gates (`connected`/`reason` and `reviewConnected`/`reviewReason`), including the two SSH "this computer" rows where the gates differ, and `account.state` `loading` and first-read `error` give both gates false with null reasons. [verify: exec `cd apps/desktop && bun test src/github`]
- AC3: With no board mounted, a watcher status read that returns a new `lastSuccessAt` makes the layer re-read the PR snapshot, and when that snapshot has a PR needing the viewer's attention the layer's `pullsIndicator` becomes `attention`; the layer reads the watcher status every 60 s, every 15 s while `setDialogOpen(true)`, on window focus and on visibility return, and adds no other GitHub reads. [verify: exec `cd apps/desktop && bun test src/github`]
- AC4: A change of the project's account (the board login changes) resets the layer's `pulls` and `issues` snapshots: neither shows the previous account's data, and `pulls` reads again for the new account. [verify: exec `cd apps/desktop && bun test src/github`]
- AC5: Marking a PR's addressed replies read in the read-receipt store (`markRepliesRead`) clears the layer's `attention` indicator when no other PR needs attention, with no board mounted. [verify: exec `cd apps/desktop && bun test src/github`]
- AC6: `ReviewBoard` and `IssuesBoard` take their snapshot and read actions from the layer inside a project window (no own `fetchReviewBoard`/issue-list read there), `ReviewDetail`'s `onDiscussionLoaded`, `onRunSnapshot`, `onRefreshBoard`, `onAccessLost` reach the layer, and the issues snapshot is kept between visits and read again on each show; the existing `ReviewBoard` and `IssuesBoard` tests pass. [verify: exec `cd apps/desktop && bun test src/review src/issues src/github`]
- AC7: The UI does not change: the existing whole-app fixtures (navigation, work row, fix findings, SSH project, window title) and the Reviews tests pass with only the account-state move, with the same GitHub read counts they assert today. [verify: exec `cd apps/desktop && bun test src`]
- AC8: SSH reading through this computer keeps two logins: the Pull requests board and Issues read with `viewers.board` (this computer's login) and Reviews and the issue origin read with `viewers.review` (the host account), and Reviews keeps working with the host account when `localGitHub` is missing; the SSH project fixture passes. [verify: exec `cd apps/desktop && bun test src/App.dom.test.tsx src/shell`]
- AC9: Failure scenario: a watcher status read failing with an `access:` error clears the layer's PR snapshot and indicator (access lost), while a failure without `access:` keeps the snapshot and exposes the read error on `watcher`. [verify: exec `cd apps/desktop && bun test src/github`]
- AC10: Not verified in a built app: the PR lists the stage's untested paths (built app, real SSH host, real `gh`) and which spec AC it prepares (AC14, AC15, AC20 are observable in stages 4, 2, 4). [verify: judged]
