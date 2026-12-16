# Foundations: Usability Principles and Cognitive Laws — UX Research Reference
Version: 0.1.0

Scope: The general principles that every other reference file builds on: NN/g's 10 usability
heuristics (2024 revision of the list, plus per-heuristic articles from 2018–2023), the
definition of usability, mental models and Jakob's Law, cognitive load and working memory,
recognition vs. recall, progressive disclosure, consistency, user control and undo, error
prevention (slips vs. mistakes), defaults, response-time feedback, Fitts's Law, Hick's Law and
choice overload, Gestalt grouping (proximity, similarity, common region), signifiers, the
aesthetic-usability effect, the peak-end rule, and satisficing. It also records where popular
"laws" are overstated. Component-level detail belongs in sibling files, which this file only
points toward: forms and validation copy, navigation and menus, mobile/touch layout, visual
hierarchy and typography, accessibility (WCAG), loading states, onboarding, and research
methods.

Corpus: 40 NN/g pages read (36 articles, 3 videos, 1 topic index).
Cross-checks: Laws of UX (lawsofux.com, 16 pages); Shneiderman's Eight Golden Rules (UMD);
Tognazzini's First Principles of Interaction Design (asktog.com, 2014); Norman's "Signifiers,
not affordances" (jnd.org, 2008); ISO 9241-110:2020 (via the Wikipedia summary; iso.org
refused the fetch); Interaction Design Foundation on Hick's Law; Wikipedia on Hick's Law;
Stéphanie Walter on Miller's 7±2 (2026); Kellogg Insight on choice-overload moderators (2017);
Scheibehenne et al. choice-overload meta-analysis abstract (2010, RePEc); Jakob Nielsen's
own posts on Jakob's Law (2023) and satisficing (UX Tigers).
Researched: 2026-12

## Guidelines

### FND-01 Show the current system state on every screen
- **Rule:** Each screen must show the user's current location, the state of every stateful object they act on (selected, on/off, saved, synced, in stock), and any system change that affects them.
- **Why:** People can only plan their next action from a state they can perceive and interpret correctly (Norman's gulf of evaluation). When state is hidden, users lose control and stop trusting the system.
- **Build:** Highlight the current nav item, selected options, and the active filter or tab. Show "unsaved changes", "offline", and "syncing" states. When the system changes something the user owns (an item goes out of stock, a session is about to expire), tell them in place; never change it silently. Where it helps the decision, show backstage facts such as low stock or the remaining amount to qualify for free shipping.
- **Review check:** Look for toggles or segmented controls with no visible selected state, nav with no current-page marker, list items that vanish or change without a message, and missing unsaved/offline indicators. Impact hint: major (critical if a hidden state leads to data loss or a wrong purchase).
- **Evidence:** NN/g: [Visibility of System Status](https://www.nngroup.com/articles/visibility-system-status/) (2018): status lets users act toward goals and builds trust; silently removing wish-list items erodes it. NN/g: [The Two UX Gulfs](https://www.nngroup.com/articles/two-ux-gulfs-evaluation-execution/) (2018): a status indicator must be both perceivable and interpretable. Cross-check: [Tognazzini, First Principles](https://asktog.com/atc/principles-of-interaction-design/) (Autonomy: status must be current, glanceable and accurate) — `agrees`; [ISO 9241-110:2020 via Wikipedia](https://en.wikipedia.org/wiki/ISO_9241) (self-descriptiveness principle) — `agrees`.
- **Confidence:** `consensus`
- **Exceptions:** Backend details that do not affect the user's decisions should stay hidden.

### FND-02 Match feedback to response time
- **Rule:** Results under 0.1 s need no indicator; 0.1–1 s waits need a lightweight busy cue; 2–10 s waits need a looped indicator with a text label; waits of about 10 s or more need a percent-done or step-count indicator plus a way to cancel.
- **Why:** About 0.1 s feels instantaneous, about 1 s keeps the user's flow of thought, and about 10 s is the limit of attention. Past that, users cannot tell a slow system from a hung one.
- **Build:** For 2–10 s, use a spinner with a label ("Loading comments…"). For ≥10 s, or when time estimates vary widely, use a determinate bar or "Updating 3 of 50" text, and add a Cancel/Stop control. When total work is unknown, list items as they complete instead of showing a bare spinner. Do not show a spinner for sub-second actions (it flickers). Do not use static "Loading…" text alone.
- **Review check:** Async actions with no pending state; indeterminate spinners on long jobs (uploads, exports, batch operations); long jobs with no cancel; spinners that flash on fast operations; plain "Loading…" text with no motion. Impact hint: major.
- **Evidence:** NN/g: [Response Times: The 3 Important Limits](https://www.nngroup.com/articles/response-times-3-important-limits/) (1993, web section updated 2014; older than 2015): source of the 0.1 s / 1 s / 10 s limits. NN/g: [Progress Indicators](https://www.nngroup.com/articles/progress-indicators/) (2014; older than 2015): spinner for 2–10 s, percent-done for ≥10 s, no static indicators. Cross-check: [Laws of UX — Doherty Threshold](https://lawsofux.com/doherty-threshold/) — `nuance: sets feedback within 400 ms (Doherty & Thadani, IBM, 1982); stricter than NN/g's 1 s flow limit`; [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) — `nuance: acknowledge clicks within about 50 ms`; [Shneiderman, Eight Golden Rules](https://www.cs.umd.edu/users/ben/goldenrules.html) (informative feedback) — `agrees`.
- **Confidence:** `consensus` on the tiers; `contested` on the exact first-acknowledgement threshold (50 ms, 100 ms or 400 ms; see Conflicts).
- **Exceptions:** Long waits are tolerable at natural task breaks, such as a background job the user has left.

### FND-03 Acknowledge every user action, and guard against repeat submits
- **Rule:** Every click, tap or key command must produce a visible response, scaled to the action's weight, and controls that start an operation must ignore or block repeat activation while it runs.
- **Why:** Without acknowledgement, users assume the input was lost and repeat it, which creates duplicate orders, double posts and toggles that flip back.
- **Build:** Give a pressed or active state instantly. While submitting, disable the button or swap its label to "Saving…". Mark the chosen item with a checkmark. Give routine, frequent actions modest feedback (inline state change) and rare, major actions substantial feedback (a confirmation page or summary). Do not show "don't click again" warnings; show that the first click registered.
- **Review check:** Submit handlers with no pending or disabled state; no `:active` or pressed styles; payment or create endpoints a double click can call twice; "Do not click twice" copy. Impact hint: major (critical for duplicate payments).
- **Evidence:** NN/g: [Visibility of System Status](https://www.nngroup.com/articles/visibility-system-status/) (2018): feedback stops repeated tapping. NN/g: [Progress Indicators](https://www.nngroup.com/articles/progress-indicators/) (2014): replace don't-click-again warnings with acceptance feedback. Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (feedback proportional to frequency and importance) — `agrees`; [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (block repeated clicks on the same control) — `agrees`.
- **Confidence:** `consensus`

### FND-04 Use the users' words, concepts and order
- **Rule:** Labels, messages and information order must use terms and sequences that target users already know, with no internal, system or brand jargon and no unexpanded acronyms.
- **Why:** Users interpret words through their own experience. Designers' understanding of a term rarely matches users', and an unknown term forces a guess.
- **Build:** Use the domain vocabulary that users themselves use (check support tickets and research notes). Spell an acronym out on first use. Order steps and fields in the real-world sequence of the task. Place each message at the step where it matters. Use natural mappings: increase above or right of decrease, and controls that resemble familiar objects only when they also behave like them.
- **Review check:** Field names, enum values, error codes or DB terms in UI strings; acronyms with no expansion; instructions that appear before or after the step they belong to; +/− controls with inverted mapping. Impact hint: major.
- **Evidence:** NN/g: [Match Between the System and the Real World](https://www.nngroup.com/articles/match-system-real-world/) (2018): speak the users' language, use natural mappings and logical order (e.g., headphone volume plus on top). Cross-check: [ISO 9241-110:2020 via Wikipedia](https://en.wikipedia.org/wiki/ISO_9241) (conformity with user expectations; suitability for the user's tasks) — `agrees`; [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (consistent terminology) — `agrees`.
- **Confidence:** `consensus`

### FND-05 Follow established platform and web conventions (Jakob's Law)
- **Rule:** Use the established pattern for any common function (logo top-left linking home, search field at the top, cart icon, native scrolling, standard keyboard shortcuts, standard Back behavior), and depart from it only when the new design is substantially better for the task.
- **Why:** Users spend most of their time in other products and transfer those mental models. A convention break costs relearning, and a single misconception can distort a whole session.
- **Build:** Reuse platform controls and design-system components. Keep the logo left-aligned and linked home. Never scrolljack. Do not override Ctrl/Cmd+S, +Z or +F. For new interaction styles with no settled standard (voice, AI chat), copy the convergent pattern once one emerges.
- **Review check:** Custom scroll handlers that hijack wheel or touch scrolling; a centered or unlinked logo; non-standard search placement; re-bound OS shortcuts; custom widgets that replace native select, date or checkbox controls without matching their behavior. Impact hint: major.
- **Evidence:** NN/g: [Mental Models](https://www.nngroup.com/articles/mental-models/) (2024): favor conventional patterns; innovate only when clearly superior; mental-model inertia. NN/g: [Consistency and Standards](https://www.nngroup.com/articles/consistency-and-standards/) (2021): external consistency; break conventions only when it clearly improves efficiency. NN/g: [UI Copy](https://www.nngroup.com/articles/ui-copy/) (2019): don't override standard shortcuts. Cross-check: [Laws of UX — Jakob's Law](https://lawsofux.com/jakobs-law/) — `agrees`; [Nielsen, Jakob's Law (2023)](https://jakobnielsenphd.substack.com/p/jakobs-law) — `agrees` (same author as NN/g's founding; reports that 24% of users failed to reach the homepage in one click with a centered logo vs. 4% with a left logo).
- **Confidence:** `consensus`
- **Exceptions:** A genuinely new need with no convention, or a convention shaped only by obsolete technology limits, when testing shows the replacement is learnable.

### FND-06 Keep words, actions and visual roles internally consistent
- **Rule:** The same thing must have the same name, look, position and behavior everywhere in the product, and things that behave differently must look different.
- **Why:** Users generalize from one instance to all of them. Inconsistency makes them wonder whether different words or styles mean different things, which adds cognitive load.
- **Build:** Use one term per concept, one primary-button style, the same button order in every dialog, and the same date and phone input patterns. Drive all of these from design tokens and shared components. Give destructive or mode-changing controls a deliberately distinct look.
- **Review check:** Synonyms for one action ("Remove", "Delete", "Discard" for the same operation); primary and secondary button order flipping between dialogs; one-off component forks; a single style used for two behaviors (link-styled text that is not clickable). Impact hint: minor (major when it causes wrong actions).
- **Evidence:** NN/g: [Consistency and Standards](https://www.nngroup.com/articles/consistency-and-standards/) (2021): layers of consistency (visual, layout, data entry, tone); design systems as the single source of truth; yearly consistency reviews. Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (rule 1, strive for consistency) — `agrees`; [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) — `nuance: consistency matters most for behavior and interpretation, least for top-level look; induce inconsistency for things that act differently`.
- **Confidence:** `consensus`

### FND-07 Manage change to familiar interfaces deliberately
- **Rule:** When a redesign changes an established workflow, provide a transition path: a preview, an opt-in period with a way back, or in-context explanation of what moved.
- **Why:** Mental models are sticky (change aversion). Even a better design is slower at first, and an abrupt switch penalizes the users who were most proficient.
- **Build:** Offer "try the new version" with a revert option for a limited time. Show contextual pointers at moved controls. Keep old URLs and shortcuts working. Aim for continuity of behavior across releases.
- **Review check:** Release notes that move or rename core controls with no migration cue, removed shortcuts, broken deep links. Impact hint: minor (major for expert and enterprise tools).
- **Evidence:** NN/g: [Mental Models](https://www.nngroup.com/articles/mental-models/) (2024): mental-model inertia; either make the system conform or improve users' models. Cross-check: [Laws of UX — Jakob's Law](https://lawsofux.com/jakobs-law/) (YouTube's 2017 opt-in redesign with switch-back) — `agrees`; [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (continuity, not consistency, across releases) — `agrees`.
- **Confidence:** `consensus`
- **Exceptions:** Security or legal changes that cannot coexist with the old version.

### FND-08 Give every flow a clearly marked exit and a predictable Back
- **Rule:** Every modal, overlay, wizard and in-progress task must have a visible, labeled way out, and Back (browser, OS or in-app) must move exactly one step back.
- **Why:** Users frequently enter states by mistake or change their minds. Without an obvious exit they feel trapped and abandon the task, or they lose work.
- **Build:** Put Close (X) in the expected corner and pair it with a text label where meaning is ambiguous. Label Cancel explicitly for tasks such as transfers, downloads and purchases. Make the browser Back button close an overlay rather than skip past the page. Never disable Back. If Back would lose data, warn first or save a draft. Keep interfaces predictable, with no surprise mode switches.
- **Review check:** Modals with no close control or Escape handler; overlays not tied to history state; an in-app "Back" that resets the whole flow; an unlabeled X that cancels a money movement; low-contrast close links. Impact hint: major (critical if the user cannot leave a state).
- **Evidence:** NN/g: [User Control and Freedom](https://www.nngroup.com/articles/user-control-and-freedom/) (2020): emergency exits, Back equal to Close for overlays, label Cancel (Delta, ASOS, Wealthfront examples). Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (keep users in control; avoid surprises) — `agrees`; [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (users can always find a way out; resumable wizards) — `agrees`; [ISO 9241-110:2020 via Wikipedia](https://en.wikipedia.org/wiki/ISO_9241) (controllability) — `agrees`.
- **Confidence:** `consensus`

### FND-09 Make common actions undoable, and make undo findable
- **Rule:** Actions users can trigger by accident (delete, remove, archive, move, bulk edit) must be reversible through a visible Undo that stays on screen long enough to use, with multi-step undo/redo in editors.
- **Why:** Undo lowers anxiety and encourages exploration. It handles slips better than confirmations, which users learn to click through.
- **Build:** Show an undo snackbar or toast after a destructive action, or soft-delete to Trash. Don't auto-dismiss it in a few seconds; NN/g flags Google Drive's short-lived undo as a problem. Mirror undo in menus and toolbars, and add Ctrl/Cmd+Z. Do not rely on hidden gestures such as shake-to-undo. Do not label a full "Reset" so it can be mistaken for undo.
- **Review check:** Hard deletes with no recovery path; undo exposed only by gesture or shortcut; toasts with an Undo action and a short auto-dismiss; editors with single-level undo. Impact hint: major.
- **Evidence:** NN/g: [User Control and Freedom](https://www.nngroup.com/articles/user-control-and-freedom/) (2020): multi-level undo, discoverable undo, Google Drive and iOS shake examples. NN/g: [Preventing User Errors: Avoiding Conscious Mistakes](https://www.nngroup.com/articles/user-mistakes/) (2015): support undo. Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (permit easy reversal) — `agrees`; [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (always provide Undo) — `agrees`.
- **Confidence:** `consensus` (none of the fetched sources gives a minimum undo-toast duration, so this file sets no number)
- **Exceptions:** Truly irreversible external effects (sent money, sent messages after delivery); see FND-10.

### FND-10 Reserve confirmation dialogs for serious, irreversible actions
- **Rule:** Ask for confirmation only before actions that destroy significant work, cost significant money, or cannot be undone, and word the dialog with the specific object and outcome-named buttons.
- **Why:** Frequent confirmations train automatic click-through ("cry wolf"), so they stop protecting anyone exactly when they are needed.
- **Build:** Title the dialog "Delete 'Q3 report'?" and label the buttons "Delete file" / "Keep file", not Yes/No or OK. Set no default (or default to the safe choice). Prefer undo over confirmation for routine actions. Require typing a name only for the rarest, most dangerous operations. A "Don't ask again" option is acceptable for habitual low-risk cases.
- **Review check:** "Are you sure?" dialogs on routine actions; Yes/No/OK buttons; the destructive button focused by default; type-to-confirm on common operations; delete with neither undo nor confirmation. Impact hint: major (critical for an unconfirmed, irreversible destructive action).
- **Evidence:** NN/g: [Confirmation Dialogs Can Prevent User Errors (If Not Overused)](https://www.nngroup.com/articles/confirmation-dialog/) (2018, reviewed 2026). NN/g: [Avoiding Conscious Mistakes](https://www.nngroup.com/articles/user-mistakes/) (2015): use "Delete" not "Confirm"; use sparingly. Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (confirming delete as an understandable exception to consistency) — `agrees`.
- **Confidence:** `consensus`

### FND-11 Prevent slips with constraints, suggestions, defaults and forgiving input
- **Rule:** Where valid input follows known rules, the UI must make invalid input impossible or auto-corrected rather than rejected after submission.
- **Why:** Slips are execution errors made on autopilot by users who have the right goal. Attention-based warnings do not catch them; constraints do.
- **Build:** Disable impossible dates (a return before departure). Use numeric keyboards and inputmode for numeric fields. Accept phone and card numbers with or without spaces or dashes and normalize them server-side. Auto-format as users type. Offer autocomplete and suggestions. Disable menu items that cannot apply in the current state.
- **Review check:** Regex validators that reject harmless separators or whitespace; free-text inputs for constrained values; date pickers allowing invalid ranges; trailing-space or case sensitivity on emails and codes. Impact hint: major.
- **Evidence:** NN/g: [Preventing User Errors: Avoiding Unconscious Slips](https://www.nngroup.com/articles/slips/) (2015): constraints, suggestions, good defaults, forgiving formatting. Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (gray out inappropriate menu items; no letters in numeric fields) — `agrees`; [Laws of UX — Postel's Law](https://lawsofux.com/postels-law/) (accept varied input, convert it, tell users) — `agrees`.
- **Confidence:** `consensus`

### FND-12 Prevent mistakes by aligning with mental models and previewing consequences
- **Rule:** For actions with broad, slow or hard-to-reverse effects, show a preview or a summary of consequences before commit, and warn as limits are approached, not after submit.
- **Why:** Mistakes come from a wrong goal or plan caused by a mismatched mental model. Correct execution cannot fix them; only better information at decision time can.
- **Build:** Use a pre-send preview, a "this will affect 1,240 records" summary, and live character or quota counters. Warn about a missing attachment when the text mentions one. Render unavailable states (sold-out dates, disabled options) differently from past or invalid ones.
- **Review check:** Bulk or destructive operations with no scope summary; limits revealed only by a server error; identical styling for different kinds of unavailable options. Impact hint: major.
- **Evidence:** NN/g: [Avoiding Conscious Mistakes](https://www.nngroup.com/articles/user-mistakes/) (2015): preview results, warn during input, follow conventions. NN/g: [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023): prevent likely mistakes (missing-attachment example). Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (prevent errors) — `agrees`; [ISO 9241-110:2020 via Wikipedia](https://en.wikipedia.org/wiki/ISO_9241) (use error robustness) — `agrees`.
- **Confidence:** `consensus`

### FND-13 Write error messages that are visible, specific and constructive
- **Rule:** Every error must appear next to its cause, state the specific problem in plain language, say how to fix it, keep the user's input, and not rely on color alone.
- **Why:** Users must notice the error, connect it to its cause, understand it and act on it. A vague or remote message fails at one of those steps.
- **Build:** Use inline messages under fields, with an icon, text and a red border. Use toasts or banners for minor errors and modals only for serious ones. Do not validate an empty field on blur. Hide raw error codes unless they help support. Offer a one-click fix or suggestions. Don't blame the user and don't joke. For total outages, apologize and say when service will return.
- **Review check:** "An error occurred" / "Invalid input"; errors only at the top of a long form; color-only error states; forms that clear after a failed submit; errors fired on first focus or blur; stack traces or HTTP codes in UI. Impact hint: major (critical when the user cannot tell how to proceed).
- **Evidence:** NN/g: [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023): visibility, communication and efficiency guidelines. Cross-check: [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (errors say what went wrong and what to do) — `agrees`; [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (specific recovery instructions; no retyping whole forms) — `agrees`.
- **Confidence:** `consensus`

### FND-14 Never lose the user's work
- **Rule:** User-entered content must survive errors, navigation, timeouts and cancel paths, through autosave, drafts, or preserved form state.
- **Why:** Losing work costs more effort and trust than any other error. It also teaches users to avoid exploring.
- **Build:** Autosave editors continuously. Persist form state across validation errors and Back navigation. Offer "Save draft / Discard" when the user cancels composition. Warn before a navigation that would drop unsaved input. Re-authenticate without wiping the page.
- **Review check:** Forms reset after a server error; session timeout that redirects and discards input; no beforeunload or route guard on dirty forms; cancel that silently deletes a draft. Impact hint: critical.
- **Evidence:** NN/g: [User Control and Freedom](https://www.nngroup.com/articles/user-control-and-freedom/) (2020): warn before Back loses work; Twitter's save-draft prompt. NN/g: [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023): preserve user input. Cross-check: [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (protect users' work; continuous saving) — `agrees`; [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) — `agrees`.
- **Confidence:** `consensus`

### FND-15 Let users recognize options instead of recalling them
- **Rule:** Options, commands, prior inputs and relevant context must be visible or one step away, so users choose rather than remember.
- **Why:** Recognition supplies retrieval cues; recall must regenerate the item from memory with few cues, so it is slower and more error-prone.
- **Build:** Use visible menus and toolbars over hidden gestures or typed commands. Label icons with text. Show recent searches, recently viewed items and visited-link styling. Use breadcrumbs. Use contextual tips instead of an upfront tutorial users must remember. In CLIs and command palettes, provide autocomplete and inline argument hints.
- **Review check:** Icon-only toolbars with no labels or tooltips; features reachable only by gesture or shortcut; empty search boxes with no history or suggestions; instructions shown on one screen and needed on another. Impact hint: major.
- **Evidence:** NN/g: [Memory Recognition and Recall in User Interfaces](https://www.nngroup.com/articles/recognition-and-recall/) (2024): recognition gives more cues; label icons; prefer contextual tips. Cross-check: [Laws of UX — Working Memory](https://lawsofux.com/working-memory/) (favor recognition; visited links, breadcrumbs) — `agrees`; [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (reduce short-term memory load) — `agrees`.
- **Confidence:** `consensus`

### FND-16 Don't make users carry information between screens
- **Rule:** Any information needed at step N that was shown or entered at an earlier step must be redisplayed, carried forward, or kept in a visible external memory (comparison table, cart, side panel).
- **Why:** Working memory is a small buffer that decays in seconds. Overloading it causes slower work and errors, and capacity varies by person and drops with age.
- **Build:** Prefill known data and never ask for it twice. Show an order summary next to the payment step. Offer side-by-side comparison for options. Apply coupons automatically instead of making users copy codes. Keep source content visible next to the input that needs it (split view, not a modal that covers it).
- **Review check:** Re-asking for an email, address or phone number already provided; codes or IDs the user must copy from one page to another; comparisons that require toggling between pages; modals that cover the data the user must reference. Impact hint: major.
- **Evidence:** NN/g: [Working Memory and External Memory](https://www.nngroup.com/articles/working-memory-external-memory/) (2018): external memory tools (comparison tables, carts, page parking). NN/g: [Short-Term Memory and Web Usability](https://www.nngroup.com/articles/short-term-memory-and-web-usability/) (2009; older than 2015): side-by-side comparisons, auto-applied coupons. NN/g: [Interaction Cost](https://www.nngroup.com/articles/interaction-cost-definition/) (2013, reviewed 2024). Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (don't make users remember information across displays; don't re-enter phone numbers) — `agrees`; [Laws of UX — Working Memory](https://lawsofux.com/working-memory/) (put the memory burden on the system) — `agrees`.
- **Confidence:** `consensus`

### FND-17 Do not cap menus or lists at "7±2"; chunk them instead
- **Rule:** Never justify limiting visible items (menu entries, tabs, list rows) by Miller's 7±2; size such sets by task and frequency, and organize them into meaningful, labeled groups.
- **Why:** Miller's span describes recalling items held in memory. Visible menus are a recognition task, so the limit does not transfer. Grouping (chunking) is what eases scanning and comprehension.
- **Build:** Group long menus into labeled sections. Order items by frequency or a familiar order (alphabetical, chronological). Show phone, card and ID numbers in conventional chunks. Keep text lines at about 50–75 characters, use short paragraphs, and use headings and lists for scanning.
- **Review check:** Design docs or review comments citing "7±2" to cut options; long flat unordered lists with no grouping; unformatted long digit strings. Impact hint: minor.
- **Evidence:** NN/g: [Short-Term Memory and Web Usability](https://www.nngroup.com/articles/short-term-memory-and-web-usability/) (2009; older than 2015): calls the 7-item menu limit a common misconception because menus rely on recognition. NN/g: [How Chunking Helps Content Processing](https://www.nngroup.com/articles/chunking/) (2016): seven is not a strict limit; others suggest 3–6; source of the 50–75 character line length. Cross-check: [Walter, "Your navigation menu doesn't need Miller's 7±2 rule"](https://stephaniewalter.design/blog/your-menu-doesnt-need-millers-7±2-rule/) (2026; cites Cowan 2001, about 4 chunks) — `agrees`; [Laws of UX — Miller's Law](https://lawsofux.com/millers-law/) (don't use 7 to justify unnecessary limits) — `agrees`; [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) — `nuance: still cites 7±2 as the rationale for reducing memory load (6th ed., 2016)`.
- **Confidence:** `consensus`

### FND-18 Remove extraneous cognitive load
- **Rule:** Every visual element, word and decision on a screen must serve the user's task; remove decoration, redundant links and meaningless typographic variation, and move work from the user to the system.
- **Why:** Intrinsic load (the task itself) is unavoidable. Extraneous load, from processing elements that do not aid understanding, competes for the same limited working memory.
- **Build:** Limit font and color variation to meaningful roles. Remove duplicate links. Prefer images or icons with labels where they communicate faster than text. Redisplay prior choices. Set smart defaults. Absorb unavoidable complexity in the system instead of exposing it as settings.
- **Review check:** Many font sizes or weights with no hierarchy meaning; decorative imagery between label and control; duplicate navigation; settings that expose internal configuration the system could infer. Impact hint: minor (major on task-critical screens).
- **Evidence:** NN/g: [Minimize Cognitive Load to Maximize Usability](https://www.nngroup.com/articles/minimize-cognitive-load/) (2013; older than 2015): intrinsic vs. extraneous load; avoid clutter, build on mental models, offload tasks. Cross-check: [Laws of UX — Cognitive Load](https://lawsofux.com/cognitive-load/) — `agrees`; [Laws of UX — Tesler's Law](https://lawsofux.com/teslers-law/) (complexity can only be moved; designers should absorb it) — `agrees`.
- **Confidence:** `consensus`

### FND-19 Treat "minimalist" as signal-to-noise, not as sparse or flat styling
- **Rule:** Remove content that is irrelevant or rarely needed, but never remove information or cues users need to decide or act; density is acceptable when everything shown is relevant.
- **Why:** Extra content competes with essential content for attention. Stripping needed content to look minimal fails the heuristic just as clutter does.
- **Build:** Keep helper text, labels, prices, constraints and signifiers. Cut promotional, decorative and duplicated elements. Move rare options behind progressive disclosure (FND-20). Keep data-dense professional tools dense when every element is task-relevant.
- **Review check:** Hero-style pages that don't say what the product does; labels removed in favor of placeholder-only fields; hover-only controls on touch; essential info hidden "for cleanliness". Impact hint: major when needed information is missing, minor for clutter.
- **Evidence:** NN/g: [Aesthetic and Minimalist Design](https://www.nngroup.com/articles/aesthetic-minimalist-design/) (2021): signal vs. noise; minimalism is not flat design; a dense site can pass; HelloBar fails by saying too little. Cross-check: [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (Discoverability: "Any attempt to hide complexity will serve to increase it.") — `nuance: warns against hiding needed controls for a clean look`.
- **Confidence:** `consensus`

### FND-20 Use progressive disclosure: frequent features first, at most two levels
- **Rule:** Put everything most users need often on the primary level, put specialized options behind one clearly labeled, findable trigger, and avoid a third disclosure level.
- **Why:** Novices get a short, learnable primary set, and experts still reach power features. Users get lost when disclosure nests deeper than two levels.
- **Build:** Pick the split from task analysis and usage frequency, validated by testing (analytics alone can mislead). Label the trigger with its contents ("Advanced filters: date, size, owner"), not "More". Use one route to the secondary options. If a third level seems needed, simplify or regroup first.
- **Review check:** Frequently used settings hidden under "Advanced"; unlabeled "…" or "More" triggers; nested accordions or menus three or more levels deep; the same advanced panel reachable from several differently named controls. Impact hint: major when a frequent task is hidden, minor otherwise.
- **Evidence:** NN/g: [Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/) (2006; older than 2015, no update found). Cross-check: [Laws of UX — Hick's Law](https://lawsofux.com/hicks-law/) (progressive onboarding; break tasks into steps) — `agrees`; [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) — `nuance: necessary controls must stay visibly accessible; use active discovery for advanced features`.
- **Confidence:** `consensus`
- **Exceptions:** Expert tools where the "advanced" set is the daily set; the split must follow the actual user population.

### FND-21 Give multi-step flows a clear beginning, progress and closure
- **Rule:** Split long tasks into stages only when the stages are largely independent, show where the user is, and end with an explicit completion state.
- **Why:** A sequence with a visible end reduces load and gives a sense of accomplishment. Wizards break down when steps depend on each other and users must go back and forth.
- **Build:** Use a step indicator ("Step 2 of 4"). Defer independent detail (for example, payment) to a later stage. Let users go back without losing data. Always end on a confirmation or summary screen with next actions. Do not split interdependent settings across steps.
- **Review check:** Wizards where a later step invalidates an earlier one; no step indicator; flows that end silently by redirecting to a list; no Back between steps. Impact hint: major.
- **Evidence:** NN/g: [Progressive Disclosure](https://www.nngroup.com/articles/progressive-disclosure/) (2006; older than 2015): staged disclosure and its limits. NN/g: [The Peak–End Rule](https://www.nngroup.com/articles/peak-end-rule/) (2018): end on a high note (TurboTax). Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (design dialogs to yield closure) — `agrees`.
- **Confidence:** `consensus`

### FND-22 Provide discoverable accelerators for frequent users
- **Rule:** Frequent actions must have faster secondary paths (keyboard shortcuts, bulk actions, command palette, templates, macros) that are visible to those who look but invisible to novices who don't need them.
- **Why:** Expert efficiency depends on removing repeated steps, while novices need one obvious path. Duplicating whole features instead of adding accelerators makes the system harder to learn.
- **Build:** Show shortcuts next to menu items and in tooltips. Add multi-select checkboxes with bulk actions on lists. Keep shortcuts consistent across platforms and use few modifier keys. Use a verb-first label of 2–4 words for each command, and an ellipsis when it needs more input.
- **Review check:** Lists with no multi-select where users process many rows; shortcuts present but undocumented in the UI; no keyboard path for a core repeated task; one feature duplicated in many places. Impact hint: minor (major for productivity tools).
- **Evidence:** NN/g: [Flexibility and Efficiency of Use](https://www.nngroup.com/articles/flexibility-efficiency-heuristic/) (2020). NN/g: [UI Copy: UX Guidelines for Command Names and Keyboard Shortcuts](https://www.nngroup.com/articles/ui-copy/) (2019). Cross-check: [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (universal usability: shortcuts for experts, explanations for novices) — `agrees`; [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (for habitual tools, test long-term productivity, not only first-use learnability) — `agrees`.
- **Confidence:** `consensus`

### FND-23 Prefer remembered state over customization settings
- **Rule:** Remember each user's last-used choices (sort, filter, view, location) automatically, and don't rely on users configuring the product to make it usable.
- **Why:** Most users never customize, so the default and remembered behavior is the experience most people get.
- **Build:** Persist sort, filter, density and view mode per user. Restore the last location on return. Use role-based defaults in enterprise tools. Offer customization as a supplement for power users only.
- **Review check:** Filters or sorts that reset on every visit; core usability fixes shipped as an opt-in setting. Impact hint: minor.
- **Evidence:** NN/g: [Flexibility and Efficiency of Use](https://www.nngroup.com/articles/flexibility-efficiency-heuristic/) (2020): most users won't customize; remember last settings (Excel sort). Cross-check: [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (track state: last session location and activity) — `agrees`.
- **Confidence:** `consensus`
- **Exceptions:** Shared or kiosk devices; privacy-sensitive state (disclose what is stored).

### FND-24 Choose defaults deliberately, because most users keep them
- **Rule:** Every preset value must be the most common or most useful choice for the user, easy to replace, and absent when no option is clearly best.
- **Why:** Users mostly keep defaults and favor the first option, and they read a default as a hint about the expected answer.
- **Build:** Preselect the likely country, currency and common reminder time. Do not order by alphabet or by whatever was listed first. Do not preselect the most expensive plan or paid add-ons. Make privacy-relevant defaults the conservative choice. Describe the default's effect rather than labeling it "Default". Make the scope of "Reset to defaults" explicit.
- **Review check:** Preselected upsells or opt-ins; defaults that are the first array element by accident; required choices with an arbitrary preselection where no answer is typical; "Reset" with unclear scope. Impact hint: major for dark-pattern defaults, minor otherwise.
- **Evidence:** NN/g: [The Power of Defaults](https://www.nngroup.com/articles/the-power-of-defaults/) (2005; older than 2015): top-result bias (42% vs. 8% clicks; still 34% for the top slot after swapping); defaults as instruction; don't default to the most expensive option. NN/g: [The Danger of Defaults](https://www.nngroup.com/videos/the-danger-of-defaults/) (2024 video): assume users will not change defaults. NN/g: [Preventing User Errors: Avoiding Unconscious Slips](https://www.nngroup.com/articles/slips/) (2015). Cross-check: [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (easily replaceable defaults; none if no clear winner) — `agrees`; [Nielsen, Satisficing](https://www.uxtigers.com/post/satisficing) (set defaults you would defend publicly; no preselected add-ons) — `agrees`.
- **Confidence:** `consensus`

### FND-25 Offer help in context, pulled by the task
- **Rule:** Deliver guidance at the moment and place it is needed (tips tied to the current control or flow); keep upfront tours short, dismissible and replayable; make reference documentation searchable and task-oriented.
- **Why:** Users skip manuals and start doing (paradox of the active user). Push tips shown out of context interrupt the task and are forgotten.
- **Build:** Use inline hints and tooltips triggered near the relevant control. Add empty-state guidance. Write task-titled help articles with headings and numbered steps. Provide text alongside videos. Put a "Show tips again" entry in the help menu.
- **Review check:** Multi-step product tours at first launch with no skip; help with no search; tips that cannot be reopened; video-only help. Impact hint: minor.
- **Evidence:** NN/g: [Help and Documentation](https://www.nngroup.com/articles/help-and-documentation/) (2020): favor pull over push revelations; proactive vs. reactive help. Cross-check: [Laws of UX — Tesler's Law](https://lawsofux.com/teslers-law/) (contextual guidance such as tooltips) — `agrees`; [Laws of UX index — Paradox of the Active User](https://lawsofux.com/) — `agrees`.
- **Confidence:** `consensus`

### FND-26 Make interactive elements look interactive (signifiers)
- **Rule:** Every clickable element must carry a perceivable signifier (link color and underline, button shape and border, chevron, caret), and non-interactive elements must not share those cues.
- **Why:** Users judge what can be acted on from visible cues and past patterns. Weak cues raise search time and cause click uncertainty.
- **Build:** Links in a distinct color with an underline or position cue. Buttons as recognizable rounded rectangles with a fill or border, even in flat styles. Icons with text labels; arrows alone are the weakest cue. Make the whole card or image plus caption clickable together. Use a caret for in-place expansion (accordions). Reserve link color for links.
- **Review check:** Ghost buttons or text-only CTAs for primary actions; headings styled like buttons; clickable divs with no hover or focus style and no cursor change; link color reused for emphasis; elements whose only affordance is hover. Impact hint: major.
- **Evidence:** NN/g: [Flat UI Elements Attract Less Attention and Cause Uncertainty](https://www.nngroup.com/articles/flat-ui-less-attention-cause-uncertainty/) (2017): eyetracking with 71 users and 9 sites; weak signifiers cost about 22% more time and about 25% more fixations. NN/g: [Beyond Blue Links](https://www.nngroup.com/articles/clickable-elements/) (2015). NN/g: [Signifiers topic index](https://www.nngroup.com/topic/signifiers/?asset=articles) (lists the 2020 accordion-icon study: carets work best). Cross-check: [Norman, Signifiers, Not Affordances](https://jnd.org/signifiers-not-affordances/) (2008: design perceivable signifiers rather than relying on "affordance") — `agrees`; [Laws of UX — Law of Similarity](https://lawsofux.com/law-of-similarity/) (links must look distinct from text) — `agrees`.
- **Confidence:** `consensus`
- **Exceptions:** Low-density, conventional layouts with high-contrast targets tolerate flatter styling (per the 2017 study).

### FND-27 Make toggles and status labels unambiguous
- **Rule:** A state control must make its current state readable without having to infer it from a color or position convention alone.
- **Why:** Even an explicitly labeled switch can be misread. Planning from a misread state fails even when the controls themselves are clear.
- **Build:** Use a checkbox for settings that save on submit. For switches, show the state in text and use positive wording (on = feature active). Don't phrase labels as negatives ("Disable notifications" on a switch). Make the label describe the state the system will enter or is in, consistently.
- **Review check:** Switches with no on/off text whose meaning depends on color alone; double negatives; buttons whose label shows the current state instead of the action. Impact hint: minor (major for privacy or security settings).
- **Evidence:** NN/g: [The Two UX Gulfs](https://www.nngroup.com/articles/two-ux-gulfs-evaluation-execution/) (2018): the Bluetooth-switch misreading; checkboxes are easier to evaluate than switches. NN/g: [UI Copy](https://www.nngroup.com/articles/ui-copy/) (2019): name the state the system will enter. Cross-check: [ISO 9241-110:2020 via Wikipedia](https://en.wikipedia.org/wiki/ISO_9241) (self-descriptiveness) — `agrees` (principle level only).
- **Confidence:** `nngroup-only` (the cross-check supports only the general principle)

### FND-28 Size and place targets by Fitts's Law
- **Rule:** Frequently used and primary targets must be large and close to where the pointer or finger already is, with the whole visual unit (icon plus label) clickable and enough spacing to prevent mis-hits.
- **Why:** Acquisition time grows with distance and shrinks with target width, and small or crowded targets cause overshoot and slips.
- **Build:** Make the label part of the hit area. Make padding look like part of the target. Put Submit next to the last field. Open context menus near their trigger, not in a distant sheet. Order linear menus by frequency. On pointer (desktop) UIs, screen edges and corners make fast targets.
- **Review check:** Icon-only hit areas where the adjacent label is not clickable; invisible padding users won't aim for; primary action far from the end of the form; destructive and primary actions adjacent and small. Impact hint: major.
- **Evidence:** NN/g: [Fitts's Law and Its Applications in UX](https://www.nngroup.com/articles/fitts-law/) (2022): size, spacing, distance, edges; edges give no advantage on touch (Avrahami 2015 found edge targets slower). Cross-check: [Laws of UX — Fitts's Law](https://lawsofux.com/fittss-law/) — `agrees`; [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) — `conflicts: claims edge and corner advantage also applies to touch (2014)`.
- **Confidence:** `consensus` for size and distance; `contested` for edges on touch (see Conflicts).

### FND-29 Make touch targets at least 1 cm × 1 cm
- **Rule:** On touchscreens every tappable target must be at least 1 cm × 1 cm in physical size, larger for primary actions, for moving users, for children and seniors, and on very large screens.
- **Why:** A fingertip is about 1.6–2 cm wide and the thumb's contact area about 2.5 cm. Targets sized for a mouse cause accidental taps on neighbors.
- **Build:** Use ≥1 cm (0.4 in) for all targets and about 2 cm for key CTAs. Don't rely on a 2 mm gap to fix undersized targets. Put paired links side by side rather than stacked. Avoid carousel dots and tiny swatches as the only controls.
- **Review check:** Hit areas under 1 cm physical size (check rendered size at device density); tiny dismiss "x" buttons; dense icon rows. Impact hint: major.
- **Evidence:** NN/g: [Touch Targets on Touchscreens](https://www.nngroup.com/articles/touch-target-size/) (2019): source of the 1 cm minimum (based on Parhi, Karlson & Bederson) and the finger and thumb sizes. Cross-check: [Laws of UX — Fitts's Law](https://lawsofux.com/fittss-law/) — `agrees` (qualitative; no number).
- **Confidence:** `consensus` (qualitative); the numeric minimum is NN/g's. Defer platform pt/dp values and WCAG target-size criteria to the mobile and accessibility files.

### FND-30 Reduce and structure choices where decision speed matters (Hick's Law, applied narrowly)
- **Rule:** On screens where a fast decision matters (landing pages, primary actions, time-critical controls), present few options and highlight the recommended one; for long menus, rely on grouping, logical ordering and search rather than cutting items.
- **Why:** Choice reaction time grows logarithmically with the number of equally likely options. That only holds when users can subdivide the set; an unordered list is searched linearly, and a familiar target is found almost regardless of list size.
- **Build:** Use one primary CTA per view. Mark a recommended option. Group long menus into categories (validate the groups with card sorting). Order lists alphabetically or by frequency. Add type-ahead to long selects. Avoid deep chains of binary choices.
- **Review check:** Several equal-weight CTAs competing on one screen; long unordered selects with no search; menus split into many shallow levels just to reduce item counts. Impact hint: minor (major on conversion-critical screens).
- **Evidence:** NN/g: [Hick's Law: Designing Long Menu Lists](https://www.nngroup.com/videos/hicks-law-long-menus/) (2018 video): more choices mean slower decisions, but other techniques keep long menus usable. Cross-check: [Laws of UX — Hick's Law](https://lawsofux.com/hicks-law/) — `agrees` (warns against over-simplifying); [IxDF — Hick's Law](https://ixdf.org/literature/article/hick-s-law-making-the-choice-easier-for-users) — `nuance: over-simplified or deep binary menus also cause abandonment`; [Wikipedia — Hick's law](https://en.wikipedia.org/wiki/Hick%27s_law) — `nuance: doesn't hold for randomly ordered lists (linear search) or familiar stimuli`.
- **Confidence:** `consensus` that structure beats raw item cuts; the popular "fewer items = always faster" reading is overstated.

### FND-31 Support decisions among many options with comparison and recommendation, not only by cutting options
- **Rule:** When users must choose among many complex options, provide filters, sorting, side-by-side comparison and a highlighted recommendation; cut options only when they are near-duplicates.
- **Why:** Overload appears when options are complex, time is short, preferences are unclear, and a final choice is required. It is not caused by item count alone, and with clear preferences, more choice can help.
- **Build:** Use comparison tables for plans or tiers, faceted filters, a "Most popular" or "Recommended for X" badge with its criterion, and quizzes or calculators for unclear preferences. Merge near-identical SKUs and plans.
- **Review check:** Pricing pages with more than a few tiers and no comparison view; product grids with no filters; recommended badges with no stated basis. Impact hint: minor.
- **Evidence:** NN/g: [Choice Overload Impedes User Decision-Making](https://www.nngroup.com/videos/choice-overload/) (2020 video): analysis paralysis and hasty choices. Cross-check: [Laws of UX — Choice Overload](https://lawsofux.com/choice-overload/) — `agrees` (comparison, featured items, filters); [Scheibehenne, Greifeneder & Todd 2010 (abstract)](https://ideas.repec.org/a/oup/jconrs/v37y2010i3p409-425.html) — `conflicts: across 50 experiments (N=5,036) the mean overload effect was about zero`; [Kellogg Insight on Chernev et al.](https://insight.kellogg.northwestern.edu/article/what-predicts-consumer-choice-overload) (2017) — `nuance: four moderators (complexity, difficulty, preference uncertainty, goal)`.
- **Confidence:** `contested` (see Conflicts)

### FND-32 Group related elements by proximity
- **Rule:** Spacing must encode relationships: related items (a label and its field, a heading and its section, Previous/Next) sit closer to each other than to unrelated items, and groupings must survive responsive reflow.
- **Why:** Proximity is a strong grouping cue that can override color or shape. Users judge all items in a group by one of them, and they overlook distant elements.
- **Build:** Put more space above a heading than below it. Keep the label-to-field gap smaller than the field-to-next-label gap. Split long forms into meaningful chunks (12 fields read as harder than 3 groups of 4). Keep secondary actions such as "Skip" near the primary CTA. Check stacked mobile layouts for separated pairs.
- **Review check:** Equal vertical spacing everywhere (no grouping); headings equidistant between sections; an unrelated action placed inside a button group (Add among Next/Save/Cancel); pairs that drift apart at mobile breakpoints. Impact hint: minor (major when it hides a needed action).
- **Evidence:** NN/g: [Proximity Principle in Visual Design](https://www.nngroup.com/articles/gestalt-proximity/) (2020). Cross-check: [Laws of UX — Law of Proximity](https://lawsofux.com/law-of-proximity/) — `agrees`.
- **Confidence:** `consensus`

### FND-33 Use similarity to encode function: same look, same behavior
- **Rule:** Elements with the same function must share color, shape and size, and elements with different functions or importance must differ visibly; interactive styling must be reserved for interactive elements.
- **Why:** Users treat visually similar items as related and as behaving alike. A decorative icon in CTA color reads as clickable, and an all-same-color button row hides the primary action.
- **Build:** Use one link color and one primary-button style (a distinct color for the single primary CTA). Use distinct shapes for different control types (chips vs. filter buttons). Size promoted content differently from regular items only when it truly is a different type. Don't size important content like the ads next to it.
- **Review check:** Several buttons with an identical primary style in one view; decorative icons in the interactive color; status badges indistinguishable from filter chips; key content styled like an ad. Impact hint: minor (major for a missed primary CTA).
- **Evidence:** NN/g: [Similarity Principle in Visual Design](https://www.nngroup.com/articles/gestalt-similarity/) (2020). Cross-check: [Laws of UX — Law of Similarity](https://lawsofux.com/law-of-similarity/) — `agrees`.
- **Confidence:** `consensus`

### FND-34 Use containers (common region) only when spacing is not enough
- **Rule:** Add borders, cards or background regions to group elements when proximity alone cannot express the grouping; do not box everything, and avoid full-width color bands that look like the end of the page.
- **Why:** A shared boundary is a stronger grouping cue than proximity. Unnecessary boxes add clutter, and full-width blocks can create false floors that stop scrolling.
- **Build:** Use cards for repeated records (recipe, product, ticket). Use region backgrounds to separate chrome from content. Use bordered groups in dense dialogs. Try whitespace first.
- **Review check:** Boxes nested inside boxes with no grouping meaning; filter groups boxed when spacing already separates them; full-width color blocks mid-page with content below them. Impact hint: minor.
- **Evidence:** NN/g: [The Principle of Common Region](https://www.nngroup.com/articles/common-region/) (2020). Cross-check: [Laws of UX — Law of Common Region](https://lawsofux.com/law-of-common-region/) — `agrees`.
- **Confidence:** `consensus`

### FND-35 Invest in visual quality, but don't read user praise as usability evidence
- **Rule:** Ship visually polished, coherent UIs, and when evaluating, judge usability by observed task behavior, not by users' ratings or comments about the looks.
- **Why:** Attractive designs are perceived as easier to use and earn tolerance for minor problems. The same effect masks real problems during testing and does not forgive severe failures.
- **Build:** Use a consistent visual language that supports the content. Never trade function for looks. In usability tests, measure task success and time, and ask neutral follow-ups.
- **Review check:** Review reports that cite "users liked it" with no task data; decorative treatments that lower legibility or hide controls. Impact hint: minor.
- **Evidence:** NN/g: [The Aesthetic-Usability Effect](https://www.nngroup.com/articles/aesthetic-usability-effect/) (2024, reviewed 2026): based on Kurosu & Kashimura 1995 (26 ATM layouts, 252 participants); the FitBit example of a high ease rating despite struggle. NN/g: [Aesthetic and Minimalist Design](https://www.nngroup.com/articles/aesthetic-minimalist-design/) (2021): aesthetic first impressions form in about 50 ms. Cross-check: [Laws of UX — Aesthetic-Usability Effect](https://lawsofux.com/aesthetic-usability-effect/) — `agrees`.
- **Confidence:** `consensus`

### FND-36 Design the peaks and the ending of the experience
- **Rule:** Identify the most emotionally intense moments and the final moment of each key journey; remove negative peaks first, then make the ending clear and positive.
- **Why:** People remember an experience as a few snapshots weighted toward its peak and its end, not as the sum of all moments.
- **Build:** Use a celebratory or clear success screen at completion. Use progress that seems to speed up near the end. Make outage pages explain the problem, give an ETA and not blame the user. Never use "please don't go" exit pop-ups or confirmshaming on cancel or unsubscribe.
- **Review check:** Flows ending in a generic redirect with no success state; exit-intent guilt modals; the worst friction (payment errors, forced account creation) concentrated at the last step. Impact hint: minor (major for exit-guilt patterns).
- **Evidence:** NN/g: [The Peak–End Rule](https://www.nngroup.com/articles/peak-end-rule/) (2018): Kahneman et al. 1993 cold-water study (80% chose the longer trial with the better ending); Duolingo and TurboTax examples. Cross-check: [Laws of UX — Peak-End Rule](https://lawsofux.com/peak-end-rule/) — `agrees`; [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (closure) — `agrees`.
- **Confidence:** `consensus` on direction; effect sizes in digital products are unmeasured (lab-origin evidence).

### FND-37 Make the first plausible option the correct one (satisficing)
- **Rule:** Labels, link text, the first sort order and the first visible option must lead users to the right result, because most users pick the first good-enough option rather than comparing all of them.
- **Why:** Search costs time and attention, so people stop at the first option that clears their aspiration level. They scan rather than read, and many page visits last under a minute.
- **Build:** Front-load distinguishing words in links and headings. Make link text predict its destination. Default sort to relevance and offer recency and popularity. Put summaries first. Keep mistakes cheap with Back and undo. Use progressive disclosure for the minority who maximize.
- **Review check:** Generic link text ("Click here", "Learn more" repeated); headings that start with filler words; the first result or option not the most likely correct one; costly wrong turns with no easy way back. Impact hint: major.
- **Evidence:** NN/g: [Satisficing: Quickly Meet Users' Main Needs](https://www.nngroup.com/articles/satisficing/) (2014, reviewed 2024). Cross-check: [Nielsen, Satisficing (UX Tigers)](https://www.uxtigers.com/post/satisficing) (Simon 1956; first-plausible path) — `agrees` (same author lineage as NN/g; Krug's book chapter was not fetchable).
- **Confidence:** `nngroup-only` (strictly, the cross-check is not independent of NN/g)

### FND-38 Minimize interaction cost on core tasks
- **Rule:** For each core task, count the clicks, keystrokes, page loads, scrolling, reading and attention switches it takes, and remove every one that does not add user value.
- **Why:** Users weigh expected benefit against effort and take the lowest-cost path. Every unneeded step lowers completion, especially on mobile and for users with motor or reading impairments.
- **Build:** Use a prominent search field. Make inline edits instead of edit pages. Avoid pop-ups that force context switches. Avoid confirm-retype fields. Prefill and autocomplete. Measure people's productivity, not machine speed.
- **Review check:** Core tasks with extra intermediate pages; modal interruptions mid-task; scroll-heavy forms for short inputs; repeated typing of known data. Impact hint: major on core tasks, minor elsewhere.
- **Evidence:** NN/g: [Interaction Cost](https://www.nngroup.com/articles/interaction-cost-definition/) (2013, reviewed 2024). Cross-check: [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (efficiency of the user) — `agrees`; [Shneiderman](https://www.cs.umd.edu/users/ben/goldenrules.html) (avoid tedious data entry) — `agrees`.
- **Confidence:** `consensus`

### FND-39 Evaluate designs against the five usability components plus utility
- **Rule:** A UX review must assess learnability, efficiency, memorability, errors (frequency, severity, recovery) and satisfaction, and separately confirm utility (the feature does what users need), relative to named users, tasks and context.
- **Why:** Usability is relative to who uses the product, for what, and where. A design can be easy to use yet useless, or useful yet unusable.
- **Build:** For each screen, state the target user, top tasks and context before applying the other FND rules. Prioritize first-use learnability for occasional tools and efficiency and memorability for daily tools. Remember that qualitative testing with about 5 users finds many important issues, while quantitative metrics need about 40 participants.
- **Review check:** Review findings with no stated user or task; efficiency-only critiques of rarely used flows; no error-recovery assessment. Impact hint: minor (process).
- **Evidence:** NN/g: [Usability 101: Introduction to Usability](https://www.nngroup.com/articles/usability-101-introduction-to-usability/) (2026 rewrite by Budiu, replacing Nielsen's 2012 version): the five components, utility, and the 5-user and 40-participant figures. NN/g: [10 Usability Heuristics for User Interface Design](https://www.nngroup.com/articles/ten-usability-heuristics/) (list reviewed 2024). Cross-check: [ISO 9241-110:2020 via Wikipedia](https://en.wikipedia.org/wiki/ISO_9241) (seven principles: suitability for tasks, self-descriptiveness, conformity with expectations, learnability, controllability, use error robustness, user engagement) — `agrees` (different taxonomy, same coverage); [Tognazzini](https://asktog.com/atc/principles-of-interaction-design/) (decide learnability vs. usability by frequency of use) — `agrees`.
- **Confidence:** `consensus`

## Conflicts and nuances
- **First-acknowledgement latency:** NN/g treats 0.1 s as "instant" and 1 s as the flow limit (FND-02). Laws of UX promotes 400 ms (Doherty 1982). Tognazzini asks for click acknowledgement within about 50 ms. These measure different things (visual acknowledgement vs. complete system response). Practical reconciliation: show a pressed/pending state immediately (≤50–100 ms) and aim for a full response within 0.4–1 s.
- **Screen edges and corners on touch:** NN/g (2022) cites Avrahami 2015: edge targets were *slower* on touchscreens, so the infinite-edge benefit is mouse-only. Tognazzini (2014) says the edge principle applies to touch too. Prefer NN/g's newer, study-backed position for touch; keep edge placement for pointer UIs.
- **Choice overload:** NN/g's video and Laws of UX present overload as a reliable effect. The Scheibehenne et al. meta-analysis found a mean effect of about zero across 50 experiments. The McShane/Böckenholt/Chernev work (via Kellogg) shows it appears only under specific moderators. Design for comparison and recommendation (FND-31), not blanket option-cutting.
- **Hick's Law scope:** Laws of UX frames it as "reduce choices". Wikipedia and IxDF note it fails for unordered lists (linear search) and familiar items, and that over-simplified or deep binary menus backfire. NN/g's own short-term-memory piece says long menus are fine because they rely on recognition. Applying Hick's Law to navigation item counts is overstated.
- **Miller's 7±2:** Shneiderman's Golden Rules (6th ed., 2016) still give 7±2 as the rationale for memory-load reduction. Laws of UX keeps a "Miller's Law" page but warns against using it to justify limits, and its Working Memory page cites 4–7 chunks. NN/g (2009, 2016) and Walter (2026, citing Cowan's ~4) reject the menu-limit application. The underlying advice (reduce memory load, chunk) is uncontested; the number is not a design limit.
- **Hiding complexity:** NN/g endorses progressive disclosure. Tognazzini's discoverability principle warns that hiding complexity increases it. The two meet in practice: hide only what is rarely needed, keep needed controls visible, and label the disclosure trigger (FND-20).
- **Consistency vs. improvement:** NN/g and Shneiderman push consistency. Tognazzini argues for "continuity, not consistency" across releases and for deliberate inconsistency when behavior differs. Nielsen allows breaking conventions only for substantial gains. Strict visual uniformity is less important than consistent behavior and meaning.
- **Expert vs. novice:** Recognition over recall (FND-15) and progressive disclosure favor novices. Accelerators and dense layouts (FND-19, FND-22) favor experts. Data-dense enterprise tools can pass the minimalist heuristic if every element is relevant.
- **Undo vs. confirmation:** All sources favor undo for routine actions. Confirmations remain right for irreversible external effects (payments, sends). Type-to-confirm only for the rarest and most dangerous actions.
- **Flat design:** Signifier loss costs about 22% more time in findability tasks (2017). The penalty shrinks on low-density, conventional, high-contrast pages, so flat styling is not banned. Weak signifiers matter most when users must discover features they don't know exist.

## Outdated or superseded advice
- **"Keep menus to 7±2 items"** (folk reading of Miller 1956; still echoed in Shneiderman 2016) → superseded by NN/g [Short-Term Memory and Web Usability](https://www.nngroup.com/articles/short-term-memory-and-web-usability/) (2009), NN/g [Chunking](https://www.nngroup.com/articles/chunking/) (2016) and [Walter](https://stephaniewalter.design/blog/your-menu-doesnt-need-millers-7±2-rule/) (2026, citing Cowan's ~4 chunks for recall, not for visible menus).
- **Usability 101 (Nielsen 2012)** → replaced by Budiu's 2026 rewrite ([Usability 101](https://www.nngroup.com/articles/usability-101-introduction-to-usability/)), which keeps the five components and adds the sample-size guidance.
- **Mental Models (Nielsen 2010)** → updated 2024 ([Mental Models](https://www.nngroup.com/articles/mental-models/)), adding mental-model inertia and the two remedies: make the system conform, or improve users' models.
- **"Minimalist = flat/sparse visual style"** → corrected by NN/g [Aesthetic and Minimalist Design](https://www.nngroup.com/articles/aesthetic-minimalist-design/) (2021): minimalism is about relevance, and a dense design can pass.
- **Flat design as neutral styling** (NN/g's 2015-era flat-design guidance, listed on the topic page and not fetched) → quantified costs in the [Flat UI eyetracking study](https://www.nngroup.com/articles/flat-ui-less-attention-cause-uncertainty/) (2017).
- **Screen-edge targets are always fast** (Tognazzini 2014, applied to touch) → limited to pointer input by NN/g [Fitts's Law](https://www.nngroup.com/articles/fitts-law/) (2022).
- **2-second response standard** (pre-1982 IBM) → 400 ms Doherty threshold ([Laws of UX](https://lawsofux.com/doherty-threshold/)). NN/g's 0.1/1/10 s limits ([Response Times](https://www.nngroup.com/articles/response-times-3-important-limits/), 1993/2014) remain the operational tiers.
- **ISO 9241-110:2006** principles → 2020 edition folds "individualisation" into controllability and adds "user engagement" ([Wikipedia summary](https://en.wikipedia.org/wiki/ISO_9241)).
- **"Too much choice always hurts" (paradox of choice)** → meta-analytic mean effect about zero ([Scheibehenne et al. 2010](https://ideas.repec.org/a/oup/jconrs/v37y2010i3p409-425.html)); moderators identified by McShane, Böckenholt, Chernev et al. ([Kellogg Insight 2017](https://insight.kellogg.northwestern.edu/article/what-predicts-consumer-choice-overload)).
- **Old-but-current NN/g sources with no newer replacement found:** Progressive Disclosure (2006), The Power of Defaults (2005; reinforced by the 2024 video), Minimize Cognitive Load (2013), Response Times (1993/2014), Progress Indicators (2014). Treat their numbers as long-standing, not recently re-validated.

## Review checklist (condensed)
1. Does every screen show the current location, selections and object states, and announce system-made changes? (FND-01, FND-27)
2. Does every async action show a pending state, a spinner with a label for 2–10 s, and a determinate indicator with Cancel at ≥10 s? (FND-02)
3. Do submit controls show immediate pressed or pending feedback and block duplicate submission? (FND-03)
4. Is all UI text in user vocabulary, with no internal codes and with acronyms expanded? (FND-04)
5. Are common functions (logo/home, search, scrolling, shortcuts, Back) implemented conventionally? (FND-05)
6. Is each concept named, styled and positioned the same everywhere, with button order consistent across dialogs? (FND-06)
7. Do redesigns of core workflows include a transition path? (FND-07)
8. Does every modal, overlay and flow have a labeled exit, and does Back go back exactly one step? (FND-08)
9. Are accidental-prone destructive actions undoable through a visible, non-fleeting Undo? (FND-09)
10. Are confirmations limited to serious or irreversible actions, naming the object, with outcome-labeled buttons and no destructive default? (FND-10)
11. Do inputs constrain impossible values and accept harmless format variants? (FND-11)
12. Do bulk or irreversible actions preview their scope, and do limits warn before submit? (FND-12)
13. Are errors inline, specific, actionable, non-color-only and input-preserving? (FND-13)
14. Can any path (error, timeout, cancel, navigation) lose user-entered content? (FND-14)
15. Are icons labeled and options, history and recent items visible rather than memorized? (FND-15)
16. Is any information the user must copy or remember between screens instead carried forward or shown alongside? (FND-16)
17. Are long lists grouped and ordered, rather than truncated by a "7±2" rule? (FND-17, FND-30)
18. Is every element on the screen task-relevant, with no decorative or duplicate noise, and is no needed information removed for minimalism? (FND-18, FND-19)
19. Are frequent features on the primary level, with advanced ones behind a single labeled trigger and no third level? (FND-20)
20. Do multi-step flows show progress, allow Back, and end on an explicit completion state? (FND-21, FND-36)
21. Do frequent tasks have visible accelerators (shortcuts in menus, bulk actions)? (FND-22)
22. Are last-used sort, filter and view remembered? Are defaults the most useful choice, never upsells? (FND-23, FND-24)
23. Is help contextual and replayable, and is documentation searchable? (FND-25)
24. Do all clickable elements carry clear signifiers, and do no static elements mimic them? (FND-26, FND-33)
25. Are primary targets large and near the user's focus, with the label inside the hit area and touch targets ≥1 cm? (FND-28, FND-29)
26. Is there a single visually dominant primary action per view? (FND-30, FND-33)
27. Do complex choice sets offer filters, comparison and a recommendation with its basis? (FND-31)
28. Does spacing encode grouping at all breakpoints, with containers only where spacing is insufficient? (FND-32, FND-34)
29. Are usability conclusions based on observed behavior rather than aesthetic praise? (FND-35, FND-39)
30. Is the first plausible option, link or sort result the correct one for most users? (FND-37, FND-38)

## Sources
1. NN/g — 10 Usability Heuristics for User Interface Design — https://www.nngroup.com/articles/ten-usability-heuristics/ (1994 list; page reviewed 2024)
2. NN/g — Usability 101: Introduction to Usability — https://www.nngroup.com/articles/usability-101-introduction-to-usability/ (2026)
3. NN/g — Visibility of System Status (Usability Heuristic #1) — https://www.nngroup.com/articles/visibility-system-status/ (2018)
4. NN/g — Match Between the System and the Real World (#2) — https://www.nngroup.com/articles/match-system-real-world/ (2018)
5. NN/g — User Control and Freedom (#3) — https://www.nngroup.com/articles/user-control-and-freedom/ (2020)
6. NN/g — Consistency and Standards (#4) — https://www.nngroup.com/articles/consistency-and-standards/ (2021)
7. NN/g — Preventing User Errors: Avoiding Unconscious Slips — https://www.nngroup.com/articles/slips/ (2015)
8. NN/g — Preventing User Errors: Avoiding Conscious Mistakes — https://www.nngroup.com/articles/user-mistakes/ (2015)
9. NN/g — Memory Recognition and Recall in User Interfaces (#6) — https://www.nngroup.com/articles/recognition-and-recall/ (2024)
10. NN/g — Flexibility and Efficiency of Use (#7) — https://www.nngroup.com/articles/flexibility-efficiency-heuristic/ (2020)
11. NN/g — Aesthetic and Minimalist Design (#8) — https://www.nngroup.com/articles/aesthetic-minimalist-design/ (2021)
12. NN/g — Error-Message Guidelines (#9) — https://www.nngroup.com/articles/error-message-guidelines/ (2023)
13. NN/g — Help and Documentation (#10) — https://www.nngroup.com/articles/help-and-documentation/ (2020)
14. NN/g — Confirmation Dialogs Can Prevent User Errors (If Not Overused) — https://www.nngroup.com/articles/confirmation-dialog/ (2018, reviewed 2026)
15. NN/g — Mental Models — https://www.nngroup.com/articles/mental-models/ (2024)
16. NN/g — Minimize Cognitive Load to Maximize Usability — https://www.nngroup.com/articles/minimize-cognitive-load/ (2013)
17. NN/g — Working Memory and External Memory — https://www.nngroup.com/articles/working-memory-external-memory/ (2018)
18. NN/g — Progressive Disclosure — https://www.nngroup.com/articles/progressive-disclosure/ (2006)
19. NN/g — The Power of Defaults — https://www.nngroup.com/articles/the-power-of-defaults/ (2005)
20. NN/g — The Danger of Defaults (video) — https://www.nngroup.com/videos/the-danger-of-defaults/ (2024)
21. NN/g — Fitts's Law and Its Applications in UX — https://www.nngroup.com/articles/fitts-law/ (2022)
22. NN/g — Touch Targets on Touchscreens — https://www.nngroup.com/articles/touch-target-size/ (2019)
23. NN/g — The Aesthetic-Usability Effect — https://www.nngroup.com/articles/aesthetic-usability-effect/ (2024)
24. NN/g — Proximity Principle in Visual Design — https://www.nngroup.com/articles/gestalt-proximity/ (2020)
25. NN/g — The Principle of Common Region — https://www.nngroup.com/articles/common-region/ (2020)
26. NN/g — Similarity Principle in Visual Design — https://www.nngroup.com/articles/gestalt-similarity/ (2020)
27. NN/g — UI Copy: UX Guidelines for Command Names and Keyboard Shortcuts — https://www.nngroup.com/articles/ui-copy/ (2019)
28. NN/g — Hick's Law: Designing Long Menu Lists (video) — https://www.nngroup.com/videos/hicks-law-long-menus/ (2018)
29. NN/g — Response Times: The 3 Important Limits — https://www.nngroup.com/articles/response-times-3-important-limits/ (1993, updated 2014)
30. NN/g — Progress Indicators Make a Slow System Less Insufferable — https://www.nngroup.com/articles/progress-indicators/ (2014)
31. NN/g — Beyond Blue Links: Making Clickable Elements Recognizable — https://www.nngroup.com/articles/clickable-elements/ (2015)
32. NN/g — Flat UI Elements Attract Less Attention and Cause Uncertainty — https://www.nngroup.com/articles/flat-ui-less-attention-cause-uncertainty/ (2017)
33. NN/g — The Two UX Gulfs: Evaluation and Execution — https://www.nngroup.com/articles/two-ux-gulfs-evaluation-execution/ (2018)
34. NN/g — Signifiers topic index (articles) — https://www.nngroup.com/topic/signifiers/?asset=articles (accessed 2026)
35. NN/g — The Peak–End Rule — https://www.nngroup.com/articles/peak-end-rule/ (2018)
36. NN/g — Satisficing: Quickly Meet Users' Main Needs — https://www.nngroup.com/articles/satisficing/ (2014, reviewed 2024)
37. NN/g — Short-Term Memory and Web Usability — https://www.nngroup.com/articles/short-term-memory-and-web-usability/ (2009)
38. NN/g — How Chunking Helps Content Processing — https://www.nngroup.com/articles/chunking/ (2016)
39. NN/g — Interaction Cost — https://www.nngroup.com/articles/interaction-cost-definition/ (2013, reviewed 2024)
40. NN/g — Choice Overload Impedes User Decision-Making (video) — https://www.nngroup.com/videos/choice-overload/ (2020)
41. Laws of UX — index — https://lawsofux.com/ (accessed 2026)
42. Laws of UX — Miller's Law — https://lawsofux.com/millers-law/
43. Laws of UX — Hick's Law — https://lawsofux.com/hicks-law/
44. Laws of UX — Fitts's Law — https://lawsofux.com/fittss-law/
45. Laws of UX — Jakob's Law — https://lawsofux.com/jakobs-law/
46. Laws of UX — Doherty Threshold — https://lawsofux.com/doherty-threshold/
47. Laws of UX — Peak-End Rule — https://lawsofux.com/peak-end-rule/
48. Laws of UX — Aesthetic-Usability Effect — https://lawsofux.com/aesthetic-usability-effect/
49. Laws of UX — Law of Proximity — https://lawsofux.com/law-of-proximity/
50. Laws of UX — Cognitive Load — https://lawsofux.com/cognitive-load/
51. Laws of UX — Choice Overload — https://lawsofux.com/choice-overload/
52. Laws of UX — Postel's Law — https://lawsofux.com/postels-law/
53. Laws of UX — Tesler's Law — https://lawsofux.com/teslers-law/
54. Laws of UX — Law of Common Region — https://lawsofux.com/law-of-common-region/
55. Laws of UX — Law of Similarity — https://lawsofux.com/law-of-similarity/
56. Laws of UX — Working Memory — https://lawsofux.com/working-memory/
57. Ben Shneiderman — The Eight Golden Rules of Interface Design — https://www.cs.umd.edu/users/ben/goldenrules.html (6th ed., 2016)
58. Bruce Tognazzini — First Principles of Interaction Design (Revised & Expanded) — https://asktog.com/atc/principles-of-interaction-design/ (2014)
59. Don Norman — Signifiers, Not Affordances — https://jnd.org/signifiers-not-affordances/ (2008)
60. Wikipedia — ISO 9241 (summary of ISO 9241-110:2020 principles) — https://en.wikipedia.org/wiki/ISO_9241 (accessed 2026)
61. Wikipedia — Hick's law — https://en.wikipedia.org/wiki/Hick%27s_law (accessed 2026)
62. Interaction Design Foundation — Hick's Law: Making the Choice Easier for Users — https://ixdf.org/literature/article/hick-s-law-making-the-choice-easier-for-users (2020)
63. Stéphanie Walter — Your navigation menu doesn't need Miller's 7±2 rule — https://stephaniewalter.design/blog/your-menu-doesnt-need-millers-7±2-rule/ (2026)
64. Kellogg Insight — When Are Consumers Most Likely to Feel Overwhelmed by Their Options? — https://insight.kellogg.northwestern.edu/article/what-predicts-consumer-choice-overload (2017)
65. Scheibehenne, Greifeneder & Todd — Can There Ever Be Too Many Options? (abstract, RePEc/IDEAS) — https://ideas.repec.org/a/oup/jconrs/v37y2010i3p409-425.html (2010)
66. Jakob Nielsen — Jakob's Law of the Internet User Experience — https://jakobnielsenphd.substack.com/p/jakobs-law (2023)
67. Jakob Nielsen — Satisficing: Users Pick the First Good-Enough Option (UX Tigers) — https://www.uxtigers.com/post/satisficing (year not shown)
68. IxDF — Norman's design principles topic page — https://ixdf.org/literature/topics/norman-s-design-principles — fetched but contained only topic links; not cited
69. not fetched: https://www.nngroup.com/articles/ui-signifiers/ (404)
70. not fetched: https://www.iso.org/standard/75258.html (403)
71. not fetched: https://pmc.ncbi.nlm.nih.gov/articles/PMC4486516 (bot check)
72. not fetched: https://www.oreilly.com/library/view/dont-make-me/9780133597271/ch02.xhtml (Krug, 403)
73. not fetched: https://spectrum.adobe.com/page/toast/ (404)
74. not fetched (wrong content returned): https://cs.gmu.edu/~jpsousa/classes/632/materials/dont%20make%20me%20think.html
