# Flow Journal

- 2026-12-14T21:14:58.200Z - flow created
- 2026-12-14T21:15:02.264Z - origin-set: unknown -> human-request; quote: "Я бы хотел в Keryx Desktop и, возможно, в Keryx Shell внедрить постоянного агента, помощника. ... Допустим, если какая-то сессия, какой-то агент при выполнении задачи просит какой-то апрув, и я дал этому помощнику достаточные права, он бы мог делать это за меня ... у него был бы свой отдельный интерфейс в виде чата плюс каких-то настроек и он бы имел доступ ко всем сессиям Keryx"; source: helyx-channel msg 317570, 2026-12-14T20:44:22Z (voice, transcribed) (Operator asked for a persistent assistant agent in Desktop and Shell)
- 2026-12-14T21:21:49.405Z - frozen: 17 criteria; checksum recorded
- 2026-12-14T21:21:49.809Z - started
- 2026-12-14T21:22:08.110Z - task-done: T2: Implement per plan
- 2026-12-14T21:22:08.508Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-14T21:22:08.896Z - task-added: T5: A0: assistant process, store, session feed, model tier (AC1, AC2, AC11)
- 2026-12-14T21:22:09.288Z - task-added: T6: A1.1-A1.4,A1.7: AnswerProvider seam, classifier, rights file and floor, minimised model input, stale check (AC3-AC7, AC12)
- 2026-12-14T21:22:09.683Z - task-added: T7: A1.5-A1.6: Telegram escalation, callbacks, topic check, journal and revoke (AC8-AC10, AC13, AC15)
- 2026-12-14T21:22:10.098Z - task-added: T8: A1.8: keryx assistant CLI, Shell /assistant view, read-only Desktop panel (AC14)
- 2026-12-14T21:22:10.492Z - task-added: T9: Verify: focused tests, check:static, AC-to-test table, package and roadmap status (AC16, AC17)
- 2026-12-14T21:30:45.242Z - task-done: T1: Collect remaining context
- 2026-12-14T21:31:52.572Z - task-attempt: T5: started (attempt 1) — 540-T5 dispatched to a sonnet worker (general-purpose with brief)

## T5 accepted (DONE_WITH_CONCERNS)
- Verified independently: `bun test src/assistant/` 48 pass, 0 fail.
- Concern: the `quick` and `default` routing categories default to mode `baseline`, so with no operator config `resolveAssistantModel` returns the saved session model; tier pools apply once the operator sets those categories to `auto`. Pinned by a test.
- Concern: `unattended-adapter.ts` does not export its snapshot builder, so `model-tier.ts` carries an unpinned copy; the live catalogue path is covered only through the test seam.
- For T8: the `run` verb must abort on SIGTERM (stopAssistant never sends SIGKILL); a hidden `--dir <dir>` flag is needed because spawn passes it for a dir override.
- Gap: pending rows past their deadline are not expired in T5; expiry comes with A1.
- Choices by the worker: a request whose args hold a credential-shaped string is refused (`secret-in-request`); an unreadable resolution file closes the row as `dropped`; `partial` feed sources count as covered; an absent remote registry file is `unavailable`.
- Dispatch deviation: the brief was a prompt, not a validated subagent-dispatch JSON.
- 2026-12-14T21:44:04.523Z - task-done: T5: A0: assistant process, store, session feed, model tier (AC1, AC2, AC11)
- 2026-12-14T21:44:32.067Z - task-attempt: T6: started (attempt 1) — 540-T6 dispatched to a sonnet worker
- 2026-12-14T21:54:40.903Z - ac-updated: AC18: "(new)" -> "The assistant's Telegram connection uses long polling only, honours HTTPS_PROXY and NO_PROXY, trusts extra root certificates from NODE_EXTRA_CA_CERTS or the system store, and reports a blocked or intercepted connection (proxy-blocked, tls-untrusted) distinctly from an invalid token and from a network outage, naming the host; no code path tunnels around or disables the proxy. [verify: exec `bun test src/assistant/telegram-proxy.test.ts`]" (Operator asked (msg 317768) to support a work machine behind a TLS-inspecting corporate proxy; added as requirement R19)
- 2026-12-14T21:54:41.384Z - task-added: T10: A1.9: corporate proxy and certificate support for the assistant bot connection, classified errors (AC18)
- 2026-12-14T21:54:52.139Z - task-depends-set: T9: dependsOn T8, T10 (was T8) — T10 (proxy support) must finish before final verification

## T6 accepted (DONE_WITH_CONCERNS)
- Worker ran `bun test src/assistant/ src/acp/ src/lib/config-dir` (1125 pass), tsc and eslint clean before the operator's instruction not to run tests locally; CI is the check from here on.
- Concern: no server-level test drives a real tool permission request; the race and legs are tested directly. `apply_patch` carries no extracted paths and is classed `unknown` (escalates); real `project-write` needs path extraction later.
- Operator-facing choices: (1) opt-in is the env flag `KERYX_ASSISTANT=1`, read once at ACP server start; (4) the session side accepts only an answer with `decidedBy: "operator"`, so an assistant-written answer falls back to the human until A2 changes it on purpose; (6) a question leg maps `allow` to the single recommended option, `other` text to a matching option, `deny` to nothing.
- Other choices: specific floor evidence wins over generic escalation (same decision); provider re-checks publish and destructive text and the stricter class wins; a row closes as `dropped` when the human legs settle first; `rightsVersion` is the first 48 bits of the file SHA-256.
- 2026-12-14T22:31:58.967Z - task-done: T6: A1.1-A1.4,A1.7: AnswerProvider seam, classifier, rights file and floor, minimised model input, stale check (AC3-AC7, AC12)
- 2026-12-14T22:32:30.276Z - task-attempt: T7: started (attempt 1) — 540-T7 dispatched to a sonnet worker; no local tests per operator

## T7 accepted (DONE_WITH_CONCERNS)
- No tests were run locally (operator instruction, message 317818); CI is the check. Worker ran tsc and eslint, both clean.
- Riskiest untested tests: telegram-live-fake (timing, 4 s `until`), the redaction assumption for `Authorization: Bearer sk-...`, the audit-journal source scan (expects only `answer-provider.ts` and `callbacks.ts` to hold `decidedBy: "operator"`), the injected-clock deadline tests, the `failNext` count of 2 on `sendChatAction`.
- Concerns: the shared `remote/service-topics.json` can be overwritten by a running hub holding a stale copy, after which the next send recreates the topic; the "other" reply wait is in memory only, so after a restart the operator presses "other" again.
- Choices, open to reversal: the escalation record is `inbox/<id>.escalation.json`, not a store row field; a send failure resolves the row `undelivered` at once with no retry; an unanswered request past its deadline resolves `dropped` (a press after the deadline too); only a refusal naming the topic triggers recreation (no duplicates during an outage); `escalated` and `dropped` journal records carry `decidedBy: "assistant"`; no Telegram user id is stored in the journal.
- 2026-12-14T22:49:06.650Z - task-done: T7: A1.5-A1.6: Telegram escalation, callbacks, topic check, journal and revoke (AC8-AC10, AC13, AC15)
- 2026-12-14T22:49:58.364Z - task-attempt: T10: started (attempt 1) — 540-T10 dispatched to a sonnet worker
- 2026-12-14T22:49:58.777Z - task-attempt: T8: started (attempt 1) — 540-T8 split into two workers: A (CLI, Shell) and B (Desktop panel)

## T10 accepted (DONE)
- No tests run locally (operator instruction); tsc and eslint clean. keryx runs under Bun, so the proxy URL and `tls.ca` (default roots plus NODE_EXTRA_CA_CERTS appended) are passed to fetch explicitly; no new dependency. Bun's real TLS and proxy error shapes are guessed from Node's with message regexes as backup: check against a live corporate proxy. `loadAssistantBot` builds its fetch with `createAssistantFetch` when none is injected; `TelegramStatus.lastError` is new and optional.

## T8 accepted (DONE_WITH_CONCERNS; two workers: CLI and Shell, Desktop)
- No tests run locally; tsc and eslint clean for the CLI part; the Desktop package has no node_modules here, so it was not type-checked and the Rust was not built.
- Likely CI failure to fix after the first CI run: `src/session/native-coverage.generated.ts` (registry digest) changes with a new agent slash command; `bun scripts/verify-native-coverage.ts --write` failed locally because it runs a parity run, so it was not regenerated (the workflow native-coverage-refresh.yml does it). Other risky tests: src/acp/shell-commands.test.ts and src/commands/shell-slash-registry.test.ts (count-based assertions), src/cli-reference-coverage.test.ts, help-groups.test.ts, commands-by-task.test.ts, the status --json equality test (live session feed), the Desktop poll test (real timers).
- Concern: `assistantPending()` in Desktop assumes `assistant pending --json` prints a bare array; the view uses `status.pending`. The hidden `--dir` is accepted by every verb. There is no `reset-breaker` verb (phase A2). `src/standard/command-registry.ts` (agent-callable registry) was not touched.
- 2026-12-14T22:57:41.169Z - task-done: T10: A1.9: corporate proxy and certificate support for the assistant bot connection, classified errors (AC18)
- 2026-12-14T22:57:41.565Z - task-done: T8: A1.8: keryx assistant CLI, Shell /assistant view, read-only Desktop panel (AC14)
- 2026-12-14T22:59:00.927Z - implemented: draft PR: https://github.com/MrCipherSmith/keryx/pull/1529 (warning: PR is not a draft) (base: main)
