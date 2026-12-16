# UX Guidelines Skill — PRD
Version: 0.2.0

## Problem

keryx has three UI skills — `ui-direction` (concept), `ui-craft` (build), `review-ui-ux`
(review) — and the rule `ui-anti-slop.mdc`. They cover visual distinctiveness, AI-slop tells and
a WCAG floor well, but their usability knowledge is a few inline lists: the ten heuristics as
one line each, some state and form rules, four "laws of UX". There is no corpus an agent can
consult for "how should this filter panel, this wizard, this AI chat, this confirmation
behave", no record of which advice is research-backed and which is folklore, and no review
method beyond "cite the heuristic number". As a result:

- builders fall back to the model's average pattern for interaction details;
- reviewers produce findings whose criterion is a heuristic number with no rule behind it, and
  cannot tell a `consensus` rule from a contested one;
- popular but overstated claims (Miller's 7±2 as a menu limit, "5 users find 85%", Hick's Law
  for every list, "the bottom of the phone is easiest to reach") go unchallenged.

## Goal

Give every keryx agent that builds or reviews an interface one research-backed UX corpus,
organised by guideline ID with evidence and confidence, plus a skill (`ux-guidelines`) that
loads only the part a task needs and states the limits of an agent-only review.

## Users

| User | Need |
|---|---|
| Agent running `ui-craft` | The applicable interaction rules for the surface it is building, with concrete values |
| Agent running `review-ui-ux` (dispatched by `review-orchestrator`) | A precise criterion per finding, a severity method, and what it cannot conclude |
| Operator asking "what is the best practice for X" | An answer with sources and the level of agreement, not an opinion |
| Maintainer of the corpus | A format that can be checked and refreshed |

## Research summary (this package, 2026-12)

Six research passes read nngroup.com first and cross-checked each recommendation against
independent sources: Laws of UX, Shneiderman's Eight Golden Rules, Tognazzini's First
Principles, ISO 9241-110 (summary), GOV.UK Design System and content design, Material
Design, Apple HIG, Baymard Institute, Butterick's Practical Typography, IBM Carbon, Atlassian,
Adam Silver, Smashing Magazine, W3C WCAG 2.2, deceptive.design, DSA Article 25, the FTC dark
patterns report, the European Accessibility Act, Microsoft HAX, Google PAIR, Shape of AI,
Luke Wroblewski, HFI, Hertzum, and 2025–26 studies of LLM-based usability evaluation.

Result: 250 guidelines — 218 `consensus`, 14 `nngroup-only`, 15 `contested`, 3 `no-nngroup`.
The disagreements worth knowing are recorded inside each file; the main ones:

- Disabled submit buttons (`CMP-05`) and when to validate (`FRM-12`) are contested between
  NN/g and GOV.UK / Adam Silver.
- Touch target size: NN/g ~1 cm, Android 48 dp, Apple 44 pt default / 28 pt minimum, WCAG 2.2
  24 CSS px (AA) and 44 (AAA) — different measures for different inputs (`MOB`, `A11Y`).
- Icon-only tabs: NN/g and Apple require labels; Material's default hides them at ≥4 items
  (`NAV-04`, contested).
- Showing an AI's reasoning: NN/g warns it inflates trust; agent-UX sources endorse visible
  traces. Corpus position: show actions, steps and sources collapsed; never present reasoning
  text as justification (`AI` file).
- How well LLMs do heuristic evaluation is contested: GPT-4 found 14 % of real issues at
  about 20 % accuracy in Baymard's test reported by NN/g, while a 2025 study reports 73–77 %
  problem coverage; false positives run 17–24 %. One human evaluator finds about a third of
  problems. Corpus position: AI findings are candidates to verify one by one (`EVAL-29`).

## Requirements

R1. The package holds six reference files covering foundations, IA/content/visual,
components/forms/feedback, mobile/accessibility/ethics, AI and agent UX, and evaluation
methods, each in the record format of specification §3.
Verification: exec `python3 -I docs/requirements/keryx-ux-skill/tools/check-corpus.py docs/requirements/keryx-ux-skill`

R2. Every guideline has a unique ID, the six record fields, an impact hint, a confidence
level from the four allowed values, an nngroup.com URL unless its confidence is `no-nngroup`,
and — when `consensus` — at least one non-NN/g URL.
Verification: invariant `python3 -I docs/requirements/keryx-ux-skill/tools/check-corpus.py docs/requirements/keryx-ux-skill`

R3. Every cited URL was opened during research; pages that failed to load are listed as
failed and are not cited.
Verification: judged — a reviewer samples Sources sections against the Evidence lines; the
research passes reported their failed pages and none of those appear as evidence.

R4. Each reference file records conflicts between sources and advice that newer research
superseded, instead of averaging them away.
Verification: judged

R5. The skill `ux-guidelines` exists at the path and with the surface of specification §2 and
§4 (modes `build`, `review`, `lookup`; `SKILL.md` within its length ceiling; per-surface
checklists) and passes structural verification.
Verification: exec `bun src/cli.ts skills verify --bundled`

R6. `guidelines.index.json` is generated from the reference files and validates against
`schemas/ux-guideline-index.schema.json`.
Verification: invariant `python3 -I docs/requirements/keryx-ux-skill/tools/build-index.py src/gdskills/bundled/skills/quality/ux-guidelines --check`

R7. `review-ui-ux` usability findings carry a `UXG <ID>` tag, take their severity from
`ui-anti-slop.mdc` or the canonical rubric (never from a guideline's impact hint), and no
defect is reported twice across its passes or across the two skills.
Verification: judged — instructions are applied in `review-ui-ux`; a sample review has not been run yet.

R8. A `review`-mode report states what an agent-only review cannot conclude (task success,
time, satisfaction, frequency across users, preference) and lists checks not run.
Verification: judged — required by the skill's `review` mode and Verification section (`EVAL-30`); not yet observed in a run.

R9. Project decisions win over the corpus: `DESIGN.md`, the brief and project rules override a
guideline, and the corpus defines no review severity — its impact hints are user-impact
context only.
Verification: judged — specification §1.1 precedence; checked again when R7 lands.

R10. The corpus is re-researched at most every 12 months; each file's `Researched:` line
records the month.
Verification: none — a recurring maintenance duty with no automated trigger.

## Success criteria

### Release criteria

- `tools/check-corpus.py` exits 0 on this package (R1, R2). Met.
- `bun src/cli.ts skills verify --bundled` reports 72 skills and 0 findings (R5). Met locally.
- `build-index.py --check` passes and the index validates against the schema (R6). Met.
- The CI suite passes on the branch, including the routing corpus (294/296) and skill-count tests. Not run yet.
- `docpack-review` reports no blockers on this package.
- README, PRD and specification agree on status: implemented, not yet run in CI.

### Outcome criteria

- Reviews run by `review-ui-ux` after integration cite a guideline ID on most usability
  findings — observed by reading the first five orchestrated UI reviews after R7 lands
  (count Pass 2 findings whose `problem` carries a `UXG` tag over all Pass 2 findings).
- Fewer findings rejected by `review-premise` / `review-verifier` as unfounded on UI diffs —
  not measured — there is no baseline rejection count for UX findings today.
- Builders using `ui-craft` ship fewer missing-state defects — not measured — no defect log
  distinguishes UX defects.

## Risks

| Risk | Mitigation |
|---|---|
| Corpus drift: NN/g updates articles; standards move (WCAG 3, platform redesigns) | `Researched:` month on every file; 12-month refresh (R10); stable IDs with retirement list |
| Context cost: 4,100 lines is too much to load per task | Progressive disclosure: surface checklists point at IDs; never load the whole corpus (spec §2) |
| False authority: an agent cites a `contested` rule as law | Confidence on every record; contested findings capped at `minor` (spec §4.4) |
| A second severity scale creeping into reviews | Guidelines carry an impact hint (`critical`/`major`/`minor`), not a severity; severity stays with `ui-anti-slop.mdc` and the canonical rubric (spec §3, §4.4) |
| Duplicate findings between `review-ui-ux` and the new skill | No second reviewer; the corpus is a criterion source for the existing one (spec §1.1) |
| Copyright: reference text drifting toward NN/g's wording | Research brief required paraphrase and ≤1 short quote per file; review samples for it |
| Agent-only reviews presented as user evidence | `EVAL-30` limits section is mandatory in review mode (R8) |

## Recommendation

Accept the corpus as the knowledge base, then build `ux-guidelines` in this order: (1)
`SKILL.md` with `lookup` mode and the surface checklists, (2) the index generator and schema
check, (3) the `review-ui-ux` Pass 2 integration, (4) the `ui-craft` Step 5 integration. Keep
`review-ui-ux` as the only dispatched UX reviewer. Do not merge the corpus into
`ui-anti-slop.mdc`: the rule holds project decisions, the corpus holds external canon.
