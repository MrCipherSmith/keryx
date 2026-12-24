# Flow Journal

- 2026-12-23T13:21:42.191Z - flow created
- 2026-12-23T13:23:20.517Z - task-added: T5: Refuse the default branch as a flow or lane branch
- 2026-12-23T13:23:21.032Z - task-added: T6: Refuse review start --flow and name the command that links a round
- 2026-12-23T13:23:21.662Z - task-added: T7: review loop --task compares only the rounds of that task
- 2026-12-23T13:23:22.300Z - task-added: T8: Count tries, not log entries, wherever attempts are shown or capped
- 2026-12-23T13:23:22.905Z - task-added: T9: flow next --ready reports flow.max_task_workers
- 2026-12-23T13:23:23.409Z - task-added: T10: Changelog and CLI reference for the five commands
- 2026-12-23T13:23:23.971Z - task-added: T11: Review of the whole flow branch before the final pull request
- 2026-12-23T13:23:24.533Z - task-added: T12: Type check, lint and green CI of the final draft pull request
- 2026-12-23T13:23:25.057Z - task-depends-set: T7: dependsOn T6, T8 (was empty) — T7 changes src/commands/review.ts and src/review/loop.ts, which T6 and T8 change first
- 2026-12-23T13:23:25.554Z - task-done: T1: Collect remaining context
- 2026-12-23T13:23:26.110Z - task-done: T2: Implement per plan
- 2026-12-23T13:23:26.625Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-23T13:23:27.155Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-23T13:23:27.971Z - task-planned: T5: tier standard, 3 file(s)
- 2026-12-23T13:23:29.013Z - task-planned: T6: tier deep, 2 file(s)
- 2026-12-23T13:23:30.682Z - task-planned: T7: tier deep, 3 file(s)
- 2026-12-23T13:23:32.424Z - task-planned: T8: tier deep, 7 file(s)
- 2026-12-23T13:23:33.608Z - task-planned: T9: tier standard, 4 file(s)
- 2026-12-23T13:23:34.438Z - task-planned: T10: tier light, 3 file(s)
- 2026-12-23T14:40:37.339Z - frozen: 6 criteria; checksum recorded
- 2026-12-23T14:40:37.965Z - started: flow branch: fix/flow-lane-followups

## 2026-12-23 Plan accepted
- Owner, question tool in the trial session: asked to accept the plan of six lane tasks and the mode (a draft pull request per task, merged into `fix/flow-lane-followups`, nothing further). Answer: «Accept the plan (Recommended)». The option said that `review start --flow` is refused and not bound.
- Execution statistics are collected: the task that started this flow orders it (AC11 of flow 571).
- 2026-12-23T14:49:36.183Z - task-attempt: T5: started (attempt 1) — 574-T5
- 2026-12-23T14:49:36.958Z - task-lane-set: T5: fix/flow-lane-followups-t5
- 2026-12-23T14:49:58.344Z - task-attempt: T6: started (attempt 1) — 574-T6
- 2026-12-23T14:49:59.591Z - task-lane-set: T6: fix/flow-lane-followups-t6
- 2026-12-23T14:50:15.688Z - task-attempt: T8: started (attempt 1) — 574-T8
- 2026-12-23T14:50:16.398Z - task-lane-set: T8: fix/flow-lane-followups-t8
- 2026-12-23T14:52:24.324Z - task-planned: T5: tier standard, 4 file(s)
- 2026-12-23T14:53:23.784Z - task-planned: T8: tier deep, 8 file(s)

## 2026-12-23 T5 and T8: files added on the way
- T5 asked for `src/flow/lane.ts`, T8 for `src/flow/resume-handoff.test.ts` (it pins the old number). No other lane held them; both granted by a re-plan.
- T8 marked `resume.attempts` of `flow next --json` as a question for the operator (tries or log entries). Not asked: the accepted AC4 says `flow next` shows tries.
- 2026-12-23T14:53:49.495Z - task-attempt: T9: started (attempt 1) — 574-T9
- 2026-12-23T14:53:50.258Z - task-lane-set: T9: fix/flow-lane-followups-t9
- 2026-12-23T14:54:32.775Z - task-lane-set: T5: fix/flow-lane-followups-t5 -> https://github.com/MrCipherSmith/keryx/pull/1785
- 2026-12-23T14:55:01.365Z - task-lane-set: T6: fix/flow-lane-followups-t6 -> https://github.com/MrCipherSmith/keryx/pull/1786
- 2026-12-23T14:55:15.628Z - task-lane-set: T8: fix/flow-lane-followups-t8 -> https://github.com/MrCipherSmith/keryx/pull/1787
- 2026-12-23T14:57:40.622Z - task-lane-set: T9: fix/flow-lane-followups-t9 -> https://github.com/MrCipherSmith/keryx/pull/1788
- 2026-12-23T14:58:40.890Z - task-attempt: T5: failed (attempt 2) — Review round 1 on cc7ad55cb: 2 minor findings (refusal reason; two tests masked by the new guard)
- 2026-12-23T14:58:41.877Z - task-planned: T5: tier deep, 4 file(s)
- 2026-12-23T14:58:42.435Z - task-attempt: T5: started (attempt 3) — Fix round 1 in the same lane
- 2026-12-23T15:02:00.471Z - task-attempt: T6: failed (attempt 2) — Review round 1 on 43bf3086d: 1 minor finding (review-help.test.ts still lists --flow for start)
- 2026-12-23T15:02:01.271Z - task-planned: T6: tier deep, 3 file(s)
- 2026-12-23T15:02:01.764Z - task-attempt: T6: started (attempt 3) — Fix round 1 in the same lane
- 2026-12-23T15:05:05.851Z - task-planned: T9: tier standard, 5 file(s)

## 2026-12-23 Every lane is red on one repository test
- `src/flow/verify-exec-files.test.ts` requires each test file named in a `[verify: exec]` criterion to exist. AC2, AC3 and AC5 name files that three different lanes create, so no lane can be green alone.
- Decision: use the list that test keeps for this (`KNOWN_MISSING`, as flow 543 did). T9 adds the two files of T6 and T7 to it and lands first; T6 and T7 each remove their own line. T9, T6 and T7 are re-planned with that file. The list is empty for this flow once T7 lands.
- 2026-12-23T15:08:58.800Z - task-attempt: T8: failed (attempt 2) — Review round 1 on 815d7044e: 1 major (Desktop shows the stored count), 4 minor
- 2026-12-23T15:08:59.785Z - task-planned: T8: tier deep, 8 file(s)
- 2026-12-23T15:09:00.293Z - task-attempt: T8: started (attempt 3) — Fix round 1 in the same lane

## 2026-12-23 T8 review round 1: where each finding goes
- Fixed in T8: a damaged record (stored count above the log) shows different numbers in `flow status` and `flow next`; overlapping sessions are counted by an unstated rule; the open-retry count has no test.
- Desktop (`apps/desktop/src-tauri/src/flows/parse.rs`, `apps/desktop/dev/bridge.ts`) still shows the stored count. AC4 does not name it and it is not in the accepted plan: T8 narrows its wording to the CLI and the dispatcher; Desktop is a follow-up for the owner.
- Help text and comment in `src/commands/review.ts`: T6 holds the file, T7 corrects them. `docs/docs/guides/review-with-a-record.md`: T10.
- T8 merge is on hold: the Desktop finding is an open `major`, and merging with it is an exception only the owner can grant. The parent session is asking the owner. Fixes and rounds of T8 go on; T7 depends on T8 and waits with it.
- 2026-12-23T15:10:24.818Z - task-attempt: T9: failed (attempt 2) — Review round 1 on 4fd2428cb: 1 major (src/cli.test.ts pins the old help line)
- 2026-12-23T15:10:25.594Z - task-planned: T9: tier deep, 6 file(s)
- 2026-12-23T15:10:26.093Z - task-attempt: T9: started (attempt 3) — Fix round 1 in the same lane
- Changed: the `review loop` help text in `src/commands/review.ts` is an open `minor` of T8, so passing it to T7 would also merge T8 with an open finding. T8 corrects it itself after T6 has landed and released the file.
- 2026-12-23T15:13:05.947Z - task-attempt: T8: failed (attempt 4) — Review round 2 on f2432e226: nothing new; still open: Desktop major (owner decides), review.ts help minor (after T6 lands)

## 2026-12-23 Owner decision: the Desktop finding of T8 is deferred
- Question (asked by the parent session, answer relayed by it at about 15:15Z): may T8 merge while the Desktop `major` is open?
- The owner, word for word: «Отложить, влить T8 (Recommended)». The option read: the finding stays open and is recorded as a separate task for later; T8 merges into the flow branch once its other findings are fixed.
- Accepted follow-up, not part of this flow: `parse_task` in `apps/desktop/src-tauri/src/flows/parse.rs` and `apps/desktop/dev/bridge.ts` show the stored `attempts.count`; they should count tries by the rule of `taskAttemptCount` in `src/flow/machine.ts` (review finding T8-R1-01, reported twice).
- The exception covers this finding only. The `review loop` help text still has to be fixed in T8, with a round and green CI after it.
- 2026-12-23T15:29:56.566Z - task-attempt: T9: failed (attempt 4) — CI on 3181223c8: src/lib/import-policy.live.test.ts, flow-ready.ts imports task-workers past the flow facade
- 2026-12-23T15:29:57.375Z - task-planned: T9: tier deep, 7 file(s)
- 2026-12-23T15:29:57.883Z - task-attempt: T9: started (attempt 5) — Fix after red CI, same lane
- T9 gets `src/flow/service.ts` (one re-export), a file T8 also holds. Allowed because T8 is not running and lands after T9; T8 merges the flow branch before its next push.

## 2026-12-23 `review loop --task T9` escalated on T8 findings
- After the clean third round of T9 (head 563d5a6c3) the command reported ESCALATE, 2 repetition signals across 9 rounds. Both are T8 findings on pull request 1787; one is deferred by the owner, the other waits for T6 to land.
- Not treated as a stop for T9: none of its own findings repeats. This is the defect of AC3, which T7 fixes.
- 2026-12-23T15:46:07.171Z - task-lane-set: T9: fix/flow-lane-followups-t9 -> https://github.com/MrCipherSmith/keryx/pull/1788
- 2026-12-23T15:46:13.118Z - task-done: T9: flow next --ready reports flow.max_task_workers

## 2026-12-23 Lane landed: T9 (AC5)
- Pull request https://github.com/MrCipherSmith/keryx/pull/1788, merge commit 851cdf51f, 15:46:11Z.
- Tier and model: started standard/sonnet, raised to deep/opus on the first fix.
- Rounds: 3. Round 1: one major (pinned help line in `src/cli.test.ts`), one info. Round 2: nothing new. Round 3, on the facade fix: clean.
- CI found one defect no reviewer saw: `flow-ready.ts` imported past the flow facade (`src/lib/import-policy.live.test.ts`, 151 over 150).
- Not run in any round: mutation pass, local tests. Rounds 2 and 3 used only one reviewer each, not the computed roster of 8.
- Commits without a round: none.
- The review packages (about 6.6 MB each) stay local and are not committed.
- 2026-12-23T15:46:43.912Z - task-planned: T6: tier deep, 4 file(s)
- 2026-12-23T16:02:12.785Z - task-lane-set: T5: fix/flow-lane-followups-t5 -> https://github.com/MrCipherSmith/keryx/pull/1785
- 2026-12-23T16:02:20.075Z - task-done: T5: Refuse the default branch as a flow or lane branch

## 2026-12-23 Lane landed: T5 (AC1)
- Pull request https://github.com/MrCipherSmith/keryx/pull/1785, merge commit 6f9074503, 16:02:17Z.
- Tier and model: started standard/sonnet, raised to deep/opus on the fix.
- Rounds: 2. Round 1 unclean, round 2 clean on 4404fdda5.
- Commits without a round: deb4166cc, a conflict-free merge of the flow branch (all checks green on it).
- Not run in any round: mutation pass, local tests.
- 2026-12-23T16:03:19.401Z - task-lane-set: T6: fix/flow-lane-followups-t6 -> https://github.com/MrCipherSmith/keryx/pull/1786
- 2026-12-23T16:03:28.205Z - task-done: T6: Refuse review start --flow and name the command that links a round

## 2026-12-23 Lane landed: T6 (AC2)
- Pull request https://github.com/MrCipherSmith/keryx/pull/1786, merge commit 79fb7da29, 16:03:25Z.
- Tier and model: deep/opus.
- Rounds: 3. Round 1 unclean, round 2 clean, round 3 clean on f6666f829 (one line removed from the missing-tests list, one reviewer).
- Commits without a round: a975c87ca, a conflict-free merge of the flow branch.
- Its checks ran before T5 landed; the final pull request covers the two together.
- Not run in any round: mutation pass, local tests.
- 2026-12-23T16:03:46.895Z - task-planned: T8: tier deep, 9 file(s)
- 2026-12-23T16:03:47.430Z - task-attempt: T8: started (attempt 5) — Help text of review loop, after T6 landed; same lane
- 2026-12-23T16:07:20.504Z - task-attempt: T8: failed (attempt 6) — Review round 3 on 52c3603f4: help text closed; pull request text stale (minor, three reviewers); Desktop deferred by the owner
- 2026-12-23T16:07:21.356Z - task-planned: T8: tier deep, 9 file(s)
- 2026-12-23T16:07:21.885Z - task-attempt: T8: started (attempt 7) — Pull request text corrected by the orchestrator, no commit; recheck on the same head
- 2026-12-23T16:19:24.657Z - task-lane-set: T8: fix/flow-lane-followups-t8 -> https://github.com/MrCipherSmith/keryx/pull/1787
- 2026-12-23T16:19:30.471Z - task-done: T8: Count tries, not log entries, wherever attempts are shown or capped

## 2026-12-23 Lane landed: T8 (AC4)
- Pull request https://github.com/MrCipherSmith/keryx/pull/1787, merge commit 2b6774fdf, 16:19:28Z.
- Tier and model: deep/opus.
- Rounds: 4. Round 1 unclean (8 reviewers). Round 2 nothing new, two defects open. Round 3 closed the help text and found the pull request text stale. Round 4, same head, closed that.
- Merged with one `major` open, by the owner's decision above: Desktop shows the stored count (T8-R1-01).
- Commits without a round: ec1e67307, a conflict-free merge of the flow branch.
- Not run in any round: mutation pass, local tests.
- 2026-12-23T16:19:46.428Z - task-planned: T7: tier standard, 4 file(s)
- 2026-12-23T16:19:56.650Z - task-planned: T7: tier deep, 4 file(s)

## 2026-12-23 T7: tier depends on a fresh graph
- The first re-plan after T8 landed gave T7 standard/sonnet, because the code graph was stale. After `gdgraph build` the same command gave deep/opus (68 dependants), as accepted. T7 runs on opus.
- `src/flow/verify-exec-files.test.ts` is added to its files: T7 removes the last entry of flow 574 there.
- 2026-12-23T16:20:21.383Z - task-attempt: T7: started (attempt 1) — Lane fix/flow-lane-followups-t7
- 2026-12-23T16:20:22.040Z - task-lane-set: T7: fix/flow-lane-followups-t7
- 2026-12-23T16:27:30.488Z - task-planned: T7: tier standard, 5 file(s)
- T7 gets `src/review/managed.ts` for one `export` (`samePrRef`): the dispatch told it to reuse a function that is private there.
- 2026-12-23T16:27:40.506Z - task-planned: T7: tier deep, 5 file(s)
- 2026-12-23T16:28:49.163Z - task-lane-set: T7: fix/flow-lane-followups-t7 -> https://github.com/MrCipherSmith/keryx/pull/1789
- 2026-12-23T16:31:45.073Z - task-attempt: T7: failed (attempt 1) — Review round 1 on 22470050f: lane rounds recorded as report with a bare number, or as owner/repo#n, are left out (major); readTaskAttemptCount has no production caller (minor)
- 2026-12-23T16:31:45.860Z - task-planned: T7: tier deep, 6 file(s)
- 2026-12-23T16:31:46.387Z - task-attempt: T7: started (attempt 2) — Fix round 1, same lane

## 2026-12-23 T7 round 1: one contradiction between reviewers
- Testing read "a bare-number `report` round is not matched" as intended and asked for a test of it; logic, degradation and regression call it the defect. Decided: it matches. `report` is the default kind of `review ingest`, and leaving out a round of the lane hides a repetition.
- The matching uses `pullRequestOf` of `src/review/prior-round.ts`, passed in from the command, instead of `samePrRef`.
- `src/review/loop.test.ts` is added to the files: its attempt tests move to the function the command runs.
- 2026-12-23T16:36:39.562Z - task-attempt: T7: failed (attempt 2) — Review round 2 on e57f0a600: round 1 closed; the fix lost bare numbers for a lane on another host (major, five reviewers), and that path has no test (minor)
- 2026-12-23T16:36:40.624Z - task-planned: T7: tier deep, 6 file(s)
- 2026-12-23T16:36:41.126Z - task-attempt: T7: started (attempt 3) — Fix round 2, same lane
- 2026-12-23T16:41:27.161Z - task-attempt: T7: failed (attempt 3) — Review round 3 on e5d3791c7: code clean; the test table patches the target kind instead of recording it (minor, from a kind the dispatch invented)
- 2026-12-23T16:41:28.013Z - task-planned: T7: tier deep, 6 file(s)
- 2026-12-23T16:41:28.557Z - task-attempt: T7: started (attempt 4) — Fix round 3, test only, same lane
- 2026-12-23T16:57:06.513Z - task-attempt: T7: failed (attempt 4) — CI on 81aad7756: Tests (1/5) red, one test of T7 expects a throw that reviewCommand turns into exit 1; the code is right
- 2026-12-23T16:57:07.623Z - task-planned: T7: tier deep, 6 file(s)
- 2026-12-23T16:57:08.161Z - task-attempt: T7: started (attempt 5) — Fix the test of the unknown task id, same lane
- 2026-12-23T17:09:24.068Z - task-lane-set: T7: fix/flow-lane-followups-t7 -> https://github.com/MrCipherSmith/keryx/pull/1789
- 2026-12-23T17:09:30.261Z - task-done: T7: review loop --task compares only the rounds of that task

## 2026-12-23 Lane landed: T7 (AC3)
- Pull request https://github.com/MrCipherSmith/keryx/pull/1789, merge commit 867ee16cb, 17:09:28Z.
- Tier and model: deep/opus.
- Rounds: 5. Round 1 unclean (8 reviewers). Round 2: one major, the round 1 fix lost bare numbers for a lane on another host (5 of 5 reviewers), and that path had no test. Round 3: one minor in the tests. Round 4 clean on 81aad7756, then CI was red on one wrong test. Round 5 clean on a82bcaefa (one reviewer).
- CI found one defect no reviewer saw: a test expected a throw where `reviewCommand` exits 1. It was there since the first commit; three fix pushes had cancelled CI before its shard ended.
- Commits without a round: none.
- Not run in any round: mutation pass, local tests.

## 2026-12-23 Base merged into the flow branch
- `feat/flow-task-lanes` moved while this flow ran (flow 571's documentation of the mode). Merged as db2ba4e07 without conflicts, because T10 corrects sentences that exist only there.
- T10 gets one more file, `docs/docs/guides/flow-task-lanes.md`: it says keryx refuses only the recorded base, which T5 made wrong.
- 2026-12-23T17:10:14.199Z - task-planned: T10: tier standard, 4 file(s)
- With four files the tier of T10 is standard/sonnet; the accepted plan had light/haiku with three. The computed tier is used.
- 2026-12-23T17:10:40.841Z - task-attempt: T10: started (attempt 1) — Lane fix/flow-lane-followups-t10
- 2026-12-23T17:10:41.490Z - task-lane-set: T10: fix/flow-lane-followups-t10
- 2026-12-23T17:14:13.560Z - task-lane-set: T10: fix/flow-lane-followups-t10 -> https://github.com/MrCipherSmith/keryx/pull/1790
- 2026-12-23T17:17:09.724Z - task-attempt: T10: failed (attempt 1) — Review round 1 on 42ba42395: sample order of next --ready (minor), one changelog sentence too broad (info)
- 2026-12-23T17:17:13.007Z - task-planned: T10: tier deep, 4 file(s)
- 2026-12-23T17:17:13.649Z - task-attempt: T10: started (attempt 2) — Fix round 1, same lane

## 2026-12-23 First-green question answered
- The question of Phase 3 step 4 was put to the owner in the orchestrator session of flow 571 and relayed here at 17:24Z. Answer, word for word: «Стандартное ревью (Recommended)».
- Meaning as offered: review the whole flow branch, verify, open the final draft pull request into `feat/flow-task-lanes`, report. The deferred Desktop finding stays a follow-up. The final pull request is not merged.
- 2026-12-23T17:31:24.892Z - task-lane-set: T10: fix/flow-lane-followups-t10 -> https://github.com/MrCipherSmith/keryx/pull/1790
- 2026-12-23T17:31:30.411Z - task-done: T10: Changelog and CLI reference for the five commands

## 2026-12-23 Lane landed: T10 (AC6)
- Pull request https://github.com/MrCipherSmith/keryx/pull/1790, merge commit 37ad9eb38, 17:31:28Z.
- Tier and model: standard/sonnet, raised to deep/opus on the fix (two lines of text). The accepted plan had light/haiku.
- Rounds: 2. Round 1: one minor (sample order), one info. Round 2 clean on 380934698.
- Commits without a round: none.
- Not run in any round: mutation pass (no code changed), local tests.
- 2026-12-23T17:32:24.090Z - task-attempt: T11: started (attempt 1) — Whole-branch review round 1 on 26498425c
- 2026-12-23T17:37:09.371Z - task-attempt: T11: failed (attempt 1) — Branch round 1 on 26498425c: one minor, five places still say the flow branch is only never the base branch
- 2026-12-23T17:37:09.883Z - task-added: T13: Say in help, schema and types that the default branch is refused too
- 2026-12-23T17:37:12.748Z - task-planned: T13: tier deep, 5 file(s)
- 2026-12-23T17:37:13.280Z - task-depends-set: T12: dependsOn T11, T13 (was T5, T6, T7, T8, T9, T10) — The branch review added T13; verification runs after it

## 2026-12-23 Branch review round 1 (T11), on 26498425c
- Eight reviewers. One defect, minor, found by five of them: since T5 the flow branch may not be the default branch either, but the help line of `flow branch set`, the test that pins it, the flow schema, its published copy and a type comment still name the base branch only. No defect in how the five changes work together.
- Fixed as T13 in its own lane; T12 now waits for it. The regression reviewer read two other results, so its agreement is not independent.
- Not run: mutation pass, local tests.
- 2026-12-23T17:37:42.619Z - task-attempt: T13: started (attempt 1) — Lane fix/flow-lane-followups-t13
- 2026-12-23T17:37:43.250Z - task-lane-set: T13: fix/flow-lane-followups-t13
- 2026-12-23T17:39:43.719Z - task-lane-set: T13: fix/flow-lane-followups-t13 -> https://github.com/MrCipherSmith/keryx/pull/1792
- 2026-12-23T17:52:24.211Z - task-lane-set: T13: fix/flow-lane-followups-t13 -> https://github.com/MrCipherSmith/keryx/pull/1792
- 2026-12-23T17:52:31.033Z - task-done: T13: Say in help, schema and types that the default branch is refused too
- 2026-12-23T17:52:54.751Z - task-attempt: T11: started (attempt 2) — Recheck of the branch finding on 4a346969e, by the round of PR 1792
- 2026-12-23T17:52:55.489Z - task-done: T11: Review of the whole flow branch before the final pull request

## 2026-12-23 Lane landed: T13 (AC1)
- Pull request https://github.com/MrCipherSmith/keryx/pull/1792, merge commit 3c56e629a, 17:52:28Z.
- Tier and model: deep/opus (117 dependants of types.ts; the change there is a comment).
- Rounds: 1, clean on 4a346969e. The same three reviewers confirmed that the branch finding (T11-R1-01 to 05) is closed.
- Commits without a round: none. Not run: mutation pass, local tests.

## 2026-12-23 Branch review closed (T11)
- Outside the flow package, the branch differs from the reviewed head 26498425c only by the five lines of T13, which had their own round. No second round over the whole branch was run.
- Open by the owner's decision: Keryx Desktop shows the stored attempt count (T8-R1-01), a separate task.
- T12 stays open until the final pull request is green. The criteria are not confirmed and the flow is not completed here: the final pull request is a draft and is not merged.
- 2026-12-23T20:45:06.325Z - ac-updated: AC3: "`keryx review loop --flow <id> --task <Tn>` on a task with a lane compares only that lane's rounds: two identical rounds with another lane's round between them escalate, and one finding raised once in each of two lanes does not. The output states how many rounds were left out. A task without a lane reads every round, and an unknown task id is refused. [verify: exec `bun test src/review/loop-task.test.ts src/review/loop.test.ts src/review/loop-real-path.test.ts`]" -> "`keryx review loop --flow <id> --task <Tn>` on a task with a lane compares only that lane's rounds: two identical rounds with another lane's round between them escalate, and one finding raised once in each of two lanes does not. On a task without a lane it compares only the rounds that belong to no task's lane, so findings raised and closed in lanes never escalate the flow's final review. The output states how many rounds were left out. An unknown task id is refused. [verify: exec `bun test src/review/loop-task.test.ts src/review/loop.test.ts src/review/loop-real-path.test.ts`]" (Owner decision after the review round of PR 1796 (major review-degradation-w2:F-006): counting every lane for a task without one falsely escalated the final review.)
- 2026-12-24T11:52:17.895Z - task-done: T12: Type check, lint and green CI of the final draft pull request
- 2026-12-24T11:52:18.435Z - owner-set: not set -> MrCipherSmith (The owner who asked for these fixes and decided every open question in them)
- 2026-12-24T11:52:22.024Z - implemented: draft PR: https://github.com/MrCipherSmith/keryx/pull/1793 (warning: PR is not a draft)
- 2026-12-24T11:52:22.547Z - ac-confirmed: AC1: CI run 51573608244 on 6b7d282c8 (pull request 1805, merged into main as fbd31ac65): src/flow/delivery.test.ts 29 passed, src/flow/lane.test.ts 106 passed, none failed (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-24T11:52:23.204Z - ac-confirmed: AC2: CI run 51573608244 on 6b7d282c8 (pull request 1805, merged into main as fbd31ac65): src/commands/review-start-flow.test.ts 6 passed, none failed (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-24T11:52:23.740Z - ac-confirmed: AC3: CI run 51573608244 on 6b7d282c8 (pull request 1805, merged into main as fbd31ac65): src/review/loop-task.test.ts 109 passed, src/review/loop.test.ts 30 passed, src/review/loop-real-path.test.ts 3 passed, none failed (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-24T11:52:24.281Z - ac-confirmed: AC4: CI run 51573608244 on 6b7d282c8 (pull request 1805, merged into main as fbd31ac65): src/flow/attempts.test.ts 13 passed, src/review/loop.test.ts 30 passed, src/commands/trigger-dispatch.test.ts 68 passed and 1 skipped, none failed (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-24T11:52:24.794Z - ac-confirmed: AC5: CI run 51573608244 on 6b7d282c8 (pull request 1805, merged into main as fbd31ac65): src/flow/task-workers.test.ts 18 passed, src/flow/ready.test.ts 35 passed, none failed (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-24T11:52:25.336Z - ac-confirmed: AC6: Read in main at fbd31ac65: CHANGELOG.md [Unreleased] and docs/docs/cli-reference.md describe the new behaviour (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])

## 2026-12-24 Merged into main, preparing the closure
- The final pull request 1793 merged into `feat/flow-task-lanes` as `e62d318c1` (16 checks passed, 7 skipped, none failed). That branch reached `main` with pull request 1796, merge commit `3dbdff86e`.
- The major deferred by the owner on T8 (T8-R1-01, Keryx Desktop showed the stored attempt count) is fixed by pull request 1805, merged into `main` as `fbd31ac65`. The number was not looked at in a running app.
- The review rounds of the lanes ran outside this flow's package, so the review gate finds no managed round here.
- Outside comments were collected on 2026-12-24 for the eight pull requests (1785 to 1790, 1792, 1793): none unhandled.
- 2026-12-24T11:57:17.693Z - completing
- 2026-12-24T11:57:46.138Z - completion-attempt-recorded: attempt 1: passed
- 2026-12-24T11:57:46.139Z - done: completed with exceptions: review:ingested-round: no managed review package exists under `.metaproject/flows/574-2026-12-23-flow-lane-followups/reviews/`. A flow with no recorded review has not been reviewed cleanly; it has not been reviewed.; reason: The review rounds of the seven lanes and of the whole flow branch ran outside the flow package; accepted by the owner; operator: да | review:terminal-dispositions: no ingested round to read findings from; reason: The review rounds of the seven lanes and of the whole flow branch ran outside the flow package; accepted by the owner; operator: да | review:head-commit: no ingested round to compare against the PR head; reason: The review rounds of the seven lanes and of the whole flow branch ran outside the flow package; accepted by the owner; operator: да | review:verifier-stats: no ingested round to read verification stats from; reason: The review rounds of the seven lanes and of the whole flow branch ran outside the flow package; accepted by the owner; operator: да
