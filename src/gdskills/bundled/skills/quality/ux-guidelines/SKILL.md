---
name: ux-guidelines
model_tier: standard
description: |
  Use when building or reviewing an interface and you need the research-backed UX rule for it
  (forms, navigation, search and filters, tables, dialogs, loading and empty states, onboarding,
  mobile, accessibility, deceptive patterns, AI features and agents), or when asked what the
  best practice for an interaction is (как правильно сделать форму, эвристики юзабилити).
  250 guidelines from Nielsen Norman Group, most cross-checked against independent sources,
  each with evidence links and a confidence level. Modes: build, review, lookup.
  NOT for: visual concept (ui-direction), slop scoring or the dispatched UI review
  (review-ui-ux, which reads this corpus), rendered geometry (review-layout).
triggers:
  - "ux best practice"
  - "ux guidelines"
  - "nngroup"
  - "usability heuristics"
  - "эвристики юзабилити"
  - "как правильно сделать"
  - "/ux-guidelines"
metadata:
  author: "MrCipherSmith"
  version: "0.1.0"
  origin: "authored"
  category: "quality"
  corpus_researched: "2026-12"
  compatible_harnesses: "cursor,codex,zed,opencode,claude"
license: "MIT"
---

# UX Guidelines — research-backed rules for building and reviewing interfaces

A corpus, not a taste. Every rule here has an ID, an NN/g source, a cross-check, a confidence
level and an impact hint. Cite the ID; never present a rule from memory as "best practice".

## What is in this directory

| Path | Holds |
|---|---|
| `references/01-foundations.md` | `FND` — the 10 heuristics, cognitive load, recognition vs recall, Fitts, Hick, Gestalt, defaults, undo, error prevention |
| `references/02-ia-content-visual.md` | `NAV` `CNT` `VIS` — IA, navigation, search, filters, pagination, writing, labels, hierarchy, type, colour, icons |
| `references/03-components-forms-feedback.md` | `FRM` `CMP` `FBK` `DATA` — forms, validation, buttons, dialogs, pickers, wizards, loading, empty/error states, undo vs confirm, tables, charts |
| `references/04-mobile-a11y-ethics.md` | `MOB` `A11Y` `ONB` `ETH` — touch, responsive, accessibility (numbers from W3C), older and low-literacy users, onboarding, permissions, deceptive patterns, consent |
| `references/05-ai-agent-ux.md` | `AI` — prompting burden, hybrid input, answer formatting, trust, citations, agent confirmation, autonomy, memory |
| `references/06-evaluation-methods.md` | `EVAL` — heuristic inspection, severity factors, walkthroughs, writing findings, limits of agent-only review |
| `checklists/surface-*.md` | One yes/no list per surface: `form`, `collection`, `dashboard`, `navigation`, `onboarding`, `ai`, `marketing` |
| `checklists/review-heuristic.md` | The walk-through `review` mode runs |
| `guidelines.index.json` | Machine-readable index: id, title, file, confidence, impact hint, surfaces, sources |

Each guideline reads: **Rule**, **Why**, **Build** (concrete values), **Review check** with an
**Impact hint**, **Evidence**, **Confidence**, **Exceptions**. Each reference file ends with
Conflicts and nuances, Outdated advice, a condensed checklist and its Sources.

**Load only what the task needs.** The corpus is ~4,100 lines; one screen never needs all of
it. Load the surface checklist, then open the reference entries its IDs name. To find an ID by
topic, search `guidelines.index.json` or the reference headings (`### FRM-12 …`).

## Confidence and impact — read them before you apply a rule

| Confidence | Meaning | How to use it |
|---|---|---|
| `consensus` | NN/g and ≥1 independent source agree | Apply; cite the ID |
| `nngroup-only` | NN/g only, no independent cross-check found | Apply; say so when it decides a finding |
| `contested` | Credible sources disagree; the file's Conflicts section says how | Follow `DESIGN.md` or the project's precedent if it decided; otherwise present both options |
| `no-nngroup` | Only non-NN/g sources (Baymard, GOV.UK, Butterick…) | Apply as that source's rule, named as such |

**Impact hint** (`critical` / `major` / `minor`, often conditional) is the research's estimate of
user impact. It is **not** a review severity and never sets one.

## Precedence

`DESIGN.md`, the brief and the job context → project rules (`rules/core/ui-anti-slop.mdc`,
`rules/core/layout-rendering.mdc`) → WCAG 2.2 normative text → this corpus. A recorded project
decision is never overridden; when it contradicts a `consensus` guideline, mention that as `info`.
Example: `ui-anti-slop.mdc` allows 14–16px body text on app screens when `DESIGN.md` says so;
that wins over `VIS-04`.

## Inputs

| Field | Modes | Notes |
|---|---|---|
| `mode` | all | `build`, `review` or `lookup`; infer from the request when unstated |
| `surface_type` | build, review | `form`, `collection`, `dashboard`, `navigation`, `onboarding`, `ai`, `marketing`; several allowed; infer and state |
| `primary_task` | build, review | The one job the screen must enable; infer and state |
| `platform` | build, review | `web-desktop`, `web-mobile`, `ios`, `android`, `desktop-app`, `tui`; default web desktop + mobile |
| `audience` | optional | novice / expert / mixed; older adults; lower literacy; enterprise |
| `target` | review | Diff, path, URL or screenshots — same contract as `review-ui-ux` |
| `question` | lookup | Free text |

## Mode `build`

Read `DESIGN.md` (if any) and `rules/core/ui-anti-slop.mdc` first; their decisions override the corpus.
Then produce the guideline set for `ui-craft` or the user to implement. This skill writes no UI code.

Done when: every item of each matching surface checklist is either listed with its IDs and a
one-line rule adapted to this screen, or marked `n/a — <reason>`; every `contested` item states
the option chosen and why (`DESIGN.md`, precedent, or "default from corpus"); platform-specific
values (target sizes, keyboard types) are the ones for the stated platform.

Output:

```markdown
## UX build set — <screen>, <platform>
Surface: form, collection · Primary task: <task> · Audience: <audience>

### Labels and input
- FRM-02 Persistent label above each field (email, password, company).
- FRM-06 (contested) Mark optional fields only — matches the existing settings form.
...
### Not applicable
- FRM-10 n/a — no date fields.
```

## Mode `review`

Run `checklists/review-heuristic.md`. It encodes the order that matters: name the tasks, walk
them, then judge.

**Severity — never from this corpus.** A matching row of the **Review severities** table in
`rules/core/ui-anti-slop.mdc` decides, even when the defect feels worse (a destructive action
with no confirm or Undo is `major` there). With no matching row, apply the boundary test in
`review-orchestrator` **Severity (canonical)**: a named trigger and the observable wrong outcome
→ `major`; no runtime claim but a named cost at a named site → `minor`; neither → `info`. A
`blocker` is only one of the four canonical shapes — for example a save that silently drops the
user's entered data (shape 2). Record the NN/g 0–4 user-impact rating in `impact`.

Caps: a finding backed only by a `contested` guideline is at most `minor`; one backed only by
`nngroup-only` or `no-nngroup` states that confidence.

**One finding per defect.** Inside `review-ui-ux`, a defect already filed in Pass 1 under a WCAG
or `ui-anti-slop.mdc` criterion keeps that criterion first and gains a guideline ID when one
applies; it is never filed twice. Slop and `DESIGN.md` findings need no guideline ID.

**Criterion tags.** `reviewer-finding.schema.json` has no criterion field, so `problem` starts
with the tags, primary first: `[WCAG 2.5.8 · UXG MOB-01] Icon buttons in the toolbar are 18×18px…`.

Done when: every top task was walked; every usability finding has the most specific guideline
ID, evidence (screenshot region at a viewport, quoted code, or measured value), a fix or
"investigate", and a severity from the project rubric; positive findings are listed; "Checks
not run" names each skipped check and why; the limits are stated — an agent-only inspection
cannot conclude task success rates, time on task, satisfaction, how many users are affected,
preference or concept validity (`EVAL-30`): a **Limits** section in a standalone report, one
sentence in `summary` when `review-ui-ux` returns a `REVIEW_RESULT`.

Standalone report sections: Context (product, audience, tasks, platform, surfaces, mode) ·
Findings by flow, severity-ordered · What works · Checks not run · Limits · Suggested user
testing (`EVAL-17`) where impact is uncertain.

When `review-orchestrator` dispatches a UI review, `review-ui-ux` runs this mode inline and
returns its own `REVIEW_RESULT`; `ux-guidelines` is never dispatched as a second reviewer.

## Mode `lookup`

Answer "what is the best practice for X" from the corpus.

Done when: the answer names every applicable guideline ID with its rule, confidence, the
conditions or exceptions that change it, and its source links; disagreements are stated, not
averaged; if no guideline covers the question, the answer says so and offers what the nearest
guidelines do say — it does not invent a rule.

## Iron Laws

| Law | Why |
|---|---|
| Cite an ID for every rule you apply or report | An uncited "best practice" is the model's prior, not research |
| The corpus never sets a severity | Severity belongs to `ui-anti-slop.mdc` and the canonical rubric; two scales split reviews |
| Project decisions win | `DESIGN.md` and project rules were chosen deliberately; the corpus is the default, not the law |
| Contested stays contested | Presenting one side of a documented disagreement as settled is a false finding |
| An inspection is not user research | Without users there are no rates, times, satisfaction scores or preferences (`EVAL-02`, `EVAL-30`) |
| Never claim a check you did not run | Render-dependent checks without a render go under "Checks not run" |

## Red Flags

| Thought | Reality |
|---|---|
| "Everyone knows 7±2 limits menus" | `FND-17`: it doesn't; menus are recognised, not recalled |
| "Five users find 85% of problems" | `EVAL-18`: an average with wide spread; single samples found far less |
| "Disable submit until the form is valid" | `CMP-05` is contested; follow the project, otherwise keep it enabled and explain on press |
| "The impact hint says critical, so it's a blocker" | Impact is not severity; blockers are the four canonical shapes |
| "Let me load all six references to be safe" | Load the surface checklist and the entries it names |
| "The LLM found 40 issues, report them" | `EVAL-29`: candidates until each is confirmed on the product |

## Verification

Report done only once, for the mode that ran:

- every rule applied or reported names its guideline ID, and each ID exists in
  `guidelines.index.json`;
- every `contested` item states the side taken and why; no `contested`-only finding is above
  `minor`;
- no finding's severity was read from an impact hint or the 0–4 rating;
- `build`: each matching surface-checklist item is listed or marked `n/a — <reason>`;
- `review`: tasks walked, evidence per finding, What works, Checks not run and the limits stated;
- `lookup`: confidence and sources given, or the gap stated.

## Maintenance

The editable source of the corpus is `docs/requirements/keryx-ux-skill/references/` in the keryx
repository; this directory's `references/` is a copy with the same `Version`. Refresh at most
every 12 months, keep IDs stable (retired IDs listed, never reused), regenerate
`guidelines.index.json`, and run the package's `tools/check-corpus.py`.
