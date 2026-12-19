# Flow Journal

- 2026-12-19T18:48:15.359Z - flow created
- Dispatched run: no operator, so the metrics question and the first-green question are skipped; standard review.
- Decision: append-only plan notes instead of a per-request throwaway tail (context.md has the evidence). This departs from the brief's wording "at the tail of each request" and is reported to the caller.
- 2026-12-19T18:49:25.730Z - frozen: 8 criteria; checksum recorded
- 2026-12-19T18:49:26.046Z - started
- 2026-12-19T18:49:30.176Z - task-done: T1: Collect remaining context
- 2026-12-19T18:49:30.484Z - task-attempt: T2: started (attempt 1)
- 2026-12-19T19:10:25.268Z - task-done: T2: Implement per plan
- 2026-12-19T19:10:25.618Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-19T19:31:33.113Z - ac-updated: Parent session relaxed the brief's 'never persist the plan into history' constraint: review showed that notes held outside history were lost on /compact copy and in-process reload. Plan notes are now hidden harness messages in history (AC2 reworded, AC9 added).
- Review round 1 (head 6a192b8bd, 8 reviewers, `.metaproject/reviews/2026-12-19-review-flow-main/raw/`): three major causes. (a) notes lost on a no-op /compact (highload, logic); (b) notes lost on in-process resume (architecture; degradation as a question); (c) native sessions re-sent a note under an old control marker (regression). Minor: plan ids and titles not flattened under the trusted marker (security); the whole plan re-appended with the stale line (performance); wrap-up rounds never noted a revised plan (logic, testing); agent-level wiring untested (testing). Info: a user message after a tool result may cut OpenAI in-loop reasoning (not verified).
- Fixes: (a), (b): notes are stored in history (decision and reason in plan.md); (c): one control marker per native runtime session, and the marker is no longer stored; ids and titles are flattened and capped; the stale reminder is its own note, once per turn; wrap-up rounds append the plan after their own compaction.
- Skipped review-orchestrator steps: dispatch-check, mutation pass, verifier and premise agents, readiness and complete. Findings were checked by reading the code and by the tests written for them. The review package stays in the worktree, not committed: it holds local machine paths and this repository is public.
- Verified before commit: typecheck clean; eslint clean on changed files (one `prefer-const` error found and fixed); 344 impacted and changed test files, 5830 pass, 0 fail (run with an empty GIT_TEMPLATE_DIR, a local git hook refuses fixture commits). Not verified: any live provider call, the full suite, CI.
- Open: a user message now follows a tool result when the plan changes (OpenAI may drop in-loop reasoning once; templates that reject user-after-tool would fail); not checked live.
