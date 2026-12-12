# Flow Journal

- 2026-12-12T08:08:19.943Z - flow created
- 2026-12-12T08:11:04.072Z - task-added: T5: Implement Dialog sizes wide/full, gallery sections, dev/kit stage CSS, DESIGN.md
- 2026-12-12T08:11:04.316Z - task-added: T6: Verify: typecheck and look at the rendered gallery in both themes
- 2026-12-12T08:11:08.539Z - frozen: 12 criteria; checksum recorded
- 2026-12-12T08:11:08.773Z - started
- 2026-12-12T08:11:09.011Z - task-done: T1: Collect remaining context
- 2026-12-12T08:11:09.271Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-12T08:12:04.463Z - task-attempt: T2: started (attempt 1) — 537-T2

## T2 result (Tabs) — orchestrator notes

Worker status `DONE_WITH_CONCERNS`; `tsc --noEmit` exit 0 (worker, twice); `bun test` not run (project rule: CI). I read `Tabs.tsx` and the CSS block against `plan.md`: they match the plan (API, markup, keyboard, reveal arithmetic, `tabstrip*` family, nothing outside the three files; legacy `.tab`/`.tabs` untouched).

**Three `behavior_changes` with `needs_operator: true`.** This run was dispatched by another session and has no operator to ask in the flow's own channel; each choice is the WAI-ARIA tabs default, none changes a frozen criterion, and each is reversible in one line, so the implemented choice is accepted and is named in the PR and the final report so the owner can overrule it:
1. A chosen tab that is disabled stays `aria-selected` but is not the tab stop (a disabled button cannot take focus); Tab lands on the first enabled tab. Alternatives (tabIndex 0 on a disabled button; no tab stop) leave the row unreachable by keyboard.
2. Arrow/Home/End with Shift, Ctrl, Alt or Meta are ignored, so Alt+Left (back) and Cmd+Left keep their OS/browser meaning.
3. A chosen tab wider than the row is aligned to the row's left edge and left there (its start stays visible; no flip-flop on re-check).

**Worker notes carried forward.**
- `tabs` identity: the reveal re-runs when the `tabs` array identity changes; a parent that builds a new array every render drags the row back to the chosen tab. JSDoc says to keep the array stable. Stage 3 must memoise (or the dependency changes to a content signature) — goes in the hand-over note.
- The observer watches the row's own box only; a change in tab widths that does not resize the row (the text-size setting) is picked up at the next `value`/`tabs` change.
- `.sr-only` (global utility in components.css) carries the count text; the tab is `position: relative` for it.
- Noticed, not touched (out of scope): `.field-error` is declared twice in a row in `components.css` (lines 79–80).

**Contract shape.** The worker returned the report shape I described in its prompt, not the rigid `task-implementer-output` schema, so `keryx skills contracts validate … --schema task-implementer-output --resolved …` rejects the shape (`task_name`, `task_type`, `status` enum, `task_id` pattern, extra keys). That is a defect of my brief, not of the work. The six `must_read` entries are all cited with the right sha256 prefixes (checked by eye against the resolve output); the one glob-promoted entry (`coding-style.mdc`, `glob:**/*.tsx`) carries no `anchor`. `gdskills.projectContext.enforcement` is not configured (no `tasks.config.json`), so this is journaled, not refused. T5's brief asks the worker to validate its own reply against `task-implementer-output`.
- 2026-12-12T08:25:56.421Z - task-done: T2: Implement per plan
- 2026-12-12T08:25:57.470Z - task-attempt: T5: started (attempt 1) — 537-T5

## T5 result (Dialog sizes, gallery, DESIGN.md) — orchestrator notes

Worker status `DONE_WITH_CONCERNS`, one fix round (same worker). `tsc --noEmit` exit 0 and `bun run dev/kit.tsx --out` exit 0 with empty stderr (worker, after the last edit); the result file validates against `task-implementer-output` with every `must_read` cited (enforcement warn). `bun test` not run (project rule: CI). Layout not seen yet — T6.

- **Fix round (mine):** the first return edited `src/test/bun-test.d.ts` (one line, a `timeoutMs` argument for a child-process test). Frozen AC11 lists the paths the diff may touch and that file is not among them; the criterion is not reworded, the work conforms: the edit is reverted and the no-warning check in `kit.gallery.test.tsx` is in-process (a `console.error` spy around `renderToStaticMarkup`). To make it independent of test-file order (bun shares the module registry), `Tabs.tsx` now picks `useEffect`/`useLayoutEffect` on every call, not once at module load; the worker showed with a control that the module-load choice printed seven React warnings when the module had been loaded under a document.
- **Dialog:** `size?: "default" | "wide" | "full"`; `data-size` on the overlay, no inline width for `wide`/`full`; rules in the overlays block of `components.css` (wide: `--sp-6` padding, `min(1120px, 100%)`, `max-height: 100%`; full: `--sp-5`, 100% × 100%, body `flex: 1`; one `minmax(0, 1fr)` row for both). The base `.dialog` `max-height: calc(100vh - 48px)` still applies to `full`; equals 100% of the overlay in the app (padding 24px).
- **Noticed for stages 2/4 (not changed):** `.review-launch-overlay .overlay`, `.review-session-overlay .overlay`, `.subagent-archive .overlay` set overlay padding at the same specificity as `.overlay[data-size]` — a sized Dialog opened inside those wrappers would take their padding if their sheet loads later. Nothing sized is used there today. `Tabs.dom.test.tsx` and `Dialog.dom.test.tsx` each carry a copy of a small CSS-rule parser; a shared helper under `src/test/` is worth it at a third user. `src/test/bun-test.d.ts` is a hand-kept slice of `bun:test` (no `toBeGreaterThanOrEqual`, no `test()` timeout argument).
- 2026-12-12T08:40:41.099Z - task-done: T5: Implement Dialog sizes wide/full, gallery sections, dev/kit stage CSS, DESIGN.md

## T6 verification (orchestrator, 2026-12-12)

- `cd apps/desktop && bunx tsc --noEmit` on the committed head: clean (AC12).
- Gallery (`bun run dev/kit.tsx`, in the in-app browser, Chromium-class engine, not WKWebView), light and dark (`data-theme` toggled): Tabs section — chosen underline in `--accent`, `--fg` text, disabled dimmed, counts as neutral badges, the 240px row clips and does not wrap (`flex-wrap: nowrap`, `overflow-x: auto`, scrollWidth 598 / clientWidth 240, tab height 32). Dialog section, measured on the real layout (stage 596×420 with a 1px border): default 460px centered; wide — overlay padding 32px, dialog 530×354 = stage − 2·32 in both axes, body scrolls (scrollHeight > clientHeight); full — padding 24px, dialog 546×370 = stage − 2·24, body fills the stage; the fixed overlay sits inside the stage in all three (`contain: layout paint`). Both themes read correctly (screenshots). AC9 judged: met.
- Live `Tabs` (the real component bundled into a throwaway page outside the tracked files, removed afterwards), in the same browser: tab stops 0/−1…; `aria-controls` = `tabPanelProps` id, tab ids `d-tab-<id>`; ArrowRight/ArrowLeft move focus and choose; the disabled tab is skipped; Home/End; wrap-around both ways; Shift+Arrow ignored; clicking a disabled tab changes nothing; a parent-driven `value` change scrolls the row to the tab (`scrollLeft` 358 = max) with page `scrollY` unchanged; narrowing the box from 240 to 150px with the last tab chosen brought it back into view (`scrollLeft` 448 = 598 − 150) — the pane only delivers `ResizeObserver` callbacks once a frame is rendered, so my first read, taken before any frame, showed it still clipped; after a screenshot forced a frame the row had scrolled. So this is verified in a real browser, with that caveat.
- Not verified: WKWebView (Tauri's engine); a built Desktop app; the unit tests (`Tabs.dom.test.tsx`, `Dialog.dom.test.tsx`, `kit.gallery.test.tsx`) — unrun by project rule, CI is the signal.
- 2026-12-12T08:42:30.794Z - task-done: T6: Verify: typecheck and look at the rendered gallery in both themes
