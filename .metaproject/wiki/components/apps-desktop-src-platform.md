# Module apps/desktop/src/platform

Version: 0.1.0
Type: component
Status: draft

## Summary

`apps/desktop/src/platform` groups 25 file(s). Depends on `src/review`, `apps/desktop/src/lib`, `src/integrations`. Exposes 20 public symbol(s).

## Overview

`apps/desktop/src/platform` is the desktop app's boundary with its host. It holds the typed wrappers the web view uses to call host commands and listen for host events, whether the host is the Tauri Rust core inside Keryx.app or the dev bridge in browser mode. It also holds the GitHub account and Review read paths, the side panel wrappers (terminal and browser tabs), and the project and git helpers that other desktop modules import.

## How it works

Three layers, from the transport up:

1. Host seam. `backend.ts` defines the `Backend` interface (`invoke`, `listen`) and picks one implementation on first use in `backend()`: `tauriBackend.ts` when `isTauri()` is true, `devBridge.ts` under `import.meta.env.DEV`, otherwise an `unavailable` backend that rejects every call. The module-level `invoke()` and `listen()` go through it. The header comment of `backend.ts` names `dev/bridge.ts` as the WebSocket server that implements the same commands for browser mode.
2. Typed command wrappers. `commands.ts` covers settings (`settingsGet`, `settingsSet`), the ACP session (`acpStart`, `acpStop`, `acpTransport`), windows and folder pickers, flows (`flowsList`, `flowsGet`, `flowsAction`), git and PR info, and the Review and browser entry points. `panels.ts` wraps PTY tabs (`ptyOpen`, `ptyAttach`), browser tabs and their events. `githubAccounts.ts`, `review.ts` and `reviewRuns.ts` wrap GitHub account choice, the Review board and lists, and Review runs. Most wrappers are thin: one `invoke` with a snake_case command name and typed arguments.
3. Read coordination. `reviewReadLane.ts` (`ReviewReadLane`) runs at most two reads at a time per lane, keeps one waiting slot holding the newest request, and rejects the request it supersedes with an `unavailable:` error. `review.ts` checks protocol shape: `fetchReviewRepositories` and the run results in `reviewRuns.ts` require `version: 1`. `collectBoardPages` follows cursor pages, reassembles a card split into `cardPart` pieces, and stops with a warning if the pull request changes during pagination.

## Key concepts

- **Host command**: a named call with JSON arguments, such as `acp_start`, `review_board`, `review_run`, `git_info` or `flows_action`. The Rust core answers it in the app; the dev bridge answers it in browser mode.
- **Backend kind**: `"tauri"`, `"browser-dev"` or `"none"`, reported by `hostKind()`.
- **Event**: a named push from the host, subscribed with `listen`. `acp://message`, `acp://exit`, `panel://browser` and `flows://changed` are examples. Scope `"window"` hears only the current project view; `"app"` hears events from any target. `flows://changed` and `projects://state` use `"app"`.
- **Project view**: one keryx process per window. `windowOpenProject` opens another; `setWindowTitle` applies the title only while the view is in front.
- **Review run**: one Review addressed by a `DeskRunKey`. `ReviewRunAction` names the kinds `start`, `advance`, `continue`, `cancel`, `readiness`, `decide`, `answer` and `status`. `fetchReviewBoard` and `fetchReviews` read the board and the Reviews list.
- **GitHub account**: `GitHubAccount` and `ProjectGitHubAccount` describe the accounts and the one a project is bound to. The SSH account preference is stored in `localStorage` through `readSshGitHubPreference` and `saveSshGitHubPreference`.
- **Flow card**: `FlowCard` and `FlowDetail`, the rows that `flowsList` and `flowsGet` return. Changes go through `FlowAction`.
- **Side-panel tab**: `PtyTab` for a terminal and `BrowserTab` for a browser page. `BrowserEngine` is `webkit` or `chromium`; the setting in `commands.ts` (`BrowserEngineSetting`) also allows `auto`.
- **Project entry**: `LiveProject` and `ActiveProjectSession` in `projects.ts`, the per-window project state that `projectsState` and `reportProjectWork` exchange with the host.

## Main flows

1. Board read. `fetchReviewBoard` in `review.ts` calls `collectBoardPages`, which requests one page at a time. Each request goes through a `ReviewReadLane` in `reviewReadLane.ts`, then `invoke("review_board", ...)` in `backend.ts`.
2. Session start. `acpStart` in `commands.ts` calls `invoke("acp_start")`. The caller then uses `listenBridge`, which subscribes to `acp://message`, `acp://exit` and `acp://error`. Each outgoing line goes through `acpTransport.send`, which calls `acp_send`.
3. Review run. `reviewRun` in `reviewRuns.ts` calls `invoke("review_run", { cwd, target, action })`. Mutating actions bump `mutationVersion` before and after the call, and cached `status` reads are keyed by that version so they are not reused after a change. Read-only `status` lookups with no `id` go through a `ReviewReadLane`. `publishSessionReview` then notifies listeners registered with `subscribeSessionReview`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `KeryxSource`
- `BrowserEngineSetting`
- `BrowserProfileSetting`
- `Settings` (interface)
- `StartInfo` (interface)
- `ExitInfo` (interface)
- `VersionCheck` (interface)
- `acpStart` (function)
- `FolderListing` (interface)
- `SshFolders`
- `isSshFolderError` (function)
- `listSshFolders` (function)
- `unlockSshKey` (function)
- `checkSshFolder` (function)
- `listLocalFolders` (function)
- `acpStop` (function)
- `settingsGet` (function)
- `settingsSet` (function)
- `settingsRestoreProject` (function)
- `settingsAddRecent` (function)

### Key files

- `apps/desktop/src/platform/commands.ts` - imported by 62, imports 3
- `apps/desktop/src/platform/backend.ts` - imported by 27, imports 2
- `apps/desktop/src/platform/panels.ts` - imported by 28, imports 1
- `apps/desktop/src/platform/reviewRuns.ts` - imported by 20, imports 4
- `apps/desktop/src/platform/githubAccounts.ts` - imported by 18, imports 2
- `apps/desktop/src/platform/review.ts` - imported by 11, imports 9

### Depends on

- `src/review` - 9 import(s)
- `apps/desktop/src/lib` - 5 import(s)
- `src/integrations` - 2 import(s)
- `apps/desktop/src/shell` - 2 import(s)
- `apps/desktop/src-tauri` - 1 import(s)
- `apps/desktop/src/acp` - 1 import(s)

### Depended on by

- `apps/desktop/src/review` - 26 import(s)
- `apps/desktop/src/github` - 20 import(s)
- `apps/desktop/src/session` - 18 import(s)
- `apps/desktop/src/shell` - 16 import(s)
- `apps/desktop/src/panels` - 14 import(s)
- `apps/desktop/src/issues` - 9 import(s)

### Dependency basis

- Production imports only: 66 import(s) from test file(s) (e.g. `apps/desktop/src/flows/model.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 25
- Cross-module imports: 22

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/review](src-review.md)
- [Module apps/desktop/src/lib](apps-desktop-src-lib.md)
- [Module src/integrations](src-integrations.md)
- [Module apps/desktop/src/shell](apps-desktop-src-shell.md)
- [Module apps/desktop/src/acp](apps-desktop-src-acp.md)
- [Module apps/desktop/src/review](apps-desktop-src-review.md)
- [Module apps/desktop/src/github](apps-desktop-src-github.md)
- [Module apps/desktop/src/session](apps-desktop-src-session.md)
- `apps/desktop/src-tauri` (no wiki page)

## Changelog

- 0.1.0 - Generated by `keryx wiki collect` at 2026-12-14T15:50:25.782Z. Prose sections are drafts for the gdwiki enrich workflow.
