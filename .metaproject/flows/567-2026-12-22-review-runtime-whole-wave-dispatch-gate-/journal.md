# Flow Journal

- 2026-12-22T10:40:46.652Z - flow created
- 2026-12-22T10:42:47.222Z - task-added: T5: Whole-wave review dispatch: review_dispatch tool and review next --run; skill text
- 2026-12-22T10:42:47.479Z - task-added: T6: Review gate runs before a toolless reply is accepted as final
- 2026-12-22T10:42:47.735Z - task-added: T7: Bounded waits: permission request cap, absolute paused-time cap
- 2026-12-22T10:42:47.982Z - task-added: T8: Desktop publish records the publication in review.json
- 2026-12-22T10:42:48.221Z - task-added: T9: CHANGELOG and guide updates
- 2026-12-22T10:42:48.462Z - task-added: T10: CI green on the draft PR
- 2026-12-22T10:42:48.708Z - task-done: T1: Collect remaining context
- 2026-12-22T10:42:48.952Z - task-done: T2: Implement per plan
- 2026-12-22T10:42:49.213Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-22T10:42:52.476Z - frozen: 9 criteria; checksum recorded
- 2026-12-22T10:42:52.727Z - started
- 2026-12-22T10:43:00.429Z - task-attempt: T5: started (attempt 1) — 567-T5
- 2026-12-22T10:43:00.687Z - task-attempt: T6: started (attempt 1) — 567-T6
- 2026-12-22T10:43:00.923Z - task-attempt: T7: started (attempt 1) — 567-T7
- 2026-12-22T10:43:01.170Z - task-attempt: T8: started (attempt 1) — 567-T8

## T6 (2026-12-22) DONE_WITH_CONCERNS
- Held toolless reply: gate runs at its single call site; the reply is held (no onAssistantText/assistant_final) until the gate declines; every other exit releases it.
- Behaviour notes (needs_operator in the worker result, answered by the task brief, which asked that the reply not be emitted before the nudge): [review-gate] decline line and the no-tool-call warning now print before the held reply; at the round limit a held reply is still shown (so it is not lost); blocked plan item no longer stops follow-through while a package is open.
- Concern: streamed text deltas are still rendered live; only the final-reply signals are held.
- Tests not run locally (CI rule).
- 2026-12-22T10:51:04.779Z - task-done: T6: Review gate runs before a toolless reply is accepted as final

## T8 (2026-12-22) DONE_WITH_CONCERNS
- Desktop publish calls recordPublication(once) on the PR review.json after confirmPublicationReceipt; idempotent under the review.json lock by (round, headSha) and by url; crash-resume records a missing entry before refusing a second submit.
- url-less receipt {posted:true} counts as published in both receiptPublished and desk-run-store (shared parsePublicationReceipt); {url:""} no longer counts.
- Record failure surfaces as PublicationState.reviewStateWarning (Desktop UI does not render it yet); the automatic path returns void so a failure there is not surfaced.
- Touched review-state.ts (once/recorded) and desk-publication-types.ts beyond the listed files; additive.
- Noticed, not fixed: stale comment publish.ts:361; prepare() reads receipt.url directly.
- Tests not run locally (CI rule).
- 2026-12-22T10:51:39.519Z - task-done: T8: Desktop publish records the publication in review.json

## T7 (2026-12-22) DONE_WITH_CONCERNS
- Desktop permission asks capped by KERYX_ACP_PERMISSION_TIMEOUT_MS (default 30 min, clamped 1 s..24 h): on expiry the request is withdrawn and the call denied; late answer absorbed.
- Paused time capped by KERYX_SUBAGENT_MAX_PAUSED_MS (default 60 min absolute, 0 disables) in reviewerDeadline, the spawn backstop and the child deadline.
- Concern: the model sees the generic denial text, not "timed out" (needs agent.ts denialOutput change; follow-up). Real short timers in tests may flake under load.
- Tests not run locally (CI rule).
- 2026-12-22T10:52:11.532Z - task-done: T7: Bounded waits: permission request cap, absolute paused-time cap

## T5 (2026-12-22) DONE_WITH_CONCERNS
- dispatch-wave core (reviewNext apply → inputs/<reviewer>-w<n>.json validated by checkDispatch → driver model from review tier → planWaves/executeWaves up to maxParallel → save reply → one backoff retry for empty/rate_limited → reviewNext) with review_dispatch tool and keryx review next --run (keryx shell --print child per reviewer).
- maxParallel: option > plan.json launchOptions > desk/session review options > 10.
- review_dispatch is excluded from unattended runs and denied with spawn_subagent.
- Concerns: ACP server wraps spawn_subagent with host toolCallId/subagent observer after the roster is built, review_dispatch held the unwrapped tool (fix task T11); agent-loop spawn_subagent special-cases do not apply (one delegate approval per wave in ask mode); inputs omit optional brief fields (layers, known_findings, pr/memory/rules); wave-batched not sliding window; --run child not tested end to end.
- Tests not run locally (CI rule).
- 2026-12-22T11:03:01.151Z - task-done: T5: Whole-wave review dispatch: review_dispatch tool and review next --run; skill text
- 2026-12-22T11:03:01.403Z - task-added: T11: ACP: review_dispatch spawns through the wrapped spawn_subagent (host toolCallId, subagent observer)

## T11 (2026-12-22) done by the orchestrator
- Small fix from the T5 concern, made inline rather than dispatched (two edits and one test): rebindReviewDispatch rebuilds review_dispatch over the ACP-wrapped spawn_subagent; server.ts calls it after the wrappers. health --changed eslint,typescript PASS; tests not run locally.
- 2026-12-22T11:04:27.956Z - task-done: T11: ACP: review_dispatch spawns through the wrapped spawn_subagent (host toolCallId, subagent observer)
- 2026-12-22T11:04:32.283Z - task-attempt: T9: started (attempt 1) — 567-T9

## T9 (2026-12-22) DONE_WITH_CONCERNS
- CHANGELOG [Unreleased] (1 Added, 3 Fixed), review-with-a-record guide, cli-reference, desktop-app docs. Orchestrator added [--run] to the review --help usage line and the guide quote.
- 2026-12-22T11:06:38.502Z - task-done: T9: CHANGELOG and guide updates
- 2026-12-22T11:45:40.200Z - task-added: T12: Fix CI failures on PR 1733 head 82c9ea0
- 2026-12-22T11:45:40.505Z - task-attempt: T12: started (attempt 1) — 567-T12

## T12 (2026-12-22) CI failures on 82c9ea0
- 16 scenario tests: stale recording fingerprints (review_dispatch added to the tool list). Refreshed with KERYX_SCENARIO_FINGERPRINT=write, one local run approved by the owner; only the 10 .meta.json files changed, each gained review_dispatch only. That run exits 1 by design (first replay per scenario is checked against the old fingerprint). Not an approvals regression, as first reported.
- 1 test: review_dispatch had no ACP kind; mapped to think, like spawn_subagent.
- 2 tests: core dispatch-wave.ts imported the harness scheduler; the runner is now injected (src/harness/parallel/bounded-run.ts). Allowlist unchanged.
- typecheck-and-tests and AC8 full suite only aggregate the shards. opentui native (darwin-arm64) never got a hosted runner; same on main.
- 2026-12-22T11:53:07.941Z - task-done: T12: Fix CI failures on PR 1733 head 82c9ea0

## Merge of main 8b41b6550 (2026-12-22)
- CI on 8896963c9 was green before the merge. Text conflict in CHANGELOG only; all bullets of both sides kept.
- Semantic conflict found: main taught readDrivers to skip reviewer-input payloads in drivers/, but review next has its own reader; a payload sorts before the driver and review_dispatch would have written the model into it. Same filter applied there, with a regression test.
- Checked, no change needed: Desktop maxRetries recovery vs. the held reply and wait caps; compose/shortening vs. the publication record (still after the confirmed receipt); Wave C full-id text, mirrors identical.

## First live run of `review next --run` (2026-12-22, run by the parent session at dd608dc18)
- The wave worked; four defects fixed: raw/ held the rendered terminal session (now the final reply, read from the child events file); token use was lost (now a KERYX_USAGE line, a retry keeps the first attempt cost); a missing session model failed once per reviewer (now one refusal before anything is built, documented in --help); each child left a project session and joined the bus (now a temporary KERYX_DATA_DIR and KERYX_BUS=off).
- Checked with the real keryx shell child against a loopback stub model: raw/ is exactly the reply plus the usage line, no session or bus file remains. No provider was called.
- `review start --reviewers` does not limit the round: slice writes drivers for the required set. That code is identical to main, so it predates this PR; `review next --reviewers` is the flag that limits a wave.

## After merging main 6a4d75ed7 (Auto mode limits), 2026-12-22
- The Desktop permission cap already covered cards past Auto mode's limit (one asker for every request), but its denial read as "not confirmed by the operator" and was remembered as a refusal. The answer now carries `unanswered`; the model reads "nobody answered". This closes the T7 concern about the generic denial text. Silence still keeps permission questions with the human.
- The review gate lets a stop through when a card of the open review was put to a person and not confirmed: any "no" in Auto mode, silence in every mode. Declined publications and other packages do not count.
