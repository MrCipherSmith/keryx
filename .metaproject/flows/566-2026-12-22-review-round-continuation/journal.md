# Flow Journal

- 2026-12-22T09:50:17.653Z - flow created
- 2026-12-22T09:56:27.697Z - task-added: T5: Core: round-continuation rules, review.json passes, store pass column, session options, R6 settings, R4 advance gate, catch-up command
- 2026-12-22T09:56:27.963Z - task-added: T6: Publication: base-only move is current (R2), head-moved without old base, catch-up primary (R3), answers by finding id
- 2026-12-22T09:56:28.223Z - task-added: T7: Watcher: push/review_requested routing by publication state, on_head_move, base-only not a move
- 2026-12-22T09:56:28.512Z - task-added: T8: Desktop: session card follows round with catch-up turn, Review panel actions, publish dialog, PR card, Rust allow-list
- 2026-12-22T09:56:28.764Z - task-added: T9: Skill: review-orchestrator Head moved uses catch-up (both copies) and preflight tests
- 2026-12-22T09:56:29.006Z - task-added: T10: Docs: CHANGELOG Unreleased line, desktop-app and cli-reference guides
- 2026-12-22T09:56:29.256Z - task-added: T11: Verify: AC-to-test map, push, draft PR, CI green
- 2026-12-22T09:56:41.882Z - frozen: 16 criteria; checksum recorded
- 2026-12-22T09:56:42.223Z - started
- 2026-12-22T09:56:42.474Z - task-done: T1: Collect remaining context
- 2026-12-22T09:56:42.755Z - task-done: T2: Implement per plan
- 2026-12-22T09:56:43.029Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-22T09:56:43.326Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-22T09:56:57.352Z - task-attempt: T5: started (attempt 1) — 566-T5
- 2026-12-22T09:57:35.254Z - task-attempt: T9: started (attempt 1) — 566-T9 (parallel with T5; command names fixed in plan)

## 2026-12-22 T9 accepted (DONE_WITH_CONCERNS)
- Tests and skill text changed together; red step not demonstrated.
- Skill names `keryx review catch-up --session`, `plan --pass`, `state round --pass` before T5 lands: re-check flag names against T5 (orchestrator, T11).
- Step 4/5 say operator answers carry over by finding id: holds only once T6 implements it.
- Stop-and-catch-up keeps today's behaviour (partial package findings only as context); R1.6 not claimed.
- `src/review/publish.ts:276` advance hint moved to T6; `docs/docs/guides/autonomous-review.md:73` to T10.
- Ran: preflight, skill-sync, parity, detail-contents, round-bound, harness-robustness, desk-run-executor — 226 pass.
- 2026-12-22T10:02:47.674Z - task-done: T9: Skill: review-orchestrator Head moved uses catch-up (both copies) and preflight tests

## 2026-12-22 T5 accepted (DONE_WITH_CONCERNS), commit b28839fe1
- Worker cut off by an app restart, resumed with its context; typecheck clean, touched test files pass.
- R4 closure read: store `DeskRun.publication` published|skipped (+ `publicationAt` from marker mtime), fallback review.json `publications[]`.
- Spec conflict (fix task T12): a settings change on the same range still opens the next round; R4 says the round number changes only after closure + author response.
- For T6: 3 desk-publication.test.ts cases build a "newer round" by a second head without publishing; now a pass.
- For T7: watcher must feed AuthorEvent[] (push/review_requested).
- Unverified: re-request on the same range may reuse a completed attempt via requestAttempt reuse (T12 to check).
- Accepted choices: RoundPass.attempts is a count; skip time = marker mtime.
- 2026-12-22T12:49:44.256Z - task-done: T5: Core: round-continuation rules, review.json passes, store pass column, session options, R6 settings, R4 advance gate, catch-up command
- 2026-12-22T12:50:30.647Z - task-added: T12: Fix T5: a settings change on the same range is not a new round (R4); a re-request round does not reuse a completed attempt
- 2026-12-22T12:50:30.902Z - task-attempt: T6: started (attempt 1) — 566-T6
- 2026-12-22T12:50:31.149Z - task-attempt: T7: started (attempt 1) — 566-T7
- 2026-12-22T12:50:31.464Z - task-attempt: T8: started (attempt 1) — 566-T8
- 2026-12-22T12:50:31.708Z - task-attempt: T12: started (attempt 1) — 566-T12

## 2026-12-22 T12 accepted (DONE_WITH_CONCERNS)
- Store roundFor + openReviewRound: other settings on the same range = retry of the same round/pass; closed round opens N+1 only on a different head or a new review request.
- Re-request on the same head reused the closed round's attempt: fixed via `authorRequested` on the requested revision (+ scheduled `review_requested`). Orchestrator wired `advanceReview` → `authorRequested: true` (src/review/review-advance.ts) and updated 3 advance test expectations; advance test 12/12.
- Accepted: a relaunch with other settings clears the round's plan/findings/verdict in review.json (package stays); a scheduled review_requested on a closed round spends a new run (R4).
- Remaining R4 gaps in openReviewRound → T13: published round reopened on the same range opens N+1 without author response; expired-deadline restart opens N+1. `--fresh` (operator abandon) kept as an explicit operator action.
- 2026-12-22T12:56:25.936Z - task-done: T12: Fix T5: a settings change on the same range is not a new round (R4); a re-request round does not reuse a completed attempt
- 2026-12-22T12:56:29.652Z - task-added: T13: Fix: openReviewRound opens N+1 only per R4 (published same-range reopen, expired-deadline restart)
- 2026-12-22T12:56:29.952Z - task-attempt: T13: started (attempt 1) — 566-T13

## 2026-12-22 T7 accepted (DONE_WITH_CONCERNS)
- Routing via roundStatus/nextStep + headMoveResponse; Follow toggle = follow, else review.json onHeadMove, else store column; no Review = ignore.
- Dedupe key (round, head) stored as `round:<N>` in review_pr_follow_attempts.base_sha (no schema change).
- AC10/AC11 tests pass (21 + watcher 11 + rule-queue 2); mutation check done.
- Follow-up T14: cheap `headMovePolicies` store query (per-poll readReviewRows cost).
- Known limits: watcher_events keeps 30 events per watcher (a review_requested may age out); watcher catch-up is always a background pass (no session turn).
- 2026-12-22T12:58:42.536Z - task-done: T7: Watcher: push/review_requested routing by publication state, on_head_move, base-only not a move
- 2026-12-22T12:58:42.819Z - task-added: T14: Watcher reads on_head_move with a cheap store query per poll
- 2026-12-22T12:58:43.079Z - task-attempt: T14: started (attempt 1) — 566-T14

## 2026-12-22 T6 accepted (DONE_WITH_CONCERNS)
- R2: same head = current for any base move (fast-forward, retarget, rewrite); baseAdvancedFrom compare removed (no GitHub compare call).
- R3: `catchUp: {headSha}` primary; `headMoved` as-is Comment unchanged; `laterPass: {pass, status, attemptId}` blocks an earlier pass.
- AC9: earlierAnswers merges drafts by finding id, newest first.
- Behaviour changes accepted as spec-mandated: non-fast-forward base no longer blocks (R2/AC4); earlier pass blocked when a later pass exists (R3 «Публикуется результат последнего прохода»); merged answer carry-over; new later-pass wording.
- Follow-ups: store places same head + new base as a new pass (should be a retry, R2) → sent to T14; session publish path (publish.ts/session-attempt.ts laterRoundOf) does not check later passes → T15.
- Tests: desk-publication 66, review-entity+publish 70 pass; tsc + eslint clean.
- 2026-12-22T12:59:18.436Z - task-done: T6: Publication: base-only move is current (R2), head-moved without old base, catch-up primary (R3), answers by finding id
- 2026-12-22T12:59:27.616Z - task-added: T15: Session publish path points an earlier pass at the round's later pass
- 2026-12-22T12:59:27.877Z - task-attempt: T15: started (attempt 1) — 566-T15

## 2026-12-22 T13 accepted (DONE_WITH_CONCERNS)
- `state open` on a published head refused unless `--requested-at` > publication at; `--fresh` on a published head also refused (a published round is immutable, R3). Expired budget same range → same round/pass, openedAt renewed.
- Desktop impact → sent to T8: carry the review-request time and pass `--requested-at`. Skill mention → T16.
- Gap → T16: a skip (D-C1) lives only in the attempt dir (publication-skipped.json), not review.json; openReviewRound treats a skipped round as unpublished.
- Minor → T16: expired round + new head: pass added without budget renewal.
- 2026-12-22T12:59:51.268Z - task-done: T13: Fix: openReviewRound opens N+1 only per R4 (published same-range reopen, expired-deadline restart)
- 2026-12-22T12:59:57.415Z - task-added: T16: Record a Skip in review.json so it closes the round (D-C1); skill names --requested-at; expired round renews budget on a new pass
- 2026-12-22T12:59:57.699Z - task-attempt: T16: started (attempt 1) — 566-T16

## 2026-12-22 T14 accepted (DONE)
- `headMovePolicies` read-only query; ask/ignore PRs never load history (spy test). roundFor: base-only move = retry of the same round and pass (R2).
- Policy lookup opens the store read-only, so it no longer migrates a pre-Reviews store (no stored follow there; review.json still applies). Tests 75 pass.
- 2026-12-22T13:01:11.357Z - task-done: T14: Watcher reads on_head_move with a cheap store query per poll

## 2026-12-22 T15 accepted (DONE)
- `laterPassOfAttempt` in session-attempt.ts; publish.ts refuses an earlier pass at any head. Tests 45 pass.
- Known duplication: later-pass status rule exists in desk-publication.ts and session-attempt.ts (candidate for a shared helper in update-round.ts).
- 2026-12-22T13:02:12.186Z - task-done: T15: Session publish path points an earlier pass at the round's later pass

## 2026-12-22 T8 accepted (DONE_WITH_CONCERNS), commit 09bacbb22
- Desktop UI is English-only: spec labels rendered in English (Catch up to <sha>, Catch up round to <sha>, Publish as is for <sha>, Save locally, Skip publication, Catch up round, Publish, Awaiting author, New round, Round N · pass M, Review · round N · behind). AC8/AC13 confirmations must note the English equivalents.
- AC8 27 pass; AC13 413 pass / 3 fail in ReviewBoard.dom.test.tsx (board tick + local review progress) → T17.
- Accepted: busy/archived session → background pass (R7); session-turn catch-up does not switch view; only current card follows passes; panel New round/Publish need a run-store attempt; dialog footer order changed.
- Bug → T17: PR card says "outdated (predates base update)" for a base-only move (R2: current).
- Gap → T17: ReviewAttemptSummary has no pass / pass mode (delta|fallback-first); panel groups passes by head and shows launch mode.
- Not available: commits-behind count on PR card; published·author-response label needs `outdated.published`; Desktop has no re-request time (requestedAt threaded but unset).
- Rust RunAction::CatchUp + round_refusal(): uncompiled locally; CI is first compile.
- 2026-12-22T13:06:48.360Z - task-done: T8: Desktop: session card follows round with catch-up turn, Review panel actions, publish dialog, PR card, Rust allow-list
- 2026-12-22T13:06:48.625Z - task-added: T17: Fix Desktop follow-ups: ReviewBoard test failures, base-only PR card is current, pass and pass mode in the Reviews list summary
- 2026-12-22T13:06:48.882Z - task-attempt: T17: started (attempt 1) — 566-T17

## 2026-12-22 T16 accepted (DONE)
- review.json `skips?: {round, headSha, at}[]` beside `publications` (neighbour #1733 compatible); `recordSkip`, `recordSkipForAttempt` (never throws), `closuresOf`, `roundClosure`; CLI `keryx review state skip`.
- Closure readers (openReviewRound, roundPublished, abandon, round-continuation) treat a skip as closed (D-C1). Budget renewed on a new pass of an over-budget round.
- desk-publication-types.ts gains `reviewStateWarning?` identical to #1733's field.
- Follow-ups → T17: review-state-rows.ts:77 treats only publications as published; Desktop does not show reviewStateWarning after a skip. Known: a Desktop skip before review.json exists is not backfilled.
- 2026-12-22T13:08:09.793Z - task-done: T16: Record a Skip in review.json so it closes the round (D-C1); skill names --requested-at; expired round renews budget on a new pass
- 2026-12-22T13:09:01.467Z - task-attempt: T10: started (attempt 1) — 566-T10
- 2026-12-22T13:10:52.057Z - task-done: T10: Docs: CHANGELOG Unreleased line, desktop-app and cli-reference guides

## 2026-12-22 T10, T17 accepted; draft PR #1741
- T10 docs (da08c57b9): CHANGELOG [Unreleased] Changed (#1741), desktop-app, cli-reference, autonomous-review, review-with-a-record; docs:check passes. Skill keeps «Догнать раунд» (AC14 frozen wording).
- T17 (d9a0f6e42): ReviewBoard failures were a test leak (module-level run backoff from an earlier test), fixed in tests; badge matches by head (R2); ReviewAttemptSummary pass/passMode (worker attempts: pass only, no mode — no stored field); review-state-rows reads skips; dialog shows reviewStateWarning.
- 2026-12-22T13:14:39.420Z - task-done: T17: Fix Desktop follow-ups: ReviewBoard test failures, base-only PR card is current, pass and pass mode in the Reviews list summary
- 2026-12-22T14:42:11.761Z - task-attempt: T11: started (attempt 1) — CI fix round 1 on f882fdc61

## 2026-12-22 T11 CI fix round 1 (CI on f882fdc61 red)
- Merged origin/main 6a4d75ed7 (370c72c1d): CHANGELOG conflict, both entries kept; autoDecisionsNote stays in every pass body; skill copies identical.
- Desktop acceptance: vite build pulled node:fs via updateRound → round-continuation → review-state → lib/fs. Fixed by review-state-rounds.ts (pure) + pullRequestRecords moved (6ea7091f1).
- Shards 3–5: unattended prompt literal --head; completion gate missing --pass switch; session-reviews + completion-gate-session encoded the old rule; product bug: session binding across passes (b0839bfb1).
- AC8 full suite / typecheck-and-tests are aggregates of the shards. desktop check was cancelled (no Rust result yet).
- Waiting operator card: a pass waiting on a question is DeskRun `running` → counted in progress; no change. Unverified gap: followTarget ignores review.json-only in-flight rounds.

## 2026-12-22 — merge of main ac0b172b5 (#1733)

- Merge 3f66f85f1: `desk-publication.test.ts` conflict kept both sides. `publishedRound` (from #1733) now finds the round by its last pass head, preferring the same base, so a later pass's Desktop publication is recorded once at the pass head. The #1733 AC7 test opened a round on a published head without an author response; it now uses a later review request (R4).
- `dispatch-wave.ts` and `review-plan-desktop.ts`: a pass's reviewer inputs carry the round's prior findings, labelled with the previous package's round (`priorFindingsRound`).
- Watcher gap (a session pass only in review.json is not in flight) recorded as a known limit in the PR: it needs a liveness rule the spec does not define.

## 2026-12-22 — merge of main 5be196b80 (#1746)

- Merge bf7c672c9 keeps `laterPassReason` beside `nonEnglishLine`; the coverage note keeps `unrecordedPassNote` and the Auto decisions note. (A first attempt lost its merge state before committing and was rebuilt as a two-parent commit before any push.)
- `openRoundRefusal` skips a package a later package continues (round.json `previous`), so an earlier pass's leftover open package neither refuses `review ingest` nor is the one named.
- `mergedNotice`: a catch-up refuses to start on a merged PR (`pr-closed`); a pass whose PR merges mid-wave gets the same notice as any round. `reviewerStatus`: the branch adds no status parsing.
