# Surface checklist — collections
Version: 0.1.0

Lists, tables, search results, catalogues, inboxes — screens where the task is to find,
compare or act on items. IDs point at `references/`.

## Finding
- [ ] Search is a visible field wide enough for typical queries, with a sensible default scope — NAV-12
- [ ] Autocomplete suggestions are short, relevant and visually distinct from typed text — NAV-13
- [ ] No-results state explains why and offers a next step (broaden, fix spelling, clear filters) — NAV-14, FBK-08
- [ ] Filters exist only for attributes users decide on — NAV-15
- [ ] Filter application timing matches result speed (instant vs batch "Apply") — NAV-16
- [ ] Applied filters shown as a removable overview above results — NAV-17 (no NN/g source)
- [ ] Default sort is representative; sort labels plain; current sort visible — NAV-18, DATA-03
- [ ] Pagination, "load more" or infinite scroll chosen by task; result count shown — NAV-19 (contested for infinite scroll)

## Reading and comparing
- [ ] Table built around the user's find / compare / view-edit / act tasks — DATA-01
- [ ] Sticky headers, aligned numbers (`tabular-nums`, right-aligned), row guides, consistent density — DATA-02
- [ ] Item titles front-load the distinguishing words — CNT-01, CNT-09
- [ ] Layer-cake scanning supported: headings and bold keys, not walls of text — CNT-02

## Acting
- [ ] Row actions exposed economically (visible primary, overflow for the rest) — DATA-04
- [ ] Bulk actions: select-all with count, contextual action bar, scope stated — DATA-04
- [ ] Editing in place or in a side panel, not a blocking modal — DATA-05
- [ ] Destructive bulk actions confirmed specifically or undoable — CMP-10, FBK-07, FND-09
- [ ] Drag-to-reorder has a non-drag alternative — CMP-13, MOB-05

## States
- [ ] Loading: skeleton with final dimensions for container loads; indicator by duration — FBK-02, FBK-03 (project rule: `ui-anti-slop.mdc` shows the indicator after ~150–300ms, which wins over FBK-02)
- [ ] Empty (first use): explains, teaches, offers the first action — FBK-08, ONB-04
- [ ] Empty (filtered to nothing) distinct from "no data yet" — NAV-14, FBK-08
- [ ] Error: human, specific, recoverable; never "No results" while still loading — FBK-09
- [ ] Sparse and dense data both checked (1 row; 10,000 rows) — DATA-02

## Mobile
- [ ] Table has a deliberate narrow-screen form (stacked rows or priority columns), reflows at 320px — MOB-10
- [ ] Swipe row actions consistent, reversible, with a visible alternative — MOB-06, MOB-05
