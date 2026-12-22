# Desktop decision UX, token enforcement, schedule gate and run report

## Problem

A product review (2026-12-21) found gaps Keryx lacks or covers only in part:

- Desktop decisions that drop an item from a queue cannot be undone; toasts carry no action.
- A flow detail shows every state button the same weight; the one next step is not marked; a red Blocked badge is not actionable.
- Nothing enforces the design tokens: 17 raw colour literals sit outside the token files, the dark block is duplicated, and agents have no component canon to copy.
- The ask-user dialog pre-checks the recommended option on a reversible question, so one stray Enter answers it.
- The turn guard catches false test/failure claims but not "I did X" with no tool call behind it.
- A review verdict can be overridden against the recommendation with no recorded reason.
- There is no single "what waits for you" line across flows, reviews and sessions.
- An `agent-task` schedule always starts a model turn, even when there is nothing to do, and its report is free text that cannot drive one notification per block.

## Expected outcome

The items of waves 1 and 2 of the plan land on `main` through one feature branch `feat/decision-ux-schedule-gate`, each as its own lane PR into that branch, then one PR into `main`.

## Out of scope

- The effect journal: it rewrites `src/review/publication-guard.ts`, which flow 541 (review continuity) is changing and has not merged. Starts after 541 lands, as its own flow.
- Drag-and-drop on the flows board (read-only by design), crew figures, Desktop OS notifications, token reservation per provider call, the full versioned-plan model, the builder/tester/reviewer crew.
- Capping ask-user options at 4 or forcing free text on: Keryx's 2–6 range and `allow_freeform` flag stay.
