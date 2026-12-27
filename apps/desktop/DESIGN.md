# Keryx Desktop design system

How the desktop client's interface is put together: the tokens every style is made of, the kit of shared components, and the rules that keep a new screen from drifting. Read it before adding a control or a stylesheet rule.

See it: `bun run dev:kit` draws the whole kit with the app's real stylesheets at `http://127.0.0.1:1430` (add `?theme=dark`). The page is `src/components/kit.gallery.tsx`.

## Rules

1. **A control is a kit component, never a class string.** Write `<Button variant="primary">`, not `<button className="btn btn-primary">`. The class names of the kit (`btn`, `icon-btn`, `round-btn`, `inline-banner`, `badge`) appear only inside `src/components/` and `styles/components.css`.
2. **A component's box is set in one place.** Size, padding, border and radius of a kit component live in its block of `styles/components.css`. A screen's stylesheet may place a component (margin, grid area, `margin-left: auto`) and may not resize or restyle it. If a screen needs a look the kit lacks, the kit gets a variant.
3. **Every value is a token.** Colours, gaps, radii and font sizes come from `styles/tokens.css`. A literal colour or a literal pixel size in a screen's stylesheet is a defect unless the line says why (a hairline `1px`, a glyph's optical size).
4. **State is an attribute the browser already knows.** On is `aria-pressed="true"`, an open menu is `aria-expanded="true"`, a chosen tab is `aria-selected="true"`, off-limits is `disabled`. Styles select on those; a parallel `is-on` class says the same thing twice and one of the two gets forgotten.
5. **A state keeps its look under the pointer.** A pressed, selected or coloured control must not fall back to the hover look. Each kit rule for a state covers its `:hover` too.
6. **An icon alone has a name.** `IconButton` and `RoundButton` take a required `label`. A tooltip is not a name.
7. **Tone carries meaning, and the words say it too.** `neutral`, `info`, `ok`, `warn`, `danger` mean the same thing in a `Badge`, a `Banner`, a dialog and a toast. Nothing is said by colour alone.
8. **What looks like a link opens, and says where.** A web link opens in the system browser, shows the pointer and names its address on hover. In a session's messages, a link to a file of its project opens in the Files tab and names the file on hover. Text that cannot open (any other path, a fragment) must not get the pointer. The web view itself never navigates.

## Tokens

All in `src/styles/tokens.css`. A theme (`data-theme` on the root) and a palette (`styles/themes.css`) change the values, never the names.

| Group | Tokens | Use |
|---|---|---|
| Surfaces | `--bg-canvas`, `--bg-surface`, `--bg-sunken`, `--bg-hover`, `--bg-active`, `--bg-selected`, `--bg-overlay` | Window, cards and inputs, wells, pointer feedback, selection, scrim |
| Text | `--fg`, `--fg-muted`, `--fg-subtle` | Body, secondary, hints and placeholders |
| Lines | `--border`, `--border-strong` | Dividers, control outlines |
| Accent | `--accent`, `--accent-hover`, `--accent-fg`, `--accent-soft`, `--accent-text` | The primary action, its hover, text on it, a tinted fill, accent-coloured text |
| Meaning | `--danger`, `--warn`, `--ok`, `--info`, each with `-soft` | Text or solid fill, and the tinted background that goes with it |
| Space | `--sp-1` 4 · `--sp-2` 8 · `--sp-3` 12 · `--sp-4` 16 · `--sp-5` 24 · `--sp-6` 32 · `--sp-7` 48 | Gaps, paddings, margins |
| Radius | `--r-sm` 4 · `--r-md` 6 · `--r-lg` 10 · `--r-xl` 14 · `--r-pill` | Badges and inputs, controls, cards, dialogs, chips |
| Type | `--fs-xs` 11 · `--fs-sm` 12 · `--fs-md` 13 · `--fs-lg` 15 · `--fs-xl` 20, `--font`, `--mono` | Sizes follow the user's text-size setting; never write a pixel font size |
| Motion | `--dur-fast` and the `--ease-*` tokens | Colour and opacity transitions; nothing moves under `prefers-reduced-motion` |
| Depth | `--shadow-1` and up | Raised controls, popovers, dialogs |

## The kit

Everything in `src/components/` that draws interface. Heights are fixed per component so a row of mixed controls lines up.

| Component | File | What it is | Sizes and variants |
|---|---|---|---|
| `Button` | `Button.tsx` | A labelled action | `size` sm 24 · md 28 · lg 34; `variant` default, primary, danger, ghost |
| `IconButton` | `Button.tsx` | An icon alone, square | `size` sm 22 · md 28; `label` required |
| `RoundButton` | `RoundButton.tsx` | An icon alone, round, 30 | `tone` plain, outline, accent, inverse, danger; `pressed`; `glyph` is an icon name, the stop square or `busy` |
| `Tabs` | `Tabs.tsx` | A row of tabs: several views of the same thing, one shown | 32 high, never wraps, scrolls; `tabs` with `icon`, `count` and `countLabel`, `disabled`; `value`, `onChange`; `label` required; `idBase` and `tabPanelProps` tie a tab to its panel |
| `Banner` | `Status.tsx` | A line or block that explains a condition | `tone` neutral, info, warn, danger; `as` div or p |
| `Badge` | `Status.tsx` | A word beside what it describes, 18 high | `tone` neutral, info, ok, warn, danger |
| `Icon` | `Icon.tsx` | The offline 24-grid icon set | `size` in px, usually 12–16; `label` when it is the only content |
| `Spinner` | `ui.tsx` | Something is in progress | `size` |
| `Kbd` | `ui.tsx` | A key or a shortcut | |
| `EmptyState` | `ui.tsx` | What a surface shows when it has nothing | `icon`, `title`, body, `actions` |
| `Dialog` | `ui.tsx` | A modal question or form | `size` default (`width` px, 460 unless given; only default takes a width), wide (up to 1120 across and as tall as its content, up to the window less a margin; the body scrolls past that), full (the window less a margin, the body fills it); `tone`, `footer` |
| `Sheet` | `ui.tsx` | A panel that slides in over the right edge; the scrim and Esc close it | `width` |
| `Menu` | `Menu.tsx` | A popover of actions or choices | `placement`, `width`, items with headers, separators, checks |
| `Toasts` | `Toasts.tsx` | A message that needs no place on screen | `level` ok, info, error (an error stays until dismissed) |
| `WidthResizer` | `WidthResizer.tsx` | The drag handle between two columns | |

`Markdown`, `BrandMark` and the code-block helpers live in the same folder and are not kit: they render content, not controls.

### Choosing

- **Which button.** A word and maybe an icon: `Button`. An icon alone in a toolbar, a row or a title bar: `IconButton`. An icon alone that is a primary control of a surface (the composer's row): `RoundButton`.
- **How many primaries.** One per dialog or panel: the action the surface exists for. Everything beside it is `default` or `ghost`.
- **Banner, badge or toast.** A condition of what is on screen, shown where it applies: `Banner`. A property of one row or card, one or two words: `Badge`. The result of something the user just did, with no place of its own: a toast.
- **Which tone.** `danger` only for a failure or for something that destroys; `warn` for what needs a decision; `info` for what is worth knowing; `neutral` for a note. A success is `ok` on a badge or a toast, and has no banner.
- **Tabs or a segmented switch.** Several views of the same thing, each with its own content, perhaps more than fit, perhaps with an icon or a count: `Tabs`. Two or three modes of one view that change how the same content is shown (a sort order, a layout), with no content of their own: a segmented switch, never `Tabs`.
- **Dialog or Sheet.** A question, a form or a self-contained working surface that interrupts the page: `Dialog`, with `size` wide or full for a working surface; a body that must fill the window wants `full`. The detail of something in a list, with the page still visible behind it: `Sheet`.

### Adding to the kit

A piece joins the kit when it is drawn the same way in three places. Then: a component in `src/components/` with a prop for each thing that varies, one block in `styles/components.css` that owns its box, an entry in the table above, and a section in `kit.gallery.tsx` that shows every state in both themes.

## Not yet in the kit

Counted on 2026-12-11. These are written by hand on every screen today and are the next to move, in this order.

| What | Today | Why it is next |
|---|---|---|
| Form fields | `field`, `field-label`, `field-hint`, `field-error` in 170 places across 18 files, on `label`, `fieldset`, `div`, `span`, `p` and `small` | The label, hint and error of a field are tied to its input by hand, and half are not tied at all. A `Field` component would own the ids and `aria-describedby`. |
| Text inputs and selects | 81 `input`, 30 `select` (`select-compact` in 16, unstyled in 13), 14 `textarea` | Two looks for a select and three for a text input, chosen per screen. |
| Checkbox and radio rows | 21 checkboxes, 8 radios, each with its own label markup | |
| Segmented switches | `segmented` in 7 files, with per-screen rules for the chosen state. The `tab` rows in 5 files are not moved to `Tabs` by the work that added it; they keep their own rules until a screen moves | The chosen look is restated in `review.css`, `metaproject.css` and `styles.css`. |
| Loading rows | `loading-row` in 8 files | A `Spinner` and a sentence, written out each time. |
| One-off buttons | 122 raw `<button>`: links, chips, list rows, cards | Most are rows and cards that happen to be buttons and should stay their own components; `link-btn` (15) and `chip-btn` are candidates for the kit. |

## Known debt in the stylesheets

- **Literal sizes.** About 390 pixel literals in gaps, paddings, radii and font sizes outside the token files, most of them `2`, `4`, `6` and `8`. `6px` (107 uses) has no token: either the scale gets a step between `--sp-1` and `--sp-2`, or those become 4 or 8.
- **Literal colours.** 32 outside the token files. 24 are the syntax-highlighting palette in `styles/feed.css`, which should become `--code-*` tokens so a palette can change them; the rest are black and white in `panels.css` and `delegate.css`.
- **One large sheet.** `styles.css` is about 800 lines and 550 rules for every screen at once, next to per-feature sheets for the newer screens. Rules for a screen belong in that screen's sheet.
- **1,155 class names** for 112 component files. Many restate a kit look under a local name (`review-icon-action`, `settings-actions`, `toolbar-label`).
- **State classes.** `is-on`, `is-following`, `is-stop` and the like duplicate an ARIA attribute the element already carries (rule 4).
