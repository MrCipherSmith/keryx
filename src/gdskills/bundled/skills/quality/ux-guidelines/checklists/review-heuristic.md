# Review walk-through — heuristic inspection
Version: 0.1.0

The method `review` mode runs, condensed from `references/06-evaluation-methods.md`. It is an
inspection: it predicts likely problems; it does not measure users (EVAL-02, EVAL-30, EVAL-35).

## Before judging
- [ ] Product, audience, platform and surface types stated — EVAL-03
- [ ] Top tasks named (1–3); each has a start state and a done state — EVAL-03, EVAL-19
- [ ] Heuristic set named: the 10 usability heuristics (FND) plus the surface checklists — EVAL-04
- [ ] Render available? If not, code-only review, and every render-dependent check goes under "Checks not run"

## Walking
- [ ] Each top task walked step by step as a user before any judgement — EVAL-05
- [ ] For new or unfamiliar flows, the four cognitive-walkthrough questions asked per step
      (will they try it, notice the control, connect it to the goal, see progress?) — EVAL-10
- [ ] Observations recorded separately from interpretations — EVAL-13
- [ ] Every screen in the path checked against the surface checklist(s)

## Turning observations into findings
- [ ] Each problem mapped to the most specific guideline ID; a heuristic number from FND when it helps — EVAL-04
- [ ] A violation is a candidate: confirm the user impact on this task before filing — EVAL-07, EVAL-21
- [ ] Finding written about the design, specific, with its cause — EVAL-12
- [ ] Evidence attached: screenshot region at a named viewport, quoted code, measured value — EVAL-13
- [ ] Fix suggested, or "investigate" when the fix needs research — EVAL-14
- [ ] User impact rated 0–4 (frequency × impact × persistence) and recorded as impact, not severity — EVAL-08
- [ ] Severity taken from the project's rubric (see SKILL.md), never from the impact rating
- [ ] Findings backed only by `contested` guidelines capped at `minor`; `nngroup-only` / `no-nngroup` confidence stated
- [ ] One finding per defect; an existing Pass 1 criterion stays primary

## Report
- [ ] Grouped by flow or area, big picture first — EVAL-16
- [ ] Positive findings: what works and should be kept — EVAL-15
- [ ] Checks not run, with the reason
- [ ] Limits section: no task success rate, time on task, satisfaction, frequency across users,
      preference or concept validation can be concluded from this review — EVAL-30
- [ ] If an LLM produced candidate findings, each was confirmed one by one — EVAL-29 (contested on how well LLMs find problems), EVAL-31
- [ ] Recommend testing with real users (about 5 per distinct group, iterated) where impact is uncertain — EVAL-17, EVAL-18 (both contested on sample size)
