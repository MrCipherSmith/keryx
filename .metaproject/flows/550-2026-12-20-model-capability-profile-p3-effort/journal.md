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
- 2026-12-20T12:20:59.561Z - task-done: T11: Review round 1 fixes A: /reasoning and the compat engine read one profile (base URL, API, native clamps, single sent-rule, stamp-keyed cache, reserved wire keys) plus their tests
- 2026-12-20T12:21:20.715Z - task-attempt: T12: started (attempt 1) — fix lane B dispatched (dispatches/T12.md) at 7723c1c78
- 2026-12-20T13:02:05.018Z - task-done: T12: Review round 1 fixes B: native/Hub session source, settings and ACP status views with the model tier, curated unknown guard, host and loop test gaps
- 2026-12-20T13:54:06.401Z - ac-updated: AC6: "`reasoningEffortSupport(profile, requested)` reports the level sent and the clamp when it differs, or that nothing is sent and why (no levels, no wire this API can send). [verify: exec `bun test src/harness/routing/reasoning-effort-support.test.ts`]" -> "Each provider answers `reasoningEffortSent(modelId, level)` with the level its request carries and the clamp when it differs, or that nothing is sent and why (no levels, no wire this API can send, a `requestParams` override); the compat engine writes its payload from the same rule (`compatReasoningEffortOnWire`) and each native adapter from the clamp its request builder uses. [verify: exec `bun test src/harness/provider/compat/reasoning-effort-wire.test.ts src/harness/provider/reasoning-effort-sent.test.ts src/harness/provider/compat/openai-compat-effort.test.ts`]" (review-logic-w1:F-001 (round 2, upheld): the T11 redesign the owner upheld in round 1 replaced reasoningEffortSupport with ProviderPort.reasoningEffortSent; AC6/AC7 named the deleted function and AC6's verify target no longer tests the decision)
- 2026-12-20T13:54:06.769Z - ac-updated: AC7: "`/reasoning <level>` in the readline shell, the TUI and ACP reports what the current model gets, using `reasoningEffortSupport`; `/reasoning` with no argument names the model-default tier when it is the one in effect; the "configured per-provider in llm-providers.json … no effect" note is removed. [verify: judged]" -> "`/reasoning <level>` in the readline shell, the TUI and ACP reports what the current model gets, asking the provider the next turn streams through (`reasoningEffortSent`); `/reasoning` with no argument names the model-default tier when it is the one in effect; the "configured per-provider in llm-providers.json … no effect" note is removed. [verify: judged]" (review-logic-w1:F-001 (round 2, upheld): the T11 redesign the owner upheld in round 1 replaced reasoningEffortSupport with ProviderPort.reasoningEffortSent; AC6/AC7 named the deleted function and AC6's verify target no longer tests the decision)

## Review round 2 (2026-12-20)

Package `reviews/2026-12-20-branch-origin-main-r02`, delta d56460dea..e30f44a23, ingested.
- 16 reviewer dispatches over two slices, plus one re-dispatch of review-regression on slice-02. Its wave-1 brief named a `blast-radius-brief.txt` that the orchestrator had not generated yet.
- Findings: 31 (2 major, 16 minor, 13 info).
- The verifier confirmed review-regression-w1:RR-003 by execution.
- The premise judge upheld all 18 findings at minor or above and held none.
- Mutation:
  - slice-01: 24 mutants, 16 killed, 8 survived;
  - slice-02: 22 mutants, 15 killed, 7 survived.
- Prior findings: every round-1 major and minor is closed, except two that are partly closed:
  - review-logic-w2:F-006, docs;
  - the RR-002 / review-degradation-w1:F-003 class, whose remainder is RR-003.
- Readiness: only the blast-radius coverage gate fails (135 files were cut by the cap). Only the operator's waiver at `review complete` can clear it.
- Fixed directly: AC6 and AC7 were rewritten by `flow ac update` (review-logic-w1:F-001). Their prior confirmations are cleared.

Operator decisions before the round-3 fixes (host question, verbatim answers):
- Fix scope: «Major + minor (Recommended)». The 13 info findings stay open.
- review-logic-w2:F-003: «Ограничить уровнями (Recommended)». On a native or Hub session, the model's own default is clamped to the candidate's published `reasoningEfforts`, and the nearest allowed level is sent. It needs no metered-change confirmation, because it is not a manual change.
- review-degradation-w1:F-003: «Не мигрировать (Recommended)». A saved session without `reasoningChosen` is treated as not chosen, which follows «Только явный». There is no migration.
- 2026-12-20T13:54:21.439Z - task-added: T14: Round-3 fix lane A: compat requestParams-without-wire report, ProviderPort decorators forward reasoningEffortSent, positive 'nothing sent' tests (review-architecture-w1:F-001/F-002, review-logic-w1:F-002, review-testing-practices-w1:F-001, M-WIRE-5)
- 2026-12-20T13:54:21.786Z - task-added: T15: Round-3 fix lane B: one {effort,tier} rule, host compares with the effective level (RR-003), reauthorize keeps the command name, native config tier, lazy sessionState reasoning, candidate-level clamp, restart wording/docs, host/settings tests (review-regression-w1:RR-003 and slice-02 minors)
- 2026-12-20T13:54:25.554Z - task-added: T16: Round-3 fix lane C: ACP shownReasoning uses the one rule, cached model default for _meta, tier tests (review-performance-w1:F-001, review-testing-practices-w1:F-002, M-ACP-1/2/3)
- 2026-12-20T13:54:25.897Z - task-depends-set: T4: dependsOn T9, T11, T12, T13, T14, T15, T16 (was T9, T11, T12, T13) — round-3 fixes must land before review round 3 and the PR
- 2026-12-20T13:55:40.777Z - task-attempt: T14: started (attempt 1) — dispatched lane A (provider/compat), dispatches/T14.md
- 2026-12-20T13:55:41.153Z - task-attempt: T15: started (attempt 1) — dispatched lane B (one rule, session, TUI, hub-web, docs), dispatches/T15.md
- 2026-12-20T14:07:20.366Z - task-done: T14: Round-3 fix lane A: compat requestParams-without-wire report, ProviderPort decorators forward reasoningEffortSent, positive 'nothing sent' tests (review-architecture-w1:F-001/F-002, review-logic-w1:F-002, review-testing-practices-w1:F-001, M-WIRE-5)
- 2026-12-20T14:45:59.774Z - task-done: T15: Round-3 fix lane B: one {effort,tier} rule, host compares with the effective level (RR-003), reauthorize keeps the command name, native config tier, lazy sessionState reasoning, candidate-level clamp, restart wording/docs, host/settings tests (review-regression-w1:RR-003 and slice-02 minors)
- 2026-12-20T14:46:00.120Z - task-attempt: T16: started (attempt 1) — dispatched lane C (ACP + remaining decorators), dispatches/T16.md
- 2026-12-20T15:13:51.917Z - task-done: T16: Round-3 fix lane C: ACP shownReasoning uses the one rule, cached model default for _meta, tier tests (review-performance-w1:F-001, review-testing-practices-w1:F-002, M-ACP-1/2/3)


## Review round 3 (2026-12-20)

Package `reviews/2026-12-20-branch-origin-main-r03`, delta e30f44a23..921876592, ingested.
- 18 reviewer dispatches over two slices, plus review-frontend (required, dispatched after ingest).
- Findings: 47 (7 major, 18 minor, 22 info). Every round-2 major/minor fix holds, except what remains of RR-003.
- The verifier confirmed 5 majors by execution: review-architecture-w1:F-001, review-security-code-w2:F-001, review-highload-w2:F-001, review-degradation-w2:F-001 and review-regression-w1:RR-102. The other two majors are duplicates of review-architecture-w1:F-001.
- The premise judge upheld all 25 findings at minor or above and held none.
- Mutation:
  - slice-01: 20 killed, 4 survived;
  - slice-02: 15 killed, 7 survived;
  - hub-web: 1 killed, 3 survived.
- Root of four of the majors: a Hub ConfigChange does not say whether the operator touched the reasoning level, so the host infers a choice from values. That inference produces three errors: a missed choice, a false choice, and drift of the stored level onto models without a default. The fifth major is that the metered gate looks only at the baseline candidate. Separately, the panel's one-shot `reasoning.show` read gates Save.
- Readiness: the blast-radius gate needs the operator's waiver (91 files cut).

Operator decisions before the round-4 fixes (host question, verbatim answers):
- Root fix: «Явный флаг (Recommended)».
  - ConfigChange carries an explicit choice marker. The panel sets it only when the operator touched the selector.
  - An untouched panel keeps the stored level, not the level in force.
  - Only the marker or the `reasoning` command chooses.
  - The metered gate compares the level before and after the change for every metered candidate, including the routed ones.
- Scope: «Major + minor (Recommended)». The info findings stay open.
- Clamp: «Вверх до low (Recommended)». A default that is not off is clamped only among levels that reason. On a tie it takes the nearest such level, as the Anthropic and Gemini adapters do.
- 2026-12-20T16:09:44.876Z - task-added: T17: Round-4 fix lane D: explicit reasoning-choice marker on ConfigChange (protocol, host), metered gate over every metered candidate, clamp up to a reasoning level, cached native default, TUI wording, session test gaps (review-architecture-w1:F-001, review-security-code-w2:F-001, review-highload-w2:F-001, review-degradation-w2:F-001 and slice-02 minors)
- 2026-12-20T16:09:45.240Z - task-added: T18: Round-4 fix lane E: hub-web panel sends the marker only when touched, Save not gated on reasoning.show, retry and separate states, draft-baseline level, real tests (review-regression-w1:RR-102 and hub-web minors)
- 2026-12-20T16:09:45.597Z - task-added: T19: Round-4 fix lane F: ACP tier table uses a real /reasoning run, decorator forwarding tests, M3-ACP-5 and M3-DEC-1..3 (review-testing-practices-w1:F-002/F-003)
- 2026-12-20T16:09:45.957Z - task-depends-set: T4: dependsOn T9, T11, T12, T13, T14, T15, T16, T17, T18, T19 (was T9, T11, T12, T13, T14, T15, T16) — round-4 fixes must land before review round 4 and the PR
- 2026-12-20T16:10:08.102Z - task-attempt: T17: started (attempt 1)
- 2026-12-20T16:10:08.475Z - task-attempt: T19: started (attempt 1)
- 2026-12-20T16:14:26.635Z - task-done: T19: Round-4 fix lane F: ACP tier table uses a real /reasoning run, decorator forwarding tests, M3-ACP-5 and M3-DEC-1..3 (review-testing-practices-w1:F-002/F-003)

Lane D (T17) part 1 is committed as 630b95b92. It covers the metered gate over every metered candidate, the clamp up to a reasoning level, the cached native default, the native TUI wording (it also closes review-frontend-w2:F-001), and the session test gaps.

The explicit marker cannot be added to ConfigChange. Both schemas declare `additionalProperties: false`, so an older Hub rejects the body as invalid-frame. An older machine closes the socket (1008) and the replayed command makes it reconnect in a loop.

Operator decision (host question, verbatim answer): «Командой reasoning (Recommended)».
- The protocol does not change.
- A level the operator touched travels as the existing `reasoning` command.
- A ConfigChange always keeps the stored level and never chooses.
- Only the `reasoning` command chooses.
- Cost, accepted: a save that changes the model and the level is two operations, not atomic.
- 2026-12-20T16:38:18.062Z - task-attempt: T18: started (attempt 1)
- 2026-12-20T16:38:18.419Z - task-attempt: T17: started (attempt 2)
- 2026-12-20T16:56:11.630Z - task-done: T18: Round-4 fix lane E: hub-web panel sends the marker only when touched, Save not gated on reasoning.show, retry and separate states, draft-baseline level, real tests (review-regression-w1:RR-102 and hub-web minors)

Lane E (T18) is committed as 5a60449ea. Side effect it reported: the Hub's `candidates()` refuses a ConfigChange whose carried level is not published by every new candidate. That check is pre-existing (src/hub/remote-v2/config.ts). Because the panel now always carries the stored level, a switch to a model without that level was blocked.

Operator decision (host question, verbatim answer): «Вынужденная смена (Recommended)».
- When the stored level is not published by the new candidate set, the ConfigChange carries the operator's pick.
- The host accepts that level change without making it a choice.
- If the operator touched the selector, the `reasoning` command then makes the choice.
- Otherwise a ConfigChange never changes the stored level.
- Protocol and Hub unchanged.
- 2026-12-20T17:00:23.114Z - task-attempt: T17: started (attempt 3)
- 2026-12-20T17:28:14.607Z - task-done: T17: Round-4 fix lane D: explicit reasoning-choice marker on ConfigChange (protocol, host), metered gate over every metered candidate, clamp up to a reasoning level, cached native default, TUI wording, session test gaps (review-architecture-w1:F-001, review-security-code-w2:F-001, review-highload-w2:F-001, review-degradation-w2:F-001 and slice-02 minors)

## Review round 4

Package reviews/2026-12-20-branch-origin-main-r04, delta 921876592..343ccb591, 27 scope files.
- 20 reviewer dispatches across 11 lenses: 45 findings (17 major, 18 minor, 10 info).
- Majors collapse to 7 roots. All 7 are confirmed by execution (raw/review-verifier-r4.txt and raw/review-verifier-r4b.txt).
- Premises: 33 upheld, 2 held as owner-decision (root 6).

Roots:
1. The Hub panel save chain hangs on an expired or unanswered config card.
2. A touched pick equal to the stored level and the level in force is dropped.
3. The selector offers levels that routing.validate refuses.
4. Hub-web tests use fixed 50 ms negative waits.
5. The forced branch stores a stale level from a replayed or lowered body.
6. A level-only ConfigChange is dropped but answered `applied`.
7. RR-201: the panel sends `reasoning` with queue-at-idle, and the Hub projection of the session stalls.

Operator decisions (verbatim answers):
- Root 6: «Отклонять (Recommended)». The host refuses a ConfigChange whose only change is the level, with an existing reason and no version bump.
- Root 5: «Только свежий ConfigChange (Recommended)». The forced branch applies only to a direct ConfigChange. A reauthorized replay, or a lowered `model`/`route.set`/`routing.configure`, that would need it is refused as before this branch (candidate-unavailable).
- Scope: «Major + minor (Recommended)».
- 2026-12-20T19:03:04.359Z - task-added: T20: Round-5 fix lane F: hub-web save chain always ends, touched pick always sent, offered levels mirror routing.validate, reasoning sent with reject, deterministic waits (review-highload-w1:F-001, review-logic-w1:F-001, review-architecture-w1:F-001, review-regression-w2:RR-201 panel side, review-testing-practices-w1:F-001 and hub-web minors)
- 2026-12-20T19:03:04.726Z - task-added: T21: Round-5 fix lane G: forced level only for a fresh ConfigChange, refuse a level-only ConfigChange, refuse a disallowed busy policy and keep the Hub from stalling, shared rule and reader, host test gaps (review-highload-w2:F-001, review-logic-w2:F-002, review-regression-w2:RR-201 and slice-02 minors)
- 2026-12-20T19:03:08.143Z - task-depends-set: T4: dependsOn T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21 (was T9, T11, T12, T13, T14, T15, T16, T17, T18, T19) — the PR waits for the round-4 fix lanes
- 2026-12-20T19:03:08.473Z - task-attempt: T20: started (attempt 1) — lane F dispatched
- 2026-12-20T19:03:08.834Z - task-attempt: T21: started (attempt 1) — lane G dispatched
- 2026-12-20T19:24:09.699Z - task-done: T20: Round-5 fix lane F: hub-web save chain always ends, touched pick always sent, offered levels mirror routing.validate, reasoning sent with reject, deterministic waits (review-highload-w1:F-001, review-logic-w1:F-001, review-architecture-w1:F-001, review-regression-w2:RR-201 panel side, review-testing-practices-w1:F-001 and hub-web minors)
- 2026-12-20T19:54:08.278Z - task-done: T21: Round-5 fix lane G: forced level only for a fresh ConfigChange, refuse a level-only ConfigChange, refuse a disallowed busy policy and keep the Hub from stalling, shared rule and reader, host test gaps (review-highload-w2:F-001, review-logic-w2:F-002, review-regression-w2:RR-201 and slice-02 minors)

## Review round 5

Package reviews/2026-12-20-branch-origin-main-r05, delta 343ccb591..1a8ec58a9, 27 scope files.
- 20 reviewer dispatches across 11 lenses: 45 findings (10 major, 22 minor, 13 info).
- Tests at head (verify-run): bun tests-to-run 377/0, the 10 changed bun test files 247/0, hub-web 767 pass, AC9 checks exit 0.
- Execution: raw/review-verifier-r5.txt confirms 9 findings (root A and root D), raw/review-verifier-r5b.txt confirms root B with a real Hub, bridge and host where the host is head minus the host.ts:1165 refusal.
- Premises (raw/review-premise-r5.txt): all 32 major and minor upheld, none held for the owner. Hub at head with a machine on main is a supported pairing: one protocol version (v2), no minimum machine release, update order "Hub first".
- Mutation, slice-01: 61 mutants, 36 killed, 25 survived (6 equivalent, 19 real test gaps). The round-4 survivors M4-HUB-14 and M4-HUB-15 are now killed.

Roots:
- A. The Hub panel save chain ends on a signal that does not prove the config change is dead, and the operator's pick is then never sent.
  - A1: a transient refusal of the card answer (409 stale-version and 409 session-busy, both caused by the panel's own lease renewal, and 413 quota-exceeded) is treated as final.
  - A2: the expiry timer fires after an accepted allow-once, because the Hub keeps the original operation at confirmation-required until the machine's receipt.
  - The test fixture moves the operation to queued on confirm, which the real Hub never does.
- B. Mixed versions wedge the queue. The Hub invoke route forwards a `reasoning`/`model`/routing invoke with queue-at-idle, an older machine queues it as a config item, and the Hub at head skips projecting it. The item can never be delivered or removed, and the session refuses every later turn and config change.
- C. The save chain sees a suspension only when the config version moves (restart, admission refusal, close, re-claim leave it waiting).
- D. A draft that fails validate for a reason other than the level (fallback outside the set, digests, profile, availability) is reported as "the models share no reasoning level".
- E. One rule, several copies: level admission (panel, routing.validate, Hub candidates()), the busy-policy rule (host and Hub), lease liveness (panel and useController).
- Test practice: the card-expiry case runs on the real clock (review-testing-practices-w1:F-001, major).

Operator decisions (verbatim answers):
- Scope: «Major + minor (Recommended)».
- Root B: «Отклонять + показывать (Recommended)». The Hub refuses at its invoke route a queue-at-idle invoke whose catalogue entry does not allow it, through the same shared rule as host.ts:1165. An item an older machine already queued is shown in the Hub queue and can be removed.
- UX-104: «Чинить в раунде 6 (Recommended)». In the forced case on a session without a `reasoning` command the selector stays active, because the level goes in the ConfigChange as the forced pick and the command is not needed.
- 2026-12-20T20:40:37.533Z - task-added: T22: Round-6 fix lane H: Hub panel save chain ends only on proof the change is dead (transient confirm refusals, accepted allow-once), suspension outcome, real cause for non-level validate failures, one level-admission rule, UX-104, test gaps (review-highload-w1:F-001, review-frontend-w1:F-501, review-degradation-w1:F-001, review-testing-practices-w1:F-001 and hub-web minors)
- 2026-12-20T20:40:37.887Z - task-added: T23: Round-6 fix lane I: Hub refuses a disallowed queue-at-idle invoke via one shared busy-policy rule, a misfiled older-machine queue item is shown and removable, host test gaps (review-highload-w2:F-001, review-architecture-w2:F-001, review-logic-w2:F-001, review-regression-w2:RR-301, review-degradation-w2:F-002 and slice-02 minors)
- 2026-12-20T20:40:40.887Z - task-depends-set: T4: dependsOn T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22, T23 (was T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21) — the PR waits for the round-5 fix lanes
- 2026-12-20T20:40:41.249Z - task-attempt: T22: started (attempt 1) — lane H dispatched
- 2026-12-20T20:41:35.108Z - task-attempt: T23: started (attempt 1) — lane I dispatched
- 2026-12-20T21:18:47.757Z - task-done: T22: Round-6 fix lane H: Hub panel save chain ends only on proof the change is dead (transient confirm refusals, accepted allow-once), suspension outcome, real cause for non-level validate failures, one level-admission rule, UX-104, test gaps (review-highload-w1:F-001, review-frontend-w1:F-501, review-degradation-w1:F-001, review-testing-practices-w1:F-001 and hub-web minors)
- 2026-12-20T21:28:46.612Z - task-done: T23: Round-6 fix lane I: Hub refuses a disallowed queue-at-idle invoke via one shared busy-policy rule, a misfiled older-machine queue item is shown and removable, host test gaps (review-highload-w2:F-001, review-architecture-w2:F-001, review-logic-w2:F-001, review-regression-w2:RR-301, review-degradation-w2:F-002 and slice-02 minors)

## Review round 6

Package reviews/2026-12-20-branch-origin-main-r06, delta 1a8ec58a9..8e80b9b8e, 27 scope files in 3 slices.
- 27 reviewer dispatches across 11 lenses. Tests at head (verify-run): bun tests-to-run plus every changed bun test file 275/0, hub-web 820 pass, AC9 checks (check:static, native coverage, hub-web freshness) exit 0.
- Execution:
  - raw/review-verifier-r6e.txt confirms root E (both sites) and review-testing-practices-w1:F-002. The level-card half passes at 1a8ec58a9, so it is a regression from the round-5 fix for review-performance-w2:F-001.
  - raw/review-verifier-r6f.txt confirms root F on the real Hub, bridge and host, and review-testing-practices-w1:F-001 (the 300 ms sleeps are load-bearing; the 800 ms one is decorative; the Hub pending state at ack time is a deterministic signal).
  - raw/review-verifier-r6g.txt confirms root G with four triggers. The lock survives the 60 s expiry, a machine reconnect and a Hub restart. Triggers B, C and D already lock at 1a8ec58a9; A became reachable in round 5.
- Mutation (raw/mutation-r6-web.txt, raw/mutation-r6-bun.txt): 84 mutants, 60 killed, 24 survived. HOST-4, WEB-7 and WEB-21 were predicted equivalent.

Roots:
- E. The panel treats a card as dead at its deadline without counting its own accepted answer.
  - Level card: levelSettled stops the follow at expiresAt after an accepted allow-once, so an outcome applied later is never read (pick stays, Save enabled, card shows Expired).
  - Config card: a confirm POST, or the refetch awaited before markAnswered, still in flight at the deadline ends the chain as config-expired; the change applies and the level is never sent.
  - The card keeps offering Allow once and Deny after the accepted answer and shows Expired during the grace (UX-301).
- F. A suspended misfiled config item cannot be cleared on a real machine: the bridge rebuilds the reauthorize replacement from its ledger record (a CommandInvoke) and throws payload-conflict, and remove of a suspended item is refused by the Hub and the host. The round-5 tests skipped the bridge.
- G. A host refusal before any effect, other than a lowered busy, reaches the Hub as recovery-required (a ConfigReceipt has no errorCode; lowered refusals other than busy are coded forbidden). The Hub keeps the session's pending slot for good and idleFence refuses every later mutation with session-busy, including the queue remove that is the way out of F. Triggers: a save with reject behind a queued or suspended head, candidate-unavailable, policy-changed, Allow once on a config card after a turn started (host.ts:1119).
- Test practice: fixed real sleeps prove "never delivered" (review-testing-practices-w1:F-001), and fakeClock with shouldAdvanceTime lets real time eat the 1 s margin (review-testing-practices-w1:F-002).
- Minors: the panel guesses the level refusal cause from record.state instead of the host's errorCode; raw reason codes in the configFaultCandidate copy; a save-chain case that cannot fail (review-frontend-w2:FE6-003); Save disabled with no reason after a forced state lifts (UX-302).

Operator decisions (verbatim answers):
- Scope: «E+F+G и minor (Recommended)». Fix the three roots, both test-practice majors and the minors; info stays as it is.
- Root F: «Разрешить удаление (Recommended)». The Hub and the host allow DELETE of a suspended item when it is misfiled, with a test through the real bridge that suspends and removes it.
- 2026-12-21T05:03:15.319Z - task-added: T24: Round-7 fix lane J: Hub panel counts its own accepted answer, reads the host errorCode, readable reason copy, deterministic clocks
- 2026-12-21T05:03:15.659Z - task-added: T25: Round-7 fix lane K: a host refusal before any effect settles the Hub slot, DELETE of a suspended misfiled item, deterministic queue tests
- 2026-12-21T05:03:15.985Z - task-depends-set: T4: dependsOn T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22, T23, T24, T25 (was T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22, T23) — Round 7 fix lanes land before the PR
- 2026-12-21T05:03:37.885Z - task-attempt: T24: started (attempt 1) — lane J dispatched
- 2026-12-21T05:03:38.227Z - task-attempt: T25: started (attempt 1) — lane K dispatched

Round 6 package closed (ingested, readiness READY): 44 findings (10 major, 14 minor, 20 info); 12 confirmed by execution, 0 refuted; 24 premises upheld, none held for the owner (raw/review-premise-r6.txt).
- The judge named one more possible root G trigger, by reading only: Deny of a configuration or level card (host.ts:1096-1109). Routed to T25.
- host.ts:727 follows commitManualModel, so it keeps recovery-required.
- 2026-12-21T05:20:11.177Z - task-done: T24: Round-7 fix lane J: Hub panel counts its own accepted answer, reads the host errorCode, readable reason copy, deterministic clocks
- 2026-12-21T05:53:36.258Z - task-done: T25: Round-7 fix lane K: a host refusal before any effect settles the Hub slot, DELETE of a suspended misfiled item, deterministic queue tests

Round-7 fixes accepted by the coordinator:
- T24 (hub-web, 8a389fbc0): hub-web vitest 845 pass. review-highload-w2:F-002 left unchanged, because holding Save on a queued change would hold it for the whole wait of an Apply at idle change.
- T25 (host, bridge, Hub): 499 pass, 0 fail, 1 todo; check:static, native coverage and bundle freshness exit 0. Deny of a card was a further root G trigger and is fixed. The level is now validated before commitManualModel, so host.ts:727 settles too.
- Not verified by T25: a refused queued configuration admission end to end, reconnect and Hub restart after a settled refusal, mutant HUB-8 (survives).

## Review round 7

Delta 8e80b9b8e..90d9873db, package reviews/2026-12-21-branch-origin-main, 11 reviewers, 19 replies. No blocker. 65 findings at minor or above, 19 separate defects, 7 of them major. Every major defect was confirmed by execution (raw/review-verifier-r7a.txt, raw/review-verifier-r7b.txt). Premise judge: 65 upheld, none held. Mutants: 71 run, 56 killed, 15 survived.

Major defects:
- The queue panel offers no Remove for a suspended misfiled item, so the round-6 owner decision was reachable only by a direct API call. Gap of the T24 and T25 briefs: neither named work.tsx.
- An older machine refuses that DELETE and the Hub keeps the session's slot. New in round 7.
- Refusals without an errorCode (queue edit, remove, reauthorize, messages) keep the slot. Already on main.
- A queued configuration change refused, denied or expired at admission stays claimed at the queue head and blocks the queue. Before T25 it held the whole slot.
- A refusal lost in transit is rejected on every retry once the session version moved (events.ts:332). Already on main.
- The panel treats a lost answer response as a refusal.
- The panel leaves Save enabled while its own operation holds the slot.
Rated major by two reviewers and minor by eight: the `busy` copy blames a running turn on an idle session (wrong since T24).

Operator decisions (verbatim answers):
- Scope: «Всё здесь (Recommended)». Every major and minor and tests for the surviving mutants, including the two defects already on main.
- Round 8: «Последний, с правилом (Recommended)». Round 8 checks only the new fixes. Errors in them are fixed; defects that were on main before this branch become separate tasks. Then the PR.

Coordinator decision, to report to the operator: DELETE is accepted for any suspended configuration item, not only a misfiled one. The panel cannot tell them apart, and a suspended configuration change has applied nothing.
- 2026-12-21T06:53:32.548Z - task-added: T26: Round-8 fix lane L: Hub panel removes suspended config items, keeps an answer of unknown outcome, holds Save while its own operation holds the slot, busy copy
- 2026-12-21T06:53:32.891Z - task-added: T27: Round-8 fix lane M: every host refusal without effect frees the slot and the queue, older machines, refusal lost in transit
- 2026-12-21T06:53:33.221Z - task-depends-set: T4: dependsOn T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22, T23, T24, T25, T26, T27 (was T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22, T23, T24, T25) — Round 7 fixes land before the PR
- 2026-12-21T06:53:33.557Z - task-attempt: T26: started (attempt 1) — lane L dispatched
- 2026-12-21T06:53:33.896Z - task-attempt: T27: started (attempt 1) — lane M dispatched
- 2026-12-21T07:25:40.991Z - task-done: T26: Round-8 fix lane L: Hub panel removes suspended config items, keeps an answer of unknown outcome, holds Save while its own operation holds the slot, busy copy
- 2026-12-21T08:30:41.793Z - task-done: T27: Round-8 fix lane M: every host refusal without effect frees the slot and the queue, older machines, refusal lost in transit
- 2026-12-21T09:19:57.812Z - task-added: T28: Round-9 fix lane N: the Hub says who holds a session's slot and the panel holds its controls by that
- 2026-12-21T09:19:58.165Z - task-added: T29: Round-9 fix lane O: the fate of a queue item after a refused admission, refusal cause of messages, tests for surviving mutants
- 2026-12-21T09:19:58.520Z - task-attempt: T28: started (attempt 1) — lane N dispatched
- 2026-12-21T09:19:58.878Z - task-depends-set: T4: dependsOn T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22, T23, T24, T25, T26, T27, T28, T29 (was T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22, T23, T24, T25, T26, T27) — Round 8 fixes land before the PR
- 2026-12-21T09:39:26.867Z - task-done: T28: Round-9 fix lane N: the Hub says who holds a session's slot and the panel holds its controls by that
- 2026-12-21T10:14:00.740Z - task-added: T30: Round-9 fix lane P: every confirmation card ends visibly, refusal causes and the removable-item rule have one definition
- 2026-12-21T10:14:01.076Z - task-attempt: T29: started (attempt 1) — lane O dispatched
- 2026-12-21T10:14:01.424Z - task-attempt: T30: started (attempt 1) — lane P dispatched
- 2026-12-21T10:14:01.779Z - task-depends-set: T4: dependsOn T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22, T23, T24, T25, T26, T27, T28, T29, T30 (was T9, T11, T12, T13, T14, T15, T16, T17, T18, T19, T20, T21, T22, T23, T24, T25, T26, T27, T28, T29) — Round 8 fixes land before the PR

## Review round 8

Delta 90d9873db..8f90f025c, package reviews/2026-12-21-branch-origin-main-r02, 11 reviewers, 28 replies in three waves. No blocker. 32 findings at minor or above: 9 major, 23 minor. 19 were executed and all 19 confirmed. Premise judge: 31 upheld, 1 downgraded, none held. Mutants: 123 run, 90 killed, 33 survived.

This was the last round, by the owner's rule of round 7.

In the new fixes:
- An edited queued message whose admission had ended read applied and was never sent (T29).
- A queued configuration change or command stuck at the queue head when the bridge refused its admission (T29).
- The panel guessed the Hub's slot and held its controls too long (minor after the premise judge; T28).

Coordinator decision, reported to the owner: the Hub reports the slot (GET .../slot) and the panel follows it. Rounds 5 to 8 each refined the panel's guess and each found another case where it was wrong.

Already on main, six defects, in two separate sessions the owner started:
- One event the Hub refuses stops the event stream and the whole machine: branch feat-/hub-event-wedge-2c9f47, from main.
- A lost answer, a refused resume, a run left unknown, the 100-item queue page: branch feat-/hub-slot-release-658739, from 64fdb0285. Its pull request waits for this one.

Owner's instruction (2026-12-21): «После приёмки вливай main и открывай PR».

Owner's instruction (2026-12-21, after the previous one): «Когда CI будет зелёным, вливай PR». It covers the flow 550 pull request only, not the pull requests of the two separate sessions, and no release.
- 2026-12-21T11:19:21.205Z - task-done: T30: Round-9 fix lane P: every confirmation card ends visibly, refusal causes and the removable-item rule have one definition
- 2026-12-21T11:19:21.554Z - task-done: T29: Round-9 fix lane O: the fate of a queue item after a refused admission, refusal cause of messages, tests for surviving mutants
- 2026-12-21T12:40:47.884Z - ac-confirmed: AC1: 63 tests on the merged tree of PR #1685 (2026-12-21), 0 failures (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:48.423Z - ac-confirmed: AC2: 24 tests on the merged tree of PR #1685 (2026-12-21), 0 failures (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:49.309Z - ac-confirmed: AC3: 29 tests on the merged tree of PR #1685 (2026-12-21), 0 failures (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:49.930Z - ac-confirmed: AC4: 243 tests on the merged tree of PR #1685 (2026-12-21), 0 failures; the grok exclusion held at merge, flow 563 later gave grok-4.7 a measured wire (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:50.412Z - ac-confirmed: AC5: 666 provider tests on the merged tree of PR #1685 (2026-12-21), 0 failures; after merging main again the provider, routing and oauth suites passed 1437 tests (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:50.828Z - ac-confirmed: AC6: 65 tests on the merged tree of PR #1685 (2026-12-21), 0 failures (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:51.273Z - ac-confirmed: AC7: covered by the same 65-test run and the shell, TUI, ACP and Hub suites, 0 failures (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:51.864Z - ac-confirmed: AC8: ADR rollout status names #1685; sources file and CHANGELOG committed (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:52.313Z - ac-confirmed: AC9: check:static and verify-native-coverage --check exit 0 at a08223984 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:52.770Z - ac-confirmed: AC10: PR #1685: 22 checks passed, 4 skipped, 0 failed at a08223984; merged as abf7ba5a4 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-21T12:40:53.371Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-21T12:40:56.551Z - implemented: draft PR: https://github.com/MrCipherSmith/keryx/pull/1685 (warning: PR is not a draft)
- 2026-12-21T16:27:38.087Z - completing
- 2026-12-21T16:27:49.998Z - completion-attempt-recorded: attempt 1: passed
- 2026-12-21T16:27:49.999Z - done: completed with exceptions: review:ingested-round: 8 review package(s) exist and none is ingested: 2026-12-20-branch-origin-main (research ledger unreadable or invalid JSON), 2026-12-20-branch-origin-main-r02 (research ledger unreadable or invalid JSON), 2026-12-20-branch-origin-main-r03 (research ledger unreadable or invalid JSON), 2026-12-20-branch-origin-main-r04 (research ledger unreadable or invalid JSON), 2026-12-20-branch-origin-main-r05 (research ledger unreadable or invalid JSON), 2026-12-20-branch-origin-main-r06 (research ledger unreadable or invalid JSON), 2026-12-21-branch-origin-main (research ledger unreadable or invalid JSON), 2026-12-21-branch-origin-main-r02 (research ledger unreadable or invalid JSON). A round that was never ingested cannot be cited — nothing durable records what it found.; reason: 8 rounds ran, 1 was ingested (locally); 244 findings, 91 major, have no recorded disposition; fixes after round 8 got no further round; operator: Да | review:terminal-dispositions: no ingested round to read findings from; reason: 8 rounds ran, 1 was ingested (locally); 244 findings, 91 major, have no recorded disposition; fixes after round 8 got no further round; operator: Да | review:head-commit: no ingested round to compare against the PR head; reason: 8 rounds ran, 1 was ingested (locally); 244 findings, 91 major, have no recorded disposition; fixes after round 8 got no further round; operator: Да | review:verifier-stats: no ingested round to read verification stats from; reason: 8 rounds ran, 1 was ingested (locally); 244 findings, 91 major, have no recorded disposition; fixes after round 8 got no further round; operator: Да
