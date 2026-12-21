# Flow Journal

- 2026-12-21T12:18:41.283Z - flow created
- 2026-12-21T12:22:07.938Z - task-added: T5: Lane A: undo toasts (AC1)
- 2026-12-21T12:22:08.184Z - task-added: T6: Lane B: one primary next step, actionable Blocked badge (AC2, AC3)
- 2026-12-21T12:22:08.441Z - task-added: T7: Lane C: token guard test and stray colour literals (AC4)
- 2026-12-21T12:22:08.685Z - task-added: T8: Lane D: no pre-checked recommended answer (AC5)
- 2026-12-21T12:22:08.924Z - task-added: T9: Lane E: turn guard catches unbacked action claims (AC6)
- 2026-12-21T12:22:09.167Z - task-added: T10: Lane F: schedule gate and gate guard (AC7, AC8)
- 2026-12-21T12:22:09.421Z - task-added: T11: Lane G: what-waits line and Needs-you list (AC9)
- 2026-12-21T12:22:09.660Z - task-added: T12: Lane H: structured run report, notify once per block (AC10)
- 2026-12-21T12:22:09.899Z - task-added: T13: Lane I: Desktop UI rule and component canon (AC11)
- 2026-12-21T12:22:10.141Z - task-added: T14: Verify: CHANGELOG/docs consistency across lanes (AC12)
- 2026-12-21T12:22:10.383Z - task-added: T15: Verify: CI green on PR into main (AC13)
- 2026-12-21T12:22:16.013Z - frozen: 13 criteria; checksum recorded
- 2026-12-21T12:22:16.260Z - started
- 2026-12-21T12:22:16.509Z - task-done: T1: Collect remaining context
- 2026-12-21T12:22:16.783Z - task-done: T2: Implement per plan
- 2026-12-21T12:22:17.031Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-21T12:24:53.091Z - task-attempt: T5: started (attempt 1) — 562-T5 wave 1
- 2026-12-21T12:24:53.343Z - task-attempt: T6: started (attempt 1) — 562-T6 wave 1
- 2026-12-21T12:24:53.588Z - task-attempt: T7: started (attempt 1) — 562-T7 wave 1
- 2026-12-21T12:24:53.862Z - task-attempt: T8: started (attempt 1) — 562-T8 wave 1
- 2026-12-21T12:24:54.126Z - task-attempt: T9: started (attempt 1) — 562-T9 wave 1
- 2026-12-21T12:24:54.376Z - task-attempt: T10: started (attempt 1) — 562-T10 wave 1
- 2026-12-21T12:26:30.881Z - task-attempt: T8: failed (attempt 2) — worker refused: dispatch was subagent-dispatch, not task-implementer-input; nothing written
- 2026-12-21T12:26:31.138Z - task-attempt: T8: started (attempt 3) — 562-T8 retry with T8.input.json
- 2026-12-21T12:30:57.058Z - ac-updated: AC1: "(A) A toast can carry one action and its own lifetime; an undo toast lasts 10 s, at most one undo toast is shown (a new one replaces the old, whose decision stands), and dismissing a review finding or moving an issue offers Undo that restores the previous state. [verify: exec `cd apps/desktop && bun test src/components src/reviews src/issues`]" -> "(A) A toast can carry one action and its own lifetime; an undo toast lasts 10 s, at most one undo toast is shown (a new one replaces the old, whose decision stands), and moving an issue on the Issues board offers Undo that restores the previous status through the same move request. [verify: exec `cd apps/desktop && bun test src/components src/issues`]" (Owner decision 2026-12-21: Keryx Desktop has no dismiss-finding action (Dismissed is display-only), so Undo covers the queue action that exists today, the issue move.)

## 2026-12-21 — AC1 narrowed
Owner chose to narrow AC1 to the Issues board move: Desktop has no dismiss-finding action. Lane A (PR #1688) concern 1 resolved.
- 2026-12-21T12:31:59.446Z - ac-updated: AC5: "(D) A reversible ask-user question opens with no option checked, the Recommended badge still shown; Enter with nothing checked sends no answer; irreversible questions behave as before. [verify: exec `cd apps/desktop && bun test src/session`]" -> "(D) A reversible ask-user question shows an option pre-selected only when the recommendation journal's arm marks it preselected (arm A); in the other arms nothing is checked or highlighted on open, in the Desktop and in the TUI, so one Enter sends no answer; what the screen shows matches the journal's preselected flag; irreversible questions behave as before. [verify: exec `bun test src/tui/composer-choice.test.ts src/tui/ask-user-bridge.test.ts && cd apps/desktop && bun test src/session`]" (Owner decision 2026-12-21: keep the recommendation-journal experiment honest — the screen follows the arm's preselection instead of dropping it everywhere; fixes the TUI first-row highlight and the Desktop pre-check in arms B/C/D.)

## 2026-12-21 — AC5 rewritten
Lane D first result dropped preselection in every arm while the journal kept recording preselected:true for arm A. Owner chose: the screen follows the arm (A preselects; B/C/D nothing selected). Rework dispatched to Sonnet.
- 2026-12-21T12:31:59.765Z - task-attempt: T8: failed (attempt 4) — result dropped arm A preselection while journal records it; owner chose follow-the-arm; rework
- 2026-12-21T12:32:00.010Z - task-attempt: T8: started (attempt 5) — 562-T8 rework: follow the arm (Sonnet)
Re-plan (attempt budget 5 reached, counts inflated by failed/started pairs): materially different approach — honour the journal arm on both surfaces instead of dropping preselection; model Haiku → Sonnet.

## 2026-12-21 — lane F defaults accepted
Owner accepted the six gate defaults (60 min fallback interval; exit 0 for skipped-no-work, 1 for gate-unreachable/gate-failed; unreadable runs.jsonl → no fallback; strict argument pinning and project-path refusal; --gate-arg=-x form; 50×500 item bounds, fallback without items). PR #1693.
Lane B: "Work on this flow" drops to plain while a state primary exists (one-primary rule) — accepted by orchestrator per plan matrix.
Lane C: undefined-var fallbacks kept as rendered (transparent textarea/review-mode, --fg for tone-ok/warn) — follow-up candidate.
- 2026-12-21T12:47:53.512Z - task-done: T5: Lane A: undo toasts (AC1)
- 2026-12-21T12:51:25.004Z - task-done: T9: Lane E: turn guard catches unbacked action claims (AC6)
- 2026-12-21T14:01:54.923Z - task-done: T8: Lane D: no pre-checked recommended answer (AC5)
- 2026-12-21T14:01:55.167Z - task-done: T10: Lane F: schedule gate and gate guard (AC7, AC8)
- 2026-12-21T14:02:29.143Z - task-attempt: T12: started (attempt 1) — 562-T12 wave 2
- 2026-12-21T15:13:11.381Z - ac-updated: AC10: "(H) An external `claude` agent-task run is given a run-report schema; `did_work`, `blocked` and `notify` are stored in the trigger record; a notification is sent once per distinct block (same block key twice → one notification), redacted and rate-limited. [verify: exec `bun test src/trigger src/scheduler src/commands/trigger`]" -> "(H) Every agent-task turn is asked to end with a run report {did_work, summary, blocked, block_reason?, notify?}, parsed strictly and stored in the trigger record (a missing or malformed report is recorded as absent and never changes the outcome); when the run has a delivery sink (keryx serve / hub), a notification is sent once per distinct block (same block key twice → one notification), redacted, capped and rate-limited; without a sink it is recorded as undelivered. [verify: exec `bun test src/trigger src/scheduler src/commands/trigger`]" (Owner decision 2026-12-21: agent-task runs only in-process (no external CLI path), so the report is requested by the prompt and checked by the parser; wire the existing digest sink for runs under serve in this lane.)

## 2026-12-21 — AC10 rewritten, lane H continues
agent-task has no external CLI path; report requested by prompt and parsed. Owner chose to wire the delivery sink (serve/hub) inside lane H.
- 2026-12-21T15:13:58.438Z - task-done: T6: Lane B: one primary next step, actionable Blocked badge (AC2, AC3)
- 2026-12-21T15:13:58.686Z - task-done: T7: Lane C: token guard test and stray colour literals (AC4)
- 2026-12-21T15:14:39.612Z - task-attempt: T11: started (attempt 1) — 562-T11 wave 2
- 2026-12-21T15:14:40.078Z - task-attempt: T13: started (attempt 1) — 562-T13 wave 2
- 2026-12-21T15:16:06.101Z - ac-updated: AC10: "(H) Every agent-task turn is asked to end with a run report {did_work, summary, blocked, block_reason?, notify?}, parsed strictly and stored in the trigger record (a missing or malformed report is recorded as absent and never changes the outcome); when the run has a delivery sink (keryx serve / hub), a notification is sent once per distinct block (same block key twice → one notification), redacted, capped and rate-limited; without a sink it is recorded as undelivered. [verify: exec `bun test src/trigger src/scheduler src/commands/trigger`]" -> "(H) Every agent-task turn is asked to end with a run report {did_work, summary, blocked, block_reason?, notify?}, parsed strictly and stored in the trigger record (a missing or malformed report is recorded as absent and never changes the outcome); a notification is produced once per distinct block (same block key twice → one notification), redacted, capped and rate-limited; it is sent directly when the run has a delivery sink, queued for the keryx serve ticker to send when the run has none but the project has a delivery target configured, and recorded as undelivered only when no delivery target exists. [verify: exec `bun test src/trigger src/scheduler src/commands/trigger`]" (Owner chose to wire delivery so notifications actually reach the user; OS-timer runs have no hub, so they queue for the serve ticker instead of being dropped.)

## 2026-12-21 — AC10 refined
OS-timer agent-task runs have no hub: they queue the notification for the serve ticker when a delivery target is configured; undelivered only without any target. Lane H continues.
- 2026-12-21T15:30:59.916Z - task-done: T11: Lane G: what-waits line and Needs-you list (AC9)
- 2026-12-21T16:15:10.500Z - task-done: T13: Lane I: Desktop UI rule and component canon (AC11)
- 2026-12-21T16:32:33.386Z - task-done: T12: Lane H: structured run report, notify once per block (AC10)
- 2026-12-21T16:35:24.599Z - task-done: T14: Verify: CHANGELOG/docs consistency across lanes (AC12)

## 2026-12-21 — AC9 kept; filters to be built
Review round 1 of PR #1702 found the what-waits clauses open unfiltered views and the reviews clause keeps a stale count after a failed refresh. Owner chose: build the filters (Flows "Needs you" filter + board view, Reviews focus on waiting reviews) and drop a failed reviews source, in the fix round; AC9 stays.
- 2026-12-21T17:38:28.536Z - ac-updated: AC1: "(A) A toast can carry one action and its own lifetime; an undo toast lasts 10 s, at most one undo toast is shown (a new one replaces the old, whose decision stands), and moving an issue on the Issues board offers Undo that restores the previous status through the same move request. [verify: exec `cd apps/desktop && bun test src/components src/issues`]" -> "(A) A toast can carry one action and its own lifetime; an undo toast lasts 10 s of time it is neither hovered nor focused (the timer pauses on hover/focus), at most one undo toast is shown (a new one replaces the old, whose decision stands), and moving an issue on the Issues board offers Undo that restores the previous status through the same move request — an Undo that cannot run is reported, never dropped silently. [verify: exec `cd apps/desktop && bun test src/components src/issues`]" (Owner decision 2026-12-21 (review round 1 of PR #1702, review-frontend-w2:F-001 upheld): pause on hover/focus for WCAG 2.2.1; Undo must not be dropped (review-highload-w2:F-001).)
- 2026-12-21T17:38:28.799Z - ac-updated: AC10: "(H) Every agent-task turn is asked to end with a run report {did_work, summary, blocked, block_reason?, notify?}, parsed strictly and stored in the trigger record (a missing or malformed report is recorded as absent and never changes the outcome); a notification is produced once per distinct block (same block key twice → one notification), redacted, capped and rate-limited; it is sent directly when the run has a delivery sink, queued for the keryx serve ticker to send when the run has none but the project has a delivery target configured, and recorded as undelivered only when no delivery target exists. [verify: exec `bun test src/trigger src/scheduler src/commands/trigger`]" -> "(H) Every agent-task turn is asked to end with a run report {did_work, summary, blocked, block_reason?, notify?}, parsed and stored in the trigger record including the sanitised, capped summary (a missing or malformed report is recorded as absent and never changes the outcome); a notification is produced once per distinct block, a block that clears (a later report not blocked) resets its key so the same block recurring notifies again; notifications are redacted, capped and rate-limited, queued for the keryx serve ticker when a delivery target is configured, never recorded as queued unless the enqueue succeeded, and recorded as undelivered when no delivery target exists. [verify: exec `bun test src/trigger src/scheduler src/commands/trigger`]" (Owner decisions 2026-12-21 (review round 1 of PR #1702): dedupe resets on recovery (review-logic-w3:F-002 upheld), summary stored (review-logic-w1:F-001 upheld); production has no direct-send path, delivery is queue-only (review-testing-practices-w2:F-103); enqueue failures must not be recorded queued (review-highload-w3:F-002).)

## 2026-12-21 — review round 1 of PR #1702
75 findings (0 blocker, 8 major, 46 minor, 21 info); owner upheld 4 owner-decision findings, dismissed review-performance-w2:F-001. AC1 and AC10 rewritten. Fix round: lanes FX-A..FX-E.
- 2026-12-21T17:39:31.647Z - task-added: T16: Review fix: FX-A desktop issues/toast/approvals
- 2026-12-21T17:39:31.898Z - task-added: T17: Review fix: FX-B desktop flows + AC9
- 2026-12-21T17:39:32.148Z - task-added: T18: Review fix: FX-C notifications + run report
- 2026-12-21T17:39:32.406Z - task-added: T19: Review fix: FX-D schedule gate
- 2026-12-21T17:39:32.665Z - task-added: T20: Review fix: FX-E turn guard, TUI, rules, docs
- 2026-12-21T17:40:17.500Z - task-attempt: T16: started (attempt 1) — review round 1 fix lane
- 2026-12-21T17:40:17.772Z - task-attempt: T17: started (attempt 1) — review round 1 fix lane
- 2026-12-21T17:40:18.030Z - task-attempt: T18: started (attempt 1) — review round 1 fix lane
- 2026-12-21T17:40:18.288Z - task-attempt: T19: started (attempt 1) — review round 1 fix lane
- 2026-12-21T17:40:18.545Z - task-attempt: T20: started (attempt 1) — review round 1 fix lane
- 2026-12-21T18:08:50.780Z - task-done: T16: Review fix: FX-A desktop issues/toast/approvals
- 2026-12-21T18:08:51.028Z - task-done: T17: Review fix: FX-B desktop flows + AC9
- 2026-12-21T18:31:38.979Z - task-done: T20: Review fix: FX-E turn guard, TUI, rules, docs
- 2026-12-21T18:36:44.329Z - task-done: T19: Review fix: FX-D schedule gate
- 2026-12-21T19:18:41.185Z - task-done: T18: Review fix: FX-C notifications + run report
