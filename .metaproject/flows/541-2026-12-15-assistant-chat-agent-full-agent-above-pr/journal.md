# Flow Journal

- 2026-12-15T19:37:54.172Z - flow created
- 2026-12-15T20:00:59.696Z - task-done: T1: Collect remaining context
- 2026-12-15T20:01:00.152Z - task-done: T2: Implement per plan
- 2026-12-15T20:01:00.564Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-15T20:01:00.919Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-15T20:01:01.347Z - task-added: T5: Requirements package v0.3.0: R20-R26, R17/R18, A3 reshaped, cli-reference
- 2026-12-15T20:01:01.816Z - task-added: T6: ACP profile assistant: pinned workspace root, shell behaviour alias
- 2026-12-15T20:01:02.232Z - task-added: T7: Assistant tools: projects_list, sessions_list, project_session_send
- 2026-12-15T20:01:02.689Z - task-added: T8: Chat-agent approval relay through assistant inbox and bot
- 2026-12-15T20:01:03.205Z - task-added: T9: CLI write verbs: config set, telegram set-users/set-topic, rights show/set
- 2026-12-15T20:01:03.719Z - task-added: T10: Desktop Rust: assistant ACP channel, send_to_project forwarding, settings commands, bridge mirror
- 2026-12-15T20:01:04.252Z - task-added: T11: Desktop UI: assistant chat panel, sidebar mark, welcome entry, version gate
- 2026-12-15T20:01:04.638Z - task-added: T12: Desktop UI: Settings Assistant tab with Telegram, config and rights editor
- 2026-12-15T20:01:05.019Z - task-added: T13: Verify: check:static, docs:check and Desktop build
- 2026-12-15T20:01:05.383Z - task-added: T14: Verify: live Desktop run of chat, project send and settings (AC15)

## 2026-12-15 Phase 1 (flow-orchestrator, interactive run)

- Routed to a new flow. 539 (in-progress, desktop navigation) and 540 (implemented, assistant A0-A1) are not this work; 540 is the predecessor.
- Execution metrics: the operator answered yes.
- Operator decisions (question tool, this session):
  1. The assistant chat is a full agent.
  2. Scope: above projects, with its own workspace; it acts in projects through their sessions.
  3. Two roles, one brand: the chat agent is separate from the decider.
  4. Chat agent approvals: chat card plus Telegram.
  5. Telegram: the assistant's own bot, relayed through the assistant process verbatim.
  6. Acting in a project: through Desktop.
  7. Rights editor: in this flow.
  8. Sidebar icon: keryx-mark placeholder.
  9. Next step: flow and code straight away.
- Scaffold T1 done (Explore map); T2-T4 skipped in favour of T5-T14.

## 2026-12-15 Phase 2

- Environment: the worktree had no node_modules, so `bun install --frozen-lockfile` was run there before the tests.
- T5 DONE_WITH_CONCERNS (commit 620b6af4a).
  - The roadmap version 0.29.47 may collide on main at merge time.
  - The asker field name and the set-users/set-topic argument shapes must be checked against T8/T9. Open for the final docs pass.
- T9 DONE_WITH_CONCERNS (commit 75c6a4e01). Concerns:
  - (a) The AC8 "version" is a new optional `revision` field, because the schema `version` stays 1. PRD R25 wording must say revision; this goes to the final docs pass.
  - (b) `writeReadOnlyFileAtomic` was added in `lib/config-dir.ts`, plus a new `assistant/config-write.ts` (locked read-modify-write).
  - (c) `rights.json` is 0444, as the spec says.
  - (d) Behaviour change: `telegram set-token` now refuses any argv without echoing it. Accepted as a security tightening; needs_operator was not set.
  - (e) The order was implementation first, then tests; red evidence comes from two mutation runs (AC8: floor check removed, 4 fail; AC7: validation skipped, failures).
  - (f) Not tested: lock contention, Windows chmod, the real stdin readers.
- 2026-12-15T20:06:08.027Z - frozen: 16 criteria; checksum recorded
- 2026-12-15T20:06:08.339Z - started
- 2026-12-15T20:07:14.633Z - task-attempt: T5: started (attempt 1) — 541-T5
- 2026-12-15T20:07:14.983Z - task-attempt: T6: started (attempt 1) — 541-T6
- 2026-12-15T20:07:15.382Z - task-attempt: T9: started (attempt 1) — 541-T9
- 2026-12-15T20:11:34.334Z - task-done: T5: Requirements package v0.3.0: R20-R26, R17/R18, A3 reshaped, cli-reference
- 2026-12-15T20:20:12.091Z - task-done: T9: CLI write verbs: config set, telegram set-users/set-topic, rights show/set
- 2026-12-15T20:21:21.334Z - task-done: T6: ACP profile assistant: pinned workspace root, shell behaviour alias
- 2026-12-15T20:21:41.824Z - task-attempt: T7: started (attempt 1) — 541-T7
- 2026-12-15T20:21:42.594Z - task-attempt: T8: started (attempt 1) — 541-T8
- T6 DONE_WITH_CONCERNS (commit 6e1669438). Concerns:
  - (a) `resolveProjectRoot` also stops at a `.keryx-root` pin file, which only the assistant workspace writes. This keeps the store key, lease, hooks and slate on the workspace under a git `~`. Accepted: a smaller change than threading a root override through store and lease.
  - (b) Client cwd is ignored under `--profile assistant`; hub_sessions requests are not pinned.
  - (c) The `KERYX_DESKTOP_TELEGRAM_PREVIEW` binding stays shell-only, by design (plan item 2).
  - (d) `initialize._meta.keryx.profile` reports `assistant`, so Desktop must not check `profile === "shell"`. Carried into the T10/T11 dispatch.
  - (e) The cli-reference `--profile` line is carried into the T7 dispatch.
  - (f) Not verified: a real subprocess run of `keryx acp --profile assistant`; this lands in T14.
  - (g) Suite: 67 child-channel failures come from the local git template hook (environmental, see memory); 2 load-only flakes pass alone.
- 2026-12-15T20:37:23.284Z - task-done: T7: Assistant tools: projects_list, sessions_list, project_session_send
- T7 DONE_WITH_CONCERNS (commit 6e3a88bce). T7's `server.ts` hunks interleave with T8's in the same file, so `server.ts` is committed with T8 (noted in the T7 commit message). Concerns:
  - (a) Shared harness change: `commands/agent.ts` write branch now honours `refuseBeforeApproval`; no other write tool defines it.
  - (b) The T6 seam `assistant: true` became an `AcpAssistantToolsInput` object; two T6 assertions were updated.
  - (c) A denied send returns the existing "patch not approved" text.
  - (d) `projects_list` and `sessions_list` output is not marked untrusted (operator data, control characters stripped). Marking it would make every send ask in trust/auto. Review should look at this.
  - (e) tsc reported 2 errors in T8's in-progress test at the time.
  - (f) acp suite: 67 environmental child-channel failures only.
- 2026-12-15T20:37:49.213Z - task-attempt: T10: started (attempt 1) — 541-T10
- 2026-12-15T20:38:39.475Z - task-done: T8: Chat-agent approval relay through assistant inbox and bot
- T8 DONE_WITH_CONCERNS (commit ee99249d7, which also carries T7's server.ts hunks). Root typecheck is clean after it. Concerns:
  - (a) The relay leg uses the assistant's deadlineSeconds (default 120 s). Past that, the Telegram message closes as Expired and only the chat card can answer, so R22's "either place" holds within the deadline. Document it in the final docs pass.
  - (b) The proactive Answered/Closed edit covers assistant-chat rows only; flow-540 rows are unchanged.
  - (c) `telegram-approval.ts` imports `DESKTOP_ANSWERED` from `assistant-leg.ts`.
  - (d) Spec section 7 still says the asker field is planned; mark it shipped in the final docs pass.
  - (e) Not verified live (FakeBotApi only).
  - Mutation evidence for AC5: removing the effectiveClass floor line fails 1 test (the model was asked and proposed allow); removing the classifier asker check fails 3; disabling the provider skip fails 2.
- T10 first result DONE_WITH_CONCERNS: the assistant runs on bridge channel "assistant" (option b, not a child webview). It brought 4 behavior_changes with needs_operator, which the operator answered on 2026-12-15:
  1. A closed target project opens in the same window: keep.
  2. The last view takes over the chat: keep.
  3. Busy project session: CHANGE from refuse-busy to queue until the turn ends, answering opened+queued at once.
  4. 45 s delivery timeout: keep.
  - Fix round on the same T10 dispatched to the same worker before the boundary commit.
  - Carried to T11: send the `assistantSendToProject` meta, answer the `send_to_project` request, keep the chat session id for session/load on attach, and replay `pendingRequests`.
  - Not run: rustfmt (not installed locally); native app not clicked through.
- 2026-12-15T21:09:55.042Z - task-done: T10: Desktop Rust: assistant ACP channel, send_to_project forwarding, settings commands, bridge mirror
- 2026-12-15T21:10:26.985Z - task-attempt: T11: started (attempt 1) — 541-T11
- 2026-12-15T21:10:27.606Z - task-attempt: T12: started (attempt 1) — 541-T12
- T10 fix round done (busy session: the text goes into the composer queue and the answer is opened+queued). It brought one new behavior_change: a per-view delivery line capped at 16, with `queue-full` past that; the operator kept it. Committed af9f72e01, T10 done. Concerns:
  - A queued text survives a session release and drops only on view close or trash.
  - A user edit or removal of a queued text is not reported back to keryx.
  - rustfmt was not run.
  - Native app not clicked through.
- T12 first result DONE_WITH_CONCERNS. It raised 3 needs_operator behavior_changes, which the operator answered on 2026-12-15:
  1. Config read-back: CHANGE. Add `keryx assistant config show --json` and prefill the fields from it.
  2. Token state: CHANGE. Add an exact `tokenSet` boolean to the status view.
  3. A refused rights save keeps the edits: keep.
  - Fix round dispatched to the same worker, with its scope widened to the CLI, status, docs, Rust and bridge files named in the message.
  - Concern kept for review: `REQUEST_CLASSES` and `FLOOR_CLASSES` are copied into `rightsDraft.ts`; the CLI validates every save.
- T11 first result DONE_WITH_CONCERNS. It uses its own hook (useAssistantChat) rather than adapting useAcpSession. It brought 5 needs_operator behavior_changes, which the operator answered on 2026-12-15:
  1. The chat is taken over when the view opens: keep.
  2. Composer while the assistant is answering: CHANGE to the project composer queue.
  3. Tail of a running turn on re-attach: keep.
  4. Welcome footer button: keep.
  5. Too-old text with Check again: keep.
  - Fix round dispatched to the same worker.
  - The client-side `idPrefix` fix is accepted. The host still forwards stale replies to the new owner; open for review.
  - The --profile usage-error regex is duplicated in two places.
  - The chat does not advertise managedChildren, terminal or prepareReview.
- 2026-12-15T21:37:20.292Z - task-done: T12: Desktop UI: Settings Assistant tab with Telegram, config and rights editor
- T12 fix round DONE. Added `keryx assistant config show [--json]` and the `tokenSet` field in the status --json view. The tab now opens with the saved values filled in and re-reads them after each save.
  - Committed 840715e23, without App.tsx: its two SettingsView call sites share hunks with T11 and land with the T11 commit. T12 done.
  - Checks:
    - 323 pass across `src/commands/assistant.test.ts` and `src/assistant`;
    - docs:check;
    - root typecheck;
    - `cargo test assistant`: 20 pass;
    - full Desktop suite: 2185 pass;
    - Desktop build.
  - Not run: lint / check:static (T13), live run (T14).
  - The verbs cannot clear a field, so a blank chat/users/topic field means no change.
- 2026-12-15T23:16:55.337Z - task-done: T11: Desktop UI: assistant chat panel, sidebar mark, welcome entry, version gate
- T11 fix round: composer queue reused (`queueAdd`, `pendingQueueSend`, `QueuePanel`); Stop pauses it. A queue left in a view that lost the chat comes back paused on Use here or Restart; the operator kept that. Committed 22d13860a, together with T12's App.tsx hunks. T11 done.
  - Checks: desktop `bun test src` 2189 pass; build passes.
  - Concern: a busy refusal from keryx for a turn the view did not know about still shows the "send again" notice instead of queueing.
- T13: all pass on the branch head after T11/T12.
  - `bun run check:static` (eslint, tsc, scripts tsc) exit 0.
  - `bun run docs:check`: 67 pass, 0 broken links.
  - Desktop `bun run build` exit 0.
  - `cargo clippy --all-targets -D warnings` exit 0.
  - Docs-sync pass (spec, prd, README, implementation-plan, cli-reference) aligned the docs with the code: rights `revision`; `asker` shipped; relay deadline = deadlineSeconds; send-to-project queue/cap/timeout/reasons; exact CLI verb shapes; Desktop surfaces. docs:check passes after it.
  - commands-by-task is generated from HELP_GROUPS, so its assistant row was not hand-edited.
- T14 live run (AC15, judged), 2026-12-16. Desktop `dev:browser` from this worktree (keryx = worktree src/cli.ts), real provider (openai-codex, gpt-6.1-terra). Screenshots in `screenshots/`:
  1. `t14-1-chat-connected.jpg`: welcome footer → Assistant opens the chat with the side status section; the sidebar shows the Keryx mark.
  2. `t14-2-projects-list.jpg`: asked for the projects. The assistant called `projects_list` (100 ms) and answered with the registry names. PASS.
  3. `t14-3-unregistered-refused.jpg`: asked it to send to an unregistered scratch path; `project_session_send` refused before any approval ("not in the project registry"). Guard works.
  4. `t14-4-approval-card.jpg`: after registering a scratch project (minimal .metaproject), the approval card showed the project and the text in the chat; Allow once.
  5. `t14-5-open-failed-browser-dev.jpg`: from the welcome-screen view, browser dev mode cannot open a project window, so delivery failed with a clear reason and the assistant asked to open the project in another tab. This is a dev-bridge limit; the native app opens the project in the same window (T10 Rust path, covered by cargo tests, not clicked live).
  6. `t14-6-sent.jpg`, `t14-7-project-session-reply.jpg`: with the project open in a second tab, a retry → approval → "Sent." (8.6 s). The project session got the text and answered "ok". PASS.
  7. `t14-8-settings-telegram-saved.jpg`: Settings → Assistant (project window): chat id -1001234567890 and user 111111 saved via "Save Telegram"; the fields show the saved values.
     - `keryx assistant config show --json` then reports chatId -1001234567890 and allowedUserIds [111111].
     - `assistant status --json` reports telegram `not-configured` and tokenSet false: no token was set, and status carries no chat id by design.
     - Deviation from the AC15 wording: the saved chat id is reported by `config show` (added in this flow), not by `status`.
  - Cleanup: the test config.json and the empty ~/.local/share/keryx/assistant dir were removed (neither existed before), and the scratch project was forgotten from the registry. ~/.keryx/assistant (the profile workspace created on first run) was left in place.
  - Not covered live: the Telegram leg (no token), the native Tauri app, the version gate and Restart (covered by dom tests, AC16).
  - The screenshots stay local and are not committed: they show the operator's real session titles and home paths. Their location is `screenshots/` in this flow directory, untracked.
- 2026-12-15T23:26:05.970Z - task-done: T13: Verify: check:static, docs:check and Desktop build
- 2026-12-15T23:26:06.337Z - task-done: T14: Verify: live Desktop run of chat, project send and settings (AC15)
