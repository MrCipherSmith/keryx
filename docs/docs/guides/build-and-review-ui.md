# Build and review interfaces with research-backed UX guidelines

**The problem:** an agent building a form, a table or an AI chat falls back to the most
common pattern it has seen, and an agent reviewing one reports "bad UX" with nothing behind
it. Neither can tell research from folklore ("7±2 menu items", "5 users find 85% of
problems").

**What you get:** the bundled `ux-guidelines` skill — 250 UX guidelines from Nielsen Norman
Group, most cross-checked against GOV.UK, Material, Apple HIG, Baymard, W3C WCAG 2.2,
Microsoft HAX, Google PAIR and others. Every guideline has an ID (`FRM-12`, `NAV-04`,
`AI-30`), a rule, concrete values for building, a review check, evidence links and a
confidence level. The UI skills that already ship with keryx use it.

## The five UI skills and who does what

| Skill | Use it to | Reads `ux-guidelines`? |
|---|---|---|
| `ui-direction` | Pick a visual concept before any UI code; writes `DESIGN.md` | States and navigation for app screens come from its checklists |
| `ui-craft` | Build or restyle the UI from `DESIGN.md` | Step 5 runs `ux-guidelines` build mode for the surface; the report lists guideline IDs left unmet |
| `folio` | Make one standalone HTML page to read, share or export to PDF | For the states of an interactive control |
| `review-ui-ux` | Review a UI diff or a rendered page (dispatched by `review-orchestrator`) | Pass 2 maps each usability problem to a guideline ID |
| `ux-guidelines` | Look up a best practice, get the rule set for a screen, or run a standalone heuristic inspection | — |

`ux-guidelines` is not a second reviewer: an orchestrated review still has one UI/UX lens,
`review-ui-ux`, and one finding per defect.

## Make a folio

A folio is one HTML file with everything inside it: a report, a comparison, an explainer, a plan.
It opens without a network, fits a 360 px panel and a full window, has a light and a dark theme,
and prints to a clean PDF. Ask in plain words: "make a folio that compares the three storage
options". The agent writes it to `.keryx/folios/<name>.html`.

Before any code the skill settles six things: the reader's question, the answer, a real-world
model for the layout, the typefaces, the colour and the one big element. It also lists the
defaults to refuse, taken from pages agents made without it. Two scripts ship with the skill, and
you can run them yourself:

```console
$ S=.metaproject/skills/gdskills/quality/folio/scripts
$ bun $S/embed-fonts.mjs page.html "PT Sans:wght@400;700"
$ bun $S/check-folio.mjs page.html --out /tmp/folio
```

- `embed-fonts.mjs` downloads the needed parts of a Google Fonts family and puts them into the
  file. It sends only the family name, and refuses a family without the page's letters.
- `check-folio.mjs` finds network use and blocked browser features, then opens the page in the
  Chrome, Chromium or Edge installed on the machine. It reports sideways scrolling, overlapping
  text, low contrast and script errors in both themes and in print, and saves screenshots and the
  PDF. Without such a browser it checks the source only and says so.

The check cannot judge taste. A page without errors can still be dull, so the skill makes the
agent look at the screenshots too.

## Ask for a best practice

Ask in plain words. The router sends best-practice questions to `ux-guidelines`:

```console
$ keryx skills route "what is the best practice for inline validation timing"
Skill route for: what is the best practice for inline validation timing
| Score | Source | Skill | Where | Reasons |
|---:|---|---|---|---|
| 30 | catalog | ux-guidelines | quality/ | tokens:what+best+practice |
| 20 | catalog | code-verifier | orchestration/ | tokens:what+validation |
...
Next: Load .metaproject/skills/gdskills/quality/ux-guidelines/SKILL.md
```

The answer names the guidelines that apply, their confidence and where sources disagree.
For inline validation that is `FRM-12`, marked `contested`: NN/g and Baymard validate when
the user leaves a field, GOV.UK validates on submit, and all agree never to show an error
while the user is still typing.

Other prompts that route here: "which ux guidelines apply to a checkout form",
"nngroup advice on hamburger menus", "как правильно сделать пагинацию или бесконечную
прокрутку".

## Get the rule set for a screen before building it

Name the screen type — `form`, `collection` (lists, tables, search results), `dashboard`,
`navigation`, `onboarding`, `ai`, `marketing` — and the platform. Build mode returns every
item of the matching checklist with its guideline IDs, or `n/a` with a reason, and says
which side it took on each contested item. `ui-craft` does this for you at Step 5.

## Review an interface

Run a review as usual (see [Review a branch and keep a durable record](review-with-a-record.md)).
`review-orchestrator` dispatches `review-ui-ux` when the diff touches user-facing markup or
styles (`.tsx`, `.jsx`, `.vue`, `.svelte`, `.html`, `.css`, `.scss`, test files excluded),
and `review-ui-ux` applies the corpus. To review a screen directly, ask the agent for a UX
review of it; with a running page or screenshots the review measures the render.

A usability finding starts with its criteria, the project's own first:
`[WCAG 2.5.8 · UXG MOB-01] Toolbar icon buttons are 18×18px…`.

What decides severity, and what does not:

- Severity comes from the **Review severities** table in `ui-anti-slop.mdc`, or from
  `review-orchestrator`'s canonical rubric. A guideline's **impact hint** (critical, major,
  minor) describes user impact and never sets a severity.
- A finding backed only by a `contested` guideline is at most `minor`.
- Your `DESIGN.md`, the brief and the project rules win over a guideline.

An agent-only review is an inspection, not user research. The report says so: it cannot
give task success rates, time on task, satisfaction or how many users are affected
(`EVAL-30`). Test with real users where the impact is uncertain.

## Confidence levels

| Level | Meaning |
|---|---|
| `consensus` (218) | NN/g and at least one independent source agree |
| `nngroup-only` (14) | NN/g only; no independent cross-check was found |
| `contested` (15) | Credible sources disagree; the reference file explains how |
| `no-nngroup` (3) | Only non-NN/g sources (Baymard, GOV.UK, Butterick) |

## Where the corpus lives and how it is refreshed

- Installed skill: `.metaproject/skills/gdskills/quality/ux-guidelines/` — `SKILL.md`,
  `references/` (six topic files), `checklists/`, `guidelines.index.json`.
- Editable source, research method and refresh steps:
  [`docs/requirements/keryx-ux-skill/`](https://github.com/MrCipherSmith/keryx/blob/main/docs/requirements/keryx-ux-skill/README.md).
- Researched December 2026; the package plans a refresh at most every 12 months.

## Limits

- The guidelines summarise published research and design-system guidance. The `ETH` and
  `A11Y` entries are not legal or compliance advice.
- Some sources refused automated fetches (MeasuringU, iso.org, several Material pages);
  the affected guidelines name the source they rely on instead.
- The review path is checked on seeded screens, not on a production UI: one emulated run of
  `review-ui-ux` found every planted defect and cited guideline IDs. Recall over repeated runs
  is measured with the `ux` suite of `bench/rules-ab`; field use is not measured.
