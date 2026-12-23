# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: With a new head before publication, `keryx review catch-up` opens a pass of the same round: the round number in review.json and in the attempt store does not change, the pass mode is `delta` and the delta range starts at the previous pass's head. (spec AC1) [verify: exec `bun test src/review/round-continuation.test.ts src/review/review-catch-up.test.ts`]
- AC2: A `delta` pass rechecks only findings on changed hunks and new code in its range; the other findings are carried with their previous status and finding id. (spec AC2) [verify: exec `bun test src/review/review-catch-up.test.ts src/review/prior-round.test.ts`]
- AC3: Rewritten history (previous pass head not an ancestor of the new head) gives a `fallback-first` pass of the same round with the round's findings in context. (spec AC3) [verify: exec `bun test src/review/review-catch-up.test.ts`]
- AC4: A base-only move (head equal to the last pass head, base different, including a non-fast-forward base) gives a publication preview with `canSubmit: true`, freshness `current`, and no pass offered; a head move with a moved base still offers the head-moved variant. (spec AC4, R2, C1) · sensitive: failure-scenario [verify: exec `bun test src/review/desk-publication.test.ts src/review/review-entity.test.ts`]
- AC5: `keryx review advance` on an unpublished round refuses with code `round-unpublished` (naming `catch-up`); after publication without an author response with `awaiting-author`; on a closed or merged PR with `pr-closed`; after a new head or a new review request after publication it opens round N+1 as a delta from the published head. (spec AC5) · sensitive: failure-scenario [verify: exec `bun test src/review/review-advance.test.ts src/review/round-continuation.test.ts`]
- AC6: The R4 gate is the same for published verdicts `request-changes`, `comment` and `approve` (one test per verdict); a "Skip" publication decision closes the round like a publication (D-C1); an author discussion comment without a new head or review request does not open a new round (D-C2). (spec AC6) [verify: exec `bun test src/review/round-continuation.test.ts`]
- AC7: A pass and a new round started from an attempt without `options` take settings from the round's `settingsKey` (test asserts `mode` and model pools), never the `manual` defaults; `autoPublish` is not carried; a session attempt records the run's `options`. (spec AC7, R6) · sensitive: failure-scenario [verify: exec `bun test src/review/review-advance.test.ts src/review/review-catch-up.test.ts src/review/session-attempt.test.ts`]
- AC8: For a round started in a session, the card's "Догнать до <sha>" sends a continuation turn to the same session; no background attempt is created; the card then shows the new pass of the same round ("Раунд N · проход M"). (spec AC8, R7) [verify: exec `sh -c 'cd apps/desktop && bun test src/review/SessionReviewActivity.dom.test.tsx src/review/updateRound.test.ts'`]
- AC9: The operator's keep/dismiss answers on findings survive a pass and are matched by finding id in the next publication draft. (spec AC9) [verify: exec `bun test src/review/desk-publication.test.ts`]
- AC10: With `on_head_move: follow`, a pass is queued without user action after the current pass finishes, and a new round is queued after an author response to a published round; `ignore` queues nothing; `ask` queues nothing and leaves the action to the user. (spec AC10, R5) [verify: exec `bun test src/review/watcher-follow.test.ts src/review/head-move.test.ts`]
- AC11: Watcher routing: a `push` on a Review with an unpublished round queues a pass, on a published round a new round (R4); `review_requested` after publication queues a new round; a base-only change queues nothing. (spec AC11) [verify: exec `bun test src/review/watcher-follow.test.ts`]
- AC12: A review.json reader that ignores `passes` sees each round's `baseSha`/`headSha`/`package`/`findings`/`verdict` equal to its last pass; `version` stays 1 and a record without `passes` still reads. (spec AC12) [verify: exec `bun test src/review/review-state.test.ts src/commands/review-state.test.ts`]
- AC13: Desktop surfaces: the Review panel's primary action is "Догнать раунд" (unpublished, head moved), "Опубликовать" (current), "Ждёт ответа автора" with no action (published, no response), "Новый раунд" (published, responded); the publish dialog lists "Догнать раунд до <sha>" before "Опубликовать как есть для <sha>" (Comment only); "Update review" as a new-round action is gone. [verify: exec `sh -c 'cd apps/desktop && bun test src/reviews/ReviewPanel.dom.test.tsx src/review'`]
- AC14: review-orchestrator § "Head moved" step 4 is a pass of the same round (`keryx review catch-up --session`), step 5 offers "Догнать раунд"; `advance` is named only for a new round after an author response; the bundled and installed copies are identical and the preflight tests assert it. [verify: exec `bun test src/gdskills/review-orchestrator-preflight.test.ts src/gdskills/skill-sync.test.ts src/gdskills/review-orchestrator-skill-parity.test.ts`]
- AC15: CHANGELOG `[Unreleased]` has a line for this change and `docs/docs/desktop-app.md` and `docs/docs/cli-reference.md` describe passes, `catch-up` and the R4 gate of `advance`. [verify: invariant `sh -c 'grep -q "catch-up" CHANGELOG.md && grep -q "review catch-up" docs/docs/cli-reference.md && grep -qi "pass" docs/docs/desktop-app.md'`]
- AC16: The draft PR's required CI checks (backend tests, Desktop tests, typecheck, lint, Rust) are green on its head. [verify: judged]
