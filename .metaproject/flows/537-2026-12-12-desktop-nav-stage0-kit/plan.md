# Implementation Plan

Status: ready

## Approach

Follow the existing kit conventions (DESIGN.md, `Button.tsx`, `Status.tsx`, `RoundButton.tsx`): one component per concern, its whole box in one block of `styles/components.css`, state by ARIA attribute, a variant by a `data-*` attribute or a prop, no class names leaking out of `src/components/`.

### Tabs (`src/components/Tabs.tsx`)

```ts
export interface TabItem<Id extends string = string> {
  id: Id;
  label: ReactNode;
  icon?: IconName;          // 14px, before the label
  count?: number;           // a neutral Badge after the label
  countLabel?: string;      // "running": read after the count; the visible count is then aria-hidden
  disabled?: boolean;
}
export function Tabs<Id extends string>(props: {
  label: string;            // names the tablist
  tabs: readonly TabItem<Id>[];
  value: Id | null;
  onChange: (id: Id) => void;   // not called for the already-chosen tab
  idBase?: string;          // when given: tab ids `${idBase}-tab-${id}`, chosen tab aria-controls `${idBase}-panel-${id}`
  className?: string;       // placement only (rule 2)
}): JSX.Element;
export function tabPanelProps(idBase: string, id: string): { id; role: "tabpanel"; "aria-labelledby" };
```

- Markup: `div[role=tablist][aria-label][aria-orientation=horizontal].tabstrip` with `button[type=button][role=tab].tabstrip-tab`. The new class family `tabstrip*` is distinct from the legacy `.tab`/`.tabs`/`.tab-count`, so no existing screen changes look.
- Keyboard (WAI-ARIA tabs, automatic activation): roving tabindex (chosen tab 0, others −1; first enabled when `value` matches none); ←/→ move to the previous/next enabled tab, wrapping; Home/End to the first/last enabled; the move focuses the tab and calls `onChange`. Enter/Space are the native button click.
- Never wraps: `flex-wrap: nowrap`, tabs `flex: none`, `white-space: nowrap`. Scrolls: `overflow-x: auto`, thin scrollbar.
- Chosen tab stays visible: on a `value` change, on a change of the tabs' *content* and on row resize (`ResizeObserver` when present) the row's own `scrollLeft` is adjusted from the rects of the row and the chosen tab. Only the row scrolls (no `scrollIntoView`, which would move ancestors). A layout effect that falls back to `useEffect` where there is no `document` (the gallery renders on the server), chosen on every call. *Review round 1 revised two points:* "content" is a signature (id, count, disabled, icon, string label) computed inside the component, so a parent that builds the `tabs` array inline each render does not re-reveal; and after an arrow-key move the focused tab is revealed too, so a parent that ignores `onChange` leaves no focus on a clipped tab. A click also focuses the tab (WebKit does not focus a button on click).
- Look: row `border-bottom: 1px solid var(--border)`; tab 32px high, `--fs-md` 500, `--fg-muted`; hover `--fg`; chosen `--fg` with a 2px `--accent` underline, kept under hover (rule 5); disabled `opacity: 0.4` and `not-allowed`; focus ring inset (the row clips an outset ring).

### Dialog sizes (`src/components/ui.tsx`)

`size?: "default" | "wide" | "full"` on `Dialog`. `default` is today's dialog, byte for byte (inline `width`, default 460). `wide`/`full` ignore `width`, put `data-size` on the overlay and set no inline width:

- `wide` (spec §7.7): overlay padding `--sp-6`; dialog `width: min(1120px, 100%)`, `max-height: 100%`; so width is `min(1120px, window − 2·--sp-6)` and height up to `window − 2·--sp-6`, sized by its content.
- `full` (spec §7.8): overlay padding `--sp-5`; dialog `width: 100%; height: 100%`; the body grows (`flex: 1; min-height: 0`) so a board can fill it.
- Both: the overlay's single grid row is `minmax(0, 1fr)` so `100%` of the dialog resolves against the overlay's content box, in the real window and inside the gallery's stage. Focus trap, Esc stack, backdrop-never-dismisses and `aria-*` are untouched.

### Gallery and docs

- `kit.gallery.tsx`: a `Tabs` section (chosen first/middle/last, with icon, with counts and a screen-reader label, with a disabled tab, a 240px-wide row that overflows without wrapping) and a `Dialog` section (default, wide, full), each Dialog drawn by the real component inside a `.kit-stage` frame. `dev/kit.tsx` `GALLERY_CSS` gets `.kit-stage` (`contain: layout paint` so the fixed overlay is laid out inside the frame). The header comment of the gallery is corrected: Dialog is now drawn; Sheet, Menu, Toasts are still not.
- `DESIGN.md`: a `Tabs` row in the kit table; the `Dialog` row names `size`; the "Not yet in the kit" tabs row now reads segmented switches only; a short "Choosing" bullet; the count date is not rewritten.

### Alternatives rejected

- Extending the legacy `.tab`/`.tabs` classes: would restyle five screens (out of scope) and keep `aria-pressed` variants that DESIGN.md rule 4 forbids.
- A `Dialog` header-actions slot now: stage 2 knows what its header needs (↑/↓, Open on GitHub, Copy link); adding an unused prop here is guessing.
- `scrollIntoView` for the chosen tab: scrolls every ancestor, including the page.

## Steps

1. T1 context: done by the orchestrator (spec §7.7–7.9, plan stage 0, DESIGN.md, kit sources, existing tab markup).
2. T2 implement `Tabs`, its CSS block and its DOM test (`Tabs.dom.test.tsx`).
3. T3 (scaffold test row): closed as skipped — tests are written test-first inside each implement task.
4. T5 implement `Dialog` sizes, CSS, DOM test; gallery sections; `dev/kit.tsx` stage CSS; `DESIGN.md`.
5. T6 verify: typecheck, render the gallery to a file and look at both themes in the browser pane.
6. T4 review: `review-orchestrator`, PR to the feature branch, review/fix loop, merge, `keryx flow implemented`.

## State × event matrix

`Tabs` is controlled (`value`/`onChange`) and holds no state of its own beyond a ref to the row, so the matrix is small.

| state \ event | `value` changes (click, key, parent) | tabs set changes | row resized | unmount |
|---|---|---|---|---|
| chosen tab fully visible | no scroll | no scroll | no scroll | observer disconnected |
| chosen tab clipped (left or right) | row scrolls only as far as needed to show it | same | same, so a narrower panel keeps it in view | — |
| `value` matches no tab (null) | first enabled tab is the tab stop; nothing has `aria-selected="true"` | same | no scroll | — |
| the chosen tab is disabled | stays `aria-selected`; arrow keys still leave it | stays | — | — |
| all tabs disabled | no tab stop (all `tabIndex -1`); arrow keys do nothing | — | — | — |
| parent ignores `onChange` (`value` does not move) | the key moves focus; the row scrolls to the focused tab so the ring stays visible; `aria-selected` stays on the old tab | — | — | — |
| new `tabs` array, same content | no scroll write (the user's scroll is kept) | no scroll write | — | — |

`Dialog` holds no state beyond today's; `size` only changes the markup and CSS.

## Risks

- Layout facts (`min(1120px, 100%)`, `100%` height against the grid area, the stage frame) cannot be asserted in happy-dom: they are checked by the CSS-source invariant test and by looking at the rendered gallery (T6). Not verified in a built Tauri app (WKWebView); the gallery is checked in the in-app browser (Chromium-class engine).
- Test files are written but not run locally (project rule: CI is the test signal); a red CI is a fix round.
- `useLayoutEffect` on the server prints a warning in React 18: avoided with the isomorphic fallback.
- Stage 2 may need a header-actions slot on `Dialog`; deliberately not added (see rejected alternatives); recorded in the hand-over note.
