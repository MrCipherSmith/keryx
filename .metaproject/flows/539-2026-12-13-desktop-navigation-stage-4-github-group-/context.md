# Context

Base: `origin/cursor/nav-stage3-side-rail-b12c` @ `c581cada3`, which is main plus stage 3 (PR MrCipherSmith/keryx#1501). The PR goes into `main` once #1501 is merged.

## Sources
- Spec: `docs/requirements/keryx-desktop-navigation/specification.md`
  - §3.2: menu and Reviews empty screens;
  - §5.1: prefs;
  - §6.1/§6.2: keys and palette;
  - §7.2: gates;
  - §7.4: transitions;
  - §7.5/§7.6: rows and sections;
  - §7.8: board modal;
  - §7.9: rail accessibility;
  - §9: AC.
- Plan: `docs/requirements/keryx-desktop-navigation/implementation-plan.md`, "Этап 4".
- Hand-over notes from stages 0 and 1, in the shared notes folder outside the repo:
  - `overlayOpen()` counts every `Dialog` layer, so the board inside `Dialog size="full"` must exclude its own layer.
  - `.dialog-body` keeps its padding.
  - Stage 4 should gate the PR store's `enabled` by `connected`.
  - `issues.snapshot` must be compared with the shown login before it is shown.
  - `watcher.setDialogOpen` is one boolean per window, so keep a single `ReviewWatcher`.

## Code map (stage 3 base)
- `apps/desktop/src/App.tsx`:
  - `ProjectWindow` owns the views, the palette (`paletteItems`) and the Reviews screen (`:946–961`).
  - It also owns the Pull requests screen (`:962–973`), the Issues screen (`:932–938`) and the title-bar account button (`:871–889`).
  - `githubNavigation.openBoard` → `go("review" | "issues")` (`:861–864`).
  - `GitHubItemModal` is wired at `:1020–1048`.
- `apps/desktop/src/shell/AppShell.tsx`:
  - `View`, `PROJECT_VIEWS` (6 entries) and `projectViewForKey`;
  - the nav with the Pull requests dot (`reviewIndicator`);
  - `side` excludes `"github"`.
- `apps/desktop/src/panels/SideRail.tsx`: four groups and no GitHub.
- `apps/desktop/src/panels/SidePanel.tsx`: returns null for `github`.
- `apps/desktop/src/panels/sideGroups.ts`: `openSideGroup`, `toggleSideGroup`, `closeSidePanel`, `shownSide` (no `github` field).
- `apps/desktop/src/lib/prefs.ts`:
  - `SideGroup` includes `github`;
  - `GITHUB_SECTIONS` = `pulls:waiting`, `pulls:yours`, `pulls:others`, `issues:assigned`, `issues:others`;
  - default collapsed: `pulls:others`, `issues:others`.
- `apps/desktop/src/github/`:
  - `workspace.tsx`: the layer. `pullsEnabled` is still today's board-mount condition (`:156`).
  - `gates.ts`: §7.2.
  - `account.ts`: `state` is `error` when `ghMissing && ghError` (`:210`). That is the owner-decision case.
  - `pulls.ts`: `pulls.snapshot` holds the current scope; a detached board restores the default scope. `unreadIds` and `receiptVersion` are here.
  - `issues.ts`: `useLayerIssueCollection` and `board.show`/`take`. The layer holds one collection at a time.
  - `GitHubItemModal.tsx`: `open(item, list)` with ↑/↓.
- `apps/desktop/src/components/ui.tsx`: `overlayOpen()` is `escapeStack.length > 0`; `Dialog` has `size` and `headerActions`.
- `apps/desktop/src/review/ReviewBoard.tsx`:
  - `overlayOpen()` at `:229` (focus restore) and `:240` (⌘F).
  - Detail: `ReviewDetail` handles Esc only when the target is not inside any `[role="dialog"]` (`ReviewDetail.tsx:250`). Inside the board modal that check would let Esc close the whole modal.
- `apps/desktop/src/issues/IssuesView.tsx`: picks an account for local projects; `IssuesBoard.tsx` verifies the viewer, then reads its collection through the layer.
- `apps/desktop/src/issues/model.ts`: `defaultFilters`, `visibleRows`, `issueName`, `repoName`, `STAGES`.
- `apps/desktop/src/review/model.ts`: `needsViewerAttention`, `QUICK_FILTERS`, `filterReviews`, `CI_LABEL`, `DECISION_LABEL`, `STATE_LABEL`, `prState`.
- `apps/desktop/src/review/prWork.ts`: `prWorkIndex(flows, sessions)` (Flow and session marks), `prSubject`.
- `apps/desktop/src/components/Icon.tsx`: no GitHub mark yet. Add a `github` path.
- `CHANGELOG.md` (repository root): `## [Unreleased]` is empty.

## Tests that change
- `src/shell/ProjectNavigation.dom.test.tsx` holds the six-view assertions. It also runs these whole-app fixtures in their own processes:
  - `test/app-navigation.fixture.tsx`;
  - `app-work-row.fixture.tsx`;
  - `app-fix-findings.fixture.tsx`;
  - `issue-question-resume.fixture.tsx`;
  - `issue-permission-resume.fixture.tsx`;
  - `ssh-project.fixture.tsx`.

  About 30 `go("Pull requests")` / `go("Issues")` calls must move to the board modal (GitHub rail icon → Expand, or the palette).
- `src/App.dom.test.tsx` runs `test/window-title.fixture.tsx`.
- Project rule: no local test suites. A single fixture or test file may be run while fixing it. CI is the signal.
