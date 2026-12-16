# Surface checklist — navigation and app shell
Version: 0.1.0

Global and local navigation, menus, app shell, information architecture, settings trees.
IDs point at `references/`.

## Structure
- [ ] Structure follows users' mental models (card sort / tree test evidence, or stated assumption) — NAV-01, FND-04
- [ ] Labels use the users' vocabulary, not org-chart or internal terms — CNT-04, FND-04
- [ ] Depth limited; frequent features first, at most two disclosure levels — FND-20, NAV-07

## Global navigation
- [ ] On wide screens primary navigation is visible, in the conventional place — NAV-02, FND-05
- [ ] On compact screens up to about five visible destinations; hidden menus labelled — NAV-03, MOB-04
- [ ] Every navigation icon has a visible text label — NAV-04 (contested: Material hides labels at ≥4 items; corpus says override)
- [ ] Current location marked in the navigation and page title — NAV-05, FND-01
- [ ] Mobile patterns not ported unchanged to desktop (no hamburger-only desktop nav) — MOB-11

## Menus and sub-navigation
- [ ] Submenus open on click, are marked as expandable, and go no deeper than two tiers — NAV-07
- [ ] Mega menus grouped with headings and fit without scrolling — NAV-08
- [ ] Local navigation for siblings, visually subordinate to global — NAV-06
- [ ] Breadcrumbs on deep hierarchies show the path, not history — NAV-09 (nuance: GOV.UK ends at parent)
- [ ] Tabs only for separable content users do not need to compare — NAV-10
- [ ] Accordions for independent sections, mostly on narrow screens — NAV-11

## Behaviour
- [ ] Links navigate, buttons act — CMP-01
- [ ] Link text predicts the destination on its own — CNT-05
- [ ] Back is predictable; every flow has an exit — FND-08
- [ ] Changes to familiar navigation are announced and phased — FND-07
- [ ] Keyboard: skip link, logical order, visible focus, menu operable without a pointer — A11Y-04, A11Y-05, A11Y-07

## Search entry
- [ ] Search visible where users expect it, with sensible scope — NAV-12
