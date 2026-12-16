# UX Guidelines Skill — Specification
Version: 0.2.1

Status: `implemented (not yet run in CI)` — the skill exists at
`src/gdskills/bundled/skills/quality/ux-guidelines/` and is mirrored to
`.metaproject/skills/gdskills/quality/ux-guidelines/`; the integrations in §6 are applied.
Structural verification from source passes; the CI suite has not run on it.

## 1. Identity

| Field | Value |
|---|---|
| Skill name | `ux-guidelines` |
| Category | `quality` (shared by build and review work) |
| Path | `src/gdskills/bundled/skills/quality/ux-guidelines/` (canonical), mirrored to `.metaproject/skills/gdskills/quality/ux-guidelines/` |
| Kind | Knowledge skill with three modes: `build`, `review`, `lookup` |
| Primary corpus | Nielsen Norman Group articles (nngroup.com), each guideline cross-checked against at least one independent source except the 14 marked `nngroup-only` |
| Source of the corpus | `docs/requirements/keryx-ux-skill/references/*.md` (this package) |
| Siblings | `ui-direction` (concept), `ui-craft` (implementation), `review-ui-ux` (reviewer), rule `ui-anti-slop.mdc` |

### 1.1 Division of labour with existing skills

| Concern | Owner after this package | Change |
|---|---|---|
| Visual concept, `DESIGN.md` | `ui-direction` | none |
| Building components, tokens, browser loop | `ui-craft` | Step 5 loads the `build` checklist for the surface type |
| Dispatched UI/UX reviewer in `review-orchestrator` | `review-ui-ux` | Passes 1 and 2 cite guideline IDs from this corpus next to their existing criterion; one finding per defect; no second UX reviewer is added |
| AI-slop tells, project craft thresholds, UX review severities | `ui-anti-slop.mdc` (its **Review severities** table) under `review-orchestrator` **Severity (canonical)** | none; the corpus defines no severity of its own |
| Research-backed UX canon (heuristics, patterns, numbers, evidence, confidence) | **`ux-guidelines`** | new |
| Rendered geometry, overflow, RTL | `review-layout` / `layout-rendering.mdc` | none |

Precedence when two sources disagree on what to build or check: `DESIGN.md` / brief / job context → project rules
(`ui-anti-slop.mdc`, `layout-rendering.mdc`) → WCAG 2.2 normative text → this corpus. The corpus
never overrides a recorded project decision; it may report that the decision contradicts a
`consensus` guideline as an `info` note.

## 2. Storage structure and manifest

```text
src/gdskills/bundled/skills/quality/ux-guidelines/   (installed as .metaproject/skills/gdskills/quality/ux-guidelines/)
  SKILL.md                         # 201 lines (length ceiling 201): modes, precedence, iron laws, verification
  references/
    01-foundations.md              # FND — heuristics, cognitive laws
    02-ia-content-visual.md        # NAV, CNT, VIS
    03-components-forms-feedback.md# FRM, CMP, FBK, DATA
    04-mobile-a11y-ethics.md       # MOB, A11Y, ETH, ONB
    05-ai-agent-ux.md              # AI
    06-evaluation-methods.md       # EVAL — how to run and report a review
  checklists/
    surface-form.md                # sign-up, checkout, settings forms
    surface-collection.md          # lists, tables, search results, filters
    surface-dashboard.md
    surface-navigation.md          # app shell, menus, IA
    surface-onboarding.md
    surface-ai.md                  # chat, copilots, agent actions
    surface-marketing.md
    review-heuristic.md            # the walk-through used by review mode
  guidelines.index.json            # machine-readable index (schema below)
```

The six reference files are copied from this package. The package copy is the editable
source; the skill copy is regenerated from it and carries the same `Version`.

### 2.1 Manifest (`SKILL.md` frontmatter)

```yaml
name: ux-guidelines
model_tier: standard
description: |
  Use when building or reviewing an interface and you need the research-backed UX rule for it
  (forms, navigation, tables, dialogs, onboarding, mobile, accessibility, AI features), or when
  asked what the best practice for an interaction is. NN/g corpus with cross-checked evidence
  and confidence per guideline. Modes: build, review, lookup.
  NOT for: visual concept (ui-direction), slop scoring or the dispatched UI review
  (review-ui-ux, which reads this corpus), rendered geometry (review-layout).
triggers: ["ux best practice", "ux guidelines", "nngroup", "usability heuristics",
           "эвристики юзабилити", "как правильно сделать", "/ux-guidelines"]
metadata:
  version: "0.1.0"
  category: "quality"
  corpus_researched: "2026-12"
```

No configuration file: the skill reads only its own `references/`, `checklists/` and
`guidelines.index.json`.

### 2.2 Loading

Progressive disclosure is the reason for the split: `SKILL.md` is always loaded; a mode loads
only the checklist for the detected surface plus the reference files that checklist points to.
A full corpus load (250 guidelines, ~4,100 lines) is never required for one screen.

## 3. Guideline record contract

Every guideline in a reference file has this shape (enforced by review, mirrored in
`guidelines.index.json`):

| Field | Required | Meaning |
|---|---|---|
| ID | yes | `<PREFIX>-<NN>`, unique across the corpus. Prefixes: `FND`, `NAV`, `CNT`, `VIS`, `FRM`, `CMP`, `FBK`, `DATA`, `MOB`, `A11Y`, `ETH`, `ONB`, `AI`, `EVAL` |
| Title | yes | Short imperative |
| Rule | yes | One testable imperative sentence |
| Why | yes | User mechanism |
| Build | yes | Concrete values and patterns for creating UI |
| Review check | yes | Observable signal in code or render + `Impact hint` |
| Evidence | yes | ≥1 NN/g URL actually fetched, unless `no-nngroup`. A `consensus` guideline also cites ≥1 non-NN/g URL with `agrees` / `nuance`; a `contested` one names the disagreement in the file's Conflicts section; a `nngroup-only` one may have no cross-check |
| Confidence | yes | `consensus` (NN/g + ≥1 independent source agree) / `nngroup-only` / `contested` (credible sources disagree) / `no-nngroup` (only non-NN/g sources; NN/g has no article on it) |
| Exceptions | when any | Contexts where the rule flips |

**Impact hint** is the user-impact scale of the research (NN/g's severity factors), not a review
severity: `critical` — users cannot complete the task or are harmed; `major` — frequent friction
or errors; `minor` — polish. Many hints are conditional ("critical on the primary path, minor
elsewhere"); the condition is part of the hint. It never sets a review severity (§4.4).

IDs are stable: a removed guideline leaves its ID retired (listed in the file's
"Outdated or superseded advice" section), never reused.

Schema: [`schemas/ux-guideline-index.schema.json`](schemas/ux-guideline-index.schema.json).

## 4. Skill surface

### 4.1 Triggers

`ux best practice`, `ux guidelines`, `nngroup`, `usability heuristics`, `эвристики юзабилити`,
`как правильно сделать <форму|таблицу|навигацию|онбординг>`, `/ux-guidelines`.
Not triggered for visual concept (`ui-direction`). Requests to review UI ("ux review",
"проверь юзабилити") keep routing to `review-ui-ux`, which applies `review` mode inline; the
standalone `review` mode is for an explicit `/ux-guidelines review` only.

### 4.2 Inputs (all modes)

| Field | Required | Description |
|---|---|---|
| `mode` | yes | `build` / `review` / `lookup` |
| `surface_type` | build, review | `form`, `collection`, `dashboard`, `navigation`, `onboarding`, `ai`, `marketing`; several allowed |
| `primary_task` | build, review | The one job the screen must enable; inferred and stated if absent |
| `platform` | no | `web-desktop`, `web-mobile`, `ios`, `android`, `desktop-app`, `tui`; default `web-desktop` + `web-mobile` |
| `audience` | no | novice / expert / mixed; older adults; low literacy; enterprise |
| `target` | review | Diff, path, URL, or screenshots (same contract as `review-ui-ux`) |
| `question` | lookup | Free text |

### 4.3 Mode `build`

1. Read `DESIGN.md` (if any) and `ui-anti-slop.mdc`; their decisions override the corpus. Resolve surface types → load matching `checklists/surface-*.md`.
2. Emit an **applicable guideline set**: IDs with one-line rule each, grouped by checklist
   section, with `contested` ones marked and their alternative stated.
3. Hand the set to the implementing skill (`ui-craft` Step 5) or to the user. It does not write
   code itself.

Exit: every checklist item is either mapped to an ID in the output or explicitly marked
`n/a — <reason>`.

### 4.4 Mode `review`

Implements the heuristic-evaluation method from `06-evaluation-methods.md`:

1. State product, audience, primary task(s), platform and surface types.
2. Walk each primary task step by step on the render (or in code when no render is supplied);
   record observations before judging.
3. Map each problem to exactly one guideline ID (the most specific one) and, when relevant,
   a heuristic number from `FND`.
4. Rate the problem's **user impact** with NN/g's 0–4 scale (frequency × impact ×
   persistence) and record it in the finding's `impact` text. It is context, not severity.
5. Take the **severity** from the project, never from the corpus: the matching row of the
   **Review severities** table in `ui-anti-slop.mdc` when one matches; otherwise the
   boundary test in `review-orchestrator` **Severity (canonical)** (a named trigger and its
   observable wrong outcome → `major`; a named cost at a named site with no runtime claim →
   `minor`; neither → `info`). A matching `ui-anti-slop.mdc` row wins even when the defect
   feels worse (a destructive action with no confirm or Undo is `major` there). A UX finding is
   a `blocker` only when it is one of the four canonical shapes — for example a save that
   silently drops the user's entered data (shape 2).
6. A finding backed only by a `contested` guideline is capped at `minor`; one backed only by a
   `nngroup-only` or `no-nngroup` guideline states that confidence in the finding.
7. One finding per defect. When a defect already has a criterion from `review-ui-ux` Pass 1
   (WCAG, `ui-anti-slop.mdc`), that criterion stays primary and the guideline ID is added to
   the same finding; a second finding is never filed for it.
8. Record positive findings (what to keep) and **Checks not run**.
9. State the method's limit in the report: an agent-only review predicts likely problems; it
   does not measure task success, satisfaction or frequency with real users.

When `review-ui-ux` is the dispatched reviewer, it performs this mode inline; findings use
`reviewer-finding.schema.json` unchanged, with the `UX-` id prefix. The schema has no criterion
field, so the criterion travels in text: `problem` starts with the tags in brackets, primary
first — e.g. `[WCAG 2.5.8 · UXG MOB-01] …` — matching the **Criterion** line of the
`review-ui-ux` markdown report. `ux-guidelines` is never dispatched as a second reviewer for
the same diff.

### 4.5 Mode `lookup`

Answer a best-practice question with: the guideline IDs that apply, the rule, the confidence
level, the conflicts or exceptions, and source links. When no guideline covers the question,
say so and do not improvise a "best practice".

## 5. Data contracts

### 5.1 `guidelines.index.json`

One entry per guideline, generated from the reference files:

```json
{
  "version": "0.1.0",
  "researched": "2026-12",
  "guidelines": [
    {
      "id": "FRM-01",
      "title": "Keep labels visible outside the field",
      "file": "references/03-components-forms-feedback.md",
      "confidence": "consensus",
      "impact_hint": { "default": "major", "condition": "critical when the form is the primary task" },
      "surfaces": ["form"],
      "platforms": ["all"],
      "sources": [
        { "url": "https://www.nngroup.com/articles/...", "publisher": "nngroup", "year": 2021 },
        { "url": "https://design-system.service.gov.uk/...", "publisher": "gov.uk", "relation": "agrees" }
      ]
    }
  ]
}
```

(The example values are illustrative; the generator reads them from the reference files.)

### 5.2 Review output

Reuses `.metaproject/skills/gdskills/review/review-orchestrator/reviewer-finding.schema.json`
unchanged (criterion tags in `problem`, user impact in `impact`, see §4.4). Standalone `review` mode additionally prints the report sections listed in
`06-evaluation-methods.md` (scope, method, tasks walked, findings by severity, positives,
checks not run, limits).

## 6. Integration points

| Integration | Change (applied) |
|---|---|
| `review-ui-ux/SKILL.md` Passes 1–2 | Pass 2: replace the inline heuristic list with "map each problem to a `ux-guidelines` ID" and load `checklists/review-heuristic.md` plus the surface checklist. Pass 1: add the matching guideline ID to an existing finding instead of filing a new one (§4.4 step 7). Severity rules unchanged |
| `ui-craft/SKILL.md` Step 5 | Load the `build` checklist for the surface; report guideline IDs not satisfied |
| `ui-direction/SKILL.md` Step 6 | For `app` surfaces, read the surface checklist's states and navigation sections |
| `src/gdskills/catalog.ts`, `skill-length-ceilings.ts`, `src/commands/routing-corpus.ts`, skill-count tests | Registered; ceiling 200; five routing positives and three negatives (rank-1 294/296); counts 71 → 72 |
| `.metaproject/skills/catalog.md`, `.metaproject/modules/gdskills.md` | `ux-guidelines` row added |
| `ui-anti-slop.mdc` | No change; it already names NN/g and WCAG as canon and keeps the severity table. Where the corpus is stricter (e.g. `VIS-04` 16px body floor vs the rule's 14–16px app-screen allowance), the rule wins and the surface checklist says so |
| Refresh | `docs/requirements/keryx-ux-skill/references/` re-researched at most every 12 months; each file's `Researched:` line records the month |

## 7. Acceptance criteria

| ID | Criterion | Verification |
|---|---|---|
| AC1 | Six reference files exist in this package with `Version` under the H1 and the record fields of §3 on every guideline | `exec` (PRD R1) + `judged` (content of the fields) |
| AC2 | Every guideline ID is unique across the corpus | `invariant` (PRD R2) |
| AC3 | Every guideline cites ≥1 nngroup.com URL or is marked `no-nngroup`; every `consensus` guideline also cites ≥1 non-NN/g URL | `invariant` (PRD R2) + `judged` (that the cross-check supports the rule) |
| AC4 | `SKILL.md` exists at the path, within its length ceiling, with the three modes and a Verification section | `exec` `bun src/cli.ts skills verify --bundled` (0 findings) |
| AC5 | `guidelines.index.json` validates against the schema and lists every ID in the references | `exec` `python3 -I docs/requirements/keryx-ux-skill/tools/build-index.py src/gdskills/bundled/skills/quality/ux-guidelines --check` + schema validation |
| AC6 | `review-ui-ux` usability findings carry a `UXG <ID>` tag in `problem`, and their severity comes from `ui-anti-slop.mdc` or the canonical rubric, never from an impact hint | instructions applied; `judged` on a sample review — not yet run |
| AC7 | No defect is reported twice — neither across Pass 1 and Pass 2 of `review-ui-ux` nor across `review-ui-ux` and a standalone `ux-guidelines` review | instructions applied; `judged` on a sample review — not yet run |
