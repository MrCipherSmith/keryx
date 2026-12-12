# Plan

Sources: spec `docs/requirements/keryx-desktop-navigation/specification.md` §2 (current state at `925cff9fa`), §7.2, §7.3, §7.4; plan "Этап 1". Line refs below are to `apps/desktop/src` at `d9d372419` (same code as `925cff9fa`).

## Approach (chosen)

Move the existing state machines out of the components into hooks owned by the layer, verbatim where possible, so behaviour stays the same; the components become views over the layer. Rejected: a second, independent read in the layer next to the boards' own reads (doubles GitHub reads; the spec says the boards stop reading themselves); rewriting the board read logic (regression risk in `ReviewBoard`'s seed, carried-attention and badge handling).

### Files

| File | Role |
|---|---|
| `github/workspace.tsx` | §7.3 types (`GitHubWorkspace`, `GitHubReason`, `GitHubItemRef`, `GitHubListContext`, `WatcherStatus` = `ReviewWatcherSnapshot`), `GitHubWorkspaceContext`, `useGitHubWorkspace()` (throws outside a provider), `useOptionalGitHubWorkspace()`, `useGitHubWorkspaceState(options)` (the layer), `GitHubWorkspaceProvider` (calls the hook, provides the context, renders children; used by tests). `ProjectWindow` calls `useGitHubWorkspaceState` and wraps its tree in `GitHubWorkspaceContext.Provider`. |
| `github/gates.ts` | pure `githubGates(input)` for §7.2 (both tables, `account.state`). |
| `github/account.ts` | `useGitHubAccountState` — the account code moved from `App.tsx:270–413, 956–961` (registration, `refreshGitHubAccount`, `refreshSshBrowsing`, SSH preference, `sshGitHub`, `browsing`, `localGitHub`, both logins) plus the D7 `gh` read. |
| `github/pulls.ts` | `usePullsStore` — `ReviewBoard`'s read machine moved from `RepositoryBoard` (`ReviewBoard.tsx:152–377, 483–513`); `useWatcherStore` — `ReviewWatcher`'s status read (`ReviewWatcher.tsx:33–84, 94–97`); `usePullRequestsLayer` composing both plus the indicator (`ReviewBoard.tsx:538–540`). |
| `github/issues.ts` | the layer's issues store over `useIssueCollection` with params handed in by the mounted `Collection`. |
| `review/ReviewBoard.tsx`, `review/ReviewWatcher.tsx`, `issues/IssuesBoard.tsx`, `issues/useIssueCollection.ts`, `App.tsx` | rewired; no rendered output change. |

All platform calls the layer makes go through an injectable `deps` object (defaults: `projectRegister`, `getProjectGitHubAccount`, `listGitHubAccounts`, `listSshGitHubAccounts`, `discoverSshGitHubRepositories`, `fetchReviewBoard`, `reviewWatcher`, `requestIssues`, `subscribeSessionReview`) so layer tests need no module mocks (bun module mocks outlive a test file; `App.tsx:219`).

### Account and gates (§7.2)

- Account code moves unchanged from `ProjectWindow`. `viewers.review` = today's `reviewViewer` (`App.tsx:274`), `viewers.board` = today's `boardViewer` (`App.tsx:285`); `null` for `undefined`. `source` = `this-computer` when `host && preference.source === "local"`, `ssh-host` for other SSH, `project` for local.
- D7 needs to know whether `gh` has an active account for a local project with `eligible && !configured`. After each project-account read that finds that case, the layer reads `listGitHubAccounts()` **without delaying** `account.project` (today's UI timing stays): a separate state, revision-checked like the other reads. Active = an entry with `active: true` (spec table wording). A failed list read counts as no active account.
- `account.state`: `ready` once the project account has been read and, for the first read, every read the gate needs has settled (the D7 list for local `eligible && !configured`; for SSH reading through this computer, the desktop account list and the repository discovery). `error` when the first project-account read failed and none has succeeded. `loading` otherwise. A later failed read keeps `ready` and sets `account.error` (§7.2).
- Gates only when `ready`; `loading`/`error` → both false, both reasons `null`.
- Local project rows in order: `!eligible` → `no-repository`; `configured && !login` → `skipped`; `configured && login` → connected; `!configured` → connected if D7 active, else `no-account`. Same values for both gates.
- SSH rows ignore `eligible`: spec §7.2 says the SSH rows coincide with today's `sshGitHubBlocked` and `browseBlocked` (`App.tsx:954–962`), and neither reads `eligible` (the SSH fixture `test/ssh-project.fixture.tsx` reads Reviews with `eligible: false`). Host source: both = `viewers.review ? connected : ssh-host-unavailable`. This computer: `connected` = `localGitHub ? true : ssh-browsing-unavailable`; `reviewConnected` = `viewers.review ? true : ssh-host-unavailable`.
- `account.reload()` = today's `refreshGitHubAccount`; extras (not in §7.3, added for today's callers): `account.applySaved(account)` (Project Settings `onSaved`, `App.tsx:1103–1109`), `account.ssh`/`account.browsing` exactly today's objects (`browsing.onLocalIntegrations` comes from the window's navigation handlers).
- App keeps today's UI expressions, computed from layer values: `reviewDisconnected` (`App.tsx:735`), `offerGitHub`, `sshGitHubBlocked`, `browseBlocked`, `hostIssueOrigin`, `issueViewer`, etc. **No screen reads the new gates in this stage** (stage 4 does).

### Pull requests (`pulls`, `watcher`, `pullsIndicator`)

- `usePullsStore({ cwd, expectedViewer, load, viewOnly, enabled, subscribeSessionReview })` holds what `RepositoryBoard` holds today for reading: `read` (ReadState), `scope`, `repo`, `carriedAttention`, `snapshots` cache, `attempt`/`refresh`, `identity`, `sequence`, `seeded`, `seedFor`, `pendingBadges`, `updateRunSummary` (+ `subscribeSessionReview` unless `viewOnly`), `noteDiscussion`, `accessLost`, the load effect, the seed effect, the receipt subscription and `attentionPrs` with its write-back to `carriedAttention`. Code moves as is.
- State is keyed by `[cwd, expectedViewer?.toLowerCase(), localGitHub]` (today `ReviewBoard`'s `ProjectBoard` key plus App's board key `App.tsx:1076`): a key change resets everything (what the remount did) and reads again. `selectRepo` resets the same way (what `RepositoryBoard`'s `[cwd, repo]` key did). Derive values against the current key so no render shows the old account's data.
- The board's UI state stays in the board. The store calls a view the board attaches (`attachView`, set in a layout effect, so it is attached before the store's first load effect runs) synchronously inside the load callback, in today's order: on an identity change the view does `clearPrivateView(true)`; the view runs today's filter-key step (`readReviewFilters`/`setFilters`/`setGrouping`), `setSelected(...)`, `setDismissedWarning("")`, and returns the filters it leaves in place, which the store's seed decision uses exactly as `nextFilters` today (`ReviewBoard.tsx:290–336`). `accessLost` calls the view's `clearPrivateView()` and `filterKey.current = undefined`. With no view attached the store loads the default scope (`open`, no period) and seeds from it. Attaching to a store that already has a snapshot calls the view's loaded step once (needed by stage 4's board modal).
- The board hands its scope (`state`, `period`) to the store in a layout effect; detaching restores the default scope.
- The 6-second badge poll, rules/subscriptions read, `revalidatedReviews`, focus request, filters, selection, alternatives stay in the board; the badge poll writes through `pulls.board.mergeBadges(snapshot, cards)` (today's `pendingBadges` + `setRead` merge, `ReviewBoard.tsx:431–445`).
- `useWatcherStore({ cwd, target, command, enabled, onPoll, onAccessLost })`: today's `ReviewWatcher.request` for `status` only, keyed by `target` (what the `key={JSON.stringify(watcherTarget)}` remount did): initial read, interval `dialogOpen ? 15000 : 60000`, `visibilitychange` and `focus` (only when `!document.hidden`), a read while one is pending is skipped, `previousPoll` and the `lastSuccessAt` rule (`ReviewWatcher.tsx:47–51`) call `onPoll` (store `refresh` + poll counter), `access:` → `onAccessLost` (store `accessLost`). `applyResult(status)` drops in-flight reads (sequence bump) and goes through the same `previousPoll` rule. `watching` = `state === "enabled" && installed` for the current target. Reads run while the board would be mounted today and not `viewOnly`; target `null` is read too, as today (`ReviewBoard.tsx:669`).
- `ReviewWatcher` keeps the button, dialog, `open`, draft, mutations (`command` for `enable`/`pause`/`resume`, `working`, `actionError`, access error → `onAccessLost`), and gets `status`/`error` from the store; `setDialogOpen(open && active)`; the button and Retry call `reload()`; a mutation result goes to `applyResult`.
- Indicator, today's formula: `attention.size ? "attention" : watching for the snapshot's target ? "watching" : null`. The layer's `pullsIndicator` is that value while the board would be mounted today (App's `currentNotice` gate, `App.tsx:756`), else `null`.
- Where the store runs: inside a project window, `ProjectWindow`'s layer runs it with `enabled` = today's board-mount condition (`localBrowsing ? !!localGitHub : host ? !!reviewViewer : !(configured && !login)`), `load` = `fetchReviewBoard` with `localGitHub` when reading through this computer, `expectedViewer` = `viewers.board`. `ReviewBoard` inside a provider uses the layer; outside one (its own tests) it runs `usePullRequestsLayer` itself from its props (`load`, `expectedViewer`, `viewOnly`, `watcherCommand`), so `ReviewBoard.dom.test.tsx` keeps working unchanged. `onIndicatorChange`, `onWatcherPoll`, `onIdentityChange` keep working in both modes; App stops passing them and reads the layer (`pullsIndicator`, `watcher` poll counter for the Reviews `reloadSignal`, the snapshot identity for `rulesTarget`).
- `ReviewDetail` gets `onRunSnapshot={pulls.noteRunSnapshot}`, `onDiscussionLoaded={pulls.noteDiscussion}`, `onRefreshBoard={pulls.refresh}`, `onAccessLost={pulls.board.accessLost}` (store access-lost that also clears the attached view).

### Issues

- `useIssueCollection(params | null, denied)`: `null` is idle and clears its state. Standalone (`IssuesBoard` tests) behaves exactly as today.
- Inside a provider, `Collection` hands `{ cwd, login, source, target, filters, viewer, request }` and its `denied` to the layer in a layout effect (`issues.board.attach`). Same params key as the layer holds → `load()` (refetch on show, snapshot kept); different → the layer takes the new params and `useIssueCollection` resets and loads as today. Detach keeps params and snapshot; `denied` falls back to `invalidate`. A change of `viewers.board` (or of the project) clears params and snapshot.
- Contract: `issues.snapshot` (`IssuesSnapshot`, today's `Snapshot`), `loading` = `busy`, `error` = `error || null`, `refresh()` = `load()`, `loadMore()` = `load(true)`; extras for the board under `issues.board` (`attach`, `invalidate`, `setSnapshot`).

### open / openBoard

Navigation handlers from `ProjectWindow` through a ref: `open({kind:"pr"})` = today's PR-link path (`go("review")` + `setReviewFocus`, `App.tsx:997–998`); `open({kind:"issue"})` = go to Issues; `open({kind:"issue-origin"})` = `openIssueOrigin`; `openBoard("pulls"|"issues")` = `go("review"|"issues")`. Call sites are not moved (stage 2).

### Amendments after review round 1 (2026-12-12)

- **Issues hand-over API:** the plan's single `issues.board.attach` became `show` (first hand-over when a board is shown), `take` (params changed while shown) and `setDenied` (the shown board's refusal handler). See journal deviation (7).
- **Reset key:** an account change is a change of `viewers.board` or `localGitHub`. Spec §7.3 names `accountRevision`, but it only orders reads: it bumps on every refresh, including window focus and Project Settings `onSaved`. Keying on it would reset pulls and issues on every focus and break AC7's read counts. A re-bind to the same login does not reset, as on base, where the board did not remount either. The issues store is keyed `[cwd, viewers.board, localGitHub]`, like pulls.
- **D7 read:**
  - It uses its own request, never `listGitHubAccounts`' shared in-flight one.
  - It is read on the first account read that needs it, on `account.reload()` / `applySaved`, and when the project enters the `eligible && !configured` case, not on window focus while a value is held.
  - A failed re-read keeps the previous value. Its error goes to an extra field, never to `account.error`, which today's Project Settings shows.
  - A failed first read with no value held gives `account.state: error`, so both gates are closed with null reasons. This is our reading of §7.2 (it has no row for "could not tell") and is pending the owner's confirmation.
- **Standalone-only `ReviewBoard` props:** inside a project window, `expectedViewer`, `load`, `watcherCommand` and `onWatcherPoll` are not read, because the window's layer owns them. They work only in the standalone board used by `ReviewBoard`'s own tests. This corrects the line above that says `onWatcherPoll` "keeps working in both modes". `onIndicatorChange` and `onIdentityChange` do work in both modes.
- **Matrix cell "pulls loading × new lastSuccessAt":** a new `lastSuccessAt` aborts the load in flight and reads again, as base did through the `attempt` dependency. It does not wait for the current load.

## State × event matrix

| state \ event | account change (`expectedViewer`, `localGitHub`, re-bind) | board mounts / unmounts | watcher read: new `lastSuccessAt` | watcher read fails | Mark N as read | issues shown again |
|---|---|---|---|---|---|---|
| pulls loading | drop the response (key), reset, read for the new account | mount: view attached before the first load; unmount: store keeps reading (stage 1: unmount only on account/enable change) | abort the current load and read again | `access:` → access lost; other → status error only | — | — |
| pulls loaded | reset snapshot, carried set, seed; read again (AC4) | view gets the loaded step on attach | refetch; indicator follows the new snapshot (AC3) | `access:` → snapshot cleared, indicator off (AC9); other → snapshot kept | indicator recomputed from receipts (AC5) | — |
| pulls refresh failed (`unavailable:`) | reset | — | refetch | as above | recomputed | — |
| issues loaded | params and snapshot cleared (AC4) | unmount keeps snapshot | — | — | — | snapshot kept, refetched (AC6) |
| account loading | gates false, reasons null | — | — | — | — | — |
| account first read failed | gates false, reasons null, `state: error` | — | — | — | — | — |

## Verification

- Layer tests (no UI): `src/github/workspace.test.ts` (both §7.2 tables, every row, plus `loading`/`error`); `src/github/workspace.dom.test.tsx` (indicator after a refetch with no board mounted; cadence 60 s / 15 s / focus / visibility; account change resets pulls and issues; marking replies read clears the indicator; `access:` watcher failure clears snapshot and indicator).
- CI: `Desktop check` runs `cd apps/desktop && bun test src` (existing App fixtures, `ReviewBoard`, `IssuesBoard`, SSH fixture unchanged); `CI` runs `bun run build` (tsc) in `apps/desktop`. Local runs: typecheck only (project rule).
- Not verified here: a built app; SSH paths only through fixtures.
