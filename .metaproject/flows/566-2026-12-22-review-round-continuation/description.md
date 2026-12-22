# Review round continuation: a new head before publication is a new pass of the same round

Status: formalized 2026-12-22
Source: operator decision of 2026-12-22 after two broken Desktop reviews; spec `docs/requirements/keryx-review-round-continuation/specification.md`

## Problem

A new pull request head before publication opens a new review round (`keryx review advance`, Desktop "Update review"). Rounds split into pieces the author never saw. Two observed failures in a working project on 2026-12-22:

- a PR whose base alone moved could not be published ("The pull request is closed or its revision moved") and no update action was offered;
- an agent session ran `keryx review advance`: round 2 started as a background run with default settings (`manual` instead of `auto`, another light pool), while the session card kept showing "Completed · Round 1".

## Expected Outcome

- A new head before publication is a new **pass** of the same round (delta from the previous pass head, `fallback-first` on rewritten history); round number, Review id and finding ids stay.
- A base-only move is not a revision change: publication is not blocked.
- Publication (or "Skip", D-C1) closes the round; a new round opens only after an author response (new head or new review request; a discussion comment does not count, D-C2), via the R4 gate of `keryx review advance` with machine refusal codes.
- New `keryx review catch-up` opens a pass; `--session` makes it a turn in the round's session.
- Passes and new rounds take the round's recorded settings (`settingsKey`), never defaults; session attempts keep their `options`.
- Watcher routes `push` / `review_requested` by publication state; `on_head_move` governs passes.
- Desktop: the session card follows the round and offers "Догнать до <sha>" as a continuation turn; the Review panel shows the right primary action.
- review-orchestrator skill § "Head moved" uses catch-up, not advance.

## Outcome criteria

- not measured — behaviour change verified by tests and a later live review; no metric pipeline exists for review rounds.

## Out of Scope

- Stopping `review ingest` from creating a second package for the same PR and head.
- Carrying readiness waivers across passes.
- The `newerRoundOf` imported-attempt fix (already on main).
