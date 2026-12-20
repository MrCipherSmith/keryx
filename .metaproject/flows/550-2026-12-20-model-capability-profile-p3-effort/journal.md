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
- 2026-12-20T09:32:51.942Z - task-done: T5: Vocabulary leaf in src/lib and effort precedence resolved in the agent loop (AC1, AC2)
- 2026-12-20T09:33:25.194Z - task-done: T6: Compat engine sends effort per reasoning.wire; make-provider resolver; curated effort rows (AC3, AC4, AC5)

## T5/T6 results (2026-12-20)

- T5 DONE_WITH_CONCERNS (`3 commits: see git log`): (1) `src/harness/routing/session-capability.test.ts` still imports `agentContextWindow` from `commands/agent`, so AC1 read literally fails; T10 moves those cases under `src/commands/`. (2) `/reasoning` persists the level to ShellConfig as the global effort, so after a restart a model default outranks it (owner decision 1); T7 says so in the `/reasoning` text. (3) TUI `/model` rebuild keeps `reasoningSessionOverride`, so source stays `session`.
- T6 DONE_WITH_CONCERNS: edited `model-capability-resolve.test.ts` (outside the named files) because the OpenRouter wire row changes four gateway assertions by design; the compat resolver caches the profile per model id for the provider's lifetime, so an operator edit mid-session applies on the next provider construction (review item); no live provider call made.
- Combined run after both: `bun test src/harness/provider src/harness/routing src/lib/reasoning-effort.test.ts src/commands/agent-model-effort.test.ts` 1254 pass, 0 fail.
- 2026-12-20T09:33:37.562Z - task-added: T10: Move the agent-loop window cases of session-capability.test.ts under src/commands so no routing file imports commands/agent (AC1)
- 2026-12-20T09:33:51.571Z - task-depends-set: T9: dependsOn T5, T6, T7, T8, T10 (was T5, T6, T7, T8) — T10 added for AC1
- 2026-12-20T09:34:23.096Z - task-attempt: T7: started (attempt 1) — 550-T7
- 2026-12-20T09:34:23.802Z - task-attempt: T10: started (attempt 1) — 550-T10
- 2026-12-20T09:35:26.840Z - task-done: T10: Move the agent-loop window cases of session-capability.test.ts under src/commands so no routing file imports commands/agent (AC1)
- 2026-12-20T09:55:06.841Z - task-done: T7: reasoningEffortSupport and /reasoning reporting in shell, TUI and ACP (AC6, AC7)
- 2026-12-20T09:55:23.233Z - task-attempt: T9: started (attempt 1) — orchestrator runs the AC exec commands

## T9 verification (2026-12-20)

- AC1 63/0, AC2 11/0, AC3 15/0, AC4 242/0, AC5 600/0, AC6 12/0 (bun test, empty git template), all exit 0.
- Related suites (agent, shell, TUI, ACP, session commands): 1882 pass, 0 fail.
- AC9: `bun run check:static && bun scripts/verify-native-coverage.ts --check` exit 0.
- `src/lib/import-policy.live.test.ts` (the ratchet that fails on PR #1662): 15 pass, 0 fail on this branch.
- Known merge conflicts with PR #1662 (merge-tree): src/commands/shell.ts, src/tui/tui-shell.ts and the two native-coverage files; resolve after #1662 merges.
- 2026-12-20T10:02:44.725Z - task-done: T9: Static checks, native inventory, related tests (AC9)

## Phase 3 gates (2026-12-20)

- `keryx health run`: PASS, score 91, no gate condition.
- code-verifier: PASS — tsc 0 errors, check:static exit 0 (eslint . included), native coverage releaseReady 153/153, related tests 4025 pass / 7 skip / 0 fail over 192 files, import-policy 15/0, no routing file imports commands/agent.
- First-green gate (operator, question tool, 2026-12-20): "Ревью и PR". Not picked, kept as follow-ups: compat profile cache refreshed mid-session; TUI settings modal `model` tier; hermetic ACP /reasoning test (reads the real model-profiles.json).
- 2026-12-20T11:40:30.358Z - task-added: T11: Review round 1 fixes A: /reasoning and the compat engine read one profile (base URL, API, native clamps, single sent-rule, stamp-keyed cache, reserved wire keys) plus their tests
- 2026-12-20T11:40:30.716Z - task-added: T12: Review round 1 fixes B: native/Hub session source, settings and ACP status views with the model tier, curated unknown guard, host and loop test gaps
- 2026-12-20T11:40:31.074Z - task-added: T13: Review round 1 fixes C: README and cli-reference precedence, ADR rollout P5 merged, CHANGELOG default-change note
- 2026-12-20T11:40:31.438Z - task-depends-set: T4: dependsOn T9, T11, T12, T13 (was T9) — review round 1 fixes must land before the PR

## Review round 1 (2026-12-20)

Package `reviews/2026-12-20-branch-origin-main`, head d56460dea, 8 reviewers on Opus 5.5 plus logic wave 2, early verifier, review-premise.
- Tests: tests-to-run 389 files 6296 pass / 12 skip / 0 fail; the 12 changed test files 684 pass / 0 fail (`research-evidence/verify-changed-tests-1.txt`; the tests-to-run list held none of them).
- Findings: 40 (0 blocker, 17 major, 14 minor, 9 info); 6 distinct majors, all confirmed by execution.
- Premise: 23 upheld, 8 owner-decision. Operator answers (host question, 2026-12-20): native-adapter report gap → uphold (fix in P3); compat profile cache → uphold (fix in this PR; asked twice, the first wording lacked the finding ids); hermetic ACP /reasoning test → uphold.
- Operator answer on the native/Hub runtime: "Только явный (Recommended)" — only a level set by the reasoning command counts as the session's choice; the initial config level follows the normal precedence.
- Not run this round: mutation pass (deferred to the fix-round head); 98 of 488 blast-radius candidates beyond the cap.
- Fix tasks: T11 (report and engine read one profile), T12 (session source, views, test gaps), T13 (docs).
- 2026-12-20T11:41:10.038Z - task-attempt: T11: started (attempt 1) — fix lane A dispatched (dispatches/T11.md)
- 2026-12-20T11:41:52.503Z - task-done: T13: Review round 1 fixes C: README and cli-reference precedence, ADR rollout P5 merged, CHANGELOG default-change note
