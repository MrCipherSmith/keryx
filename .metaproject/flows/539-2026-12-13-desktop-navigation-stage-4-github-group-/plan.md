# Plan

Two workers, in sequence (W2 needs W1's exports):

- **W1 (T2):** GitHub components and kit changes, with their tests.
- **W2 (T5):** App and shell wiring, Reviews gate, palette, CHANGELOG, and the migration of the whole-app fixtures.

## Decisions

### Kit: an overlay check that excludes the caller's own layer (§7.8)

`components/ui.tsx`:

- `useEscape` creates its stack entry once per mount (state/ref, not inside the effect) and returns it.
- `Dialog` (and `Sheet`) provide that entry through a new `OverlayLayerContext` to their children.
- New hook `useOverlayOpen(): () => boolean`:
  - true while a layer sits **above** the nearest enclosing layer;
  - outside any layer it is the same as `overlayOpen()`.
- `overlayOpen()` keeps its meaning for every other caller.
- `ReviewBoard` uses the hook for the ⌘F check (`:240`) and the focus restore (`:229`).
  - The board inside the board modal then gets ⌘F and focus return.
  - A dialog opened over the board (filters, subscription, watcher) still turns ⌘F off.

`review/ReviewDetail.tsx:250` handles Esc unless the target is inside a dialog that does **not** contain the panel. Inside the board modal (a dialog that contains the panel), Esc closes the detail first. The modal closes on the next Esc. A form dialog opened from the detail keeps its own Esc.

### Layer

- `github/workspace.tsx`: the PR store's `enabled` becomes `connected` (stage 1 hand-over).
  - Before: today's board-mount condition.
  - Now nothing reads PRs while loading, with `no-repository` or `no-account`, or after the first-read `error`.
- `github/account.ts` + `GitHubAccount`: Extra `ghLogin: string | null`, the active `gh` login from the D7 read.
  - The panel's Issues and the item modal use it for a local project with no binding, where `viewers.board` is null.
  - Today's Issues screen read with that same active account.

### Rail and panel

- `components/Icon.tsx`: a `github` mark (stroke outline, lucide style).
- `panels/sideGroups.ts`: `ShownSide.github: SideSub["github"]`.
- `panels/SideRail.tsx`:
  - Reads `useOptionalGitHubWorkspace()`. A test without a provider gets no GitHub button.
  - When `connected`: a separator (`role="separator"`), then the GitHub button, last, per §3.3 order.
    - `aria-pressed`, toggles the group.
    - Name `GitHub` plus the indicator text when there is one:
      - `attention` → "GitHub, Review or changes requested";
      - `watching` → "GitHub, PR watcher is on".
    - The visible dot (`data-indicator`) is `aria-hidden`.
  - The close guard runs here (hooks before the `visible` return), §7.9:
    - when `sidePanel === "github"`, `account.state !== "loading"` and `!connected`, it calls `closeSidePanel()`.
    - While `loading`, the remembered group is kept and not drawn.
- `panels/SidePanel.tsx`: new prop `github?: { head: ReactNode; content: ReactNode }`.
  - Group `github` without it → `null`.
  - With it, the panel draws:
    - the title "GitHub";
    - `head` as the meta;
    - the `Tabs` row "Pull requests · Issues" (value `view.github`, `onChange` → `openSideGroup("github", id)`, `idBase="side-github"`);
    - `content` in a `side-pane` carrying `tabPanelProps`.
- `shell/AppShell.tsx` (W2):
  - passes `github` through;
  - `side` holds for `github` only when the prop is set. App sets it only while `connected`.

### `src/github/GitHubPanel.tsx` (W1)

- Pure helpers in `src/github/sections.ts`, unit-tested. Order within a section is the snapshot's; the first matching section wins; empty sections are left out.
  - `pullSections(cards, viewer)` → `{ waiting, yours, others }` (§7.6):
    - **waiting**: an open PR with `viewer` in `reviewers`, or its own PR with `decision === "CHANGES_REQUESTED"`. That is `needsViewerAttention(card, viewer, 0)`: unread replies never move a PR (D8).
    - **yours**: `author == viewer`.
    - **others**: the rest.
    - Logins compare without case.
  - `issueSections(rows, viewerLogin)` → `{ assigned, others }`.
- `GitHubPanelHead({ onChooseAccount })`:
  - the account as `ProjectGitHubAccountButton`-style text: `@login`, with "this computer" when `source === "this-computer"`; it opens Project Settings;
  - **Expand** (`aria-haspopup="dialog"`) calls `github.openBoard(shown sub-tab)`;
  - the login shown is `viewers.board ?? account.ghLogin ?? pulls.snapshot?.viewer`.
- `GitHubPanelContent(props)` reads `useGitHubWorkspace()` and `useShownSide().github`. Props:
  - `cwd`;
  - `sessionSubject` (the shown session's subject, D12);
  - `issueLogin`, `issueRequest`;
  - `flows`, `sessions` (for the Flow and session marks via `prWorkIndex`);
  - `boardOpen: "pulls" | "issues" | null`;
  - `onChooseAccount`.
- Account re-read error while connected (`account.error` or `ghError` set, §7.2 :228): a `Banner` with the error and **Choose an account**. The group stays.
- **Pull requests**:
  - Search: title or `#number`, as `filterReviews`.
  - `QUICK_FILTERS` toggles (`aria-pressed`) over `EMPTY_FILTERS`.
  - Refresh (`pulls.refresh`).
  - Loading: spinner while `pulls.loading` and no snapshot.
  - `pulls.error`: a `Banner` with **Try again**. The last rows stay.
  - Partial-sync note.
  - Rows come from `pulls.snapshot`.
  - Unread counts: `unreadIds(snapshot, card)`, recomputed on `pulls.board.receiptVersion`.
  - Sections from `pullSections(visible, snapshot.viewer)`. The snapshot's viewer equals `viewers.board` whenever that is set; under D7 it is `gh`'s login.
  - The section header is a button (`aria-expanded`) with its name and count.
  - Collapsed state lives in `prefs.githubCollapsedSections` under the `GITHUB_SECTIONS` ids. `others` is collapsed by default.
  - No "Load more".
- **This session** (D12): a labelled strip pinned above the sections. It holds the row of the shown session's subject when that subject is a PR found in the snapshot (repo without case, number). It is a duplicate: the row stays in its section too. It ignores search and quick filters. No subject or no match: no strip.
- **Issues**:
  - Verify the viewer first (`issueRequest(cwd, login, "viewer", {})`), as `AccountBoard`.
  - Then read the `repository` source with `defaultFilters` (`text` stays empty in the params, so typing never starts a read) through `useLayerIssueCollection(github.issues.board, params, denied)`.
  - Search and **My issues** filter the loaded rows client-side (`visibleRows`).
  - Sections from `issueSections(rows, viewer.login)`.
  - **Load more** while `nextCursor`.
  - Errors: a notice with **Retry**. A refusal (`denied`) gives a notice with Retry and **Choose an account**.
  - `issueLogin` null: an empty state with **Choose an account**.
  - While `boardOpen === "issues"` the Issues list renders nothing (the board holds the layer's one collection). When the board closes, it mounts again, which is a new show and reads again from page one (§7.3).
- **Rows** (§7.5): one `<button>` per row.
  - Accessible name: "#12, Title, Open" for a PR; for an issue `issueName`, title and state.
  - The state word is also in the tooltip (DESIGN.md rule 7).
  - PR line 2:
    - author;
    - `+a −d` when `changeStats`;
    - `CI_LABEL[ci]`;
    - `DECISION_LABEL[decision]`;
    - relative `updatedAt`;
    - Keryx marks:
      - review (`localReview` active or ready);
      - Flow;
      - session (bound count);
      - watching (subscription, from one `reviewRules(cwd, target, { kind: "status" })` read per mount while `pulls.board.target` is set);
      - unread replies (count).
  - Issue line 2:
    - up to two labels and "+N";
    - the first assignee and "+N", or "Unassigned";
    - `STAGES[work.stage]`.
  - Activation: `github.open(item, list)`.
    - `list` = `{ kind, items }`: the rows of the expanded sections in display order.
    - The pinned strip's row opens with that same list.

### `src/github/GitHubBoardModal.tsx` (W1)

- `GitHubBoardModal({ kind, onClose, children })`:
  - `Dialog size="full"`;
  - title "Pull requests" or "Issues";
  - `headerActions` = a Close icon button;
  - `overlayClassName="github-board-modal"`.
- CSS:
  - the body has no padding and is a flex column, so the board fills it;
  - the board's own toolbar `h1` is visually hidden inside the modal, so the title is not doubled; its count stays.
- Focus: `Dialog`'s trap returns focus to the element that had it at open. That is **Expand** when opened from the panel.

### App wiring (W2)

- `View` = `session | flows | reviews | metaproject | settings`.
  - `PROJECT_VIEWS` has four entries, ⌘1–⌘4.
  - `projectViewForKey("5" | "6")` → undefined.
  - The nav loses the Pull requests dot (`reviewIndicator` prop). The Reviews dot stays.
- The Pull requests and Issues screens leave `App.tsx`.
- Board modal state `board: "pulls" | "issues" | null`:
  - `githubNavigation.openBoard` sets it;
  - it closes when `connected` turns false.
- The board modal renders the PR board as the screen did: the same props, `active`, one `ReviewWatcher`. For Issues it renders `IssuesView` as the screen did.
- Navigation out of the board modal closes it. A helper `showView(v)` sets the view and closes the board modal. It replaces the navigating `setView` calls:
  - open session, create Flow, open Flow;
  - Open in Reviews;
  - review start or resume;
  - issue work's show session and show Flow;
  - `fillComposer`.
- The panel: `github={connected ? { head, content } : undefined}`. The content gets:
  - `sessionSubject = shownSubject`;
  - `issueLogin = boardViewer ?? github.account.ghLogin ?? null`, with SSH this-computer giving `viewers.board`;
  - `issueRequest`, `flows.cards`, `subjectSessions`, `boardOpen`, `onChooseAccount = openProjectSettings`.
- Item modal `issueLogin` and `onIssueWork` login fall back to `github.account.ghLogin` after today's chain.
- Reviews, via a new `src/reviews/reviewsGate.tsx`:
  - `reviewsScreen(state, reviewConnected, reviewReason)` →
    - `loading` → nothing;
    - `error` → **today's expression**, unchanged (owner decision 2026-12-13 for the D7 case: `githubAccount` is set and unbound, so `ReviewsView` renders and shows its own read errors);
    - `ready && reviewConnected` → `ReviewsView`;
    - `ready` with a reason → `ReviewsEmpty`.
  - `ReviewsEmpty`:
    - `no-repository`: "Reviews work on GitHub pull requests. This project has no GitHub repository.", no button;
    - `skipped` / `no-account`: "GitHub is not connected" with **Choose an account**;
    - `ssh-host-unavailable`: `SshGitHubUnavailable`.
  - `onChoosePullRequest = () => openSideGroup("github", "pulls")`, passed only while `connected`. The module stays Reviews.
- Title-bar account button on Reviews only: `ProjectGitHubAccountButton host={host}` with `reviewViewer`.
- Palette (§6.2), built by a pure, tested `navigationPaletteItems` in `src/shell/paletteNav.ts`:
  - Go to ×4;
  - **Show session panel** → `openSideGroup("session")`;
  - **Show changed files** → `openSideGroup("code", "changes")`;
  - while `connected` only:
    - **Open pull requests** / **Open issues** → `openSideGroup("github", "pulls" | "issues")`;
    - **Open pull request board** / **Open issue board** → the board modal.
- `CHANGELOG.md` `[Unreleased]` → `### Changed`: one Desktop entry:
  - ⌘4 Metaproject;
  - ⌘5/⌘6 free;
  - Pull requests and Issues in the GitHub rail group with Expand for the full boards;
  - Reviews' new empty screens.
- Fixtures: each `go("Pull requests")` / `go("Issues")` becomes a helper that opens the board modal: the GitHub rail button, then **Expand**, with the sub-tab chosen first for Issues. Assertions that relied on the screen move to the modal; the board's own behaviour is unchanged:
  - the composer hidden;
  - the nav dot on Pull requests → the GitHub rail button's name;
  - `aria-current` on the Pull requests tab.
  - Six-view assertions become four.

## State × event matrix

| state \ event | window opens with `sidePanel: "github"` | `connected` turns false | Expand / palette board item | board modal closes | account change |
|---|---|---|---|---|---|
| account `loading` | No GitHub icon; the panel is not drawn and the pref is kept | — | Not offered (no panel, no palette items) | — | — |
| `ready`, connected, PRs loading | Panel drawn, spinner | Panel closes (pref null), board modal closes | Board modal on the shown sub-tab's board | Focus back on Expand (Dialog trap) | Layer drops snapshots; lists show loading; item modal closes (stage 1) |
| `ready`, connected, PRs loaded | Rows in sections, pinned strip | as above | as above | Issues list mounts again and reads from page one | as above |
| PR read failed (`pulls.error`) | Last rows kept + error banner + Try again (as the board) | as above | Board shows its own error | — | — |
| account re-read failed while connected | Group stays: banner with the error + Choose an account (§7.2 :228) | — | as connected | — | — |
| `ready`, not connected | No icon; the pref is cleared by the guard; Reviews shows the `reviewReason` screen | — | Palette items absent; "Choose a pull request" absent | — | — |
| first-read `error` (D7 failed, owner decision) | No icon, pref cleared; Reviews renders as today | — | absent | — | — |
| Issues sub-tab shown | Verify viewer, then read page one (`show`) | Panel closes | Issues board takes the collection; the panel's list stands down | The panel's list shows again → re-read | Collection dropped (layer key) |

AC map:

- AC4: the rows "connected turns false" and "not connected".
- AC5: the loaded and section cells.
- AC6: the board modal cells.
- AC13: the failure rows.
