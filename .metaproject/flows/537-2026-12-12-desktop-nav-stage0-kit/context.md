# Context

Collected by `keryx flow init` on 2026-12-12 and enriched by the orchestrator (read-only pass; no raw dumps).

## Source documents (frozen; do not edit)

- `docs/requirements/keryx-desktop-navigation/implementation-plan.md`, "Этап 0 — Набор компонентов".
- `docs/requirements/keryx-desktop-navigation/specification.md` §7.7 (`Dialog size="wide"`: centered, width `min(1120px, window − 2·--sp-6)`, height up to `window − 2·--sp-6`, backdrop never closes it), §7.8 (`Dialog size="full"`: whole window with `--sp-5` margin), §7.9 (the group header's `tablist` is the new `Tabs`), §8 (kit row: new `Tabs`, `size="wide"`, `size="full"`; DESIGN.md updates the kit table and "Not yet in the kit").
- Dependants: stage 3 builds `SidePanel`'s header on `Tabs` (AC5: at 240px the sub-tab row neither wraps nor hides the chosen tab); stage 2 builds `GitHubItemModal` on `Dialog size="wide"`; stage 4 builds `GitHubBoardModal` on `size="full"`.

## Code facts (verified in this worktree at d9d372419)

- `apps/desktop/src/components/ui.tsx:85–135`: `Dialog` props `title, icon, tone, onClose, children, footer, width = 460, overlayClassName, bodyLabel, ownEscape, focusRoot, onKeyDown`; overlay `div.overlay` (fixed, `inset: 0`, grid, `padding: var(--sp-5)`) → `div.dialog` with inline `style={{ width }}`; `useFocusTrap`, `useEscape(ownEscape ? null : onClose)`; the backdrop's `onMouseDown` only prevents default.
- `styles/components.css:188–206`: `.overlay`, `.dialog` (`max-width: 100%; max-height: calc(100vh - 48px)`; flex column), `.dialog-head/-body/-foot`; `.dialog-body { overflow: auto }`.
- Other overlay rules that must not be disturbed: `styles.css:171, 591` (`.overlay-top`, `.permission-overlay`), `review/ReviewDetail.css:147`, `review/ReviewLaunchDialog.css:52–54`, `session/SubagentArchive.css:1–3` (all scoped to their own wrappers, none to `data-size`).
- Existing tab markup is hand-written: `.tabs`/`.tab`/`.tab-count` in `styles/flows.css:105–113` (used by `ActivityPanel`, `FlowDetail`, `NodeDetailsPanel`, `ProvidersDialog`, `FilesPanel`, `SettingsView`, `TerminalPanel`), `side-switch-btn` in `SidePanel.tsx`. Those stay (not in scope); the new class family is `tabstrip*`.
- `components/kit.gallery.tsx` is rendered by `dev/kit.tsx` with `renderToStaticMarkup` (no effects run) over `tokens.css`, `themes.css`, `components.css`, `styles.css`, plus `GALLERY_CSS`; a theme switch is a `data-theme` toggle. Its header comment says Dialog is "not drawn here" — changes with this flow.
- Conventions to copy: `Button.tsx`/`Status.tsx`/`RoundButton.tsx` (small typed props, `classes()` helper, `data-tone`), DOM tests `*.dom.test.tsx` with `registerDom`/`unregisterDom` from `src/test/dom.ts` and dynamic imports after registration (`Menu.dom.test.tsx`); several tests already read a stylesheet's source to pin a rule.
- React 18.3.1, happy-dom 21, `tsc` with `strict`, `noUncheckedIndexedAccess`, `noUnusedLocals`.

## Constraints from the project and the dispatcher

- CI is the test signal (`Desktop check`: `cd apps/desktop && bun test src` on `apps/desktop/**`); no suites locally. A few-second `tsc --noEmit` is fine.
- Land via PR into `fix-/keryx-desktop-architecture-ux-91cce8` (never `main`, never a direct push to that branch). Merge authorization is the user's words to the parent session, covering this PR only.
- No AI attribution; no `git stash`; no `git add -A`. GitHub writes with a per-command token.
- Stage 1 runs in parallel on `src/github/`, `src/review/`, `src/issues/`, `App.tsx`; no file overlap expected with this flow.

## Agent Findings

- No spec/code contradiction found for stage 0. Open point noted for stage 2: the item modal's header (state, number, title, ↑/↓, Open on GitHub, Copy link, close) does not fit `Dialog`'s `icon` + `title` head without a slot; stage 2 decides whether to add one (not added here).
