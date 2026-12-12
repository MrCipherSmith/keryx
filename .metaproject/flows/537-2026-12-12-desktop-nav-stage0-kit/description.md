# Desktop navigation stage 0: Tabs component and Dialog wide/full kit variants

Status: formalized
Source: user description (stage 0 of `docs/requirements/keryx-desktop-navigation/implementation-plan.md`)

## Problem

The navigation rework (requirements package `docs/requirements/keryx-desktop-navigation/`, decisions D1–D13 and criteria AC1–AC20 frozen by the owner on 2026-12-12) needs three kit pieces that Desktop does not have:

- a tab row that is a kit component. Today tabs are hand-written in five files (`.tab`/`.tabs` in `styles/flows.css`, `side-switch-btn` in `SidePanel`), and the chosen look is restated per screen (DESIGN.md, "Not yet in the kit");
- a `Dialog` variant `size="wide"` for the PR/issue/origin item modal (spec §7.7);
- a `Dialog` variant `size="full"` for the board modal (spec §7.8).

Stage 3 (side group rail) builds on `Tabs`; stage 2 (item modal) builds on `Dialog size="wide"`; stage 4 builds on `size="full"`. Spec §7.7 says the variant belongs in the kit, not in a screen (DESIGN.md rule 2).

## Expected Outcome

- `Tabs` in `apps/desktop/src/components/Tabs.tsx` with its block in `styles/components.css`: a `tablist` whose chosen tab is `aria-selected` (DESIGN.md rule 4), arrow-key navigation, a row that never wraps, scrolls horizontally, and keeps the chosen tab visible.
- `Dialog` accepts `size="wide"` and `size="full"`; the box of each is set in `styles/components.css` only.
- `kit.gallery.tsx` shows a section for `Tabs` and for the two `Dialog` sizes; both render in both themes through the existing gallery theme switch.
- `DESIGN.md`: the kit table lists `Tabs` and the `Dialog` sizes; "Not yet in the kit" no longer lists tabs as missing.
- The API of both is small and documented in the gallery so stages 2 and 3 can build on it without reading the implementation.

## Outcome criteria

- not measured — an internal kit change with no user-visible surface of its own; its value is read at stages 2–4, whose acceptance criteria (AC5, AC11–AC13 of the package) use these components.

## Out of Scope

- Moving any existing screen to `Tabs` (the plan says explicitly this is not a goal of the package). `.tab`, `.tabs`, `.tab-count`, `.segmented`, `side-switch` stay as they are.
- Segmented switches; the other items in "Not yet in the kit".
- Everything of stages 1–5: the GitHub data layer, `GitHubItemModal`, `SideRail`, the GitHub group, the cleanup. In particular the item modal's header (state, number, title, ↑/↓, Open on GitHub) is stage 2's work, not a `Dialog` prop here.
- Rust (`src-tauri`) — not touched.
