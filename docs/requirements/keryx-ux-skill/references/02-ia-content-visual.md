# Information Architecture, Navigation, Search, Content and Visual Design — UX Research Reference
Version: 0.1.0

Scope: This file covers how content is structured and found (information architecture, global/local navigation, hamburger vs visible menus, submenus and mega menus, breadcrumbs, tabs, accordions), how it is searched and narrowed (search box, scope, autocomplete, no-results pages, filters, facets, sorting, pagination, infinite scroll, load more), how it is written (scanning patterns, inverted pyramid, plain language, reading level, link text, button and command labels, error message wording, titles, capitalization), and how it is presented (visual hierarchy, proximity and whitespace, grids, type size, line length, typefaces, contrast, color, dark mode, icons, images, link and button styling). It leaves to sibling files: form field design and inline validation mechanics, interaction feedback and system status, touch-target sizing and full WCAG coverage, onboarding and empty-state flows, and data tables. Where this file mentions contrast or targets, it gives only the numbers needed for text and navigation.
Corpus: 41 NN/g articles read (plus 2 NN/g index pages), cross-checks: GOV.UK Design System (error message, type scale, layout, pagination, tabs, accordion, breadcrumbs, service navigation), GOV.UK publishing guidance (writing guidelines: clear language, clear structure, links, titles, user needs), Apple Human Interface Guidelines (tab bars, sidebars, typography, writing, color, search fields), Material Design via Google's Material Components for Android docs and Android Developers adaptive-navigation docs (m3.material.io itself did not render), Baymard Institute (autocomplete, applied filters, no-results page, search query types, default sort, line length), Butterick's Practical Typography (summary of key rules, line length, point size), Refactoring UI (color palette preview, 7 practical tips), W3C WCAG 2.1 Understanding SC 1.4.3.
Researched: 2026-12

## Guidelines

### NAV-01 Derive the structure from users' mental models before drawing navigation
- **Rule:** Define the information architecture (content inventory, grouping, labels) from user research, and validate it with tree testing or card sorting before choosing navigation components.
- **Why:** Users find items by matching their own categories and words; navigation chrome cannot fix groupings that do not match how users think.
- **Build:** Keep IA in a spreadsheet or diagram separate from wireframes. Group by how users perceive tasks, not by org chart. Run closed card sorts to check category names and tree tests (text-only hierarchy) to check findability before visual design; combine with click tests and usability tests because IA and UI problems look alike. Choose a navigation pattern that fits the measured depth (for example, an inverted-L layout handles roughly four tiers).
- **Review check:** Top-level labels mirror internal departments or product codenames; the same item appears under several unrelated parents; there is no record of card-sort or tree-test results for a large IA. Impact hint: major.
- **Evidence:** NN/g: [The Difference Between Information Architecture (IA) and Navigation](https://www.nngroup.com/articles/ia-vs-navigation/) (2014) — IA is the backbone beneath navigation; define it first and keep it separate from UI; NN/g: [Low Findability and Discoverability: Four Testing Methods](https://www.nngroup.com/articles/navigation-ia-tests/) (2014, reviewed 2019) — tree tests and closed card sorts for IA, click and usability tests for UI; Cross-check: [Apple HIG: Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars) — `nuance: Apple constrains the UI side (no more than two hierarchy levels in a sidebar; use a split view for deeper data), which presumes a shallow, validated IA`.
- **Confidence:** `nngroup-only` (both NN/g sources are older than 2015; the method advice is stable but flag the age).
- **Exceptions:** Tiny apps with fewer than about five destinations do not need formal IA testing.

### NAV-02 Keep primary navigation visible on wide screens, in the conventional place
- **Rule:** On desktop and other wide viewports, show top-level navigation as visible links (header for websites, left side for applications) instead of hiding it behind a hamburger or menu icon.
- **Why:** Hidden navigation is out of sight and out of mind: in NN/g's 179-participant study, desktop users used hidden navigation in 27% of cases vs 48–50% for visible or combo navigation, and tasks took at least 39% longer.
- **Build:** Desktop web: horizontal header nav or left rail. Desktop app: left sidebar, not hidden by default. Use link colors that contrast with the nav background. Open any overlay menu over content, not as a full-screen takeover on large screens. Use familiar patterns rather than novel effects. On long pages consider a sticky or partially sticky header.
- **Review check:** A hamburger or "Menu" icon is the only route to top-level sections at widths of 1024px or more; sidebar starts collapsed on desktop; navigation is placed somewhere unusual (bottom of a desktop page, right side of an app). Impact hint: major.
- **Evidence:** NN/g: [Hamburger Menus and Hidden Navigation Hurt UX Metrics](https://www.nngroup.com/articles/hamburger-menus/) (2016) — hidden nav lowered use, discoverability by more than 20%, and speed; NN/g: [Menu-Design Checklist: 17 UX Guidelines](https://www.nngroup.com/articles/menu-design/) (2024) — show navigation on larger screens, header for sites, left for apps; Cross-check: [Apple HIG: Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars) — `agrees: avoid hiding the sidebar by default so it stays discoverable`; [GOV.UK Service navigation](https://design-system.service.gov.uk/components/service-navigation/) — `agrees: links collapse behind a Menu toggle only on small screens`.
- **Confidence:** `consensus`
- **Exceptions:** Immersive or focus modes (media playback, full-screen editors) may hide navigation temporarily if the way back is obvious. macOS apps may auto-collapse the sidebar when the window is narrowed (Apple HIG Sidebars).

### NAV-03 On compact screens, show up to about five destinations; hide more only as a tradeoff
- **Rule:** On phones, expose 3–5 top-level destinations in a visible tab bar or navigation bar; use a hidden menu only when there are more destinations than fit, and back it with in-page links to key content.
- **Why:** Even on mobile, hidden navigation was used less (57% vs 86% for combo) and was slower; a small visible set keeps options discoverable while targets stay large enough.
- **Build:** 4 or fewer top-level links: show them all. 3–5: bottom navigation bar or tab bar (Material and Apple). More than 5: combo pattern (most-used items visible, rest in a menu) rather than an overflow "More" tab. Compact width: navigation bar; medium/expanded width: navigation rail (Android adaptive scaffold); iPad: tab bar that can convert to a sidebar. Keep the tab bar visible across top-level screens; do not disable or hide individual tabs when their content is empty, explain the empty state instead. Use tabs for navigation, not for actions (actions go in a toolbar).
- **Review check:** More than 5 bottom-bar items; a "More" overflow tab holding frequently used sections; tab bar disappears when moving between top-level sections; a tab triggers an action (compose, share) instead of navigating; tabs are disabled. Impact hint: major.
- **Evidence:** NN/g: [Hamburger Menus and Hidden Navigation Hurt UX Metrics](https://www.nngroup.com/articles/hamburger-menus/) (2016) — show links when there are four or fewer, hiding is a reasonable tradeoff beyond that; NN/g: [Basic Patterns for Mobile Navigation](https://www.nngroup.com/articles/mobile-navigation-patterns/) (2015) — tab bars suit five or fewer options; Cross-check: [Material Components: Navigation bar](https://github.com/material-components/material-components-android/blob/master/docs/components/BottomNavigation.md?plain=1) — `agrees: three to five destinations`; [Android: Build adaptive navigation](https://developer.android.com/develop/ui/compose/layouts/adaptive/build-adaptive-navigation) — `agrees: bar in compact windows, rail otherwise`; [Apple HIG: Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) — `agrees: avoid overflow tabs, keep tab bar visible, don't disable tabs, five or fewer default tabs when customizable`.
- **Confidence:** `consensus`
- **Exceptions:** Content-first browsing sites with very many sections may legitimately lead with a hamburger plus a strong in-page navigation hub.

### NAV-04 Give every navigation icon a visible text label
- **Rule:** Show a persistent text label with each navigation icon (tab bar, rail, sidebar, toolbar destinations); do not rely on hover tooltips or on label-only-when-selected modes.
- **Why:** Very few icons are universally understood (home, print, search); the rest are ambiguous across products, so recognition without a label fails or is slow.
- **Build:** Tab bar / nav bar: icon plus one-word label under (compact) or beside (regular) the icon. In Material Components set `labelVisibilityMode` to labeled rather than relying on the auto mode. Icon-only controls are acceptable only for the few universal symbols, and still need an accessible name and a tooltip. If it takes more than 5 seconds to think of an icon for a concept, use a text label instead (NN/g 5-second rule).
- **Review check:** Icon-only bottom bar or rail; labels appear only on hover or only for the selected item; a custom icon whose meaning a new user could not state. Impact hint: major.
- **Evidence:** NN/g: [Icon Usability](https://www.nngroup.com/articles/icon-usability/) (2014) — labels must accompany icons and stay visible, not hover-only; NN/g: [Menu-Design Checklist](https://www.nngroup.com/articles/menu-design/) (2024) — icons supplement, never replace, text labels; Cross-check: [Apple HIG: Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) — `agrees: include tab labels, single words where possible`; [Material Components: Navigation bar](https://github.com/material-components/material-components-android/blob/master/docs/components/BottomNavigation.md?plain=1) — `conflicts: default auto mode shows labels only on the selected item when there are four or more items`.
- **Confidence:** `contested` (Material's default label mode diverges; see Conflicts).
- **Exceptions:** Universal symbols (search magnifier, home, print, close X) in dense toolbars, provided they have accessible names. visionOS tab bars show symbols that expand to labels on gaze (Apple HIG Tab bars).

### NAV-05 Show users where they are
- **Rule:** Mark the current section in every navigation component (global, local, tabs) with a visible state that does not rely on color alone, and expose it programmatically.
- **Why:** Many users arrive on deep pages from search or links, not the home page, and need orientation to decide where to go next.
- **Build:** Active item: at least two cues (for example bold weight plus underline or filled background), plus `aria-current="page"` (or `"true"`) on the link. Keep the active state consistent between global and local nav. Keep the tab bar visible so the current area stays visible.
- **Review check:** No active state in the sidebar or header; active state is a thin low-contrast line or a hue shift only; `aria-current` missing. Impact hint: major.
- **Evidence:** NN/g: [Menu-Design Checklist](https://www.nngroup.com/articles/menu-design/) (2024) — indicate current location because users arrive via deep links; NN/g: [Tabs, Used Right](https://www.nngroup.com/articles/tabs-used-right/) (2024) — mark the selected tab with at least two indicators; Cross-check: [GOV.UK Service navigation](https://design-system.service.gov.uk/components/service-navigation/) — `agrees: active item is bold and carries aria-current`; [Apple HIG: Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) — `agrees: hiding the tab bar makes people forget which area they are in`.
- **Confidence:** `consensus`

### NAV-06 Use local navigation for sibling pages, subordinate to global navigation
- **Rule:** When users browse several pages within one section, provide local navigation listing that section's siblings (and children), styled less prominently than the global navigation.
- **Why:** Lateral movement between related pages avoids climbing up and down the hierarchy; visual subordination prevents users from confusing the two levels.
- **Build:** Place local nav horizontally under the global nav (works for about 2–3 tiers) or vertically on the left. For deeper structures add breadcrumbs (NAV-09) or a split view. Do not add local nav to small sites with few pages.
- **Review check:** Deep section pages with no way to reach siblings except via the home page; local nav styled identically to global nav. Impact hint: minor.
- **Evidence:** NN/g: [Local Navigation Is a Valuable Orientation and Wayfinding Aid](https://www.nngroup.com/articles/local-navigation/) (2021) — contextual sibling nav, less prominent than global; Cross-check: [Apple HIG: Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars) — `nuance: for deeper hierarchies Apple adds a content list column (split view) or a sidebar inside a tab rather than more nav levels`.
- **Confidence:** `consensus`

### NAV-07 Open submenus on click, mark them, and limit depth to two tiers
- **Rule:** Trigger dropdowns by click or tap (not hover only), mark expandable items with a caret, and avoid cascading menus deeper than two tiers; use mega menus or landing pages for deeper sets.
- **Why:** Hover menus misfire on touch and keyboard and flicker as the pointer crosses the bar; multi-level cascades demand precise steering.
- **Build:** Caret/chevron on items that expand; same item must not also be a link to a page unless split into two targets. If hover is used for a mega menu: wait 0.5 s of pointer rest before opening, open within 0.1 s, keep open until the pointer has been outside trigger and panel for 0.5 s, close within 0.1 s; tolerate diagonal movement toward the panel. Put frequent items closest to the trigger (Fitts's law). Make menu rows big enough to tap without errors.
- **Review check:** Submenu opens only on `:hover` with no click/keyboard path; three-level flyouts; items that expand have no caret; hover menu opens instantly and flickers. Impact hint: major.
- **Evidence:** NN/g: [Menu-Design Checklist](https://www.nngroup.com/articles/menu-design/) (2024) — click-activated submenus, caret icons, no multilevel cascades; NN/g: [Mega Menus Work Well for Site Navigation](https://www.nngroup.com/articles/mega-menus-work-well/) (2017) — 0.5 s / 0.1 s hover timings; Cross-check: [Apple HIG: Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars) — `agrees: no more than two levels, use disclosure controls`; [GOV.UK Accordion](https://design-system.service.gov.uk/components/accordion/) — `agrees in spirit: do not nest accordions inside accordions`.
- **Confidence:** `consensus`

### NAV-08 Structure mega menus as grouped, scroll-free panels
- **Rule:** For large sites, use a mega menu whose panel shows all options at once in labeled groups, lists each option once, and leaves the search box visible outside it.
- **Why:** A two-dimensional panel lets users scan several levels together and skip intermediate pages; duplicates make users wonder whether items differ.
- **Build:** Groups based on card-sort results; balanced group sizes; concise group labels with the most informative word first; most important or frequent group top-left or in workflow order; no form widgets inside; strong panel border for low-vision users; also link each top-level item to a real landing page with the same options in plain HTML for assistive tech. On mobile, use sequential (drill-down) menus instead.
- **Review check:** Panel requires internal scrolling; same link under two groups; search hidden inside the menu; inputs or sliders inside the menu. Impact hint: minor.
- **Evidence:** NN/g: [Mega Menus Work Well for Site Navigation](https://www.nngroup.com/articles/mega-menus-work-well/) (2017) — grouping, show once, keep search visible; NN/g: [Menu-Design Checklist](https://www.nngroup.com/articles/menu-design/) (2024) — mega menus on desktop, sequential menus on mobile; Cross-check: [Apple HIG: Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars) — `nuance: Apple uses succinct group labels with disclosure controls rather than flyout panels`.
- **Confidence:** `nngroup-only` (no platform source covers mega menus directly).

### NAV-09 Use breadcrumbs to show hierarchy on deep sites, never as history
- **Rule:** On sites three or more levels deep, show a single breadcrumb trail of the page's place in the hierarchy (not the user's click path), starting at Home, in addition to other navigation.
- **Why:** Breadcrumbs let users who land deep understand context and jump up levels in one click.
- **Build:** Place above the page heading and before `<main>`. One canonical path even on polyhierarchical sites. Link only to real pages. On mobile, keep one line, avoid tiny crowded links (NN/g: targets at least 1 cm × 1 cm), and shorten the trail. Skip breadcrumbs on flat (1–2 levels) or linear sites and on step-by-step flows.
- **Review check:** Trail reflects session history; breadcrumbs used as a progress indicator in a form flow; trail wraps to multiple lines on mobile; categories in the trail lead nowhere. Impact hint: minor.
- **Evidence:** NN/g: [Breadcrumbs: 11 Design Guidelines for Desktop and Mobile](https://www.nngroup.com/articles/breadcrumbs/) (2018, reviewed 2026) — hierarchy not history, supplement other nav, current page last and unlinked; Cross-check: [GOV.UK Breadcrumbs](https://design-system.service.gov.uk/components/breadcrumbs/) — `nuance: GOV.UK ends the trail at the parent and omits the current page; on mobile it keeps first and last items, NN/g keeps the last levels`.
- **Confidence:** `consensus` on use and placement; `contested` on whether to include the current page (see Conflicts).
- **Exceptions:** Linear journeys and flat sites.

### NAV-10 Use tabs only for separable, non-compared content
- **Rule:** Use in-page tabs only when content splits into clearly labeled, parallel sections that users do not need to compare and where the default tab serves most users; otherwise use headings on one page.
- **Why:** Content in non-default tabs gets much less attention, and switching tabs to compare information strains short-term memory.
- **Build:** Few tabs in one row (no wrapping, no scrolling tab carousels). Labels of 1–2 plain-language words, sentence or title case, no all caps. Selected tab marked with at least two cues; unselected tabs still readable. Tab list above its panel, visually connected to it. All tabs behave the same (no links disguised as tabs); do not mix navigation tabs and in-page tabs in one control. Most-used tab first and selected by default. Keyboard support and ARIA tab roles. Do not disable a tab; remove it or explain why it is empty.
- **Review check:** Tabs wrap to two rows or scroll horizontally; a comparison task requires flipping tabs; selected tab shown only by a thin or low-contrast line; a tab navigates away while siblings swap panels; tab labels in all caps. Impact hint: major.
- **Evidence:** NN/g: [Tabs, Used Right](https://www.nngroup.com/articles/tabs-used-right/) (2024, update of 2007 article) — 18 guidelines including short labels, one row, two selection indicators, no comparison; Cross-check: [GOV.UK Tabs](https://design-system.service.gov.uk/components/tabs/) — `agrees: first section most relevant, no comparison, avoid wrapping, don't disable; nuance: GOV.UK says its component is untested with users and to try content without tabs first`; [Apple HIG: Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) — `agrees: don't disable tabs`.
- **Confidence:** `consensus`
- **Exceptions:** Expert, repeat users (for example caseworkers) may benefit from tabs even where novices would not (GOV.UK Tabs).

### NAV-11 Use accordions for independent sections, mainly on narrow screens
- **Rule:** Use accordions when users need only a few of several independent sections (FAQs, product details) or on narrow screens; do not hide content that every user must read.
- **Why:** Collapsing saves scrolling when users need little of the content, but hides content that then gets missed, and makes short pages look empty on desktop.
- **Build:** Caret or plus icon; the whole heading row toggles, not just the icon; allow several open at once; provide Expand all / Collapse all; expand all for printing. Write short sentence-case headings that summarize the section; if you cannot, reorganize the content. No nested accordions. On desktop prefer tabs or a single page with headings for long, complex content.
- **Review check:** Mandatory or critical information (eligibility, price, legal terms) collapsed by default; only the icon is clickable; one-at-a-time accordion for content users need to cross-read; nested accordions. Impact hint: major.
- **Evidence:** NN/g: [Accordions on Desktop: When and How to Use](https://www.nngroup.com/articles/accordions-on-desktop/) (2023) — use cases, caret/plus, whole header clickable, expand all; NN/g: [Tabs, Used Right](https://www.nngroup.com/articles/tabs-used-right/) (2024) — accordions on mobile and for short content, tabs on desktop; Cross-check: [GOV.UK Accordion](https://design-system.service.gov.uk/components/accordion/) — `agrees: not for content all users need, no nesting, short sentence-case headings; nuance: GOV.UK requires evidence from testing before using one`.
- **Confidence:** `consensus`

### NAV-12 Make search a visible, wide-enough field with a sensible default scope
- **Rule:** On desktop and tablet, show search as an open text field (not an icon only) in the top-right area of every page, at least 27 characters wide, submittable by Enter and by clicking the icon, and searching the whole site or app by default.
- **Why:** Users scan for an input box when they want to search; a narrow field hides their query so they cannot check or edit it; narrow default scopes make users believe content does not exist.
- **Build:** Desktop: persistent field, simple magnifier icon with generous padding and strong contrast, placeholder that states what can be searched. Mobile: icon that expands into a field, or a search tab / toolbar search (iOS). If scope is narrowed (current section, mailbox), state it visibly and let users widen it. In split-view apps, put search at the trailing end of the toolbar or atop the sidebar when it filters the sidebar.
- **Review check:** Desktop header shows only a magnifier icon; field narrower than about 27 characters; clicking the icon does nothing; search silently restricted to the current section. Impact hint: major.
- **Evidence:** NN/g: [The Magnifying-Glass Icon in Search Design](https://www.nngroup.com/articles/magnifying-glass-icon/) (2014) — open field on desktop, 27-character minimum, Enter and icon both submit; NN/g: [Search: Visible and Simple](https://www.nngroup.com/articles/search-visible-and-simple/) (2001) — search box on every page, top of page; NN/g: [Site Search Suggestions](https://www.nngroup.com/articles/site-search-suggestions/) (2018) — show scope clearly; Cross-check: [Apple HIG: Search fields](https://developer.apple.com/design/human-interface-guidelines/search-fields) — `agrees: default to a broader scope, use placeholder to show what can be searched; nuance: on iPhone Apple places search as a tab or toolbar button, not a persistent field`.
- **Confidence:** `consensus` (NN/g sources are older than 2015; flag).
- **Exceptions:** Apps where search is not a primary task may expose it as an icon on compact screens.

### NAV-13 Offer autocomplete suggestions that are short, relevant and distinguishable
- **Rule:** Suggest only queries that return good results, cap the list (desktop at most 10, mobile 4–8), visually separate typed from suggested text, and support full keyboard selection.
- **Why:** Suggestions speed typing and teach vocabulary and spelling even when not selected, but dead-end or overlong lists cost time.
- **Build:** Bold or color the suggested completion; style scope suggestions ("in Furniture") and counts differently from plain queries; up/down arrows move focus and copy the suggestion into the field, Return submits; show recent searches before typing where useful; on mobile show plain text suggestions only; no inner scrollbars.
- **Review check:** Suggestions that lead to zero results; more than 10 suggestions; arrow keys do nothing; typed and suggested text styled identically. Impact hint: minor.
- **Evidence:** NN/g: [Site Search Suggestions](https://www.nngroup.com/articles/site-search-suggestions/) (2018) — only suggest productive queries, distinguish typed vs suggested, simple suggestions on mobile; Cross-check: [Baymard: Autocomplete Design](https://baymard.com/blog/autocomplete-design) (2022) — `agrees; adds the 10 desktop / 4–8 mobile caps and keyboard behavior; nuance: Baymard says highlight the predictive part, NN/g says it depends on whether suggestions extend or contain the typed text`; [Apple HIG: Search fields](https://developer.apple.com/design/human-interface-guidelines/search-fields) — `agrees: show recent and predictive suggestions`.
- **Confidence:** `consensus`

### NAV-14 Never leave a no-results page as a dead end
- **Rule:** When a search returns nothing, say so prominently, keep the query in an editable field, and offer concrete next paths (spelling correction, broader or related queries, relevant categories, help or contact).
- **Why:** Almost half of users whose first search fails give up; recovery options keep them in the task.
- **Build:** Prominent "No results for '<query>'" message in the main content area; editable search box pre-filled; auto-apply a single obvious spelling correction and say so; suggest simplified queries with a preview of top results; link related categories; show help or contact routes. Support common query types (product type, feature, abbreviation, symptom, non-product queries such as "returns policy"). Tips alone are not enough. No jokes or images that could read as mocking.
- **Review check:** Empty results area with small grey text; query cleared; no suggestions; cute error illustration with no recovery path. Impact hint: major.
- **Evidence:** NN/g: [3 Guidelines for Search Engine "No Results" Pages](https://www.nngroup.com/articles/search-no-results-serp/) (2014) — state clearly, offer a path forward, don't mock; NN/g: [Search: Visible and Simple](https://www.nngroup.com/articles/search-visible-and-simple/) (2001) — nearly half give up after a failed first search; Cross-check: [Baymard: No Results Page](https://baymard.com/blog/no-results-page) (2019, updated 2025) — `agrees; adds that nearly 50% of sites fail at recovery and search tips alone are insufficient`; [Baymard: Search Query Types](https://baymard.com/blog/ecommerce-search-query-types) (2024, updated 2026) — `agrees: up to 66% of sites mishandle non-product queries`.
- **Confidence:** `consensus` (NN/g primary sources older than 2015; flag).

### NAV-15 Add filters only for attributes users actually decide on
- **Rule:** Provide filters (or full faceted navigation for very large sets) only for attributes that matter to users' decisions, and show result counts per value so users avoid zero-result combinations.
- **Why:** Each extra filter costs comprehension and metadata upkeep; filters on irrelevant dimensions add interaction cost without narrowing usefully.
- **Build:** Start from task research to pick attributes; simple filters for modest sets, facets for very large ones; show counts next to values; keep each facet's values consistent across categories.
- **Review check:** Filters on internal attributes users do not care about (for example content format when users decide by ingredient); values that produce zero results without warning. Impact hint: minor.
- **Evidence:** NN/g: [Filters vs. Facets: Definitions](https://www.nngroup.com/articles/filters-vs-facets/) (2014) — facets cost more; match user-relevant dimensions; NN/g: [Applying Filters: Batch vs Interactive](https://www.nngroup.com/articles/applying-filters/) (2016) — counts per option prevent zero results; Cross-check: [Apple HIG: Search fields](https://developer.apple.com/design/human-interface-guidelines/search-fields) — `agrees: scope bars filter among clearly defined categories; tokens filter by common terms`.
- **Confidence:** `consensus` (NN/g definition article older than 2015; flag).

### NAV-16 Match filter application timing to result speed
- **Rule:** Apply filters instantly only if results update in under 1 second; otherwise use an explicit Apply button or wait for 1–2 seconds of inactivity, and acknowledge each selection immediately.
- **Why:** Slow live updates interrupt users mid-selection and shift the layout under the pointer; batch application lets confident users set several criteria at once.
- **Build:** Exploratory browsing on fast data: interactive filters. Clear criteria or slow/mobile networks: batch with Apply. While updating, dim the results area and show one spinner rather than many item changes. Do not scroll to the top while the user is still in the filter panel; do scroll when results become sparse.
- **Review check:** Each checkbox triggers a multi-second reload; results jump while the user is still choosing; no loading indication after a filter change. Impact hint: major.
- **Evidence:** NN/g: [Applying Filters: Batch vs Interactive](https://www.nngroup.com/articles/applying-filters/) (2016) — under-1-second threshold, 1–2 s inactivity timer, dim plus spinner; Cross-check: [Apple HIG: Search fields](https://developer.apple.com/design/human-interface-guidelines/search-fields) — `nuance: Apple prefers starting search as the person types where possible, which assumes fast local results`.
- **Confidence:** `consensus`

### NAV-17 Show applied filters as a removable overview
- **Rule:** Display all currently applied filters together near the results, each removable in one action, with a Clear all control.
- **Why:** Users do not always remember which filters are active; without an overview they misread a narrowed list as the full catalog and struggle to undo selections.
- **Build:** Desktop: chip row above the results, above the filter sidebar, or under a horizontal filter bar. Mobile: horizontally scrolling chips with a visibly cut-off last chip plus a text count ("4 filters applied"), or 1–2 rows with "See all". Each chip has a large hit area and an "x"; removal does not reopen the filter panel. Avoid showing only a count like "Filter (3)".
- **Review check:** Active filters visible only inside a collapsed panel; only a count badge; removing a filter requires reopening the panel each time. Impact hint: major.
- **Evidence:** NN/g: not covered by the fetched NN/g filter articles; Cross-check: [Baymard: Display Applied Filters in an Overview](https://baymard.com/blog/how-to-design-applied-filters) (2020, updated 2026) — `primary source: 28% of sites lack it`; [Apple HIG: Search fields](https://developer.apple.com/design/human-interface-guidelines/search-fields) — `agrees: tokens make active filter terms visible and editable as single items`.
- **Confidence:** `no-nngroup` — Baymard and Apple agree; no NN/g source found, so the rule is strong but outside the NN/g corpus.

### NAV-18 Make the default sort representative and the sort labels plain
- **Rule:** Default list order should surface the breadth of the result set (a relevance or curated sort), sort options should match what users compare in that category, and labels should name the method plainly.
- **Why:** Users judge the whole selection from the first screen; a skewed default (price, alphabetical, best-selling) makes them think the range is narrower than it is.
- **Build:** Default "Relevance" or "Featured" that ensures every major type appears in about the first 20 items on desktop and 10 on mobile. Offer category-specific sorts where meaningful. Avoid "Popular" as a label (users read it as best-selling). In data tables, show the current sort column and direction.
- **Review check:** Default sort by price or A–Z on a heterogeneous list; ambiguous sort labels; no indication of current sort. Impact hint: minor.
- **Evidence:** NN/g: no NN/g sorting article found (nngroup.com/articles/sorting-tables returned 404); Cross-check: [Baymard: Default Sort Type](https://baymard.com/blog/default-sort-type) (2021) — `primary source for the rule`.
- **Confidence:** `no-nngroup` — a single non-NN/g source (Baymard); never cite it as `consensus`.
- **Exceptions:** Chronological feeds, ledgers and logs, where date order is the user's expectation.

### NAV-19 Choose pagination, load more or infinite scroll by task, and show counts
- **Rule:** Use pagination (or Load more) when users seek specific items, compare across a list or return to it; reserve automatic infinite scroll for homogeneous browse-without-goal feeds; always show total and loaded counts and restore scroll position on Back.
- **Why:** Page numbers act as landmarks and keep the footer reachable; infinite scroll lowers interaction cost for aimless browsing but hides the end, the footer and the user's place.
- **Build:** Huge catalogs: classic pagination. Small to medium lists (NN/g: infinite loading suits typically fewer than 40 items per load): Load more button with "Viewing 40 of 333" and hide the button when all are loaded. Pagination UI: current page, at least one neighbor each side, first and last, ellipses for gaps; on small screens current, previous, next, first, last; hide Previous on page 1 and Next on the last page; never show pagination for a single page. Return users to the same spot after viewing an item.
- **Review check:** Infinite scroll on search results or a comparison list; footer unreachable; no item counts; Back from a detail page resets to the top of page 1; keyboard focus lost when items auto-load. Impact hint: major.
- **Evidence:** NN/g: [Infinite Scrolling: When to Use It, When to Avoid It](https://www.nngroup.com/articles/infinite-scrolling-tips/) (2022) — task-based choice, load-more counts; NN/g: [Alternatives to Pagination on Product-Listing Pages](https://www.nngroup.com/articles/alternatives-pagination-listing-pages/) (2022) — counts, fewer than 40 items, restore position; Cross-check: [GOV.UK Pagination](https://design-system.service.gov.uk/components/pagination/) — `conflicts: GOV.UK says not to use auto-loading infinite scroll at all because of keyboard problems; agrees on page-number display`.
- **Confidence:** `contested` (see Conflicts).
- **Exceptions:** Linear journeys such as forms use Continue and Back, not pagination (GOV.UK Pagination).

### CNT-01 Put the conclusion first in every page, section, paragraph and label
- **Rule:** Lead with the main point (inverted pyramid) and front-load the information-carrying words in headings, paragraphs, list items, links and labels.
- **Why:** Users scan; GOV.UK cites users reading only 20–28% of a page, and eye tracking shows first lines and the first words of lines receive the most fixations.
- **Build:** First two paragraphs carry the key facts; each paragraph opens with its most important sentence; headings start with the keyword ("Apply for a licence", not "How you can apply"); menu labels left-aligned and keyword-first; trim from the bottom when cutting.
- **Review check:** Pages that open with background, history or welcome text; headings such as "Introduction" or "Overview"; list items that all start with the same words. Impact hint: major.
- **Evidence:** NN/g: [Inverted Pyramid: Writing for Comprehension](https://www.nngroup.com/articles/inverted-pyramid/) (2018) — lead with the conclusion, front-load every element; NN/g: [F-Shaped Pattern of Reading on the Web](https://www.nngroup.com/articles/f-shaped-pattern-reading-web-content/) (2017, reviewed 2026) — most important points in first two paragraphs, keyword-first headings; Cross-check: [GOV.UK: Create a clear structure](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-structure/) — `agrees`; [Apple HIG: Writing](https://developer.apple.com/design/human-interface-guidelines/writing) — `agrees: put the most important information first`.
- **Confidence:** `consensus`

### CNT-02 Format text for layer-cake scanning
- **Rule:** Break content into sections with descriptive headings, short paragraphs, bulleted or numbered lists and highlighted keywords so users can scan headings and dive into the right section.
- **Why:** The layer-cake pattern (reading headings, then the relevant section) is the most effective scanning pattern; dense unformatted text forces the inefficient F-pattern, so users miss content.
- **Build:** Descriptive headings that work without surrounding text (no "Introduction", no questions as headings per GOV.UK); headings visually distinct from body; paragraphs of at most 5 sentences (GOV.UK) and one idea each; bulleted lists; bold sparingly for key terms; content must still make sense with headings removed.
- **Review check:** Walls of text over about 5 sentences; headings that are clever rather than descriptive; heading styles barely distinguishable from body text. Impact hint: major.
- **Evidence:** NN/g: [Text Scanning Patterns: Eyetracking Evidence](https://www.nngroup.com/articles/text-scanning-patterns-eyetracking/) (2019) — layer-cake most effective, F-pattern least; NN/g: [F-Shaped Pattern](https://www.nngroup.com/articles/f-shaped-pattern-reading-web-content/) (2017) — causes and antidotes; Cross-check: [GOV.UK: Create a clear structure](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-structure/) — `agrees; adds no questions as headings`; [GOV.UK: Use clear language](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-language/) — `agrees: paragraphs of no more than 5 sentences`.
- **Confidence:** `consensus`

### CNT-03 Write in plain language at a reachable reading level
- **Rule:** Use short common words, active voice and short sentences, targeting roughly 6th–8th grade for general audiences and no higher than about 12th grade for specialists.
- **Why:** Plain language lowers cognitive load for everyone, including experts, non-native readers and stressed users; text above 12th grade costs effort even for highly educated readers.
- **Build:** Sentences of about 15–20 words (NN/g); split any over 25 words (GOV.UK). Active voice by default. Short words ("buy" not "purchase", "help" not "assist"). Explain specialist terms on first use, or keep the field's jargon only if the audience truly shares it. Cut filler and hedges ("may be able to"). Check with a readability tool (Flesch-Kincaid), but validate comprehension with users (tasks, Cloze tests).
- **Review check:** Sentences over 25 words; passive constructions hiding the actor ("the form must be submitted"); nominalizations ending in -ion/-ment; unexplained acronyms; readability score above grade 12. Impact hint: major.
- **Evidence:** NN/g: [The Myth of Plain Language / Plain Language for Experts](https://www.nngroup.com/articles/plain-language-experts/) (2017) — experts want plain language too; 6th–8th grade general, 10th–12th experts; 15–20-word sentences; NN/g: [Legibility, Readability, and Comprehension](https://www.nngroup.com/articles/legibility-readability-comprehension/) (2015) — 8th grade consumers, about 12th grade B2B, active voice; Cross-check: [GOV.UK: Use clear language](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-language/) — `agrees: plain English mandatory, split sentences over 25 words, active voice`; [Apple HIG: Writing](https://developer.apple.com/design/human-interface-guidelines/writing) — `agrees: simple plain language, no jargon`.
- **Confidence:** `consensus`
- **Exceptions:** Expert tools may use domain terms the audience verifiably shares; legal text that must be quoted verbatim (add a plain summary).

### CNT-04 Use the users' vocabulary in labels and navigation
- **Rule:** Label navigation, tabs, categories and commands with familiar, specific words users would use or search for; avoid branded, invented, cute or vague terms.
- **Why:** Information scent depends on the label matching the user's goal; unfamiliar or vague labels make users guess, backtrack or give up.
- **Build:** Pull terms from search logs, support tickets and card sorts. No "Solutions", "Resources", "Misc" catch-alls. Product brand names only where users know them (main menu, Help). Labels must make sense without surrounding context (small screens hide context).
- **Review check:** Top nav with internal codenames; tabs named with marketing slogans; categories like "More" or "Stuff". Impact hint: major.
- **Evidence:** NN/g: [Information Scent: How Users Decide Where to Go Next](https://www.nngroup.com/articles/information-scent/) (2020) — specific, self-explanatory labels without jargon or branded terms; NN/g: [Menu-Design Checklist](https://www.nngroup.com/articles/menu-design/) (2024) — clear, specific, familiar wording; NN/g: [UI Copy: UX Guidelines for Command Names and Keyboard Shortcuts](https://www.nngroup.com/articles/ui-copy/) (2019) — limit branded terms; Cross-check: [GOV.UK: Use clear language](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-language/) — `agrees: use words users know and search for`; [Apple HIG: Writing](https://developer.apple.com/design/human-interface-guidelines/writing) — `agrees: keep a list of common terms and use them consistently`.
- **Confidence:** `consensus`

### CNT-05 Write link text that predicts the destination on its own
- **Rule:** Make every link's text describe its destination, front-load the keyword within the first two words, keep it unique per destination, and never use bare "click here", "read more" or "learn more".
- **Why:** Eye tracking shows people mostly read the first two words of a link; screen-reader users often hear links out of context; identical generic links force extra clicks to discover destinations.
- **Build:** Use the destination page title for informational links; start task links with a verb ("Apply for…"); if "Learn more" stays, qualify it ("Learn more about pricing") or make the preceding heading the link. Say when a link opens a file (format and size) or leaves the site. Avoid one-word links unless the word is long (GOV.UK: at least three syllables). Put links in context rather than in "Further reading" piles.
- **Review check:** Multiple "Learn more" or "Read more" links on one page; links whose text differs from the destination title with no reason; PDFs linked without format and size; same text pointing to different URLs. Impact hint: major (critical for screen-reader users when every link is generic).
- **Evidence:** NN/g: [Writing Hyperlinks: Salient, Descriptive, Start with Keyword](https://www.nngroup.com/articles/writing-links/) (2014) — first two words, unique, no "click here"; NN/g: ["Learn More" Links: You Can Do Better](https://www.nngroup.com/articles/learn-more-links/) (2015) — three alternatives; NN/g: [Information Scent](https://www.nngroup.com/articles/information-scent/) (2020); Cross-check: [GOV.UK: Add links](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/add-links/) — `agrees`; [Apple HIG: Writing](https://developer.apple.com/design/human-interface-guidelines/writing) — `agrees: avoid "Click here"; its example of a qualified "Learn more about …" matches NN/g's alternative`.
- **Confidence:** `consensus`

### CNT-06 Label buttons and commands with a specific verb
- **Rule:** Label actions with a specific verb (plus object when needed) in 2–4 words, and replace generic "OK", "Yes/No" or "Submit" in confirmations with the action's name.
- **Why:** Users act on the button text without reading the dialog body; a generic label invites choosing the wrong option.
- **Build:** "Delete project" / "Keep project", "Send", "Save draft". Drop articles. Toggle commands name the resulting state ("Hide tab bar" when shown). Adjectives for formatting states (Bold, Italic). Append an ellipsis when the command needs more input before running. In multi-step flows pick one pattern (Get started → Continue/Next → Done) and keep it. Add tooltips to icon buttons.
- **Review check:** Dialogs with OK/Cancel for destructive actions; "Submit" on every form; cute labels ("Let's go!", "Sounds good"); the same flow mixing Next and Continue. Impact hint: major for destructive confirmations, minor otherwise.
- **Evidence:** NN/g: [UI Copy: UX Guidelines for Command Names and Keyboard Shortcuts](https://www.nngroup.com/articles/ui-copy/) (2019) — 2–4 words, verbs, no OK in confirmations, ellipses; Cross-check: [Apple HIG: Writing](https://developer.apple.com/design/human-interface-guidelines/writing) — `agrees: almost always use a verb, "Send" beats a cute label, consistent Continue/Next/Done`.
- **Confidence:** `consensus`

### CNT-07 Keep terminology and label positions consistent
- **Rule:** Use one term per concept and one label and position per command across the product, documented in a shared word list.
- **Why:** Different words for the same thing make users suspect different functions; consistent patterns build recognition and speed.
- **Build:** Maintain a glossary of UI terms; same command name in menus, buttons and shortcuts; add a noun when the verb alone is ambiguous ("Draw table"); one capitalization style per element type (see CNT-11); use the right device verb ("tap" on touch, "click" with a pointer).
- **Review check:** "Remove", "Delete" and "Discard" used for the same action; the same feature called "Workspace" and "Project" on different screens. Impact hint: minor.
- **Evidence:** NN/g: [UI Copy](https://www.nngroup.com/articles/ui-copy/) (2019) — same label and position wherever a command appears; NN/g: [Mega Menus Work Well](https://www.nngroup.com/articles/mega-menus-work-well/) (2017) — duplicates make users wonder whether items differ; Cross-check: [Apple HIG: Writing](https://developer.apple.com/design/human-interface-guidelines/writing) — `agrees: build language patterns, keep a list of common terms`.
- **Confidence:** `consensus`

### CNT-08 Write error messages that state the problem and the fix without blame
- **Rule:** Place each error next to its cause and say, in plain words, what went wrong and exactly how to fix it, without blaming the user, joking or using codes.
- **Why:** Users must connect the message to the field and know the next action; blame and humor add frustration, especially on repeated errors.
- **Build:** Specific per failure (empty, too long, wrong format): "Enter your first name", "Name must be 35 characters or less", "Choose a password with at least 8 characters". Match the field label's wording. Keep user input; never clear fields. Severity-appropriate presentation (modal only for serious errors). Do not validate exploratory actions too early. Avoid: "invalid", "illegal", "forbidden", "you forgot", "oops", "sorry", "please" (GOV.UK), "we" (Apple), "An error occurred", "This field is required". Show error codes only as secondary diagnostic detail. Do not use an error message for ineligibility or outages users cannot fix; give those their own explanatory page.
- **Review check:** Generic "Something went wrong"; "Invalid input"; message only at the top of a long form; fields cleared after error; red color as the only signal. Impact hint: major (critical when the message gives no way to recover).
- **Evidence:** NN/g: [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023) — visibility, specific problem, remedy, no blame, no humor, keep input; Cross-check: [GOV.UK Error message](https://design-system.service.gov.uk/components/error-message/) — `agrees; adds banned words and label-matching`; [Apple HIG: Writing](https://developer.apple.com/design/human-interface-guidelines/writing) — `agrees: close to the problem, no blame, no "oops", avoid "we"`.
- **Confidence:** `consensus`
- **Exceptions:** Error codes are appropriate in developer tools when they aid diagnosis, alongside the plain message.

### CNT-09 Make titles and headings specific and understandable out of context
- **Rule:** Write page titles and headlines that are specific, keyword-first and unique, and that still make sense when shown alone (tabs, search results, feeds).
- **Why:** Titles are often read in isolation; vague or duplicate titles hurt orientation and findability, especially for screen-reader and cognitively impaired users.
- **Build:** Page `<title>` about 40–60 characters (NN/g) and at most 65 including spaces (GOV.UK); each unique; strip leading articles and repeated ideas; active verb for task pages ("Submit…"), participle for guidance about a task done elsewhere ("Submitting…"); expand uncommon abbreviations; no clickbait.
- **Review check:** Every page titled with the product name only; duplicate titles across pages; titles over 65 characters truncating the key term. Impact hint: minor.
- **Evidence:** NN/g: [Microcontent: How to Write Headlines, Page Titles, and Subject Lines](https://www.nngroup.com/articles/microcontent-how-to-write-headlines-page-titles-and-subject-lines/) (2017) — work out of context, front-load, 40–60 characters; Cross-check: [GOV.UK: Write clear titles](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-titles/) — `nuance: 65 characters or fewer, unique, search terms first`.
- **Confidence:** `consensus` (character ranges differ slightly).

### CNT-10 Cut every word the task does not need, and drop promotional tone
- **Rule:** Publish only what users need for the task, in neutral objective language, cutting filler, marketing hyperbole and duplicated summaries.
- **Why:** In NN/g's early study, concise text was 58% more usable, objective text 27%, and the combined concise-scannable-objective version 124%; hype forces readers to filter claims from facts.
- **Build:** Start from a stated user need; remove welcome text, mission statements and "we are excited to"; prefer facts and numbers; for audiences over 50, NN/g suggests cutting about 11% more words; on mobile be briefer still. Don't repeat the summary in the first paragraph (GOV.UK).
- **Review check:** Marketing adjectives in app UI ("powerful", "seamless"); onboarding copy longer than the task; paragraphs restating the heading. Impact hint: minor.
- **Evidence:** NN/g: [How Users Read on the Web](https://www.nngroup.com/articles/how-users-read-on-the-web/) (1997) — scanning and the 58/47/27/124% results (old; flag); NN/g: [Best Font for Online Reading: No Single Answer](https://www.nngroup.com/articles/best-font-for-online-reading/) (2022) — cut about 11% more words for older audiences; Cross-check: [GOV.UK: Meet user needs](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/meet-user-needs/) — `agrees: publish only what meets the need`; [Apple HIG: Writing](https://developer.apple.com/design/human-interface-guidelines/writing) — `agrees: if you can use fewer words, do`.
- **Confidence:** `consensus` (primary NN/g data older than 2015; flag).

### CNT-11 Choose one capitalization style per element type and avoid all caps for reading
- **Rule:** Pick sentence case or title case per UI element type and apply it everywhere; do not set labels, headings or body text longer than a short word or two in all caps.
- **Why:** All caps reduces legibility for longer strings; inconsistent casing looks careless and makes equal items look unequal.
- **Build:** Default to sentence case for headings, buttons and accordion headings (GOV.UK), or a documented title-case rule (Apple allows either if consistent). Tab labels not in all caps. Uppercase only for very short tags or acronyms.
- **Review check:** Mixed Title Case and Sentence case among sibling buttons; all-caps tab labels or headings; `text-transform: uppercase` on multi-word labels. Impact hint: minor.
- **Evidence:** NN/g: [Tabs, Used Right](https://www.nngroup.com/articles/tabs-used-right/) (2024) — avoid all-caps labels, consistent case; NN/g: [Typography for Glanceable Reading: Bigger Is Better](https://www.nngroup.com/articles/glanceable-fonts/) (2017) — don't use all caps for longer passages, titles or subheadings; Cross-check: [Apple HIG: Writing](https://developer.apple.com/design/human-interface-guidelines/writing) — `agrees: choose a style per element type and apply consistently`; [Butterick: Summary of Key Rules](https://practicaltypography.com/summary-of-key-rules.html) — `agrees: all caps only for less than one line`.
- **Confidence:** `consensus`
- **Exceptions:** NN/g's glanceable-reading study found single uppercase words read faster at a glance than lowercase; short status words on dashboards or wearables may use caps.

### VIS-01 Build one clear visual hierarchy with few, distinct levels
- **Rule:** Signal importance with a small set of contrasting levels (no more than three type sizes, two weights, two or three text colors) and make the single most important element per view dominate.
- **Why:** Users judge importance from scale, contrast and grouping before reading; too many competing levels flatten the hierarchy and spread attention.
- **Build:** NN/g starting values: body about 14–16px, subheads 18–22px, headers up to 32px; at most two large elements per view. Create hierarchy with weight and color (de-emphasize secondary text with a lighter gray rather than shrinking it), not size alone. Run a squint or blur test (NN/g used 5, 10 and 20px blur) on a render with real content; the intended focal point must survive the blur.
- **Review check:** Five or more distinct font sizes on one screen; several elements competing as the largest or most saturated; blurred screenshot shows an unintended focal point (a decorative image, a secondary banner). Impact hint: major when the primary action or content is not the focal point, minor otherwise.
- **Evidence:** NN/g: [Visual Hierarchy in UX: Definition](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/) (2021) — three sizes, two large elements, squint test; NN/g: [The Dos and Don'ts of Pairing Typefaces](https://www.nngroup.com/articles/pairing-typefaces/) (2022) — weight contrast beats size-only hierarchy; Cross-check: [Refactoring UI: 7 Practical Tips for Cheating at Design](https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886) (2018) — `agrees: hierarchy via color and weight, 2–3 text colors, 2 weights`; [Apple HIG: Typography](https://developer.apple.com/design/human-interface-guidelines/typography) — `agrees: adjust weight, size and color to show hierarchy`.
- **Confidence:** `consensus` (the 14–16px body figure is contested; see VIS-04).

### VIS-02 Group with spacing: tighter inside a group than between groups
- **Rule:** Make the space between related elements clearly smaller than the space separating unrelated groups, and re-check groupings at every breakpoint.
- **Why:** Proximity is read as relatedness before anything else; wrong spacing creates false groups that hide controls or detach labels from their content.
- **Build:** Heading closer to its own section than to the previous one; label closer to its field than to the next field; tab list touching its panel; extra space before a functionally different control (search vs nav links). Prefer spacing and subtle background changes over borders to separate groups. Use a spacing scale (multiples of 8px, see VIS-03).
- **Review check:** Equal spacing above and below headings; an "Add" button clustered with "Save as draft" and "Cancel"; on mobile, stacked columns separate related links. Impact hint: minor (major when it hides a primary control).
- **Evidence:** NN/g: [Proximity Principle in Visual Design](https://www.nngroup.com/articles/gestalt-proximity/) (2020) — within vs between group spacing, false groups, breakpoints; NN/g: [Tabs, Used Right](https://www.nngroup.com/articles/tabs-used-right/) (2024) — connect tab to panel; Cross-check: [Refactoring UI: 7 Practical Tips](https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886) (2018) — `agrees: use fewer borders, separate with spacing or background`.
- **Confidence:** `consensus`

### VIS-03 Lay out on a responsive grid and spacing scale
- **Rule:** Align content to a column grid that reduces columns at smaller breakpoints, keeps gutters empty, and uses spacing values from one scale.
- **Why:** Consistent alignment makes relationships and scanning paths predictable and keeps layouts coherent across screen sizes.
- **Build:** NN/g: 12 columns on desktop, 4 on mobile, percentage column widths, fixed gutters that change per breakpoint, values in multiples of 8px. Keep main reading content in a narrower column (GOV.UK: two-thirds column for main content; default max page width 1020px). Design for small screens first, then widen.
- **Review check:** Elements aligned to arbitrary offsets; content placed in gutters; text column spanning a full wide viewport; ad-hoc spacing values (13px, 22px, 37px). Impact hint: minor.
- **Evidence:** NN/g: [Using Grids in Interface Designs](https://www.nngroup.com/articles/using-grids-in-interface-designs/) (2022) — 12/4 columns, 8px multiples, empty gutters; Cross-check: [GOV.UK Layout](https://design-system.service.gov.uk/styles/layout/) — `agrees; nuance: main content always in two-thirds width to cap line length`.
- **Confidence:** `consensus`

### VIS-04 Set body text large enough for comfortable reading and never below platform minimums
- **Rule:** Set web body text at 16px or larger (GOV.UK uses 19px; Butterick 15–25px), iOS body at the 17pt default and macOS at 13pt, and never go below platform minimums (iOS 11pt, macOS 10pt).
- **Why:** Visual acuity declines with age; NN/g's 2022 review found reading speed drops about 1.5 words per minute per year of age, and larger text is recognized faster at a glance.
- **Build:** CSS: `font-size: 1rem` minimum for body (do not lock with px if users scale), larger for long-form reading. Use platform text styles that support Dynamic Type / user font scaling; use larger sizes when a custom font has thin strokes; glanceable content (notifications, dashboards) larger still and non-condensed.
- **Review check:** Body text under 16px on web or under 17pt on iOS; any text under 11pt iOS / 10pt macOS; light or thin weights at small sizes. Impact hint: major.
- **Evidence:** NN/g: [Visual Hierarchy in UX](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/) (2021) — about 14–16px body; NN/g: [Legibility, Readability, and Comprehension](https://www.nngroup.com/articles/legibility-readability-comprehension/) (2015) — reasonably large default, let users resize; NN/g: [Best Font for Online Reading](https://www.nngroup.com/articles/best-font-for-online-reading/) (2022) — age effect; Cross-check: [Butterick: Point Size](https://practicaltypography.com/point-size.html) — `conflicts with NN/g's 14px floor: 15–25px for web`; [GOV.UK Type scale](https://design-system.service.gov.uk/styles/type-scale/) — `conflicts: body 19px, smallest body 16px`; [Apple HIG: Typography](https://developer.apple.com/design/human-interface-guidelines/typography) — `agrees on platform defaults and minimums`.
- **Confidence:** `contested` on the exact web floor; the rule takes the stricter 16px floor shared by Butterick and GOV.UK.

### VIS-05 Limit line length and give lines room
- **Rule:** Keep body text lines between about 45 and 90 characters (target 50–75) and set line height around 1.2–1.5 times the font size.
- **Why:** Long lines make the eye lose the start of the next line and tire readers (Baymard saw fatigue at 100+ characters); very short lines break phrases.
- **Build:** Constrain text containers, for example `max-width: 70ch` (Baymard) or a two-thirds column (GOV.UK, no more than about 75 characters). Butterick's check: two to three lowercase alphabets per line. Line height 120–145% (Butterick); 1.5 meets WCAG 1.4.8 text spacing (Baymard). Re-check at every viewport width, since responsive layouts often stretch lines on wide screens. Avoid tight leading for three or more lines (Apple).
- **Review check:** Paragraph text spanning a full 1440px+ container; lines over about 90 characters; `line-height: 1` on paragraphs. Impact hint: minor (major for long-form reading products).
- **Evidence:** NN/g: no NN/g line-length article found in this pass; Cross-check: [Butterick: Line Length](https://practicaltypography.com/line-length.html) — `45–90 characters`; [Baymard: Readability: The Optimal Line Length](https://baymard.com/blog/line-length-readability) (2022) — `50–75 characters, 100+ fatigues users`; [GOV.UK Layout](https://design-system.service.gov.uk/styles/layout/) — `no more than about 75 characters`; [Apple HIG: Typography](https://developer.apple.com/design/human-interface-guidelines/typography) — `agrees on leading`.
- **Confidence:** `no-nngroup` — Butterick, Baymard and GOV.UK agree; no NN/g source was fetched.

### VIS-06 Give text and its background strong contrast
- **Rule:** Meet at least 4.5:1 contrast for normal text and 3:1 for large text (at least 18pt, or 14pt bold, about 24px / 18.5px), and avoid light-gray-on-gray styling.
- **Why:** Low contrast cuts legibility, makes controls look disabled or invisible, and excludes low-vision and older users and anyone in glare.
- **Build:** Check every text token against its actual background, including text on images, colored panels and dark mode. Use a darker tint of the background hue for secondary text on colored backgrounds rather than gray. Thin weights need more than the minimum. Do not round ratios (4.49:1 fails).
- **Review check:** Placeholder-gray body text; gray text on colored buttons; nav link color close to nav background; any measured ratio under 4.5:1 for body text. Impact hint: major (critical when essential text is unreadable).
- **Evidence:** NN/g: [Low-Contrast Text Is Not the Answer](https://www.nngroup.com/articles/low-contrast/) (2015) — low contrast hurts legibility and discoverability; check with contrast tools; NN/g: [Menu-Design Checklist](https://www.nngroup.com/articles/menu-design/) (2024) — link text must contrast with its background; Cross-check: [W3C Understanding SC 1.4.3 Contrast (Minimum)](https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum) — `agrees; source of the 4.5:1 / 3:1 numbers`; [Refactoring UI: 7 Practical Tips](https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886) (2018) — `agrees: avoid gray text on colored backgrounds`.
- **Confidence:** `consensus`
- **Exceptions:** Disabled controls, pure decoration and logotypes are exempt from the WCAG ratio (but disabled controls still need to be recognizable).

### VIS-07 Use one body typeface and avoid thin or decorative faces for reading
- **Rule:** Set all body text in one legible typeface, add at most one contrasting face for display headings, and avoid ultralight, thin, light, condensed or decorative faces for UI and body text.
- **Why:** Typeface choice changed reading speed by up to 35% even among legible fonts; multiple or decorative faces blur hierarchy and slow reading.
- **Build:** One family with Regular/Bold (and italics); a decorative face only for the main header, paired with a neutral face. Prefer Regular, Medium, Semibold or Bold weights; check 1/I/l distinctness for codes and IDs; confirm language coverage. Test faces with older users if they are in the audience.
- **Review check:** Two different families in body copy; decorative or script font in paragraphs; weight 100–300 in UI labels; condensed face in notifications. Impact hint: minor (major if body text is decorative or thin).
- **Evidence:** NN/g: [The Dos and Don'ts of Pairing Typefaces](https://www.nngroup.com/articles/pairing-typefaces/) (2022) — one body face, decorative only for headers; NN/g: [Best Font for Online Reading](https://www.nngroup.com/articles/best-font-for-online-reading/) (2022) — 35% speed spread, test with older readers; Cross-check: [Apple HIG: Typography](https://developer.apple.com/design/human-interface-guidelines/typography) — `agrees: minimize typefaces, avoid Ultralight/Thin/Light`; [Refactoring UI: 7 Practical Tips](https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886) (2018) — `agrees: avoid very light weights for UI text`.
- **Confidence:** `consensus`

### VIS-08 Let text scale without breaking layout or hierarchy
- **Rule:** Support user text scaling (browser zoom, Dynamic Type, OS font size) so that text grows without truncation, overlap or loss of hierarchy.
- **Why:** Users who need larger text are often the ones who most need the content; fixed-size layouts truncate or overlap at large settings.
- **Build:** Use relative units (rem/em) and platform text styles; let labels wrap to as many lines as needed; switch inline layouts to stacked and reduce columns at large sizes; scale meaningful icons with text; keep primary elements near the top at every size.
- **Review check:** Truncated labels or overlapping elements at 200% browser zoom or the largest accessibility text size; hard-coded pixel heights on text containers. Impact hint: major.
- **Evidence:** NN/g: [Legibility, Readability, and Comprehension](https://www.nngroup.com/articles/legibility-readability-comprehension/) (2015) — allow users to change font size; Cross-check: [Apple HIG: Typography](https://developer.apple.com/design/human-interface-guidelines/typography) — `agrees: adapt layout to all font sizes, minimize truncation, stack at large sizes`.
- **Confidence:** `consensus`

### VIS-09 Use a restrained palette with fixed meanings, and never color alone
- **Rule:** Use a small set of hues with one meaning each (one accent reserved for primary actions, one for errors), and pair every color-coded meaning with text, an icon or a shape.
- **Why:** Reusing a color for different meanings breaks learned associations; color-only cues fail for color-blind users and in glare; color meanings also vary across cultures.
- **Build:** NN/g: about three colors in a 60-30-10 split (neutral dominant, neutral secondary, accent for the main call to action). Build a fixed scale of tints per hue (Refactoring UI: 8–10 grays, 5–10 shades per color) rather than generating shades ad hoc. Errors: red plus icon plus text. Gray buttons read as disabled, so do not style enabled actions gray. Validate any cultural color meaning with users.
- **Review check:** Brand color used both for links and non-interactive headings; status conveyed by colored dot only; several unrelated accent colors on one screen; enabled buttons in gray. Impact hint: major when meaning is color-only, minor otherwise.
- **Evidence:** NN/g: [Using Color to Enhance Your Design](https://www.nngroup.com/articles/color-enhance-design/) (2021) — three colors, 60-30-10, consistent meaning, test for color blindness; NN/g: [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023) — don't rely on color alone for errors; Cross-check: [Apple HIG: Color](https://developer.apple.com/design/human-interface-guidelines/color) — `agrees: one meaning per color, never color alone, cultural variation`; [Refactoring UI: Building Your Color Palette](https://www.refactoringui.com/previews/building-your-color-palette) — `nuance: a usable system needs many shades of few hues, more than "three colors" suggests`.
- **Confidence:** `consensus`

### VIS-10 Follow the system light/dark setting and design dark mode deliberately
- **Rule:** Mirror the operating system's appearance setting by default, and provide dark-mode colors that keep contrast, avoid saturated hues on dark backgrounds, and keep layer separation visible.
- **Why:** Users expect appearance to be set once at OS level; dark backgrounds swallow thin fonts and thin dividers, and saturated colors vibrate on dark.
- **Build:** `prefers-color-scheme` / platform dynamic colors by default; optional in-app override. Supply light, dark and increased-contrast variants for each custom color. In dark mode: desaturate accents, avoid thin weights, use lighter surfaces for elevated layers (darkest at the bottom), replace hairline gray dividers with surface contrast. Re-check WCAG ratios in both modes.
- **Review check:** App ignores OS dark mode; dark mode only via buried setting; pure-saturated brand color text on near-black; dividers invisible in dark mode. Impact hint: minor (major when text fails contrast in one mode).
- **Evidence:** NN/g: [Dark Mode: How Users Think About It and Issues to Avoid](https://www.nngroup.com/articles/dark-mode-users-issues/) (2023) — mirror OS setting, saturated colors and thin fonts fail on dark; Cross-check: [Apple HIG: Color](https://developer.apple.com/design/human-interface-guidelines/color) — `agrees: colors must work in light, dark and increased contrast`.
- **Confidence:** `consensus`
- **Exceptions:** Reading and video apps used in the dark may justify a prominent in-app toggle (NN/g 2023).

### VIS-11 Use simple, standard, consistent icons
- **Rule:** Prefer conventional platform icons, draw custom ones as simple schematic shapes in one consistent style and size family, use each icon for one meaning only, and test unfamiliar icons for recognition.
- **Why:** Recognition depends on familiarity and simplicity; the same glyph (heart, star) means different things across products, and scaled-up small icons look crude.
- **Build:** Use the platform set (SF Symbols, Material Symbols) first; for custom icons research competitor usage and test recognizability and memorability; do not enlarge icons drawn for 16–24px (place them in a shape or use a set drawn for large sizes); keep visual weight consistent; pair with labels per NAV-04.
- **Review check:** Mixed outline and filled styles without meaning; one icon used for two actions; upscaled pixel icons; novel metaphors with no label. Impact hint: minor.
- **Evidence:** NN/g: [Icon Usability](https://www.nngroup.com/articles/icon-usability/) (2014) — few universal icons, keep simple, test (older than 2015; flag); Cross-check: [Apple HIG: Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) — `agrees: use SF Symbols for familiar, scalable icons`; [Refactoring UI: 7 Practical Tips](https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886) (2018) — `agrees: don't scale up small icons`.
- **Confidence:** `consensus`

### VIS-12 Use images that carry information, not decoration
- **Rule:** Include images only when they show task-relevant content (the actual product, real people, the real place, a diagram), and make enlargements substantially bigger than the thumbnail.
- **Why:** Eye tracking shows users scrutinize information-carrying images and ignore generic stock and decorative imagery; unrepresentative images also weaken information scent.
- **Build:** Real team photos over stock models; detailed product shots that support comparison; category images that typify the category; enlargements at least twice the size of the original; large hero images must not push the task below the fold; diagrams where they explain better than text. Provide alt text that states the information (sibling accessibility file covers alt text in depth).
- **Review check:** Stock photography heroes on app screens; category thumbnails that don't represent the category; "enlarged" image only marginally larger; hero image pushing the primary action off the first viewport. Impact hint: minor.
- **Evidence:** NN/g: [Photos as Web Content](https://www.nngroup.com/articles/photos-as-web-content/) (2010, reviewed 2026) — information-carrying images get attention, enlargements at least twice as big; NN/g: [Information Scent](https://www.nngroup.com/articles/information-scent/) (2020) — images should clearly represent their content; NN/g: [Legibility, Readability, and Comprehension](https://www.nngroup.com/articles/legibility-readability-comprehension/) (2015) — use pictures where they explain more clearly.
- **Confidence:** `nngroup-only` (primary article older than 2015 though reviewed in 2026; no independent cross-check fetched).

### VIS-13 Make links and interactive text look interactive, and keep static text from looking clickable
- **Rule:** Style inline links distinctly from body text (underline and/or a dedicated link color used for nothing else), and do not give non-interactive text the link color or underline.
- **Why:** Users rely on visual signifiers to know what is clickable; a link color reused for static headings creates false affordances, and color-only links fail for color-blind users in body text.
- **Build:** Inline body links: underlined (Butterick accepts underlines for web links) in the link color; nav links may drop the underline if their placement signals interactivity. Never underline non-links. Maintain visited and focus states.
- **Review check:** Body links distinguished by color alone; headings in the brand link color that are not links; underlined non-links. Impact hint: minor (major when links are undiscoverable).
- **Evidence:** NN/g: [Writing Hyperlinks](https://www.nngroup.com/articles/writing-links/) (2014) — underlined blue text remains the clearest link signifier (older than 2015; flag); Cross-check: [Apple HIG: Color](https://developer.apple.com/design/human-interface-guidelines/color) — `agrees: don't reuse the interactive color for noninteractive text`; [Butterick: Summary of Key Rules](https://practicaltypography.com/summary-of-key-rules.html) — `agrees: underlining acceptable for web links only`.
- **Confidence:** `consensus`

### VIS-14 Style actions by importance: one emphasized primary action per view
- **Rule:** Give each view at most one visually dominant primary action (filled, accent color), render secondary actions with lower emphasis (outline or subtle fill) and tertiary ones as links.
- **Why:** When every button is loud, none stands out and users hesitate; reserving the accent color for the primary action directs attention to the expected next step.
- **Build:** Accent fill only on the primary action (NN/g 60-30-10 puts the 10% accent there); outlines for secondary; text buttons for tertiary; destructive actions get bold red only when they are the primary action, otherwise a quieter style with a confirmation; don't apply accent backgrounds to multiple controls in a toolbar.
- **Review check:** Two or more filled accent buttons side by side; destructive action styled as the default; primary action indistinguishable from secondary. Impact hint: major when the primary path is ambiguous, minor otherwise.
- **Evidence:** NN/g: [Using Color to Enhance Your Design](https://www.nngroup.com/articles/color-enhance-design/) (2021) — accent for the most important element such as the primary CTA; NN/g: [Visual Hierarchy in UX](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/) (2021) — limit large or high-contrast elements; Cross-check: [Refactoring UI: 7 Practical Tips](https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886) (2018) — `agrees: primary solid, secondary outline, tertiary link`; [Apple HIG: Color](https://developer.apple.com/design/human-interface-guidelines/color) — `agrees: color only the primary action's background, not multiple controls`.
- **Confidence:** `consensus`

## Conflicts and nuances
- **Navigation labels (icon-only):** NN/g and Apple require visible labels on all tabs; Material Components' default `labelVisibilityMode` (auto) shows labels only on the selected item once there are four or more destinations, and offers an unlabeled mode. Build with labels always on (`labeled`); treat Material's auto mode as a platform default to override, not a recommendation. visionOS tab bars show symbols only until the user looks at them, a platform-specific exception.
- **Hidden navigation by context:** NN/g says no hamburger on desktop; GOV.UK collapses service navigation behind "Menu" only on small screens (agrees); Apple macOS may auto-hide the sidebar when the window narrows and lets users hide it (agrees in spirit: hide on demand, not by default). Android adaptive scaffolds swap bar to rail by window size; an always-hidden modal drawer on expanded windows would contradict NN/g.
- **Breadcrumbs and the current page:** NN/g includes the current page as the last, unlinked item; GOV.UK ends at the parent and removed earlier advice to include the current page. On mobile NN/g keeps the last level(s); GOV.UK keeps first and last items. Pick one convention per product; both agree breadcrumbs are hierarchy, not history.
- **Infinite scroll:** NN/g (2022) accepts automatic infinite scroll for homogeneous, goal-less browsing feeds; GOV.UK forbids auto-loading infinite scroll because of keyboard problems. Government, enterprise and task-focused apps should follow GOV.UK; social or media feeds may follow NN/g with a Load more fallback to keep the footer reachable.
- **Web body text size:** NN/g's 2021 visual-hierarchy article gives about 14–16px for body; Butterick says 15–25px; GOV.UK uses 19px (16px for small body); Apple's iOS default is 17pt. This file sets 16px as the web floor.
- **Tabs vs accordions on mobile:** NN/g recommends accordions on mobile; GOV.UK's tabs collapse to a linked table of contents on small screens and GOV.UK says more research is needed; Apple tab bars are app-level navigation, not in-page tabs, so NN/g in-page tab rules should not be applied to iOS tab bars and vice versa.
- **Autocomplete highlighting:** Baymard (2022) says emphasize the predicted completion; NN/g (2018) says highlight the suggested characters when suggestions extend the query, but highlight the typed text when suggestions contain it mid-string.
- **Live vs batch application:** Apple recommends starting search as people type; NN/g requires results under 1 second for live filtering, otherwise batch. Both hold: live for fast local data, batch for slow or network-bound queries.
- **Palette size:** NN/g says limit to about three colors (60-30-10); Refactoring UI says a working system needs 8–10 grays and 5–10 shades per hue. They describe different things (usage proportions vs token scale); use few hues, many tints.
- **Page title length:** NN/g 40–60 characters; GOV.UK at most 65. Use 60 as a target and 65 as a hard cap.
- **Error wording details:** GOV.UK bans "please" and "sorry"; Apple bans "oops" and "we"; NN/g bans blame words and humor but is silent on "please". Apply the union for product UI; a brand voice that keeps "please" is a minor deviation, not a defect.
- **"Learn more":** NN/g discourages generic "Learn more"; Apple's writing guide uses "Learn more about UX Writing" as a good example. Not a real conflict: a qualified "Learn more about X" is NN/g's second acceptable alternative.
- **Expert vs novice:** GOV.UK notes tabs and accordions can suit repeat expert users (caseworkers) even where novices would struggle; NN/g says experts also want plain language but may keep shared domain jargon. Enterprise tools may trade discoverability for density; consumer flows should not.
- **All caps:** NN/g's glanceable-type study found single isolated uppercase words were read faster than lowercase, yet NN/g and Butterick advise against all caps for anything longer. Uppercase is acceptable for one-word status tags, not for labels, headings or tabs.

## Outdated or superseded advice
- **Search link vs search box:** NN/g's 2001 "Search: Visible and Simple" allowed a search link on simple interior pages; the 2014 "Magnifying-Glass Icon" article requires an open field on desktop at least 27 characters wide. For iOS, Apple's 2025–2026 HIG revisions now place search as a tab or toolbar button rather than a persistent field, so the desktop rule does not transfer to phones.
- **Hamburger acceptance:** NN/g's 2015 mobile-navigation article treated the hamburger as becoming familiar; the 2016 quantitative study showed hidden navigation hurts discoverability and speed on both platforms, and the 2024 menu-design checklist reaffirms visible navigation on larger screens.
- **Tabs:** Nielsen's 2007 tabs guidance was replaced by NN/g's 2024 "Tabs, Used Right" (two selection indicators, no all-caps labels, accordions preferred on mobile, separate navigation tabs from in-page tabs).
- **"Users scan in an F":** The 1997 finding (79% scan) and the 2006 F-pattern are no longer the design target; NN/g's 2017 and 2019 articles describe the F-pattern as a symptom of poorly formatted text and identify layer-cake scanning as the most effective pattern to design for.
- **Minimum font size:** NN/g's 2015 low-contrast article gives 8pt as an absolute floor; later sources set much higher working sizes (NN/g 2021: 14–16px body; Butterick: 15–25px; GOV.UK: 19px; Apple: 17pt iOS default, 11pt minimum). Do not treat 8pt as acceptable for UI text.
- **Serif vs sans and "best font":** NN/g's 2015 legibility article said serifs are fine on high-resolution screens; NN/g's 2022 review of Wallace et al. adds that no single font is best for everyone and that age changes which fonts read fastest, so test fonts with the real audience.
- **Pagination vs infinite scroll:** Earlier binary framing was refined in NN/g's 2022 articles, which add Load more with counts and infinite scroll with integrated page markers as options, and GOV.UK's pagination component (current) rules out auto-loading infinite scroll for accessibility.
- **Breadcrumbs:** GOV.UK Design System withdrew its earlier guidance to include the current page in breadcrumbs (now ends at the parent), diverging from NN/g's 2018 guidance.

## Review checklist (condensed)
1. On a 1280px-wide render, are all top-level destinations visible without opening a menu? (NAV-02)
2. On a phone render, are there 3–5 visible bottom/tab destinations, with no "More" overflow for frequent sections? (NAV-03)
3. Does every navigation icon have a visible text label (not hover-only, not selected-only)? (NAV-04, VIS-11)
4. Is the current section marked with at least two visual cues and `aria-current`? (NAV-05)
5. Do submenus open by click/tap and keyboard, carry a caret, and stay within two tiers? (NAV-07, NAV-08)
6. Are breadcrumbs (if present) hierarchical, single-line on mobile, and absent from linear flows? (NAV-09)
7. Are tabs in one row with 1–2-word labels, no comparison task across tabs, and no disabled tabs? (NAV-10)
8. Is any must-read content hidden in a collapsed accordion or non-default tab? (NAV-10, NAV-11)
9. On desktop, is search an open field at least about 27 characters wide, submittable by Enter and by its icon, with a clear default scope? (NAV-12)
10. Do autocomplete suggestions lead to results, number at most 10 (desktop) / 8 (mobile), and work with arrow keys? (NAV-13)
11. Does the no-results state keep the query editable and offer corrections, related queries or categories, and help? (NAV-14)
12. Do filters update within 1 second, or use an Apply button, with a visible loading state? (NAV-16)
13. Are applied filters shown as removable chips with Clear all? (NAV-17)
14. Is the default sort representative of the full set, and are sort labels plain? (NAV-18)
15. Does the list pattern fit the task (no infinite scroll for search or comparison), show counts, keep the footer reachable, and restore position on Back? (NAV-19)
16. Does each page and section lead with its conclusion, and do headings start with keywords? (CNT-01)
17. Is text broken into descriptive headings, paragraphs of 5 sentences or fewer, and lists? (CNT-02)
18. Are sentences mostly under 20 words and none over 25, in active voice and plain words? (CNT-03)
19. Do navigation and category labels use users' words, with no codenames or vague catch-alls? (CNT-04)
20. Does every link describe its destination without "click here"/"read more"/bare "learn more"? (CNT-05)
21. Do buttons use specific verbs, and do confirmation dialogs avoid OK/Yes/No? (CNT-06)
22. Is each concept named with one term and each command with one label throughout? (CNT-07)
23. Does every error message sit by its field, say what is wrong and how to fix it, keep input, and avoid blame, jargon and "oops"? (CNT-08)
24. Are page titles unique, keyword-first and 65 characters or fewer? (CNT-09)
25. Is casing consistent per element type, with no all-caps labels or headings? (CNT-11)
26. Does a blurred (squint-test) render show the intended focal point, with no more than three type sizes? (VIS-01, VIS-14)
27. Is spacing within groups visibly tighter than between groups at every breakpoint? (VIS-02, VIS-03)
28. Is web body text at least 16px (iOS 17pt), with lines of 45–90 characters and line height of about 1.2–1.5? (VIS-04, VIS-05)
29. Does all text meet 4.5:1 contrast (3:1 for large text) in both light and dark modes? (VIS-06, VIS-10)
30. Is meaning never conveyed by color alone, and is the accent color reserved for one primary action per view and for links? (VIS-09, VIS-13, VIS-14)

## Sources
1. NN/g — [Hamburger Menus and Hidden Navigation Hurt UX Metrics](https://www.nngroup.com/articles/hamburger-menus/) (2016)
2. NN/g — [Menu-Design Checklist: 17 UX Guidelines](https://www.nngroup.com/articles/menu-design/) (2024)
3. NN/g — [Breadcrumbs: 11 Design Guidelines for Desktop and Mobile](https://www.nngroup.com/articles/breadcrumbs/) (2018, reviewed 2026)
4. NN/g — [Mega Menus Work Well for Site Navigation](https://www.nngroup.com/articles/mega-menus-work-well/) (2017)
5. NN/g — [Tabs, Used Right](https://www.nngroup.com/articles/tabs-used-right/) (2024)
6. NN/g — [Accordions on Desktop: When and How to Use](https://www.nngroup.com/articles/accordions-on-desktop/) (2023)
7. NN/g — [Search: Visible and Simple](https://www.nngroup.com/articles/search-visible-and-simple/) (2001)
8. NN/g — [3 Guidelines for Search Engine "No Results" Pages](https://www.nngroup.com/articles/search-no-results-serp/) (2014)
9. NN/g — [Site Search Suggestions](https://www.nngroup.com/articles/site-search-suggestions/) (2018)
10. NN/g — [Filters vs. Facets: Definitions](https://www.nngroup.com/articles/filters-vs-facets/) (2014)
11. NN/g — [Applying Filters: Batch vs Interactive](https://www.nngroup.com/articles/applying-filters/) (2016)
12. NN/g — [Infinite Scrolling: When to Use It, When to Avoid It](https://www.nngroup.com/articles/infinite-scrolling-tips/) (2022)
13. NN/g — [F-Shaped Pattern of Reading on the Web](https://www.nngroup.com/articles/f-shaped-pattern-reading-web-content/) (2017, reviewed 2026)
14. NN/g — [Text Scanning Patterns: Eyetracking Evidence](https://www.nngroup.com/articles/text-scanning-patterns-eyetracking/) (2019)
15. NN/g — [Visual Hierarchy in UX: Definition](https://www.nngroup.com/articles/visual-hierarchy-ux-definition/) (2021)
16. NN/g — [Icon Usability](https://www.nngroup.com/articles/icon-usability/) (2014)
17. NN/g — [Error-Message Guidelines](https://www.nngroup.com/articles/error-message-guidelines/) (2023)
18. NN/g — [Inverted Pyramid: Writing for Comprehension](https://www.nngroup.com/articles/inverted-pyramid/) (2018)
19. NN/g — [Information Scent: How Users Decide Where to Go Next](https://www.nngroup.com/articles/information-scent/) (2020)
20. NN/g — [The Myth of Plain Language (Plain Language for Experts)](https://www.nngroup.com/articles/plain-language-experts/) (2017)
21. NN/g — [Legibility, Readability, and Comprehension: Making Users Read Your Words](https://www.nngroup.com/articles/legibility-readability-comprehension/) (2015)
22. NN/g — [Low-Contrast Text Is Not the Answer](https://www.nngroup.com/articles/low-contrast/) (2015)
23. NN/g — [Using Grids in Interface Designs](https://www.nngroup.com/articles/using-grids-in-interface-designs/) (2022)
24. NN/g — [Local Navigation Is a Valuable Orientation and Wayfinding Aid](https://www.nngroup.com/articles/local-navigation/) (2021)
25. NN/g — ["Learn More" Links: You Can Do Better](https://www.nngroup.com/articles/learn-more-links/) (2015)
26. NN/g — [The Difference Between Information Architecture (IA) and Navigation](https://www.nngroup.com/articles/ia-vs-navigation/) (2014)
27. NN/g — [How Users Read on the Web](https://www.nngroup.com/articles/how-users-read-on-the-web/) (1997)
28. NN/g — [Microcontent: How to Write Headlines, Page Titles, and Subject Lines](https://www.nngroup.com/articles/microcontent-how-to-write-headlines-page-titles-and-subject-lines/) (2017)
29. NN/g — [Using Color to Enhance Your Design](https://www.nngroup.com/articles/color-enhance-design/) (2021)
30. NN/g — [UI Copy: UX Guidelines for Command Names and Keyboard Shortcuts](https://www.nngroup.com/articles/ui-copy/) (2019)
31. NN/g — [The Magnifying-Glass Icon in Search Design](https://www.nngroup.com/articles/magnifying-glass-icon/) (2014)
32. NN/g — [Photos as Web Content](https://www.nngroup.com/articles/photos-as-web-content/) (2010, reviewed 2026)
33. NN/g — [Low Findability and Discoverability: Four Testing Methods to Identify the Causes](https://www.nngroup.com/articles/navigation-ia-tests/) (2014, reviewed 2019)
34. NN/g — [Alternatives to Pagination on Product-Listing Pages](https://www.nngroup.com/articles/alternatives-pagination-listing-pages/) (2022)
35. NN/g — [Basic Patterns for Mobile Navigation](https://www.nngroup.com/articles/mobile-navigation-patterns/) (2015)
36. NN/g — [Writing Hyperlinks: Salient, Descriptive, Start with Keyword](https://www.nngroup.com/articles/writing-links/) (2014)
37. NN/g — [Proximity Principle in Visual Design](https://www.nngroup.com/articles/gestalt-proximity/) (2020)
38. NN/g — [Best Font for Online Reading: No Single Answer](https://www.nngroup.com/articles/best-font-for-online-reading/) (2022)
39. NN/g — [The Dos and Don'ts of Pairing Typefaces](https://www.nngroup.com/articles/pairing-typefaces/) (2022)
40. NN/g — [Dark Mode: How Users Think About It and Issues to Avoid](https://www.nngroup.com/articles/dark-mode-users-issues/) (2023)
41. NN/g — [Typography for Glanceable Reading: Bigger Is Better](https://www.nngroup.com/articles/glanceable-fonts/) (2017)
42. NN/g — [Typography topic index](https://www.nngroup.com/topic/typography/?asset=articles) (index page, 2026)
43. NN/g — [Visual Design in UX: Study Guide](https://www.nngroup.com/articles/visual-design-in-ux-study-guide/) (2022, index page)
44. GOV.UK Design System — [Error message](https://design-system.service.gov.uk/components/error-message/) (current)
45. GOV.UK Design System — [Type scale](https://design-system.service.gov.uk/styles/type-scale/) (current)
46. GOV.UK Design System — [Pagination](https://design-system.service.gov.uk/components/pagination/) (current)
47. GOV.UK Design System — [Tabs](https://design-system.service.gov.uk/components/tabs/) (current; notes 2024 change)
48. GOV.UK Design System — [Accordion](https://design-system.service.gov.uk/components/accordion/) (current; notes 2021 change)
49. GOV.UK Design System — [Service navigation](https://design-system.service.gov.uk/components/service-navigation/) (current)
50. GOV.UK Design System — [Breadcrumbs](https://design-system.service.gov.uk/components/breadcrumbs/) (current)
51. GOV.UK Design System — [Layout](https://design-system.service.gov.uk/styles/layout/) (current)
52. GOV.UK publishing guidance — [Writing guidelines (index)](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/) (current)
53. GOV.UK publishing guidance — [Use clear language](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-language/) (current)
54. GOV.UK publishing guidance — [Add links](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/add-links/) (current)
55. GOV.UK publishing guidance — [Create a clear structure](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-structure/) (current)
56. GOV.UK publishing guidance — [Write clear titles](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/clear-titles/) (current)
57. GOV.UK publishing guidance — [Meet user needs](https://guidance.publishing.service.gov.uk/writing-to-gov-uk-standards/writing-guidelines/meet-user-needs/) (current)
58. Apple HIG — [Tab bars](https://developer.apple.com/design/human-interface-guidelines/tab-bars) (updated 2026)
59. Apple HIG — [Sidebars](https://developer.apple.com/design/human-interface-guidelines/sidebars) (updated 2026)
60. Apple HIG — [Typography](https://developer.apple.com/design/human-interface-guidelines/typography) (current)
61. Apple HIG — [Writing](https://developer.apple.com/design/human-interface-guidelines/writing) (updated 2025)
62. Apple HIG — [Color](https://developer.apple.com/design/human-interface-guidelines/color) (updated 2025)
63. Apple HIG — [Search fields](https://developer.apple.com/design/human-interface-guidelines/search-fields) (updated 2026)
64. Material Components for Android — [Navigation bar (BottomNavigation.md)](https://github.com/material-components/material-components-android/blob/master/docs/components/BottomNavigation.md?plain=1) (current)
65. Material Components for Android — [Navigation rail (NavigationRail.md)](https://github.com/material-components/material-components-android/blob/master/docs/components/NavigationRail.md?plain=1) (current)
66. Android Developers — [Build adaptive navigation](https://developer.android.com/develop/ui/compose/layouts/adaptive/build-adaptive-navigation) (current)
67. Baymard Institute — [Autocomplete Design](https://baymard.com/blog/autocomplete-design) (2022)
68. Baymard Institute — [Display "Applied Filters" in an Overview](https://baymard.com/blog/how-to-design-applied-filters) (2020, updated 2026)
69. Baymard Institute — [No Results Page](https://baymard.com/blog/no-results-page) (2019, updated 2025)
70. Baymard Institute — [Ecommerce Search Query Types](https://baymard.com/blog/ecommerce-search-query-types) (2024, updated 2026)
71. Baymard Institute — [Readability: The Optimal Line Length](https://baymard.com/blog/line-length-readability) (2022)
72. Baymard Institute — [Default Sort Type](https://baymard.com/blog/default-sort-type) (2021)
73. Butterick's Practical Typography — [Summary of Key Rules](https://practicaltypography.com/summary-of-key-rules.html) (current)
74. Butterick's Practical Typography — [Line Length](https://practicaltypography.com/line-length.html) (current)
75. Butterick's Practical Typography — [Point Size](https://practicaltypography.com/point-size.html) (current)
76. Refactoring UI — [Building Your Color Palette (preview)](https://www.refactoringui.com/previews/building-your-color-palette) (undated)
77. Refactoring UI (Wathan & Schoger) — [7 Practical Tips for Cheating at Design](https://medium.com/refactoring-ui/7-practical-tips-for-cheating-at-design-40c736799886) (2018)
78. W3C — [Understanding SC 1.4.3: Contrast (Minimum)](https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum) (WCAG 2.1)
79. NN/g — https://www.nngroup.com/articles/sorting-tables/ — not fetched (HTTP 404)
80. NN/g — https://www.nngroup.com/articles/white-space/ — not fetched (HTTP 404)
81. Material Design 3 — https://m3.material.io/components/navigation-bar/guidelines — not fetched (page rendered no content; JavaScript-only)
82. Material Design 3 — https://m3.material.io/foundations/content-design/style-guide/ux-writing-best-practices — not fetched (no content rendered)
83. Material Design 2 — https://m2.material.io/components/bottom-navigation — not fetched (no content rendered)
84. GOV.UK — https://www.gov.uk/guidance/content-design/writing-for-gov-uk — not fetched (301 redirect to publishing guidance; redirect target tone-of-voice page also returned only a redirect notice)
85. Baymard — https://baymard.com/research-articles/backtracking-pagination-infinite-scrolling — not fetched (HTTP 404)
86. Baymard — https://baymard.com/blog/external-load-more-vs-pagination-vs-infinite-scrolling — not fetched (returned a hub page with no article content)
87. Government of Canada Our Languages blog — https://nos-langues.canada.ca/en/blogue-blog/readability-formulas-eng — not fetched (HTTP 403)
