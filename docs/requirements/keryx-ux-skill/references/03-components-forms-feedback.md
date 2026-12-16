# Interaction Components, Forms, Feedback and Data Display — UX Research Reference
Version: 0.1.0

Scope: Rules for building and reviewing the interactive parts of a screen: form fields, labels,
validation and error messages (`FRM`); buttons, links, dialogs, confirmation, tooltips, wizards,
drag and drop (`CMP`); response time, loading and progress indicators, notifications and toasts,
undo, empty and error states (`FBK`); data tables, bulk actions, charts and dashboards (`DATA`).
Information architecture and navigation, visual hierarchy and typography, accessibility as a
standalone audit (WCAG conformance), content/microcopy style beyond error and button text, and
mobile-specific gesture design are left to sibling files; they are touched here only where a
component rule depends on them.

Corpus: 31 NN/g pages read (29 articles + 2 video pages), cross-checks: GOV.UK Design System
(11 pages), IBM Carbon Design System (10 pages), Atlassian Design System (5 pages), Baymard
Institute (3 articles), Smashing Magazine / Vitaly Friedman (3 articles), Adam Silver (2 articles),
Ontario Design System (1), UK Government Analysis Function (1), web.dev (1). Material Design 3 was
on the cross-check list but its pages rendered empty to the fetcher (see Sources); Carbon and
Atlassian stand in as the enterprise/platform design systems.
Researched: 2026-12

Older-source flag: the only NN/g sources for these rules predate 2015 — checkbox/radio semantics
(2004), response-time limits (1993, Q&A updated 2014), placeholders (2014), progress indicators
(2014), label/field white space (2013). Each is cross-checked below against a 2018–2025 source.

## Guidelines

### FRM-01 Ask only for what the task needs
- **Rule:** Every field must be required by the current task; remove fields that can be derived, deferred, or dropped, and never ask for the same data twice in one journey.
- **Why:** Each field adds reading, decision and typing cost; long forms raise abandonment and error rates, and personal-data fields trigger privacy refusal.
- **Build:** List each field with the reason it is needed now. Derive values (city from postcode), defer non-essential profile data, pre-fill from earlier answers. Offer "I do not know" where it is a legitimate answer.
- **Review check:** Any field whose value is not used by the next step, any repeated question, any optional field that could be removed. Impact hint: major.
- **Evidence:** NN/g: [Website Forms Usability: Top 10 Recommendations](https://www.nngroup.com/articles/web-form-design/) (2016) — cut fields; one form went from 6 to 2 fields; cites Seckler et al. (CHI 2014): 78% of guideline-compliant forms completed error-free on first try vs 42% non-compliant. Cross-check: [GOV.UK Question pages](https://design-system.service.gov.uk/patterns/question-pages/) — `agrees` (know why each question is asked; do not ask twice); [Baymard: required and optional fields](https://baymard.com/blog/required-optional-form-fields) — `agrees` (2017 survey of 2,020 US adults: 35% would never give date of birth, 15% phone, 11% gender).
- **Confidence:** `consensus`
- **Exceptions:** Regulated or legally required data collection; even then, explain why it is needed (hint text).

### FRM-02 Give every field a persistent visible label, above the field by default
- **Rule:** Every input, select, and control group has a visible text label outside the field that stays visible while and after the user types; place it directly above the field unless a long desktop form justifies left-aligned labels.
- **Why:** Users must re-read labels to check and correct answers; labels above fields put label and field in one fixation and allow long label text.
- **Build:** `<label for>` above the input; label-to-field gap smaller than field-to-field gap; sentence case, no trailing colon (GOV.UK). Group radios/checkboxes in `<fieldset>` with `<legend>`. Left-aligned labels only on long desktop forms, with labels of similar length placed close to the field; never right-aligned far from the field. Hint text sits between label and field.
- **Review check:** Inputs with no `<label>`/`aria-labelledby`, labels only inside the field, label closer to a neighbouring field than its own, radio groups without legend. Impact hint: critical (no label) / major (ambiguous proximity).
- **Evidence:** NN/g: [Group Form Elements Effectively Using White Space](https://www.nngroup.com/articles/form-design-white-space/) (2013, older than 2015) — labels above fields; left labels only when space-constrained, similar in length and close; space between fields larger than label–field gap. [Web form design](https://www.nngroup.com/articles/web-form-design/) (2016) — above on mobile and short forms, beside on very long desktop forms. Cross-check: [GOV.UK Text input](https://design-system.service.gov.uk/components/text-input/) — `agrees` (visible label aligned above); [Baymard: Never Use Inline Labels](https://baymard.com/blog/mobile-forms-avoid-inline-labels) (2013) — `agrees` (separate labels for forms of 3+ fields); [Adam Silver: Form design from zero to hero](https://adamsilver.io/blog/form-design-from-zero-to-hero-all-in-one-blog-post/) (2019) — `agrees`.
- **Confidence:** `consensus`
- **Exceptions:** A single stand-alone field such as site search, or forms of two or fewer very familiar fields (Baymard), may use an inline label if an accessible name is still provided.

### FRM-03 Do not use placeholder text as a label or as the only hint
- **Rule:** Placeholder text must never replace a label or carry information needed to complete the field; floating labels are a fallback, not the default.
- **Why:** The placeholder vanishes on input (memory load, no way to check work or fix errors), is often low-contrast and inconsistently announced, and filled-looking fields get skipped.
- **Build:** Put format rules and examples in hint text outside the field. If a placeholder is used at all, limit it to a non-essential example and do not rely on browser-default light-grey styling (poor contrast per NN/g and GOV.UK). Floating labels only where vertical space is critical, with a designed error state.
- **Review check:** `placeholder` present on a field without a visible label; format requirements (date format, password rules) only in `placeholder`. Impact hint: major.
- **Evidence:** NN/g: [Placeholders in Form Fields Are Harmful](https://www.nngroup.com/articles/form-design-placeholders/) (2014, older than 2015) — lists memory, checking, error-repair, contrast and screen-reader problems; floating labels are a partial fix. Cross-check: [GOV.UK Text input](https://design-system.service.gov.uk/components/text-input/) — `agrees` (do not use placeholder for label, hint, or example); [Baymard 2013](https://baymard.com/blog/mobile-forms-avoid-inline-labels) — `nuance: placeholder acceptable for brief format examples; floating labels untested and often break error states`; [Adam Silver 2019](https://adamsilver.io/blog/form-design-from-zero-to-hero-all-in-one-blog-post/) — `agrees` (avoid placeholders and floating labels).
- **Confidence:** `consensus`
- **Exceptions:** Search boxes and single-field filters.

### FRM-04 Lay forms out in one column and group related fields
- **Rule:** Put one field per row in a single column, ordered as users expect, and separate topical groups with more white space or a group heading.
- **Why:** A single vertical path removes ambiguity about reading and tab order; proximity tells users which label and which group a field belongs to.
- **Build:** One column; only tightly coupled short fields (City / State / ZIP) may share a row. Order fields and options in conventional sequence; check Tab order. Split long forms into groups of roughly 4–6 fields (NN/g's 15-field example became 3 groups) or into pages (one question per page in GOV.UK services).
- **Review check:** Multi-column field grids, Tab order that jumps across columns, uniform spacing that hides grouping. Impact hint: major.
- **Evidence:** NN/g: [Web form design](https://www.nngroup.com/articles/web-form-design/) (2016) — single column, logical sequence; [White space](https://www.nngroup.com/articles/form-design-white-space/) (2013) — grouping by spacing. Cross-check: [GOV.UK Question pages](https://design-system.service.gov.uk/patterns/question-pages/) — `nuance: goes further, one question per page by default`; [Adam Silver 2019](https://adamsilver.io/blog/form-design-from-zero-to-hero-all-in-one-blog-post/) — `nuance: one thing per page`.
- **Confidence:** `consensus`

### FRM-05 Match field type, width and input attributes to the expected answer
- **Rule:** Size each text field to the length of its expected value and set the semantic type/attributes so the right keyboard and autofill appear.
- **Why:** Field width is a cue for expected input length; correct keyboards and autofill cut typing and errors.
- **Build:** Fixed widths for known-length data (GOV.UK provides 2–20 character widths; NN/g: 19 characters fit 99.9% of US city names in its example); fluid widths for unknown length. Set `autocomplete` tokens (required for WCAG 2.2 SC 1.3.5 per GOV.UK), `inputmode="numeric"` for whole-number codes; avoid `type="number"` for identifiers; `spellcheck="false"` for names, emails, reference numbers; units/prefixes outside the input and also in the label.
- **Review check:** Full-width inputs for postcode/CVC/year; missing `autocomplete` on name/email/address/phone; `type="number"` on card or account numbers. Impact hint: minor (width) / major (missing autocomplete on personal data).
- **Evidence:** NN/g: [Web form design](https://www.nngroup.com/articles/web-form-design/) (2016) — match field size to input. Cross-check: [GOV.UK Text input](https://design-system.service.gov.uk/components/text-input/) — `agrees`, adds attribute rules.
- **Confidence:** `consensus`

### FRM-06 Mark field status explicitly at the field, never only in a form-level note
- **Rule:** Every field whose status differs from the form's majority carries a visible marker in its label: "(optional)" text on optional fields at minimum; required fields additionally get a marker plus `required`/`aria-required` semantics when the form mixes required and optional fields.
- **Why:** Users skip instructions such as "All fields are required" and infer status per field; unmarked required fields cause submit errors, unmarked optional fields cause bogus data or abandonment.
- **Build:** Default: append "(optional)" to the label/legend of optional fields. In long mixed forms (checkout, account), also mark required fields (asterisk before or after the label in a distinct, accessible colour, with a legend, or the word "Required"). Expose required state programmatically. Better still, remove optional fields (FRM-01).
- **Review check:** Mixed form with no per-field markers; only a top-of-form note; asterisk in low-contrast grey; asterisk with no programmatic required state. Impact hint: major.
- **Evidence:** NN/g: [Marking Required Fields in Forms](https://www.nngroup.com/articles/required-fields/) (2019) — mark every required field with an asterisk even if most are required; marking optional fields too is a "nice perk". Cross-check: [Baymard](https://baymard.com/blog/required-optional-form-fields) (2018) — `nuance: mark both; only 14% of sites do; 32% of test users hit errors when only optional fields were marked`; [GOV.UK Question pages](https://design-system.service.gov.uk/patterns/question-pages/) — `conflicts: mark optional fields only, do not use asterisks`; [Adam Silver 2019](https://adamsilver.io/blog/form-design-from-zero-to-hero-all-in-one-blog-post/) — `conflicts: mark optional, not required`.
- **Confidence:** `contested`
- **Exceptions:** Login forms (username/password are known to be required; NN/g).

### FRM-07 Choose the input control by option count and user knowledge
- **Rule:** Use radio buttons for a small set of mutually exclusive options, checkboxes for independent options, free text for values users know by heart, and a dropdown (`<select>`) only when options are many and unfamiliar and space is tight.
- **Why:** Visible options lower recall and comparison effort and are easier to hit; dropdowns hide choices, add clicks, and cause known interaction failures; typing a known value is faster than scrolling.
- **Build:** 2–3 options → radios, never a dropdown (NN/g). Familiar data (birth day/month/year, US state) → text field. Dropdown items left-aligned; label stays visible while open; support type-ahead; gray out unavailable options rather than removing them; avoid menus whose options change based on another menu. Long lists → autocomplete text field or narrowing questions.
- **Review check:** `<select>` with ≤3 options; select for birth date parts; chained/dependent selects; dropdown that hides its label when open. Impact hint: minor–major.
- **Evidence:** NN/g: [Web form design](https://www.nngroup.com/articles/web-form-design/) (2016); [Dropdowns: Design Guidelines](https://www.nngroup.com/articles/drop-down-menus/) (2017); [Checkboxes vs. Radio Buttons](https://www.nngroup.com/articles/checkboxes-vs-radio-buttons/) (2004, older than 2015) — prefer radios over dropdowns. Cross-check: [GOV.UK Select](https://design-system.service.gov.uk/components/select/) — `agrees` (select is a last resort; users fail to close it, try to type, confuse focus with selection); [Carbon Toggle](https://carbondesignsystem.com/components/toggle/usage/) — `agrees` (more than two options → dropdown, radio or checkbox).
- **Confidence:** `consensus`

### FRM-08 Build radio and checkbox groups with correct semantics, layout and defaults
- **Rule:** Stack options vertically with clickable labels inside a fieldset/legend, and do not pre-select an answer to a question (pre-select only for settings that already have a current value).
- **Why:** Vertical lists scan fastest and avoid label–control mismatch; clickable labels enlarge the target; a pre-selected answer is easily submitted unread and biases responses.
- **Build:** One option per line; `<label>` wraps or targets each control; inline layout only for two short options. Add a neutral option ("None", "I do not know") where valid, since a radio selection cannot be cleared. Opt-in marketing checkboxes default to unchecked. Single checkbox for one on/off choice applied on submit.
- **Review check:** Horizontal radios with ambiguous label spacing; only the small control is clickable; pre-selected answer to an eligibility/personal question; pre-checked consent box. Impact hint: major (pre-checked consent) / minor (layout).
- **Evidence:** NN/g: [Checkboxes vs. Radio Buttons](https://www.nngroup.com/articles/checkboxes-vs-radio-buttons/) (2004, older than 2015) — vertical lists, clickable labels; recommends always providing a radio default. Cross-check: [GOV.UK Radios](https://design-system.service.gov.uk/components/radios/) — `conflicts: avoid pre-selecting because users miss the question` (agrees on stacking, fieldset, neutral options); [GOV.UK Select](https://design-system.service.gov.uk/components/select/) — `nuance: pre-select defaults for settings, not for questions`.
- **Confidence:** `consensus` on layout and semantics; `contested` on defaults (resolved here in favour of the newer GOV.UK guidance for questions).

### FRM-09 Use toggle switches only for binary settings that apply immediately
- **Rule:** A toggle switch must apply its change instantly without a Save button; if the change is applied on submit or needs confirmation, use a checkbox (or radios) instead.
- **Why:** A switch mimics a physical control, so users expect instant effect; mixing switches with submit-dependent fields leaves users unsure whether a change took.
- **Build:** Short, keyword-first label describing the "on" state ("Email notifications"); no question labels; high-contrast on state, knob moves; optional state text (Carbon: ≤3 words) placed on the matching side. Show saving/saved feedback if persistence is asynchronous.
- **Review check:** Toggle inside a form with a Save/Submit button; toggle for a destructive action; toggle for a non-binary choice; label phrased as a question. Impact hint: major.
- **Evidence:** NN/g: [Toggle-Switch Guidelines](https://www.nngroup.com/articles/toggle-switch-guidelines/) (2018). Cross-check: [Carbon Toggle](https://carbondesignsystem.com/components/toggle/usage/) — `agrees` (instant, reversible without confirmation; otherwise checkbox plus button).
- **Confidence:** `consensus`

### FRM-10 Pick the date input by how far away and how memorable the date is
- **Rule:** Use typed day/month/year fields for memorable or distant dates (birth date, document dates) and a calendar picker only for near dates the user must look up on a calendar; always allow typing.
- **Why:** Calendar navigation is slow for distant dates; known dates are fastest to type; split dropdowns add clicks and scrolling.
- **Build:** Memorable dates: three labelled text fields (day, month, year) in a fieldset; no auto-advancing focus; accept month names ("jan") and varied separators; `autocomplete="bday-day|bday-month|bday-year"` for birth dates. Near dates (within ~1 year): calendar picker plus typed entry; date ranges show two months side by side; disable impossible dates (return before departure); mark "today". If there are 10 or fewer valid dates, list them as options.
- **Review check:** Calendar-only picker for date of birth; split `<select>` date; errors on "Jan" or "1.2.2026"; auto-tab between date fields. Impact hint: major.
- **Evidence:** NN/g: [Date-Input Form Fields](https://www.nngroup.com/articles/date-input/) (2017) — pickers for dates within about a year; avoid split dropdowns; accept multiple formats; list options when ≤10 dates. Cross-check: [GOV.UK Date input](https://design-system.service.gov.uk/components/date-input/) — `agrees` (three fields for dates users know; accepting month names sharply cut errors in research).
- **Confidence:** `consensus`

### FRM-11 State input rules up front and accept any unambiguous format
- **Rule:** Show formatting and password rules before input, and normalise rather than reject harmless variations (spaces, dashes, case, leading/trailing whitespace, typed unit symbols).
- **Why:** Rules discovered only after an error force rework; strict formats break copy-paste and dictation and punish users for system convenience.
- **Build:** Hint text with rules and an example valid for the question; strip spaces/hyphens/brackets from codes and numbers; trim pasted whitespace; accept a typed "£" or "kg" even when shown as a prefix/suffix. Validate only what can be wrong (not eligibility — send ineligible users to an explanatory page).
- **Review check:** Phone/card fields that reject spaces; password rules shown only in the error; regex validators that reject pasted values with trailing space. Impact hint: major.
- **Evidence:** NN/g: [Web form design](https://www.nngroup.com/articles/web-form-design/) (2016) — explain requirements, minimise arbitrary rules; [Date input](https://www.nngroup.com/articles/date-input/) (2017) — parse, don't reject. Cross-check: [GOV.UK Validation](https://design-system.service.gov.uk/patterns/validation/) — `agrees`; [Smashing: Live Validation UX](https://www.smashingmagazine.com/2022/09/inline-validation-web-forms-ux/) (2022) — `agrees` (accept unambiguous input, clean afterwards).
- **Confidence:** `consensus`

### FRM-12 Never show a field error before the user has finished with the field
- **Rule:** Do not validate on focus or while the user is first typing a field; validate on submit always (client and server), and validate a field on blur only when the error is detectable from that field alone; once a field is in error, re-check on each change and clear the error as soon as it is fixed.
- **Why:** Premature errors interrupt and accuse users mid-entry, worst for slow typers and screen-reader users; stale errors after a fix make users think the fix failed.
- **Build:** Submit-time validation is mandatory and must run on the server. Optional on-blur validation for format-checkable fields (email syntax, postcode); no blur validation of empty fields the user tabbed past (empty-required is a submit-time error). "Reward early, punish late": a field already in error re-validates per keystroke and clears instantly; a valid field being edited waits until blur. Fixed-length inputs (card, ZIP) may validate when the expected length is reached. Live per-keystroke feedback only for rule meters (password strength, character count, username availability). Keep live messages identical to server messages; set `aria-invalid` and associate the message with `aria-describedby`.
- **Review check:** Error appears on first keystroke or on focus; empty untouched field turns red on blur; error persists after the value becomes valid; client-only validation. Impact hint: major.
- **Evidence:** NN/g: [10 Design Guidelines for Reporting Errors in Forms](https://www.nngroup.com/articles/errors-forms-design-guidelines/) (2019, reviewed 2024) — validate inline as soon as the user finishes a field; never while typing; [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023) — real-time only for error-prone input. Cross-check: [Baymard: Inline Form Validation](https://baymard.com/blog/inline-form-validation) (2024) — `agrees` (validate on blur; clear on keystroke once fixed; 31% of sites have no inline validation); [Smashing: Live Validation UX](https://www.smashingmagazine.com/2022/09/inline-validation-web-forms-ux/) (2022) — `agrees` (late validation performs better; reward early, punish late; empty fields on submit only); [Ontario: Live validation](https://designsystem.ontario.ca/components/detail/live-validation.html) — `agrees` (blur, never keystroke, only if research supports); [GOV.UK Validation](https://design-system.service.gov.uk/patterns/validation/) — `conflicts: validate on submit only; no blur validation unless research shows benefit`; [Adam Silver 2019](https://adamsilver.io/blog/form-design-from-zero-to-hero-all-in-one-blog-post/) — `conflicts: avoid live validation, validate on submit`.
- **Confidence:** `contested` on whether on-blur validation should exist; `consensus` on "never while typing", "always on submit/server", and "clear once fixed".
- **Exceptions:** Password-strength meters, character counters and availability checks provide live feedback by design.

### FRM-13 Place each error at its field, add a linked summary on submit, and keep the user's input
- **Rule:** Show every error message adjacent to its field and, after a submit with errors, an error summary at the top that links to each field and receives focus; never clear entered values.
- **Why:** Messages next to the field remove memory load while fixing; the summary tells users and screen readers that, and how many, errors exist; retyping is costly and causes abandonment.
- **Build:** Message between label/hint and input (GOV.UK) or directly above the input so the mobile keyboard and autofill do not cover it (Smashing); same text in field and summary. Summary heading such as "There is a problem", placed above the `<h1>`, links to first erroneous input (first radio for groups), focus moved to it; prefix `<title>` with "Error: ". Re-render with all values (valid and invalid) intact. Do not use tooltips or modals as the main error display; do not use toasts for field errors.
- **Review check:** Errors only in a top banner; errors only via hover icon; error toast that disappears; form cleared after server error; focus not moved after failed submit. Impact hint: critical (input lost or error invisible) / major.
- **Evidence:** NN/g: [Reporting Errors in Forms](https://www.nngroup.com/articles/errors-forms-design-guidelines/) (2019/2024) — next to field; summary never alone; avoid tooltip and modal errors; [Web form design](https://www.nngroup.com/articles/web-form-design/) (2016) — preserve input; [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023). Cross-check: [GOV.UK Error summary](https://design-system.service.gov.uk/components/error-summary/) and [Error message](https://design-system.service.gov.uk/components/error-message/) — `agrees`; [Smashing: Designing Better Error Messages UX](https://www.smashingmagazine.com/2022/08/error-messages-ux-design/) (2022) — `nuance: place above the input; avoid toasts; move focus to first error`.
- **Confidence:** `consensus`

### FRM-14 Write error messages that say what is wrong and how to fix it, without blame
- **Rule:** Each message names the specific problem in the field's own words and tells the user how to fix it, in plain language, without blaming, jargon, codes, or humour.
- **Why:** Generic messages ("Invalid input") force users to diagnose; blaming or joking tone raises frustration on repeated errors.
- **Build:** Empty field → instruction ("Enter your date of birth"); wrong content → description of the constraint ("Name must be 35 characters or less"). Different messages for empty, too long, wrong format. Reuse label wording. Avoid "invalid", "illegal", "forbidden", "oops", "please", "sorry", "An error occurred", "This field is required". Aim at roughly 7th–8th grade reading level (NN/g rubric). Offer the likely fix as a one-click choice where possible.
- **Review check:** Generic or code-only messages; "Invalid" wording; same message for every failure of a field; message without a remedy. Impact hint: major. Treat the same error recurring 3+ times in one attempt (analytics) as a design defect (NN/g).
- **Evidence:** NN/g: [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023); [An Error Messages Scoring Rubric](https://www.nngroup.com/articles/error-messages-scoring-rubric/) (2023) — 12 criteria scored 1–4. Cross-check: [GOV.UK Error message](https://design-system.service.gov.uk/components/error-message/) — `agrees` (adds banned word list); [Smashing 2022](https://www.smashingmagazine.com/2022/08/error-messages-ux-design/) — `agrees`.
- **Confidence:** `consensus`

### FRM-15 Signal errors with redundant, accessible cues
- **Rule:** Mark an invalid field with at least text plus a non-colour cue (icon and/or thick border) in addition to red, and expose the error programmatically.
- **Why:** Colour alone fails users with colour-vision deficiency and is weak on long forms; screen-reader users need the error announced with the field.
- **Build:** Red text and red border/left bar on the field, an error icon before the message, optional faint red field background; `aria-invalid="true"` plus `aria-describedby` to the message; announce dynamic updates via a live region. Reserve error styling for errors only. Any animation brief and non-essential.
- **Review check:** Error shown only by red border; message not referenced by the input; warning styled identically to error. Impact hint: major.
- **Evidence:** NN/g: [Reporting Errors in Forms](https://www.nngroup.com/articles/errors-forms-design-guidelines/) (2019/2024) — red plus icon, semi-transparent background; [Scoring Rubric](https://www.nngroup.com/articles/error-messages-scoring-rubric/) (2023) — at least three redundant indicators. Cross-check: [Smashing 2022](https://www.smashingmagazine.com/2022/08/error-messages-ux-design/) — `agrees` (icon on the left plus thick vertical line); [Ontario Live validation](https://designsystem.ontario.ca/components/detail/live-validation.html) — `agrees` (aria-invalid, aria-live); [GOV.UK Error message](https://design-system.service.gov.uk/components/error-message/) — `agrees` (red border, visually hidden "Error:" prefix).
- **Confidence:** `consensus`

### FRM-16 Show success indicators only where they add information
- **Rule:** Use positive (checkmark) validation for inputs whose correctness users cannot judge themselves — availability, strength, complex formats — not as decoration on every simple field.
- **Why:** Success cues reassure on uncertain inputs but add noise and false confidence when the field could never really be wrong.
- **Build:** Checkmark/strength meter for username availability, password rules, account/IBAN checksums; swap error for success state immediately when fixed.
- **Review check:** Green ticks on name fields while server-side checks can still fail; no confirmation for availability checks. Impact hint: minor.
- **Evidence:** NN/g: [Reporting Errors in Forms](https://www.nngroup.com/articles/errors-forms-design-guidelines/) (2019/2024) — success indicators for complex input only. Cross-check: [Baymard 2024](https://baymard.com/blog/inline-form-validation) — `conflicts: positive inline validation on all fields reduced uncertainty in testing`; [Smashing 2022](https://www.smashingmagazine.com/2022/09/inline-validation-web-forms-ux/) — `nuance: checkmarks build confidence`.
- **Confidence:** `contested`

### CMP-01 Use buttons for actions and links for navigation
- **Rule:** An element that changes data or state in place is a `<button>`; an element that goes to another URL/page is an `<a href>`; visual styling must not contradict the element's behaviour without reason.
- **Why:** Users and assistive technology predict outcome from the element type (open in new tab, back behaviour, Enter vs Space activation).
- **Build:** Submit, save, delete, open dialog → button. Go to page, view details → link. A navigation CTA may be a link styled as a button (GOV.UK start button) — still `<a>`. Never `<div onclick>`.
- **Review check:** `<a href="#">`/`javascript:` performing actions; `<button>` doing `location.href`; clickable `div`/`span` without role and keyboard support. Impact hint: major.
- **Evidence:** NN/g: [Buttons vs. Links](https://www.nngroup.com/videos/buttons-vs-links/) (2025 video) — buttons trigger actions, links navigate. Cross-check: [Atlassian Button](https://atlassian.design/components/button/usage) — `agrees` (buttons for actions on the page, links for URL changes); [GOV.UK Button](https://design-system.service.gov.uk/components/button/) — `nuance: start buttons are links styled as buttons`.
- **Confidence:** `consensus`

### CMP-02 Give each view or area one primary action and a clear button hierarchy
- **Rule:** Each page, dialog or panel has at most one primary-styled button; other actions are secondary/tertiary, and destructive or rarely needed actions (Reset, Clear) are de-emphasised or removed.
- **Why:** Multiple equal-weight calls to action split attention and slow the decision; an accidental Reset destroys work.
- **Build:** Primary = filled high-contrast; secondary = outline; tertiary = text. No Reset/Clear on forms; low-prominence Cancel when needed. Placement: GOV.UK and Atlassian left-align buttons for full-page forms; Atlassian and Carbon put the primary at the right end in dialogs and focused flows (secondary left of primary). Danger style reserved for destructive actions and never the only cue (text must say the outcome).
- **Review check:** Two or more primary buttons in one area; Reset/Clear button; red used as the only signal of danger; primary/secondary order inconsistent across dialogs. Impact hint: major (competing primaries) / minor.
- **Evidence:** NN/g: [Web form design](https://www.nngroup.com/articles/web-form-design/) (2016) — avoid Reset/Clear; [Button States](https://www.nngroup.com/articles/button-states-communicate-interaction/) (2025) — style (primary/secondary/tertiary) is distinct from state. Cross-check: [GOV.UK Button](https://design-system.service.gov.uk/components/button/) — `agrees` (one default button per page; warning button sparingly); [Atlassian Button](https://atlassian.design/components/button/usage) — `agrees`; [Carbon Modal](https://carbondesignsystem.com/components/modal/usage/) — `agrees` (only rightmost may be primary).
- **Confidence:** `consensus`

### CMP-03 Label buttons with the specific outcome
- **Rule:** Button text starts with a verb and names what happens ("Delete file", "Save and continue"), never generic Yes/No/OK/Submit where a specific label is possible.
- **Why:** Users scan button labels rather than dialog body text; specific labels prevent wrong choices and make confirmations meaningful.
- **Build:** Sentence case, no trailing punctuation, drop articles; dialog primary label matches dialog title ("Fork repository"); wizard final step names the final action ("Accept and send"); in wizards prefer step names or "Continue" over "Next".
- **Review check:** "OK", "Yes", "Submit", "Done" on consequential actions; title and primary label mismatch. Impact hint: major in confirmations, minor elsewhere.
- **Evidence:** NN/g: [Confirmation Dialogs](https://www.nngroup.com/articles/confirmation-dialog/) (2018, reviewed 2026) — outcome labels instead of Yes/No; [Wizards](https://www.nngroup.com/articles/wizards/) (2017) — name the step. Cross-check: [Atlassian Button](https://atlassian.design/components/button/usage) and [Modal](https://atlassian.design/components/modal-dialog/usage) — `agrees`; [Carbon Modal](https://carbondesignsystem.com/components/modal/usage/) — `agrees` (avoid "Done"/"OK"); [GOV.UK Check answers](https://design-system.service.gov.uk/patterns/check-answers/) — `agrees` (not generic "Submit").
- **Confidence:** `consensus`

### CMP-04 Implement every interactive state, with feedback within ~100–150 ms
- **Rule:** Buttons and controls render distinct enabled, hover, focus-visible, pressed, and (where async) loading states, and the pressed/loading feedback appears within about 100–150 ms of input.
- **Why:** Without immediate acknowledgement users click again, causing duplicate submissions; keyboard users need a visible focus indicator.
- **Build:** Focus = outline/stroke, not colour alone; pressed = subtle colour shift; loading = keep enabled styling, spinner left of label, block re-submission while pending; hover delay 150–200 ms for hover-triggered effects (NN/g). Guard against double submit on the server too (GOV.UK).
- **Review check:** `outline: none` without replacement; no pressed/loading state on async buttons; repeated clicks create duplicate records. Impact hint: major (no focus / double submit).
- **Evidence:** NN/g: [Button States: Communicate Interaction](https://www.nngroup.com/articles/button-states-communicate-interaction/) (2025) — 100–150 ms for focus and pressed feedback; 150–200 ms hover delay. Cross-check: [GOV.UK Button](https://design-system.service.gov.uk/components/button/) — `agrees` (double-click prevention, server-side duplicate protection, show loading); [web.dev INP](https://web.dev/articles/inp) (updated 2025) — `nuance: whole-interaction-to-next-paint target is ≤200 ms "good", >500 ms "poor"`.
- **Confidence:** `consensus`

### CMP-05 Do not disable a form's submit button to signal incomplete input
- **Rule:** Keep submit/primary buttons enabled and respond to activation with validation messages; disable a control only for a temporary state the user cannot fix from this screen, and then make it discoverable and explain why.
- **Why:** Disabled buttons give no feedback on what is missing, have low contrast, are skipped by keyboard focus, are often unnoticed when they re-enable, and make partially fixed forms look broken.
- **Build:** Enabled submit → on press, run validation (FRM-12/13). If disabling is unavoidable (in-flight request, awaiting a code), prefer `aria-disabled="true"` over `disabled` so it stays focusable and announced, keep the label readable, and show adjacent text explaining how to enable it. Never rely on a tooltip on a disabled button.
- **Review check:** `disabled` on submit bound to form validity; disabled button with no visible reason; tooltip on a disabled element. Impact hint: major.
- **Evidence:** NN/g: [Button States](https://www.nngroup.com/articles/button-states-communicate-interaction/) (2025) — defines a muted-but-readable disabled state with `aria-disabled` and advises testing; does not ban it. Cross-check: [GOV.UK Button](https://design-system.service.gov.uk/components/button/) — `nuance: avoid disabled buttons unless research shows they help`; [Adam Silver: The problem with disabled buttons](https://adamsilver.io/blog/the-problem-with-disabled-buttons-and-what-to-do-instead/) (2023) — `agrees` with rule, `conflicts` with treating disabled as a normal state; [Atlassian Button](https://atlassian.design/components/button/usage) — `agrees` (avoid disabling, especially in forms; no tooltips on disabled buttons); [Smashing: Hidden vs. Disabled](https://www.smashingmagazine.com/2024/05/hidden-vs-disabled-ux/) (2024) — `agrees` (keep enabled, explain on interaction; exceptions for confirmation codes and processing states); [Carbon Disabled states](https://carbondesignsystem.com/patterns/disabled-states/) — `nuance: accepts disabled for unmet prerequisites with an inline warning explaining how to re-enable`.
- **Confidence:** `contested` (see Conflicts)
- **Exceptions:** Request in progress (prevent duplicate submit); one-time-code entry; actions blocked by external state with an on-screen explanation.

### CMP-06 Choose hidden, disabled or read-only deliberately
- **Rule:** Hide a control the current user can never use (permissions); disable a control that will become available, with the reason visible; render relevant-but-uneditable values as read-only text, not disabled inputs.
- **Why:** Hidden features cannot be discovered; disabled ones without explanation frustrate; disabled inputs are often skipped by screen readers and look unreadable.
- **Build:** Permission-gated → remove. Temporarily unavailable → disabled + reason. Uneditable but needed → read-only styling (no interactive colour, no hover, no underline) that stays in the accessibility tree. Unavailable list options → grayed, not removed (keeps spatial layout); optionally a "hide unavailable" control. Avoid layout shift when toggling visibility.
- **Review check:** Disabled inputs used to display data; admin actions shown disabled to non-admins with no path to gain access; options disappearing from menus. Impact hint: minor–major.
- **Evidence:** NN/g: [Dropdowns](https://www.nngroup.com/articles/drop-down-menus/) (2017) — gray out unavailable options; may explain why after a hover of more than 1 s. Cross-check: [Smashing 2024](https://www.smashingmagazine.com/2024/05/hidden-vs-disabled-ux/) — `agrees` (decision question: will this user ever be able to use it?); [Carbon Disabled states](https://carbondesignsystem.com/patterns/disabled-states/) — `agrees` (default disabled / read-only / hidden variants).
- **Confidence:** `consensus`

### CMP-07 Make clickable elements look clickable and non-clickable ones not
- **Rule:** Every clickable element carries a conventional signifier (button shape, link colour/underline, icon plus text), and no static element borrows those signifiers.
- **Why:** Users judge clickability from shape, colour and position before acting; flat styling that removes cues causes missed actions and wasted clicks.
- **Build:** Buttons: rectangular, rounded corners, contrasting fill or border. Inline text links: distinct colour plus underline (navigation lists may omit underline). Pair icons with text unless the icon is a strong standard. Do not use blue/underlined text or button-like boxes for static labels.
- **Review check:** Ghost buttons indistinguishable from headings; icon-only actions without labels; coloured cards that look clickable but are not. Impact hint: major.
- **Evidence:** NN/g: [Beyond Blue Links](https://www.nngroup.com/articles/clickable-elements/) (2015). Cross-check: [Carbon Disabled states](https://carbondesignsystem.com/patterns/disabled-states/) — `agrees` (read-only must not use interactive colour, hover, or underline); [Atlassian Tooltip](https://atlassian.design/components/tooltip/usage) — `nuance: icon buttons need a tooltip as accessible text`.
- **Confidence:** `consensus`

### CMP-08 Use modal dialogs only for critical, user-initiated interruptions
- **Rule:** Open a modal only when the user must respond before continuing (destructive confirmation, missing input blocking their own action, urgent error); use inline content, a nonmodal panel, or a page otherwise.
- **Why:** Modals block the page, hide the context needed to decide, and add cognitive load; unsolicited modals erode trust.
- **Build:** Never on page load, for marketing/newsletter, during checkout, or for content requiring information the modal covers. Non-critical messages → inline/toast. Tasks users repeat often → on the main page. Long or multi-step content → full page or side panel, not a scrolling modal. Form errors → inline, not in a modal.
- **Review check:** Modal on first paint; modal containing a large table or horizontal scroll; modal opened from a modal; modal for success messages. Impact hint: major.
- **Evidence:** NN/g: [Modal & Nonmodal Dialogs](https://www.nngroup.com/articles/modal-nonmodal-dialog/) (2017). Cross-check: [Atlassian Modal dialog](https://atlassian.design/components/modal-dialog/usage) — `agrees`; [Carbon Modal](https://carbondesignsystem.com/components/modal/usage/) — `agrees`.
- **Confidence:** `consensus`

### CMP-09 Build modals with a title, standard exits and managed focus
- **Rule:** Every modal has a visible title, a close control, Esc to dismiss, focus moved inside on open, trapped while open, and returned to the trigger on close; only one modal at a time.
- **Why:** Users need an emergency exit and orientation; keyboard and screen-reader users get lost without focus management.
- **Build:** `role="dialog"` + `aria-modal` + `aria-labelledby` the title; X in the header (top right); Esc closes; Back on mobile behaves like Close (NN/g); initial focus on first input, else primary button (Carbon) or first focusable/text (Atlassian); only body scrolls, header/footer fixed; no horizontal scroll; Cancel discards, close/Esc does not submit. No nested dialogs.
- **Review check:** No Esc handler; focus stays on page behind; focus lost on close; modal without accessible name; dialogs stacking. Impact hint: critical (keyboard trap/no exit) / major.
- **Evidence:** NN/g: [User Control and Freedom](https://www.nngroup.com/articles/user-control-and-freedom/) (2020) — clearly marked exits, standard X placement, Back closes overlays. Cross-check: [Atlassian Modal dialog](https://atlassian.design/components/modal-dialog/usage) — `agrees` (title required, close button, Esc/blanket, focus return, one modal at a time); [Carbon Modal](https://carbondesignsystem.com/components/modal/usage/) — `agrees` (focus trap; overlay-click close only for passive modals).
- **Confidence:** `consensus`

### CMP-10 Confirm only consequential, irreversible actions — and make the confirmation specific
- **Rule:** Show a confirmation only for actions that are irreversible, costly, or destroy work, restate the object and consequence, use outcome-labelled buttons with no default on the destructive choice; for reversible actions offer undo instead (FBK-08).
- **Why:** Routine confirmations become habitual click-throughs and lose protective value; vague "Are you sure?" prompts protect nothing.
- **Build:** Title and primary button name the action ("Delete 3 projects"); body states what is lost; danger-styled primary; Cancel/Keep as secondary. For rare, highly destructive actions require a non-standard step (type the name/"DELETE"). Use task-analysis thresholds (e.g. confirm only unusually large payments). Offer a "don't ask again" for routine confirmations.
- **Review check:** Confirmation on reversible actions; generic "Are you sure?" text; Yes/No buttons; destructive button focused by default; irreversible delete with no confirmation. Impact hint: critical (irreversible with no guard) / major.
- **Evidence:** NN/g: [Confirmation Dialogs Can Prevent User Errors — If Not Overused](https://www.nngroup.com/articles/confirmation-dialog/) (2018, reviewed 2026). Cross-check: [Carbon Modal](https://carbondesignsystem.com/components/modal/usage/) — `agrees` (danger modal for destructive/irreversible; title and button name the action); [GOV.UK Button](https://design-system.service.gov.uk/components/button/) — `agrees` (warning button paired with a confirmation step, not colour alone).
- **Confidence:** `consensus`

### CMP-11 Keep tooltips supplementary, short, and keyboard-reachable
- **Rule:** Tooltips may only add non-essential information (icon names, definitions, shortcuts, truncated text), must open on hover and keyboard focus, and never contain interactive content or sit on disabled elements.
- **Why:** Tooltips are invisible until discovered, unavailable on touch, and vanish when the pointer moves; essential information in them is missed.
- **Build:** One- or two-word labels for icon buttons; full sentences for definitions; never repeat a visible label; Esc dismisses; do not cover related content; consistent coverage (all comparable icons or none). Need links/buttons or touch access → toggletip/popover opened on click/tap. Required instructions and password rules → visible helper text.
- **Review check:** Field requirements only in a tooltip; tooltip on a disabled button; hover-only `title` attribute as the sole label; interactive content inside a tooltip. Impact hint: major (essential info hidden) / minor.
- **Evidence:** NN/g: [Tooltip Guidelines](https://www.nngroup.com/articles/tooltip-guidelines/) (2019). Cross-check: [Carbon Tooltip](https://carbondesignsystem.com/components/tooltip/usage/) — `agrees` (tooltip vs toggletip); [Atlassian Tooltip](https://atlassian.design/components/tooltip/usage) — `agrees` (never on disabled elements; tooltip text never truncates).
- **Confidence:** `consensus`

### CMP-12 Use wizards for infrequent, novice tasks, with visible steps and a review step
- **Rule:** Split a task into a wizard only when users perform it rarely or lack domain knowledge; show all steps and the current one, allow going back without data loss, allow save-and-resume for long flows, and end with a check-answers step that returns to itself after edits.
- **Why:** Steps reduce load for novices, but force a fixed order and extra clicks on experts; step lists set expectations about length.
- **Build:** Step indicator with short labels and current-step highlight; total step count shown at the start; Back and Continue (named) buttons; preserve entered data on Back; check-answers page with "Change" links per answer whose accessible text names the item, returning directly to the summary; final button names the commitment. Offer a single-page or bulk alternative for frequent users.
- **Review check:** Wizard for a frequently repeated task; no step indicator; Back clears data; edit from summary forces replaying all later steps; final button "Next"/"Submit". Impact hint: major.
- **Evidence:** NN/g: [Wizards: Definition and Design Recommendations](https://www.nngroup.com/articles/wizards/) (2017). Cross-check: [GOV.UK Check answers](https://design-system.service.gov.uk/patterns/check-answers/) — `agrees`, adds summary pattern; [GOV.UK Question pages](https://design-system.service.gov.uk/patterns/question-pages/) — `nuance: label button "Continue" rather than "Next"`; [Carbon Modal](https://carbondesignsystem.com/components/modal/usage/) — `nuance: progress modals allowed, but not as a fix for excess content`.
- **Confidence:** `consensus`

### CMP-13 Make drag-and-drop discoverable, give continuous feedback, and provide a non-drag alternative
- **Rule:** Any drag-and-drop interaction shows a grab signifier, live drop-target feedback during the drag, and an equivalent keyboard/menu path (e.g. "Move to…").
- **Why:** Dragging is invisible until signified, error-prone on touch, and unusable for keyboard and many motor-impaired users without an alternative.
- **Build:** Grab handle and `cursor: grab` on the draggable part; lifted/ghost preview; dim original (Atlassian: 40% opacity); animate neighbours aside (~100 ms eased, NN/g); reorder when the dragged item's centre crosses a neighbour's edge; highlight only eligible drop zones, with slightly expanded hit areas; drop indicator line for relative placement. Keyboard: Tab to handle, Space to grab, arrows to move, or "Move" items in the row's action menu; announce position to screen readers. Touch: long-press delay to distinguish from scroll; ~1 cm clear space around draggables (NN/g). Persist optimistically and confirm with a brief highlight.
- **Review check:** Reorder possible only by mouse drag; no drop-zone highlight; drag handle not focusable. Impact hint: critical (no alternative for a required action) / major.
- **Evidence:** NN/g: [Drag–and–Drop: How to Design for Ease of Use](https://www.nngroup.com/articles/drag-drop/) (2020). Cross-check: [Atlassian Pragmatic drag and drop design guidelines](https://atlassian.design/components/pragmatic-drag-and-drop/design-guidelines) — `agrees` (handles, drop indicators, move actions in "more actions" menu); [NN/g Data tables](https://www.nngroup.com/articles/data-tables/) (2022) — `agrees` (offer a non-drag option for column reordering).
- **Confidence:** `consensus`

### FBK-01 Respect the 0.1 s / 1 s / 10 s response-time limits
- **Rule:** Acknowledge every input visibly within 0.1 s, show a busy indicator for anything over about 1 s, and give percent-done progress plus a way to cancel for anything over about 10 s.
- **Why:** Under 0.1 s feels instantaneous; up to 1 s keeps the user's flow of thought; around 10 s is the limit of attention on the task.
- **Build:** Optimistic UI or instant state change for direct manipulation; measure field INP (good ≤200 ms at p75, poor >500 ms per web.dev). Plan long operations at natural task breaks.
- **Review check:** Click with no visual change for >1 s; operations >10 s with no progress or cancel. Impact hint: major.
- **Evidence:** NN/g: [Response Times: The 3 Important Limits](https://www.nngroup.com/articles/response-times-3-important-limits/) (1993, updated 2014; older than 2015 core). Cross-check: [web.dev: Interaction to Next Paint](https://web.dev/articles/inp) (2022, updated 2025) — `nuance: modern responsiveness metric sets 200 ms as "good" for input-to-paint, between NN/g's 0.1 s and 1 s`; [NN/g Button States](https://www.nngroup.com/articles/button-states-communicate-interaction/) (2025) — `agrees` (100–150 ms pressed feedback).
- **Confidence:** `consensus`

### FBK-02 Pick the loading indicator by expected duration, and make it say something
- **Rule:** Show nothing extra under ~1 s; a looped indicator (spinner) with explanatory text for ~2–10 s; a determinate progress bar with step/count text, a time estimate, and a stop option for ≥10 s; never a static "Loading…" or a "do not click again" warning.
- **Why:** Indicators flashing for fast actions are distracting; spinners on long waits erode confidence; static text cannot distinguish working from frozen. NN/g cites a study in which users with a looped indicator waited about three times longer than users without one.
- **Build:** Spinner for a single module (card, widget) with text ("Loading comments…"); bar for uploads, downloads, conversions and batch jobs ("Updating address 3 of 50"); start the bar slow and speed up near the end, never stall at the last percent; overestimate times slightly. Indicate that the first click registered instead of warning against double clicks. Carbon: full-screen loader only when the whole app is busy; inline loading for a single action.
- **Review check:** Spinner on a 30-second export; static "Loading" text; spinner that flashes for <300 ms on every keystroke; no cancel on long jobs. Impact hint: major.
- **Evidence:** NN/g: [Progress Indicators Make a Slow System Less Insufferable](https://www.nngroup.com/articles/progress-indicators/) (2014, older than 2015); [Skeleton Screens 101](https://www.nngroup.com/articles/skeleton-screens/) (2023) — spinners for single modules, progress bars for process tasks, >10 s explicit estimate. Cross-check: [Carbon Loading pattern](https://carbondesignsystem.com/patterns/loading-pattern/) — `agrees` (loading vs progress indicators; consider a notification for multi-minute processes); [GOV.UK Button](https://design-system.service.gov.uk/components/button/) — `agrees` (show loading on slow connections before relying on double-click prevention).
- **Confidence:** `consensus`
- **Exceptions:** NN/g's 2014 article starts indicators at ~1 s while its conclusion and the 2023 article use 2 s for spinners; treat 1–2 s as a grey zone (show a subtle inline indicator, delay it ~1 s to avoid flashes).

### FBK-03 Use content-shaped skeletons for page and container loads only
- **Rule:** For full-page or container loads expected to take under ~10 s, show a skeleton that mirrors the real layout of the content (not just the frame), and do not use skeletons for action components, overlays, or quick loads.
- **Why:** Content-shaped placeholders set expectations about structure and read as progress; frame-only skeletons look broken; flashing skeletons on fast loads are jarring.
- **Build:** Skeleton blocks for text lines, images, table rows, cards; subtle, reduced-motion-aware shimmer; replace progressively as data arrives (load structure first). Not for buttons, inputs, checkboxes, toggles, toasts, menus, dropdown items, or the modal itself (Carbon). Over 10 s → progress bar. Skeletons do not replace performance work.
- **Review check:** Skeleton showing header/footer only; skeleton on a button; skeleton that persists after an error (should become an error state); layout jump when content replaces skeleton. Impact hint: minor–major.
- **Evidence:** NN/g: [Skeleton Screens 101](https://www.nngroup.com/articles/skeleton-screens/) (2023). Cross-check: [Carbon Loading pattern](https://carbondesignsystem.com/patterns/loading-pattern/) — `agrees`; [Carbon Data table](https://carbondesignsystem.com/components/data-table/usage/) — `nuance: skeletons, not spinners, for tables (NN/g would allow a spinner for a single module)`.
- **Confidence:** `consensus`

### FBK-04 Run long jobs in the background and report completion persistently
- **Rule:** For operations of more than a few minutes, let users keep working, show where the job's status lives, and announce completion with a notification that persists until dismissed and summarises results.
- **Why:** Users switch tasks during long waits and forget background work; a vanishing message means results go unseen.
- **Build:** Background task with status in a tray/list; completion message with start/end time, duration, counts (records created, errors, skipped) and links; "Continue where you left off" list after re-entry; let users annotate work items to recover context after interruptions.
- **Review check:** Blocking modal spinner for multi-minute jobs; completion only signalled by an auto-dismissing toast; no error/skipped counts in the result. Impact hint: major.
- **Evidence:** NN/g: [Designing for Long Waits and Interruptions](https://www.nngroup.com/articles/designing-for-waits-and-interruptions/) (2021). Cross-check: [Carbon Loading pattern](https://carbondesignsystem.com/patterns/loading-pattern/) — `agrees` (consider a notification for processes of several minutes); [Carbon Notification](https://carbondesignsystem.com/components/notification/usage/) — `agrees` (information in auto-dismissing toasts must be findable elsewhere).
- **Confidence:** `consensus`

### FBK-05 Match the feedback channel to scope and urgency, and never change state silently
- **Rule:** Use a contextual indicator for status of a specific element, a field validation for input problems, a passive notification for non-urgent system events, and an action-required (modal or persistent) notification only when the user must respond; every consequential state change is communicated.
- **Why:** Over-intrusive messages interrupt and train users to dismiss; under-intrusive ones are missed; silent changes break trust.
- **Build:** Indicators (badges, bold unread, status chips) next to the item; inline notifications near the affected content or at the top of the main area; modal only for severe/blocking errors; mark changed items (e.g. "Out of stock") instead of silently removing them; reflect selection and saved state immediately.
- **Review check:** Modal for a routine success; badge-only signal for a critical failure; item silently removed or changed after sync; global banner for a single-field issue. Impact hint: major.
- **Evidence:** NN/g: [Indicators, Validations, and Notifications](https://www.nngroup.com/articles/indicators-validations-notifications/) (2024); [Visibility of System Status](https://www.nngroup.com/articles/visibility-system-status/) (2018); [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023) — match severity to presentation. Cross-check: [Carbon Notification](https://carbondesignsystem.com/components/notification/usage/) — `agrees` (inline vs toast vs actionable vs callout; notifications are disruptive, use sparingly).
- **Confidence:** `consensus`

### FBK-06 Use toasts only for passive, non-critical confirmations
- **Rule:** Auto-dismissing toasts/snackbars may carry only non-critical status (e.g. "Saved", "Moved to trash — Undo"); errors, warnings, and anything requiring action must persist until dismissed or resolved, and any toast content or action must be reachable elsewhere.
- **Why:** Toasts appear away from the user's focus and disappear after a few seconds, so they are easily missed, especially by screen-magnifier and slow readers.
- **Build:** Max one action per toast (Carbon), short body (Carbon: ≤2 lines), announced via a polite live region; auto-dismiss only success/info (Carbon optional auto-dismiss at 5 s; Atlassian: never auto-dismiss critical warnings or errors); actionable toasts persist; pause timers on hover/focus; do not stack mixed dismissible and non-dismissible messages.
- **Review check:** Error shown as an auto-dismissing toast; form-field error in a toast; undo available only in a 4-second toast; toast not announced to screen readers. Impact hint: major.
- **Evidence:** NN/g: [Indicators, Validations, and Notifications](https://www.nngroup.com/articles/indicators-validations-notifications/) (2024) — toasts for passive notifications only, poor for errors; [User Control and Freedom](https://www.nngroup.com/articles/user-control-and-freedom/) (2020) — undo in vanishing snackbars is easy to miss. Cross-check: [Carbon Notification](https://carbondesignsystem.com/components/notification/usage/) — `agrees`; [Atlassian Flag](https://atlassian.design/components/flag/usage) — `agrees`; [Smashing 2022](https://www.smashingmagazine.com/2022/08/error-messages-ux-design/) — `agrees` (avoid toasts for errors; if used, persistent and announced). Material Design 3 snackbar page not fetched.
- **Confidence:** `consensus`

### FBK-07 Provide undo, cancel and exits for every reversible action
- **Rule:** Reversible actions (delete to trash, move, archive, bulk edits) execute immediately with a visible undo; every task can be cancelled at any point; Back/close never loses work without warning.
- **Why:** Undo lets users act without fear and recovers errors that confirmations miss; exits let users leave unintended states.
- **Build:** Undo control in the expected place (toast plus a persistent location such as history/trash, toolbar, Ctrl/Cmd+Z); multi-level undo where users act in quick succession; avoid calling undo "Reset"; Cancel on long processes, purchases, uploads; warn before Back/close discards unsaved input.
- **Review check:** Destructive bulk action with neither undo nor confirmation; undo only in a short-lived toast; browser Back loses form data silently. Impact hint: critical (unrecoverable data loss) / major.
- **Evidence:** NN/g: [User Control and Freedom](https://www.nngroup.com/articles/user-control-and-freedom/) (2020); [Confirmation Dialogs](https://www.nngroup.com/articles/confirmation-dialog/) (2018/2026) — prefer undo; [Bulk Actions: 3 Design Guidelines](https://www.nngroup.com/videos/bulk-actions-design-guidelines/) (2025 video) — feedback plus undo. Cross-check: [Carbon Notification](https://carbondesignsystem.com/components/notification/usage/) — `agrees` (auto-dismiss requires an alternative route to the action); [Carbon Modal](https://carbondesignsystem.com/components/modal/usage/) — `agrees` (Cancel closes and undoes applied changes).
- **Confidence:** `consensus`

### FBK-08 Design every empty state: explain, teach, and offer the next action
- **Rule:** No region renders blank; an empty region states why it is empty (no data yet, no results, cleared, error/permission) and offers the action that fills it, and "no data" is never shown while data is still loading.
- **Why:** A blank area is ambiguous (loading, broken, or empty) and reduces confidence; in-context guidance is learned better than upfront tutorials.
- **Build:** Title (short, positive), body (why empty + what to do + benefit), primary action button or link to the control (one primary per screen — use tertiary when several empty states coexist), optional docs link and decorative image. No-results: echo the query/filters and offer to clear them. Replace the empty table with the empty state rather than rendering empty headers (screen readers). Show loading state (FBK-02/03) until the query resolves.
- **Review check:** Empty `<tbody>` with headers only; "No records" flashing before data arrives; empty state with no action; error rendered as "No data". Impact hint: major.
- **Evidence:** NN/g: [Designing Empty States in Complex Applications](https://www.nngroup.com/articles/empty-state-interface-design/) (2021). Cross-check: [Carbon Empty states pattern](https://carbondesignsystem.com/patterns/empty-states-pattern/) — `agrees` (first use, user-cleared, no-results, error-management variants).
- **Confidence:** `consensus`

### FBK-09 Make system error states human, specific and recoverable
- **Rule:** When an operation or page fails, say in plain language what happened and what the user can do next (retry, alternative, contact), keep the user's work, and keep error codes secondary.
- **Why:** Dead-end errors strand users and destroy trust; codes and jargon are meaningless to most users.
- **Build:** Message near the failed component (inline for a widget, page-level for a route); retry action; preserved drafts/inputs; diagnostic code in small text or details; for permission/configuration errors explain who can fix it. For total outages, apologise briefly and offer something useful (status page, saved work). Errors and warnings always include a next step (Atlassian, Carbon).
- **Review check:** Raw stack trace or "Error 500" as the message; failure that resets the form; spinner that never resolves on network failure (needs a timeout and error state). Impact hint: critical (dead end/data loss) / major.
- **Evidence:** NN/g: [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023). Cross-check: [Carbon Empty states](https://carbondesignsystem.com/patterns/empty-states-pattern/) — `agrees` (error-management empty states give a clear path); [Atlassian Flag](https://atlassian.design/components/flag/usage) — `agrees` (next step, avoid dead ends); [GOV.UK Error message](https://design-system.service.gov.uk/components/error-message/) — `nuance: service problems and ineligibility go on a separate page, not in a field error`.
- **Confidence:** `consensus`

### DATA-01 Structure tables around find, compare, view/edit and act
- **Rule:** A data table's first column is a human-readable identifier, columns are ordered by user importance with related columns adjacent, and the table supports the four tasks: finding records, comparing values, viewing/editing a record, and acting on records.
- **Why:** Users scan the first column to locate rows; comparison requires values close together; table tooling exists to serve these tasks, not to mirror the database.
- **Build:** Name/title first (not auto-generated IDs); default column set = most important; allow hiding/reordering columns (with a non-drag option and a "N hidden" indicator); short column titles (Carbon: 1–2 words, wrap to two lines then truncate with tooltip); use a `<caption>` and `<th scope>` (GOV.UK). Never use tables for layout.
- **Review check:** UUID/ID as the first column; dozens of default columns; no caption/headers semantics; layout tables. Impact hint: major.
- **Evidence:** NN/g: [Data Tables: Four Major User Tasks](https://www.nngroup.com/articles/data-tables/) (2022). Cross-check: [Carbon Data table](https://carbondesignsystem.com/components/data-table/usage/) — `agrees`; [GOV.UK Table](https://design-system.service.gov.uk/components/table/) — `agrees` (comparison purpose, captions, scoped headers).
- **Confidence:** `consensus`

### DATA-02 Make rows scannable: sticky headers, row guides, aligned numbers, consistent density
- **Rule:** Freeze the header row (and identifier column) when the table scrolls, help the eye track rows (zebra striping, borders or hover), right-align numeric columns, and use one row height per table chosen from a small density scale.
- **Why:** Users lose column meaning and row position when scrolling or reading across wide rows; right-aligned numbers line up by magnitude for comparison.
- **Build:** `position: sticky` header and first column for oversized tables; zebra or row borders plus row hover; numeric cells and their headers right-aligned (GOV.UK `--numeric`), text left-aligned; tabular figures for numbers (typography sibling file); Carbon row heights 24/32/40/48/64 px with 40 px default — header, toolbar and pagination match the row size; never mix heights.
- **Review check:** Header scrolls out of view on long tables; centred or left-aligned money columns; inconsistent row heights. Impact hint: minor–major.
- **Evidence:** NN/g: [Data Tables](https://www.nngroup.com/articles/data-tables/) (2022) — sticky headers/first column, zebra, borders, hover. Cross-check: [GOV.UK Table](https://design-system.service.gov.uk/components/table/) — `agrees`, adds right-aligned numeric columns (NN/g article does not address alignment); [Carbon Data table](https://carbondesignsystem.com/components/data-table/usage/) — `agrees` (optional zebra; density scale).
- **Confidence:** `consensus` (numeric alignment rests on GOV.UK only; NN/g silent)

### DATA-03 Show sort and filter state explicitly
- **Rule:** Sortable columns expose their sort state (unsorted / ascending / descending) on the header, and active filters are always visible with a one-step way to clear them.
- **Why:** Hidden sort/filter state makes users misread datasets as complete or ordered differently than they are.
- **Build:** Header button with `aria-sort`; arrow icon persistent on the active sorted column (Carbon shows unsorted arrows on hover only); filter chips or a filter summary with "Clear all"; transparent filter syntax; filters fast and discoverable.
- **Review check:** Sorted table with no indicator; filters applied but not shown after navigation; no way to clear filters. Impact hint: major.
- **Evidence:** NN/g: [Data Tables](https://www.nngroup.com/articles/data-tables/) (2022) — easy filters with a clear active-filter indicator. Cross-check: [Carbon Data table](https://carbondesignsystem.com/components/data-table/usage/) — `agrees` (three sort states with icon).
- **Confidence:** `consensus`

### DATA-04 Expose row actions economically and support bulk actions with select-all, a contextual bar and undo
- **Rule:** Show one or two per-row actions inline and put more in a row overflow menu; for multi-record work provide row checkboxes, select-all, a contextual action bar showing what is selected, and feedback plus undo after the action.
- **Why:** Many inline icons crowd rows and slow recognition; acting one record at a time is tedious; bulk actions amplify mistakes, so recovery matters.
- **Build:** Inline icon buttons (with accessible names) for <3 actions, else overflow menu (Carbon); overflow visible by default — hover-only reveal is unusable on touch; checkbox column; select-all with clear scope (page vs all results); batch bar appears on first selection, shows selected count, offers Cancel/deselect; disable per-row actions during batch mode (Carbon); after completion, report results and offer undo (FBK-07).
- **Review check:** Five icon buttons per row; row actions visible only on hover on touch devices; select-all ambiguous about page vs dataset; bulk delete without undo or confirmation. Impact hint: major.
- **Evidence:** NN/g: [Data Tables](https://www.nngroup.com/articles/data-tables/) (2022) — inline actions for 1–2 actions; batch actions with checkboxes and Select All; [Bulk Actions: 3 Design Guidelines](https://www.nngroup.com/videos/bulk-actions-design-guidelines/) (2025 video) — select-all, contextual action bar, feedback and undo. Cross-check: [Carbon Data table](https://carbondesignsystem.com/components/data-table/usage/) — `agrees` (fewer than three actions inline, batch bar at top, up to five toolbar actions).
- **Confidence:** `consensus`

### DATA-05 Edit records in place or in a side panel, not in a blocking modal
- **Rule:** Allow inline editing only for narrow tables with a clearly distinct edit mode; for deeper record editing use a nonmodal side panel or dedicated page that keeps the table visible.
- **Why:** Users often need neighbouring records for reference while editing; modals and accordions hide or displace them.
- **Build:** Inline edit row styling and explicit save/cancel; side panel with the record and the table still scrollable; expandable rows only for supplementary details (Carbon), moving to side panel/page when cramped; no "expand all" by default.
- **Review check:** Large edit form in a modal over the table; accordion rows pushing context off-screen. Impact hint: minor–major.
- **Evidence:** NN/g: [Data Tables](https://www.nngroup.com/articles/data-tables/) (2022). Cross-check: [Carbon Data table](https://carbondesignsystem.com/components/data-table/usage/) — `agrees` (use a side panel or page when expansion is cramped); [Atlassian Modal dialog](https://atlassian.design/components/modal-dialog/usage) — `agrees` (avoid large tables and complex flows in modals).
- **Confidence:** `consensus`

### DATA-06 Choose chart types by the comparison users must make
- **Rule:** Encode quantities with position or length — line charts for change over time, bar charts for comparison and ranking, scatterplots for relationships — and avoid pie/donut, gauges, 3D, and colour-as-magnitude except in narrow cases.
- **Why:** People judge position and length accurately but misjudge angle and area; 3D distorts values; colours are not perceived as ordered.
- **Build:** Decide the message first; sort bars; horizontal bars for long labels; bar/area value axes start at zero (line and scatter may be cropped, with the break made obvious); pie only with ≤5 categories, a meaningful whole, and one dominant share (UK Analysis Function); bullet charts over radial gauges; no 3D/shadows/textures; label directly instead of legends; give each number a comparison (prior period, target). Show uncertainty where known.
- **Review check:** Pie with many similar slices; truncated bar axis; 3D chart; colour gradient as the only magnitude cue; legend-only identification of series. Impact hint: major (misleading encoding) / minor.
- **Evidence:** NN/g: [Dashboards: Making Charts and Graphs Easier to Understand](https://www.nngroup.com/articles/dashboards-preattentive/) (2017); [Choosing Chart Types: Consider Context](https://www.nngroup.com/articles/choosing-chart-types/) (2022). Cross-check: [UK Government Analysis Function: Data visualisation: charts](https://analysisfunction.civilservice.gov.uk/policy-store/data-visualisation-charts/) (2022) — `agrees`, `nuance: allows pie for ≤5 categories with one dominant`; [Carbon Axes and labels](https://carbondesignsystem.com/data-visualization/axes-and-labels/) — `agrees` (zero baseline for bars; cropping acceptable for lines).
- **Confidence:** `consensus`

### DATA-07 Design dashboards for at-a-glance reading on one screen, without colour-only meaning
- **Rule:** A dashboard answers its primary questions on a single screen with minimal interaction, distinguishes operational (act now) from analytical (explore) purpose, and never conveys meaning by colour alone.
- **Why:** Dashboards are scanned, not studied; up to ~4.5% of people (about 8% of men) have colour-vision deficiency (NN/g).
- **Build:** Prioritise a few KPIs with comparison context; operational dashboards surface exceptions prominently; analytical ones link to drill-downs; pair colour with shape, labels, or position; meet contrast requirements; light gridlines (UK Analysis Function: about ten at most); load progressively (structure first, Carbon) with per-card loading/empty/error states (FBK-02, FBK-08).
- **Review check:** Status shown only by red/green dots; dashboard requiring scrolling or tab-switching to see primary KPIs; numbers without comparison. Impact hint: major.
- **Evidence:** NN/g: [Dashboards](https://www.nngroup.com/articles/dashboards-preattentive/) (2017). Cross-check: [UK Government Analysis Function](https://analysisfunction.civilservice.gov.uk/policy-store/data-visualisation-charts/) (2022) — `agrees` (never rely on colour alone, direct labels); [Carbon Loading pattern](https://carbondesignsystem.com/patterns/loading-pattern/) — `agrees` (progressive loading for multi-source dashboards).
- **Confidence:** `consensus`

## Conflicts and nuances
- **Disabled submit buttons (CMP-05).** GOV.UK, Adam Silver (2023), Atlassian and Smashing (2024) all advise keeping buttons enabled and explaining requirements on press; GOV.UK allows disabling only if research shows benefit. NN/g's 2025 Button States article treats disabled as a normal state, specifying muted-but-readable styling and `aria-disabled` while recommending testing, and Carbon accepts disabled controls for unmet prerequisites if an inline message explains how to re-enable. Resolution used here: enabled by default for form submission; disable only for in-flight/temporary states, with visible reason and `aria-disabled`.
- **Inline validation timing (FRM-12).** NN/g (2019/2024), Baymard (2024), Smashing (2022) and Ontario favour on-blur validation, never on keystroke, with instant clearing once fixed ("reward early, punish late"). GOV.UK and Adam Silver default to submit-only validation; GOV.UK allows live validation only with research support, and Smashing's 2022 error-message article also defaults to submit. All agree: never validate while typing a fresh field, empty fields only on submit, server-side validation always. Context flip: long single-page consumer checkouts (Baymard's domain) favour blur validation; one-question-per-page government transactions make submit-only cheap.
- **Positive validation (FRM-16).** Baymard recommends checkmarks for all fields; NN/g limits them to complex inputs.
- **Required vs optional markers (FRM-06).** NN/g: asterisk on every required field, optional marking a bonus. Baymard: mark both. GOV.UK and Adam Silver: mark only optional with "(optional)", no asterisks. These follow from form shape — GOV.UK forms have few fields per page and few optional ones.
- **Radio defaults (FRM-08).** NN/g (2004) says always pre-select one radio; GOV.UK says never pre-select answers to questions (users miss them, and it biases answers) but allows defaults for settings.
- **Error message position.** NN/g says "next to the field"; GOV.UK puts it after label/hint, above the input; Smashing puts it above the input so the mobile keyboard and autofill do not cover it. Below-the-input placement is the most common in the wild but is not recommended by the sources read.
- **Spinner start threshold.** NN/g 2014 says indicators from ~1 s; its own conclusion and the 2023 skeleton article say spinners from 2 s. web.dev INP considers 200 ms "good" for any interaction to paint, so the 0.1 s "instant" limit is stricter than modern field metrics.
- **Skeleton vs spinner for components.** NN/g reserves skeletons for full-page loads and spinners for single modules; Carbon prescribes skeletons for data tables and other containers.
- **Toast duration.** Carbon toasts persist by default with optional 5 s auto-dismiss; Atlassian lets success flags expire but never auto-dismisses critical warnings or errors; NN/g gives no duration, only that toasts vanish in seconds and are easily missed. Material Design 3 timing could not be verified (page did not render).
- **Button alignment.** GOV.UK left-aligns the primary action in page forms; Atlassian left-aligns for full-page forms but right-aligns in modals and focused tasks; Carbon modals put primary on the right. Consistency within a product matters more than the side chosen.
- **Wizard button labels.** NN/g prefers naming the next step; GOV.UK prescribes "Continue" (not "Next").
- **Date pickers.** NN/g endorses calendar pickers for dates within ~1 year; GOV.UK's documented component covers only memorable dates and does not ship a picker.
- **Pie charts.** NN/g recommends against pie/donut for most comparisons; the UK Analysis Function allows them for ≤5 categories with one dominant share — consistent with NN/g's "overwhelming share" exception.
- **Enterprise vs consumer.** Dense tables (24–32 px rows), drag reordering of columns, and wizards-as-optional apply to expert enterprise users; consumer and public-sector forms favour one question per page and fewer controls.

## Outdated or superseded advice
- **Always pre-select a radio button** — NN/g [Checkboxes vs. Radio Buttons](https://www.nngroup.com/articles/checkboxes-vs-radio-buttons/) (2004) vs GOV.UK [Radios](https://design-system.service.gov.uk/components/radios/) (current): do not pre-select answers to questions.
- **Disabled state as an unremarkable default** — older design-system practice (and NN/g's neutral 2025 description) is superseded for form submission by GOV.UK, Atlassian, Adam Silver (2023) and Smashing (2024): keep submit enabled and explain.
- **Floating labels as the mobile fix for inline labels** — Baymard (2013) called them promising but untested; NN/g (2014) a partial fix; Adam Silver (2019) and GOV.UK now advise against them in favour of static labels.
- **Native HTML5 `required` validation** — GOV.UK [Validation](https://design-system.service.gov.uk/patterns/validation/) now advises `novalidate` and server-side messages because browser bubbles are inconsistent and inaccessible.
- **Inline validation on every keystroke** (common since early 2010s) — replaced by on-blur / reward-early-punish-late (Baymard 2024, Smashing 2022, Ontario).
- **Response-time limits in seconds only** — NN/g (1993/2014) still holds conceptually; web.dev [INP](https://web.dev/articles/inp) (2022–2025) adds a field-measured 200/500 ms threshold for input-to-paint.
- **Hover-only tooltips for help text** — NN/g (2019), Carbon and Atlassian now require keyboard focus triggers, and toggletips/popovers for touch and interactive content.

## Review checklist (condensed)
1. Does every field and control group have a visible, persistent label outside the field? (FRM-02, FRM-03)
2. Are format rules and examples in visible hint text, not placeholders or tooltips? (FRM-03, FRM-11, CMP-11)
3. Is the form a single column with spacing that groups related fields? (FRM-04)
4. Are field widths and `autocomplete`/`inputmode` attributes matched to the expected data? (FRM-05)
5. Is each field's optional/required status marked at the field? (FRM-06)
6. Are 2–3 options shown as radios, familiar data typed, and selects avoided where possible? (FRM-07)
7. Are no answers to questions pre-selected and no consent boxes pre-checked? (FRM-08)
8. Do toggles apply immediately with no Save button? (FRM-09)
9. Are birth/document dates typed fields that accept month names and separators? (FRM-10)
10. Do errors appear only after the field is left or the form is submitted, and clear as soon as fixed? (FRM-12)
11. Is each error next to its field, with a linked, focused summary after submit, and all input preserved? (FRM-13)
12. Does each message say what is wrong and how to fix it, without "invalid", blame, or humour? (FRM-14)
13. Are errors signalled by text plus icon/border, with `aria-invalid` and `aria-describedby`? (FRM-15)
14. Are actions buttons and navigation links, with no clickable divs? (CMP-01)
15. Is there at most one primary button per area, and no Reset/Clear button? (CMP-02)
16. Do button labels name the specific outcome? (CMP-03)
17. Do controls show focus, pressed and loading states, and are duplicate submissions prevented? (CMP-04)
18. Is the submit button enabled, with any disabled control explaining why? (CMP-05, CMP-06)
19. Are modals used only for blocking, user-initiated decisions, with title, X, Esc, focus trap and return? (CMP-08, CMP-09)
20. Do irreversible actions get a specific confirmation, and reversible ones an undo instead? (CMP-10, FBK-07)
21. Does every drag-and-drop interaction have a keyboard or menu alternative? (CMP-13)
22. Is there visible feedback within 0.1 s, an indicator after ~1–2 s, and progress plus cancel after 10 s? (FBK-01, FBK-02)
23. Are skeletons content-shaped and limited to page/container loads? (FBK-03)
24. Are errors and action-required messages persistent rather than auto-dismissing toasts? (FBK-05, FBK-06)
25. Does every empty region explain why it is empty and offer the next action, without flashing "no data" during loading? (FBK-08)
26. Do system errors give a plain-language cause, a recovery action, and keep the user's work? (FBK-09)
27. Does the table lead with a readable identifier, sticky header, right-aligned numbers, and visible sort/filter state? (DATA-01, DATA-02, DATA-03)
28. Are bulk actions supported with select-all, a selection-count bar, and undo? (DATA-04)
29. Do charts use position/length encodings, zero-based bars, and direct labels, with no meaning by colour alone? (DATA-06, DATA-07)

## Sources
1. NN/g — Website Forms Usability: Top 10 Recommendations — https://www.nngroup.com/articles/web-form-design/ (2016)
2. NN/g — Placeholders in Form Fields Are Harmful — https://www.nngroup.com/articles/form-design-placeholders/ (2014)
3. NN/g — Marking Required Fields in Forms — https://www.nngroup.com/articles/required-fields/ (2019)
4. NN/g — 10 Design Guidelines for Reporting Errors in Forms — https://www.nngroup.com/articles/errors-forms-design-guidelines/ (2019, reviewed 2024)
5. NN/g — Error-Message Guidelines — https://www.nngroup.com/articles/error-message-guidelines/ (2023)
6. NN/g — An Error Messages Scoring Rubric — https://www.nngroup.com/articles/error-messages-scoring-rubric/ (2023)
7. NN/g — Modal & Nonmodal Dialogs: When (& When Not) to Use Them — https://www.nngroup.com/articles/modal-nonmodal-dialog/ (2017)
8. NN/g — Confirmation Dialogs Can Prevent User Errors — If Not Overused — https://www.nngroup.com/articles/confirmation-dialog/ (2018, reviewed 2026)
9. NN/g — Indicators, Validations, and Notifications — https://www.nngroup.com/articles/indicators-validations-notifications/ (2024)
10. NN/g — Tooltip Guidelines — https://www.nngroup.com/articles/tooltip-guidelines/ (2019)
11. NN/g — Toggle-Switch Guidelines — https://www.nngroup.com/articles/toggle-switch-guidelines/ (2018)
12. NN/g — Checkboxes vs. Radio Buttons — https://www.nngroup.com/articles/checkboxes-vs-radio-buttons/ (2004)
13. NN/g — Dropdowns: Design Guidelines — https://www.nngroup.com/articles/drop-down-menus/ (2017)
14. NN/g — Date-Input Form Fields: UX Design Guidelines — https://www.nngroup.com/articles/date-input/ (2017)
15. NN/g — Wizards: Definition and Design Recommendations — https://www.nngroup.com/articles/wizards/ (2017)
16. NN/g — Response Times: The 3 Important Limits — https://www.nngroup.com/articles/response-times-3-important-limits/ (1993, updated 2014)
17. NN/g — Progress Indicators Make a Slow System Less Insufferable — https://www.nngroup.com/articles/progress-indicators/ (2014)
18. NN/g — Skeleton Screens 101 — https://www.nngroup.com/articles/skeleton-screens/ (2023)
19. NN/g — Designing Empty States in Complex Applications: 3 Guidelines — https://www.nngroup.com/articles/empty-state-interface-design/ (2021)
20. NN/g — Data Tables: Four Major User Tasks — https://www.nngroup.com/articles/data-tables/ (2022)
21. NN/g — Dashboards: Making Charts and Graphs Easier to Understand — https://www.nngroup.com/articles/dashboards-preattentive/ (2017)
22. NN/g — Choosing Chart Types: Consider Context — https://www.nngroup.com/articles/choosing-chart-types/ (2022)
23. NN/g — Drag–and–Drop: How to Design for Ease of Use — https://www.nngroup.com/articles/drag-drop/ (2020)
24. NN/g — Visibility of System Status (Usability Heuristic #1) — https://www.nngroup.com/articles/visibility-system-status/ (2018)
25. NN/g — Button States: Communicate Interaction — https://www.nngroup.com/articles/button-states-communicate-interaction/ (2025)
26. NN/g — Form Design Quick Fix: Group Form Elements Effectively Using White Space — https://www.nngroup.com/articles/form-design-white-space/ (2013)
27. NN/g — Beyond Blue Links: Making Clickable Elements Recognizable — https://www.nngroup.com/articles/clickable-elements/ (2015)
28. NN/g — Buttons vs. Links (video page) — https://www.nngroup.com/videos/buttons-vs-links/ (2025)
29. NN/g — Bulk Actions: 3 Design Guidelines (video page) — https://www.nngroup.com/videos/bulk-actions-design-guidelines/ (2025)
30. NN/g — User Control and Freedom (Usability Heuristic #3) — https://www.nngroup.com/articles/user-control-and-freedom/ (2020)
31. NN/g — Designing for Long Waits and Interruptions — https://www.nngroup.com/articles/designing-for-waits-and-interruptions/ (2021)
32. GOV.UK Design System — Button — https://design-system.service.gov.uk/components/button/ (current, accessed 2026)
33. GOV.UK Design System — Validation pattern — https://design-system.service.gov.uk/patterns/validation/ (current)
34. GOV.UK Design System — Error message — https://design-system.service.gov.uk/components/error-message/ (current)
35. GOV.UK Design System — Error summary — https://design-system.service.gov.uk/components/error-summary/ (current)
36. GOV.UK Design System — Text input — https://design-system.service.gov.uk/components/text-input/ (current)
37. GOV.UK Design System — Date input — https://design-system.service.gov.uk/components/date-input/ (current)
38. GOV.UK Design System — Question pages — https://design-system.service.gov.uk/patterns/question-pages/ (current)
39. GOV.UK Design System — Select — https://design-system.service.gov.uk/components/select/ (current)
40. GOV.UK Design System — Radios — https://design-system.service.gov.uk/components/radios/ (current)
41. GOV.UK Design System — Table — https://design-system.service.gov.uk/components/table/ (current)
42. GOV.UK Design System — Check answers — https://design-system.service.gov.uk/patterns/check-answers/ (current)
43. Adam Silver — The problem with disabled buttons and what to do instead — https://adamsilver.io/blog/the-problem-with-disabled-buttons-and-what-to-do-instead/ (2023)
44. Adam Silver — Form design: from zero to hero all in one blog post — https://adamsilver.io/blog/form-design-from-zero-to-hero-all-in-one-blog-post/ (2019)
45. Baymard Institute — Usability Testing of Inline Form Validation — https://baymard.com/blog/inline-form-validation (2024)
46. Baymard Institute — E-Commerce Checkouts Need to Mark Both Required and Optional Fields — https://baymard.com/blog/required-optional-form-fields (2018)
47. Baymard Institute — Mobile Form Usability: Never Use Inline Labels — https://baymard.com/blog/mobile-forms-avoid-inline-labels (2013)
48. Smashing Magazine (Vitaly Friedman) — Hidden vs. Disabled In UX — https://www.smashingmagazine.com/2024/05/hidden-vs-disabled-ux/ (2024)
49. Smashing Magazine (Vitaly Friedman) — A Complete Guide To Live Validation UX — https://www.smashingmagazine.com/2022/09/inline-validation-web-forms-ux/ (2022)
50. Smashing Magazine (Vitaly Friedman) — Designing Better Error Messages UX — https://www.smashingmagazine.com/2022/08/error-messages-ux-design/ (2022)
51. IBM Carbon — Data table usage — https://carbondesignsystem.com/components/data-table/usage/ (current)
52. IBM Carbon — Notification usage — https://carbondesignsystem.com/components/notification/usage/ (current)
53. IBM Carbon — Loading pattern — https://carbondesignsystem.com/patterns/loading-pattern/ (current)
54. IBM Carbon — Empty states pattern — https://carbondesignsystem.com/patterns/empty-states-pattern/ (current)
55. IBM Carbon — Disabled states pattern — https://carbondesignsystem.com/patterns/disabled-states/ (current)
56. IBM Carbon — Toggle usage — https://carbondesignsystem.com/components/toggle/usage/ (current)
57. IBM Carbon — Tooltip usage — https://carbondesignsystem.com/components/tooltip/usage/ (current)
58. IBM Carbon — Modal usage — https://carbondesignsystem.com/components/modal/usage/ (current)
59. IBM Carbon — Data visualization: axes and labels — https://carbondesignsystem.com/data-visualization/axes-and-labels/ (current)
60. IBM Carbon — Data visualization: chart types — https://carbondesignsystem.com/data-visualization/chart-types/ (current; opened, no usable guidance, not cited)
61. Atlassian Design System — Button usage — https://atlassian.design/components/button/usage (current)
62. Atlassian Design System — Modal dialog usage — https://atlassian.design/components/modal-dialog/usage (current)
63. Atlassian Design System — Flag usage — https://atlassian.design/components/flag/usage (current)
64. Atlassian Design System — Tooltip usage — https://atlassian.design/components/tooltip/usage (current)
65. Atlassian Design System — Pragmatic drag and drop: design guidelines — https://atlassian.design/components/pragmatic-drag-and-drop/design-guidelines (current)
66. Ontario Design System — Live validation — https://designsystem.ontario.ca/components/detail/live-validation.html (current)
67. UK Government Analysis Function — Data visualisation: charts — https://analysisfunction.civilservice.gov.uk/policy-store/data-visualisation-charts/ (2022)
68. web.dev — Interaction to Next Paint (INP) — https://web.dev/articles/inp (2022, updated 2025)
69. Material Design 3 — Snackbar guidelines — https://m3.material.io/components/snackbar/guidelines — not fetched (page rendered empty)
70. Material Design 2 — Snackbars — https://m2.material.io/components/snackbars — not fetched (page rendered empty)
71. Adam Silver — Inline validation is problematic — https://adamsilver.io/blog/inline-validation-is-problematic/ — not fetched (HTTP 404)
