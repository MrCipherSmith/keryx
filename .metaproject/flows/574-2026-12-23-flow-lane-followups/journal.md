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
