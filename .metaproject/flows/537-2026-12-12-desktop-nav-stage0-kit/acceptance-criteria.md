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

These are the criteria of stage 0 of the navigation package. They are this flow's own; they do not reword AC1–AC20 or D1–D13 of `docs/requirements/keryx-desktop-navigation/`, which stay frozen. Tests run in CI (`Desktop check`), not locally.

## Criteria

- AC1: `Tabs` (`apps/desktop/src/components/Tabs.tsx`) renders one `role="tablist"` named by its `label`, one `button[role="tab"]` per item in order, exactly the item whose id equals `value` has `aria-selected="true"` and no other state class or attribute marks it, `onChange` fires with the clicked id and not for the already-chosen tab, and with `idBase` the chosen tab carries `aria-controls` equal to the id `tabPanelProps(idBase, id)` gives the panel while every tab gets `id="<idBase>-tab-<id>"` [verify: exec `cd apps/desktop && bun test src/components/Tabs.dom.test.tsx`]
- AC2: Keyboard on `Tabs`: the chosen tab is the only tab stop (`tabIndex` 0, the others −1; the first enabled tab when `value` matches none), ArrowRight/ArrowLeft move focus to the next/previous enabled tab with wrap-around and call `onChange` with it, Home/End go to the first/last enabled tab, a disabled tab is never focused or chosen by key and cannot be clicked [verify: exec `cd apps/desktop && bun test src/components/Tabs.dom.test.tsx`]
- AC3: The tab row never wraps and scrolls horizontally: in `styles/components.css` the `.tabstrip` block sets `flex-wrap: nowrap` and `overflow-x: auto`, and the tab sets `flex: none` and `white-space: nowrap`; the chosen look (`.tabstrip-tab[aria-selected="true"]`) is also set for `:hover` (DESIGN.md rule 5), and no rule outside `components.css` and `src/components/` names a `tabstrip` class [verify: exec `cd apps/desktop && bun test src/components/Tabs.dom.test.tsx`]
- AC4: The chosen tab stays visible: when `value` changes, when `tabs` changes and when the row is resized so the chosen tab is clipped on the left or the right, the row's `scrollLeft` moves by exactly the clipped amount and the ancestors do not scroll (no `scrollIntoView`); a chosen tab already visible causes no scroll [verify: exec `cd apps/desktop && bun test src/components/Tabs.dom.test.tsx`]
- AC5: Failure scenarios of `Tabs`: `value={null}`, an empty `tabs`, all tabs disabled and an environment without `ResizeObserver` each render without throwing; with all tabs disabled no tab is a tab stop and arrow keys do nothing; after unmount the resize observer is disconnected and a later resize writes nothing [verify: exec `cd apps/desktop && bun test src/components/Tabs.dom.test.tsx`]
- AC6: `Dialog size="wide"` and `size="full"`: the overlay carries `data-size` with the value and the dialog has no inline `width`; the default `Dialog` still has `width: 460px` (or the `width` prop) inline and no `data-size`; the dialog keeps `role="dialog"`, `aria-modal`, `aria-labelledby`, the focus trap and the Esc layer, and a mouse press on the backdrop still does not close it [verify: exec `cd apps/desktop && bun test src/components/Dialog.dom.test.tsx`]
- AC7: The CSS of the two sizes matches the specification: `.overlay[data-size="wide"]` pads `var(--sp-6)` and its dialog is `width: min(1120px, 100%)` with `max-height: 100%`; `.overlay[data-size="full"]` pads `var(--sp-5)` and its dialog is `width: 100%` and `height: 100%`; both give the overlay one `minmax(0, 1fr)` grid row, and the size rules sit in `styles/components.css` only (spec §7.7, §7.8; DESIGN.md rule 2) [verify: exec `cd apps/desktop && bun test src/components/Dialog.dom.test.tsx`]
- AC8: `kit.gallery.tsx` has a `Tabs` section and a `Dialog` section; rendered to static markup it contains `role="tablist"`, `aria-selected="true"`, `data-size="wide"` and `data-size="full"`, and the page `bun run dev/kit.tsx --out <file>` is written without a React warning on the console [verify: exec `cd apps/desktop && bun test src/components/kit.gallery.test.tsx`]
- AC9: Both new pieces look right in both themes: in the rendered gallery, light and dark, the tab row shows the chosen underline, hover, disabled and counts in `--fg`/`--accent`/`--fg-muted` tokens only; the 240px row clips and does not wrap; the wide dialog is inset `--sp-6` and the full dialog `--sp-5` from the stage frame, with the wide dialog's body scrolling when its content is taller than the frame [verify: judged]
- AC10: `DESIGN.md` lists `Tabs` in the kit table with its file, what it is and its props, names `size` on the `Dialog` row, no longer lists tabs in "Not yet in the kit" (segmented switches stay there), and the "Adding to the kit" rule is followed: a component, one CSS block, a table entry, a gallery section [verify: judged]
- AC11: Nothing outside stage 0 changed: the diff against the feature branch touches only `apps/desktop/src/components/` (Tabs, ui, gallery, tests), `apps/desktop/src/styles/components.css`, `apps/desktop/dev/kit.tsx`, `apps/desktop/DESIGN.md` and this flow's folder; no existing screen uses `Tabs`, and `.tab`, `.tabs`, `.tab-count`, `.segmented` and `side-switch` rules are unchanged [verify: judged]
- AC12: The web view type-checks with the new files: `tsc --noEmit` in `apps/desktop` exits 0 [verify: exec `cd apps/desktop && bunx tsc --noEmit`]
