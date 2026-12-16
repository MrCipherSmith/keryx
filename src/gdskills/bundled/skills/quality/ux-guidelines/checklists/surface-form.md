# Surface checklist — forms
Version: 0.1.0

Sign-up, sign-in, checkout, settings, any screen whose primary task is entering data.
Each line is a yes/no check; the IDs point at the rule, its values and its exceptions in
`references/`. Read a reference entry before applying a value from memory.

## Scope and structure
- [ ] Every field is needed for this task now; optional data deferred or removed — FRM-01
- [ ] One column; related fields grouped under a heading or fieldset — FRM-04, FND-32
- [ ] Long or infrequent flows split into steps with visible progress and a review step — CMP-12, FND-21

## Labels and input
- [ ] Every field has a persistent visible label (above the field by default) — FRM-02, MOB-08
- [ ] No placeholder used as label or as the only hint — FRM-03
- [ ] Required/optional marked at the field, one convention per product — FRM-06 (contested: asterisk vs "optional" only)
- [ ] Field `type`, width, `inputmode`, `autocomplete` match the expected answer — FRM-05, MOB-09
- [ ] Control chosen by option count and user knowledge: 2–3 options as radios, familiar data as a text field, long lists as autocomplete — FRM-07
- [ ] Radio/checkbox groups use real grouping semantics; defaults chosen deliberately — FRM-08 (contested: pre-select vs never)
- [ ] Toggles only for binary settings that apply immediately — FRM-09
- [ ] Date input chosen by distance and memorability (typed fields for birth dates) — FRM-10
- [ ] Format rules stated before input; any unambiguous format accepted — FRM-11, FND-11

## Validation and errors
- [ ] No error shown while the user is still typing in the field — FRM-12 (contested: on blur vs on submit)
- [ ] Each error sits at its field; on submit a linked summary and focus move to the first error — FRM-13, A11Y-11
- [ ] Input is kept after an error or a failed submit — FRM-13, FND-14
- [ ] Messages say what is wrong and how to fix it, no blame, no codes — FRM-14, CNT-08, FND-13
- [ ] Error cues are redundant: text + icon/border, not colour alone; announced to AT — FRM-15, A11Y-03
- [ ] Success ticks only where they add information — FRM-16 (contested)

## Submit and actions
- [ ] One primary button labelled with the outcome ("Create account", not "Submit") — CMP-02, CMP-03, CNT-06
- [ ] Submit stays enabled; incomplete input answered with messages on press — CMP-05 (contested; follow `DESIGN.md` if it decides)
- [ ] Double submit guarded; pending state shown within ~100–150 ms — FND-03, CMP-04, FBK-01
- [ ] Clear exit (Cancel/Back) that does not silently discard entered data — FND-08, FND-14

## Accessibility and mobile
- [ ] Keyboard order follows the visual order; no traps — A11Y-04
- [ ] Focus indicator visible on every field and button — A11Y-05
- [ ] Targets meet the platform minimum (web floor 24×24 CSS px) — MOB-01, MOB-02
- [ ] Active field stays visible above the on-screen keyboard — MOB-08
- [ ] Sign-in does not require recall puzzles; paste and password managers allowed — A11Y-13
- [ ] Session time limits warn and can be extended without losing input — A11Y-12

## Ethics (sign-up, checkout, consent)
- [ ] No preselected add-ons, hidden costs or drip pricing — ETH-07
- [ ] Decline options as visible and neutral as accept — ETH-04, ETH-05, ETH-09
- [ ] Cancellation as easy as sign-up; renewals disclosed — ETH-06

## Project overrides
`DESIGN.md`, the brief and `ui-anti-slop.mdc` win over a guideline here. Where the rule's
"Review severities" table rates a condition (placeholder-as-label, paste blocked, target under
24px), the finding takes that severity.
