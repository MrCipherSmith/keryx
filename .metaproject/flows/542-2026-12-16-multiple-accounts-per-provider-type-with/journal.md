# Flow Journal

- 2026-12-16T07:19:58.433Z - flow created
- 2026-12-16T07:21:46.020Z - origin-set: unknown -> human-request; quote: "нужно реализовать возможность подключения нескольки провадеров на 1 тип, то есть и без шовно переключаться. Дать возможность задавать имя, по умолчанию - имя провайдера + индекс"; source: Claude Code session 2026-12-16 (operator asked for it in this session)
- 2026-12-16T07:21:46.333Z - task-added: T5: Storage and resolver: provider-accounts.ts (providerTypeOf, accounts registry, accountCredentialEnv)
- 2026-12-16T07:21:46.648Z - task-added: T6: Provider construction and OAuth per account (makeProvider, grants, codex refresh/lock, login, copilot endpoint)
- 2026-12-16T07:21:46.968Z - task-added: T7: Registry, discovery, catalogue, policies and per-type data by account type (incl. external block list)
- 2026-12-16T07:21:47.308Z - task-added: T8: CLI: auth login --new / <accountId>, providers add|rename, accounts in list/status/test/remove
- 2026-12-16T07:21:47.627Z - task-added: T9: ACP + Desktop: accounts in providers dialog (add, name, rename, disconnect) and model picker
- 2026-12-16T07:21:47.936Z - task-added: T10: TUI: another account in /connect, account names in rows
- 2026-12-16T07:21:48.261Z - task-added: T11: Verify: run every AC command, typecheck, lint, health
- 2026-12-16T07:21:48.614Z - task-done: T1: Collect remaining context
- 2026-12-16T07:21:48.927Z - task-done: T2: Implement per plan
- 2026-12-16T07:21:49.257Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-16T07:21:49.599Z - task-done: T4: Self-review and prepare draft PR

## Orchestrator notes

- 2026-12-16 Phase 1: no in-flight flow matched this request (534–540 are unrelated), so a new flow. Context, the approach and the plan were settled with the operator in the same session before init (two read-only exploration passes, plan approved in plan mode); the context-collector/brainstorm dispatches of flow-init were not repeated. Operator answers: add accounts in Desktop + CLI + TUI; default name = account id (`openai-codex-2`); run as a flow; collect execution metrics (yes).
- 2026-12-16T07:22:11.107Z - frozen: 12 criteria; checksum recorded
- 2026-12-16T07:22:11.369Z - started
- 2026-12-16T07:23:01.253Z - task-attempt: T5: started (attempt 1) — 542-T5
- 2026-12-16 T5 DONE_WITH_CONCERNS (attempt 1). Verified: provider-accounts + shell-config tests 61 pass, result contract valid. Operator answers to behavior_changes: keep the refusal messages as worded; keep the accountable set (no rapid-mlx) and the reserved-name rule. Concern carried to T6/T7: provider-accounts.ts imports OPENAI_COMPAT_PROVIDERS from src/commands/providers.ts; once providers.ts/grants.ts import provider-accounts the modules form a cycle — keep registry reads inside functions, never at module top level. Concern: AC2/AC3/AC10 commands name test files of later tasks.
- 2026-12-16T07:33:17.200Z - task-done: T5: Storage and resolver: provider-accounts.ts (providerTypeOf, accounts registry, accountCredentialEnv)
- 2026-12-16T07:34:40.376Z - task-attempt: T6: started (attempt 1) — 542-T6
- 2026-12-16T07:34:40.922Z - task-attempt: T7: started (attempt 1) — 542-T7
- 2026-12-16 T6 DONE_WITH_CONCERNS (attempt 1). Verified: 124 tests across make-provider + oauth pass; result contract valid. Operator answers: child credential scopes — an account key only replaces a type key the scope was granted (kept); missing-credential note names the account id (kept). Notes: providerDescriptorId created here (PR #1541 also adds one in make-provider.ts — expect a merge conflict after #1541 lands; take the account-aware version). Left for T7/T10: codex catalogue callers that pass no account (providers.ts, provider-catalog.ts, model-limits.ts, tui-shell.ts), oauthEnvKeyFor for account ids, routing-classifier-source descriptor check.
- 2026-12-16T07:48:49.893Z - task-done: T6: Provider construction and OAuth per account (makeProvider, grants, codex refresh/lock, login, copilot endpoint)
- 2026-12-16 T7 DONE (attempt 1, one fix round). Operator answers: hide a custom provider only when its name equals a stored account id (creation of `<type>-<n>` custom names is refused by the surfaces, T9/T10); the type endpoint override applies to every account without a saved endpoint, everywhere. Implemented as answered. Verified: 153 tests across T5–T7 + providers + spawn routing pass; typecheck clean; result contract valid; AC6 and endpoint tests mutation-checked by the worker. Follow-up noted: callers outside T7 resolve account types from the default config dir (subagent tool, TUI routing views, model-tier, unattended-adapter, routing.ts).
- 2026-12-16T07:59:00.618Z - task-done: T7: Registry, discovery, catalogue, policies and per-type data by account type (incl. external block list)
- 2026-12-16T08:00:52.492Z - task-attempt: T8: started (attempt 1) — 542-T8
- 2026-12-16T08:00:52.943Z - task-attempt: T9: started (attempt 1) — 542-T9
- 2026-12-16T08:00:53.401Z - task-attempt: T10: started (attempt 1) — 542-T10
- 2026-12-16 T8 DONE_WITH_CONCERNS (attempt 1). Verified: providers.accounts/auth/providers/CLI-docs tests pass; result contract valid. Operator answers (all = implemented): any failed live check removes the new account; gemini accounts saved with a "Not checked" note; JSON carries a nested `account:{id,name,type}` on account rows only; text rows show the name only when it differs from the id. Side effect reported by the worker: the first RED run of three `auth login --new` tests reached auth.openai.com with real fetch (no login saved) before test hooks existed; operator told. Follow-ups: flat `keryx --help` list (src/cli-registry.ts) does not show providers add/rename yet; disconnecting a renamed first account leaves its name record.
- 2026-12-16T08:18:35.154Z - task-done: T8: CLI: auth login --new / <accountId>, providers add|rename, accounts in list/status/test/remove
- 2026-12-16 T10 DONE_WITH_CONCERNS (attempt 1). Verified: connect-accounts + TUI connect + shell-source-audits 65 pass; result contract valid. Operator accepted the TUI layout as implemented (rows "name (Type)", separate "+ Another <Type> account" Add row, [Rename] after [Disconnect], name step prefilled with the id, "Kept on account <id> only", wizard reason only for account names). Follow-ups: /connect onDisconnected checks the literal "openai-codex" (pinned by a source-text window in connect-provider-buttons.test.ts); pre-existing 80x24 note wrap.
- 2026-12-16T08:43:34.836Z - task-done: T10: TUI: another account in /connect, account names in rows
- 2026-12-16 T9 DONE_WITH_CONCERNS (attempt 1, NEEDS_CONTEXT then one fix round). Orchestrator widened the file list for src/acp/shell-profile.test.ts (pinned extensions list gains _keryx/providers/rename — a legitimate expectation change, not an AC11 file) and src/lib/provider-accounts.ts (setProviderAccountKey). Operator answers: account name in the ACP option description; custom-provider refusal wording; Desktop layout accepted; an added account’s key can be replaced via Reconnect (live-checked first; old key kept on rejection); key replacement keeps the account endpoint; Reconnect lives on the Connected row and opens the key form on Add. Verified: 99 root + 45 Desktop tests pass; result contract valid. Not verified: Desktop re-login of an added device-code account (no DOM test). Follow-up: SessionInfoPanel still shows the account id.
- 2026-12-16T08:50:22.417Z - task-done: T9: ACP + Desktop: accounts in providers dialog (add, name, rename, disconnect) and model picker
- 2026-12-16T08:50:29.496Z - task-attempt: T11: started (attempt 1) — 542-T11 verify
- 2026-12-16 T11 verify: every exec AC command passes (AC1 23, AC2 50, AC3 118+45, AC4 49, AC5/AC6 23, AC7 14, AC8/AC9 54, AC10 67, AC11 165, all 0 fail); root and Desktop typecheck exit 0; eslint on every changed root source file exit 0; keryx health run --changed --since origin/main PASS (score 91); regression over 229 related test files 2928 pass / 0 fail. AC12 is judged (operator, live). First-green gate: operator chose "review and PR" (standard review), no hardening.
- 2026-12-16T08:56:56.193Z - task-done: T11: Verify: run every AC command, typecheck, lint, health
- 2026-12-16T09:26:18.277Z - task-added: T12: Regenerate the native command coverage descriptor after the CLI changes
- 2026-12-16 Review round 1 tests-to-run (329 root files, verify-tests-to-run-1.txt): 5446 pass / 3 fail. (a) scripts/verify-native-coverage.test.ts inventory-stale — caused by this PR (command sources changed); fixed by `bun scripts/verify-native-coverage.ts --write` (T12), test now passes. (b) two src/commands/doctor-entrypoints.test.ts cases fail with ENOENT on .git/objects/maintenance.lock in the test temp repo — background git maintenance on this machine racing the test's .git snapshot; reproduced outside the review run; not touched by this PR; left for CI to confirm. Desktop tests-to-run (verify-tests-to-run-2.txt) pass.
- 2026-12-16T09:26:21.721Z - task-done: T12: Regenerate the native command coverage descriptor after the CLI changes
- 2026-12-16T10:41:45.504Z - task-added: T13: Review fix A: OAuth races — refresh and device login never write a grant or endpoint for a removed account; grants/subscription test gaps
- 2026-12-16T10:41:45.784Z - task-added: T14: Review fix B: account layer and CLI — disconnect removes a renamed first account's record, add saves nothing before the live check, rule ownership and import cycles
- 2026-12-16T10:41:46.069Z - task-added: T15: Review fix C: harness — makeProvider uses an account's saved endpoint, model-profile aliases survive a profile set, shell factory and child-model seams
- 2026-12-16T10:41:46.349Z - task-added: T16: Review fix D: ACP and TUI surfaces — shared add/refusal/credential rules, ACP and TUI test gaps
- 2026-12-16T10:41:46.617Z - task-added: T17: Review fix E: Desktop ProvidersDialog — account rows, device-login adoption, labels, DOM test gaps
- 2026-12-16T10:41:46.872Z - task-added: T18: Review fix F: policy and catalogue tests — config-dir threading and account gates pinned
- 2026-12-16T10:41:52.698Z - task-attempt: T13: started (attempt 1) — review round 1 fix lane, parallel subagent
- 2026-12-16T10:41:52.965Z - task-attempt: T14: started (attempt 1) — review round 1 fix lane, parallel subagent
- 2026-12-16T10:41:53.237Z - task-attempt: T15: started (attempt 1) — review round 1 fix lane, parallel subagent
- 2026-12-16T10:41:53.514Z - task-attempt: T16: started (attempt 1) — review round 1 fix lane, parallel subagent
- 2026-12-16T10:41:53.786Z - task-attempt: T17: started (attempt 1) — review round 1 fix lane, parallel subagent
- 2026-12-16T10:41:54.043Z - task-attempt: T18: started (attempt 1) — review round 1 fix lane, parallel subagent

## Review round 1 of PR #1546 — operator decisions (2026-12-16)

- Round 1 result: 0 blocker, 5 major (all confirmed by review-verifier through `keryx review verify-run`), 50 minor, 19 info; review-premise upheld all 55 findings ≥ minor. Display ids renumbered `<REVIEWER>-W<wave>-F-NNN` to remove collisions before Wave D.
- Mutation pass waived by the operator (answer: "Да, waive (Recommended)"); recorded with `keryx review waive-mutation`. The testing reviewer had already run all 228 candidates (107 killed); `research-evidence/mutants.json` holds them unchanged.
- Fix scope chosen by the operator: "Всё" — all 5 majors and all 50 minors in this PR.
- Execution chosen by the operator: "Запускай исправления параллельно сабагентами opus и sonnet" — six fix lanes T13–T18 with disjoint file ownership in one checkout (A OAuth, B account layer + CLI, C harness, D ACP + TUI on opus; E Desktop, F policy/catalogue tests on sonnet); the orchestrator commits each lane.
- 2026-12-16T10:46:55.116Z - task-done: T18: Review fix F: policy and catalogue tests — config-dir threading and account gates pinned
- 2026-12-16T10:49:04.381Z - task-done: T13: Review fix A: OAuth races — refresh and device login never write a grant or endpoint for a removed account; grants/subscription test gaps
- 2026-12-16T10:53:16.948Z - task-done: T15: Review fix C: harness — makeProvider uses an account's saved endpoint, model-profile aliases survive a profile set, shell factory and child-model seams
- LOG-W4-F-013 design kept by the operator ("Оставить (Recommended)"): a profile correction on a further account stores that account's whole alias set on its first write; the stored copies no longer follow later changes to the type's profiles. Alternative (alias per missing key on read) declined.
- 2026-12-16T11:06:03.164Z - task-done: T14: Review fix B: account layer and CLI — disconnect removes a renamed first account's record, add saves nothing before the live check, rule ownership and import cycles
- `keryx providers add` checks the key before the account exists (lane B) kept by the operator ("Оставить (Recommended)"): a failed check names "the new <type> account", and a new account uses its type's model profiles until its first refresh.
- Account names with Unicode format characters (\p{Cf}: zero-width, bidi, ZWJ emoji) refused, kept by the operator ("Отклонять все (Recommended)").
- 2026-12-16T11:15:26.857Z - task-done: T16: Review fix D: ACP and TUI surfaces — shared add/refusal/credential rules, ACP and TUI test gaps
- 2026-12-16T11:15:58.293Z - task-added: T19: Review fix G: integration — adopt the shared account rules at the remaining sites, break the last import cycles, turn-cost config dir, native bindings key, ACP gemini models
- 2026-12-16T11:15:58.534Z - task-added: T20: Review fix H: Desktop — typeLabel and requestId from the ACP row and login challenge
- 2026-12-16T11:15:58.779Z - task-attempt: T19: started (attempt 1) — integration lane
- 2026-12-16T11:15:59.036Z - task-attempt: T20: started (attempt 1) — integration lane
- 2026-12-16T11:17:19.689Z - task-done: T20: Review fix H: Desktop — typeLabel and requestId from the ACP row and login challenge
- 2026-12-16T11:17:19.955Z - task-done: T17: Review fix E: Desktop ProvidersDialog — account rows, device-login adoption, labels, DOM test gaps
- 2026-12-16T11:26:06.122Z - task-done: T19: Review fix G: integration — adopt the shared account rules at the remaining sites, break the last import cycles, turn-cost config dir, native bindings key, ACP gemini models
- 2026-12-16T20:10:46.533Z - review round 2 (2026-12-16-review-flow-mrciphersmith-keryx-pr-1546-r04) operator decisions: LOG-R2-W5-F-001 (flow pr.url null) dismissed by the operator ("Отклонить (Recommended)"): pr.url is recorded by `keryx flow implemented --pr` after the merge. LOG-W1-F-002 (account id reuse) to be fixed by never reusing an account id — a per-type counter in auth.json ("Не переиспользовать id (Recommended)").
- 2026-12-16T20:21:20.102Z - task-added: T21: Round-2 fix A: OAuth grant writes — concurrent refresh adopts the winner, guarded Codex write, shared further-account rule
- 2026-12-16T20:21:20.361Z - task-added: T22: Round-2 fix B: account store and CLI — never reuse an account id, CLI and detection findings
- 2026-12-16T20:21:20.622Z - task-added: T23: Round-2 fix C: ACP and Desktop — cancel a device login left before its challenge, ACP check-before-save, spec table
- 2026-12-16T20:21:20.881Z - task-added: T24: Round-2 fix D: TUI — wizard test waits on a condition, turn-cost recorder reuses estimateTurnCostUsd, TUI test gaps
- 2026-12-16T20:21:21.144Z - task-added: T25: Round-2 fix E: harness and review runtime — routing config dir at the remaining sites, profile refresh, test gaps
- 2026-12-16T20:21:28.821Z - task-attempt: T21: started (attempt 1)
- 2026-12-16T20:21:29.086Z - task-attempt: T22: started (attempt 1)
- 2026-12-16T20:21:29.355Z - task-attempt: T23: started (attempt 1)
- 2026-12-16T20:21:29.644Z - task-attempt: T24: started (attempt 1)
- 2026-12-16T20:21:29.933Z - task-attempt: T25: started (attempt 1)
- 2026-12-16T20:28:37.903Z - task-done: T25: Round-2 fix E: harness and review runtime — routing config dir at the remaining sites, profile refresh, test gaps
- 2026-12-16T20:29:18.175Z - task-done: T21: Round-2 fix A: OAuth grant writes — concurrent refresh adopts the winner, guarded Codex write, shared further-account rule
- 2026-12-16T20:29:56.456Z - task-done: T24: Round-2 fix D: TUI — wizard test waits on a condition, turn-cost recorder reuses estimateTurnCostUsd, TUI test gaps
- 2026-12-16T20:35:45.127Z - task-done: T22: Round-2 fix B: account store and CLI — never reuse an account id, CLI and detection findings
- 2026-12-16T20:40:53.824Z - task-done: T23: Round-2 fix C: ACP and Desktop — cancel a device login left before its challenge, ACP check-before-save, spec table
- 2026-12-16T20:49:30.486Z - task-added: T26: Verify: re-run every AC command after the round-2 review fixes (T21-T25)
- 2026-12-16T20:49:30.810Z - task-attempt: T26: started (attempt 1)
- 2026-12-16T20:49:31.131Z - task-done: T26: Verify: re-run every AC command after the round-2 review fixes (T21-T25)
- 2026-12-16T22:10:53.000Z - review round 3 (2026-12-16-review-flow-mrciphersmith-keryx-pr-1546-r06) operator decisions: LOG-R3-W3-F-003 and LOG-R3-W4-F-001 (generated flow-tool output) dismissed ("dismiss"). AC3 and plan.md to be amended to 'the next n >= 2 never issued for that type' in fix round 4 ("Да, поправить (Recommended)"), matching the never-reuse decision (LOG-R3-W3-F-001).
- 2026-12-16T22:18:42.041Z - task-added: T27: Round-3 fix A: Desktop — the retry after a failed new-account attempt keeps its own id as its name
- 2026-12-16T22:18:42.408Z - task-added: T28: Round-3 fix B: ACP — the new account's endpoint written with the account, ACP findings
- 2026-12-16T22:18:42.986Z - task-added: T29: Round-3 fix C: TUI — one new-account lifecycle, endpoint written with the account, TUI test gaps
- 2026-12-16T22:18:43.359Z - task-added: T30: Round-3 fix D: CLI — one raw key reader, option parsing, auth and providers test gaps, CLI reference
- 2026-12-16T22:18:43.695Z - task-added: T31: Round-3 fix E: lib and harness — registry edge into commands, grant rules, round-2 remainders
- 2026-12-16T22:19:02.742Z - ac-updated: AC3: "A new account's default name is its id (`<type>-<n>`, smallest free `n ≥ 2`); the operator can set a name when adding and rename later from the CLI, Keryx Desktop and the TUI; a duplicate, empty or control-character name is refused with a message; the name is what the provider lists and model pickers show. [verify: exec `bun test src/lib/provider-accounts.test.ts src/commands/providers.accounts.test.ts src/acp/shell-providers.test.ts src/tui/connect-accounts.test.ts && cd apps/desktop && bun test src/session/ProvidersDialog.dom.test.tsx src/session/Composer.dom.test.tsx`]" -> "A new account's default name is its id (`<type>-<n>`, the next `n ≥ 2` never issued for that type: a removed account's id is never reused); the operator can set a name when adding and rename later from the CLI, Keryx Desktop and the TUI; a duplicate, empty or control-character name is refused with a message; the name is what the provider lists and model pickers show. [verify: exec `bun test src/lib/provider-accounts.test.ts src/commands/providers.accounts.test.ts src/acp/shell-providers.test.ts src/tui/connect-accounts.test.ts && cd apps/desktop && bun test src/session/ProvidersDialog.dom.test.tsx src/session/Composer.dom.test.tsx`]" (Operator decision in review round 2 (never reuse an account id, LOG-W1-F-002) and round 3 (amend AC3 to match, LOG-R3-W3-F-001, answer 'Да, поправить (Recommended)').)
- 2026-12-16T22:19:08.241Z - task-attempt: T27: started (attempt 1)
- 2026-12-16T22:19:08.499Z - task-attempt: T28: started (attempt 1)
- 2026-12-16T22:19:08.790Z - task-attempt: T29: started (attempt 1)
- 2026-12-16T22:19:09.047Z - task-attempt: T30: started (attempt 1)
- 2026-12-16T22:19:09.304Z - task-attempt: T31: started (attempt 1)
- 2026-12-16T22:22:32.536Z - task-done: T27: Round-3 fix A: Desktop — the retry after a failed new-account attempt keeps its own id as its name
- 2026-12-16T22:23:14.947Z - task-done: T28: Round-3 fix B: ACP — the new account's endpoint written with the account, ACP findings
- 2026-12-16T22:29:18.722Z - task-done: T29: Round-3 fix C: TUI — one new-account lifecycle, endpoint written with the account, TUI test gaps
- 2026-12-16T22:33:38.835Z - task-done: T30: Round-3 fix D: CLI — one raw key reader, option parsing, auth and providers test gaps, CLI reference
- 2026-12-16T22:33:39.254Z - task-done: T31: Round-3 fix E: lib and harness — registry edge into commands, grant rules, round-2 remainders

## 2026-12-17 — review round 4 (package r05, head 4ed57d33a)

- Round 4 (delta d0a252aa1..4ed57d33a): 75 findings — 0 blocker, 0 major, 46 minor, 29 info; 55 dispatches over 14 slices with the operator's reduced roster, plus a sweep of the 32 round-3 findings no fix slice carried. Round-3 findings at the head: 39 closed, 8 partial, 27 open (24 of the open are info records); the round-3 major LOG-R3-W1-F-001 is closed.
- Operator decision (host question): LOG-R4-W7-F-001 dismissed — the `--name` guards exist at auth.ts:127 and providers.ts:1679 and are pinned by tests.
- Operator decision (host question): REG-R4-W3-F-001 — fix in this PR: Desktop SessionInfoPanel shows the account name (id kept as a tooltip). The ingest scope-B screen removed it from the package (file outside the changed set), so it is carried here for the next fix round.

## 2026-12-17 — fix round 5 (round-4 findings, scope: the PR's own diff)

- Operator decision: fix round 5 covers only round-4 findings in files the PR changes (plus SessionInfoPanel, REG-R4-W3-F-001, by the earlier decision); round-3 leftovers and files outside the diff (SEC-R4-W4-F-001, device-code.ts) are out of scope.
- Seven lanes committed (Desktop, ACP, TUI, CLI providers/picker, CLI review/dispatch, harness, account layer/OAuth) plus a follow-up moving the last `"openai-codex"` literals to OPENAI_CODEX_TYPE. plan.md now lists `providerAccountCounters`, the `\p{Cf}` and reserved-name refusals and the `_keryx/` ACP method names (LOG-R4-W3-F-001..003).
- Correction (LOG-R4-W3-F-004): the T8 note above ("any failed live check removes the new account" for the CLI) is superseded by the round-2 decision recorded later in this journal — `keryx providers add` checks the key before anything is saved, so a rejected key leaves nothing to remove.
- Not fixed, with reasons: LOG-R4-W6-F-001 (an account orphaned by a hard kill mid device-login cannot be told from a legal key-less account without a persisted marker; the new unfinished-account filter shortens the window), TST-R4-W1-F-003 and TST-R4-W4-F-003 (the gates are unreachable — equivalent mutants; tests added for the scenarios), ARC-R4-W8-F-004 and ARC-R4-W10-F-002 (module moves across lanes), ARC-R4-W2-F-002 (needs saveProviderBaseUrl to report its outcome, outside the diff's intent).

## 2026-12-17 — review round 5 and fix round 6 (scope: the PR's own diff)

- Review round 5 (package 2026-12-17-review-flow-mrciphersmith-keryx-pr-1546, head e6223eeca) closed READY with the operator's waivers (reviewers, blast-radius, ledger, pr-files): 0 blocker, 0 major, 17 minor, 36 info. Round-4 dispositions: 33 closed, 5 partial, 1 open (TST-R4-W4-F-003), 1 doc regression (LOG-R4-W3-F-002). The operator dismissed LOG-R5-W2-F-001 (headline false; the remainder duplicates LOG-R5-W1-F-001) and TST-R5-W3-F-002 (equivalent guard).
- Fix round 6, four lanes plus the flow docs: hidden input drops terminal escape sequences (LOG-R5-W10-F-001); OAuth record writes go through the record module and row presentation moved to provider-account-row.ts (ARC-R5-W7-F-001/002); loadSessionLimits uses the caller's env (LOG-R4-W7-F-002); OPENAI_CODEX_TYPE at the last four sites (ARC-R5-W5-F-001); one credential sink in the TUI connect sequence (ARC-R4-W10-F-003, credential half); the TST-R4-W4-F-003 fixture is a valid llm-providers.json; plan.md name rules and tasks.md method names match the code (LOG-R5-W1-F-001, LOG-R5-W2-F-002); tests for the unpinned branches TST-R5-W1-F-001/002, W3-F-001, W4-F-001, W5-F-001/002, W6-F-001.
- Not fixed, with reasons: ARC-R5-W8-F-001 (the fix belongs in providerByName, about 40 callers — wider than this round), ARC-R4-W10-F-003 fetchModels half (a different API; kept contained), ARC-R4-W6-F-001 remainder (src/commands/trigger-agent-task.ts is outside the PR's diff), ARC-R4-W3-F-002 kept as a documented contract instead of a new wire field. Info findings were optional and mostly not taken up.

## 2026-12-17 — review round 6, merge, follow-up fixes

- Review round 6 (package 2026-12-17-review-flow-mrciphersmith-keryx-pr-1546-r02, head 62ec5589) closed READY with the operator's waivers: 0 blocker, 0 major, 10 minor (all upheld), 32 info. Round-5 dispositions: 12 closed, 2 partial (LOG-R5-W10-F-001 Backspace half, ARC-R5-W7-F-001 comment half), 1 open (TST-R5-W5-F-003, info). The operator stopped the review loop and PR 1546 was merged (merge commit 0da3bc652).
- Correction to the T9 entry above: Desktop SessionInfoPanel shows the account name (id as tooltip) since fix round 5 (REG-R4-W3-F-001); the "still shows the account id" follow-up no longer applies (LOG-R6-W2-F-002).
- Correction to the round-5 entry above: the "last openai-codex literals" claim covered only the four sites named then; src/commands/providers.ts and model-limits.ts still compared the literal (ARC-R6-W1-F-001). The follow-up PR moves them to OPENAI_CODEX_TYPE; literals in other modules (review, harness, TUI) are outside these findings and stay as they are.
- Follow-up PR (branch fix/providers-accounts-followups): a lone Esc in hidden input no longer swallows Enter, Ctrl+C, Ctrl+D or Backspace and Backspace removes a whole code point (LOG-R6-W10-F-001, LOG-R6-W1-F-001, LOG-R5-W10-F-001); Alt+key pinned (TST-R6-W1-F-001); live-codex-models test isolated from the real config dir (LOG-R6-W8-F-001, TST-R6-W4-F-001); tests for the withAccountAliases type filter and the TUI signal guard's settled path and default terminate (TST-R6-W5-F-001, TST-R6-W7-F-001/002); provider-account-records described as it is now (ARC-R5-W7-F-001).
