# Desktop navigation stage 1: GitHub data layer (R12)

## Problem

Keryx Desktop's GitHub state is spread over the project window and the boards. `ProjectWindow` (`apps/desktop/src/App.tsx`) holds the project's GitHub account, the SSH account variants and the "read through this computer" (`localGitHub`) state; `ReviewBoard` reads its own pull-request snapshot, computes the Pull requests indicator and owns the PR-watcher status reads through `ReviewWatcher`; `IssuesBoard` reads its own issues snapshot and loses it on every visit. The navigation rework (`docs/requirements/keryx-desktop-navigation/`, frozen 2026-12-12) moves Pull requests and Issues into a side-panel group and modals (stages 2 and 4). Those need one per-window source of GitHub state that works while no board is mounted.

## Expected outcome

Stage 1 of `docs/requirements/keryx-desktop-navigation/implementation-plan.md` ("Этап 1"):

- `apps/desktop/src/github/workspace.tsx` provides the `GitHubWorkspace` contract of spec §7.3 per project window, including both gates of §7.2 (`connected`/`reason`, `reviewConnected`/`reviewReason`), `account` (with `state`), both logins (`viewers.board`, `viewers.review`), `source`, `pulls`, `watcher`, `pullsIndicator`, `issues`, `open`, `openBoard`.
- The watcher status read (60 s, 15 s while the dialog is open, on focus and on visibility return) and the PR-snapshot refetch on a new `lastSuccessAt` live in the layer; `ReviewWatcher` stays the toggle and dialog and reports through `setDialogOpen` and `applyResult`. Desktop adds no GitHub polling.
- The Pull requests indicator is computed in the layer by today's formula, with `carriedAttention` and the read-replies subscription.
- `ReviewDetail`'s `onDiscussionLoaded`, `onRunSnapshot`, `onRefreshBoard`, `onAccessLost` go to the layer.
- `ReviewBoard` and `IssuesBoard` take their data from the layer; the issues snapshot persists between visits and is refetched on each show.
- Account state moves from `ProjectWindow` into the layer; its readers read it from the layer.
- `open`/`openBoard` switch to today's screens.
- The UI does not change.

## Out of scope

- Any visible UI change, the item modal (stage 2), the side rail and groups (stage 3), the GitHub group and board modal (stage 4).
- Moving call sites to `open` (stage 2) and switching any screen to the new gates (stage 4).
- GitHub polling in Desktop; Rust (`src-tauri`) changes.
