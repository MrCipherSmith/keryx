# Flow Journal

- 2026-12-23T08:01:55.509Z - flow created
- 2026-12-23T08:03:41.634Z - task-done: T1: Collect remaining context
- 2026-12-23T08:03:42.304Z - task-done: T2: Implement per plan
- 2026-12-23T08:03:42.866Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-23T08:03:43.402Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-23T08:03:43.921Z - task-added: T5: Delivery mode and flow branch in the flow state (AC1)
- 2026-12-23T08:03:44.442Z - task-added: T6: flow task plan: files, tier signals, override, status (AC2, AC10)
- 2026-12-23T08:03:45.025Z - task-added: T7: Model per task: tier resolution, Claude Code aliases, named fallback (AC3, AC4)
- 2026-12-23T08:03:45.565Z - task-added: T8: flow next --ready with the file-overlap rule (AC5)
- 2026-12-23T08:03:46.256Z - task-added: T9: flow task lane and the task done gate (AC6, AC7)
- 2026-12-23T08:03:46.818Z - task-added: T10: Skill mode file, input contract, conduct rule, evals (AC8, AC9)
- 2026-12-23T08:03:47.341Z - task-added: T11: CHANGELOG, CLI reference, guide, CI (AC12)
- 2026-12-23T08:03:47.862Z - task-added: T12: One real flow run in task-prs mode, measured (AC11)

## 2026-12-23 Plan accepted, execution set up
- The owner accepted the plan and asked the orchestrator to run the tasks in parallel sub-sessions that land through pull requests into the flow branch, on the model classes it picks. The three open decisions are recorded in `plan.md`.
- Scaffold tasks T1-T4 are closed as skipped: T5-T12 replace them.
- Execution metrics not collected. Tests are not run locally (owner's rule): CI is the signal.
- Lane sessions do not edit the flow package: two lanes writing `flow.json` would conflict in the flow branch. The orchestrator records attempts and closes tasks after each merge.
- Each lane session runs the review round of its own pull request on its own model, so a lane on the middle class is reviewed by that class. The final pull request into `main` gets a full round.
- Known overlap: open pull requests 1073 and 1022 touch `flow-orchestrator/SKILL.md` or `src/commands/flow.ts`; whether they are still alive was not checked.
- 2026-12-23T08:07:15.901Z - frozen: 12 criteria; checksum recorded
- 2026-12-23T08:07:16.469Z - started
- 2026-12-23T08:07:17.022Z - task-attempt: T5: started (attempt 1) — 571-T5, lane session
- 2026-12-23T08:07:17.572Z - task-attempt: T7: started (attempt 1) — 571-T7, lane session
- 2026-12-23T09:58:51.991Z - task-done: T5: Delivery mode and flow branch in the flow state (AC1)

## 2026-12-23 T5 landed, wave 2 started
- T5 landed through pull request 1766, merge commit `691091731`. Its review took one full round and two rechecks: three `major` in the first round, two more `major` introduced by the fixes, all fixed. The last two small commits had no separate reviewer.
- Gate exception, owner's decision: the macOS real-host check never ran on the merged head (GitHub cancelled it three times, no runner). Merged without it into the flow branch only; the final pull request into `main` runs the whole CI again.
- The T5 lane's throwaway trial used flow number 572.
- Lane sessions end their turn while CI runs and do not see it finish; the orchestrator watched CI and woke them. T10's mode file must tell a lane to keep its turn alive with a background wait.
- Wave 2: T6, T8, T9 in their own lane worktrees from `691091731`.
- 2026-12-23T10:00:10.788Z - task-attempt: T6: started (attempt 1) — 571-T6, lane session
- 2026-12-23T10:00:11.530Z - task-attempt: T8: started (attempt 1) — 571-T8, lane session
- 2026-12-23T10:00:12.266Z - task-attempt: T9: started (attempt 1) — 571-T9, lane session
- 2026-12-23T11:06:51.127Z - task-done: T6: flow task plan: files, tier signals, override, status (AC2, AC10)

## 2026-12-23 T6 landed
- T6 landed through pull request 1771, merge commit `202abe2ed`, all checks green. Round 1 (8 reviewers): three `major` (stale schema copy, unattended runs could call `flow task plan`, a graph rebuilt during the read could pass as fresh), all fixed; round 2 on the fix delta with 2 reviewers was clean. The last, test-only commit had no reviewer.
- Not wired: model resolution. `resolveTaskModel` in `src/flow/task-plan.ts` returns nothing until T7 (pull request 1767) lands; then it calls `taskTierModelHere`, outside the per-flow lock.
- Added beyond the task: `flow task plan --ac AC1,AC2` links criteria to a task so a sensitive one raises its tier.
- Found, predates the flow: `flow delivery set`, `flow branch set` and `flow owner set` are missing from the flow commands refused to unattended runs (`src/trigger/unattended.ts`). T9 edits the same line.
- The app refused to start wave 2 sessions inside their lane worktrees; they started in the orchestrator's checkout and `cd` into their lane per command.
- 2026-12-23T11:36:02.043Z - task-done: T7: Model per task: tier resolution, Claude Code aliases, named fallback (AC3, AC4)

## 2026-12-23 T7 landed
- T7 landed through pull request 1767, merge commit `e093a6c2d`, all checks green on head `3517baa87`. Five review rounds: 8, 1, 0, 0, 0 `major` and 9, 9, 8, 6, 4 `minor`; every one fixed.
- Gate exception, owner's decision: the fifth and last allowed round still found three `minor`; they were fixed and merged without a sixth round. Those fixes had CI and no reviewer.
- Not wired: T6's `resolveTaskModel` does not call `taskTierModelHere` yet. It goes in its own pull request with its own review; an attempt to fold it into the T7 merge was refused as outside the owner's waiver.
- Why `keryx review tier` showed an empty candidate list: it passes a hard-coded empty list to its reporting step, and a test pins that. Credentials are not the cause. Left alone.
- `keryx review plan` posted a "review started" comment on pull request 1767 although nothing was to be published; the owner chose to keep it. A lane's review round must be started so that it does not post.
- Five rounds on one task is the cost the mode's trial (T12) has to report: each round found new `minor` in the previous round's fixes.
- 2026-12-23T11:54:08.319Z - task-done: T8: flow next --ready with the file-overlap rule (AC5)

## 2026-12-23 T8 landed
- T8 landed through pull request 1770, merge commit `13beb4b4e`, all checks green. Four rounds (8, 8, 3 and 1 reviewers): 2 `major` and 7 `minor` in round 1, one gap in round 2, none after; all fixed. The last merge from the flow branch had no reviewer.
- Reading of AC5 to confirm with the owner: a task with an open attempt holds its files too, not only a task with an open lane, because the lane is recorded after the pull request is opened. A task whose own lane is open is not listed. Two ready tasks may share a file; each names the other in `overlaps`, and the mode file (T10) must pick tasks with no overlap.
- Every lane cut its review process down: no verifier, premise or mutation pass, no ingest or completion. The rounds are reviewers and fixes only.
- A CLI-reference test requires every subcommand to be documented; lanes put theirs on an "awaiting docs" list that T11 must empty.
- 2026-12-23T12:07:33.416Z - task-done: T9: flow task lane and the task done gate (AC6, AC7)
- 2026-12-23T12:08:19.364Z - task-added: T13: Wire the tier resolver into flow task plan (AC3, AC10)

## 2026-12-23 T9 landed, wave 2 complete
- T9 landed through pull request 1772, merge commit `03dcb3e51`, all checks green. Four rounds: 3, 1, 2 and 0 `major` (the two in round 3 were caused by the round 2 fix); every finding of `minor` or above fixed. AC7's mutation pass was judged by reading, not run.
- Added beyond the task: `flow task lane --clear --reason` (journaled, refused for completed tasks and for unattended runs); the trigger dispatcher refuses a task with a lane (`task-has-lane`); unattended runs cannot use `flow branch set` or `flow delivery set`.
- Owner's decision on AC5: accepted that a task with an open attempt holds its files, not only a task with an open lane.
- Added task T13: wire `taskTierModelHere` into `resolveTaskModel` of `flow task plan`, in its own lane with its own review.
- For T11: document `flow task lane` and empty `AWAITING_DOCS` in `src/cli-reference-coverage.test.ts`; add `task-has-lane` to the refusal codes in `docs/docs/cli-reference.md`.
- Follow-ups outside this flow, not fixed: `flow implemented --pr` and the flow's own pull request URL reach `gh` unchecked for the repository; `flow complete` and `flow check-complete` read the same pull request twice; a `gh` timeout leaves the process lingering about 25 s; `flow base set` accepts a branch that is a task's lane; the macOS terminal test "switching sessions restores the full context" timed out once and passed twice.
- 2026-12-23T12:11:27.587Z - task-attempt: T10: started (attempt 1) — 571-T10, lane session
- 2026-12-23T12:11:28.322Z - task-attempt: T13: started (attempt 1) — 571-T13, lane session

## 2026-12-23 Owner's decision: the mode also covers pushing the flow branch
- Raised by the T10 lane: conduct rule 2 let the mode push lane branches but did not mention the flow branch, which must be on the remote before a pull request can be opened into it.
- Question put to the owner: «Flow 571, правило о полномочиях агента: выбор режима task-prs разрешает пушить ветки lane, но про саму ветку flow в нём ничего нет, а без её пуша в неё нельзя открыть PR. Дописать в правило, что выбор режима разрешает пушить и ветку flow?»
- Answer: «Дописать (Recommended)». The option read: the mode authorizes pushing the lane branches and the flow branch the flow created itself; the base branch, a release and other branches still need a separate ask.
- `plan.md` section "Authority" and decision 2 are updated to match. The rule text lands with T10 (pull request 1779).
- T10's review also gave the mode its own confirmation field `delivery_confirmed`, so agreeing to lanes never counts as an ask to merge into the base branch. That is stricter than the plan and stays.
- 2026-12-23T12:45:43.274Z - task-done: T13: Wire the tier resolver into flow task plan (AC3, AC10)

## 2026-12-23 T13 landed
- T13 landed through pull request 1778, merge commit `4df585922`, all checks green on head `5887ffe96`. One round with 8 reviewers: one `minor` (no test for what `flow task plan` prints about the model), fixed and rechecked by the testing reviewer.
- The owner merged it by hand: auto mode blocked the lane's combined `gh pr ready && gh pr merge` command. A blocked merge is the operator's to decide: the lane reports it and waits, and does not look for a form of the command that passes.
- `flow task plan` stores the model record on the task and `flow status` shows it; the resolver is injected from the command layer and all three tiers are resolved before the flow lock, reading the provider catalogue at most once. The hand trial used flow number 573.
- Not verified: nothing calls `flow task plan` from inside the keryx shell process today, so `host: "keryx-shell"` is never passed directly.
- 2026-12-23T13:11:52.317Z - task-done: T10: Skill mode file, input contract, conduct rule, evals (AC8, AC9)

## 2026-12-23 T10 landed, wave 3 complete
- T10 landed through pull request 1779, merge commit `1f1fcfa0b`, all checks green on head `2abf8a8a3`. Three rounds with four, four and three reviewers: 6 `major` and 11 `minor` in round 1, one `major` left in round 2 (the first fix used a command that did nothing), one `minor` in round 3; all fixed. The architecture, core-boundaries, degradation, highload and performance reviewers and the verifier, premise and mutation passes were skipped; the two later merges from the flow branch had no reviewer.
- `task-lanes.md` holds the mode; `SKILL.md` points to it once and went from 393 to 392 lines. `delivery` is a typed field and `task-prs` needs its own `delivery_confirmed`.
- Not verified: landing a real task by the new file (that is T12), the evals against a model, the chained merge commands and the restored-worktree step (read only).
- Follow-ups, not fixed: `flow start` accepts the repository's default branch as the flow branch when the recorded base is another branch (`src/flow/delivery.ts:105`); `keryx review start --flow` is accepted and ignored; `keryx review loop --task` does not filter rounds by task; `attempts.count` counts `started` and `failed` separately, so a lane uses up five attempts too fast; no command reads `flow.max_task_workers`; the mode file does not say to stop and ask the operator when the merge command is blocked (given to T11).
- Lane worktrees are left in place: each holds an uncommitted review package and regenerated graph and wiki files.
- 2026-12-23T13:12:04.362Z - task-attempt: T11: started (attempt 1) — 571-T11, lane session
- 2026-12-23T13:19:08.035Z - task-attempt: T12: started (attempt 1) — trial flow in worktree flow-lane-followups, branch fix/flow-lane-followups, own session

## 2026-12-23 T12 started: the trial flow
- Subject chosen by the owner («На найденных мелочах»): five small defects the lanes found (`flow start` and the default branch; `review start --flow` ignored; `review loop --task` not filtering; `attempts.count`; `flow.max_task_workers` unread).
- The trial runs in its own session on the largest model class, in worktree `flow-lane-followups`, branch `fix/flow-lane-followups`, base `feat/flow-task-lanes`. Its final pull request into the flow branch may be opened as a draft and is not to be merged without the owner's own ask.
- 2026-12-23T14:51:29.102Z - task-done: T11: CHANGELOG, CLI reference, guide, CI (AC12)

## 2026-12-23 T11 landed
- T11 landed through pull request 1783, merge commit `e2794cbcf`, 16 checks passed and 7 skipped on head `d03ed6256`. One round with three reviewers (logic, regression with testing, architecture): five `minor`, all fixed; the recheck found one more `minor` in a fix, fixed and confirmed. Four `info` notes on wording left as is.
- Landed: the `CHANGELOG.md` entry, CLI reference sections for every new command and refusal, the guide `docs/docs/guides/flow-task-lanes.md`, an empty `AWAITING_DOCS`, and in both copies of `task-lanes.md` the rule that a blocked mark-ready or merge command stops the run (a dispatched run returns `BLOCKED`).
- The lane's turn ended once on a network error while it waited for CI; the orchestrator woke it with a message.
- Not verified: CI did not run on the merge result; some `task done` refusals are documented from the code, not from a run; the guide describes the orchestrator from the skill file, before any real run.
- First notes from the trial flow (number 574), to be confirmed by its report: the wait for the owner's acceptance of the plan took about 76 minutes; every behaviour task touches the changelog and the CLI reference, so the trial moved documents into one last task, which `task-lanes.md` does not mention; one task was rated `deep` only for the number of dependants of `src/commands/review.ts`; `task-lanes.md` says to size the round to the diff while the review skill says the reviewer set may not be reduced.

## 2026-12-23 T12: the trial flow finished
- Trial flow 574 ran in `task-prs` mode on branch `fix/flow-lane-followups`: seven lanes (T5 to T10 and T13), each through its own pull request (1785, 1786, 1787, 1788, 1789, 1790, 1792). Its final pull request 1793 landed in the flow branch as merge commit `e62d318c1`, 16 checks passed and 7 skipped on head `9f11f3660`. The owner decided the merge («Влить (Recommended)»); the orchestrator of flow 571 merged it.
- Measured by the trial: 3 h 12 min from flow start to the last lane merge, plus about 76 min waiting for the plan's acceptance; 12.08 million tokens as the agents reported them, 85% on reviews (20 lane rounds and one round over the whole branch), 15% on workers. Not available: the trial orchestrator's own tokens and any amount in USD.
- The trial orchestrator's judgement: on this flow the mode cost more than it saved. No control run was made. Lane rounds alone cost 8.33 million tokens against 1.99 million for one review of the finished branch; workers finished in minutes and the time went to reviews, CI runs of 11 to 15 minutes and landings one after another. Gain: small diffs, findings tied to one task, a regression from a fix caught in its lane.
- Exceptions to "no finding of minor or above": T8 landed with one `major` open by the owner's decision («Отложить, влить T8 (Recommended)»): Keryx Desktop shows the stored `attempts.count`, not the number of tries. T13 was not in the accepted plan; the whole-branch review caused it.
- The first CI run on pull request 1793 failed on one test the trial did not touch (`src/review/completion-gate-session.test.ts:125`), a random tie fixed on `main` by commit `c6a683bf3`, which this branch does not have yet. The failed job was re-run and passed.
- Checked by the orchestrator of flow 571: the states of all eight pull requests on GitHub; `src/flow/verify-exec-files.test.ts` equals the flow branch (the temporary exception lines are gone); the trial changed no skill file and nothing under `apps`. Not checked: the trial's token and time figures, and its code line by line.
- Open in flow 571 after the trial: `flow next --ready` reports "records no files" for a task that has files when the first candidate has none (`src/flow/ready.ts`); `task-lanes.md` (lines 13, 36, 73 to 75) and `SKILL.md` (lines 86, 95, 350) describe behaviour the trial changed. The trial's report lists 14 problems of the mode; the full text is not in the repository (the journal of flow 574 holds landing notes only).
- Not verified: no test suite was run locally and no mutation pass ran in any round; after T13 the whole branch was not reviewed again; CI did not run on the merge result `e62d318c1`.

- 2026-12-23T18:24:01.151Z - task-done: T12: One real flow run in task-prs mode, measured (AC11)

## 2026-12-23 After the trial: fixes in the flow branch, base merged
- On the owner's word («Да, готовь ветку»), commit `fix(flow): flow next --ready names the right cause…`: a task with recorded files held behind a first task that records none now reads `waits for <id>, which records no files and so starts alone` (`src/commands/flow-ready.ts`), with a test and the CLI reference line. The `runs-alone` reason and the JSON output are unchanged.
- `task-lanes.md` and `SKILL.md`, both copies, follow what the trial changed: the default branch is refused as the flow branch; `flow next --ready` prints the worker limit; `review start` refuses `--flow`; `review loop --task` reads one lane's rounds; the attempt budget is read from the count `flow status` prints (tries), not from the stored `attempts.count`. Line counts unchanged (123 and 392).
- `main` (18 commits) merged into the flow branch without conflicts; it brings the fix for the random test that failed on pull request 1793.
- Checked: `tsc --noEmit` clean, eslint clean on the changed source files, no test pins the changed skill wording. Not verified: no test was run, the new one included; these fixes had no review round.
- CI runs only on pull requests and on `main`, so the branch gets its first whole run on the draft pull request into `main`, opened on the owner's word («Открой черновик»). Review round and merge need the owner's own ask.


## 2026-12-24 Review round of pull request 1796, and the owner's decisions
- Round 1 on head `bb24f4f4c`: 10 `major` and 33 `minor` defects, no blockers; a verifier confirmed all of them. Reported cost: 89 agent runs, 23.4 million tokens. The mutation pass did not run (89 mutants proposed) and no test suite was run.
- Owner's decisions: fix every `major` and `minor` before `main` («Все major и minor (Recommended)»); an unattended `flow-next` trigger takes no code task in a `task-prs` flow («Не брать задачи кода (Recommended)»); `review loop --task` for a task without a lane leaves lane rounds out, and AC3 of flow 574 was rewritten for it («Изменить (Recommended)»); a lane takes in the current flow branch and has green checks on that head before its merge («Требовать (Recommended)»).
- `main` with pull request 1797 merged into the flow branch as `049db3b4a`; one conflict, in `CHANGELOG.md`, where both sides had added entries; all kept.

## 2026-12-24 Fixes for the review round of pull request 1796
- All 10 `major` and the code, skill, contract, docs and test `minor` findings are fixed by four subagents on separate files; the orchestrator read the changed source and text. The two findings on the pull request's description are fixed there.
- The model a task records in keryx shell is now the one the shell's routing uses. With default settings that is the session's model for every tier; whether the shell should choose by tier by default is the owner's decision and is open.
- Not changed: the short conduct rule in `src/lib/agent-conduct.ts`, which is rendered into `CLAUDE.md` and `AGENTS.md`; the guide names the `task-prs` exception. Known limit: the trigger looks only at the task `flow next` names, so a refused code task at the front holds later non-code tasks back.
- A `task-prs` flow in progress needs `keryx review comments collect` for each landed lane before `flow complete`.
- Checked: `tsc --noEmit` and eslint clean. Not verified: no test suite was run locally, the 89 proposed mutants were not run, nothing was tried in a live keryx shell or against a real pull request.
- Owner's decisions after the fixes: a recheck of the fixes only, once CI is green («Только исправления (Recommended)»); choosing the model by tier in keryx shell is a separate task («Отдельной задачей (Recommended)»).
- 2026-12-23T21:17:17.101Z - decision d-my0mvmvt-a40ddb [review decide-premise, ordinary]: chose uphold; no recommendation
- Round 2 of the review on pull request 1796 (head `228a8f5fd`, fixes only): changes requested. 38 of the 43 findings of round 1 are closed, all 10 `major` among them; 5 `minor` were partial. New: 4 `major` and 12 `minor`, all confirmed. All of them are fixed: the plan and `spawn_subagent` read the same routing facts (`src/harness/routing/child-routing-facts.ts`); a claim by an unattended run (`taskClaim`) asks again for the flow's status, dependencies and attempt cap under the lock, and a lost claim removes the branch the run created; the comment gate finds the record of a pull request on any host.
- The owner asked to merge pull request 1796 into `main` and to update the documentation («Сливай и не забудь документацию обновить»). A release was declined for now («Пока нет»). Before AC3 of this flow is confirmed: in a keryx shell without `subagents` routing every task runs on the session's model, which AC3 as worded does not say.
