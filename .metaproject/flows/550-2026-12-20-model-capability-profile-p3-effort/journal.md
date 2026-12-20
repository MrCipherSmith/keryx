# Flow Journal

- 2026-12-20T09:19:39.356Z - flow created
- 2026-12-20T09:25:09.069Z - task-done: T1: Collect remaining context
- 2026-12-20T09:25:09.444Z - task-done: T2: Implement per plan
- 2026-12-20T09:25:09.839Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-20T09:25:10.588Z - task-added: T5: Vocabulary leaf in src/lib and effort precedence resolved in the agent loop (AC1, AC2)
- 2026-12-20T09:25:11.265Z - task-added: T6: Compat engine sends effort per reasoning.wire; make-provider resolver; curated effort rows (AC3, AC4, AC5)
- 2026-12-20T09:25:11.884Z - task-added: T7: reasoningEffortSupport and /reasoning reporting in shell, TUI and ACP (AC6, AC7)
- 2026-12-20T09:25:12.366Z - task-added: T8: ADR rollout status, provider research file, CHANGELOG (AC8)
- 2026-12-20T09:25:13.081Z - task-added: T9: Static checks, native inventory, related tests (AC9)
- 2026-12-20T09:25:13.475Z - task-depends-set: T4: dependsOn T9 (was empty) — review runs after verification

## Decisions before freeze (2026-12-20)

- Operator (in chat) approved the scope: native adapters keep their own clamps (levels from the profile move to P4); grok gets no wire until P6 because xAI documents effort only on Responses; no curated `reasoning.defaultEffort` (the model default is an operator value). Execution metrics: yes.
- Provider facts for the curated rows were re-read on official pages 2026-12-20 (two fetch passes); recorded in the research file this flow commits.
- Owner of the flow: MrCipherSmith (named by the operator).
- Branch `feat-/model-profile-p3-effort` cut from `origin/main` at `444f39543` (after #1661). The worktree path keeps its old name `.claude/worktrees/openai-model-facts`.
- Flows 544, 545, 546, 548: owner set and AC8 of 545 confirmed here; their completion with the review exception waits for the operator's terminal confirmation; their package changes ride in this flow's PR.
- 2026-12-20T09:25:39.332Z - frozen: 10 criteria; checksum recorded
- 2026-12-20T09:25:39.850Z - started
- 2026-12-20T09:25:55.709Z - task-attempt: T5: started (attempt 1) — 550-T5
- 2026-12-20T09:25:56.078Z - task-attempt: T6: started (attempt 1) — 550-T6
- 2026-12-20T09:25:56.425Z - task-attempt: T8: started (attempt 1) — 550-T8
- 2026-12-20T09:27:53.913Z - task-done: T8: ADR rollout status, provider research file, CHANGELOG (AC8)
