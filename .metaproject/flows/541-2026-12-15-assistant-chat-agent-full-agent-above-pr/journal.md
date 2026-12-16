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
- 2026-12-16 Review round 1 (package `.metaproject/reviews/flow541-assistant-chat-r1`, full: 11 reviewers selected, 9 ran; core-boundaries and flow-graph got no slice). 51 dispatches over 9 slices. 174 findings: blocker 0, major 22, minor 75, info 77. Findings cap truncated 7; 167 retained.
  - Wave C (review-verifier, 2 passes) on 22 majors: 21 confirmed by execution, 1 unverifiable (F-005, needs a native two-window run), 0 refuted.
  - Wave D (review-premise, 2 passes) on 97 findings >= minor: 87 upheld, 2 downgraded (F-003, F-012 to minor), 5 owner-decision, 3 challenged.
  - Operator answers (host-question, recorded with `review decide-premise`):
    - uphold: F-005 (attention mark on the rail Assistant item), F-017 (chat id in `status --json`), F-027 (bound the project-list refresh in the tool), F-064 (own assistant provider/model in Settings), F-079 (New chat);
    - dismiss: F-022 (amend R21 and spec 6.1: the chat keeps unconfined shell_exec under the permission mode; asked twice, answer "Dismiss — amend R21" both times), F-035 (per-section primaries), F-066 (client already drops stale replies).
  - Fix scope chosen: "Majors + решения": 19 open majors plus the five upheld decisions and the R21/spec 6.1 amendment; minors deferred.
  - Not run: dispatch-check (tier routing workaround), `review chunks plan` (blast-radius cap dropped 120 of 427), mutation pass.
  - Orchestrator finding ORCH-001 (F-013): src/cli.test.ts help pin fails on the branch (110/111), confirmed by the verifier.
- 2026-12-16T05:13:48.255Z - task-added: T15: Fix review r1: assistant process (Telegram settle, deadline, relay probe, status chat id, help pins, chat model keys)
- 2026-12-16T05:13:48.572Z - task-added: T16: Fix review r1: assistant ACP (queued result, bounded refresh, own chat model, R21 amendment)
- 2026-12-16T05:13:48.917Z - task-added: T17: Fix review r1: Desktop chat (takeover replay, delivery outcomes, same-view send, rail attention, New chat)
- 2026-12-16T05:13:49.235Z - task-added: T18: Fix review r1: Desktop Settings Assistant (clearable fields, stale overwrite, chat model picker)
- 2026-12-16T05:13:56.581Z - task-attempt: T15: started (attempt 1) — 541-T15
- 2026-12-16T05:13:57.490Z - task-attempt: T17: started (attempt 1) — 541-T17
- 2026-12-16T05:33:27.721Z - task-done: T15: Fix review r1: assistant process (Telegram settle, deadline, relay probe, status chat id, help pins, chat model keys)
- T15 (review r1 fixes, keryx assistant process) DONE, commit 34632fcd0. Fixed F-001/F-002 (settle edit: not-modified and not-found count as closed, transient retries capped at 5 with backoff), F-015 (deadline read live; min of posted and current), F-016 (daemon retries its Telegram loop; probe needs the running pid to report active in telegram-state.json), F-017 (status --json chatId, plain "Telegram chat:" line), F-013/F-014 (help pins), F-064 keryx half (config keys chat.provider/chat.model). Suites 448/448 (src/assistant 292, commands/assistant 45, cli 111); typecheck, eslint, docs:check clean. Five behaviour changes flagged needs_operator (wordings, 5-attempt cap, deadline min rule, chat.* value rule) - put to the operator.
- 2026-12-16T05:33:28.451Z - task-attempt: T16: started (attempt 1) — 541-T16
- 2026-12-16T05:33:29.438Z - task-attempt: T18: started (attempt 1) — 541-T18
- 2026-12-16T05:47:11.354Z - task-done: T16: Fix review r1: assistant ACP (queued result, bounded refresh, own chat model, R21 amendment)
- 2026-12-16T05:47:11.678Z - task-done: T17: Fix review r1: Desktop chat (takeover replay, delivery outcomes, same-view send, rail attention, New chat)
- 2026-12-16T05:47:11.993Z - task-done: T18: Fix review r1: Desktop Settings Assistant (clearable fields, stale overwrite, chat model picker)
- Operator accepted all five T15 behaviour changes ("Принять всё"): config set wording "applies immediately", the "Telegram chat:" status line plus chatId, the 5-attempt settle-edit cap, closing posted rows past a lowered deadline, and the chat.* value rule.
- T16 (review r1 fixes, ACP) DONE, commit c7a0da41b: F-004 queued reported as queued; F-027 bounded project refresh (`listProjectsBounded`, stale rows) in the assistant tools only; F-064 chat.provider/chat.model used and saved by --profile assistant, never rememberModel; F-022 R21/spec 6.1/PRD/README/plan amended, package 0.3.1. Touched suites 48 pass; src/acp 875 pass / 69 fail: 67 from the local git template hook, 2 load timeouts that pass alone. docs:check 67 pass.
  - Deviation: the registry check before approval is now a file read with no stat, so a vanished project is refused after approval but before sending.
- T17 (review r1 fixes, Desktop chat) DONE, commit 70a6f33b4: F-006..F-009 (host claims a send by request id, so no replay or double delivery); F-018 (a taken delivery is answered from its real report, never "nothing was sent"); F-020 (a withdrawn send drops an untaken delivery); F-021 (taken only when the session can start a turn); F-019 (reuses the chat view); F-005 (rail attention dot); F-079 (New chat).
  - Checks: desktop bun test src 2195 pass; cargo test assistant 27 pass; clippy clean; build green.
  - Fails-before not run for these tests: they use APIs the old code did not have.
- T18 (review r1 fixes, Desktop Settings) DONE, commit 77c422b46: F-010 (blank field keeps and shows the saved value); F-011 (re-read and refuse a revision or config change made elsewhere); F-064 provider/model fields.
  - Checks: bun test src 2202 pass; build and tsc green; 8 new tests fail against HEAD copies.
  - Shared App.tsx, platform/assistant.ts and dev/bridge.ts hunks landed in the T17 commit.
  - Remaining window: a rights write between the re-read and `rights set` can still be lost; closing it needs a revision check under the lock in rights-write.ts (minor, deferred).
- 2026-12-16T06:27:16.287Z - task-added: T19: Fix review r2: keryx deadline at ask, chat model per session with endpoint, paused-queue wording, in-flight checks, send_to_project docs
- 2026-12-16T06:27:16.612Z - task-added: T20: Fix review r2: Desktop withdraw sends on chat exit, New chat race, Settings chat-model pair, paused-queue answer
- 2026-12-16T06:27:17.256Z - task-attempt: T19: started (attempt 1) — 541-T19
- 2026-12-16T06:27:18.199Z - task-attempt: T20: started (attempt 1) — 541-T20

## Review round 2 (fix delta 170188e4..77c422b46) — 2026-12-16
- Package flow541-assistant-chat-r2-delta. Round 1 is still draft (`review complete` is operator-only), so `review start --prior` fell back to a full round. The package flow541-assistant-chat-r2 was created and left unused. A second package took target-ref 170188e4 so it covers only the fix commits, sliced from a diff of src/apps/docs (56 files, 3 slices). Round-1 findings are attached as prior context.
- Reviewers, all read-only:
  - roles: architecture, degradation, highload, layout, logic, performance, regression, security-code, testing-practices, ui-ux.
  - not run: core-boundaries and flow-graph (no slice).
  - findings: 51 raw, 47 after merging same-defect majors: 8 major, 25 minor, 14 info.
- Verifier:
  - all 8 majors confirmed by execution, each with a control run.
  - Verifier B's first cargo run hit ENOSPC (disk full); no verdict rests on it.
- Premise judge: 7 upheld; F-021 (hung-mount checks pile up) downgraded to minor; none held.
- Open majors:
  - F-001 Settings writes chat.provider/model one key at a time from a stale snapshot;
  - F-006 chat.* is read once per process;
  - F-015 queued deliveries outlive the chat process;
  - F-020 deadline recorded at post, not at ask;
  - F-027 New chat race;
  - F-028 paused queue reported as "sent when the turn ends";
  - F-037 the chat model loses its baseUrl (regression from base).
- Round-1 closures confirmed. Half-closed: r1 F-004, F-015, F-020, F-027 and F-064, re-filed above.
- Operator decisions 2026-12-16:
  - chat model: "Читать при New chat (Recommended)" — chat.provider/chat.model are read again for every new chat session;
  - fix scope: "Major + важные minor" — the 7 majors plus minors F-021/F-035 (in-flight checks) and F-005/F-010/F-031 (send_to_project docs drift); same-defect minors F-018 and F-029 go with their majors.
- Tasks: T19 (keryx) and T20 (Desktop) run in parallel. Their contract: a paused queue answers {queued: true, paused: true}.
- Not run: mutation pass; live Telegram and Desktop; layout measurement.
- 2026-12-16T06:41:32.880Z - task-done: T20: Fix review r2: Desktop withdraw sends on chat exit, New chat race, Settings chat-model pair, paused-queue answer
- 2026-12-16T06:45:51.180Z - task-done: T19: Fix review r2: keryx deadline at ask, chat model per session with endpoint, paused-queue wording, in-flight checks, send_to_project docs
- T20 (review r2 fixes, Desktop) DONE, commit b73b90679. Fixed:
  - F-015: an ended or relaunched chat process withdraws its untaken deliveries, and a taken text is not submitted once its chat is gone;
  - F-027: the composer is held during New chat;
  - F-001/F-018: Settings re-reads, then writes the chat model as a pair;
  - F-028 Desktop half: the paused-queue answer.

  Checks: desktop bun test src 2209 pass; build green; cargo test assistant 32 pass; clippy clean.

  Gaps:
  - dev/bridge.ts change untested (the module starts a server when imported);
  - a session starting between the two `config set` calls can still read a mixed pair (needs a keryx pair-write verb).
- T19 (review r2 fixes, keryx) DONE, commit 887118989. Fixed:
  - F-020/F-029: deadline stamped when the session asks;
  - F-006: chat.* read per new session;
  - F-037: endpoint taken from keryx shell's saved baseUrls;
  - F-028 keryx half: paused-queue note;
  - F-021/F-035: in-flight path checks reused;
  - docs F-005/F-010/F-031: requirements 0.3.2.

  Checks: targeted suites 519 pass; check:static and docs:check green; each test proven red by reverting the 9 source files to 77c422b46.

  Gaps:
  - the acpCommand wiring line is untested;
  - clearing chat.* while the chat runs leaves new sessions on the startup model;
  - an endpoint the picker probed but never saved is not kept.
- Operator accepted all six T19/T20 behaviour changes ("Принять всё"):
  1. composer disabled during New chat;
  2. chat model written as a pair, refused on a concurrent change, previous provider restored on refusal;
  3. a taken text is not sent once its chat has ended;
  4. New chat model precedence: a later Settings save beats the in-chat pick;
  5. endpoint from keryx shell's saved baseUrls, with --base-url winning;
  6. paused-queue wording.
- 2026-12-16T07:14:13.174Z - implemented: draft PR: https://github.com/MrCipherSmith/keryx/pull/1542
- 2026-12-16T07:14:13.517Z - owner-set: not set -> MrCipherSmith (repository owner who asked for flow 541 and answered its decisions)
- 2026-12-16T07:15:42.185Z - ac-confirmed: AC1: bun test src/acp/assistant-profile.test.ts src/acp/assistant-tools.test.ts src/assistant/chat-relay.test.ts src/assistant/rights-write.test.ts src/commands/assistant.test.ts: 112 pass 0 fail at ed60d4850 (code = 887118989) (assistant-profile.test.ts) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:42.509Z - ac-confirmed: AC2: bun test src/acp/assistant-profile.test.ts src/acp/assistant-tools.test.ts src/assistant/chat-relay.test.ts src/assistant/rights-write.test.ts src/commands/assistant.test.ts: 112 pass 0 fail at ed60d4850 (code = 887118989) (assistant-tools.test.ts) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:42.843Z - ac-confirmed: AC3: bun test src/acp/assistant-profile.test.ts src/acp/assistant-tools.test.ts src/assistant/chat-relay.test.ts src/assistant/rights-write.test.ts src/commands/assistant.test.ts: 112 pass 0 fail at ed60d4850 (code = 887118989) (assistant-tools.test.ts); review r1/r2 send outcomes fixed and re-checked (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:43.164Z - ac-confirmed: AC4: bun test src/acp/assistant-profile.test.ts src/acp/assistant-tools.test.ts src/assistant/chat-relay.test.ts src/assistant/rights-write.test.ts src/commands/assistant.test.ts: 112 pass 0 fail at ed60d4850 (code = 887118989) (assistant-tools.test.ts) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:43.485Z - ac-confirmed: AC5: bun test src/acp/assistant-profile.test.ts src/acp/assistant-tools.test.ts src/assistant/chat-relay.test.ts src/assistant/rights-write.test.ts src/commands/assistant.test.ts: 112 pass 0 fail at ed60d4850 (code = 887118989) (chat-relay.test.ts); review r2 F-020 deadline fix refuted at 887118989 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:43.813Z - ac-confirmed: AC6: bun test src/acp/assistant-profile.test.ts src/acp/assistant-tools.test.ts src/assistant/chat-relay.test.ts src/assistant/rights-write.test.ts src/commands/assistant.test.ts: 112 pass 0 fail at ed60d4850 (code = 887118989) (chat-relay.test.ts); review r1 F-001/F-002 settle-edit fix confirmed closed in round 2 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:44.133Z - ac-confirmed: AC7: bun test src/acp/assistant-profile.test.ts src/acp/assistant-tools.test.ts src/assistant/chat-relay.test.ts src/assistant/rights-write.test.ts src/commands/assistant.test.ts: 112 pass 0 fail at ed60d4850 (code = 887118989) (commands/assistant.test.ts 45+ tests incl. chat.provider/chat.model) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:44.456Z - ac-confirmed: AC8: bun test src/acp/assistant-profile.test.ts src/acp/assistant-tools.test.ts src/assistant/chat-relay.test.ts src/assistant/rights-write.test.ts src/commands/assistant.test.ts: 112 pass 0 fail at ed60d4850 (code = 887118989) (rights-write.test.ts) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:44.777Z - ac-confirmed: AC9: cd apps/desktop && bun test src/assistant src/shell src/shell/SettingsView.dom.test.tsx: 148 pass 0 fail; full bun test src 2209 pass at ed60d4850 (code = 887118989); rail attention and New chat added in T17, New chat race fixed in T20 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:45.097Z - ac-confirmed: AC10: cd apps/desktop && bun test src/assistant src/shell src/shell/SettingsView.dom.test.tsx: 148 pass 0 fail; full bun test src 2209 pass at ed60d4850 (code = 887118989); Settings Assistant chat-model section added in T18/T20 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:45.420Z - ac-confirmed: AC11: cd apps/desktop && bun test src/assistant src/shell src/shell/SettingsView.dom.test.tsx: 148 pass 0 fail; full bun test src 2209 pass at ed60d4850 (code = 887118989); stale-overwrite refusal (r1 F-011, r2 F-001) and clearable fields (r1 F-010) tested (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:45.744Z - ac-confirmed: AC12: cd apps/desktop/src-tauri && cargo test assistant: 32 pass 0 fail; clippy -D warnings clean at ed60d4850 (code = 887118989); dev/bridge.ts mirrors build-checked only (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:46.078Z - ac-confirmed: AC13: bun run docs:check 67 pass at ed60d4850 (code = 887118989). Version is now 0.3.2, not 0.3.0: R21 amended per operator decision (round 1 F-022) and send_to_project contract synced in rounds 1-2; R20-R26 Status/Verification lines and cli-reference present (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:46.401Z - ac-confirmed: AC14: bun run check:static clean; cd apps/desktop && bun run build green at ed60d4850 (code = 887118989) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:46.723Z - ac-confirmed: AC15: Judged: T14 live Desktop dev run passed (chat answered, projects listed, approved project send, Settings saved chat id) with one deviation: status --json lacked the chat id; that deviation was fixed in T15 (r1 F-017, chatId in status --json, verified by execution). Live run predates the review fixes; no live re-run after them (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-16T07:15:47.046Z - ac-confirmed: AC16: cd apps/desktop && bun test src/assistant src/shell src/shell/SettingsView.dom.test.tsx: 148 pass 0 fail; full bun test src 2209 pass at ed60d4850 (code = 887118989) (assistant view: update-keryx message, single restart) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- Round-2 recheck at 887118989: all 8 majors refuted (research-evidence/recheck-887118989.json); round 2 re-ingested with those verdicts. Full verification green (root 519, check:static, docs:check, desktop 2209, build, cargo 32, clippy).
- Operator: "Пуш + черновик PR (Recommended)". Pushed; draft PR https://github.com/MrCipherSmith/keryx/pull/1542; flow implemented, owner MrCipherSmith; health PASS; AC1-AC16 confirmed with evidence at ed60d4850 (AC13 notes version 0.3.2; AC15 judged on the T14 live run plus the T15 chat-id fix).
- check-complete open: PR CI pending; review gate fails because neither ingest-mode package has a research census, reconciled raw observations or dispatch evidence, and `review complete` is operator-only.
- Metrics: metrics/run-2026-12-16T07-10Z.md.
- 2026-12-16T07:38:01.195Z - task-added: T21: Fix review-frontend findings: stale config writes, chat-model conflict, restart after unmount, rights scope, rights read cap
- 2026-12-16T07:38:01.791Z - task-attempt: T21: started (attempt 1) — 541-T21
- 2026-12-16T07:50:26.860Z - task-done: T21: Fix review-frontend findings: stale config writes, chat-model conflict, restart after unmount, rights scope, rights read cap

## 2026-12-16 — review-frontend, T21 and final recheck

- **Gate blocker found.** `keryx review required` had left out review-frontend: the stack is detected from the root package.json, so the Desktop React code never had that lens. The flow review gate needs both packages readable.
- **Operator: "Запустить его (Recommended)" (round 2).**
  - review-frontend ran over the 3 slices of r2-delta: 2 minors, F-048 and F-049.
  - Re-ingested at 887118989 (49 findings).
  - research.json built: scope and raw reconciled. One blocker is left: 32 bookkeeping files under .metaproject were never sliced. Only the operator can waive them, at `review complete`.
- **Operator: "Frontend на весь код, остальное отказом (Recommended)" (round 1).**
  - review-frontend ran over r1 slices 03/04/05/07/08/09, checked against the current code.
  - Results: 1 major (F-175, ModelTimingSection writes back config it never re-read, with the same defect at the Telegram topic) and F-176..F-179.
  - Re-ingested with --max-findings 200, so the 7 findings the cap had dropped are back (179 in all).
  - The re-ingest wiped the 3 dispositions and 8 premise operator answers. They were restored unchanged from a pre-ingest copy of the package.
  - Remaining ledger gaps are left to the operator's `review complete --waive ledger` per this decision: 17 follow-ups, mutation pass, testing-practices slice-07 attribution, and frontend slices 07-09, which hold no frontend code.
- **Operator: "Исправить major + эти minor (Recommended)".** T21 (01b6efbfb):
  - F-175 and its Telegram-topic site;
  - r2 F-049, with section-level conflict messages in all four sections;
  - F-176 restart generation check;
  - F-177 rights scope reset;
  - F-178 rights read cap = 4x write cap in Tauri and the dev bridge.
  - Checks: desktop 2220 pass, build green, cargo test assistant 34 pass, clippy clean.
  - Worker flagged for the operator:
    - a conflict reloads the section, replacing the operator's draft; keeping the draft (r2 F-043) is not done;
    - the Telegram guard now compares only the fields being written.
- **Final recheck.** Every fixed finding (r1: 26, r2: 15) is being re-verified at 01b6efbfb, so `acted-on` dispositions cite a verified commit.
- Final recheck at 01b6efbfb19e335701e2d2397d80f0492d549e5f (all verdicts cite it; research-evidence/recheck-01b6efbfb.json in each package):
  - round 1: 25 refuted, 1 confirmed: F-011, partly fixed. The re-read then write in two calls leaves a race window, and replaceRightsFile has no expected-revision check.
  - round 2: 13 refuted, 2 confirmed:
    - F-018: the chat pair is written by two `config set` calls, so a New chat in between reads a mixed pair;
    - F-049: a conflict still replaces the operator's draft.
  - The three r2 docs findings (F-005/F-010/F-031) are settled by an executable text check: research-evidence/check_docs.py passes at HEAD and fails at the 77c422b46 control.
  - Both rounds were re-ingested; round 1's operator premise answers and 3 dispositions were restored from the pre-ingest copy again.
- 2026-12-16T08:01:05.872Z - task-added: T22: Fix partly fixed findings: conditional rights write, atomic chat-model pair, keep draft on conflict
- 2026-12-16T08:01:06.461Z - task-attempt: T22: started (attempt 1) — 541-T22
- 2026-12-16T08:22:12.602Z - task-done: T22: Fix partly fixed findings: conditional rights write, atomic chat-model pair, keep draft on conflict
- 2026-12-16T08:31:02.165Z - task-added: T23: Conditional Telegram and Model-and-timing writes (rest of review F-011)
- 2026-12-16T08:31:02.821Z - task-attempt: T23: started (attempt 1) — 541-T23
- 2026-12-16T08:49:25.204Z - task-done: T23: Conditional Telegram and Model-and-timing writes (rest of review F-011)
- T22 (2cab5641) made three things conditional or kept the draft: the rights write (`--expected-revision`), the chat-model pair (`config set-chat-model`), and drafts kept on a conflict in all four sections. The recheck found 7 of 8 refuted. F-011's Telegram half still reproduced.
- The operator answer was "Исправить все три (Recommended)", which covers F-011 in full. So T23 (d3a4b431) made the Telegram writes and `config set` conditional (`--expected-*`), and Model and timing now uses the expected values.
- Recheck at d3a4b431: all 8 refuted, including both F-011 races and the F-018 stress run (0 mixed pairs out of ~81k reads; the control saw about 28k).
- Both rounds were re-ingested with research-evidence/recheck-final.json and with `--research`, which fixed coverage.md. Round 1's operator answers and dispositions were restored again.
- The remaining readiness failures are exactly the operator-waived items:
  - r1: blast-radius, reviewers, ledger, quotes-located;
  - r2: files-covered, blast-radius, quotes-located.
- review-complete.sh is generated for the operator to run in a terminal:
  - r1: 26 acted-on, 72 deferred minors (F-003 and F-012 among them, still confirmed and outside the fix scope), 3 already terminal;
  - r2: 15 acted-on, 20 deferred minors.
  - `acted-on` evidence cites the commit each verifier re-ran.
- 2026-12-16: both review rounds closed with `keryx review complete`.
  - Context: the operator had no terminal, so each close went through the host-question path (`--answered-by claude-code:flow541-r{1,2}-complete-card-1`).
  - The verbatim completion question was asked as a card, and the operator answered "да".
  - r2-delta: 35 dispositions, readiness READY. r1: 98 dispositions, readiness READY.
  - Before asking, both reports' `Evidence level:` lines were corrected to the required `ran — …` form; no other content changed.
- 2026-12-16T09:37:35.465Z - completing
- 2026-12-16T09:37:40.637Z - completion-attempt-recorded: attempt 1: failed
- 2026-12-16T09:37:40.639Z - completion-failed: review: 2 of 5 conditions failed — ingested-round (unobserved): 1 of 2 round(s) ingested; 1 cannot be read: flow541-assistant-chat-r1 (research scope census is incomplete; raw observations are not reconciled; review-degradation-w5:fu1: unresolved research (unresolved); review-degradation-w5:fu1: closure needs evidence and reason; review-degradation-w5:fu2: unresolved research (unresolved); review-degradation-w5:fu2: closure needs evidence and reason; review-highload-w3:fu1: unresolved research (unresolved); review-highload-w3:fu1: closure needs evidence and reason; review-highload-w3:fu2: unresolved research (unresolved); review-highload-w3:fu2: closure needs evidence and reason; review-highload-w4:fu1: unresolved research (unresolved); review-highload-w4:fu1: closure needs evidence and reason; review-highload-w6:fu1: unresolved research (unresolved); review-highload-w6:fu1: closure needs evidence and reason; review-logic-w7:fu1: unresolved research (unresolved); review-logic-w7:fu1: closure needs evidence and reason; review-logic-w8:fu1: unresolved research (unresolved); review-logic-w8:fu1: closure needs evidence and reason; review-regression-w1:fu1: unresolved research (unresolved); review-regression-w1:fu1: closure needs evidence and reason; review-regression-w1:fu2: unresolved research (unresolved); review-regression-w1:fu2: closure needs evidence and reason; review-regression-w1:fu3: unresolved research (unresolved); review-regression-w1:fu3: closure needs evidence and reason; review-regression-w2:fu1: unresolved research (unresolved); review-regression-w2:fu1: closure needs evidence and reason; review-security-code-w4:fu1: unresolved research (unresolved); review-security-code-w4:fu1: closure needs evidence and reason; review-testing-practices-w1:fu1: unresolved research (unresolved); review-testing-practices-w1:fu1: closure needs evidence and reason; review-testing-practices-w1:fu2: unresolved research (unresolved); review-testing-practices-w1:fu2: closure needs evidence and reason; review-ui-ux-w1:fu1: unresolved research (unresolved); review-ui-ux-w1:fu1: closure needs evidence and reason; review-ui-ux-w2:fu1: unresolved research (unresolved); review-ui-ux-w2:fu1: closure needs evidence and reason; review-ui-ux-w2:fu2: unresolved research (unresolved); review-ui-ux-w2:fu2: closure needs evidence and reason; review-frontend: reviewer scope is incomplete (status "complete", scopeComplete false); a partial reviewer is retried per `keryx review retry-plan`, not declared complete by hand; review-testing-practices: reviewer scope is incomplete (status "complete", scopeComplete false); a partial reviewer is retried per `keryx review retry-plan`, not declared complete by hand). A round that cannot be read is not a round that found nothing — repair or remove the package, but do not complete over it. | head-commit (violated): the latest round ran against d3a4b431028cef312d7a021feb9085fc18c05d98, but the PR head is cdd3ff5ddf5e8f3d9e9265cb1cc001a7649789a3. A clean round against a stale SHA proves nothing about what will merge — re-run the round. | confirmation: Exception confirmation failed: Ask the current completion question verbatim: Complete flow 541 with exceptions? review:ingested-round: 1 of 2 round(s) ingested; 1 cannot be read: flow541-assistant-chat-r1 (research scope census is incomplete; raw observations are not reconciled; review-degradation-w5:fu1: unresolved research (unresolved); review-degradation-w5:fu1: closure needs evidence and reason; review-degradation-w5:fu2: unresolved research (unresolved); review-degradation-w5:fu2: closure needs evidence and reason; review-highload-w3:fu1: unresolved research (unresolved); review-highload-w3:fu1: closure needs evidence and reason; review-highload-w3:fu2: unresolved research (unresolved); review-highload-w3:fu2: closure needs evidence and reason; review-highload-w4:fu1: unresolved research (unresolved); review-highload-w4:fu1: closure needs evidence and reason; review-highload-w6:fu1: unresolved research (unresolved); review-highload-w6:fu1: closure needs evidence and reason; review-logic-w7:fu1: unresolved research (unresolved); review-logic-w7:fu1: closure needs evidence and reason; review-logic-w8:fu1: unresolved research (unresolved); review-logic-w8:fu1: closure needs evidence and reason; review-regression-w1:fu1: unresolved research (unresolved); review-regression-w1:fu1: closure needs evidence and reason; review-regression-w1:fu2: unresolved research (unresolved); review-regression-w1:fu2: closure needs evidence and reason; review-regression-w1:fu3: unresolved research (unresolved); review-regression-w1:fu3: closure needs evidence and reason; review-regression-w2:fu1: unresolved research (unresolved); review-regression-w2:fu1: closure needs evidence and reason; review-security-code-w4:fu1: unresolved research (unresolved); review-security-code-w4:fu1: closure needs evidence and reason; review-testing-practices-w1:fu1: unresolved research (unresolved); review-testing-practices-w1:fu1: closure needs evidence and reason; review-testing-practices-w1:fu2: unresolved research (unresolved); review-testing-practices-w1:fu2: closure needs evidence and reason; review-ui-ux-w1:fu1: unresolved research (unresolved); review-ui-ux-w1:fu1: closure needs evidence and reason; review-ui-ux-w2:fu1: unresolved research (unresolved); review-ui-ux-w2:fu1: closure needs evidence and reason; review-ui-ux-w2:fu2: unresolved research (unresolved); review-ui-ux-w2:fu2: closure needs evidence and reason; review-frontend: reviewer scope is incomplete (status "complete", scopeComplete false); a partial reviewer is retried per `keryx review retry-plan`, not declared complete by hand; review-testing-practices: reviewer scope is incomplete (status "complete", scopeComplete false); a partial reviewer is retried per `keryx review retry-plan`, not declared complete by hand). A round that cannot be read is not a round that found nothing — repair or remove the package, but do not complete over it.; reason: probe review:head-commit: the latest round ran against d3a4b431028cef312d7a021feb9085fc18c05d98, but the PR head is cdd3ff5ddf5e8f3d9e9265cb1cc001a7649789a3. A clean round against a stale SHA proves nothing about what will merge — re-run the round.; reason: probe Context: {"head":"5594ae4742894fa8f64cffba87b14a9335874da0","acChecksum":"sha256:5ab650996fea4f3809c19a4c543e922902c0f7a47518b6f9fe552c815c0f381b","prUrl":"https://github.com/MrCipherSmith/keryx/pull/1542","baseBranch":"main","mergedCommit":"5594ae4742894fa8f64cffba87b14a9335874da0"}
- 2026-12-16T09:39:05.740Z - completing: merged commit: 5594ae4742894fa8f64cffba87b14a9335874da0
- 2026-12-16T09:39:17.865Z - completion-attempt-recorded: attempt 2: passed
- 2026-12-16T09:39:17.867Z - done: completed with exceptions: review:ingested-round: 1 of 2 round(s) ingested; 1 cannot be read: flow541-assistant-chat-r1 (research scope census is incomplete; raw observations are not reconciled; review-degradation-w5:fu1: unresolved research (unresolved); review-degradation-w5:fu1: closure needs evidence and reason; review-degradation-w5:fu2: unresolved research (unresolved); review-degradation-w5:fu2: closure needs evidence and reason; review-highload-w3:fu1: unresolved research (unresolved); review-highload-w3:fu1: closure needs evidence and reason; review-highload-w3:fu2: unresolved research (unresolved); review-highload-w3:fu2: closure needs evidence and reason; review-highload-w4:fu1: unresolved research (unresolved); review-highload-w4:fu1: closure needs evidence and reason; review-highload-w6:fu1: unresolved research (unresolved); review-highload-w6:fu1: closure needs evidence and reason; review-logic-w7:fu1: unresolved research (unresolved); review-logic-w7:fu1: closure needs evidence and reason; review-logic-w8:fu1: unresolved research (unresolved); review-logic-w8:fu1: closure needs evidence and reason; review-regression-w1:fu1: unresolved research (unresolved); review-regression-w1:fu1: closure needs evidence and reason; review-regression-w1:fu2: unresolved research (unresolved); review-regression-w1:fu2: closure needs evidence and reason; review-regression-w1:fu3: unresolved research (unresolved); review-regression-w1:fu3: closure needs evidence and reason; review-regression-w2:fu1: unresolved research (unresolved); review-regression-w2:fu1: closure needs evidence and reason; review-security-code-w4:fu1: unresolved research (unresolved); review-security-code-w4:fu1: closure needs evidence and reason; review-testing-practices-w1:fu1: unresolved research (unresolved); review-testing-practices-w1:fu1: closure needs evidence and reason; review-testing-practices-w1:fu2: unresolved research (unresolved); review-testing-practices-w1:fu2: closure needs evidence and reason; review-ui-ux-w1:fu1: unresolved research (unresolved); review-ui-ux-w1:fu1: closure needs evidence and reason; review-ui-ux-w2:fu1: unresolved research (unresolved); review-ui-ux-w2:fu1: closure needs evidence and reason; review-ui-ux-w2:fu2: unresolved research (unresolved); review-ui-ux-w2:fu2: closure needs evidence and reason; review-frontend: reviewer scope is incomplete (status "complete", scopeComplete false); a partial reviewer is retried per `keryx review retry-plan`, not declared complete by hand; review-testing-practices: reviewer scope is incomplete (status "complete", scopeComplete false); a partial reviewer is retried per `keryx review retry-plan`, not declared complete by hand). A round that cannot be read is not a round that found nothing — repair or remove the package, but do not complete over it.; reason: Operator decisions 2026-12-16: round 1 follow-ups, census, raw reconciliation and the partial frontend/testing-practices scope were waived in review complete; every commit after d3a4b431 touches only .metaproject bookkeeping (24 files, no code); operator: да | review:head-commit: the latest round ran against d3a4b431028cef312d7a021feb9085fc18c05d98, but the PR head is cdd3ff5ddf5e8f3d9e9265cb1cc001a7649789a3. A clean round against a stale SHA proves nothing about what will merge — re-run the round.; reason: Operator decisions 2026-12-16: round 1 follow-ups, census, raw reconciliation and the partial frontend/testing-practices scope were waived in review complete; every commit after d3a4b431 touches only .metaproject bookkeeping (24 files, no code); operator: да
