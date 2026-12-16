# Mobile, Accessibility, Onboarding and Ethical Design — UX Research Reference
Version: 0.1.0

Scope: This file covers touch and pointer target sizing and spacing, reachability, mobile navigation
(tab bar vs hidden menu), gestures, bottom sheets, mobile forms and keyboards, responsive layout and
reflow, the accessibility basics NN/g publishes (contrast, color, keyboard, focus, screen readers,
alt text, captions, text resizing, motion), WCAG 2.2 additions that affect everyday UI (target
size, dragging, focus not obscured, accessible authentication, redundant entry), designing for
older adults and lower-literacy users, dark mode, internationalization, onboarding and first-run
and empty-first-use states, permission requests, push notifications, deceptive patterns and cookie
consent. It leaves general form design, error-message writing, navigation/IA, visual hierarchy,
content writing and research methods to sibling files; it only covers those where a mobile,
accessibility or ethics angle changes the advice. Every numeric accessibility threshold is taken
from W3C WCAG 2.2, not from NN/g.

Corpus: 30 NN/g pages read (29 articles + 1 video summary page), cross-checks: W3C WCAG 2.2
Recommendation, W3C "What's New in WCAG 2.2", W3C Understanding SC 2.5.8 and SC 1.4.1, W3C WAI
"Older Users and Web Accessibility", W3C Internationalization "Text size in translation", W3C
"Making Content Usable for People with Cognitive and Learning Disabilities" (coga-usable), Apple
HIG (Accessibility, Onboarding, Privacy, Managing Notifications, Dark Mode), Android Developers
"Make apps more accessible" (Google's 48dp guidance; Material 3 pages did not render),
deceptive.design (Harry Brignull) types catalog, FTC "Bringing Dark Patterns to Light" (report page
and press release, 2022), EU Digital Services Act Article 25 (via springlex.eu consolidated text),
European Commission EAA page, CCPC Ireland EAA notice (2025).
Researched: 2026-12

## Guidelines

### MOB-01 Size every touch target to the platform minimum, and the web floor to 24×24 CSS px
- **Rule:** Every tappable control has a hit area of at least 44×44 pt (iOS/iPadOS), 48×48 dp
  (Android), and on the web at least 24×24 CSS px (WCAG AA), with primary and frequent actions
  larger.
- **Why:** Fitts' law: smaller targets need more precise movement, take longer to hit and cause
  slips onto neighbors; a fingertip is wider than most small icons.
- **Build:** iOS default control 44×44 pt (Apple lists 28×28 pt as the absolute minimum); Android
  `sizeIn(minWidth = 48.dp, minHeight = 48.dp)` for custom clickables; web: give icon buttons
  padding so the clickable box is ≥ 44×44 CSS px for touch-first screens (WCAG 2.5.5 AAA) and never
  below 24×24 CSS px (WCAG 2.5.8 AA). Physically, NN/g recommends ≥ 1 cm × 1 cm. Make primary
  CTAs larger (NN/g's example ≈ 2 cm × 2 cm) and go larger for on-the-move use, children and older
  adults. Expand the hit area beyond the visible glyph rather than enlarging the glyph. Do not show
  things users can see but cannot reliably tap (tiny carousel dots, 1 mm color swatches).
- **Review check:** Measure computed hit boxes of icon buttons, close (X) buttons, carousel dots,
  swatches, table-row actions, links in nav. Flag web targets < 24×24 CSS px without the spacing
  exception (critical for primary/only path, else major); flag mobile targets < 44 pt / 48 dp
  (major). Impact hint: major.
- **Evidence:** NN/g: [Touch Targets on Touchscreens](https://www.nngroup.com/articles/touch-target-size/)
  (2019) — ≥ 1 cm square; fingertips ≈ 1.6–2 cm, thumb contact ≈ 2.5 cm; larger for motion,
  children, older adults. Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) and
  [Understanding 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) —
  `nuance: 24×24 CSS px AA floor, 44×44 AAA; 24 chosen because it covers all pointer types, not
  just touch`; [Apple HIG Accessibility](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json)
  — `agrees` (44×44 pt default; 28×28 pt minimum; tvOS 66/56, visionOS 60/28, macOS 28/20);
  [Android: Make apps more accessible](https://developer.android.com/guide/topics/ui/accessibility/apps)
  — `agrees` (≥ 48×48 dp; smaller is acceptable for mouse/trackpad).
- **Confidence:** consensus (on "large"; the numbers differ — see Conflicts).
- **Exceptions:** WCAG exempts inline links in sentences, browser-native unstyled controls, an
  equivalent larger control on the same page, and essential layouts (dense map pins). Desktop-only
  pointer UIs may use smaller targets (Android, Apple macOS minimum 20×20 pt).

### MOB-02 Separate adjacent targets
- **Rule:** Adjacent tappable targets are separated so that an imprecise tap cannot land on the
  wrong one.
- **Why:** Crowded targets cause motor slips; even when no error occurs, users slow down to aim.
- **Build:** Web: an undersized target passes WCAG 2.5.8 only if a 24 CSS px diameter circle
  centered on it does not intersect another target or another undersized target's circle. Apple:
  about 12 pt padding around bezeled controls, about 24 pt around bezel-less controls. NN/g cites
  about 2 mm as a common minimum gap, but only after the targets themselves are big enough.
  Keep destructive actions (Delete) away from frequent ones (Save).
- **Review check:** Look for icon rows (toolbars, card action bars, tab bars, pagination) with
  touching hit areas; overlay 24 px circles on small targets. Impact hint: major.
- **Evidence:** NN/g: [Touch Targets on Touchscreens](https://www.nngroup.com/articles/touch-target-size/)
  (2019) — spacing helps only once size is adequate; Cross-check:
  [Understanding 2.5.8](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) —
  `agrees` (spacing exception); [Apple HIG Accessibility](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json)
  — `agrees` (12 pt / 24 pt padding); NN/g [Liquid Glass](https://www.nngroup.com/articles/liquid-glass/)
  (2025) notes iOS 26's own controls fell below common spacing guidance.
- **Confidence:** consensus.

### MOB-03 Do not justify bottom placement by "thumb reach"; place by task and convention
- **Rule:** Place controls by platform convention and task priority, not on the assumption that the
  screen bottom is the most reachable region.
- **Why:** People hold phones one-handed, two-handed and at different grip points; NN/g found the
  middle of the screen is usually easiest to tap.
- **Build:** Keep platform-standard positions (iOS bottom tab bar, top app bar/back). Put the most
  frequent in-content actions in the content area near what they act on. If you need one-handed
  operation, test it with real grips instead of asserting it.
- **Review check:** Treat "moved to the bottom for reachability" as an unsupported rationale in
  design docs; check that relocated controls still follow platform conventions. Impact hint:
  minor.
- **Evidence:** NN/g: [Bottom Sheets](https://www.nngroup.com/articles/bottom-sheet/) (2023) —
  the reachability argument is largely a myth; Cross-check: none fetched that measures reach —
  popular "thumb zone" heuristics (not fetched) say the opposite.
- **Confidence:** contested.

### MOB-04 Keep top-level navigation visible when it fits; label hidden menus
- **Rule:** Show top-level navigation as visible links or a tab bar when there are ≤ 4–5
  destinations; use a hidden menu only above that, and never hide primary navigation on desktop.
- **Why:** Out of sight is out of mind: hidden navigation is used less, found later, and lowers
  content discoverability.
- **Build:** Mobile app: bottom tab bar (iOS) / top or bottom bar (Android) with 3–5 labeled
  items; beyond 5, keep the most important visible and put the rest in "More" or a menu ("combo"
  navigation). If a hamburger is used: make it large, high-contrast, visually separate from the
  logo, and add a visible text label such as "Menu"; also link key content directly from pages.
  Desktop: always show top-level links (top bar or left rail).
- **Review check:** Desktop render with a hamburger as the only navigation (major). Mobile tab bar
  with > 5 items or unlabeled icons (minor/major). Low-contrast or unlabeled menu icon next to
  the logo (major). Impact hint: major.
- **Evidence:** NN/g: [Hamburger Menus and Hidden Navigation Hurt UX Metrics](https://www.nngroup.com/articles/hamburger-menus/)
  (2016) — desktop hidden nav used in 27% of cases vs 48% visible; discoverability down > 20%;
  ≤ 4 top-level links on mobile should be visible. [Basic Patterns for Mobile Navigation](https://www.nngroup.com/articles/mobile-navigation-patterns/)
  (2015) — tab bars fit about 4–5 options. [Beyond the Hamburger](https://www.nngroup.com/articles/find-navigation-mobile-even-hamburger/)
  (2016) — icon not universally recognized; label and prominence help. Cross-check: no non-NN/g
  source fetched on hamburger vs tab bar.
- **Confidence:** nngroup-only (NN/g studies are 2015–2016; see Outdated).
- **Exceptions:** Content-heavy, browse-mostly sites with many sections; single-task apps can use a
  navigation hub instead.

### MOB-05 Give every gesture a visible, single-pointer alternative
- **Rule:** Every action triggered by a swipe, drag, pinch, multi-finger or path gesture is also
  available through a visible control operated by a single tap/click.
- **Why:** Gestures have no signifiers, are forgotten, vary between apps, and many users (motor,
  screen-reader, older) cannot perform them.
- **Build:** Swipe-to-delete → also an Edit/Delete button or item menu; drag-to-reorder → also
  move up/down buttons or a menu; drag sliders → also tap on track or +/- steppers; swipe to
  dismiss → also a Close button. Expose custom actions to VoiceOver/TalkBack. Do not invent new
  gestures that collide with screen-reader gestures.
- **Review check:** List every gesture handler (`onSwipe`, drag-and-drop libraries, pan/pinch
  recognizers) and confirm a click/tap equivalent exists. Missing → critical if the action is
  otherwise unreachable. Impact hint: critical.
- **Evidence:** NN/g: [Contextual Swipe](https://www.nngroup.com/articles/contextual-swipe/) (2017)
  — swipe is invisible and unpredictable; provide visible routes; [Screen Readers on Touchscreen Devices](https://www.nngroup.com/articles/touchscreen-screen-readers/)
  (2015) — don't override screen-reader gestures. Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
  2.5.1 Pointer Gestures (A) and [What's new in 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)
  2.5.7 Dragging Movements (AA) — `agrees`; [Apple HIG Accessibility](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json)
  — `agrees` (onscreen alternative for every gesture, avoid custom multifinger gestures).
- **Confidence:** consensus.
- **Exceptions:** Where the path itself is essential (freehand drawing, signature).

### MOB-06 Keep swipe actions consistent, reversible and out of system-gesture zones
- **Rule:** Use swipe-to-act only for a single consistent meaning (usually remove/archive), never
  hide the item being acted on, and make the result undoable or confirmed.
- **Why:** Swipes are easy to trigger by accident, multiple meanings per direction overload memory,
  and horizontal swipes collide with system back/navigation.
- **Build:** One meaning per direction across the app; keep the item's name visible while the action
  is revealed; show an Undo snackbar for deletions; trigger pointer actions on up-event so users can
  slide off to cancel.
- **Review check:** Different swipe meanings on different lists; destructive swipe with no undo;
  actions firing on `pointerdown`/`touchstart`. Impact hint: major.
- **Evidence:** NN/g: [Contextual Swipe](https://www.nngroup.com/articles/contextual-swipe/) (2017);
  Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 2.5.2 Pointer Cancellation (A) —
  `agrees` (up-event or abort/undo).
- **Confidence:** consensus.

### MOB-07 Use bottom sheets only for short tasks, with a visible Close and working Back
- **Rule:** A bottom sheet holds a brief, temporary task, has a visible Close button, closes on the
  system Back button/gesture, and is never stacked on another sheet.
- **Why:** Grab-handle-only dismissal is missed and hard for some users; stacked sheets break the
  user's sense of where they are; sheets break page-to-page habits.
- **Build:** Close button in the sheet header; Back closes the sheet, not the page; no sheet-on-
  sheet; detail pages (product, article) stay full pages.
- **Review check:** Sheet with only a drag handle; Back navigates away from the underlying page;
  nested sheets; long forms in sheets. Impact hint: major.
- **Evidence:** NN/g: [Bottom Sheets](https://www.nngroup.com/articles/bottom-sheet/) (2023);
  Cross-check: [Apple HIG Accessibility](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json)
  — `agrees` in principle (if a swipe dismisses a view, also provide a button).
- **Confidence:** consensus (on the Close button); nngroup-only on stacking/Back behavior.

### MOB-08 Put persistent labels above mobile fields and keep the active field visible
- **Rule:** Every mobile input has a visible label above it (not placeholder-only), marks required
  vs optional, and stays visible above the on-screen keyboard in portrait and landscape.
- **Why:** Placeholder text vanishes on typing, forcing recall; a field hidden by the keyboard gives
  no feedback on what is being typed.
- **Build:** `<label>` above input; no instructions inside placeholder; scroll focused field into
  view on keyboard open; fields wide enough to show typical entries; never let sticky footers or
  cookie banners cover the focused field.
- **Review check:** Inputs whose only label is `placeholder`; focused field under keyboard or under a
  sticky bar (WCAG 2.4.11 fail if fully hidden). Impact hint: major.
- **Evidence:** NN/g: [A Checklist for Designing Mobile Input Fields](https://www.nngroup.com/articles/mobile-input-checklist/)
  (2015); Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 3.3.2 Labels or Instructions
  (A) and 2.4.11 Focus Not Obscured (Minimum) (AA) — `agrees`.
- **Confidence:** consensus.

### MOB-09 Match keyboard, autofill and format tolerance to each field
- **Rule:** Each field opens the matching keyboard, declares its autofill purpose, allows paste,
  accepts any reasonable format, and never asks again for data already entered.
- **Why:** Typing on glass is slow and error-prone (worse for screen-reader and older users, who
  often prefer dictation); strict formats punish small slips.
- **Build:** `type="email|tel|url|number"`, `inputmode="numeric|decimal"`, `autocomplete` tokens
  (`email`, `tel`, `postal-code`, `cc-number`, `one-time-code`); `autocorrect="off"` /
  `autocapitalize` tuned for names, addresses, emails; strip spaces/dashes and auto-format phone or
  card numbers; prefill from earlier steps, GPS, camera, contacts; derive city from postal code.
  Support dictation-friendly short forms.
- **Review check:** Inputs missing `type`/`inputmode`/`autocomplete`; `onpaste` blocked; regex
  rejecting spaces in phone/card numbers; a later step re-asking for an address entered earlier
  (WCAG 3.3.7). Impact hint: major.
- **Evidence:** NN/g: [Mobile Input Checklist](https://www.nngroup.com/articles/mobile-input-checklist/)
  (2015); [How Screen-Reader Users Type on and Control Mobile Devices](https://www.nngroup.com/articles/screen-reader-type-control/)
  (2023) — dictation preferred, keyboards least liked; [Usability for Senior Citizens](https://www.nngroup.com/articles/usability-for-senior-citizens/)
  (2019) — one-format inputs frustrate. Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
  1.3.5 Identify Input Purpose (AA), 3.3.7 Redundant Entry (A) — `agrees`.
- **Confidence:** consensus.

### MOB-10 Reflow at 320 CSS px and support both orientations
- **Rule:** Content reflows to a 320 CSS px wide viewport without two-dimensional scrolling and
  works in portrait and landscape.
- **Why:** Zoomed-in low-vision users and small phones get the narrow layout; forcing sideways
  scrolling on every line makes reading impossible; mounted devices may be locked in one
  orientation.
- **Build:** Fluid widths, wrapping flex/grid, no fixed-width containers; tables/maps/code may
  scroll on their own axis. Don't lock orientation unless essential (e.g., a check-deposit camera).
- **Review check:** Render at 320×640 CSS px (or 1280 px at 400% zoom): any page-level horizontal
  scrollbar, clipped text or overlapping controls fails. `screenOrientation.lock` / manifest
  orientation lock without need. Impact hint: major.
- **Evidence:** NN/g: [Mobile First Is NOT Mobile Only](https://www.nngroup.com/articles/mobile-first-not-mobile-only/)
  (2016) — aim for content and feature parity across devices; Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
  1.4.10 Reflow (AA: 320 CSS px wide / 256 CSS px tall), 1.3.4 Orientation (AA) — `agrees`.
- **Confidence:** consensus.

### MOB-11 Do not port mobile patterns unchanged to desktop
- **Rule:** On wide viewports, show navigation and related content directly instead of reusing
  mobile hamburger menus, accordions, oversized imagery and stretched single columns.
- **Why:** Dispersed layouts raise interaction cost and hide content below what looks like a
  finished page; desktop users used ported mobile navigation less.
- **Build:** Breakpoint-specific layouts: expose top-level links, use multi-column grids, open
  accordion content by default or replace with sections, use large images only when they carry
  information. Aim for content parity, not identical UI.
- **Review check:** At ≥ 1280 px: hamburger-only nav, search icon instead of search box, content
  fitting in one column with wide empty gutters, accordions hiding primary content. Impact hint:
  minor (major if navigation is hidden).
- **Evidence:** NN/g: [The Negative Impact of Mobile-First Web Design on Desktop](https://www.nngroup.com/articles/content-dispersion/)
  (2023); [Mobile First Is NOT Mobile Only](https://www.nngroup.com/articles/mobile-first-not-mobile-only/)
  (2016). Cross-check: none fetched.
- **Confidence:** nngroup-only.

### A11Y-01 Meet text contrast ratios, including over images and translucent surfaces
- **Rule:** Body text has ≥ 4.5:1 contrast against its actual background; large text (≥ 18 pt, or
  ≥ 14 pt bold) ≥ 3:1 — measured against the worst-case pixels behind it.
- **Why:** Low contrast hurts low vision, aging eyes (presbyopia, cataracts) and everyone in
  sunlight glare; people also trust hard-to-read text less.
- **Build:** Token pairs validated at 4.5:1; Apple suggests aiming for 7:1 for custom colors and
  small text. Text over photos or blurred/translucent ("glass") panels needs a solid or scrim
  backing. Verify in light, dark and increased-contrast modes.
- **Review check:** Run a contrast checker on every text token pair and on text over imagery or
  translucency; gray placeholder/helper text and disabled-looking labels are common failures.
  Impact hint: major (critical if essential text is illegible).
- **Evidence:** NN/g: [5 Visual Treatments that Improve Accessibility](https://www.nngroup.com/articles/visual-treatments-accessibility/)
  (2022); [Low-Contrast Text Is Not the Answer](https://www.nngroup.com/articles/low-contrast/)
  (2015); [Liquid Glass](https://www.nngroup.com/articles/liquid-glass/) (2025) — translucent
  controls lose contrast over busy content. Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
  1.4.3 (AA) — `agrees` (source of all numbers); [Apple HIG Dark Mode](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/dark-mode.json)
  — `agrees` (4.5:1 minimum, 7:1 for custom colors); [Android](https://developer.android.com/guide/topics/ui/accessibility/apps)
  — `agrees` (4.5:1 below 18 sp / 14 sp bold, else 3:1).
- **Confidence:** consensus.
- **Exceptions:** Logos, purely decorative text, and inactive (disabled) controls are exempt in
  WCAG 1.4.3.

### A11Y-02 Give UI boundaries and icons 3:1 and de-emphasize without graying out
- **Rule:** Visual information needed to identify a control or its state (input borders, icons,
  focus rings, chart lines) has ≥ 3:1 contrast with adjacent colors; secondary content is
  de-emphasized by size, position or progressive disclosure, not by low-contrast gray.
- **Why:** Invisible field borders hide where to type; faded text reads as disabled and is missed.
- **Build:** Input borders and icon-only buttons at ≥ 3:1; de-emphasize with smaller size (NN/g:
  never below 8 pt), spacing, placement lower on the page, or accordions for optional detail.
- **Review check:** Inputs distinguishable only by a faint border or background; light-gray
  secondary links or icons; enabled controls that look disabled. Impact hint: major.
- **Evidence:** NN/g: [Low-Contrast Text Is Not the Answer](https://www.nngroup.com/articles/low-contrast/)
  (2015); Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 1.4.11 Non-text Contrast (AA,
  3:1) — `agrees`.
- **Confidence:** consensus.

### A11Y-03 Never convey meaning by color alone
- **Rule:** Every color-coded state (error, success, required, selected, link, chart series) also
  has a text, icon, shape or pattern cue.
- **Why:** Color-blind users and monochrome/glare conditions lose color differences.
- **Build:** Error = red + icon + message; links in body text underlined, or ≥ 3:1 vs surrounding
  text plus a non-color cue; chart series with labels or patterns. Test by rendering in grayscale.
- **Review check:** Grayscale screenshot: can every state still be told apart? Inline links that
  differ only by hue. Impact hint: major.
- **Evidence:** NN/g: [5 Visual Treatments that Improve Accessibility](https://www.nngroup.com/articles/visual-treatments-accessibility/)
  (2022); Cross-check: [Understanding 1.4.1 Use of Color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)
  — `agrees` (Level A; 3:1 link-vs-text contrast is a sufficient technique).
- **Confidence:** consensus.

### A11Y-04 Make everything operable by keyboard, in a logical order, with no traps
- **Rule:** Every interactive function works with keyboard alone, focus moves in an order that
  matches the visual layout, focus can always leave any component, and a skip link bypasses
  repeated navigation.
- **Why:** Keyboard, switch and many screen-reader users (including mobile users with external
  keyboards) cannot use a pointer.
- **Build:** Native `<button>`, `<a href>`, `<input>`, `<select>`; custom widgets get `tabindex="0"`,
  roles and key handlers (arrow keys within menus/listboxes, Enter/Space to activate, Esc to close
  dialogs); DOM order = visual order; "Skip to main content" as first focusable element; modals
  trap focus only while open and return focus on close.
- **Review check:** Tab through the page: unreachable controls, `div onClick` without key handlers,
  positive `tabindex`, focus stuck in an embed or modal, focus order jumping around. Impact
  hint: critical.
- **Evidence:** NN/g: [Keyboard-Only Navigation for Improved Accessibility](https://www.nngroup.com/articles/keyboard-accessibility/)
  (2014); Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 2.1.1 Keyboard (A), 2.1.2 No
  Keyboard Trap (A), 2.4.1 Bypass Blocks (A), 2.4.3 Focus Order (A) — `agrees`.
- **Confidence:** consensus.

### A11Y-05 Show a strong focus indicator that is never hidden
- **Rule:** The focused element always shows a visible indicator and is not fully covered by
  sticky headers, footers, banners or chat widgets.
- **Why:** Keyboard users lose their place without it; a subtle color shift is not perceived.
- **Build:** Never `outline: none` without a replacement; use `:focus-visible` with a thick outline
  (WCAG 2.4.13 AAA target: area at least a 2 CSS px perimeter and 3:1 change between focused and
  unfocused states); add `scroll-padding` equal to sticky header/footer heights.
- **Review check:** CSS resets removing outline; focus ring invisible on brand-colored buttons;
  tabbing behind a sticky header or cookie bar (2.4.11 fail). Impact hint: major.
- **Evidence:** NN/g: [5 Visual Treatments](https://www.nngroup.com/articles/visual-treatments-accessibility/)
  (2022); [Keyboard-Only Navigation](https://www.nngroup.com/articles/keyboard-accessibility/)
  (2014). Cross-check: [What's New in WCAG 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)
  — `agrees` (2.4.11 AA, 2.4.13 AAA); [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 2.4.7 Focus
  Visible (AA).
- **Confidence:** consensus.

### A11Y-06 Give every control and meaningful image a concise accessible name
- **Rule:** Every control has an accessible name containing its visible label text and a correct
  role/state; informative images have alt text that adds what surrounding text does not;
  decorative images are hidden from assistive tech.
- **Why:** Screen-reader users get only the code and the spoken text; visual grouping and icon
  shapes are invisible to them.
- **Build:** Icon buttons: `aria-label="Share"` / `contentDescription` / `.accessibilityLabel`;
  name states purpose not appearance ("Submit", not "Submit button" or "blue arrow"); unique names
  in lists ("Delete Paris", "Delete Rome"); `alt=""` for decorative images; don't repeat a visible
  caption in alt; toggles expose state (`aria-pressed`, `aria-expanded`, `role="switch"`).
- **Review check:** Icon-only buttons with no name; `alt` equal to filename or "image"; repeated
  identical names in lists; accessible name not containing visible label (2.5.3, breaks voice
  control). Impact hint: critical for unnamed controls on the task path.
- **Evidence:** NN/g: [Screen Readers on Touchscreen Devices](https://www.nngroup.com/articles/touchscreen-screen-readers/)
  (2015); [5 Visual Treatments](https://www.nngroup.com/articles/visual-treatments-accessibility/)
  (2022) — alt text. Cross-check: [Android: Make apps more accessible](https://developer.android.com/guide/topics/ui/accessibility/apps)
  — `agrees` (purpose not visuals, no "button" suffix, unique per item, null for decorative);
  [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 4.1.2 Name, Role, Value (A), 2.5.3 Label in Name (A)
  — `agrees`.
- **Confidence:** consensus.

### A11Y-07 Structure pages for linear screen-reader navigation
- **Rule:** Use real heading levels and landmarks, keep code order equal to reading order, keep
  element positions stable across screens, and keep text concise.
- **Why:** Screen-reader users on mobile move element by element in code order and jump by
  headings; they cannot scan, and they memorize where things are.
- **Build:** One `h1`, nested `h2`/`h3`; `<nav>`, `<main>`, `<footer>`; no CSS reordering that
  diverges from DOM order; consistent placement of recurring controls; trim boilerplate before the
  main content.
- **Review check:** Headings faked with bold `div`s; visual order ≠ DOM order (flex `order`,
  absolute positioning); recurring controls moving between screens. Impact hint: major.
- **Evidence:** NN/g: [Screen Readers on Touchscreen Devices](https://www.nngroup.com/articles/touchscreen-screen-readers/)
  (2015); [How Screen-Reader Users Type on and Control Mobile Devices](https://www.nngroup.com/articles/screen-reader-type-control/)
  (2023). Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 2.4.3 Focus Order (A) —
  `agrees`; [What's New in WCAG 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)
  3.2.6 Consistent Help (A) — `agrees` on stable positions.
- **Confidence:** consensus.

### A11Y-08 Caption and transcribe media; never autoplay sound
- **Rule:** Prerecorded and live video with audio has captions, audio content has a transcript,
  and media never starts playing sound without a user action.
- **Why:** Deaf and hard-of-hearing users, people in noisy or quiet places, and screen-reader users
  need the text equivalent; unexpected audio disorients and masks screen-reader speech.
- **Build:** `<track kind="captions">` (prerecorded, Level A; live, Level AA); transcript link
  near the player; controls for play/pause/mute/volume reachable by keyboard; autoplay only muted
  and pausable.
- **Review check:** `<video autoplay>` without `muted`; no captions track; custom player controls
  that are not keyboard-operable. Impact hint: major (critical if the only source of essential
  information).
- **Evidence:** NN/g: [Video Usability](https://www.nngroup.com/articles/video-usability/) (2014);
  Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 1.2.2 (A) and 1.2.4 (AA) — `agrees`.
- **Confidence:** consensus.

### A11Y-09 Let text scale to 200% and respect user text spacing
- **Rule:** Text resizes to 200% (OS text size or browser zoom) and tolerates increased line,
  paragraph, letter and word spacing without clipping, overlap or lost function.
- **Why:** Older and low-vision users enlarge text; fixed-height containers truncate it.
- **Build:** `rem`/Dynamic Type/`sp`; no fixed heights on text containers; WCAG 1.4.12 test values:
  line height 1.5×, paragraph spacing 2×, letter spacing 0.12×, word spacing 0.16× the font size.
  Apple default/minimum text: iOS 17/11 pt, macOS 13/10 pt, watchOS 16/12 pt (watchOS enlargement
  target 140%).
- **Review check:** Render at 200% text size: truncated labels, overlapping buttons, text cut off in
  fixed-height cards; font sizes in `px` that ignore OS settings in native apps. Impact hint:
  major.
- **Evidence:** NN/g: [Usability for Senior Citizens](https://www.nngroup.com/articles/usability-for-senior-citizens/)
  (2019) — small text remains a major barrier; Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
  1.4.4 (AA, 200%), 1.4.12 (AA) — `agrees`; [Apple HIG Accessibility](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json)
  — `agrees` (at least 200%).
- **Confidence:** consensus.

### A11Y-10 Respect reduced-motion settings and avoid flashing and motion-only controls
- **Rule:** Animation is purposeful, honors the OS reduce-motion setting, never flashes more than
  three times per second, and no function requires shaking or tilting the device.
- **Why:** Motion distracts (NN/g found decorative motion in iOS 26 competed with content),
  triggers vestibular discomfort, and moving text is harder for lower-literacy readers.
- **Build:** `@media (prefers-reduced-motion: reduce)` / `accessibilityReduceMotion`: replace
  slides, zooms, parallax and depth transitions with fades; shake-to-undo also has a button and
  can be disabled.
- **Review check:** Animations without a reduced-motion branch; auto-advancing carousels without
  pause; device-motion listeners without UI alternative. Impact hint: major (critical for
  flashing).
- **Evidence:** NN/g: [Liquid Glass](https://www.nngroup.com/articles/liquid-glass/) (2025);
  [Writing for Lower-Literacy Users](https://www.nngroup.com/articles/writing-for-lower-literacy-users/)
  (2005). Cross-check: [Apple HIG Accessibility](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json)
  — `agrees`; [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 2.3.1 Three Flashes (A), 2.5.4 Motion
  Actuation (A) — `agrees`.
- **Confidence:** consensus.

### A11Y-11 Identify errors in text and announce status changes
- **Rule:** Errors name the field and the problem in text with a fix suggestion, are visually
  prominent, and both errors and async status messages are announced to assistive tech without
  moving focus.
- **Why:** Older users make more errors and often miss or misread error messages; screen-reader
  users never see a red border or a toast.
- **Build:** Inline message bound with `aria-describedby`; summary at top for long forms; toasts
  and "Saved"/"3 results" in a `role="status"` / `aria-live="polite"` region; errors that also
  teach (NN/g notes error moments are when users are motivated to learn).
- **Review check:** Error shown by color only; message far from the field; async updates with no
  live region. Impact hint: major.
- **Evidence:** NN/g: [Usability for Senior Citizens](https://www.nngroup.com/articles/usability-for-senior-citizens/)
  (2019); Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 3.3.1 (A), 3.3.3 (AA), 4.1.3
  Status Messages (AA) — `agrees`; [W3C Older Users](https://www.w3.org/WAI/older-users/) —
  `agrees` (clear feedback).
- **Confidence:** consensus.

### A11Y-12 Make time limits adjustable
- **Rule:** Any session or task time limit can be turned off, adjusted, or extended after a
  warning.
- **Why:** Screen-reader, motor-impaired, older and lower-literacy users take longer; a silent
  timeout destroys their input.
- **Build:** WCAG 2.2.1 options: turn off, adjust to ≥ 10× default, or warn and allow extension
  with a simple action, giving ≥ 20 seconds, extendable ≥ 10 times (limits > 20 hours exempt).
  Preserve entered data across re-authentication.
- **Review check:** Session timeouts in checkout/forms with no warning dialog; OTP or booking holds
  with no extension. Impact hint: critical.
- **Evidence:** NN/g: [Writing for Lower-Literacy Users](https://www.nngroup.com/articles/writing-for-lower-literacy-users/)
  (2005) and [Screen Readers on Touchscreen Devices](https://www.nngroup.com/articles/touchscreen-screen-readers/)
  (2015) document slower, sequential task completion; Cross-check: [WCAG 2.2](https://www.w3.org/TR/WCAG22/)
  2.2.1 (A) — `agrees` (source of the numbers).
- **Confidence:** consensus (mechanism from NN/g, rule from WCAG).
- **Exceptions:** Real-time events (auctions) and limits essential to the activity.

### A11Y-13 Do not make authentication a memory or puzzle test
- **Rule:** Sign-in never requires recalling, transcribing or solving something unless an
  alternative exists; paste and password managers always work.
- **Why:** Cognitive load and memory limits lock out users with cognitive disabilities and older
  adults; blocked paste forces error-prone retyping on mobile.
- **Build:** Allow paste in password and OTP fields; `autocomplete="current-password"`,
  `"one-time-code"`; offer passkeys, email magic links or OAuth; CAPTCHA only with a
  non-cognitive alternative.
- **Review check:** `onpaste="return false"`; split OTP boxes that break paste; puzzle CAPTCHA
  with no alternative; "retype your password" on login. Impact hint: critical.
- **Evidence:** NN/g: [Mobile Input Checklist](https://www.nngroup.com/articles/mobile-input-checklist/)
  (2015) — allow copy and paste; Cross-check: [What's New in WCAG 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)
  3.3.8 Accessible Authentication (Minimum) (AA) — `agrees`; [W3C coga-usable](https://www.w3.org/TR/coga-usable/)
  — `agrees` (logins not dependent on memory).
- **Confidence:** consensus.

### A11Y-14 Do not rely on accessibility overlay widgets
- **Rule:** Fix accessibility in the product's code; do not ship a third-party "accessibility
  widget/menu" as the accessibility solution.
- **Why:** Screen-reader users already have their own tools; overlay menus add little for users
  with partial or no vision.
- **Build:** Budget for semantic HTML, contrast tokens and keyboard support instead.
- **Review check:** Overlay scripts (floating accessibility icon) presented as compliance.
  Impact hint: minor (the underlying defects are what to report).
- **Evidence:** NN/g: [Accessibility Widgets Are Not Enough for Screen-Reader Users](https://www.nngroup.com/videos/accessibility-widget/)
  (2024, video summary page only). Cross-check: none fetched.
- **Confidence:** nngroup-only.

### A11Y-15 Design for older adults as a mainstream audience
- **Rule:** Assume a share of users are 65+: larger text and targets, higher contrast, forgiving
  multi-format input, and prominent, plain error messages.
- **Why:** Age reduces contrast sensitivity, near focus, fine motor control, short-term memory and
  resistance to distraction; NN/g measured usability declining by about 0.8% per year of age
  between 25 and 60.
- **Build:** Apply MOB-01, A11Y-01, A11Y-09, A11Y-11 at the generous end; allow typing as well as
  pickers (e.g., time entry); avoid hidden gestures and auto-advancing content; test with older
  participants.
- **Review check:** Date/time only via scroll pickers; small low-contrast secondary text; strict
  formatting; transient error toasts. Impact hint: major.
- **Evidence:** NN/g: [Usability for Senior Citizens](https://www.nngroup.com/articles/usability-for-senior-citizens/)
  (2019; 123 participants 65+ over three studies); Cross-check: [W3C Older Users](https://www.w3.org/WAI/older-users/)
  — `agrees` (WCAG covers most older users' needs).
- **Confidence:** consensus.

### A11Y-16 Write and lay out key pages for lower-literacy readers
- **Rule:** Key entry pages use plain language at about a 6th-grade reading level (8th elsewhere),
  a single main column, linear menus, the main point first, and no moving text.
- **Why:** Lower-literacy readers read word by word with a narrow field of view, can't scan, lose
  their place when scrolling, and accept the first plausible answer.
- **Build:** Short sentences, common words, literal language, no double negatives, one
  instruction per step; summary at the top; search tolerant of misspellings with readable result
  summaries.
- **Review check:** Readability score of home/landing/checkout copy; multi-column dense layouts;
  jargon and nested clauses in instructions or consent text. Impact hint: major.
- **Evidence:** NN/g: [Writing for Lower-Literacy Users](https://www.nngroup.com/articles/writing-for-lower-literacy-users/)
  (2005 — older than 2015; case study: lower-literacy success 46% → 82%, higher-literacy 68% →
  93%). Cross-check: [W3C coga-usable](https://www.w3.org/TR/coga-usable/) (2021) — `agrees`
  (clear words, simple tense, no double negatives, literal language, one instruction at a time).
- **Confidence:** consensus (NN/g source is old; W3C 2021 confirms the direction, not the grade
  levels).

### A11Y-17 Support both appearances and follow the system setting
- **Rule:** Ship light and dark appearances that each pass contrast, follow the OS appearance by
  default, and do not make dark the default for general-audience reading apps.
- **Why:** For normal vision, light mode gives better acuity and proofreading, especially at small
  sizes; some users (e.g., cataracts) read faster in dark mode, so a choice is needed.
- **Build:** Semantic color tokens with light/dark variants; `prefers-color-scheme`; test both
  plus Increase Contrast / Reduce Transparency; slightly dim white-background images in dark mode.
- **Review check:** Hard-coded colors that break in dark mode; dark-only UI for long reading;
  contrast passing in one mode only. Impact hint: major.
- **Evidence:** NN/g: [Dark Mode vs. Light Mode](https://www.nngroup.com/articles/dark-mode/)
  (2020) — light better for most; let users switch, especially in long-form reading. Cross-check:
  [Apple HIG Dark Mode](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/dark-mode.json)
  — `nuance: Apple advises against an app-specific appearance setting; respect the system-wide
  choice`.
- **Confidence:** contested (on whether to add an in-app toggle).

### A11Y-18 Build for translation: flexible text containers and declared language
- **Rule:** UI text lives in resizable containers that tolerate large expansion, and the page and
  any foreign-language passages declare their language.
- **Why:** Translations from English grow, short labels most of all; fixed widths truncate them;
  screen readers mispronounce text in an undeclared language.
- **Build:** No fixed widths on buttons/tabs/labels; allow wrapping and vertical growth; budget
  short labels (≤ 10 chars) for 200–300% growth and long strings (> 70 chars) for about 130%
  (IBM figures via W3C); `<html lang>`, `lang` on mixed-language spans; separate strings from code;
  avoid space-saving abbreviations. Localize, not only translate, for markets where the product is
  used daily.
- **Review check:** Pseudo-localize (+100% strings): clipped buttons, overflowing tabs; missing
  `lang`; concatenated strings. Impact hint: major for clipping on core actions.
- **Evidence:** NN/g: [Modify Your Design for Global Audiences](https://www.nngroup.com/articles/crosscultural-design/)
  (2021) — translation vs localization spectrum; localize more for frequent, daily-life products.
  Cross-check: [W3C Text size in translation](https://www.w3.org/International/articles/article-text-size)
  — `agrees` (source of expansion numbers); [WCAG 2.2](https://www.w3.org/TR/WCAG22/) 3.1.1 (A),
  3.1.2 (AA) — `agrees`.
- **Confidence:** consensus.

### ONB-01 Let people use the product before (or without) onboarding
- **Rule:** The first run lands users in the working product with sensible defaults; any onboarding
  is optional, skippable and deferred until after launch.
- **Why:** Onboarding adds interaction cost and memory load before users have any context; users
  want to start immediately.
- **Build:** Required upfront steps only when the app cannot function without user data
  (account), depends on personal context, or has novel core features. No licensing walls, no
  setup wizards for nonessential configuration, no downloads that block starting. Test the app
  without onboarding first.
- **Review check:** Mandatory multi-screen flow before any content; configuration that has
  defaults but is still required; onboarding replayed on every launch. Impact hint: major.
- **Evidence:** NN/g: [Mobile-App Onboarding](https://www.nngroup.com/articles/mobile-app-onboarding/)
  (2020); Cross-check: [Apple HIG Onboarding](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/onboarding.json)
  — `agrees` (onboarding as last resort; no setup before use).
- **Confidence:** consensus.

### ONB-02 Avoid deck-of-cards tutorials; if unavoidable, keep them short and skippable
- **Rule:** Do not front-load a swipeable tutorial deck; if one is required, it has a prominent
  Skip, few cards with one concept each, and is re-findable later in Help.
- **Why:** NN/g found tutorials did not improve task performance and made simple apps look complex;
  content shown out of context is forgotten.
- **Build:** Skip visible on every card; ≤ a handful of cards; never shown twice automatically;
  "Show tour again" in Help/Settings.
- **Review check:** Tutorial without Skip, or Skip styled as faint text; > 5 cards; feature
  explanations of standard icons. Impact hint: minor (major if not skippable).
- **Evidence:** NN/g: [Mobile-App Onboarding](https://www.nngroup.com/articles/mobile-app-onboarding/)
  (2020); [Onboarding Tutorials vs. Contextual Help](https://www.nngroup.com/articles/onboarding-tutorials/)
  (2023). Cross-check: [Apple HIG Onboarding](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/onboarding.json)
  — `agrees` (brief, optional, not repeated, findable later).
- **Confidence:** consensus.

### ONB-03 Teach in context at the moment of need (pull, not push)
- **Rule:** Explain a feature when the user reaches it or signals need (hover, first use, relevant
  action), in a dismissible hint that can be found again.
- **Why:** Push revelations interrupt and must be memorized; pull revelations arrive when working
  memory has context.
- **Build:** Coach marks on first encounter of a non-standard feature; tooltips/info icons;
  feature hints that appear once the feature becomes useful (NN/g example: stats after 7 days of
  data); error messages that teach; TipKit on Apple platforms. Avoid "What's new" modals at login.
- **Review check:** Modal announcement or tour on login; tips for standard controls; hints with no
  dismiss or no way to recall. Impact hint: minor.
- **Evidence:** NN/g: [Onboarding Tutorials vs. Contextual Help](https://www.nngroup.com/articles/onboarding-tutorials/)
  (2023); Cross-check: [Apple HIG Onboarding](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/onboarding.json)
  — `agrees` (prefer contextual tips).
- **Confidence:** consensus.

### ONB-04 Design the empty first-use state to show status and the next step
- **Rule:** Empty screens state why they are empty (loading, nothing yet, no results, error),
  explain what will appear, and offer a direct action to populate them.
- **Why:** A blank area reads as broken or still loading and makes users retry or leave.
- **Build:** Empty list: one-line explanation + primary CTA ("Create your first project") + optional
  sample/import; distinct copy for no-results vs. error vs. loading (skeleton).
- **Review check:** Lists/dashboards that render nothing for zero items; the same message for
  error and empty. Impact hint: major on first-run screens.
- **Evidence:** NN/g: [Designing Empty States in Complex Applications](https://www.nngroup.com/articles/empty-state-interface-design/)
  (2021). Cross-check: none fetched.
- **Confidence:** nngroup-only.

### ONB-05 Ask for email, ratings, feedback and app installs only after engagement
- **Rule:** No popups on page load or right after login; secondary asks appear after the user has
  completed something meaningful, one at a time, as nonmodal UI.
- **Why:** Early interruptions are dismissed unread, add interaction cost, and generate low-quality
  responses; stacked overlays hide the content users came for.
- **Build:** Newsletter as an inline or thin top banner after an article; feedback request after a
  key task; app-install as a nonmodal banner; ratings/purchase prompts only after engagement; never
  more than one overlay at a time.
- **Review check:** Modal on first paint (other than legally required consent/age gate); multiple
  overlays on load; feedback prompt mid-checkout. Impact hint: major.
- **Evidence:** NN/g: [Popups: 10 Problematic Trends](https://www.nngroup.com/articles/popups/)
  (2019); Cross-check: [Apple HIG Onboarding](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/onboarding.json)
  — `agrees` (delay ratings and purchase prompts until engaged).
- **Confidence:** consensus.

### ETH-01 Request permissions in context, with a specific benefit statement
- **Rule:** Ask for a device permission only when the user invokes a feature that needs it (at
  launch only if the app cannot work without it), with a one-sentence, specific purpose.
- **Why:** Requests without context look alarming and are denied; users grant access when they see
  what they gain.
- **Build:** Purpose string: one complete, active-voice sentence saying how and why data is used
  (Apple's good example describes recording at night to detect snoring; "for a better experience"
  is the bad pattern). A pre-permission screen only when context is insufficient: one button
  labeled "Continue"/"Next", no Cancel, never styled like the system alert, never offering
  incentives or arrows to "Allow". Defer noncritical permissions.
- **Review check:** Permission prompts fired on app start for nonessential features; vague purpose
  strings; pre-alert screens with "Allow"/"Not now" mimicking the OS dialog. Impact hint: major.
- **Evidence:** NN/g: [3 Design Considerations for Effective Mobile-App Permission Requests](https://www.nngroup.com/articles/permission-requests/)
  (2019); Cross-check: [Apple HIG Privacy](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/privacy.json)
  — `nuance: agrees on timing and wording; Apple restricts pre-alert screens more tightly (single
  Continue button) than NN/g's generic priming advice`.
- **Confidence:** consensus.

### ETH-02 Degrade gracefully when permission is denied
- **Rule:** After a denial, the rest of the app keeps working, the affected feature explains in
  plain language why it is unavailable, and a link goes directly to the relevant settings screen.
- **Why:** Errors after a denial read as breakage; walls that withhold unrelated functionality
  coerce consent.
- **Build:** Inline explanation + "Open Settings" deep link styled as a link/button; never block the
  whole app on tracking permission; offer manual alternatives (type an address instead of GPS).
- **Review check:** Generic error after denial; full-screen block until permission is granted for a
  non-core feature; repeated re-prompting. Impact hint: major (critical if app is gated on
  tracking).
- **Evidence:** NN/g: [Permission Requests](https://www.nngroup.com/articles/permission-requests/)
  (2019); Cross-check: [Apple HIG Privacy](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/privacy.json)
  — `agrees` (don't withhold functionality until tracking permission is granted).
- **Confidence:** consensus.

### ETH-03 Earn push-notification opt-in and keep notifications relevant and controllable
- **Rule:** Ask for notification permission after the user has experienced value, say what will be
  sent, send only user-relevant items, batch bursts, offer in-app granular settings, and never send
  marketing without explicit opt-in.
- **Why:** Irrelevant or bursty notifications train users to disable all of them; most users never
  change defaults, so defaults carry the ethics.
- **Build:** Opt-in prompt in a later session, in context; categories and frequency controls in app
  Settings; combine updates when more than about five arrive together (NN/g); on iOS choose the
  interruption level honestly — Time Sensitive only for events happening now or within about an
  hour, never for marketing.
- **Review check:** Permission request on first launch; marketing pushes without separate opt-in;
  no in-app notification settings; promotional content marked time-sensitive. Impact hint:
  major.
- **Evidence:** NN/g: [Push Notifications](https://www.nngroup.com/articles/push-notification/)
  (2018); Cross-check: [Apple HIG Managing Notifications](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/managing-notifications.json)
  — `agrees`.
- **Confidence:** consensus.

### ETH-04 Give accept and decline options equal prominence
- **Rule:** When users choose between options that benefit them vs the business (consent, upsell,
  subscription, data sharing), each option is equally visible, equally styled and equally reachable.
- **Why:** Visual interference exploits attention: users take the high-contrast path without
  noticing the alternative exists.
- **Build:** Same component variant (or both secondary) for "Accept all"/"Reject all", "Upgrade"/
  "Continue free"; decline is a button, not tiny gray text; close buttons placed where users expect
  them, not far from the modal.
- **Review check:** One option as a filled primary button and the other as a text link or
  low-contrast label; decline hidden behind "More options". Impact hint: major (legal exposure in
  the EU).
- **Evidence:** NN/g: [Deceptive Patterns in UX](https://www.nngroup.com/articles/deceptive-patterns/)
  (2023) — visual tricks; [Cookie Permissions 101](https://www.nngroup.com/articles/cookie-permissions/)
  (2023). Cross-check: [DSA Article 25](https://www.springlex.eu/en/packages/dsa/dsa-regulation/article-25/)
  — `agrees` (3(a): giving some choices more prominence); [deceptive.design types](https://www.deceptive.design/types)
  — `agrees` (visual interference).
- **Confidence:** consensus.

### ETH-05 Use neutral, unambiguous wording for every choice
- **Rule:** Decline and opt-out labels are neutral ("No thanks"), and consent/settings copy has no
  double negatives or guilt framing.
- **Why:** Confirmshaming exploits guilt; trick wording makes users act against their intent; both
  erode trust and brand perception.
- **Build:** "No thanks" or a clear Close; toggles labeled positively ("Share usage data: On");
  state the offer honestly; run copy past a plain-language check.
- **Review check:** Decline links like "No, I don't want to save money"; toggles such as "Don't not
  send me emails"; checkboxes whose checked state means opt-out. Impact hint: major.
- **Evidence:** NN/g: [Stop Shaming Your Users for Micro Conversions](https://www.nngroup.com/articles/shaming-users/)
  (2017); [Deceptive Patterns in UX](https://www.nngroup.com/articles/deceptive-patterns/) (2023).
  Cross-check: [deceptive.design types](https://www.deceptive.design/types) — `agrees`
  (confirmshaming, trick wording); [W3C coga-usable](https://www.w3.org/TR/coga-usable/) —
  `agrees` (no double negatives).
- **Confidence:** consensus.

### ETH-06 Make cancelling as easy as signing up and disclose renewals
- **Rule:** Cancellation uses the same channel and no more steps than sign-up, and any trial that
  converts to a paid subscription states price, date and renewal before the user commits.
- **Why:** Obstruction ("roach motel", now catalogued as hard to cancel) and silent conversion
  ("forced continuity", now hidden subscription) extract payments users didn't intend.
- **Build:** "Cancel subscription" in account settings online if sign-up was online; one
  confirmation, no mandatory call or chat; retention offer at most once and skippable; trial
  screens show "Then $X/month from <date>"; reminder before conversion.
- **Review check:** Count steps sign-up vs cancel; cancel only by phone/chat; renewal terms only in
  ToS. Impact hint: critical (users harmed; regulatory risk).
- **Evidence:** NN/g: [Deceptive Patterns in UX](https://www.nngroup.com/articles/deceptive-patterns/)
  (2023) — obstruction, citing the FTC's Amazon Prime case; Cross-check: [FTC press release](https://www.ftc.gov/news-events/news/press-releases/2022/09/ftc-report-shows-rise-sophisticated-dark-patterns-designed-trick-trap-consumers)
  (2022) — `agrees` (hard-to-cancel subscriptions category); [DSA Article 25](https://www.springlex.eu/en/packages/dsa/dsa-regulation/article-25/)
  — `agrees` (3(c)); [deceptive.design types](https://www.deceptive.design/types) — `agrees`
  (hard to cancel, hidden subscription).
- **Confidence:** consensus.

### ETH-07 No sneaking, preselection or drip pricing
- **Rule:** Nothing is added to a cart, order or consent set without an explicit user action, and
  the total price including mandatory fees is shown from the first price display.
- **Why:** Users must notice and undo additions they never chose; late fees exploit sunk cost.
- **Build:** Add-ons (insurance, donations) unchecked by default; mandatory fees in the listed price;
  order summary showing every line item before payment.
- **Review check:** Pre-checked opt-in boxes; items appearing in cart automatically; fees first
  shown at the payment step; key terms only behind tooltips. Impact hint: critical.
- **Evidence:** NN/g: [Deceptive Patterns in UX](https://www.nngroup.com/articles/deceptive-patterns/)
  (2023) — sneaking/preselection; Cross-check: [FTC press release](https://www.ftc.gov/news-events/news/press-releases/2022/09/ftc-report-shows-rise-sophisticated-dark-patterns-designed-trick-trap-consumers)
  (2022) — `agrees` (burying key terms and junk fees); [deceptive.design types](https://www.deceptive.design/types)
  — `agrees` (sneaking, preselection, hidden costs).
- **Confidence:** consensus.

### ETH-08 Show urgency, scarcity and social proof only when true
- **Rule:** Countdown timers, stock counts, "N people viewing" and reviews reflect real data; no
  timers that reset, no invented demand.
- **Why:** Rushed users skip comparison and essential information; fabricated cues are deception.
- **Build:** Timers bound to a real server-side deadline; stock counts from inventory; review counts
  from real reviews; omit the cue when data is unavailable.
- **Review check:** Client-side timers that restart on reload; hard-coded "Only 2 left"; random
  "someone just bought" toasts. Impact hint: critical.
- **Evidence:** NN/g: [Deceptive Patterns in UX](https://www.nngroup.com/articles/deceptive-patterns/)
  (2023) — accurate scarcity and social proof are acceptable persuasion, fabricated ones are not;
  Cross-check: [FTC press release](https://www.ftc.gov/news-events/news/press-releases/2022/09/ftc-report-shows-rise-sophisticated-dark-patterns-designed-trick-trap-consumers)
  (2022) — `agrees` (fake countdown timers); [deceptive.design types](https://www.deceptive.design/types)
  — `agrees` (fake urgency, fake scarcity, fake social proof).
- **Confidence:** consensus.

### ETH-09 Accept "no" as an answer
- **Rule:** Once a user declines a prompt (upgrade, notifications, newsletter, tracking), don't
  ask again in the same context unless they reopen it or a materially new reason exists.
- **Why:** Nagging wears users down into giving in, which is coerced, not informed, consent.
- **Build:** Persist dismissals server-side; frequency caps per prompt; a settings entry where users
  can opt in later on their own.
- **Review check:** Prompts that reappear every session or every page; dismissals stored only in
  memory. Impact hint: major.
- **Evidence:** NN/g: [Deceptive Patterns in UX](https://www.nngroup.com/articles/deceptive-patterns/)
  (2023) — nagging; Cross-check: [DSA Article 25](https://www.springlex.eu/en/packages/dsa/dsa-regulation/article-25/)
  — `agrees` (3(b): repeatedly requesting a choice already made); [deceptive.design types](https://www.deceptive.design/types)
  — `agrees`.
- **Confidence:** consensus.

### ETH-10 Offer accept-all, reject-all and manage at the first layer of cookie consent
- **Rule:** The cookie notice offers equally weighted Accept all, Reject all (necessary only) and
  Manage choices on its first view, as a small nonmodal banner, alone on screen.
- **Why:** Users want to see the site before deciding; omitting Reject erodes trust and alienates
  privacy-minded users; multi-click rejection is sludge.
- **Build:** Three plainly labeled buttons; any X means "necessary only"; category descriptions as
  short bullets; no double-negative toggles; banner at the top pushing content down or a small
  bottom/side bar; suppress newsletter/coupon/chat overlays until the user has answered; easy way
  to change the choice later.
- **Review check:** No Reject on first layer; Reject behind "Learn more"/"Settings"; Accept as
  filled button and Reject as link; pre-enabled non-essential categories; consent modal plus other
  overlays on load. Impact hint: major.
- **Evidence:** NN/g: [Cookie Permissions 101](https://www.nngroup.com/articles/cookie-permissions/)
  (2023); [Popups](https://www.nngroup.com/articles/popups/) (2019) — nonmodal for cookie notices;
  [Deceptive Patterns](https://www.nngroup.com/articles/deceptive-patterns/) (2023) — multi-screen
  rejection is sludge. Cross-check: [DSA Article 25](https://www.springlex.eu/en/packages/dsa/dsa-regulation/article-25/)
  — `nuance: 25(3)(a)/(b) describe the same patterns, but 25(2) excludes practices covered by GDPR,
  so cookie consent is judged under GDPR/ePrivacy rather than the DSA`; [deceptive.design types](https://www.deceptive.design/types)
  — `agrees` (preselection, visual interference).
- **Confidence:** consensus.
- **Exceptions:** Sites that set only strictly necessary cookies need no consent choice.

### ETH-11 Default to the least data sharing and audit flows against a vulnerable persona
- **Rule:** Privacy settings default to the option that shares the least data, and every flow that
  involves money, data or consent passes a deceptive-pattern walkthrough before release.
- **Why:** Most users keep defaults, so a sharing-maximizing default decides for them; deceptive
  patterns hit rushed and lower-literacy users hardest.
- **Build:** Opt-in for tracking, personalization and data sales; request only data the feature
  needs; walkthrough questions (NN/g): could users spend or share more than intended; is the
  exchange fair; is each option's information correct and visible; can users act on their choice
  without extra steps; are they rushed, pressured, shamed?
- **Review check:** Sharing toggles on by default; no record of an ethics/deceptive-pattern review
  on checkout, signup, cancellation and consent flows. Impact hint: major.
- **Evidence:** NN/g: [Deceptive Patterns in UX](https://www.nngroup.com/articles/deceptive-patterns/)
  (2023) — 11-question checklist with a vulnerable-user persona; [Push Notifications](https://www.nngroup.com/articles/push-notification/)
  (2018) — most users never change defaults. Cross-check: [FTC press release](https://www.ftc.gov/news-events/news/press-releases/2022/09/ftc-report-shows-rise-sophisticated-dark-patterns-designed-trick-trap-consumers)
  (2022) — `agrees` (privacy choices framed so maximum sharing is the default, Vizio case);
  [Apple HIG Privacy](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/privacy.json)
  — `agrees` (request only what is needed).
- **Confidence:** consensus.

## Conflicts and nuances
- **Target-size numbers differ because they measure different things.** NN/g: ≥ 1 cm × 1 cm
  physical, derived from finger-contact research. Apple: 44×44 pt default, 28×28 pt stated
  minimum (iOS), 20×20 pt minimum on macOS. Google/Android: 48×48 dp, smaller allowed for
  mouse/trackpad. WCAG 2.2: 24×24 CSS px at AA (2.5.8) and 44×44 CSS px at AAA (2.5.5). WCAG's AA
  number is a compliance floor for all pointer types (mouse included) chosen after surveying sizes
  on popular sites; platform numbers are touch design defaults; NN/g's is a physical comfort
  target. For touch-first UI design to 44 pt / 48 dp; treat 24 CSS px only as the web legal floor.
  Unit conversions between pt, dp, CSS px and mm were not taken from a fetched source, so do not
  assert equivalences between them.
- **Apple's 28×28 pt "minimum" is easy to misread.** The HIG table lists 44×44 pt as the
  default and 28×28 pt as the minimum for iOS; NN/g's iOS 26 review says Apple's own controls now
  fall below commonly cited size and spacing guidance. Reviewers should not accept 28 pt as the
  target for primary touch controls.
- **Thumb zone vs. NN/g.** Popular reachability heuristics push controls to the bottom; NN/g (2023)
  calls the bottom-is-easiest assumption largely a myth and finds the middle easiest. Follow platform
  conventions and test grips.
- **Dark mode toggle.** NN/g recommends letting users switch (especially for reading apps); Apple
  recommends against an app-specific appearance setting and wants the system setting respected.
  Resolution: follow the system by default; an in-app override is acceptable for long-form reading
  products but must default to "System".
- **Pre-permission screens.** NN/g recommends priming with an explanatory screen (essential on older
  Android without purpose strings); Apple allows a pre-alert only when context is insufficient, with
  a single "Continue" button and no decline. Native iOS apps must follow Apple's stricter rule or
  risk App Review rejection.
- **Cookie consent is outside DSA Article 25.** Article 25(3) names the same patterns (prominence,
  nagging, hard termination), but 25(2) excludes practices covered by the GDPR or UCPD, and Article
  25 binds only online platforms. Cookie banners and consumer-trader dark patterns are judged under
  GDPR/ePrivacy and the UCPD; the design advice is the same.
- **Persuasion vs deception.** NN/g treats truthful scarcity and social proof as legitimate
  persuasion; deceptive.design and the FTC target the fabricated versions. The test is factual
  accuracy, not the pattern's presence.
- **Mobile vs desktop navigation.** Hidden menus cost more on desktop (27% vs 48% use) than on
  mobile, where users engage navigation more; a hamburger can be a reasonable trade-off on mobile
  with > 4 items but almost never on desktop.
- **Screen-reader input.** NN/g (2023) finds screen-reader users prefer dictation and voice
  assistants over the touchscreen keyboard, so "keyboard accessible" on mobile also means short,
  dictation-tolerant forms, not only focusable controls.
- **Legal baseline in the EU.** The European Accessibility Act applies from 28 June 2025 (CCPC)
  to listed products and services including e-commerce, banking, e-books, transport and telecoms
  services, computers and smartphones (European Commission). The fetched pages did not state the
  microenterprise exemption criteria or the harmonised standard; WCAG 2.2 AA is the practical
  design target but the legal reference standard should be confirmed before claims of compliance.

## Outdated or superseded advice
- **WCAG 2.1 → 2.2 (Oct 2023):** 4.1.1 Parsing removed; nine new criteria added, including 2.5.8
  Target Size (Minimum) 24×24 CSS px at AA (previously only the 44×44 AAA criterion existed),
  2.4.11 Focus Not Obscured, 2.5.7 Dragging Movements, 3.3.7 Redundant Entry, 3.3.8 Accessible
  Authentication. Audits citing WCAG 2.1 AA miss these ([What's New in WCAG 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/)).
- **"Onboarding tutorials help users learn":** NN/g's 2020 and 2023 articles reject upfront
  tutorial decks in favor of contextual pull help; Apple's current HIG agrees. Older "welcome tour"
  conventions are superseded.
- **"Dark patterns" → "deceptive patterns":** deceptive.design (formerly darkpatterns.org) now
  catalogues 18 types; "roach motel" and "forced continuity" no longer appear as type names — the
  closest current names are "hard to cancel" and "hidden subscription". NN/g (2023) also uses
  "deceptive patterns".
- **Bottom sheets for reachability:** the reachability rationale behind bottom-placed UI is
  rejected by NN/g (2023).
- **NN/g navigation data is dated.** The hamburger (2016) and navigation-pattern (2015) studies
  predate today's ubiquitous bottom tab bars and gesture navigation; their direction (visible beats
  hidden) is consistent with NN/g's 2025 iOS 26 critique, but the specific percentages should be
  treated as historical.
- **Lower-literacy guidance (NN/g 2005)** and **keyboard accessibility (NN/g 2014)**,
  **video captions (NN/g 2014)** are older than ten years; W3C coga-usable (2021) and WCAG 2.2
  (2023) carry the current requirements.
- **"Ship an accessibility overlay to comply":** NN/g (2024) found overlays add little for
  screen-reader users.

## Review checklist (condensed)
1. Are all touch targets ≥ 44 pt (iOS) / 48 dp (Android), and are web targets ≥ 24×24 CSS px or
   spaced per the 24 px circle rule? (MOB-01, MOB-02)
2. Are visible-but-tiny elements (dots, swatches, X buttons) given adequate hit areas? (MOB-01)
3. Is top-level navigation visible on desktop, and on mobile when ≤ 4–5 items; is any menu icon
   labeled and prominent? (MOB-04, MOB-11)
4. Does every swipe/drag/pinch action have a visible single-tap alternative? (MOB-05)
5. Are destructive swipes undoable and do actions fire on pointer-up? (MOB-06)
6. Do bottom sheets have a Close button, respond to Back, and avoid stacking? (MOB-07)
7. Do fields have visible labels above, correct `type`/`inputmode`/`autocomplete`, allow paste,
   and accept flexible formats? (MOB-08, MOB-09, A11Y-13)
8. Does the layout reflow at 320 CSS px with no page-level horizontal scroll, in both orientations?
   (MOB-10)
9. Does every text pair meet 4.5:1 (3:1 large), including over images/translucency and in dark mode?
   (A11Y-01, A11Y-17)
10. Do input borders, icons and focus rings reach 3:1, and is gray not used to de-emphasize enabled
    content? (A11Y-02)
11. Does every color-coded state survive a grayscale render? (A11Y-03)
12. Can every function be reached and operated by keyboard, in visual order, with a skip link and
    no traps? (A11Y-04)
13. Is focus always visible and never covered by sticky UI? (A11Y-05, MOB-08)
14. Does every control have an accessible name containing its visible label; are decorative images
    hidden? (A11Y-06)
15. Are headings/landmarks real and DOM order equal to visual order? (A11Y-07)
16. Do videos have captions/transcripts and no autoplaying sound? (A11Y-08)
17. Does the UI survive 200% text and WCAG text-spacing overrides? (A11Y-09)
18. Are reduce-motion preferences honored and no content flashing > 3/s? (A11Y-10)
19. Are errors described in text next to the field and status changes announced? (A11Y-11)
20. Can time limits be extended after a warning? (A11Y-12)
21. Is login free of memory/puzzle tests and paste-blocking? (A11Y-13)
22. Are text containers free of fixed widths and is `lang` declared? (A11Y-18)
23. Can a new user reach the working product without a mandatory tutorial or setup? (ONB-01,
    ONB-02)
24. Is help contextual, dismissible and re-findable, and do empty states explain and offer a next
    step? (ONB-03, ONB-04)
25. Are email/rating/feedback prompts deferred until after engagement, one at a time? (ONB-05)
26. Are permissions requested in context with a specific purpose, and does denial degrade
    gracefully with a settings link? (ETH-01, ETH-02)
27. Is notification opt-in deferred, with in-app granular settings and no marketing without
    opt-in? (ETH-03)
28. Do accept/decline options have equal prominence and neutral wording? (ETH-04, ETH-05)
29. Is cancellation no harder than sign-up, and are renewals, fees and add-ons disclosed and opt-in?
    (ETH-06, ETH-07)
30. Are urgency/scarcity/social-proof cues backed by real data, declined prompts not repeated,
    cookie Reject all on the first layer, and privacy defaults set to least sharing? (ETH-08,
    ETH-09, ETH-10, ETH-11)

## Sources
1. NN/g — [Touch Targets on Touchscreens](https://www.nngroup.com/articles/touch-target-size/) (2019)
2. NN/g — [Hamburger Menus and Hidden Navigation Hurt UX Metrics](https://www.nngroup.com/articles/hamburger-menus/) (2016)
3. NN/g — [Basic Patterns for Mobile Navigation: A Primer](https://www.nngroup.com/articles/mobile-navigation-patterns/) (2015)
4. NN/g — [Contextual Swipe](https://www.nngroup.com/articles/contextual-swipe/) (2017)
5. NN/g — [A Checklist for Designing Mobile Input Fields](https://www.nngroup.com/articles/mobile-input-checklist/) (2015)
6. NN/g — [Usability for Senior Citizens](https://www.nngroup.com/articles/usability-for-senior-citizens/) (2019)
7. NN/g — [Writing for Lower-Literacy Users](https://www.nngroup.com/articles/writing-for-lower-literacy-users/) (2005)
8. NN/g — [Dark Mode vs. Light Mode](https://www.nngroup.com/articles/dark-mode/) (2020)
9. NN/g — [Mobile-App Onboarding](https://www.nngroup.com/articles/mobile-app-onboarding/) (2020)
10. NN/g — [Onboarding Tutorials vs. Contextual Help](https://www.nngroup.com/articles/onboarding-tutorials/) (2023)
11. NN/g — [3 Design Considerations for Effective Mobile-App Permission Requests](https://www.nngroup.com/articles/permission-requests/) (2019)
12. NN/g — [Push Notifications](https://www.nngroup.com/articles/push-notification/) (2018)
13. NN/g — [Deceptive Patterns in UX: How to Recognize and Avoid Them](https://www.nngroup.com/articles/deceptive-patterns/) (2023)
14. NN/g — [Cookie Permissions 101](https://www.nngroup.com/articles/cookie-permissions/) (2023)
15. NN/g — [Keyboard-Only Navigation for Improved Accessibility](https://www.nngroup.com/articles/keyboard-accessibility/) (2014)
16. NN/g — [Screen Readers on Touchscreen Devices](https://www.nngroup.com/articles/touchscreen-screen-readers/) (2015)
17. NN/g — [Bottom Sheets: Definition and UX Guidelines](https://www.nngroup.com/articles/bottom-sheet/) (2023)
18. NN/g — [The Negative Impact of Mobile-First Web Design on Desktop](https://www.nngroup.com/articles/content-dispersion/) (2023)
19. NN/g — [Beyond the Hamburger: What Makes Navigation Discoverable on Mobile](https://www.nngroup.com/articles/find-navigation-mobile-even-hamburger/) (2016)
20. NN/g — [Liquid Glass Is Cracked, and Usability Suffers in iOS 26](https://www.nngroup.com/articles/liquid-glass/) (2025)
21. NN/g — [Modify Your Design for Global Audiences: Crosscultural UX Design](https://www.nngroup.com/articles/crosscultural-design/) (2021)
22. NN/g — [Video Usability](https://www.nngroup.com/articles/video-usability/) (2014)
23. NN/g — [Accessibility Widgets Are Not Enough for Screen-Reader Users (video page)](https://www.nngroup.com/videos/accessibility-widget/) (2024)
24. NN/g — [5 Visual Treatments that Improve Accessibility](https://www.nngroup.com/articles/visual-treatments-accessibility/) (2022)
25. NN/g — [Low-Contrast Text Is Not the Answer](https://www.nngroup.com/articles/low-contrast/) (2015)
26. NN/g — [How Screen-Reader Users Type on and Control Mobile Devices](https://www.nngroup.com/articles/screen-reader-type-control/) (2023)
27. NN/g — [Stop Shaming Your Users for Micro Conversions](https://www.nngroup.com/articles/shaming-users/) (2017)
28. NN/g — [Designing Empty States in Complex Applications](https://www.nngroup.com/articles/empty-state-interface-design/) (2021)
29. NN/g — [Popups: 10 Problematic Trends and Alternatives](https://www.nngroup.com/articles/popups/) (2019)
30. NN/g — [Mobile First Is NOT Mobile Only](https://www.nngroup.com/articles/mobile-first-not-mobile-only/) (2016)
31. W3C — [What's New in WCAG 2.2](https://www.w3.org/WAI/standards-guidelines/wcag/new-in-22/) (2023)
32. W3C — [Understanding SC 2.5.8 Target Size (Minimum)](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) (2023)
33. W3C — [Web Content Accessibility Guidelines (WCAG) 2.2](https://www.w3.org/TR/WCAG22/) (2023)
34. W3C — [Understanding SC 1.4.1 Use of Color](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html) (2023)
35. W3C WAI — [Older Users and Web Accessibility](https://www.w3.org/WAI/older-users/) (undated)
36. W3C Internationalization — [Text size in translation](https://www.w3.org/International/articles/article-text-size) (undated)
37. W3C — [Making Content Usable for People with Cognitive and Learning Disabilities](https://www.w3.org/TR/coga-usable/) (2021)
38. Apple — [HIG: Accessibility (data endpoint)](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/accessibility.json) (current, fetched 2026-12)
39. Apple — [HIG: Onboarding (data endpoint)](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/onboarding.json) (current)
40. Apple — [HIG: Privacy (data endpoint)](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/privacy.json) (current)
41. Apple — [HIG: Managing notifications (data endpoint)](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/managing-notifications.json) (current)
42. Apple — [HIG: Dark Mode (data endpoint)](https://developer.apple.com/tutorials/data/design/human-interface-guidelines/dark-mode.json) (current)
43. Android Developers — [Make apps more accessible](https://developer.android.com/guide/topics/ui/accessibility/apps) (current)
44. Harry Brignull — [deceptive.design: Types of deceptive pattern](https://www.deceptive.design/types) (current)
45. FTC — [Bringing Dark Patterns to Light (report page)](https://www.ftc.gov/reports/bringing-dark-patterns-light) (2022; landing page only, PDF body not read)
46. FTC — [FTC Report Shows Rise in Sophisticated Dark Patterns Designed to Trick and Trap Consumers](https://www.ftc.gov/news-events/news/press-releases/2022/09/ftc-report-shows-rise-sophisticated-dark-patterns-designed-trick-trap-consumers) (2022)
47. Springlex — [DSA Regulation (EU) 2022/2065, Article 25](https://www.springlex.eu/en/packages/dsa/dsa-regulation/article-25/) (2022 text)
48. European Commission — [European Accessibility Act](https://commission.europa.eu/strategy-and-policy/policies/justice-and-fundamental-rights/disability/union-equality-strategy-rights-persons-disabilities-2021-2030/european-accessibility-act_en) (current)
49. CCPC Ireland — [European Accessibility Act becomes law in Ireland on 28 June 2025](https://www.ccpc.ie/business/european-accessibility-act-becomes-law-in-ireland-on-28-june-2025/) (2025)
50. EDPB — [Report of the work undertaken by the Cookie Banner Taskforce (landing page)](https://www.edpb.europa.eu/our-work-tools/our-documents/other/report-work-undertaken-cookie-banner-taskforce_en) (2023; only the date was readable, not used as evidence)

Not fetched (failed or unreadable):
- Apple HIG HTML page https://developer.apple.com/design/human-interface-guidelines/accessibility — not fetched (client-rendered, empty; JSON endpoint used instead)
- Material Design 3 https://m3.material.io/foundations/designing/structure — not fetched (client-rendered, empty)
- Material Design 2 https://m2.material.io/design/usability/accessibility.html — not fetched (empty)
- EUR-Lex DSA https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32022R2065 — not fetched (empty)
- EDPB taskforce PDF https://www.edpb.europa.eu/system/files/2023-01/edpb_20230118_report_cookie_banner_taskforce_en.pdf — not fetched (binary not extractable)
- NDA Ireland EAA https://nda.ie/accessibility/european-accessibility-act — not fetched (HTTP 403)
- SGS EAA news https://www.sgs.com/en/news/2025/09/safeguards-13925-european-accessibility-act-eaa-takes-effect-unifying-standards-across-the-eu — not fetched (HTTP 403)
- Deque EAA https://www.deque.com/?p=42677 — not fetched (HTTP 404)
- NN/g Accessibility vs. Inclusive Design https://www.nngroup.com/articles/accessibility-vs-inclusive-design/ — not fetched (HTTP 404)
