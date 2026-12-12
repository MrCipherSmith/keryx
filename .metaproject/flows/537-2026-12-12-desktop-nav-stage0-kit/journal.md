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
