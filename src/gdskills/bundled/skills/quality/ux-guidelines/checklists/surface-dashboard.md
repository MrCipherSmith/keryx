# Surface checklist — dashboards and data displays
Version: 0.1.0

Overview screens, analytics, monitoring, admin home. IDs point at `references/`.

## Purpose and reading
- [ ] The dashboard answers named questions for a named role; each widget earns its place — DATA-07, FND-19
- [ ] The most important status readable at a glance on one screen, without scrolling — DATA-07, VIS-01
- [ ] One clear hierarchy: few type sizes, one emphasised area — VIS-01, VIS-14
- [ ] Chart type chosen by the comparison users must make (sorted bars, value axes from zero, pie only for ≤5 parts of a meaningful whole) — DATA-06
- [ ] Numbers aligned and formatted consistently with units — DATA-02
- [ ] Meaning never carried by colour alone (status also has text/shape) — DATA-07, A11Y-03, VIS-09
- [ ] Colour palette restrained, with fixed meanings across the product — VIS-09

## Status and freshness
- [ ] Current system state visible: last updated, data range, filters in effect — FND-01, DATA-03
- [ ] Long-running jobs run in the background and report completion persistently — FBK-04
- [ ] State changes are announced in the right channel, never silently — FBK-05

## States
- [ ] Loading per widget, with skeletons at final size — FBK-03
- [ ] Empty widget explains why (no data yet / no permission / filtered out) and what to do — FBK-08
- [ ] Error per widget does not blank the whole page — FBK-09

## Interaction
- [ ] Drill-down paths from a number to its records — DATA-07
- [ ] Accelerators (saved views, keyboard) for frequent users — FND-22, FND-23
- [ ] Contrast of chart marks and boundaries ≥ 3:1 against neighbours — A11Y-02

## Project overrides
`app` surfaces in `ui-anti-slop.mdc` allow 14–16px body text when the component library sets it
and `DESIGN.md` says so; that overrides VIS-04's 16px floor.
