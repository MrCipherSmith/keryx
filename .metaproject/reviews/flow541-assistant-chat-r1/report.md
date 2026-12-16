Partial review: blast-radius waived by the operator: Frontend на весь код, остальное отказом: follow-up, мутационный прогон, testing-practices slice-07 и файлы, срезанные лимитом blast radius, не прогоняем; цитаты из кода до исправлений T15-T23 больше не находятся в файлах
Partial review: reviewers waived by the operator: Frontend на весь код, остальное отказом: follow-up, мутационный прогон, testing-practices slice-07 и файлы, срезанные лимитом blast radius, не прогоняем; цитаты из кода до исправлений T15-T23 больше не находятся в файлах
Partial review: ledger waived by the operator: Frontend на весь код, остальное отказом: follow-up, мутационный прогон, testing-practices slice-07 и файлы, срезанные лимитом blast radius, не прогоняем; цитаты из кода до исправлений T15-T23 больше не находятся в файлах
Partial review: quotes-located waived by the operator: Frontend на весь код, остальное отказом: follow-up, мутационный прогон, testing-practices slice-07 и файлы, срезанные лимитом blast radius, не прогоняем; цитаты из кода до исправлений T15-T23 больше не находятся в файлах

# Review report — flow 541 assistant chat agent, round 1

Target: feat/assistant-chat-agent, base 2fb767a16c6c571836fd94727429693900f66730, head 170188e4238fa16bfd3d4846eac451d056da0d2f (119 files).

Evidence level: ran — review-verifier on all 22 majors of the first ingest (21 confirmed by execution, F-005 unverifiable: needs a native two-webview run); a final recheck by execution of every fixed finding at 01b6efbfb, 2cab5641 and d3a4b431 (26 refuted); premise judge (2 passes, deep tier) over the 97 findings ≥ minor of the first ingest; minors and infos are otherwise reviewer-read only
Plan estimate vs actual: no recorded plan estimate; actual 474 min from first to last raw reply (59 replies); pauses over 10 min: 2 (417 min), 56 min without them
опциональные роли не запускались: review-clean-code, review-style (включить: --style или --with-role <роль> у `keryx review start|required`, либо reviewRoles в routing.config.json)

Totals: blocker 0, major 22, minor 75, info 77 (174 findings; duplicates linked by dedupe_key, not merged by hand).

## Stage counts
- dropped by pre-filter: not run separately (scope screen applied at ingest)
- refuted by the verifier: 0 of 22
- downgraded by the premise judge: 2 (F-003, F-012 major→minor)
- held by the premise judge: 8 (owner-decision F-005, F-017, F-022, F-064, F-079; challenged F-027, F-035, F-066)
- retained: the rest

## Not run
- dispatch-check: not run (`keryx review tier` cannot route to Claude Code models; operator-accepted mapping expert→opus, standard→sonnet recorded in review-context.json)
- `keryx review chunks plan`: not run; the blast-radius cap dropped 120 of 427 candidates
- mutation pass: not run; ~70 mutant candidates listed by review-testing-practices, one (M-02) malformed
- reviewers review-core-boundaries and review-flow-graph: no slice routed to them
- live Telegram, native Desktop two-window run

## Coverage limits
- 34 changed files are absent from the code graph; string-keyed Tauri commands and the `--profile assistant` / `send_to_project` runtime edges are invisible to it; some graph edges are name collisions
- test evidence: ~93 local failures are environmental (git template hook refuses test author emails); ask-user-bridge F-003 fails on base too; review-readiness flaky under load
- findings missing `problem` (22, testing-practices and logic w1) carry their `impact` text as `problem`; provenance per id in research-evidence/finding-provenance.json; numeric confidence (0..1) mapped to high ≥0.8 / medium ≥0.5 / low

## Major

- **F-001** (review-degradation) `src/assistant/callbacks.ts:203` — closeSettledInChat retries a failed final-state edit on every sweep, with no cap and no way to tell a permanent failure from a transient one. A relay row stays unmarked (no closedAt, not in settledChecked) and is re-edited each tick for as long as the edit keeps failing. The edit fails permanently in at least three reachable cases. (1) Press first: the operator presses a button on the Telegram mes
- **F-002** (review-performance) `src/assistant/callbacks.ts` — closeSettledInChat marks a row (settledChecked, closedAt) only when editClosed succeeds and otherwise retries on the next sweep with no cap, backoff or failure classification. Permanent edit failures never clear: 400 'message is not modified' (deterministic when the operator presses between the chat's close and the next sweep, because handleCallback at callbacks.ts:290-291 edits to the same sessio
- **F-003** (review-ui-ux) `apps/desktop/src/assistant/settings/RightsEditor.tsx` — A per-project override is keyed by whatever path is typed. Nothing checks it against the projects Desktop or keryx knows, nothing normalizes it (trailing slash, `~`, symlinked path), and keryx's loader stores the key verbatim (rights.ts:106-111) and looks it up by exact match (rights.ts:176 `rights.projects[project]?.[cls]`).
- **F-004** (review-ui-ux) `src/acp/assistant-tools.ts` — Desktop distinguishes a text the project session took now from one it put in its queue behind a running turn (`deliverToSession` returns `{ sessionId, queued: true }`; assistant_chat.rs forwards `queued: Some(true)` in the send_to_project answer). The keryx tool result that the model relays to the operator ignores `queued` and always reports `sent: true`. A queued text is not sent: it waits for th
- **F-005** (review-ui-ux) `apps/desktop/src-tauri/src/projects.rs` [held: awaiting operator] — send_to_project shows the target project from the chat owner's view 'exactly as a rail switch from that view would': a project not in front anywhere is added to (or moved into) the owner's window and activated, and `bring_to_front` hides the previous view (projects.rs bring_to_front: `view.hide()`). The owner is the view the operator is chatting in, so the assistant chat itself is hidden mid-turn.
- **F-006** (review-highload) `apps/desktop/src-tauri/src/assistant_chat.rs` — Takeover re-executes a non-idempotent `send_to_project` that the previous owner is still running. `PendingRequests` keeps an agent request until a client *response* line passes through `assistant_acp_send`. For `send_to_project`, the old owner's response is only written after `assistant_send_to_project` finishes, which can take up to 45 s. A view that attaches in that window gets the request in `p
- **F-007** (review-logic) `apps/desktop/src/assistant/useAssistantChat.ts` — A `_keryx/assistant/send_to_project` request that the old owner is still forwarding is handed to the new owner, which forwards it again. The project session then gets the same text twice. The host keeps every agent->client request in `PendingRequests` until a client response with the same id passes through `assistant_acp_send` (assistant_chat.rs `note_agent_line` / `note_client_line`). The old own
- **F-008** (review-security-code) `apps/desktop/src-tauri/src/assistant_chat.rs` — An in-flight `_keryx/assistant/send_to_project` stays in the pending-request snapshot. When another view attaches with assistant_acp_start, it gets the request (assistant_chat.rs:378 `pending_requests: inner.pending.snapshot()`), replays it (useAssistantChat.ts:308 `client.handleLine(line)` -> onRequest -> answerSendToProject) and calls assistant_send_to_project again. The old owner's call checked
- **F-009** (review-security-code) `apps/desktop/src/assistant/useAssistantChat.ts` — On attach, the new owner replays every pending agent request from the host's snapshot. That snapshot still holds a `_keryx/assistant/send_to_project` the previous owner is still executing: its host call passed the owner check at entry and keeps waiting on delivery d1, and the detached view can never send its answer. `client.onRequest` routes SEND_TO_PROJECT_METHOD straight to `answerSendToProject(
- **F-010** (review-ui-ux) `apps/desktop/src/assistant/settings/TelegramSection.tsx` — A blank field is deliberately not a change (the verbs cannot clear a value), but the screen does not say so. Once cleared, `changed()` is false, so the hint falls back to the generic help instead of 'Saved: X', and the input shows its placeholder: Topic name shows 'Default' under the help 'Blank: the default, <hostname> assistant.'; Chat id and Allowed user ids show 'Not set'; Deadline shows empty
- **F-011** (review-highload) `apps/desktop/src/assistant/settings/RightsEditor.tsx:86` — Settings → Assistant writes whole values built from what it read when the tab loaded, with no check that the file is still at that revision. The rights editor sends `rightsDocument(draft, base)`: the draft, plus the non-edited keys (breaker, deadlineSeconds) copied from the loaded `view.rights`, and no revision. rights-write.ts replaces the file and sets `revision` one above whatever is on disk: "
- **F-012** (review-highload) `apps/desktop/src/assistant/useAssistantChat.ts:225` — On a takeover, agent→client requests that arrive before the chat's session id is set are answered `cancelled`. `connect` subscribes and calls `host.start()`. In the host, `attach` makes this view the owner, so every agent line from that moment is emitted to it, and `onMessage` hands each one to `client.handleLine` straight away (line 238). `l.sessionId` is assigned only after `initialize` answers:
- **F-013** (review-orchestrator) `src/cli.test.ts:332` — src/cli.test.ts 'flow 303 AC5 (amended)… flat --help block is the pre-flow fixture plus exactly those lines' fails at head and passes at base: T9/T12 rewrote the assistant telegram usage line and the assistant summary row and added config set/config show/rights lines (src/cli-registry.ts:456-460,573) that NEW_LINES at src/cli.test.ts:288-295 pins to the flow-540 text.
- **F-014** (review-degradation) `src/cli-registry.ts:456` — The branch rewrote the `keryx assistant telegram` usage line and its description, added three usage lines (config set, config show, rights show|set) and changed the `assistant` Commands: summary row. src/cli.test.ts pins the flat --help block against the pre-flow-303 fixture plus an exact NEW_LINES list, and that list still names the base text (src/cli.test.ts:293-295). src/cli.test.ts is not in t
- **F-015** (review-highload) `src/assistant/config-write.ts` — This change makes deadlineSeconds a live write verb: `keryx assistant config set deadlineSeconds`, and Desktop's ModelTimingSection calls it through assistant_settings configSet. The two sides of one row then judge its deadline from different values. The daemon reads `config.config.deadlineSeconds` once, in runAssistant (src/assistant/process.ts:192, passed at :221 to startTelegramPoller/createCal
- **F-016** (review-highload) `src/assistant/process.ts` — The new relay probe decides "can a relayed request reach the operator now" from files: the pid file is alive, and config.json plus bot-token are configured. The daemon fixes its Telegram runtime once, at start (process.ts:209-236). loadAssistantBot runs once, and if the chat, allowlist or token is missing then, `telegram` stays undefined for the life of the process: no escalatePending, no sweep. L
- **F-017** (review-logic) `.metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/acceptance-criteria.md:32` [held: awaiting operator] — A frozen acceptance criterion was confirmed against behaviour that differs from its wording; an operator following AC15 literally does not get the chat id from status --json.
- **F-018** (review-logic) `apps/desktop/src-tauri/src/assistant_chat.rs` — assistant_take_delivery hands the view a copy of the oldest delivery without claiming it; on the 45 s timeout (or view close) the host drops it unconditionally and answers 'timeout/closed: ... nothing was sent'. The view (useAssistantDeliveries) reports only after deliverToSession, which for newSession awaits a full session/new; a timeout between take and report means the text is submitted while k
- **F-019** (review-logic) `apps/desktop/src-tauri/src/projects.rs` — switch_project_view finds an existing view with label_of(cwd, webview.label()), which excludes the calling view. When the owner view already shows the target project, no view matches and add_view creates a second view of the same folder (second keryx) in the owner's window, hides the owner, and the delivery goes to the new view's session.
- **F-020** (review-logic) `apps/desktop/src-tauri/src/assistant_chat.rs` — keryx withdraws send_to_project with $/cancel_request when the turn is stopped or its 60 s wait ends (src/acp/server.ts sendToProjectFor). The Desktop chat client only drops dialogs on $/cancel_request; answerSendToProject keeps waiting and the host has no command to withdraw a queued delivery, so the text is still submitted once the project's session is ready.
- **F-021** (review-logic) `apps/desktop/src/assistant/sendToProject.ts` — deliverToSession reports a delivery as taken (`{ sessionId }`, which the host turns into `{opened: true, sessionId}`) as soon as the project's `sendPrompt` returns true. That `true` means only that the prompt request was sent. `useAcpSession.sendPrompt` lets a prompt through on `reg.held` and `reg.hasTurn` alone (useAcpSession.ts:528). It does not check `reg.commands` (a /compact or /rewind in fli
- **F-022** (review-security-code) `src/acp/shell-roster.ts` [held: awaiting operator] — The assistant profile receives the full keryx shell roster plus its three tools. shell_exec (cwd only, no path confinement), shell_job_*, external spawn_subagent runs and MCP use_tool reach any directory, so the chat can edit any project's files directly. R21 says 'The agent never edits a project's files itself' and spec §6.1 says it 'edits no project's files. It acts in a project only through pro

## Minor

- **F-023** (review-highload) `apps/desktop/src-tauri/src/assistant_chat.rs` — Every agent line is deserialised while the chat mutex is held. `agent_line` takes `inner` and calls `note_agent_line`. The `contains("\"method\"")` precheck is meant to skip notifications, but every `session/update` notification has a top-level `method`, so it skips almost nothing. Each streamed line is scanned twice and parsed into `Envelope` under the lock, and lines can be up to 16 MiB. `assist
- **F-024** (review-ui-ux) `apps/desktop/src/App.tsx` — A text the assistant sends to a project is submitted through the project session's ordinary sendPrompt/queuePrompt, so it appears in that project's transcript as a plain user message, indistinguishable from one the operator typed; the session's title is taken from it too.
- **F-025** (review-highload) `apps/desktop/src-tauri/src/assistant_chat.rs` — A delivery the view has already taken is still timed out as if nobody took it. `take_delivery` leaves the delivery at the head and does not mark it claimed. The 45 s timer starts at queue time and also covers opening the project and starting its keryx. The view takes the text once its session is ready. If it then awaits `newSession()` (deliverToSession, `newSession: true`) or is slow to report, th
- **F-026** (review-highload) `apps/desktop/src-tauri/src/assistant_chat.rs` — Two orders disagree when two views start the chat at once. Ownership follows which blocking worker reaches `attach` last. Which start may launch follows `begin_start` epochs, numbered when each command was invoked. `start_or_attach` treats a lower epoch as superseded: `stop_older` refuses it with START_SUPERSEDED, even though for the shared channel the newer start is the same process. The bad inte
- **F-027** (review-highload) `src/acp/assistant-tools.ts` [held: awaiting operator] — `prepareSend` resolves one project by calling `listProjects`, which runs a synchronous `statSync(<path>/.metaproject)` (project-registry.ts isInitializedProject) for every registered project. It does this on the ACP connection's single event loop, twice per send (`refuseBeforeApproval` and again in `invoke`). `projects_list` does the same once per call. Only the matched entry's state is used.
- **F-028** (review-ui-ux) `apps/desktop/src/assistant/settings/RightsEditor.tsx` — The add-project input has no visible label; its placeholder is the only visible description and disappears as soon as the operator types. Every other field on the tab uses SettingsField with a visible label and hint.
- **F-029** (review-ui-ux) `apps/desktop/src/assistant/settings/RightsEditor.tsx` — The select's visible label is the row title 'Projects' (an unassociated div), its accessible name is 'Rights scope'. The visible text is not part of the name.
- **F-030** (review-logic) `src/assistant/rights-write.ts:96` — The module's contract (line 13) says '`revision` is one above the file it replaces; any `revision` in the input is replaced'. But `replaceRightsFile` first validates the operator's raw document with `parseRights`. Since this change, `parseRights` refuses a `revision` that is not a whole number from 1 to MAX_SAFE_INTEGER (rights.ts `positiveInt(raw.revision, "revision", ...)`). An input whose `revi
- **F-031** (review-logic) `src/commands/assistant.ts:470` — runRightsSet prints 'Nothing was written.' for every failure from replaceRightsFile. But rights-write.ts:77-81 returns `reason: "write-failed"` AFTER `writeReadOnlyFileAtomic` has already renamed the new document over rights.json, in two cases: the loader refuses the file it reads back ('<file> was written but the assistant's loader refuses it: ...'), and the file reads back at another revision ('
- **F-032** (review-logic) `docs/requirements/roadmap.md` — The roadmap table row and its 0.29.47 changelog line say A3 is planned and 'Nothing of A3 is built yet', while README, PRD, specification and implementation plan in the same diff say A3 is implemented in flow 541 (R17, R18, R20-R26 'implemented (flow 541)'), and the code is on the branch.
- **F-033** (review-logic) `src/acp/assistant-tools.ts:100` — `projects_list` returns `name: sanitizeForDisplay(entry.displayName)` and `path: sanitizeForDisplay(entry.path)` (line 169), and `sessions_list` returns a sanitized `project` (line 194). `resolveProject` matches only the raw `entry.path` and `entry.displayName`. A registered path or name that holds a control character is therefore shown to the model in a form `project_session_send` cannot match.
- **F-034** (review-highload) `src/acp/assistant-tools.ts` — keryx's wait for `_keryx/assistant/send_to_project` is not derived from the counterpart's bound, and a late answer to a withdrawn send is thrown away. Desktop's `assistant_send_to_project` first awaits `show_project_for_assistant` (`project_transition`, then `restore_to_catalog`), which has no time limit. Only after that does it wait `DELIVERY_TIMEOUT` (45 s). The Rust comment says 45 s is "below 
- **F-035** (review-ui-ux) `apps/desktop/src/assistant/settings/AssistantSettings.tsx` [held: awaiting operator] — The Assistant tab carries four primary buttons in one panel: Start, Save Telegram, Save model and timing, Save rights. DESIGN.md 'How many primaries. One per dialog or panel: the action the surface exists for. Everything beside it is default or ghost.' Other Settings tabs keep one (RoutingSettings, VoiceIntegration, the Desktop Save: one `variant="primary"` each).
- **F-036** (review-security-code) `apps/desktop/src-tauri/src/assistant.rs` — SettingsAction (TelegramSetToken { token }) and CliCall (stdin, secret; assistant.rs:85) derive Debug, which prints the Telegram bot token in clear. The type's own comment promises the token is never in a log or an error.
- **F-037** (review-ui-ux) `apps/desktop/src/shell/SettingsView.tsx` — The Settings tab for the assistant uses the generic `sparkle` glyph, while this change gives every other Assistant entry the Keryx mark (rail item per AC9, palette, welcome footer, the view title). `sparkles` is one of the usual five default icons (ui-anti-slop Components & surfaces, T2).
- **F-038** (review-ui-ux) `apps/desktop/src/assistant/settings/TelegramSection.tsx` — The section shows the loading row whenever `status` is null. When `api.status()` rejects, AssistantSettings keeps `status` null and sets `statusError`, so the Telegram section spins with aria-busy indefinitely; only the Process section above carries the error and Retry.
- **F-039** (review-ui-ux) `apps/desktop/src/assistant/AssistantStatus.tsx` — The side section moved beside the chat keeps the old labels: heading 'Assistant', row 'Process', value 'Stopped' and a 'stopped' badge. Beside a chat that is answering, this reads as the chat's own state, but it is the background `keryx assistant` daemon (Telegram/inbox), a different process. The old view's explanatory line was removed and nothing replaces it; the component comment says process co
- **F-040** (review-layout) `apps/desktop/src/assistant/AssistantStatus.tsx` — The status column reuses `.settings-row` (flex, flex-wrap: wrap, gap 16px) with `.settings-row-text { flex: 1 1 220px }`. The `.assistant-layout` column is 320px wide. Subtract the 1px inline-start border and the body's 12px padding on each side: each row's border box is 295px. Subtract the row's 16px padding on each side and its 1px border on each side: the content box is 261px. The text item's 2
- **F-041** (review-logic) `src/acp/server.ts:488` — `storeCwd` routes `session/list`, `_keryx/session_flags` and `_keryx/session_trash` (through `organiseTarget`) to the assistant workspace path, but it never creates the workspace or its `.keryx-root` pin. Only `registry.create`/`registry.load` do that, through `pinnedRoot()` -> `ensureAssistantWorkspace`. `listSessions` and `trashSession` run `resolveProjectRoot(workspace)` (session/store.ts:919, 
- **F-042** (review-logic) `src/assistant/callbacks.ts:408` — `SweepReport` gains `settledInChat`, and `sweep()` fills it on every tick. Its only production caller is src/assistant/process.ts:263 (`const swept = await telegram.started.handler.sweep();`). That caller copies `swept.expired` into `tick.telegram` (lines 267 and 272) and never reads `swept.settledInChat`. The field is read only by chat-relay.test.ts.
- **F-043** (review-security-code) `src/acp/assistant-workspace.ts` — ensureAssistantWorkspace creates the parent ~/.keryx with the umask-dependent default mode. On EEXIST it accepts any directory statSync reports, which means it follows a symlink, checks no owner and does not tighten the mode. Its own doc says: 'An existing directory is kept as it is.' This is the class config-dir.ts ensureKeryxSubdir documents and fixes (mkdirSync's mode applies only at creation).
- **F-044** (review-logic) `src/acp/server.ts:483` — `ensureAssistantWorkspace` returns `dir` exactly as it was given, and `AcpSessionRegistry.create` stores that as `state.resolvedRoot`. `assistantWorkspaceDir()` joins `KERYX_HOME` without resolving it. If `KERYX_HOME` is relative, for example a literal `~/kx` set by a launcher that does not expand it, `resolvedRoot` is relative. `loadHeldSession` compares `resolveProjectRoot(storeCwd(cwd))` agains
- **F-045** (review-security-code) `src/session/paths.ts` — The .keryx-root pin is honoured only by session/paths.ts resolveProjectRoot. src/lib/contained-path.ts resolveProjectRoot (`if (existsSync(path.join(current, ".metaproject")) || existsSync(path.join(current, ".git"))) {`) ignores it. When ~ is a git work tree, the exact trigger the pin exists for, every contained-path consumer resolves the assistant session (cwd ~/.keryx/assistant) to ~, not to th
- **F-046** (review-layout) `apps/desktop/src/assistant/settings/SettingsField.tsx` — SettingsField puts the hint and the error after the `<label className="field">`, inside a classless `<div>`. In the sibling pattern (ProvidersDialog.tsx:486-495) they sit inside the label, so `.field`'s grid (`gap: 6px`) stacks them 6px under the control. Here they fall out of that grid, which has two effects. (1) Spacing: the hint starts after the label's `margin: 0 0 var(--sp-3)` (12px), and the
- **F-047** (review-logic) `src/lib/config-dir.ts:496` — writeReadOnlyFileAtomic copies writeOwnerOnlyFileAtomic's `if (process.platform !== "win32")` guard around its chmod. Its doc comment promises a file that carries 'NO write bit (mode 0444)', but on win32 the file is written with no read-only attribute. Node then reports such a file as mode 0o666. `loadRights` refuses any file with `(mode & 0o222) !== 0` (rights.ts:154), with reason `writable`. So 
- **F-048** (review-architecture) `.metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/journal.md` — The journal leaves open a cross-boundary copy of a core domain constant. apps/desktop/src/assistant/settings/rightsDraft.ts:22 and :37 redefine REQUEST_CLASSES and FLOOR_CLASSES from src/assistant/types.ts:10 and :27. The CLI's `rights show --json` view (src/commands/assistant.ts:399, :445) already exports `floorClasses`, which Desktop prefers, but it does not export the request-class list. Deskto
- **F-049** (review-architecture) `apps/desktop/src-tauri/src/bridge.rs:604` — Inverted dependency and a new module cycle. bridge.rs is the shared host that spawns and routes every keryx process. Before this change, spawn_bridge knew only a webview label. It now names a feature module. The Route::Assistant arms call crate::assistant_chat::agent_line, agent_error and agent_exited (bridge.rs:604, :612, :619). bridge.rs also carries the assistant feature's launch spec: ASSISTAN
- **F-050** (review-architecture) `apps/desktop/dev/bridge.ts:711` — This change copies into dev/bridge.ts the Rust host's input contract for the assistant: check_send in assistant_chat.rs, and settings_call/word/user_list/redact in assistant.rs. The copy has no test or shared fixture tying it to the Rust side, and it has already drifted. Surfaces x checks: send_to_project text size: Rust refuses over 256 KiB (assistant_chat.rs:210 `if text.len() > MAX_SEND_TEXT_BY
- **F-051** (review-architecture) `apps/desktop/src/assistant/settings/rightsDraft.ts:22` — The assistant's keryx <-> Desktop contract is re-declared by hand on the Desktop side instead of being imported from one shared contract module. Desktop already imports its other ACP extension contracts from root src: useAcpSession.ts:4 imports SIDE_QUESTION_METHOD from src/acp/side-question-contract, App.tsx:5 imports SESSION_REVIEWS_METHOD from src/acp/session-reviews-contract, and issues/metapr
- **F-052** (review-architecture) `src/acp/server.ts:487` — The assistant profile's rule that every session is bound to the workspace whatever `cwd` the client sends is not applied at one boundary. It is threaded into individual handlers: AcpSessionRegistry.rootFor (session.ts:128-129, via pinnedRoot from server.ts:483), and storeCwd (server.ts:487-488) at session/list (3717), the organise requests (3750) and loadHeldSession (4111). The profile inherits ev
- **F-053** (review-architecture) `src/assistant/process.ts:328` — Dependency direction / module boundary: the relay probe is placed in the assistant daemon's lifecycle module, and the session-side seam src/acp/assistant-leg.ts:44 now imports it (`import { assistantRelayAvailable } from "../assistant/process";`). At base (2fb767a16) assistant-leg imported only answer-provider, broker, classifier, escalation, journal and types; process.ts is the runner (child_proc
- **F-054** (review-architecture) `src/assistant/display.ts:95` — Layering: buildStatusView is the view mapper over the assistantStatus snapshot (process.ts), but the new field bypasses that snapshot and calls the secret loader directly from the view module. telegram-config.ts:149 telegramStatus already calls loadAssistantBotToken (line 154) inside the status model; the presence fact belongs there, not in the display builder. The display module now imports a fun
- **F-055** (review-architecture) `src/assistant/config-write.ts:8` — Module boundary stated but not held: the header declares config-write an operator-only writer that the assistant process never uses, yet src/assistant/telegram-config.ts:25 now imports editAssistantConfigFile, and telegram-config is imported by process.ts:36, callbacks.ts:63 and display.ts:12, so the writer is in the daemon's import graph. The telegram block's writers are also split: setAssistantT
- **F-056** (review-architecture) `src/session/paths.ts:33` — Module boundary / parallel resolver: the repository has two project-root resolvers, src/session/paths.ts:28 resolveProjectRoot (git toplevel walk) and src/lib/contained-path.ts:39 resolveProjectRoot (nearest .metaproject or .git). The diff teaches the pin file (.keryx-root) to the session one only. src/acp/assistant-workspace.ts:5-7 states the pin makes 'the session store, the lease, hooks and eve
- **F-057** (review-architecture) `src/commands/assistant.ts:305` — Cross-module coupling through message text: the CLI verb layer derives the config show outcome (and the exit code 1 vs 2 that Desktop's Settings tab reads) by prefix-matching the prose of src/assistant/config.ts, whose LoadConfigResult is `{ ok: false; reason: string }` with no discriminant. The sibling loader in the same change, src/assistant/rights.ts:132-134 LoadRightsResult, carries a typed `r
- **F-058** (review-degradation) `apps/desktop/dev/bridge.ts` — The dev bridge's answer to send_to_project is described as mirroring src-tauri/src/assistant_chat.rs (AC12: each new command has its dev/bridge.ts mirror), but it has no text size cap. The native check_send refuses a text over MAX_SEND_TEXT_BYTES (256 KiB) with `invalid: the text is larger than 256 KiB`; the bridge queues and delivers it.
- **F-059** (review-degradation) `apps/desktop/dev/bridge.ts` — assistantWorkspace() re-derives keryx's assistant workspace rule (KERYX_HOME else home, then .keryx/assistant) by hand, a second copy of src/lib/keryx-home.ts assistantWorkspaceDir, although the bridge already imports from ../../../src (src/lib/safe-exec, src/commands/review-desk-publish, src/integrations/metaproject-explorer-contract).
- **F-060** (review-degradation) `apps/desktop/src/assistant/useAssistantChat.ts:81` — Four session-client rules that had one copy on base (useAcpSession.ts) now have two, copied verbatim rather than shared: isBusyRefusal (useAssistantChat.ts:81 = useAcpSession.ts:103), the stopReason-to-notice mapping and its texts (useAssistantChat.ts:387-390 = useAcpSession.ts:494-497), the `--profile` usage-error test (assistantChatModel.ts:53 = useAcpSession.ts:950-951) and the clientInfo liter
- **F-061** (review-degradation) `apps/desktop/src/assistant/assistantChatModel.ts:40` — Desktop restates three keryx contracts by hand with nothing that fails when they drift: SHELL_BEHAVIOUR_PROFILES (assistantChatModel.ts:40) claims to be `acp/profile.ts isShellBehaviourProfile`, but that predicate is `profile !== "editor"` (src/acp/profile.ts:40-42), an open set, while Desktop's is a closed set; REQUEST_CLASSES and FLOOR_CLASSES (settings/rightsDraft.ts:22, :37) mirror src/assista
- **F-062** (review-degradation) `src/acp/server.ts:983` — In askClientFor, the ask path tells the assistant leg the desktop 'answered' for every JSON-RPC result, including a declined question. Desktop's decline of a question card answers `{ outcome: "cancelled" }` as a result (apps/desktop/src/session/Approvals.tsx:457), which keryx itself reads as a decline (askUserAnswerFromResult, src/acp/ask-user.ts:66-71 returns ASK_USER_CANCEL). The option's own co
- **F-063** (review-degradation) `src/assistant/rights.ts:85` — The new writer always adds `revision` (rights-write.ts withRevision), but the base loader's closed key list refuses it. Base src/assistant/rights.ts:80 is `!["version", "default", "classes", "projects", "breaker", "deadlineSeconds"].includes(key)`, which returns `rights.json: unknown key "revision"`. Any keryx build older than this change therefore cannot read a rights file the new `keryx assistan
- **F-064** (review-degradation) `src/commands/acp.ts:561` [held: awaiting operator] — The assistant profile inherits rememberModel. The Desktop assistant chat's model picker (AssistantChat.tsx:119 -> useAssistantChat.ts:492 session/set_config_option -> server.ts:1980 options.rememberModel -> acp.ts:561 -> rememberAcpModel acp.ts:451 updateShellConfig) writes keryx shell's saved provider/model. Keryx shell and the Desktop shell-profile process start new sessions on that model (acp.t
- **F-065** (review-highload) `src/assistant/config-write.ts` — Both new interactive locks pass `timeoutMs: 5_000` and keep the default `staleMs` of LOCK_STALE_MS = 10_000 (file-lock.ts). The file-lock header records this exact pairing as a fixed defect: "with the shorter value a caller gave up before a genuinely crashed holder's lock became breakable, so every write failed for a window instead of waiting it out". The same pair appears in src/assistant/rights-
- **F-066** (review-logic) `.metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/journal.md:303` [held: awaiting operator] — Possible stale reply delivered to a new chat owner.
- **F-067** (review-logic) `apps/desktop/src-tauri/src/assistant_chat.rs` — attach sets the new owner before start_or_attach and the snapshot; a request line arriving in between is emitted to the new owner (listener already installed, answered at once) and also returned in pendingRequests, which the client replays at useAssistantChat.ts:308. AcpClient.handleLine does not dedupe request ids.
- **F-068** (review-logic) `apps/desktop/src-tauri/src/projects.rs` — The switch hides the owner view and then activate_project runs close_over_cap(MAX_BACKGROUND=6), which evicts idle hidden views with no work; the owner's activity does not count the assistant chat's turn (and a welcome-screen owner is always idle).
- **F-069** (review-logic) `apps/desktop/src-tauri/src/assistant_chat.rs` — Ownership moves before start_or_attach. With no process running, an older start whose blocking work attaches last takes ownership (detaching the newer view) and is then refused START_SUPERSEDED, while the newer start launches the process.
- **F-070** (review-logic) `apps/desktop/src/session/useAcpSession.ts` — `queuePrompt` adds the delivery to the session's queue even when that queue is paused (`queuePaused`, set by Stop with messages queued). deliverToSession then answers `queued: true`, and its own doc says the text 'goes out once that turn ends'. A paused queue does not drain: `pendingQueueSend` returns null while `conv.queuePaused` (reducer.ts:712).
- **F-071** (review-logic) `apps/desktop/src/assistant/sendToProject.ts` — deliveryReadiness treats every `fatal` as 'the project's keryx session could not start'. useAcpSession also sets `fatal = { kind: "leased" }` when the operator opens a session that another window or process holds (useAcpSession.ts:748), while the window's keryx and its shown session keep working. While that FatalDialog is up, useAssistantDeliveries takes every delivery for the window and answers i
- **F-072** (review-logic) `apps/desktop/src/assistant/useAssistantChat.ts` — The change does nothing. `restart` dispatches this warning when `host.stop()` fails ('said, not hidden'), then immediately `await connect()`. connect's first state change after drop is `dispatch({ t: "clearBanners" })` (useAssistantChat.ts:202), which removes the banner in the same tick, before it is ever drawn.
- **F-073** (review-logic) `apps/desktop/src/assistant/settings/RightsEditor.tsx` — `dirty` compares serialized drafts, so key order counts. `withLevel` removes a class and re-adds it at the end (rightsDraft.ts:82-83). Changing a row and then setting it back to its saved level leaves the draft different from `saved` by key order only. 'Add project' also leaves `projects[path] = {}`, which `rightsDocument` drops on write. In both cases Save is enabled with no real change. No row s
- **F-074** (review-logic) `apps/desktop/src/assistant/settings/RightsEditor.tsx` — When rights.json is unusable, `read()` sets both `saved` and `draft` to `draftOf(null)` (suggest-only, no classes). The banner says 'Saving here replaces it', but Save is disabled until the draft differs. Changing Default and changing it back is not dirty again either (same key, same order). So the defaults document the banner offers cannot be saved: the operator has to set at least one class expl
- **F-075** (review-logic) `apps/desktop/src/assistant/AssistantChat.dom.test.tsx` — The test 'a turn another view started keeps running: ... loads the whole chat when it ends' cannot fail if the reload after the turn never happens. The fake pushes every `session/load` into `loads` before it refuses a busy one, so with `busyRetryMs: 5` the refused retries alone reach `>= 2` before `finishTurn`. `done()` streams the final `agent_message_chunk` 'You said: long job' live to the curre
- **F-076** (review-logic) `apps/desktop/src/assistant/AssistantChat.dom.test.tsx` — This assertion cannot fail for the regression it names. The old view's client could only answer 'cancelled' after `onDetached`, which the fake fires synchronously in `start` once `owner` has already moved to project-2. The fake's `receive` throws for any label that is not the owner before it records anything (`if (label !== this.owner) throw ...`), so a 'cancelled' from project-1 never reaches `fa
- **F-077** (review-logic) `apps/desktop/src/assistant/assistantChatModel.test.ts` — The test pins `servesAssistantChat` to accept `profile: "shell"` as a keryx that serves the assistant chat. No keryx started with `--profile assistant` reports `shell`. `keryxAcpProfileMeta` reports the profile it was given (`assistant`), and a keryx older than flow 541 refuses the flag with a usage error, which AC16 maps to tooOld. If some keryx did answer `shell`, the profile would be a plain sh
- **F-078** (review-performance) `apps/desktop/src-tauri/src/assistant_chat.rs` — The precheck skips only lines without a top-level "method", i.e. responses; every ACP notification (session/update, the bulk of the stream) passes it and is fully scanned by serde_json. agent_line runs this while holding chat.inner, which the sync (main-thread) assistant_acp_send also locks.
- **F-079** (review-performance) `apps/desktop/src/assistant/useAssistantChat.ts` [held: awaiting operator] — The chat's session id is persisted in localStorage (CHAT_SESSION_KEY) and session/load-ed by every view and every later launch; a new session starts only when keryx no longer knows the stored one. No user action starts a new assistant conversation (none in AssistantChat, the plan or the requirements package), so the transcript replayed on every attach grows without bound for the life of the instal
- **F-080** (review-performance) `src/assistant/callbacks.ts` — Every 1 s tick now also readdirSync's the whole (never-pruned) inbox and sorts it (escalation.ts:268-275; the sort is unused), and re-reads request + resolution for each pending assistant-chat row that recoverPending already read in the same tick. After a restart the first sweep reads three files per escalation ever posted.
- **F-081** (review-security-code) `.metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/journal.md` — Screenshots that the journal itself says contain the operator's real session titles and home paths sit in the flow directory untracked and not ignored (git check-ignore exits 1; git status shows ?? .../screenshots/). Keeping them out of the public repository depends on every later committer remembering the journal line.
- **F-082** (review-security-code) `src/acp/assistant-tools.ts` — sessions_list results are not flagged untrusted, but session names come from bus-presence and remote-registry records and from titles that can be model-written (server.ts:2717 titleFromPrompt(`${run.label}: ${run.task}`)) or set by an earlier project_session_send. The header's 'operator's own data' holds for projects_list, not for sessions_list.
- **F-083** (review-testing-practices) `apps/desktop/src/assistant/useAssistantDeliveries.ts` — The delivery hook and the production queuePrompt have no test. sendToProject.test.ts builds its own projectWindow surface with its own sendPrompt/queuePrompt/drain (queuePrompt gated on conv.held), and every App fixture stubs assistant_take_delivery to null. Production queuePrompt (useAcpSession.ts) gates on reg.held.has, !text.trim() and convs[sessionId]. The failed-readiness report, the one-at-a
- **F-084** (review-testing-practices) `apps/desktop/src/assistant/AssistantChat.dom.test.tsx` — Absence checks wait a fixed real 20 ms (settle, used after Stop, after losing the chat and after Use here; also inline before the hidden-card assertion) and 80 ms (pause(80) in the new AssistantStatus hidden-view test). tdd-workflow Rule 6 forbids a fixed delay and its table defaults to major.
- **F-085** (review-testing-practices) `src/acp/server.ts:1156` — A request left pending at Desktop on cancel or timeout would not be caught.
- **F-086** (review-testing-practices) `src/acp/assistant-tools.ts:236` — Turn cancel could stop reaching the pending request unnoticed.
- **F-087** (review-testing-practices) `src/acp/assistant-tools.ts:231` — The post-approval re-lookup is unprotected.
- **F-088** (review-testing-practices) `src/acp/assistant-tools.ts:194` — Control characters in a session name could reach the model with the tests green.
- **F-089** (review-testing-practices) `src/acp/assistant-tools.test.ts:187` — Changes to partial-source reporting go unnoticed.
- **F-090** (review-testing-practices) `src/acp/session.ts:178` — Reloading a stored assistant session after a restart could fail with the tests green.
- **F-091** (review-testing-practices) `src/acp/assistant-profile.test.ts:163` — Low.
- **F-092** (review-testing-practices) `src/assistant/callbacks.ts:203` — The next edit to these two lines is unprotected. The failure they guard is a Telegram message left with live Allow/Deny buttons after the chat answered, which AC6 ('the message then shows the answered state') promises against.
- **F-093** (review-testing-practices) `src/assistant/callbacks.ts:198` — Removing either guard would double-edit the message of an operator-answered or expired chat row, or edit ordinary session rows the design leaves to the press path; as far as reading shows, the suite would stay green. Mutants M1 and M3 are listed so the orchestrator can confirm.
- **F-094** (review-testing-practices) `src/assistant/rights.ts:91` — A hand-edited rights file with a bad revision could load and `rights show` print it while the header says the loader refuses it; the next edit to positiveInt or its call is unprotected.
- **F-095** (review-testing-practices) `src/assistant/rights-write.ts:55` — These branches keep the revision from going backwards or silently resetting; each is unprotected against the next edit.
- **F-096** (review-testing-practices) `src/commands/acp.ts:475` — An assistant chat server would silently stop uploading its recorded turns, and the suite would not notice. The next edit of this gate is unprotected.
- **F-097** (review-testing-practices) `src/commands/acp.ts:567` — If the assistant profile loses routingProviders, review tier planning inside the assistant chat would degrade with no failing test.

## Info
77 info findings, listed in the keryx:findings block.

## Added after review-frontend (operator asked to run it over the whole branch; keryx's required set had left it out)

- F-175 (major): Model and timing can write back values it never re-read. Its draft is filled once from `config` (ModelTimingSection.tsx:47 `if (config && !initialized) {`), but `saved` follows the shared `config` prop. Any other section's save, or the banner's Retry, calls th
- F-176 (minor): `restart` awaits `host.stop()` and then always calls `connect()`, without checking that the view is still mounted. The unmount cleanup (lines 323-337) bumps `l.gen`, unlistens and closes the client. But `connect` starts a new generation of its own. So if the v
- F-177 (minor): The rights editor's conflict path reloads the draft (`await read()`, line 104) but does not touch `scope`. The successful-save path resets a scope the file no longer has (line 122); this path does not. When the scope names a project that only the draft held (a
- F-178 (minor): The rights editor can save a document it can never read back. `rights set` takes up to 256 KiB on both hosts: src-tauri/src/assistant.rs:98 `const MAX_RIGHTS: usize = 256 * 1024;` and dev/bridge.ts:936 `if (rights.length > 256 * 1024)`. Every `rights show --js
- F-179 (info): The `config show` and `rights show` views are external JSON, and they are cast to their types instead of being narrowed. This breaks the ts-js-node rule 'an untyped external payload (parsed JSON) is unknown … narrow it with a type guard'. Neither `schemaVersio
- Merged: W2-F1 into F-175, W3-F1 into F-176. Waves 1, 4 and 5: no findings.

## Review parity

- **Not verified:** Owner decision for F-001: should a model switch in the assistant chat persist as the default for project sessions? (review-degradation-w5:fu1, open)
- **Not verified:** conduct.txt in the package is not the agent-conduct Dispatch form; regenerate it. (review-degradation-w5:fu2, open)
- **Not verified:** slice-03 F-002 (delivery timer after take), view half confirmed. useAssistantDeliveries.ts runs take, then `await deliverToSession`, then `await assistantDeliveryResult`, and ignores its boolean. Taki (review-highload-w3:fu1, open)
- **Not verified:** slice-03 F-003 (owner vs start epoch), view half: `onDetached` → `drop` + `detached` and a start error → `exited` are as described there. The view adds no mitigation and nothing new to file. (review-highload-w3:fu2, open)
- **Not verified:** research-evidence/verify-tests-to-run-1.txt was not present when this reviewer looked: tests-to-run output not yet available. No tests were run (read-only). (review-highload-w4:fu1, open)
- **Not verified:** Test evidence research-evidence/verify-tests-to-run-1.txt is present and records exit 0 for the tests-to-run command (it includes src/commands/assistant.test.ts, src/lib/config-dir.*.test.ts and src/c (review-highload-w6:fu1, open)
- **Not verified:** src/commands/acp.ts:566 still gates the Telegram session preview on `profile === "shell"` (outside this slice); confirm with the slice owner that excluding the assistant profile is intended. (review-logic-w7:fu1, open)
- **Not verified:** The tick loop (process.ts) and the poller run concurrently, so `handleCallback` and `closeSettledInChat` can both edit the same chat-row message. That is the mechanism behind the already-filed 'messag (review-logic-w8:fu1, open)
- **Not verified:** conduct.txt in the package does not contain the agent-conduct Dispatch form that brief.md says it holds. Its whole content is a commit message carrying a Co-Authored-By: Claude trailer and a 'Generate (review-regression-w1:fu1, open)
- **Not verified:** Code-slice regression waves (slice-09): check whether the new `.keryx-root` stop in src/session/paths.ts resolveProjectRoot changes the root for any existing dependent in the set (store.ts, lease.ts, (review-regression-w1:fu2, open)
- **Not verified:** Code-slice regression waves (slice-09): check that the `refuseBeforeApproval` branch added to the write path in src/commands/agent.ts leaves the existing write tools unchanged for every agent.ts depen (review-regression-w1:fu3, open)
- **Not verified:** The blast-radius graph links src/tui/modal-host.ts, shell-chrome.ts, ask-user-bridge.ts, composer-choice.ts, src/harness/tool/builtin/ask-user-tool.ts, apps/desktop/src/project/GitHubSettings.tsx and (review-regression-w2:fu1, open)
- **Not verified:** research-evidence/verify-tests-to-run-1.txt was not present when reviewed; test results were not checked. (review-security-code-w4:fu1, open)
- **Not verified:** Main session: write mutant_candidates to research-evidence/mutants.json and run them with keryx review mutate against the nearest suite (cd apps/desktop && bun test src/assistant src/shell src/acp/cli (review-testing-practices-w1:fu1, open)
- **Not verified:** Mutation not run by this reviewer (exec_budget_s 0): 0 of 38 candidates reached. (review-testing-practices-w1:fu2, open)
- **Not verified:** t14-4: the approval for project_session_send is titled 'Allow keryx to run a command?' with an 'execute' chip, although the action sends text to another project. The tool's permission kind/title is se (review-ui-ux-w1:fu1, open)
- **Not verified:** UX-101's keryx-side fix lands in src/acp/assistant-tools.ts (slice-07 if it holds that file); the reviewer of that slice should not refile it. (review-ui-ux-w2:fu1, open)
- **Not verified:** RightsEditor 'Rights saved. The assistant uses them from its next request.' stays on screen after the operator edits again (notice cleared only on the next save); polish, not filed separately. (review-ui-ux-w2:fu2, open)

```json keryx:findings
[
 {
  "id": "F-001",
  "severity": "major",
  "file": "src/assistant/callbacks.ts",
  "line": 203,
  "quote": "if (!(await editClosed(record, closure.label, closure.closing))) continue;",
  "problem": "closeSettledInChat retries a failed final-state edit on every sweep, with no cap and no way to tell a permanent failure from a transient one. A relay row stays unmarked (no closedAt, not in settledChecked) and is re-edited each tick for as long as the edit keeps failing. The edit fails permanently in at least three reachable cases. (1) Press first: the operator presses a button on the Telegram message after the chat answered, but before the next sweep. handleCallback (callbacks.ts:290-291) edits the message into the same 'Answered' state but never writes closedAt. The sweep then sends byte-identical text (finalText is deterministic, escalation.ts:457-458). Telegram answers 400 'message is not modified', createHttpBotApi throws BotApiError('rejected') (bot-api-http.ts:126), and editClosed (callbacks.ts:158) turns any throw into false. (2) The operator deleted the message in Telegram ('message to edit not found'). (3) The bot was removed from the chat or the topic was deleted. On base nothing re-edited a message on its own: the only edits were one per press or one per expiry.",
  "impact": "Each stuck relay row costs one failing editMessageText HTTP request per assistant tick (DEFAULT_POLL_MS = 1 000 ms, process.ts:39; sweep at process.ts:263, sleep at :280), plus an 'edit-failed' event, for the life of the process and again after every restart (the row stays in listEscalatedIds and the inbox is never pruned). The edits are awaited in sequence inside the tick, so N stuck rows add N Telegram round trips before the next escalatePending. Posting of new requests is delayed by that much each tick. The press-first window is not small: sweep runs after escalatePending in the same tick, and escalatePending awaits model calls for ordinary rows (up to DEFAULT_PROPOSE_TIMEOUT_MS = 30 s), while presses are handled concurrently by the poller. Pressing in Telegram after answering in the chat is exactly the two-surface use the relay invites.",
  "suggested_fix": "Treat the outcomes that mean 'already in the final state or gone' as done, as the sibling src/remote/hub.ts:946-959 (editServiceMessage, isNotModified) already does. In editClosed (or a closeSettledInChat-only variant), return true for a rejected 'message is not modified' or 'message to edit not found' (use isNotModified from src/remote/format-html.ts:543 and a matching not-found test), and keep retrying only on network/server/rate-limited kinds, with a cap. Also write closedAt in handleCallback after it edits a session-closed relay row (callbacks.ts:290-291), so the sweep never repeats that edit. Add a chat-relay.test.ts case in press-then-sweep order with the fake bot failing editMessageText with 'message is not modified', and assert that settledInChat contains the id once and that a second sweep makes no edit call.",
  "evidence": "consumer-trace: process.ts:239-280 tick loop -> :263 handler.sweep() -> callbacks.ts:395-419 sweep -> closeSettledInChat (:178-214) -> :198 guard passes while record.closedAt is undefined and the reason is answered-in-chat/settled-by-session -> :203 editClosed false -> `continue` without settledChecked.add or writeEscalation -> repeated next tick. Press-first path: callbacks.ts:286-292 edits with the same closure.label/closing, and nothing in that branch writes closedAt. finalText escalation.ts:457-458 is pure, so the second edit is identical. bot-api-http.ts:126 throws BotApiError('rejected') for any non-429/5xx error status. editClosed callbacks.ts:158-170 catches all and returns false. Refute: looked for a guard that marks the row on a permanent failure or caps retries. None in callbacks.ts. process.ts has no backoff around sweep (only sleep(pollMs)). onTelegramEvent has no production sink (rg: only process.ts:179/226/261), so the only cost is the request itself. Base: git show 2fb767a16c:src/assistant/callbacks.ts has no sweep-time edit (sweep only closes expired rows), so this loop is new. The test chat-relay.test.ts AC6 'running' case sweeps before pressing, and FakeBotApi does not emulate 'not modified', so it cannot see this order. Unrun: no live Telegram call was made; the 400 text is Telegram's documented reply, and this codebase already special-cases it (types.ts:151, hub.ts:946, rendering.ts:270).",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "performance",
  "evidence_kind": "consumer-trace",
  "class_scope": {
   "sites": [
    "src/assistant/callbacks.ts:203",
    "src/assistant/callbacks.ts:291",
    "src/assistant/callbacks.ts:158"
   ],
   "enumeration_method": "Every call of editClosed in callbacks.ts (rg editClosed: :158 definition, :203 sweep, :226 closeExpired, :265 commitAnswer, :291 press on a closed row). :226 and :265 run once per state change (resolveRequest succeeded first) and are not retried. :203 is the only retrying caller. :291 is the only edit of a session-closed relay row that does not set closedAt."
  },
  "dedupe_key": "assistant-close-settled-edit-retry-uncapped",
  "global_id": "flow541-assistant-chat-r1#F-001"
 },
 {
  "id": "F-002",
  "severity": "major",
  "reviewer": "review-performance",
  "file": "src/assistant/callbacks.ts",
  "quote": "if (!(await editClosed(record, closure.label, closure.closing))) continue;",
  "problem": "closeSettledInChat marks a row (settledChecked, closedAt) only when editClosed succeeds and otherwise retries on the next sweep with no cap, backoff or failure classification. Permanent edit failures never clear: 400 'message is not modified' (deterministic when the operator presses between the chat's close and the next sweep, because handleCallback at callbacks.ts:290-291 edits to the same sessionClosure text but writes no closedAt) and 400 'message to edit not found' (message or topic deleted). Both are modelled by the in-repo FakeBotApi (fake-bot-api.ts:713-714, :737) and mapped to BotApiError 'rejected' by bot-api-http.ts:126.",
  "impact": "The sweep runs every DEFAULT_POLL_MS = 1_000 ms (process.ts:39, :263), so each stuck row costs one outbound editMessageText to api.telegram.org plus one edit-failed event per second for the life of the process and after every restart; stuck rows accumulate. Likely effect (external Telegram rate-limit behaviour, not pinned): sustained per-second edits to the escalation chat draw 429s that then make new escalation posts fail and be recorded undelivered.",
  "suggested_fix": "Classify the edit failure: on BotApiError kind 'rejected' (not-modified, message-to-edit-not-found) treat the row as closed \u2014 add to settledChecked and write closedAt; retry only network/server/rate-limited, with an attempt cap or backoff. Also have handleCallback write closedAt after it closes a non-pending row's message, so the sweep never re-sends identical text. Add a chat-relay test for press-before-sweep asserting api.edits stops growing over repeated sweeps.",
  "evidence": "callbacks.ts:183-211 at head 170188e4: `if (!(await editClosed(...))) continue;` precedes `settledChecked.add(id)` and the closedAt write. callbacks.ts:290-291: `if (record !== undefined && record.closedAt === undefined && status.status !== \"answered\") { await editClosed(record, closure.label, closure.closing); }` \u2014 no closedAt write after. fake-bot-api.ts:713-714 throws 'Bad Request: message is not modified' for identical text and keyboard; :737 'message to edit not found'. bot-api-http.ts:126 throws BotApiError('rejected') for any other 4xx. process.ts:39 DEFAULT_POLL_MS = 1_000; process.ts:263 calls sweep() each tick. chat-relay.test.ts covers only press-after-sweep.",
  "confidence": "high",
  "class_scope": {
   "sites": [
    "src/assistant/callbacks.ts:203",
    "src/assistant/callbacks.ts:291"
   ],
   "enumeration_method": "keryx ctx rg -n \"editClosed\\(\" src/assistant/callbacks.ts -> 4 call sites (203, 226, 265, 291). 226 (closeExpired) and 265 (commitAnswer) run once behind a successful resolveRequest and never retry; 203 is the only retrying caller; 291 is the edit that leaves the message in the state that makes 203's retry fail permanently."
  },
  "degradation_class": "performance",
  "dedupe_key": "assistant-close-settled-edit-retry-uncapped",
  "global_id": "flow541-assistant-chat-r1#F-002"
 },
 {
  "id": "F-003",
  "severity": "major",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "quote": "    const path = newProject.trim();",
  "problem": "A per-project override is keyed by whatever path is typed. Nothing checks it against the projects Desktop or keryx knows, nothing normalizes it (trailing slash, `~`, symlinked path), and keryx's loader stores the key verbatim (rights.ts:106-111) and looks it up by exact match (rights.ts:176 `rights.projects[project]?.[cls]`).",
  "impact": "Trigger: the operator adds '/Users/me/work/api/' (trailing slash) or '~/work/api', or mistypes the path, sets project-shell to never and saves. Outcome: 'Rights saved.' appears and the override is listed under that key, but requests from /Users/me/work/api get the all-projects level; nothing on screen says the override matches no project. Nielsen #5 (error prevention) and #6 (recognition over recall: the registered projects are known, the operator must recall a path).",
  "suggested_fix": "Offer the registered projects (the rail's list / `keryx projects` registry) as the choices, with free entry as a fallback that is normalized (resolve `~`, strip a trailing slash) and marked 'not a registered project' when it matches none; show each override's project name next to its path in the scope select.",
  "evidence": "RightsEditor.tsx addProject: `const path = newProject.trim(); if (!path) return; ... setScope(path)` with the input `placeholder=\"/path/to/project\"`; rightsDocument writes the key as is. src/assistant/rights.ts:106-111 copies project keys without checks; :176 exact lookup. Not rendered in the t14 screenshots (t14-8 stops above the Rights section).",
  "confidence": "medium",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-rights-free-text-project-key",
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/settings/RightsEditor.tsx:106 (addProject)"
   ],
   "enumeration_method": "keryx ctx rg for path entry in apps/desktop/src/assistant (placeholder=\"/path, newProject): the rights editor's add-project input is the only free-typed project path in the slice; the chat's send_to_project takes its project from projects_list, not from typing."
  },
  "global_id": "flow541-assistant-chat-r1#F-003"
 },
 {
  "id": "F-004",
  "severity": "major",
  "file": "src/acp/assistant-tools.ts",
  "quote": "  return { output: JSON.stringify({ sent: true, project: entry.path, newSession, ...(sessionId !== undefined ? { sessionId } : {}) }), isError: false };",
  "problem": "Desktop distinguishes a text the project session took now from one it put in its queue behind a running turn (`deliverToSession` returns `{ sessionId, queued: true }`; assistant_chat.rs forwards `queued: Some(true)` in the send_to_project answer). The keryx tool result that the model relays to the operator ignores `queued` and always reports `sent: true`. A queued text is not sent: it waits for the turn to end, stays put while the project's queue is paused (reducer `queueAdd` does not unpause, `pendingQueueSend` returns null while `queuePaused`), and is dropped without a further report if the view or session closes first (sendToProject.ts: 'The answer is final').",
  "impact": "Trigger: the operator asks the assistant to send to a project whose shown session is running a turn (common: the reason to relay is often that the project is busy), or whose queue is paused after a Stop. Outcome: the chat says the message was sent; the project shows it only as a queued row, and in the paused or closed cases it never goes out while the operator believes it did. Nielsen #1 (visibility of system status) on an approval-gated action.",
  "suggested_fix": "Carry the flag through: in sendResult return `{ sent: false, queued: true, ... }` or `{ delivered: \"queued\" }` with a sentence such as 'queued behind the running turn in <project>; it is sent when that turn ends, or is lost if the session closes first', and describe both outcomes in the tool description so the model words them differently. On the Desktop side, refuse the delivery (or unpause with a notice) when the target queue is paused, instead of queueing into a queue that will not drain.",
  "evidence": "assistant-tools.ts:140-149 reads only `opened`/`reason`/`sessionId`; `keryx ctx rg queued` over src/acp and src/assistant finds no handling of the answer's `queued`. Desktop side: sendToProject.ts deliverToSession `if (surface.queuePrompt(delivery.text, sessionId)) return { sessionId, queued: true };`; platform/assistant.ts SendToProjectAnswer `{ opened: true; sessionId?: string; queued?: true }`; assistant_chat.rs:178-179 `fn opened(session_id, queued)` sets `queued: queued.then_some(true)`. reducer.ts:711-712 pendingQueueSend returns null when `conv.queuePaused`; reducer.ts queueAdd leaves `queuePaused` as is. Counterpart pair named in the brief (assistant-tools.ts <-> Desktop's answer to send_to_project). Not rendered: t14-6 shows the idle-session path only.",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-send-queued-reported-as-sent",
  "class_scope": {
   "sites": [
    "src/acp/assistant-tools.ts:149 (sendResult: `sent: true` whatever `queued` says)",
    "apps/desktop/src/assistant/sendToProject.ts:111 (deliverToSession returns queued: true)",
    "apps/desktop/src-tauri/src/assistant_chat.rs:178-179 (answer carries queued)",
    "apps/desktop/src/session/reducer.ts queueAdd (does not unpause a paused queue)"
   ],
   "enumeration_method": "keryx ctx rg `queued` over src/acp, src/assistant and apps/desktop/src-tauri/src/assistant_chat.rs (77 matches, none in assistant-tools.ts); then every producer of the answer (sendToProject.ts deliverToSession, assistant_chat.rs SendOutcome::opened) and its one consumer (assistant-tools.ts sendResult)."
  },
  "global_id": "flow541-assistant-chat-r1#F-004"
 },
 {
  "id": "F-005",
  "severity": "major",
  "file": "apps/desktop/src-tauri/src/projects.rs",
  "quote": "        let (changed, label) = switch_project_view(app, &owner, &identity, false)?;",
  "problem": "send_to_project shows the target project from the chat owner's view 'exactly as a rail switch from that view would': a project not in front anywhere is added to (or moved into) the owner's window and activated, and `bring_to_front` hides the previous view (projects.rs bring_to_front: `view.hide()`). The owner is the view the operator is chatting in, so the assistant chat itself is hidden mid-turn. Its approval cards keep rendering inside that hidden webview: AssistantChat gates them on `visible`, which App.tsx derives from the webview's own React state (`visible={view === \"assistant\"}`), still true in the hidden webview. The rail's Assistant button carries no attention state (project rail items do, via `activity`), and the Telegram relay leg is absent when the assistant daemon is stopped or Telegram is not configured, which is the state in every t14 screenshot.",
  "impact": "Trigger: in a project window's Assistant view (or the welcome-screen assistant), the operator asks the assistant to send to a project that is not in front (e.g. 'tell B to run the tests, then tell C'). After the first approval, the window switches to B. Outcome: the assistant's reply and its next gated call's approval card are drawn in the now-hidden chat view; the turn waits on a card the operator cannot see, with no badge, toast or banner on B. The operator has to guess to go back to Assistant (and from B's rail that attaches a different view, which recovers the card only via pendingRequests). Nielsen #1 (visibility of system status) and #3 (user control: the window navigated without the operator asking for navigation).",
  "suggested_fix": "Do not take the chat's own screen away: when the owner view is showing the assistant, open the target in the background of the owner's window (activate it only if the operator asked), or in a window of its own, and keep the owner in front; or, if focusing the target is kept, bring the owner back after the delivery report. Independently, give the rail Assistant button an attention state (a count or the 'action' marker project rail items use) while the chat has a pending permission/ask or a running turn, so a hidden chat is never silent. Record the choice in the plan's state x event matrix (a 'send_to_project switches the window' column).",
  "evidence": "projects.rs show_project_for_assistant -> switch_project_view(app, &owner, ...) -> `None => add_view(app, &window, ...)` / `Some((view, false, _)) => move_view(...)` then activate_project -> bring_to_front, which hides `previous` (projects.rs:612-616 at head). AssistantChat.tsx:70 `const permission = visible && status.kind === \"ready\" ? chat.permissions[0] : undefined;` with App.tsx:1064-1065 `visible={view === \"assistant\"}` (React state of the hidden webview). AppShell.tsx:362-366 rail Assistant button has no activity/attention output, unlike project rail items (AppShell.tsx:300 ACTIVITY_LABEL). Plan state x event matrix covers 'switch project' by the operator only. Not reproduced on a native render: the t14 run is browser dev mode, where open-failed is returned instead (t14-5), so the native path is read from code.",
  "confidence": "medium",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-send-to-project-hides-chat",
  "class_scope": {
   "sites": [
    "apps/desktop/src-tauri/src/projects.rs:1024 (show_project_for_assistant -> switch_project_view in the owner's window)",
    "apps/desktop/src-tauri/src/projects.rs:612-616 (bring_to_front hides the owner view)",
    "apps/desktop/src/assistant/AssistantChat.tsx:70-74 (permission/ask cards only inside the owner webview)",
    "apps/desktop/src/App.tsx:1064-1065 (visible from React view state, not on-screen state)",
    "apps/desktop/src/shell/AppShell.tsx:362-366 (rail Assistant button: no attention state)"
   ],
   "enumeration_method": "keryx ctx rg `show_project_for_assistant` over apps/desktop/src-tauri/src: one caller (assistant_chat.rs:428, assistant_send_to_project). Then every surface that could show a pending assistant request was listed: AssistantChat dialogs (AssistantChat.tsx), the rail Assistant button (keryx ctx rg `rail-btn|activity` in AppShell.tsx: activity only on project items), the macOS session menu (reads ProjectWindows, which the assistant channel never enters per assistant_chat.rs header), and the Telegram relay leg (plan.md item 2: unavailable when the daemon is stopped or Telegram is unconfigured)."
  },
  "global_id": "flow541-assistant-chat-r1#F-005"
 },
 {
  "id": "F-006",
  "severity": "major",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "Ok(AssistantStartInfo { start: info, attached: true, pending_requests: inner.pending.snapshot() })",
  "problem": "Takeover re-executes a non-idempotent `send_to_project` that the previous owner is still running. `PendingRequests` keeps an agent request until a client *response* line passes through `assistant_acp_send`. For `send_to_project`, the old owner's response is only written after `assistant_send_to_project` finishes, which can take up to 45 s. A view that attaches in that window gets the request in `pending_requests`, and useAssistantChat.ts replays it (`for (const line of start.pendingRequests) client.handleLine(line);`). That calls `answerSendToProject`, which calls `assistant_send_to_project` again. Nothing cancels the old owner's call: its owner check passed at entry, and drop(client) only closes the JS client. So the old owner's delivery still completes; its answer is then refused with NOT_OWNER. The new owner queues a second delivery of the same text behind it. Second path to the same duplicate: `attach` sets the new owner before the snapshot is taken. A request line that arrives between the two is emitted live to the new owner, which is already listening, and is also in the snapshot, so the new owner handles it twice.",
  "impact": "Trigger: a second view opens the assistant view (\"the chat is taken over when the view opens\", journal T11 answer 1) or presses \"Use here\" while a send_to_project is in flight. That window runs from the operator approving the send until the target session takes the text: project open, keryx start, readiness, up to 45 s. Outcome: the target project's session gets the same prompt twice, as two turns or turn plus queue, and acts on it twice (for example \"run the tests\" or a write the operator approved once). keryx gets one answer, so nothing reports the duplicate. The dev bridge mirror has the same defect (`pendingRequests: [...assistantChat.pending.values()]`).",
  "suggested_fix": "Make send_to_project exactly-once per JSON-RPC id in the host, not in whichever view answers. Option A (preferred): pass the request id to `assistant_send_to_project`. Record it in `ChatInner` as in-progress and leave in-progress ids out of `pending.snapshot()`. On completion the host writes the JSON-RPC response to the process stdin itself (via `state.session(CHANNEL)` and `send_line`) and removes the pending entry, so the answer no longer depends on the current owner. Option B: keep a map from request id to the shared waiter. A second `assistant_send_to_project` for an id already in flight joins the first waiter instead of queuing a new delivery. For the attach window, take the snapshot in the same critical section as `attach`, or dedupe by request id in the client before dispatching `onRequest`. Mirror the fix in dev/bridge.ts. Add a test: attach a second owner while a delivery for request id X waits, replay pendingRequests, and assert the target view's line holds one delivery.",
  "evidence": "assistant_chat.rs: `note_agent_line` keeps `(Some(_), Some(id))` requests until `note_client_line` sees a response; the only caller of `note_client_line` is `assistant_acp_send` (owner-only). `assistant_send_to_project` checks the owner only at entry (`if app.state::<AssistantChat>().owner().as_deref() != Some(webview.label())`) and then waits on `waiter.recv_timeout(DELIVERY_TIMEOUT)`. In `assistant_acp_start`, `attach(&label)` runs before `start_or_attach` and the snapshot is taken afterwards under a second lock. useAssistantChat.ts:228-230 routes SEND_TO_PROJECT_METHOD to `answerSendToProject(params, host.sendToProject)`. Line 308 replays `start.pendingRequests` through `client.handleLine`, and `onMessage` (line 237) handles live lines from before `host.start()` resolves. `drop()` (line 144) closes the client but cannot cancel the pending Tauri invoke. `queue_delivery` has no dedupe by request id: each call gets a fresh `next_delivery`. dev/bridge.ts:613 hands over `assistantChat.pending` the same way.",
  "confidence": "high",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-send-to-project-replayed-on-ownership-handover",
  "class_scope": {
   "sites": [
    "apps/desktop/src-tauri/src/assistant_chat.rs:378",
    "apps/desktop/src-tauri/src/assistant_chat.rs:364",
    "apps/desktop/dev/bridge.ts:613",
    "apps/desktop/src/assistant/useAssistantChat.ts:308"
   ],
   "enumeration_method": "Every producer of the handed-over request set: grep for `pending_requests`/`pendingRequests` across apps/desktop (the Rust snapshot at assistant_chat.rs:378, the bridge mirror at dev/bridge.ts:613, the single consumer at useAssistantChat.ts:308). Every non-idempotent request in that set: grep for `onRequest =` in useAssistantChat.ts, where only SEND_TO_PROJECT_METHOD has a side effect outside the client; permission and ask requests only raise cards. The attach-before-snapshot ordering exists only in assistant_chat.rs:364-378. bridge.ts sets owner and snapshot synchronously in one call, so there the attach window does not apply, only the in-flight replay."
  },
  "global_id": "flow541-assistant-chat-r1#F-006"
 },
 {
  "id": "F-007",
  "severity": "major",
  "reviewer": "review-logic",
  "file": "apps/desktop/src/assistant/useAssistantChat.ts",
  "quote": "for (const line of start.pendingRequests) client.handleLine(line);",
  "problem": "A `_keryx/assistant/send_to_project` request that the old owner is still forwarding is handed to the new owner, which forwards it again. The project session then gets the same text twice. The host keeps every agent->client request in `PendingRequests` until a client response with the same id passes through `assistant_acp_send` (assistant_chat.rs `note_agent_line` / `note_client_line`). The old owner's forward (`answerSendToProject` -> `assistant_send_to_project`) waits up to 45 s for the project view's session to take the text, so for all that time the request stays pending. When another view calls `assistant_acp_start`, it gets the request in `pendingRequests`. `connect` replays that request into its new client, and `client.onRequest` sends SEND_TO_PROJECT_METHOD straight to `answerSendToProject(params, host.sendToProject)`. Nothing checks whether the request is already being handled. `queue_delivery` (assistant_chat.rs) does not deduplicate either, so a second delivery is queued for the same project view. The old owner's forward still completes: its delivery goes out, and only its reply is dropped (`AcpClient.reply` returns when `closed`). The AssistantChat.dom.test.tsx handoff test covers only a `session/request_permission` card, which the old view displays but does not act on, so it cannot see this.",
  "impact": "Silent wrong result: the project's agent runs the instruction twice. The second copy is queued behind the first turn (`deliverToSession` -> `queuePrompt`, answered `queued: true`), for example running the tests twice, or committing or pushing twice. keryx sees one successful answer, from the new owner, so neither the operator nor the assistant learns that a duplicate went out. Repro: (1) In project window P1, the assistant chat runs `project_session_send` to project /dev/beta, which is closed; the operator approves. (2) Desktop opens /dev/beta's window (project-2) and brings it forward while its keryx starts. (3) In that window the operator clicks the Assistant rail item, which mounts AssistantView -> `connect` -> `assistant_acp_start`. project-2 becomes the owner, and the start answer carries the unanswered send_to_project line. (4) project-2's client forwards it again, and a second delivery is queued for project-2's own session. (5) When the session is ready, `useAssistantDeliveries` takes the first delivery and then the second: the text is submitted twice.",
  "suggested_fix": "Never hand over a request whose answer is already in progress. Option A, in Rust: pass the JSON-RPC request id to `assistant_send_to_project`. Record it as claimed in `ChatInner` and leave claimed ids out of `pending.snapshot()`. When the forward completes, have Rust write the response line to keryx itself, so the answer is not lost if the caller is no longer the owner (and it frees the id). Option B, the smaller change: deduplicate in `queue_delivery` by the agent request id, so the second forward attaches to the first delivery's waiter instead of queuing a new one. Add a test to AssistantChat.dom.test.tsx: fake.request(send_to_project) with `sendToProject` held, mount a second view, release the hold, and assert `fake.forwarded` has length 1 and keryx got exactly one answer.",
  "evidence": "Read at head: apps/desktop/src-tauri/src/assistant_chat.rs:96-130 (a request is kept until a client response with the same id; only $/cancel_request or a response removes it), :376-378 (an attach returns `pending.snapshot()`), :236-248 (`queue_delivery`, no dedup), :421-444 (the owner is checked only on entry; it waits `DELIVERY_TIMEOUT` = 45 s). apps/desktop/src/assistant/useAssistantChat.ts:228-230 (send_to_project goes straight to `answerSendToProject`) and :308 (pending lines are replayed). apps/desktop/src/assistant/sendToProject.ts:52-53 (awaits the host forward). apps/desktop/src/acp/client.ts:143 (`if (this.closed) return;`: after `drop`, the old owner's reply is discarded, but its forward has already been made). apps/desktop/src/session/agentRequests.ts:24,33,38: the only other requests the chat answers are prepare_review (not passed here), request_permission and ask_user, which raise dialogs and act on nothing until the operator answers. Test gap: AssistantChat.dom.test.tsx 'AC9: an approval card shows in the chat ... handed to the next view' hands over only a permission request.",
  "confidence": "high",
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/useAssistantChat.ts:228",
    "apps/desktop/src/assistant/useAssistantChat.ts:308",
    "apps/desktop/src-tauri/src/assistant_chat.rs:378"
   ],
   "enumeration_method": "Listed every agent->client method the chat client answers (useAssistantChat.ts onRequest -> SEND_TO_PROJECT_METHOD, or answerAgentRequest, whose branches are agentRequests.ts:24/33/38). Only send_to_project has a side effect before an operator answer. Then listed every path that gives a pending request line to a client: the attach branch of assistant_acp_start is the only reader of pending.snapshot(), and connect line 308 is its only consumer."
  },
  "dedupe_key": "assistant-send-to-project-replayed-on-ownership-handover",
  "global_id": "flow541-assistant-chat-r1#F-007"
 },
 {
  "id": "F-008",
  "severity": "major",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "let queued = app.state::<AssistantChat>().inner.lock().unwrap().queue_delivery(&target, text, new_session.unwrap_or(false));",
  "problem": "An in-flight `_keryx/assistant/send_to_project` stays in the pending-request snapshot. When another view attaches with assistant_acp_start, it gets the request (assistant_chat.rs:378 `pending_requests: inner.pending.snapshot()`), replays it (useAssistantChat.ts:308 `client.handleLine(line)` -> onRequest -> answerSendToProject) and calls assistant_send_to_project again. The old owner's call checked ownership only at entry and keeps going. queue_delivery queues a second delivery with a new id and the same text, and nothing dedupes by the agent request id. The dev bridge does the same (bridge.ts:613 hand-over, bridge.ts:727 new delivery id).",
  "impact": "One approval of a write-risk project_session_send submits the prompt to the project session twice. The second copy starts a turn or is queued behind the first, with no second approval, so a command such as 'run the migration' runs twice. keryx sees one answer and reports one send.",
  "suggested_fix": "Pass the agent's JSON-RPC request id from client.onRequest through answerSendToProject and assistantSendToProject into assistant_send_to_project. Keep in ChatInner an in_flight map from rpc id to a shared outcome. A call whose id is already in flight waits on that outcome instead of queueing a new delivery, and the entry is removed once answered. Do the same in bridge.ts assistantSendToProject. Alternatively, let Rust answer send_to_project itself so it never depends on the owning view. Add a test: queue as project-1, attach project-2, replay the pending line, and assert one delivery.",
  "evidence": "Traced at head 170188e42: assistant_chat.rs:378 hands the snapshot to the new owner. assistant_chat.rs:422 checks the owner once, at entry. assistant_chat.rs:432 queue_delivery assigns next_delivery+1 with no request-id key. assistant_acp_send refuses a detached view, so the old owner can never answer and the request stays pending. useAssistantChat.ts:228-230 routes SEND_TO_PROJECT_METHOD to answerSendToProject with no UI step. useAssistantChat.ts:308 replays start.pendingRequests. useAssistantDeliveries.ts takes deliveries FIFO without dedupe. show_project_for_assistant switches the owner's window to the target, so the operator lands on the target project and opening its Assistant view is the natural next step while its session starts.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "assistant-send-to-project-replayed-on-ownership-handover",
  "blocking_merge": false,
  "class_scope": {
   "sites": [
    "apps/desktop/src-tauri/src/assistant_chat.rs:378",
    "apps/desktop/src-tauri/src/assistant_chat.rs:432",
    "apps/desktop/dev/bridge.ts:613",
    "apps/desktop/dev/bridge.ts:727",
    "apps/desktop/src/assistant/useAssistantChat.ts:308"
   ],
   "enumeration_method": "Ran `keryx ctx rg 'pendingRequests|pending_requests|send_to_project|assistantSendToProject'` over apps/desktop/src/assistant, src-tauri/src and dev/bridge.ts. Two hosts implement the hand-over (Rust assistant_acp_start, bridge.ts assistantChatStart), two implement queueing (Rust queue_delivery, bridge.ts assistantSendToProject), and there is one consumer that replays (useAssistantChat.ts:308). Permission and ask requests handed over the same way are not in the class: the detached view cannot answer them, so nothing runs twice."
  },
  "global_id": "flow541-assistant-chat-r1#F-008"
 },
 {
  "id": "F-009",
  "severity": "major",
  "file": "apps/desktop/src/assistant/useAssistantChat.ts",
  "quote": "for (const line of start.pendingRequests) client.handleLine(line);",
  "problem": "On attach, the new owner replays every pending agent request from the host's snapshot. That snapshot still holds a `_keryx/assistant/send_to_project` the previous owner is still executing: its host call passed the owner check at entry and keeps waiting on delivery d1, and the detached view can never send its answer. `client.onRequest` routes SEND_TO_PROJECT_METHOD straight to `answerSendToProject(params, host.sendToProject)`. There is no dialog and no request-id dedupe, so a second `assistant_send_to_project` queues delivery d2 with the same text, and `useAssistantDeliveries` takes both in FIFO order.",
  "impact": "Trigger: while an approved project_session_send waits for the target's session (up to 45 s, typically the target project's keryx start-up), the operator opens the Assistant view in another webview. That webview is often the target project itself, which show_project_for_assistant has just brought forward. AssistantView auto-attaches a visible detached view. Outcome: the project session receives the prompt twice. The second submission runs with no operator approval, and keryx reports one send.",
  "suggested_fix": "Pass the JSON-RPC request id (already the third onRequest argument) through answerSendToProject \u2192 Forward \u2192 assistantSendToProject \u2192 assistant_send_to_project. The host then keeps an in-flight map from request id to a shared outcome, so a replay joins the first wait and queues no new delivery. Alternatively, drop in-flight send_to_project lines from pendingRequests and have the host answer keryx itself when the delivery reports. Add a hook test: a fake host whose start() returns an in-flight send_to_project line must produce exactly one sendToProject call per request id. Mirror the fix in dev/bridge.ts.",
  "evidence": "Head 170188e42. useAssistantChat.ts:228 routes SEND_TO_PROJECT_METHOD to answerSendToProject with no admit or dialog step. useAssistantChat.ts:308 replays start.pendingRequests. AssistantView.tsx calls attach() when a detached view becomes visible. assistant_chat.rs:378 returns pending.snapshot() to the new owner. assistant_chat.rs:392 refuses sends from a non-owner, so the old answer never reaches keryx and the line stays pending. assistant_chat.rs:422 checks ownership once, at entry. assistant_chat.rs:432 queue_delivery mints a new delivery id with no request-id key. Every other handed-over request goes through agentRequests.ts answerAgentRequest, which raises a dialog or answers cancelled or method-not-found, so replaying it is idempotent. This is the same defect as review-security-code-w2 SEC-001.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "assistant-send-to-project-replayed-on-ownership-handover",
  "blocking_merge": false,
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/useAssistantChat.ts:308",
    "apps/desktop/src/assistant/useAssistantChat.ts:228",
    "apps/desktop/src-tauri/src/assistant_chat.rs:378",
    "apps/desktop/src-tauri/src/assistant_chat.rs:432",
    "apps/desktop/dev/bridge.ts:613"
   ],
   "enumeration_method": "keryx ctx rg 'SEND_TO_PROJECT_METHOD|handleLine|pendingRequests' over useAssistantChat.ts and dev/bridge.ts, plus a full read of assistant_chat.rs. Two producers hand pending requests to a new owner: the Rust snapshot at :378 and the dev bridge at :613. There is one consumer replay at useAssistantChat.ts:308. Of the two onRequest branches at :228, only send_to_project has a side effect before it answers. answerAgentRequest's branches (prepare_review is not wired here, request_permission and ask_user raise dialogs) are idempotent on replay."
  },
  "global_id": "flow541-assistant-chat-r1#F-009"
 },
 {
  "id": "F-010",
  "severity": "major",
  "file": "apps/desktop/src/assistant/settings/TelegramSection.tsx",
  "quote": "  const changed = (field: Field) => normal(field, draft[field]) !== \"\" && normal(field, draft[field]) !== normal(field, saved[field]);",
  "problem": "A blank field is deliberately not a change (the verbs cannot clear a value), but the screen does not say so. Once cleared, `changed()` is false, so the hint falls back to the generic help instead of 'Saved: X', and the input shows its placeholder: Topic name shows 'Default' under the help 'Blank: the default, <hostname> assistant.'; Chat id and Allowed user ids show 'Not set'; Deadline shows empty under 'Default: 120'. Save stays disabled when nothing else changed, with no reason given; when another field changed, Save runs and the cleared field keeps its blank draft after the read-back (only `done` fields are refreshed).",
  "impact": "Trigger: the operator clears the saved topic 'Ops' to return to the default, as the hint invites, and saves together with a new chat id. Outcome: the screen shows Topic name blank with 'Default' and the help 'Blank: the default'; keryx still has 'Ops' and the assistant keeps writing there. Same with a cleared chat id ('Not set' shown, still set) or deadline (help says 120, saved 600). Nielsen #1 (status), #5 (error prevention); AC11's 'keeps the previously saved values on screen' fails for this path.",
  "suggested_fix": "Treat blank as 'keep saved' visibly: when the draft is blank and a saved value exists, show the hint 'Saved: Ops. A blank field keeps it.' and put the saved value in the placeholder, or restore the saved value on blur. For the topic either add an unset path (`config set telegram.topicName` with an empty value meaning unset, validated in the CLI) or reword the help to 'Not set: the default, <hostname> assistant' so it does not promise that blanking resets it.",
  "evidence": "TelegramSection.tsx:84 `changed` excludes blank; `hint = (field, help) => (config && changed(field) ? `Saved: ...` : help)`; Topic hint text 'The forum topic the assistant writes in. Blank: the default, <hostname> assistant.'; placeholders 'Default' / 'Not set'; save() refreshes only `done` steps. ModelTimingSection.tsx `const changed = (key: AssistantConfigKey) => draft[key].trim() !== \"\" && draft[key].trim() !== saved[key];` with deadline help 'Default: 120, at most 3600.' CLI src/commands/assistant.ts:257-264 set-topic requires one positional and has no unset form. Screenshot t14-8: Topic name field blank with 'Default' placeholder and the 'Blank: the default' help (the state a cleared field would also show).",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-settings-blank-field-reads-as-unset",
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/settings/TelegramSection.tsx:84 (chat, users, topic via changed/hint)",
    "apps/desktop/src/assistant/settings/ModelTimingSection.tsx changed/hint (deadlineSeconds; the tier selects cannot be blank)"
   ],
   "enumeration_method": "Every editable field in apps/desktop/src/assistant/settings: the SettingsField children in TelegramSection.tsx (token, chat, users, topic) and ModelTimingSection.tsx (triage, judgement, deadline), plus RightsEditor selects. Token is write-only (blank means no change and the UI says 'Enter a new token to replace the saved one'); the tier selects and rights selects have no blank value except the explicit inherit option; the four text/number fields above share the defect."
  },
  "global_id": "flow541-assistant-chat-r1#F-010"
 },
 {
  "id": "F-011",
  "severity": "major",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "line": 86,
  "quote": "await api.rightsSet(rightsDocument(draft, view.outcome === \"ok\" ? view.rights : null));",
  "problem": "Settings \u2192 Assistant writes whole values built from what it read when the tab loaded, with no check that the file is still at that revision. The rights editor sends `rightsDocument(draft, base)`: the draft, plus the non-edited keys (breaker, deadlineSeconds) copied from the loaded `view.rights`, and no revision. rights-write.ts replaces the file and sets `revision` one above whatever is on disk: \"any `revision` in the input is replaced\". Its lock serialises the counter, not the content. The editor already holds `view.revision` but never sends it. Telegram has the same shape: a chat id change calls `api.setChat(chatId, users)` with `users` taken from the draft initialised at load, even when the operator did not touch that field (TelegramSection.tsx:112).",
  "impact": "Trigger: two editors of the same file. The tab exists in every project window's Settings and on the welcome screen, so Desktop alone can have two open, and `keryx assistant rights set` / `telegram set-users` from a terminal is another. Window A saves a change: for example a class set to `never` for a project, or a user id removed from the allowed list. Window B, loaded earlier, then saves any other edit. A's change is overwritten without notice: the class goes back to its old level, or the removed user is put back in `allowedUserIds` and can press approval buttons again. The breaker and deadline keys in rights.json revert the same way. B reads back its own document and reports success; A still shows its now-false view.",
  "suggested_fix": "Make the writes conditional. Send the loaded revision (rights: `view.revision`) and have `rights set` refuse when the file is not at that revision (a new `expectRevision` field or flag, checked inside the existing lock in rights-write.ts). Show the refusal as \"The rights changed since this tab loaded\" with a reload. For set-chat, re-read `config show` right before the write and send the stored `allowedUserIds` unless the operator changed that field, or add a CLI verb that sets the chat id alone. Add a test in which the fake api's stored revision moves between load and save and the save is refused.",
  "evidence": "RightsEditor.tsx:717-724 loads `view`, `saved` and `draft` once, plus after its own save. :86 writes without a revision. rightsDraft.ts:70-76 drops `revision` and keeps `base`'s other keys. src/assistant/rights-write.ts:13-15 (revision one above the file it replaces, input revision replaced) and :104 (`withFileLock` covers the read-modify-write of the counter only). keryx ctx rg for `expect|if-revision|base-revision|--revision` in src/commands/assistant.ts and rights-write.ts: no match. TelegramSection.tsx:984-994 initialises the draft once (`initialized`), and :1023/:112 sends `userIdsOf(draft.users)` with the chat id. The plan and acceptance criteria do not address concurrent editors (no match for revision, stale or concurrent).",
  "confidence": "high",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-settings-stale-whole-value-overwrite",
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/settings/RightsEditor.tsx:86",
    "apps/desktop/src/assistant/settings/rightsDraft.ts:76",
    "apps/desktop/src/assistant/settings/TelegramSection.tsx:112"
   ],
   "enumeration_method": "Every write in AssistantSettingsApi (settings/api.ts:1173-1187), checked for whether it carries values the operator did not change. configSet: one changed key, and the CLI does a locked read-modify-write per key, so not affected. setToken, setTopic, setUsers: the changed field itself, not affected. setChat: chat id plus the loaded user list, affected. rightsSet: the whole document plus the loaded base keys, affected."
  },
  "global_id": "flow541-assistant-chat-r1#F-011"
 },
 {
  "id": "F-012",
  "severity": "major",
  "file": "apps/desktop/src/assistant/useAssistantChat.ts",
  "line": 225,
  "quote": "return typeof sid === \"string\" && sid === l.sessionId ? sid : null;",
  "problem": "On a takeover, agent\u2192client requests that arrive before the chat's session id is set are answered `cancelled`. `connect` subscribes and calls `host.start()`. In the host, `attach` makes this view the owner, so every agent line from that moment is emitted to it, and `onMessage` hands each one to `client.handleLine` straight away (line 238). `l.sessionId` is assigned only after `initialize` answers: line 278 (`l.sessionId = stored`) and line 301 are the only assignments, both after the `await` at line 263. For a view that never held the chat, or that last held another session id, `l.sessionId` is null or stale in that window. So `admit` returns null, and `answerAgentRequest` answers `session/request_permission` with `{outcome: cancelled}` and `_keryx/ask_user` with `cancelled`. This view is now the owner, so `assistant_acp_send` passes the reply to keryx.",
  "impact": "Trigger: a second window opens the Assistant view, or a view presses Use here, while the chat's turn runs, and keryx raises a permission or ask_user request between the attach and the `initialize` answer. That is one round trip normally, and up to `initializeTimeoutMs` (30 s) when keryx is slow. Outcome: the request is refused as if the operator had cancelled it. No card is ever shown: the reply also removes it from the host's pending set, so the `pendingRequests` replay at line 308 cannot bring it back. The turn goes on without the approved tool, or ends on the cancelled question. This is a different failure from slice-03's attach-window duplicate (assistant-takeover-replays-inflight-send-to-project): there the line is handled twice, here it is refused once.",
  "suggested_fix": "Know the session before any request can arrive. Read `host.sessions.read()` and set `l.sessionId` to it before `host.listen`/`host.start` (a fresh session is created only when there is no stored one, so no turn can be running then). Or buffer every agent\u2192client request that arrives while `!l.initialized || !l.sessionId`, and replay the buffer after the load, before the `start.pendingRequests` loop, dropping ids already in the snapshot. Add a test: a fake host emits a `session/request_permission` for the stored session between `start()` and the `initialize` reply; assert that a card is raised and no `cancelled` reply is written.",
  "evidence": "useAssistantChat.ts:221-226 (admit compares with `l.sessionId`); :236-239 (`onMessage` handles lines as soon as the listener is up); :261 `host.start()`; :263 `await client.request(\"initialize\" \u2026)`; :278 and :301 are the only writes of `l.sessionId`. agentRequests.ts:33-41: `if (!sid) return { outcome: CANCELLED }` / `{ outcome: \"cancelled\" }`. assistant_chat.rs:364 `attach(&label)` runs before `start_or_attach`, and `agent_line` (:312-321) emits every line to the current owner. `assistant_acp_send` (:390-399) accepts the owner's reply and `note_client_line` clears the pending entry.",
  "confidence": "high",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-takeover-cancels-live-requests-before-session-known",
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/useAssistantChat.ts:225",
    "apps/desktop/src/assistant/useAssistantChat.ts:238",
    "apps/desktop/src/assistant/useAssistantChat.ts:278",
    "apps/desktop/src/assistant/useAssistantChat.ts:301"
   ],
   "enumeration_method": "keryx ctx rg \"l\\.sessionId =\" over useAssistantChat.ts finds 2 assignments (:278, :301), both after the initialize await at :263. Every request path through `admit`: client.onRequest (:228-230) routes all methods except send_to_project to answerAgentRequest, and in agentRequests.ts both the permission and the ask_user branches cancel on a null admit. The prepare_review branch is not wired here (no prepareReview passed). send_to_project bypasses admit and is covered by slice-03's attach-window finding."
  },
  "global_id": "flow541-assistant-chat-r1#F-012"
 },
 {
  "id": "F-013",
  "severity": "major",
  "reviewer": "review-orchestrator",
  "file": "src/cli.test.ts",
  "line": 332,
  "problem": "src/cli.test.ts 'flow 303 AC5 (amended)\u2026 flat --help block is the pre-flow fixture plus exactly those lines' fails at head and passes at base: T9/T12 rewrote the assistant telegram usage line and the assistant summary row and added config set/config show/rights lines (src/cli-registry.ts:456-460,573) that NEW_LINES at src/cli.test.ts:288-295 pins to the flow-540 text.",
  "evidence": "research-evidence/verify-tests-to-run-1.txt (fails at head); base run in a scratch base worktree passed",
  "suggested_fix": "Update NEW_LINES in src/cli.test.ts to the new usage text and add the three new lines.",
  "confidence": "high",
  "dedupe_key": "cli-help-pins-stale",
  "global_id": "flow541-assistant-chat-r1#F-013",
  "impact": "The branch is red on src/cli.test.ts; CI test:core fails until the pin is updated.",
  "class_scope": {
   "sites": [
    "src/cli.test.ts:288-295 (NEW_LINES)",
    "src/cli.test.ts:332"
   ],
   "enumeration_method": "keryx ctx rg over src/, apps/, docs/ and dist/ for the old assistant usage/summary strings found pins only in src/cli.test.ts (the same sweep review-degradation recorded for F-014)"
  }
 },
 {
  "id": "F-014",
  "severity": "major",
  "file": "src/cli-registry.ts",
  "line": 456,
  "quote": "keryx assistant telegram set-token|set-chat <chatId> <userId,...>|set-users <userId,...>|set-topic <name>",
  "problem": "The branch rewrote the `keryx assistant telegram` usage line and its description, added three usage lines (config set, config show, rights show|set) and changed the `assistant` Commands: summary row. src/cli.test.ts pins the flat --help block against the pre-flow-303 fixture plus an exact NEW_LINES list, and that list still names the base text (src/cli.test.ts:293-295). src/cli.test.ts is not in the diff.",
  "impact": "`bun test src/cli.test.ts` fails on head ('the flat --help block is the pre-flow fixture plus exactly those lines, nothing else', expect(...).toContain at src/cli.test.ts:332). The test:core CI job goes red on this branch, and the help contract that test exists to hold is now unguarded until the pin is updated.",
  "suggested_fix": "In src/cli.test.ts NEW_LINES (the assistant block, :287-295): replace the three base strings with the head text, i.e. `  keryx assistant telegram set-token|set-chat <chatId> <userId,...>|set-users <userId,...>|set-topic <name>\\n`, its description `Set the assistant's own bot token, its chat, allowed users and topic`, and the summary row ending `its Telegram setup, config and rights`. Add the three new lines `  keryx assistant config set <key> <value>     ...`, `  keryx assistant config show [--json]         ...` and `  keryx assistant rights show [--json]|set     ...` exactly as cli-registry.ts prints them. These lines are additions relative to the flow-303 fixture, so they belong in NEW_LINES, not REPLACED_LINES.",
  "evidence": "red-test: research-evidence/verify-tests-to-run-1.txt (keryx review verify-run on head 170188e4): '(fail) flow 303 AC5 (amended): flat usage and the four rich helps, pinned against their pre-flow output > the flat --help block is the pre-flow fixture plus exactly those lines, nothing else' at src/cli.test.ts:332, 'Expected to contain: \"  keryx assistant telegram set-token|set-chat <chatId> <userId,...>\\n\"'. The orchestrator's triage attributes this failure to the branch. base-diff: base cli-registry.ts printed `keryx assistant telegram set-token|set-chat <chatId> <userId,...>` (slice-08 hunk @@ 436,480 @@ '-' line), and head prints the line quoted above. `git diff --stat base..head -- src/cli.test.ts` is empty. Refute: rg for the old strings across src/, apps/, docs/ and dist/ found pins only in src/cli.test.ts:293,295. docs/docs/cli-reference.md is updated in the diff (+60 lines), so no other site carries this shape.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "red-test",
  "class_scope": {
   "sites": [
    "src/cli.test.ts:293",
    "src/cli.test.ts:294",
    "src/cli.test.ts:295"
   ],
   "enumeration_method": "keryx ctx rg over src/, apps/, docs/ and dist/ (hidden, no-ignore) for the base help strings 'assistant telegram set-token|set-chat' and 'assistant The operator'. The only test pin is src/cli.test.ts (3 lines). The other hits are cli-registry.ts itself, the updated docs/docs/cli-reference.md, requirement prose and the stale dist/cli.js build output."
  },
  "dedupe_key": "cli-help-pins-stale",
  "global_id": "flow541-assistant-chat-r1#F-014"
 },
 {
  "id": "F-015",
  "severity": "major",
  "reviewer": "review-highload",
  "file": "src/assistant/config-write.ts",
  "quote": "export const SETTABLE_CONFIG_KEYS = [\"deadlineSeconds\", \"tiers.triage\", \"tiers.judgement\", \"telegram.topicName\"] as const;",
  "problem": "This change makes deadlineSeconds a live write verb: `keryx assistant config set deadlineSeconds`, and Desktop's ModelTimingSection calls it through assistant_settings configSet. The two sides of one row then judge its deadline from different values. The daemon reads `config.config.deadlineSeconds` once, in runAssistant (src/assistant/process.ts:192, passed at :221 to startTelegramPoller/createCallbackHandler and at :258 to escalatePending). Every session reads config.json again for each request (askViaAssistant, src/assistant/answer-provider.ts:203-206: `deps.deadlineMs ?? (() => { const config = loadAssistantConfig(deps.dir); ...deadlineSeconds...})()`, and the relay seam passes no deadlineMs in production). awaitResolution (broker.ts:162-177) never writes when it gives up, so the row stays pending and only the daemon's isExpired (callbacks.ts, `Date.parse(request.raisedAt) + deps.deadlineMs <= now()`) decides whether a press still counts.",
  "evidence": "Lowering, for example 600 s to 60 s while the daemon runs: a session raises a row at T, its leg stops polling at T+60 s, and the human legs (the chat card) are still open. The operator presses Deny or Other in Telegram at T+300 s. The daemon's isExpired uses the start-time 600 s and returns false, offeredVerbs passes, and commitAnswer resolves the row `answered`, journals an operator answer and edits the message into its final answered state. Nobody is polling the inbox any more, so the answer is never applied. The callbacks.ts header promises check 4, \"the row is not past its deadline (a session that stopped waiting is not answered late)\", and assistant-leg.ts promises \"an answer recorded as given is an answer the session acts on\". Both are broken. Raising, for example 120 s to 600 s: the daemon's sweep runs closeExpired at T+120 s (dropped `deadline-passed`, message edited to \"Expired\"), and the session, still willing to wait, falls back at once. The new value silently has no effect on the Telegram leg. The CLI prints only \"A running assistant reads some settings only when it starts: restart it ... to be sure\" (commands/assistant.ts reportConfigSet). The Desktop settings path restarts nothing.",
  "impact": "Lowering the deadline while the assistant runs (Desktop Settings or the CLI) gives a window in which an operator's Telegram answer is recorded in the journal and shown in Telegram as given, but the session never receives it. The operator believes the request was handled; the chat card keeps waiting. Raising it does nothing for Telegram until a restart.",
  "suggested_fix": "Make the daemon read the deadline live, the way it already reads the Telegram chat and allowlist on every press and tick (readLiveTelegram). Pass a `deadlineMs: () => number` that calls loadAssistantConfig into createCallbackHandler and escalatePending, and evaluate it inside isExpired and at each escalation. Better still, so that both sides judge one row by one number, stamp the session's effective deadline on the row at submit (for example `deadlineAt` in AssistantRequest, validated in requestProblems) and have isExpired and escalatePending use `row.deadlineAt` instead of `raisedAt + deps.deadlineMs`. Until then, reportConfigSet should name deadlineSeconds explicitly as restart-required, and Desktop should restart or warn.",
  "confidence": "high",
  "class_scope": {
   "sites": [
    "src/assistant/process.ts:192 (start-time loadAssistantConfig)",
    "src/assistant/process.ts:221 (deadlineMs to startTelegramPoller -> callbacks isExpired)",
    "src/assistant/process.ts:258 (deadlineMs to escalatePending endsAt)",
    "src/assistant/answer-provider.ts:203-206 (session reads deadlineSeconds per request)",
    "src/assistant/config-write.ts SETTABLE_CONFIG_KEYS (new live writer of deadlineSeconds)",
    "apps/desktop/src/assistant/settings/ModelTimingSection.tsx:12 (Desktop writer of deadlineSeconds)"
   ],
   "enumeration_method": "keryx ctx rg -n \"deadlineSeconds|deadlineMs\" over src/acp/assistant-leg.ts, src/commands/assistant.ts, src/assistant/process.ts, src/acp/server.ts, then over apps/desktop/src. The daemon reads it only in runAssistant; sessions read it only in askViaAssistant; the writers are config-write.ts (CLI) and ModelTimingSection (Desktop via the CLI). The other settable keys were checked: tiers.* is re-read for each call in createAssistantProvider (answer-provider.ts:144-147), and telegram.topicName is re-read on each tick through readLiveTelegram, so only deadlineSeconds is captured at start."
  },
  "global_id": "flow541-assistant-chat-r1#F-015"
 },
 {
  "id": "F-016",
  "severity": "major",
  "reviewer": "review-highload",
  "file": "src/assistant/process.ts",
  "quote": "    return runningPid(dir, isAlive) !== null && telegramStatus(dir).state === \"configured\";",
  "problem": "The new relay probe decides \"can a relayed request reach the operator now\" from files: the pid file is alive, and config.json plus bot-token are configured. The daemon fixes its Telegram runtime once, at start (process.ts:209-236). loadAssistantBot runs once, and if the chat, allowlist or token is missing then, `telegram` stays undefined for the life of the process: no escalatePending, no sweep. Likewise, when startTelegramPoller returns lock-held, or the poller later ends on a 409 conflict, nothing posts. Nothing in the tick loop tries again. So the probe and the daemon can disagree, and the probe says available.",
  "evidence": "Trigger: `keryx assistant start` (or a Desktop start) before `keryx assistant telegram set-token` / `set-chat`. The CLI allows this order, and set-chat even prints \"This applies immediately ... no restart is needed\" (commands/assistant.ts:234). After that, telegramStatus(dir).state is \"configured\" and the pid is alive, so createAssistantSeam's relayUnavailable() is false for every assistant-chat approval and question. Each one then submits a row and askViaAssistant polls the inbox every 500 ms until the deadline (default 120 s) or until the card answers. When the card answers, closeWhenSettledElsewhere writes a `dropped` resolution and a journal line. The daemon never posts the row, because the tick loop only escalates when `telegram !== undefined` (process.ts:248). The chat-relay test 'process running but Telegram not configured: unavailable as well' covers only the file states, never a daemon that started before the files changed.",
  "impact": "With a daemon started before Telegram was set up (or whose poller is lock-held or in conflict), every assistant-chat approval is written to the inbox, polled for up to the whole deadline, and journalled. None of them reaches the operator's Telegram topic, while `status` shows Telegram configured and the relay counts as available. AC6 promises that the relay says nothing at once and writes nothing when it cannot reach the operator; this case breaks that. Rows from a chat session that dies mid-race stay pending, because this daemon never runs sweep.",
  "suggested_fix": "Have the probe read what the daemon actually runs, not the inputs it started from. For example, the daemon writes its Telegram tick state (active | not-configured | lock-held | conflict) to an owner-only status file beside assistant.pid on every tick, and assistantRelayAvailable requires `active`, a fresh timestamp and a pid match. Additionally or alternatively, have the tick loop call loadAssistantBot/startTelegramPoller again when `telegram === undefined` and the files now say configured, so set-token and set-chat really need no restart.",
  "confidence": "high",
  "class_scope": {
   "sites": [
    "src/assistant/process.ts:328 assistantRelayAvailable (file-based probe, new)",
    "src/acp/assistant-leg.ts:139 (the only production caller of the probe)",
    "src/assistant/process.ts:209 loadAssistantBot (the only creation of the daemon's Bot API, once at start)",
    "src/assistant/process.ts:218 startTelegramPoller (the only start of the poller, once)"
   ],
   "enumeration_method": "keryx ctx rg -n \"assistantRelayAvailable\\(|loadAssistantBot\\(|startTelegramPoller\\(\" src (excluding tests): one probe, one caller, one bot load, one poller start, none of them inside the tick loop."
  },
  "global_id": "flow541-assistant-chat-r1#F-016"
 },
 {
  "id": "F-017",
  "line": 32,
  "quote": "the Settings tab saves a Telegram chat id that `keryx assistant status --json` then reports",
  "severity": "major",
  "evidence": "journal.md T14 step 7: 'assistant status --json reports telegram not-configured and tokenSet false ... status carries no chat id by design. Deviation from the AC15 wording'. A search of src/assistant/process.ts found one chatId match and no tokenSet.",
  "impact": "A frozen acceptance criterion was confirmed against behaviour that differs from its wording; an operator following AC15 literally does not get the chat id from status --json.",
  "suggested_fix": "Add the chat id to the status --json view, or amend AC15 via `keryx flow ac update` to name `config show --json`, recording the reason.",
  "confidence": "medium",
  "class_scope": {
   "sites": [
    "acceptance-criteria.md:32"
   ],
   "enumeration_method": "Read all 16 AC lines and the journal evidence; AC15 is the only criterion whose journal entry states a wording deviation. Other criteria were mapped to files only, not behaviour."
  },
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-017",
  "file": ".metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/acceptance-criteria.md",
  "problem": "A frozen acceptance criterion was confirmed against behaviour that differs from its wording; an operator following AC15 literally does not get the chat id from status --json."
 },
 {
  "id": "F-018",
  "severity": "major",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "app.state::<AssistantChat>().inner.lock().unwrap().drop_delivery(&target, id);",
  "problem": "assistant_take_delivery hands the view a copy of the oldest delivery without claiming it; on the 45 s timeout (or view close) the host drops it unconditionally and answers 'timeout/closed: ... nothing was sent'. The view (useAssistantDeliveries) reports only after deliverToSession, which for newSession awaits a full session/new; a timeout between take and report means the text is submitted while keryx is told it was not, and the late assistant_delivery_result returns false and is ignored.",
  "impact": "Silent wrong result: keryx's sendResult maps opened:false to 'nothing was sent'; the model may resend and the prompt runs twice in the project session.",
  "suggested_fix": "Mark a delivery taken in take_delivery; on timeout drop only untaken deliveries, and for a taken one keep waiting for the report within keryx's 60 s budget or answer with a reason that does not claim nothing was sent. Mirror in dev/bridge.ts.",
  "evidence": "assistant_chat.rs take_delivery clones front without state change; assistant_send_to_project: `if waited.is_err() { ...drop_delivery(&target, id); }` then outcome_of -> 'timeout: ... nothing was sent'. useAssistantDeliveries.ts:57-66 takes, awaits deliverToSession, then reports. sendToProject.ts:98-107 newSession path awaits surface.newSession(). src/acp/assistant-tools.ts:141-143 opened:false -> '...; nothing was sent'. bridge.ts timer calls leaveLine(target, id) and resolves the same reason.",
  "confidence": "high",
  "reviewer": "review-logic",
  "class_scope": {
   "sites": [
    "apps/desktop/src-tauri/src/assistant_chat.rs:442",
    "apps/desktop/src-tauri/src/assistant_chat.rs (ChatInner::view_closed)",
    "apps/desktop/dev/bridge.ts:730",
    "apps/desktop/dev/bridge.ts (websocket close handler, delivery.finish closed)"
   ],
   "enumeration_method": "keryx ctx rg 'drop_delivery\\(|leaveLine\\(' over src-tauri/src, dev/bridge.ts and src/assistant: every removal of a waiting delivery that is not a reported finish (2 timeout sites, 2 close sites); the finish paths (finish_delivery, bridge finish via assistantDeliveryResult) are correct."
  },
  "global_id": "flow541-assistant-chat-r1#F-018"
 },
 {
  "id": "F-019",
  "severity": "major",
  "file": "apps/desktop/src-tauri/src/projects.rs",
  "quote": "let (changed, label) = switch_project_view(app, &owner, &identity, false)?;",
  "problem": "switch_project_view finds an existing view with label_of(cwd, webview.label()), which excludes the calling view. When the owner view already shows the target project, no view matches and add_view creates a second view of the same folder (second keryx) in the owner's window, hides the owner, and the delivery goes to the new view's session.",
  "impact": "Sending to the project whose window hosts the chat opens a duplicate project view and process, hides the chat, and submits the text to a different session than the one the operator has open.",
  "suggested_fix": "In show_project_for_assistant, return the owner's label (focus/touch) when the owner's registered cwd equals the resolved identity; switch only otherwise.",
  "evidence": "projects.rs:262-268 label_of filters `l.as_str() != except`; switch_project_view passes webview.label() as except and falls to `None => add_view(app, &window, Some(cwd.to_owned()))?`; add_view (projects.rs:525-555) has no duplicate-cwd check; open_identity returns the exact cwd when an open view matches.",
  "confidence": "high",
  "reviewer": "review-logic",
  "class_scope": {
   "sites": [
    "apps/desktop/src-tauri/src/projects.rs:1024",
    "apps/desktop/src-tauri/src/projects.rs:1001"
   ],
   "enumeration_method": "keryx ctx rg 'switch_project_view\\(' over apps/desktop/src-tauri/src: two callers. :1001 (rail switch_project) is never asked for the caller's own project by the rail; :1024 (assistant) is, so only :1024 is affected. The dev bridge resolves the target among all connections including the owner and is not affected."
  },
  "global_id": "flow541-assistant-chat-r1#F-019"
 },
 {
  "id": "F-020",
  "severity": "major",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "let waited = tauri::async_runtime::spawn_blocking(move || waiter.recv_timeout(DELIVERY_TIMEOUT))",
  "problem": "keryx withdraws send_to_project with $/cancel_request when the turn is stopped or its 60 s wait ends (src/acp/server.ts sendToProjectFor). The Desktop chat client only drops dialogs on $/cancel_request; answerSendToProject keeps waiting and the host has no command to withdraw a queued delivery, so the text is still submitted once the project's session is ready.",
  "impact": "A prompt the operator stopped (or keryx gave up on) runs in a project session.",
  "suggested_fix": "Add a withdraw command keyed by delivery id (or the JSON-RPC id) that drops an untaken delivery and answers its waiter; call it from the chat client's $/cancel_request handler for a pending send_to_project; same in dev/bridge.ts.",
  "evidence": "src/acp/server.ts:1047-1058 withdraw on signal abort; useAssistantChat.ts:215-218 `$/cancel_request` -> dialogs.dropRequestId only; useAssistantChat.ts:228-229 send_to_project -> answerSendToProject(params, host.sendToProject), not tied to dialogs; assistant_chat.rs exposes take/result only, no withdraw.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "class_scope": {
   "sites": [
    "apps/desktop/src-tauri/src/assistant_chat.rs:assistant_send_to_project",
    "apps/desktop/dev/bridge.ts:assistantSendToProject",
    "apps/desktop/src/assistant/useAssistantChat.ts:217"
   ],
   "enumeration_method": "keryx ctx rg 'dropRequestId\\(' over apps/desktop/src/assistant (one handler) plus the two hosts that queue deliveries (Rust command list in lib.rs generate_handler and the bridge handle switch); neither host has a withdraw entry."
  },
  "global_id": "flow541-assistant-chat-r1#F-020"
 },
 {
  "id": "F-021",
  "severity": "major",
  "file": "apps/desktop/src/assistant/sendToProject.ts",
  "quote": "  if (surface.sendPrompt(delivery.text, sessionId)) return { sessionId };",
  "problem": "deliverToSession reports a delivery as taken (`{ sessionId }`, which the host turns into `{opened: true, sessionId}`) as soon as the project's `sendPrompt` returns true. That `true` means only that the prompt request was sent. `useAcpSession.sendPrompt` lets a prompt through on `reg.held` and `reg.hasTurn` alone (useAcpSession.ts:528). It does not check `reg.commands` (a /compact or /rewind in flight, which holds keryx's turn slot) or `reg.heldForCaller` (a load whose caller holds the slot for its own turn). The one other turn-starting path that must not collide with those, `sendTerminalResults`, does check both (useAcpSession.ts:561-562). When keryx then refuses the turn with session-busy, `runTurn`'s onFailed marks the bubble failed and shows \"This session is already running a turn. Edit your message to retry once it finishes.\" in the project. By then the report has already gone out as a success.",
  "impact": "Silent wrong result with a named trigger. The operator approves `project_session_send` while the target project's shown session is compacting, or was just loaded for an issue flow with a hold. The assistant chat tool says the text was sent, but nothing ran in the project. The text sits there as a failed bubble that someone has to notice and resend. Nothing corrects the assistant's answer later, because the delivery report is final (sendToProject.ts doc comment). The queued path (`queuePrompt`) is not hit, because `sendPrompt` returned true first.",
  "suggested_fix": "Give the delivery surface the same gate that `sendTerminalResults` uses. Expose something like `canStartTurn(sessionId)` from useAcpSession: `held && !reg.hasTurn(sid) && !reg.commands.has(sid) && !reg.heldForCaller.has(sid)`. In deliverToSession, queue whenever it is false (`queuePrompt`, answer `queued: true`). The arbiter already passes over heldForCaller and drains the queue when the slot frees. A stricter alternative is to make the delivery's send await keryx's acceptance of the turn before reporting, but ACP gives no early acceptance, so the gate is the practical fix. Add a sendToProject/useAssistantDeliveries test with a surface whose session has a command in flight.",
  "evidence": "sendToProject.ts:111 returns `{ sessionId }` on `surface.sendPrompt(...)` being true. useAssistantDeliveries.ts builds the surface as `sendPrompt: (text, sessionId) => latest.current.sendPrompt(text, sessionId)`, which is useAcpSession's `sendPrompt` (App.tsx:275 `useAssistantDeliveries(s)`). Its gate at useAcpSession.ts:528 is `!client || !l.initialized || !sessionId || !l.reg.held.has(sessionId) || l.reg.hasTurn(sessionId) || ...`. sessionRegistry.ts:194-196 shows hasTurn = turns \u222a remoteTurns \u222a wakeTurns, with no commands and no heldForCaller. The sibling gate at useAcpSession.ts:561-562 adds `l.reg.commands.has(sessionId) || l.reg.heldForCaller.has(sessionId)`, and its doc comment (useAcpSession.ts:551-553) says keryx holds the session's turn slot for /compact and /rewind. In runTurn (useAcpSession.ts:473-513), the session/prompt request is awaited inside an un-awaited async block, so sendPrompt returns true before keryx answers.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/sendToProject.ts:111"
   ],
   "enumeration_method": "Every success return in deliverToSession that rests on surface.sendPrompt: two calls, at :106 (newSession branch) and :111 (shown session). :106 is excluded. A session that newSession just opened cannot have a command in flight or a load hold, because commands and holds are registered only for sessions already shown or loaded (beginCommand from commandRunner, heldForCaller.add at useAcpSession.ts:709 in openLoad). :111 is the one member. The chat's own sendPrompt (useAssistantChat.ts) is a different surface with no commands or holds, so it is outside the class."
  },
  "global_id": "flow541-assistant-chat-r1#F-021"
 },
 {
  "id": "F-022",
  "severity": "major",
  "file": "src/acp/shell-roster.ts",
  "quote": "if (input.assistant !== undefined) tools.push(...assistantTools(input.assistant));",
  "problem": "The assistant profile receives the full keryx shell roster plus its three tools. shell_exec (cwd only, no path confinement), shell_job_*, external spawn_subagent runs and MCP use_tool reach any directory, so the chat can edit any project's files directly. R21 says 'The agent never edits a project's files itself' and spec \u00a76.1 says it 'edits no project's files. It acts in a project only through project_session_send.' Nothing enforces that.",
  "impact": "In trust (non-destructive commands) or auto mode the assistant chat writes, commits or deletes in a registered or unregistered project with no approval, bypassing the project's session, lease, hooks and journal; the PRD injection mitigation (prd.md:185) assumes otherwise.",
  "suggested_fix": "Either enforce the boundary for the assistant profile (deny shell_exec/shell_job_* and external spawn_subagent runs via a profile-aware acpShellDeniedTools or a reduced roster when input.assistant is set, or force every non-read tool to ask regardless of mode), or amend R21/\u00a76.1 to state that the chat may act outside its workspace under approval and that trust/auto lift it.",
  "evidence": "shell-roster.ts:128-160 (acpShellDeniedTools denies only ask_user; assistant tools are pushed onto the full buildInteractiveAgentTools roster); interactive-agent-tools.ts:249 shellExecTool(input.cwd, ...); permission-mode.ts:150-153 trust auto-approves non-destructive actions; root confinement only in file tools (interactive-tools.ts:297/409, apply-patch-tool.ts:155); prd.md:133 R21; specification.md:138.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "class_scope": {
   "sites": [
    "src/commands/interactive-agent-tools.ts:249",
    "src/acp/shell-roster.ts:128",
    "src/acp/shell-roster.ts:160",
    "src/acp/server.ts:2467",
    "src/acp/server.ts:2478"
   ],
   "enumeration_method": "Followed buildAcpShellSessionTools -> buildInteractiveAgentTools for the tools an assistant session gets; then keryx ctx rg 'escapes the project root|outside (the )?(project|root)' src/harness/tool/builtin to find which are root-confined (read_file, write_file, apply_patch, search_code, spawn context_files/save_result_to). Unconfined members: shell_exec and its job tools, external runs (runExternal wiring) and the merged MCP binding (server.ts mcp)."
  },
  "global_id": "flow541-assistant-chat-r1#F-022"
 },
 {
  "id": "F-023",
  "severity": "minor",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "inner.pending.note_agent_line(&line);",
  "problem": "Every agent line is deserialised while the chat mutex is held. `agent_line` takes `inner` and calls `note_agent_line`. The `contains(\"\\\"method\\\"\")` precheck is meant to skip notifications, but every `session/update` notification has a top-level `method`, so it skips almost nothing. Each streamed line is scanned twice and parsed into `Envelope` under the lock, and lines can be up to 16 MiB. `assistant_acp_send`, `assistant_take_delivery` and `assistant_delivery_result` take the same mutex. They are sync Tauri commands, which run on the main thread (bridge.rs acp_send doc).",
  "impact": "Trigger: a fast assistant stream with large tool-call updates, such as a long diff. A send or a delivery report waits for each in-progress parse, which stalls the main thread for the parse time of a multi-MiB line. The result is correct, but the UI is less responsive while the assistant streams.",
  "suggested_fix": "Classify the line before taking the lock: parse `Envelope` (or a borrowed `serde_json::value::RawValue` id) outside it, then lock only to update `lines`. Make the precheck match what it means to filter, for example skip when the line has no top-level `\"id\"`, or check the parsed envelope. Correct the comment.",
  "evidence": "assistant_chat.rs:99 precheck `if !line.contains(\"\\\"method\\\"\")`, with the comment \"most lines are notifications without a top-level id\". The check is for `method`, not `id`. Lines 314-318 run the parse inside `chat.inner.lock()`. `assistant_acp_send` (line 390) is a sync `#[tauri::command]` that takes `chat.inner.lock()`.",
  "confidence": "medium",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-agent-line-parse-under-lock",
  "global_id": "flow541-assistant-chat-r1#F-023"
 },
 {
  "id": "F-024",
  "severity": "minor",
  "file": "apps/desktop/src/App.tsx",
  "quote": "  useAssistantDeliveries(s);",
  "problem": "A text the assistant sends to a project is submitted through the project session's ordinary sendPrompt/queuePrompt, so it appears in that project's transcript as a plain user message, indistinguishable from one the operator typed; the session's title is taken from it too.",
  "impact": "Trigger: any successful send_to_project. Outcome (t14-7): the project session shows 'Reply with the single word ok. Do not run any tools.' as the operator's own message, titled with it, with no mark that the assistant chat sent it. Reading the project later, the operator cannot tell which instructions they gave and which the assistant relayed. Nielsen #1 (visibility) and attribution in an approval-gated flow.",
  "suggested_fix": "Mark the provenance where the delivery is submitted (useAssistantDeliveries / deliverToSession): a small 'From the assistant' label on the user row (a `_meta` on the prompt the transcript renders, or a notice item before it), and keep the same mark in the queue row when the text is queued behind a running turn.",
  "evidence": "Screenshot t14-7 (project window, dev:browser): the delivered text is rendered as a normal user bubble and is the session name in the Sessions list. useAssistantDeliveries.ts passes the raw `delivery.text` to `sendPrompt`/`queuePrompt` with no marker. The call site is this slice's App.tsx ProjectWindow; the fix lands in slice-04's useAssistantDeliveries/sendToProject.",
  "confidence": "medium",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-delivery-no-provenance",
  "global_id": "flow541-assistant-chat-r1#F-024"
 },
 {
  "id": "F-025",
  "severity": "minor",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "app.state::<AssistantChat>().inner.lock().unwrap().drop_delivery(&target, id);",
  "problem": "A delivery the view has already taken is still timed out as if nobody took it. `take_delivery` leaves the delivery at the head and does not mark it claimed. The 45 s timer starts at queue time and also covers opening the project and starting its keryx. The view takes the text once its session is ready. If it then awaits `newSession()` (deliverToSession, `newSession: true`) or is slow to report, the timer can fire first. The host then drops the delivery and answers keryx `timeout: \u2026 nothing was sent`. The view still submits the text, and its `assistant_delivery_result` returns false, which useAssistantDeliveries ignores.",
  "impact": "Trigger: a cold project open plus a slow `session/new`, together past 45 s. keryx is told the text was not sent although the project session received it. A retry by the agent or operator, which the reason invites, delivers it a second time. The dev bridge has the same shape (`leaveLine(target, id)` in the timer).",
  "suggested_fix": "Mark a delivery claimed in `take_delivery` (store `taken_at`). When the timer fires for a claimed delivery, wait for the view's report for a short grace period. If none comes, answer with a reason that does not claim `nothing was sent`, for example `unknown: the project's session took the text but did not confirm`. Alternatively, start the 45 s clock at the view's take rather than at queue time, and keep a separate open-and-ready deadline. Mirror the change in dev/bridge.ts.",
  "evidence": "assistant_chat.rs: `take_delivery(&self, \u2026)` clones the front request without changing state. In `assistant_send_to_project`, `if waited.is_err() { \u2026 drop_delivery(&target, id); }` follows `waiter.recv_timeout(DELIVERY_TIMEOUT)`, and `outcome_of` maps Timeout to `timeout: \u2026 nothing was sent`. useAssistantDeliveries.ts:57-66 runs take, then `await deliverToSession(...)`, then `await assistantDeliveryResult(delivery.id, report)`, and ignores the boolean result. sendToProject.ts:101 has `await surface.newSession()` with no deadline of its own.",
  "confidence": "medium",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-delivery-timeout-after-take",
  "global_id": "flow541-assistant-chat-r1#F-025"
 },
 {
  "id": "F-026",
  "severity": "minor",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "let previous = chat.inner.lock().unwrap().attach(&label);",
  "problem": "Two orders disagree when two views start the chat at once. Ownership follows which blocking worker reaches `attach` last. Which start may launch follows `begin_start` epochs, numbered when each command was invoked. `start_or_attach` treats a lower epoch as superseded: `stop_older` refuses it with START_SUPERSEDED, even though for the shared channel the newer start is the same process. The bad interleaving: view B (epoch 2) attaches, view A (epoch 1) attaches and becomes owner, then A reaches the start lock first and gets START_SUPERSEDED. B launches the process and is answered `attached: false`, but B has already been sent DETACHED.",
  "impact": "Trigger: two views mount AssistantView with no process running, for example two windows opening the assistant view at about the same moment. The process ends up running with no view driving it. The owner shows `exited` with \"A newer keryx start for this window replaced this one\". The other view shows `detached`. The operator has to press Restart, which kills and relaunches, or Use here. Nothing is lost, but the chat is unusable until then.",
  "suggested_fix": "For the app-wide channel, a superseded start should attach rather than fail. In `start_or_attach`, if the refusal is START_SUPERSEDED, wait for the newer start under the start lock and return `Ok(None)`. Or skip the epoch check for this key and order only by the start lock. Also call `attach` while holding the key's start lock, so ownership and launch are ordered the same way.",
  "evidence": "assistant_chat.rs:364 calls attach in the spawn_blocking body, before line 368's `start_or_attach(CHANNEL, start, \u2026)`. `start` comes from `begin_start(CHANNEL)`, called in the async command before spawn_blocking. bridge.rs `refusal` returns START_SUPERSEDED when `e.started > start`, and `start_or_attach` calls `stop_older` only after the `session(key)` check, so the first worker to reach the lock with the older epoch is refused. useAssistantChat.ts:250-253 drops the client on DETACHED, and lines 311-314 surface a start error as `exited` only when still current.",
  "confidence": "medium",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-owner-vs-start-epoch",
  "global_id": "flow541-assistant-chat-r1#F-026"
 },
 {
  "id": "F-027",
  "severity": "minor",
  "repo": "keryx",
  "file": "src/acp/assistant-tools.ts",
  "quote": "const resolved = resolveProject(deps.listProjects(() => undefined), parsed.value.project);",
  "problem": "`prepareSend` resolves one project by calling `listProjects`, which runs a synchronous `statSync(<path>/.metaproject)` (project-registry.ts isInitializedProject) for every registered project. It does this on the ACP connection's single event loop, twice per send (`refuseBeforeApproval` and again in `invoke`). `projects_list` does the same once per call. Only the matched entry's state is used.",
  "impact": "What grows it: the number of registered projects, times two per send. On a local disk this costs microseconds. When a registered project lives on a hard-mounted network volume that stops answering (the registry keeps such entries on purpose: \"an unmounted disk\"), each stat blocks until the mount times out. For that long, every frame of the assistant connection stalls: streaming, session/cancel and the approval race of every session it holds. Rated minor because the trigger depends on the environment and the count is the size of the registry.",
  "suggested_fix": "In prepareSend, read the registry without the refresh (loadProjectRegistry) and match by path, id or name. Then stat only the matched entry to decide `missing`. Optionally, have projects_list refresh states with async `fs.promises.stat` under a bounded Promise.all.",
  "evidence": "assistant-tools.ts prepareSend calls `deps.listProjects(() => undefined)`. server.ts assistantToolsFor wires it as `listProjects: (onWarn) => listProjects(options.shellConfigDir, onWarn)`. project-registry.ts:591-597 has `state: isReachableProject(entry.path) ? \"active\" : \"missing\"` for every entry. project-registry.ts:581-583 is a synchronous `statSync(path.join(projectPath, \".metaproject\"), { throwIfNoEntry: false })`. refuseBeforeApproval and invoke both call prepareSend.",
  "confidence": "medium",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-prepare-send-stats-whole-registry",
  "global_id": "flow541-assistant-chat-r1#F-027"
 },
 {
  "id": "F-028",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "quote": "<input className=\"mono\" aria-label=\"Project path\" placeholder=\"/path/to/project\" value={newProject} disabled={saving}",
  "problem": "The add-project input has no visible label; its placeholder is the only visible description and disappears as soon as the operator types. Every other field on the tab uses SettingsField with a visible label and hint.",
  "impact": "Placeholder-as-label (WCAG 3.3.2; ui-anti-slop Behavioral T2): while typing, nothing says what the field is or what format it wants (absolute path, no trailing slash: see UX-103).",
  "suggested_fix": "Wrap it in SettingsField with label 'Add a project override' and a hint naming the expected form ('the project's folder, as the rail shows it'); keep the placeholder as an example only.",
  "evidence": "RightsEditor.tsx:137; compare TelegramSection/ModelTimingSection fields rendered through SettingsField (label + hint + error tied by aria-describedby).",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-rights-project-path-placeholder-label",
  "global_id": "flow541-assistant-chat-r1#F-028"
 },
 {
  "id": "F-029",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "quote": "<select className=\"select-compact\" aria-label=\"Rights scope\" value={scope} disabled={saving} onChange={(event) => setScope(event.currentTarget.value)}>",
  "problem": "The select's visible label is the row title 'Projects' (an unassociated div), its accessible name is 'Rights scope'. The visible text is not part of the name.",
  "impact": "WCAG 2.5.3 Label in Name (A): a voice-control user saying 'click Projects' does not reach the control; a screen-reader user hears a name that is not on screen.",
  "suggested_fix": "Label it with what it shows and does, e.g. visible row title 'Rights for' and `aria-label` dropped in favour of `aria-labelledby` pointing at that title (or a `<label>`).",
  "evidence": "RightsEditor.tsx:127-133: `<div className=\"settings-row-title\">Projects</div>` beside the select with aria-label 'Rights scope'. The class rows pass (visible 'publish', name 'publish right').",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-rights-scope-label-in-name",
  "global_id": "flow541-assistant-chat-r1#F-029"
 },
 {
  "id": "F-030",
  "severity": "minor",
  "file": "src/assistant/rights-write.ts",
  "line": 96,
  "quote": "const parsed = parseRights(raw);",
  "problem": "The module's contract (line 13) says '`revision` is one above the file it replaces; any `revision` in the input is replaced'. But `replaceRightsFile` first validates the operator's raw document with `parseRights`. Since this change, `parseRights` refuses a `revision` that is not a whole number from 1 to MAX_SAFE_INTEGER (rights.ts `positiveInt(raw.revision, \"revision\", ...)`). An input whose `revision` is 0, negative, a string or a fraction is therefore refused before `withRevision` would replace it.",
  "impact": "Trigger: `printf '{\"version\":1,\"revision\":0,\"classes\":{\"project-write\":\"never\"}}' | keryx assistant rights set` exits 1 with 'revision must be a whole number from 1 to 9007199254740991'. The same happens for `\"revision\":\"3\"`. The operator's rights are not written, over a field the writer would have overwritten anyway. The refusal message also lacks the 'rights.json:' prefix that the other reasons carry, so it does not say which document is wrong. The case is narrow, since `rights show --json` only ever emits a valid revision, so this is minor.",
  "suggested_fix": "Validate the document without the operator's revision, since the writer owns that field: `const { revision: _ignored, ...withoutRevision } = raw; const parsed = parseRights(withoutRevision);`. The `isRecord(raw)` check must come first. `writeLocked` already validates the final document with the real revision. Or, if a bad input revision should be refused, change the header to say so.",
  "evidence": "src/assistant/rights-write.ts:13 (the contract), 89-106 (replaceRightsFile validates raw before the lock), 57-61 (withRevision drops the input revision); src/assistant/rights.ts parseRights `if (raw.revision !== undefined) { const parsed = positiveInt(raw.revision, \"revision\", Number.MAX_SAFE_INTEGER); if (!parsed.ok) return parsed; ... }`. rights-write.test.ts covers only a valid input revision (2 -> 8).",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-rights-set-input-revision-refused",
  "global_id": "flow541-assistant-chat-r1#F-030"
 },
 {
  "id": "F-031",
  "severity": "minor",
  "file": "src/commands/assistant.ts",
  "line": 470,
  "quote": "  fail(`Rights not saved: ${result.detail}. Nothing was written.`);",
  "problem": "runRightsSet prints 'Nothing was written.' for every failure from replaceRightsFile. But rights-write.ts:77-81 returns `reason: \"write-failed\"` AFTER `writeReadOnlyFileAtomic` has already renamed the new document over rights.json, in two cases: the loader refuses the file it reads back ('<file> was written but the assistant's loader refuses it: ...'), and the file reads back at another revision ('<file> was written but reads back at revision ...'). In both, the old rights.json is gone and the new one is on disk, yet the CLI prints 'Rights not saved: <file> was written but ... Nothing was written.' The message contradicts itself and is false about the file on disk.",
  "evidence": "src/assistant/rights-write.ts:71-81: the write at :72 is followed by `loadRights(dir)` at :77, and failures at :78 and :80 are both `reason: \"write-failed\"`. :75 is the only write-failed that truly wrote nothing. src/commands/assistant.ts:470 prints the same suffix for every reason. Reachable trigger: on Windows, every `rights set` takes the :78 path (see F-002). On POSIX: a filesystem where chmod does not clear the write bits (some network or FAT mounts under KERYX_CONFIG_DIR), or a manual write to rights.json between the rename and the read-back (:80).",
  "impact": "The operator is told the old rights still stand, when rights.json has in fact been replaced by a file the decider refuses. They then act on a false belief about which rights the running assistant decides under, and the next `rights show` contradicts the CLI. Exit code 1 is correct. Only the statement about persisted state is wrong.",
  "suggested_fix": "Give rights-write.ts a separate failure for 'written but not usable' (for example `reason: \"written-refused\"` at :78 and :80, keeping `write-failed` for :75 only). In runRightsSet, print 'Rights were written but the assistant will not use them: <detail>' for it, and keep 'Nothing was written.' for invalid-json, refused, unreadable, busy and the true write-failed. Add a test that forces the read-back refusal (for example a `loadRights` seam, or chmod of the written file on POSIX before the read-back through an injected writer) and asserts the message does not say nothing was written.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-rights-set-nothing-written-after-write",
  "global_id": "flow541-assistant-chat-r1#F-031"
 },
 {
  "id": "F-032",
  "severity": "minor",
  "file": "docs/requirements/roadmap.md",
  "quote": "A0-A1 implemented (flow 540, PR 1529); A3 planned (flow 541; package 0.3.0); A2 and A4 future.",
  "problem": "The roadmap table row and its 0.29.47 changelog line say A3 is planned and 'Nothing of A3 is built yet', while README, PRD, specification and implementation plan in the same diff say A3 is implemented in flow 541 (R17, R18, R20-R26 'implemented (flow 541)'), and the code is on the branch.",
  "impact": "The roadmap, which tracks which packages are runtime-backed, contradicts the package at merge; a reader is told nothing of A3 exists.",
  "suggested_fix": "Update the 0.29.47 changelog line and the table row to 'A3 implemented (flow 541)', drop 'Nothing of A3 is built yet', and name the live Desktop run (release criterion 7 / AC15) as open if it is.",
  "evidence": "docs/requirements/roadmap.md:16 ('A3 planned (flow 541) ... Nothing of A3 is built yet. Package 0.3.0') and :816; vs docs/requirements/keryx-operator-assistant/README.md:4 ('A3 implemented (flow 541)'), prd.md:4, specification.md:4, implementation-plan.md:4.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-roadmap-a3-status-contradiction",
  "global_id": "flow541-assistant-chat-r1#F-032"
 },
 {
  "id": "F-033",
  "severity": "minor",
  "file": "src/acp/assistant-tools.ts",
  "line": 100,
  "quote": "const byAddress = projects.filter((entry) => entry.path === requested || entry.path === identity || entry.projectId === requested);",
  "problem": "`projects_list` returns `name: sanitizeForDisplay(entry.displayName)` and `path: sanitizeForDisplay(entry.path)` (line 169), and `sessions_list` returns a sanitized `project` (line 194). `resolveProject` matches only the raw `entry.path` and `entry.displayName`. A registered path or name that holds a control character is therefore shown to the model in a form `project_session_send` cannot match.",
  "impact": "Trigger: a registered project whose directory name contains a control character. This is the case the sanitizing was added for (project-registry.ts:628-634). The model copies the path from `projects_list`, as the tool description tells it to, and gets '\"\u2026\" is not in the project registry'. If the name is also shared, the ambiguity error tells it to 'pass the project's path', which fails in the same way. Only the projectId still works.",
  "suggested_fix": "Also match `sanitizeForDisplay(entry.path) === requested` and `sanitizeForDisplay(entry.displayName).toLowerCase() === wanted`, keeping the ambiguity check. Or tell the model to use `projectId` and make the ambiguity error name the projectIds rather than the paths.",
  "evidence": "src/acp/assistant-tools.ts:98-114 (resolveProject), 169, 194; src/lib/project-registry.ts:635 (sanitizeForDisplay strips C0/C1 controls).",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-sanitized-path-unaddressable",
  "global_id": "flow541-assistant-chat-r1#F-033"
 },
 {
  "id": "F-034",
  "severity": "minor",
  "repo": "keryx",
  "file": "src/acp/assistant-tools.ts",
  "quote": "export const SEND_TO_PROJECT_TIMEOUT_MS = 60_000;",
  "problem": "keryx's wait for `_keryx/assistant/send_to_project` is not derived from the counterpart's bound, and a late answer to a withdrawn send is thrown away. Desktop's `assistant_send_to_project` first awaits `show_project_for_assistant` (`project_transition`, then `restore_to_catalog`), which has no time limit. Only after that does it wait `DELIVERY_TIMEOUT` (45 s). The Rust comment says 45 s is \"below keryx's own 60 s wait, so keryx gets a reason, not a silence\", but that holds only while the open takes under 15 s. Past that, keryx's `AbortSignal.timeout(waitMs)` fires and `sendToProjectFor` withdraws the request. The tool answers \"no answer ... whether the text reached a session is unknown\". When Desktop then answers `{opened: true, sessionId}`, `AcpClientRequests.resolve` finds the id in `withdrawn` and returns `this.withdrawn.delete(key)`: no log, no session update and no tool record. The same silent drop applies to a send withdrawn by Stop (session/cancel) that Desktop had already delivered before the `$/cancel_request` arrived. That window stays open even after review-logic w3 F-003 makes Desktop honour the withdrawal, because a delivery the view already took cannot be withdrawn.",
  "impact": "Trigger: an approved project_session_send whose window open takes more than about 15 s (a cold project open, or a transition queued behind another one). Another trigger: the operator presses Stop after the target view took the text. The target project's session runs the prompt, but the assistant chat's model and transcript say only \"unknown\" or \"cancelled\". The confirmation that arrives seconds later is discarded. The natural next step is to send again. In trust or auto mode that runs unasked (assistant-tools.test.ts \"trust mode lets it run unasked\"). The target session then gets the prompt twice and acts on it twice. reserveToolAttempt only stops an identical call in the same turn.",
  "suggested_fix": "1. Bound Desktop's whole answer, not only the delivery wait: put the 45 s deadline around show_project_for_assistant plus the wait (assistant_chat.rs). Keep keryx's SEND_TO_PROJECT_TIMEOUT_MS strictly above that total, so the keryx timeout is a backstop that never fires first. 2. Keep a per-connection map from withdrawn send_to_project request id to sessionId (only for this method). When `resolve` claims a late answer for such an id, surface it: `options.logError` plus a session update or a system note in the asking session, such as \"the withdrawn send to <project> reached session <id> after all\". The next turn's model then sees that the text landed and does not re-send. 3. Make the \"unknown\" tool output say \"check sessions_list before sending again\".",
  "evidence": "assistant-tools.ts: `SEND_TO_PROJECT_TIMEOUT_MS = 60_000`, `const timeout = AbortSignal.timeout(waitMs);`, `sendResult(..., timeout.aborted, ...)` gives the \"unknown\" text. server.ts sendToProjectFor: `signal.addEventListener(\"abort\", withdraw, { once: true })` leads to `clientRequests.withdraw(requestId, \"the send to the project was withdrawn\")`. client-requests.ts resolve: `if (settle === undefined) { return this.withdrawn.delete(key); }` drops a late answer silently. apps/desktop/src-tauri/src/assistant_chat.rs:60-62 carries the \"Below keryx's own 60 s wait\" comment on `DELIVERY_TIMEOUT = 45 s`. assistant_chat.rs:429-438 runs `show_project_for_assistant(...).await` (unbounded) before `waiter.recv_timeout(DELIVERY_TIMEOUT)`. projects.rs:1021-1031: show_project_for_assistant awaits project_transition and restore_to_catalog with no deadline. Turn cancel: server.ts cancelTurn calls `turn.controller.abort()` before its `clientRequests.cancel` loop, so withdraw() and its notice run first. commands/agent.ts:6880-6882 passes the turn signal into `tool.invoke`.",
  "confidence": "medium",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-send-to-project-late-answer-dropped",
  "class_scope": {
   "sites": [
    "src/acp/assistant-tools.ts:30",
    "src/acp/assistant-tools.ts:235",
    "src/acp/server.ts:1051",
    "src/acp/client-requests.ts:163",
    "apps/desktop/src-tauri/src/assistant_chat.rs:62"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"\\.withdraw\\(\" src` finds 4 production callers: server.ts:1051 (send_to_project), server.ts:2834, shell-delegate.ts:211 and child-channel-gate.ts:502. The last three withdraw approval or ask cards, where dropping a late answer is correct because a late allow has no effect once the request is settled. send_to_project is the only withdrawn request whose late answer reports a side effect that already happened. Its timeout pair is SEND_TO_PROJECT_TIMEOUT_MS (keryx) and DELIVERY_TIMEOUT (Desktop). Both were read."
  },
  "global_id": "flow541-assistant-chat-r1#F-034"
 },
 {
  "id": "F-035",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/settings/AssistantSettings.tsx",
  "quote": "<Button variant=\"primary\" type=\"button\" disabled={busy !== null} onClick={() => void run(\"start\")}>{busy === \"start\" ? \"Starting\u2026\" : \"Start\"}</Button>",
  "problem": "The Assistant tab carries four primary buttons in one panel: Start, Save Telegram, Save model and timing, Save rights. DESIGN.md 'How many primaries. One per dialog or panel: the action the surface exists for. Everything beside it is default or ghost.' Other Settings tabs keep one (RoutingSettings, VoiceIntegration, the Desktop Save: one `variant=\"primary\"` each).",
  "impact": "The squint test finds no single focal action; in t14-8 'Save Telegram' (disabled, filled) competes with the section headings, and the later sections repeat it. Hierarchy competition, DESIGN.md drift.",
  "suggested_fix": "Make the section saves `default` and keep one primary (or none: each save is section-scoped and appears only when dirty), or promote a section's save to primary only while that section is dirty.",
  "evidence": "AssistantSettings.tsx ProcessSection Start, TelegramSection 'Save Telegram', ModelTimingSection 'Save model and timing', RightsEditor 'Save rights', all `variant=\"primary\"`; keryx ctx rg -c 'variant=\"primary\"' in apps/desktop/src/shell: RoutingSettings 1, VoiceIntegration 1. Screenshot t14-8 (800x600, right column): filled 'Save Telegram' under the Topic field.",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-settings-four-primaries",
  "global_id": "flow541-assistant-chat-r1#F-035"
 },
 {
  "id": "F-036",
  "severity": "minor",
  "file": "apps/desktop/src-tauri/src/assistant.rs",
  "quote": "#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]\n#[serde(tag = \"type\", rename_all = \"camelCase\")]\npub enum SettingsAction {",
  "problem": "SettingsAction (TelegramSetToken { token }) and CliCall (stdin, secret; assistant.rs:85) derive Debug, which prints the Telegram bot token in clear. The type's own comment promises the token is never in a log or an error.",
  "impact": "Hardening only. No code Debug-formats these types today (`keryx ctx rg ':\\?\\}|dbg!|tracing::|log::'` over assistant.rs and assistant_chat.rs finds none). A future debug log, tracing span, panic message or failing assert_eq on a CliCall would write the token to the app log or stderr.",
  "suggested_fix": "Implement Debug by hand for SettingsAction and CliCall, redacting token, stdin and secret. Alternatively, hold the token in a newtype or secrecy::SecretString whose Debug redacts.",
  "evidence": "assistant.rs:60 `#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]` on SettingsAction, assistant.rs:71 `TelegramSetToken { token: String }`, assistant.rs:85 `#[derive(Debug, Clone, PartialEq, Eq)]` on CliCall with `stdin: Option<Vec<u8>>` and `secret: Option<String>`.",
  "confidence": "high",
  "reviewer": "review-security-code",
  "dedupe_key": "assistant-settings-secret-types-derive-debug",
  "blocking_merge": false,
  "global_id": "flow541-assistant-chat-r1#F-036"
 },
 {
  "id": "F-037",
  "severity": "minor",
  "file": "apps/desktop/src/shell/SettingsView.tsx",
  "quote": "{ id: \"assistant\", label: \"Assistant\", icon: \"sparkle\" },",
  "problem": "The Settings tab for the assistant uses the generic `sparkle` glyph, while this change gives every other Assistant entry the Keryx mark (rail item per AC9, palette, welcome footer, the view title). `sparkles` is one of the usual five default icons (ui-anti-slop Components & surfaces, T2).",
  "impact": "One concept, two symbols: the operator looking for the rail's mark in Settings finds a sparkle (Nielsen #4), and the sparkle reads as the generic 'AI' badge.",
  "suggested_fix": "Let the settings tab render the BrandMark (as CommandPalette does with its `keryx` icon value), or pick a set glyph used nowhere else for the assistant and drop the sparkle.",
  "evidence": "SettingsView.tsx:48; AppShell.tsx:364 `<BrandMark className=\"rail-mark\" />`; CommandPalette.tsx `it.icon === \"keryx\" ? <BrandMark className=\"inline-mark\" />`; Welcome.tsx `<BrandMark className=\"inline-mark\" /> Assistant`; AssistantView.tsx title mark. t14-8: the Settings tab list shows the sparkle beside 'Assistant' while the rail at bottom-left shows the mark.",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-settings-tab-sparkle-icon",
  "global_id": "flow541-assistant-chat-r1#F-037"
 },
 {
  "id": "F-038",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/settings/TelegramSection.tsx",
  "quote": "<div className=\"loading-row\" role=\"status\" aria-busy=\"true\"><Spinner /> Checking the Telegram status\u2026</div>",
  "problem": "The section shows the loading row whenever `status` is null. When `api.status()` rejects, AssistantSettings keeps `status` null and sets `statusError`, so the Telegram section spins with aria-busy indefinitely; only the Process section above carries the error and Retry.",
  "impact": "With no bundled keryx or a timed-out status read, the Telegram block reads 'Checking the Telegram status\u2026' forever and screen readers hear a busy region that never settles. State: error shown as loading (ui-anti-slop: missing error state, secondary view).",
  "suggested_fix": "Pass `statusError` to TelegramSection and render 'Telegram status unavailable (see Process above)' instead of the spinner when it is set; keep the editable fields usable.",
  "evidence": "AssistantSettings.tsx readStatus catch sets statusError only; TelegramSection receives `status` but not `statusError` and branches `{!status ? (<loading row>) : (...)}`.",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-settings-telegram-status-spins-on-error",
  "global_id": "flow541-assistant-chat-r1#F-038"
 },
 {
  "id": "F-039",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/AssistantStatus.tsx",
  "quote": "              <h3 id=\"assistant-state\">Assistant</h3>",
  "problem": "The side section moved beside the chat keeps the old labels: heading 'Assistant', row 'Process', value 'Stopped' and a 'stopped' badge. Beside a chat that is answering, this reads as the chat's own state, but it is the background `keryx assistant` daemon (Telegram/inbox), a different process. The old view's explanatory line was removed and nothing replaces it; the component comment says process control lives in Settings -> Assistant, but the panel offers no link or hint to get there.",
  "impact": "In t14-1, t14-2 and t14-6 the assistant replies and sends while the panel says 'Assistant / Process / Stopped'. An operator either distrusts the working chat or looks for a way to 'start' it and finds none here. Nielsen #2 (match the user's words) and #6 (recognition over recall: the control's location must be remembered).",
  "suggested_fix": "Name the thing: e.g. heading 'Background assistant' (or 'Telegram assistant') and a one-line help 'Answers approvals and Telegram while no chat is open. The chat on the left runs on its own.' Add a 'Settings' text button on that row that opens Settings -> Assistant (both call sites already pass `assistant={<AssistantSettings />}`).",
  "evidence": "Screenshots t14-1/t14-2/t14-6 (800x600, side panel top): 'Assistant', 'Process', 'Stopped', badge 'stopped' while the transcript shows completed tool calls. Base AssistantView had 'Read-only. Chat, settings and rights editing arrive in a later phase.' above the same rows; head AssistantStatus has no equivalent line. AssistantStatus.tsx doc comment: 'Process control and settings live in Settings -> Assistant.' Plan.md item 3 chose to show 'process, sessions, pending' in the side section (deliberate); the finding is the label and the missing route, not the choice to show it.",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-side-status-process-label",
  "global_id": "flow541-assistant-chat-r1#F-039"
 },
 {
  "id": "F-040",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/AssistantStatus.tsx",
  "quote": "<Badge tone={status.running ? \"ok\" : \"neutral\"}>{status.running ? \"running\" : \"stopped\"}</Badge>",
  "problem": "The status column reuses `.settings-row` (flex, flex-wrap: wrap, gap 16px) with `.settings-row-text { flex: 1 1 220px }`. The `.assistant-layout` column is 320px wide. Subtract the 1px inline-start border and the body's 12px padding on each side: each row's border box is 295px. Subtract the row's 16px padding on each side and its 1px border on each side: the content box is 261px. The text item's 220px basis plus the 16px gap leaves 25px. Every badge is wider than 25px, so the badge always wraps onto a line of its own under the text. This happens in the Process row, in every Sessions row and in every Pending row.",
  "impact": "Every row in the status column is one badge line taller than it needs to be. The Process row reads 'Stopped' and then, on its own line, a 'stopped' badge. With several sessions the column needs about a third more scrolling. The defect is cosmetic: nothing is clipped.",
  "suggested_fix": "Scope it to the side column in styles/assistant.css, for example `.assistant-side .settings-row { flex-wrap: nowrap; gap: var(--sp-2); } .assistant-side .settings-row-text { flex: 1 1 0; }`. The badge (a kit component, 18px high) then sits at the end of the text. The settings panel keeps its wrapping rule.",
  "evidence": "The CSS at head: styles.css `.settings-row { display: flex; flex-wrap: wrap; ... gap: var(--sp-4); padding: var(--sp-3) var(--sp-4); border: 1px solid var(--border) }` and `.settings-row-text { flex: 1 1 220px; min-width: 0; }`; assistant.css `grid-template-columns: minmax(0, 1fr) 320px`, `.assistant-side { border-inline-start: 1px solid var(--border) }`, `.assistant-side-body { ... padding: var(--sp-3) }`; tokens.css `--sp-3` 12px, `--sp-4` 16px. Screenshots t14-1-chat-connected.jpg and t14-2-projects-list.jpg (Desktop dev:browser, stated 800x600, two-column layout) both show this: the 'stopped' badge sits on its own line under 'Process / Stopped', and each '0 pending' badge sits on its own line under the session's path line. The geometry comes from the screenshots plus the arithmetic above. No probe read computed widths.",
  "confidence": "high",
  "reviewer": "review-layout",
  "dedupe_key": "assistant-status-badge-wraps-320-column",
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/AssistantStatus.tsx: Process row Badge (running/stopped)",
    "apps/desktop/src/assistant/AssistantStatus.tsx: Sessions row Badge ({s.pendingCount} pending)",
    "apps/desktop/src/assistant/AssistantStatus.tsx: Pending row Badge ({p.status})"
   ],
   "enumeration_method": "Every `.settings-row` that has a sibling after `.settings-row-text` inside `.assistant-side`. AssistantStatus.tsx is the only component rendered there (AssistantView.tsx mounts it alone in the second grid column). Reading it lists three row shapes with a Badge. The Telegram row has no badge and is unaffected."
  },
  "global_id": "flow541-assistant-chat-r1#F-040"
 },
 {
  "id": "F-041",
  "severity": "minor",
  "file": "src/acp/server.ts",
  "line": 488,
  "quote": "return assistantWorkspace ?? requested;",
  "problem": "`storeCwd` routes `session/list`, `_keryx/session_flags` and `_keryx/session_trash` (through `organiseTarget`) to the assistant workspace path, but it never creates the workspace or its `.keryx-root` pin. Only `registry.create`/`registry.load` do that, through `pinnedRoot()` -> `ensureAssistantWorkspace`. `listSessions` and `trashSession` run `resolveProjectRoot(workspace)` (session/store.ts:919, session/paths.ts:28-43). Without the pin, that walks up from `~/.keryx/assistant` to the nearest `.git`. On a home directory that is a git work tree, which is the case the pin exists for (assistant-profile.test.ts gitHome), the root is `~`.",
  "impact": "Trigger: a fresh machine, so `~/.keryx/assistant` does not exist yet, with `~` a git work tree such as a dotfiles repo. A `--profile assistant` client sends `session/list` before its first `session/new`. The reply lists the sessions keyed at `~` (keryx shell sessions started in the home directory) as the assistant's own. A `session/load` of one of them then answers 'Unknown ACP session', because load pins first. A `_keryx/session_trash` with such an id would trash a session of the home project. Keryx Desktop's chat does not send `session/list` or the organise requests (apps/desktop/src/assistant has none), so no in-repo client reaches this. It is minor for that reason.",
  "suggested_fix": "Make the pinned lookup go through the pin: `function storeCwd(requested) { return assistantWorkspace !== undefined ? ensureAssistantWorkspace(assistantWorkspace) : requested; }`. Alternatively, answer `session/list` with `[]` and refuse the organise requests while the workspace has no pin. Add a test to assistant-profile.test.ts that calls `session/list` before `session/new` under a git home.",
  "evidence": "src/acp/server.ts:487-489 (storeCwd), 3717 (session/list), 3750 (organiseTarget, used by handleSessionFlags at 3794 and handleSessionTrash at 3831); src/acp/session.ts rootFor -> pinnedRoot only on create/load; src/session/paths.ts:28-43 walks up to `.git` or the pin; src/session/store.ts:918-940. The test `--profile assistant binds every session to the workspace` calls session/new before session/list, so the order is not covered. Related but distinct: review-architecture w4 filed storeCwd not being applied at `_keryx/routing/set` and `_keryx/hub_session_pull`. This finding is about the sites it is applied at, before the pin exists.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-storecwd-before-pin",
  "global_id": "flow541-assistant-chat-r1#F-041"
 },
 {
  "id": "F-042",
  "severity": "minor",
  "file": "src/assistant/callbacks.ts",
  "line": 408,
  "quote": "report.settledInChat = await closeSettledInChat();",
  "problem": "`SweepReport` gains `settledInChat`, and `sweep()` fills it on every tick. Its only production caller is src/assistant/process.ts:263 (`const swept = await telegram.started.handler.sweep();`). That caller copies `swept.expired` into `tick.telegram` (lines 267 and 272) and never reads `swept.settledInChat`. The field is read only by chat-relay.test.ts.",
  "impact": "No wrong state results: the messages are still edited. But the tick an operator or a log sees (`onTick`, the process's telegram tick) never says that a relayed message was closed because the chat answered it. An edit that keeps failing therefore shows up only as `edit-failed` events, with no record of which rows the sweep handled. This is a dead field, so it is minor under the rubric.",
  "suggested_fix": "Put it next to `expired` in the tick: `...(swept.settledInChat.length === 0 ? {} : { settledInChat: swept.settledInChat })` in both arms at process.ts:265-273, and add the optional field to the `AssistantTick` telegram type. Or drop the field from `SweepReport` and have the tests assert on the message state alone.",
  "evidence": "src/assistant/callbacks.ts:191-196 (the SweepReport field), 400-418 (sweep); src/assistant/process.ts:263-273 (the only caller; it reads `swept.expired` only). `keryx ctx rg \"sweep\\(\" src/assistant --glob '!*.test.*'` finds that one call site.",
  "class_scope": {
   "sites": [
    "src/assistant/process.ts:263"
   ],
   "enumeration_method": "keryx ctx rg for `sweep(` across src/assistant excluding tests: one production caller, which reads only `expired`"
  },
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-sweep-settledinchat-unread",
  "global_id": "flow541-assistant-chat-r1#F-042"
 },
 {
  "id": "F-043",
  "severity": "minor",
  "file": "src/acp/assistant-workspace.ts",
  "quote": "  mkdirSync(path.dirname(dir), { recursive: true });",
  "problem": "ensureAssistantWorkspace creates the parent ~/.keryx with the umask-dependent default mode. On EEXIST it accepts any directory statSync reports, which means it follows a symlink, checks no owner and does not tighten the mode. Its own doc says: 'An existing directory is kept as it is.' This is the class config-dir.ts ensureKeryxSubdir documents and fixes (mkdirSync's mode applies only at creation).",
  "impact": "Precondition not shown in code: a host with umask 002 and a shared group, where ~/.keryx is created by this line. On such a host a group member can swap ~/.keryx/assistant for a directory or symlink of their own. The assistant session binds to it as its root and reads project-level config from it, such as .keryx/sandbox-policy.json allowedDomains, while holding the unconfined shell_exec (extends assistant-profile-shell-exec-unconfined). A workspace already created with a loose mode stays loose.",
  "suggested_fix": "Create the parent with mode 0o700 and chmod it, or refuse it when group- or world-writable. lstat the workspace: refuse a symlink, refuse a uid other than process.getuid(), and chmodSync(dir, 0o700) on an existing directory. Pin it with a umask-002 test in the style of config-dir.permissions.test.ts.",
  "evidence": "src/acp/assistant-workspace.ts:21-34. src/lib/config-dir.ts:297-329 (ensureKeryxSubdir walks and chmods every existing level). src/lib/project-sandbox-policy.ts:39-41,93-100 (root-relative policy read).",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "assistant-workspace-adopted-without-owner-mode-check",
  "class_scope": {
   "sites": [
    "src/acp/assistant-workspace.ts:24",
    "src/acp/assistant-workspace.ts:26-33"
   ],
   "enumeration_method": "keryx ctx rg 'ensureAssistantWorkspace|assistantWorkspaceDir' src: the only creator of the workspace is assistant-workspace.ts, called from server.ts:483 (pinnedRoot). The decider's own directory goes through ensureKeryxSubdir and is not affected."
  },
  "global_id": "flow541-assistant-chat-r1#F-043"
 },
 {
  "id": "F-044",
  "severity": "minor",
  "file": "src/acp/server.ts",
  "line": 483,
  "quote": "...(assistantWorkspace !== undefined ? { pinnedRoot: () => ensureAssistantWorkspace(assistantWorkspace) } : {}),",
  "problem": "`ensureAssistantWorkspace` returns `dir` exactly as it was given, and `AcpSessionRegistry.create` stores that as `state.resolvedRoot`. `assistantWorkspaceDir()` joins `KERYX_HOME` without resolving it. If `KERYX_HOME` is relative, for example a literal `~/kx` set by a launcher that does not expand it, `resolvedRoot` is relative. `loadHeldSession` compares `resolveProjectRoot(storeCwd(cwd))` against it, and that is always absolute (`path.resolve`), so the comparison fails.",
  "impact": "With a relative KERYX_HOME, a `session/load` of the chat's own held session is refused as 'Unknown ACP session: <id>'. That is the path Desktop's chat takes when a view re-attaches to a running process (assistant_chat.rs:350, 'initialize again and session/load the chat's session'). The session's roster `root` is also relative, so it moves with the process cwd.",
  "suggested_fix": "Resolve the path once: `const assistantWorkspace = profile === \"assistant\" ? path.resolve(options.assistantWorkspace ?? assistantWorkspaceDir()) : undefined;`. Or have `ensureAssistantWorkspace` return `path.resolve(dir)`.",
  "evidence": "src/acp/server.ts:476, 483, 4111 (`if (resolveProjectRoot(storeCwd(cwd)) !== state.resolvedRoot)`); src/acp/assistant-workspace.ts returns `dir` as given; src/lib/keryx-home.ts:16-20, 40-41 (no path.resolve); src/session/paths.ts:29 (`path.resolve(cwd)`).",
  "confidence": "medium",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-workspace-unresolved-root",
  "global_id": "flow541-assistant-chat-r1#F-044"
 },
 {
  "id": "F-045",
  "severity": "minor",
  "file": "src/session/paths.ts",
  "quote": "    if (existsSync(path.join(dir, \".git\")) || existsSync(path.join(dir, PROJECT_ROOT_PIN_FILE))) {",
  "problem": "The .keryx-root pin is honoured only by session/paths.ts resolveProjectRoot. src/lib/contained-path.ts resolveProjectRoot (`if (existsSync(path.join(current, \".metaproject\")) || existsSync(path.join(current, \".git\"))) {`) ignores it. When ~ is a git work tree, the exact trigger the pin exists for, every contained-path consumer resolves the assistant session (cwd ~/.keryx/assistant) to ~, not to the workspace. Those consumers are spawn_subagent's linked-projects lookup (spawn-subagent-tool.ts:1562), the security policy, HMAC and state root (security/config.ts:118), the routine-trust git-read boundary (trust-routine-command.ts:408), and security.scan containment (mcp/tools.ts:799, security/read-source.ts:44). assistant-workspace.ts claims every tool agrees on the workspace as the root; it does not.",
  "impact": "With a git home, the assistant chat's linked projects, security policy and data root, and routine-trust confinement cover the whole home repository rather than its workspace. Its security state is read from or written under ~/.metaproject. The trigger is named, but the targets are operator-owned data and no attacker vector is shown, so this is a root mismatch, not an exploit.",
  "suggested_fix": "Use one resolver, or make lib/contained-path.ts resolveProjectRoot stop at PROJECT_ROOT_PIN_FILE at the same level as .git and .metaproject. Add a test that runs both resolvers from a pinned directory under a git parent and expects the same root.",
  "evidence": "src/session/paths.ts:33 (pin read). src/lib/contained-path.ts:39-51 (no pin). Imports of the contained-path resolver: spawn-subagent-tool.ts:7, security/config.ts:3, mcp/tools.ts:15, security/read-source.ts:23, linked-projects.ts:15, trust-routine-command.ts:19. src/acp/assistant-workspace.ts:5-7 (claim of agreement). keryx ctx rg 'import.*resolveProjectRoot' src.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "keryx-root-pin-ignored-by-contained-path-resolver",
  "class_scope": {
   "sites": [
    "src/harness/tool/builtin/spawn-subagent-tool.ts:1562",
    "src/harness/tool/builtin/spawn-subagent-tool.ts:1595",
    "src/security/config.ts:118",
    "src/lib/trust-routine-command.ts:252",
    "src/lib/trust-routine-command.ts:408",
    "src/mcp/tools.ts:799",
    "src/security/read-source.ts:44",
    "src/lib/linked-projects.ts:418"
   ],
   "enumeration_method": "keryx ctx rg 'import.*resolveProjectRoot' src (excluding tests), split by source module. Listed: the contained-path importers reachable from an ACP shell-behaviour session's tools or security layer. Review/CLI-only importers (review-*.ts, ctx.ts, doctor.ts, bundle.ts) are not reachable from the assistant session and are left out."
  },
  "global_id": "flow541-assistant-chat-r1#F-045"
 },
 {
  "id": "F-046",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/settings/SettingsField.tsx",
  "quote": "      {hint ? <span className=\"field-hint\" id={hintId}>{hint}</span> : null}\n      {error ? <span className=\"field-error\" role=\"alert\" id={errorId}>{error}</span> : null}",
  "problem": "SettingsField puts the hint and the error after the `<label className=\"field\">`, inside a classless `<div>`. In the sibling pattern (ProvidersDialog.tsx:486-495) they sit inside the label, so `.field`'s grid (`gap: 6px`) stacks them 6px under the control. Here they fall out of that grid, which has two effects. (1) Spacing: the hint starts after the label's `margin: 0 0 var(--sp-3)` (12px), and the next field starts after `.settings-group`'s `gap: var(--sp-3)` (12px). The hint is therefore as close to the next field's label as to its own input. (2) Flow: `.field-hint` and `.field-error` set no `display` (components.css:78-80), so both are inline spans in one line box, with no whitespace between them in the JSX.",
  "impact": "Every field of Settings \u2192 Assistant (Bot token, Chat id, Allowed user ids, Topic name, Triage tier, Judgement tier, Deadline) shows help text that reads as belonging equally to the field below it. In the refusal state of ModelTimingSection and TelegramSection, a refused field keeps its edit, so `changed(key)` stays true. The hint then reads `Saved: \u2026` and renders on the same line as the error, glued together, e.g. `Saved: not setChat id: \u2026` (muted and danger colours, no separator).",
  "suggested_fix": "Keep the hint and the error outside the label (that keeps them out of the accessible name) but give them a grid. For example, make the wrapper `<div className=\"settings-field\">` with `.settings-field { display: grid; gap: 6px; }` and set `.settings-field > .field { margin: 0; }`, the same move `.field-row .field { margin: 0; }` makes. Hint and error then each take a 6px-spaced row under the control.",
  "evidence": "CSS arithmetic from the declared rules: components.css:76 `.field { display: grid; gap: 6px; margin: 0 0 var(--sp-3); }`, styles.css:773 `.settings-group { display: grid; gap: var(--sp-3); }`, tokens.css:21 `--sp-3: 12px`. That gives input bottom \u2192 hint 12px and hint \u2192 next label 12px. In the sibling pattern it is 6px and 12px. Rendered check: screenshot t14-8-settings-telegram-saved.jpg (Desktop dev:browser, WebKit, downscaled). In image pixels, Chat id input bottom \u2192 hint text top \u224813px and hint text bottom \u2192 \"Allowed user ids\" label top \u224813px. The 1:1 ratio does not depend on the unknown scale. The inline run-together in the refusal state follows from the markup and the missing `display` rule. No screenshot of the error state exists, so that half is unverified. Settle with `bun run dev:browser` at 800x600, Settings \u2192 Assistant, enter chat id `0x`, Save Telegram, then read the rects of `.field-hint` and `.field-error` in that field: same `top` means one line.",
  "confidence": "medium",
  "reviewer": "review-layout",
  "dedupe_key": "settings-field-hint-error-outside-field-grid",
  "global_id": "flow541-assistant-chat-r1#F-046"
 },
 {
  "id": "F-047",
  "severity": "minor",
  "file": "src/lib/config-dir.ts",
  "line": 496,
  "quote": "      chmodSync(temporary, 0o444);",
  "problem": "writeReadOnlyFileAtomic copies writeOwnerOnlyFileAtomic's `if (process.platform !== \"win32\")` guard around its chmod. Its doc comment promises a file that carries 'NO write bit (mode 0444)', but on win32 the file is written with no read-only attribute. Node then reports such a file as mode 0o666. `loadRights` refuses any file with `(mode & 0o222) !== 0` (rights.ts:154), with reason `writable`. So on Windows, every `keryx assistant rights set` replaces rights.json, fails the read-back at rights-write.ts:78, and leaves a rights file the decider refuses on every request.",
  "evidence": "config-dir.ts:491-498 (the chmod is skipped on win32). rights.ts:146-155 (statSync mode, then the write-bit refusal, no platform exception). rights-write.ts:72-78 (write, then loadRights, then write-failed). On win32 Node's fs.chmodSync maps a mode without the owner write bit to the read-only attribute, so it is not a no-op there. The guard was copied from the 0600 writer, where chmod is meaningless on Windows. Note: if the chmod runs on win32, the next `rights set` must clear the attribute on the destination first, because rename over a read-only file fails with EPERM on Windows. I found no Windows job in .github/workflows, so whether Windows is a supported target for the assistant is not established. Hence minor, confidence medium.",
  "impact": "On Windows the AC8 path ('an accepted file is written with no write bit ... and the decider loads it') never holds. The operator's rights file is always refused as writable, and the CLI reports the failure with the wrong wording (F-001).",
  "suggested_fix": "Either declare the assistant rights file POSIX-only (refuse `rights set` on win32 with a named message, and say so in the help), or support win32: chmod the temporary file to 0o444 on every platform; on win32 `chmodSync(file, 0o644)` the existing destination (ignoring ENOENT) just before the rename; restore it if the rename fails. Add a win32-guarded test, or a comment naming the platform decision.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "dedupe_key": "write-readonly-atomic-win32-keeps-write-bit",
  "global_id": "flow541-assistant-chat-r1#F-047"
 },
 {
  "id": "F-048",
  "severity": "minor",
  "file": ".metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/journal.md",
  "quote": "Concern kept for review: `REQUEST_CLASSES` and `FLOOR_CLASSES` are copied into `rightsDraft.ts`; the CLI validates every save.",
  "problem": "The journal leaves open a cross-boundary copy of a core domain constant. apps/desktop/src/assistant/settings/rightsDraft.ts:22 and :37 redefine REQUEST_CLASSES and FLOOR_CLASSES from src/assistant/types.ts:10 and :27. The CLI's `rights show --json` view (src/commands/assistant.ts:399, :445) already exports `floorClasses`, which Desktop prefers, but it does not export the request-class list. Desktop therefore owns its own copy of that list, and no test compares the copy with the core list. rightsDraft.test.ts imports only rightsDraft, and no test or script references src/assistant/types from Desktop.",
  "impact": "Trigger: a request class is added to or reordered in src/assistant/types.ts. Outcome: the Desktop rights editor neither lists nor orders it until someone edits the copy by hand; classesNamedIn surfaces it only once a rights file already names it. No test fails. The CLI still validates every save, so the result is an incomplete editor, not a wrong rights file.",
  "suggested_fix": "Add `requestClasses: [...REQUEST_CLASSES]` to the `rights show --json` view beside `floorClasses`, have rightsDraft.classOrder take it from the view, and keep the local copy only as the fallback for an unusable file. Alternatively, add a test that reads src/assistant/types.ts and asserts both lists equal the Desktop copy.",
  "evidence": "keryx ctx rg REQUEST_CLASSES|FLOOR_CLASSES over apps/desktop/src and src/assistant: the only Desktop definitions are rightsDraft.ts:22 and :37, whose comments say \"mirrors ... src/assistant/types.ts\". keryx ctx rg floorClasses|requestClasses: the view type has floorClasses only (src/commands/assistant.ts:399; apps/desktop/src/platform/assistant.ts:174). The code sites are in slice-04; this finding is anchored to the journal because the journal records the decision as open for review. If the slice-04 reviewer files the same defect, merge into theirs.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-048"
 },
 {
  "id": "F-049",
  "severity": "minor",
  "file": "apps/desktop/src-tauri/src/bridge.rs",
  "line": 604,
  "quote": "Route::Assistant => crate::assistant_chat::agent_line(&emit_app, line),",
  "problem": "Inverted dependency and a new module cycle. bridge.rs is the shared host that spawns and routes every keryx process. Before this change, spawn_bridge knew only a webview label. It now names a feature module. The Route::Assistant arms call crate::assistant_chat::agent_line, agent_error and agent_exited (bridge.rs:604, :612, :619). bridge.rs also carries the assistant feature's launch spec: ASSISTANT_ACP_ARGS (:492), AssistantLaunch, assistant_launch (:509), launch_assistant (:530) and create_private_dir. assistant_chat.rs imports bridge back (assistant_chat.rs:38 `use crate::bridge::{self, AppState, ExitPayload, StartInfo};`) and calls bridge::launch_assistant. The change widened visibility only so the feature could reach in: session became pub(crate) (:285) and ExitPayload became pub(crate) (:311). StartInfo's fields stay private, which is why the assistant launch could not live in assistant_chat.rs.",
  "impact": "No defect today; Rust compiles intra-crate cycles. The cost is structural. Each further app-wide channel would add a Route variant and another feature callback inside spawn_bridge. Assistant launch policy (bundled-only, workspace, PATH) would also be edited in the process host instead of the feature. Rated minor under clean-architecture.mdc Review severities: cross-module coupling or a circular import with no named runtime defect.",
  "suggested_fix": "Give spawn_bridge a feature-neutral sink so bridge never names assistant_chat. For example, use `enum Route { View(String), Sink(Arc<dyn Fn(&AppHandle, &Arc<AcpProcess>, ProcessEvent) + Send + Sync>) }`, or expose `pub(crate) fn spawn_with_sink(...)`. Add a `StartInfo::bundled(program, log_path)` constructor. Then move ASSISTANT_ACP_ARGS, AssistantLaunch, assistant_launch, launch_assistant and create_private_dir into assistant_chat.rs, which passes its own agent_line/agent_error/agent_exited as the sink. The dependency then runs one way, assistant_chat -> bridge. The existing bridge.rs tests for assistant_launch move with it unchanged.",
  "evidence": "keryx ctx rg 'crate::' apps/desktop/src-tauri/src/bridge.rs lists 12 references. The only references to a feature module that receives callbacks are the three assistant_chat lines (604, 612, 619). The other references are to helpers bridge uses: fs, locator, process, projects, settings, shellenv, version, ssh, ssh_workspace. keryx ctx rg 'crate::bridge' in assistant_chat.rs gives :38. The bridge <-> projects cycle was already there (bridge.rs:12 `use crate::projects;` with projects.rs:540/551/648 calling bridge::AppState), so this is not the crate's first cycle. It is the first callback from the process router into a feature.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "class_scope": {
   "sites": [
    "apps/desktop/src-tauri/src/bridge.rs:604",
    "apps/desktop/src-tauri/src/bridge.rs:612",
    "apps/desktop/src-tauri/src/bridge.rs:619",
    "apps/desktop/src-tauri/src/bridge.rs:492",
    "apps/desktop/src-tauri/src/bridge.rs:509",
    "apps/desktop/src-tauri/src/bridge.rs:530",
    "apps/desktop/src-tauri/src/assistant_chat.rs:38"
   ],
   "enumeration_method": "keryx ctx rg 'crate::' over bridge.rs (12 hits, 3 into assistant_chat), plus keryx ctx rg for the assistant launch symbols in bridge.rs and for 'crate::bridge' in assistant_chat.rs"
  },
  "global_id": "flow541-assistant-chat-r1#F-049"
 },
 {
  "id": "F-050",
  "severity": "minor",
  "file": "apps/desktop/dev/bridge.ts",
  "line": 711,
  "quote": "if (!text.trim()) return { opened: false, reason: \"invalid: the text is empty\" };",
  "problem": "This change copies into dev/bridge.ts the Rust host's input contract for the assistant: check_send in assistant_chat.rs, and settings_call/word/user_list/redact in assistant.rs. The copy has no test or shared fixture tying it to the Rust side, and it has already drifted. Surfaces x checks: send_to_project text size: Rust refuses over 256 KiB (assistant_chat.rs:210 `if text.len() > MAX_SEND_TEXT_BYTES {`); dev bridge = missing. Settings word and token control characters: Rust `char::is_control` (C0, DEL and C1 U+0080-U+009F); dev bridge `/[\\u0000-\\u001f\\u007f]/` (bridge.ts:763 and the token check) = looser. Length caps: Rust counts UTF-8 bytes (`len()`), the dev bridge counts UTF-16 units (`.length`) = looser for non-ASCII. Absolute path, empty text, `--` prefix, user/chat id checks: same. Nothing downstream bounds the text either. src/acp/assistant-tools.ts:88 checks only for a non-empty string, and apps/desktop/src/assistant/sendToProject.ts has no size check, so the Rust host is the only bound.",
  "impact": "Trigger: in browser dev mode, the assistant sends a text larger than 256 KiB, or a settings value with a C1 control character. Outcome: the dev bridge delivers or runs what the native app refuses with `invalid:`. A behaviour or UI test run against the dev bridge then passes where the shipped app fails. The next change to either table will drift again without notice. Dev-only, so minor.",
  "suggested_fix": "Add the bound to assistantSendToProject (`if (new TextEncoder().encode(text).length > 256 * 1024) return { opened: false, reason: \"invalid: the text is larger than 256 KiB\" };`). Widen the dev control class to `/[\\u0000-\\u001f\\u007f-\\u009f]/`. To stop further drift, move the limits and the argv table into one small shared TS module (for example apps/desktop/dev/assistantContract.ts) with a test that asserts the same argv and refusal cases the Rust tests assert (assistant_settings_actions_build_fixed_argv, assistant_settings_refuse_flags_and_bad_ids_before_running, assistant_send_checks_the_project_path_and_text_before_opening_anything).",
  "evidence": "keryx ctx rg for MAX_SEND_TEXT|256 * 1024|assistantSettingsCall|redactAssistantOutput over apps/desktop and src/acp: 256 * 1024 appears in bridge.ts only for the rights document (:796) and never for the send text. assistantSettingsCall and redactAssistantOutput have no test referencing them; ls apps/desktop/dev shows only chatAttachments.test.ts. The surface x check matrix comes from reading assistant.rs settings_call/word/user_list and assistant_chat.rs check_send against bridge.ts:706-805.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-050"
 },
 {
  "id": "F-051",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/settings/rightsDraft.ts",
  "line": 22,
  "quote": "export const REQUEST_CLASSES = [",
  "problem": "The assistant's keryx <-> Desktop contract is re-declared by hand on the Desktop side instead of being imported from one shared contract module. Desktop already imports its other ACP extension contracts from root src: useAcpSession.ts:4 imports SIDE_QUESTION_METHOD from src/acp/side-question-contract, App.tsx:5 imports SESSION_REVIEWS_METHOD from src/acp/session-reviews-contract, and issues/metaproject import src/integrations/*-contract. This change adds five hand-copied mirrors and no shared module. (1) rightsDraft.ts:22 REQUEST_CLASSES and :37 FLOOR_CLASSES copy src/assistant/types.ts:10 and :27. (2) sendToProject.ts:21 SEND_TO_PROJECT_METHOD copies src/acp/profile.ts:178. (3) sendToProject.ts:24 ASSISTANT_CLIENT_META copies src/acp/assistant-tools.ts:27 ASSISTANT_SEND_TO_PROJECT_CAPABILITY, and SendToProjectParams copies SendToProjectRequest (:41). (4) assistantChatModel.ts:40 SHELL_BEHAVIOUR_PROFILES copies the rule of src/acp/profile.ts:40 isShellBehaviourProfile. (5) settings/api.ts:28 adds `tokenSet` to the status view in a feature module rather than in platform/assistant.ts, mirroring src/assistant/display.ts:49. The comments say \"mirrors ...\", and no test ties any copy to its source.",
  "impact": "No defect today: every copy matches its source at head. The cost is structural. Suppose a request class is added or reordered, the method or capability flag is renamed, or a profile joins shell behaviour. Desktop then silently lists the wrong rights rows, stops advertising or answering send_to_project, or reads a working keryx as 'tooOld', and no test fails. The CLI still validates rights saves, so the rights case degrades to an incomplete editor, not a wrong file. Rated minor under clean-architecture.mdc Review severities: cross-module coupling with no named runtime defect.",
  "suggested_fix": "src/assistant/types.ts has no imports, so rightsDraft.ts can import REQUEST_CLASSES and FLOOR_CLASSES from \"../../../../../src/assistant/types\" today and delete its copies. Keep the view's floorClasses as the runtime source, as now. For the ACP side, add a pure src/acp/assistant-chat-contract.ts on the side-question-contract model. It would hold SEND_TO_PROJECT_METHOD, ASSISTANT_SEND_TO_PROJECT_CAPABILITY, the SendToProjectRequest/answer shapes and the shell-behaviour profile list. src/acp/profile.ts and assistant-tools.ts import it, and Desktop's sendToProject.ts, assistantChatModel.ts and platform/assistant.ts import it too. Move `tokenSet?: boolean` onto AssistantStatusView in platform/assistant.ts. This finding supersedes wave-1 F-001 (anchored to the journal), which asked to be merged into the slice-04 finding.",
  "evidence": "keryx ctx rg REQUEST_CLASSES|FLOOR_CLASSES over apps, src, tests and scripts: Desktop defines them only at rightsDraft.ts:22/:37, and no Desktop test imports src/assistant/types. keryx ctx rg send_to_project|assistantSendToProject|isShellBehaviourProfile over src: the agent side defines them at profile.ts:40/:178 and assistant-tools.ts:27/:41. keryx ctx rg 'from \"(../){3,}src/' over apps/desktop/src lists the existing shared-contract imports (side-question-contract, session-reviews-contract, issues-contract, metaproject-explorer-contract, review/*). keryx ctx rg '^import' src/assistant/types.ts returns nothing, so it is importable from Desktop. keryx ctx rg tokenSet: producer src/assistant/display.ts:49/:95, consumer type settings/api.ts:28, platform type AssistantStatusView without it.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/settings/rightsDraft.ts:22",
    "apps/desktop/src/assistant/settings/rightsDraft.ts:37",
    "apps/desktop/src/assistant/sendToProject.ts:21",
    "apps/desktop/src/assistant/sendToProject.ts:24",
    "apps/desktop/src/assistant/assistantChatModel.ts:40",
    "apps/desktop/src/assistant/settings/api.ts:28",
    "apps/desktop/src/platform/assistant.ts:84"
   ],
   "enumeration_method": "keryx ctx rg for each agent-side contract symbol (REQUEST_CLASSES, FLOOR_CLASSES, send_to_project, assistantSendToProject, isShellBehaviourProfile, tokenSet) over src and apps/desktop/src, keeping every Desktop re-declaration; plus the 'mirrors' comments in slice-04"
  },
  "global_id": "flow541-assistant-chat-r1#F-051"
 },
 {
  "id": "F-052",
  "severity": "minor",
  "file": "src/acp/server.ts",
  "line": 487,
  "quote": "function storeCwd(requested: string): string {",
  "problem": "The assistant profile's rule that every session is bound to the workspace whatever `cwd` the client sends is not applied at one boundary. It is threaded into individual handlers: AcpSessionRegistry.rootFor (session.ts:128-129, via pinnedRoot from server.ts:483), and storeCwd (server.ts:487-488) at session/list (3717), the organise requests (3750) and loadHeldSession (4111). The profile inherits every shell extension through the open predicate `isShellBehaviourProfile` (profile.ts:41, `return profile !== \"editor\";`). That includes four advertised requests (profile.ts:232-235) whose handlers live in other modules and take the client's cwd unpinned. `_keryx/hub_sessions` connects the Hub library for resolveProjectRoot(cwd) (hub-sessions.ts:258). `_keryx/hub_session_pull` restores into `sourceCwd: cwd` (hub-sessions.ts:295, :319). `_keryx/routing/get|set` read and write the project routing file at resolve(cwd) or process.cwd() (shell-routing.ts:42-47, harness/routing/settings.ts:123, :195). The session layer now has two root policies: the pinned one inside server.ts/session.ts, and the client's cwd everywhere else.",
  "impact": "Trigger: a `--profile assistant` client calls `_keryx/routing/set` or `_keryx/hub_session_pull`. Desktop's chat sends cwd \"~/.keryx/assistant\" literally (apps/desktop/src/assistant/assistantChatModel.ts:13). Outcome: routing resolves that tilde path against the process cwd and writes tier settings to a directory the assistant's turns never read. A pull refuses the non-absolute cwd, or, given an absolute one, writes the restored session into another project's store, where the pinned session/load cannot find it. No shipping Desktop path calls these requests from the assistant chat today (apps/desktop/src/assistant has no hub_session or routing call), so the cost is structural: every new cwd-taking shell extension must remember storeCwd, and the type system does not say so.",
  "suggested_fix": "Make the pin a single boundary. Give the server one `rootFor(cwd)` (the pinned workspace, or resolveProjectRoot(cwd)), and pass it to AcpSessionRegistry instead of pinnedRoot and to createHubSessionsHandlers and createRoutingHandlers as a host function, replacing their own resolveProjectRoot(cwd)/resolve(cwd). Alternatively, if the assistant chat should not offer Hub restore or per-project routing at all, replace `profile !== \"editor\"` with an explicit per-profile extension list and leave hub_sessions, hub_session_pull and routing get/set out of the assistant profile's list and wiring.",
  "evidence": "keryx ctx rg for client-cwd reads in src/acp (requireCwd, obj[\"cwd\"], requireStringField(..., \"cwd\")) outside tests: server.ts:2261 (session/new -> registry.create, pinned), :3713 and :3746 (storeCwd), :4000 (session/load -> registry.load, pinned), hub-sessions.ts:168 (used at :275 and :295, unpinned), shell-routing.ts:42 (unpinned), child-channel-gate-codex.ts:106 (a child's own cwd, not a session root, so out of class). The handlers are created under `shellProfile` (server.ts:4200 hubSessions, :4234 routing), and shellProfile is isShellBehaviourProfile(profile) (server.ts:475).",
  "confidence": "high",
  "reviewer": "review-architecture",
  "class_scope": {
   "sites": [
    "src/acp/hub-sessions.ts:258",
    "src/acp/hub-sessions.ts:319",
    "src/acp/shell-routing.ts:47"
   ],
   "enumeration_method": "keryx ctx rg over src/acp (tests excluded) for every handler that reads a client cwd: requireCwd(, obj[\"cwd\"], [\"cwd\"], requireStringField(obj, \"cwd\"; 8 hits, 5 pinned via registry/storeCwd, 1 out of class (child-channel-gate-codex: a child process cwd), 3 unpinned listed here"
  },
  "global_id": "flow541-assistant-chat-r1#F-052"
 },
 {
  "id": "F-053",
  "severity": "minor",
  "reviewer": "review-architecture",
  "file": "src/assistant/process.ts",
  "line": 328,
  "quote": "export function assistantRelayAvailable(dir?: string, isAlive: (pid: number) => boolean = processIsAlive): boolean {",
  "problem": "Dependency direction / module boundary: the relay probe is placed in the assistant daemon's lifecycle module, and the session-side seam src/acp/assistant-leg.ts:44 now imports it (`import { assistantRelayAvailable } from \"../assistant/process\";`). At base (2fb767a16) assistant-leg imported only answer-provider, broker, classifier, escalation, journal and types; process.ts is the runner (child_process spawn, pid/lock writes, startTelegramPoller from callbacks.ts, escalatePending, session-feed over bus/session/store/project-registry).",
  "evidence": "keryx ctx run -- git show 2fb767a16c6c:src/acp/assistant-leg.ts shows no ../assistant/process import; head src/acp/assistant-leg.ts:44 adds it; src/assistant/process.ts:23-37 imports node:child_process, ./callbacks (UpdatePoller), ./escalation, ./session-feed (../bus/presence, ../session/store, ../lib/project-registry), ./telegram-config (../remote/bot-api-http). src/acp/server.ts:21 imports assistant-leg, so every ACP session process loads that graph. The probe itself only needs runningPid (assistantPidPath + readPid) and telegramStatus. No cycle back into src/acp was found (keryx ctx rg over those modules: 0 matches).",
  "impact": "Every agent session (the client side of the assistant) now depends on, and loads at import, the daemon's runner, poller and session feed. A future import from any of those modules into src/acp closes a cycle through server.ts; the probe cannot be reused or tested without the whole runner. No concrete runtime defect today.",
  "suggested_fix": "Move the read-only probe (runningPid + assistantRelayAvailable) into a small leaf module beside paths.ts (e.g. src/assistant/presence.ts importing only paths, lib/config-dir and telegram-config's telegramStatus), have process.ts and acp/assistant-leg.ts both import it from there.",
  "confidence": "high",
  "global_id": "flow541-assistant-chat-r1#F-053"
 },
 {
  "id": "F-054",
  "severity": "minor",
  "reviewer": "review-architecture",
  "file": "src/assistant/display.ts",
  "line": 95,
  "quote": "    tokenSet: loadAssistantBotToken(dir).ok,",
  "problem": "Layering: buildStatusView is the view mapper over the assistantStatus snapshot (process.ts), but the new field bypasses that snapshot and calls the secret loader directly from the view module. telegram-config.ts:149 telegramStatus already calls loadAssistantBotToken (line 154) inside the status model; the presence fact belongs there, not in the display builder. The display module now imports a function whose success value is the bot token itself.",
  "evidence": "src/assistant/display.ts:12 `import { loadAssistantBotToken, type TelegramStatus } from \"./telegram-config\";`; display.ts:95 reads it after `await assistantStatus(...)` at line ~90; telegram-config.ts:154 `const token = loadAssistantBotToken(dir);` inside telegramStatus, which is what assistantStatus returns as `telegram`.",
  "impact": "Two reads of the same files at different moments feed one view (telegram and tokenSet can disagree within one status), the view layer gains I/O and a dependency on a secret-returning API, and any other surface built from AssistantStatus (Shell /assistant text) cannot see tokenSet without repeating the read.",
  "suggested_fix": "Add `tokenSet: boolean` to TelegramStatus (computed in telegramStatus before the chat check, from loadAssistantBotToken(dir).ok, never the value) and map it in buildStatusView from status.telegram; drop the loadAssistantBotToken import from display.ts.",
  "confidence": "medium",
  "global_id": "flow541-assistant-chat-r1#F-054"
 },
 {
  "id": "F-055",
  "severity": "minor",
  "reviewer": "review-architecture",
  "file": "src/assistant/config-write.ts",
  "line": 8,
  "quote": "// Only operator commands write here (`keryx assistant config set`, `telegram set-chat|set-users|",
  "problem": "Module boundary stated but not held: the header declares config-write an operator-only writer that the assistant process never uses, yet src/assistant/telegram-config.ts:25 now imports editAssistantConfigFile, and telegram-config is imported by process.ts:36, callbacks.ts:63 and display.ts:12, so the writer is in the daemon's import graph. The telegram block's writers are also split: setAssistantTelegramUsers lives in config-write.ts:110, saveAssistantTelegramConfig (chat + users) stays in telegram-config.ts:193; commands/assistant.ts:27 and :35 import from both. rights-write.ts, the sibling operator writer in this same change, is guarded by a test that pins its only importer (rights-write.test.ts:324-347); config-write has no such guard.",
  "evidence": "keryx ctx rg for saveAssistantTelegramConfig|config-write: the only production caller of saveAssistantTelegramConfig is src/commands/assistant.ts:230; telegram-config.ts:25 `import { editAssistantConfigFile } from \"./config-write\";`.",
  "impact": "The reader module the daemon depends on carries operator-side write code, so the 'never writes config.json' property rests on discipline; the next telegram verb has two plausible homes. No concrete defect today.",
  "suggested_fix": "Move saveAssistantTelegramConfig (and AssistantTelegramInput) into config-write.ts next to setAssistantTelegramUsers, have commands/assistant.ts import it from there, so telegram-config.ts is read-only and no longer imports config-write; optionally extend the rights-write importer guard to config-write (allowed importer: commands/assistant.ts).",
  "confidence": "high",
  "global_id": "flow541-assistant-chat-r1#F-055"
 },
 {
  "id": "F-056",
  "severity": "minor",
  "reviewer": "review-architecture",
  "file": "src/session/paths.ts",
  "line": 33,
  "quote": "if (existsSync(path.join(dir, \".git\")) || existsSync(path.join(dir, PROJECT_ROOT_PIN_FILE))) {",
  "problem": "Module boundary / parallel resolver: the repository has two project-root resolvers, src/session/paths.ts:28 resolveProjectRoot (git toplevel walk) and src/lib/contained-path.ts:39 resolveProjectRoot (nearest .metaproject or .git). The diff teaches the pin file (.keryx-root) to the session one only. src/acp/assistant-workspace.ts:5-7 states the pin makes 'the session store, the lease, hooks and every tool then agree on the workspace as the root', but every caller of the contained-path resolver, and every `git rev-parse --show-toplevel` caller, still walks past the pin to a git home directory, which is exactly the case the pin was added for.",
  "evidence": "keryx ctx rg 'from \"(../)+lib/contained-path\"' src: 37 importers, among them code reachable from an assistant-profile session: src/harness/tool/builtin/spawn-subagent-tool.ts:1562 `readLinkedProjects(resolveProjectRoot(deps.cwd))` and :1595 `checkoutWithoutMetaproject(... resolveProjectRoot(deps.cwd) ...)`; src/mcp/tools.ts:799 `const projectRoot = resolveProjectRoot(cwd);` (security.scan containment root); src/commands/agent-hooks.ts:63-64 resolveHooksProjectRoot (the `keryx hooks` CLI side, whose doc says it must match what a live session resolves). Hooks in the ACP path itself are fine: src/acp/server.ts:1405-1406 passes the pinned resolvedRoot to buildShellHookRuntime directly. The journal's T6 concern (a) accepted the pin to keep 'store key, lease, hooks and slate' on the workspace; it does not cover the second resolver.",
  "impact": "Under a git home directory the assistant session's store root is ~/.keryx/assistant while spawn_subagent's linked-project lookup and metaproject check, and keryx MCP security.scan's containment boundary, use ~ (the whole home repository). No concrete defect demonstrated beyond that disagreement; the cost is that 'the project root' now means three different things depending on which helper a future tool imports, and the workspace module's guarantee is untrue.",
  "suggested_fix": "Put the boundary test in one place: export a single `isProjectBoundary(dir)` (or the pin constant) from src/lib/contained-path.ts and have both resolvers use it, so the pin is honoured by every resolver; or, if the pin must stay session-only, narrow the comment in src/acp/assistant-workspace.ts:5-7 and src/session/paths.ts:15-20 to name what honours it and pass the workspace explicitly to spawn_subagent deps.",
  "confidence": "medium",
  "class_scope": {
   "sites": [
    "src/session/paths.ts:33",
    "src/lib/contained-path.ts:42",
    "src/harness/tool/builtin/spawn-subagent-tool.ts:1562",
    "src/harness/tool/builtin/spawn-subagent-tool.ts:1595",
    "src/mcp/tools.ts:799",
    "src/commands/agent-hooks.ts:64"
   ],
   "enumeration_method": "keryx ctx rg 'export function resolveProjectRoot|show-toplevel' src (2 resolver definitions, 13 git rev-parse sites) and keryx ctx rg over importers of lib/contained-path (37 files); listed are the resolvers and the importers reachable from an ACP shell/assistant session or tied to session hook resolution."
  },
  "global_id": "flow541-assistant-chat-r1#F-056"
 },
 {
  "id": "F-057",
  "severity": "minor",
  "reviewer": "review-architecture",
  "file": "src/commands/assistant.ts",
  "line": 305,
  "quote": "const outcome = loaded.reason.startsWith(\"config.json cannot be read\") ? \"unreadable\" : \"invalid\";",
  "problem": "Cross-module coupling through message text: the CLI verb layer derives the config show outcome (and the exit code 1 vs 2 that Desktop's Settings tab reads) by prefix-matching the prose of src/assistant/config.ts, whose LoadConfigResult is `{ ok: false; reason: string }` with no discriminant. The sibling loader in the same change, src/assistant/rights.ts:132-134 LoadRightsResult, carries a typed `reason: \"writable\" | \"invalid\" | \"unreadable\"` plus `detail`, and runRightsShow uses it directly. The same wording is produced in two modules (config.ts:129 and config-write.ts:47).",
  "evidence": "src/assistant/config.ts:29-31 LoadConfigResult; config.ts:129 `: { ok: false, reason: `config.json cannot be read (${read.reason})` };`; src/commands/assistant.ts:303-305 comment and prefix match; apps/desktop/src/platform/assistant.ts:224 consumes `outcome: \"invalid\" | \"unreadable\"`. Test src/commands/assistant.test.ts 'a config.json that cannot be read is exit 2' pins the current wording.",
  "impact": "Rewording the loader's message silently turns 'unreadable' (exit 2, cannot tell) into 'invalid' (exit 1, a finding) for the CLI and the Desktop tab; the config and rights loaders expose two different failure contracts for the same three-way question.",
  "suggested_fix": "Give LoadConfigResult the rights loader's shape: `{ ok: false; reason: \"invalid\" | \"unreadable\"; detail: string }` (config.ts:129 returns reason \"unreadable\"), and map `loaded.reason` / `loaded.detail` in configShowView without string matching.",
  "confidence": "high",
  "global_id": "flow541-assistant-chat-r1#F-057"
 },
 {
  "id": "F-058",
  "severity": "minor",
  "file": "apps/desktop/dev/bridge.ts",
  "quote": "if (!text.trim()) return { opened: false, reason: \"invalid: the text is empty\" };",
  "problem": "The dev bridge's answer to send_to_project is described as mirroring src-tauri/src/assistant_chat.rs (AC12: each new command has its dev/bridge.ts mirror), but it has no text size cap. The native check_send refuses a text over MAX_SEND_TEXT_BYTES (256 KiB) with `invalid: the text is larger than 256 KiB`; the bridge queues and delivers it.",
  "impact": "Browser dev mode accepts a send that the shipped app refuses, so a live run in dev (AC15 is verified there) can pass a path the native app answers differently. Neither keryx (src/acp/assistant-tools.ts has no length check) nor the client (sendToProject.ts) caps the text, so the difference is reachable. Dev-only: no shipped user gets a wrong result.",
  "suggested_fix": "Add the same check after the empty-text check in assistantSendToProject: `if (new TextEncoder().encode(text).length > 256 * 1024) return { opened: false, reason: \"invalid: the text is larger than 256 KiB\" };` (bytes, like Rust's `text.len()`).",
  "evidence": "Read both implementations at head: assistant_chat.rs:68 `pub const MAX_SEND_TEXT_BYTES: usize = 256 * 1024;` and :210-211 refuse in check_send; dev/bridge.ts:707-712 (assistantSendToProject) checks only isAbsolute and empty text. Searched src/acp/assistant-tools.ts and apps/desktop/src/assistant/sendToProject.ts for any length cap: none. Refute: no upstream guard found.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "diff-vs-description",
  "evidence_kind": "consumer-trace",
  "global_id": "flow541-assistant-chat-r1#F-058"
 },
 {
  "id": "F-059",
  "severity": "minor",
  "file": "apps/desktop/dev/bridge.ts",
  "quote": "return join(home, \".keryx\", \"assistant\");",
  "problem": "assistantWorkspace() re-derives keryx's assistant workspace rule (KERYX_HOME else home, then .keryx/assistant) by hand, a second copy of src/lib/keryx-home.ts assistantWorkspaceDir, although the bridge already imports from ../../../src (src/lib/safe-exec, src/commands/review-desk-publish, src/integrations/metaproject-explorer-contract).",
  "impact": "The next change to where keryx places the assistant workspace has to be made in two TypeScript places (plus the Rust launcher, which cannot import it); if only keryx-home.ts changes, the dev bridge starts the chat in a folder that is not the profile's root.",
  "suggested_fix": "Import assistantWorkspaceDir from \"../../../src/lib/keryx-home\" and call it instead of the local helper.",
  "evidence": "Read dev/bridge.ts:585-588 at head and src/lib/keryx-home.ts:18-19,40 (assistantWorkspaceDir); bridge.ts:38-43 already imports from ../../../src/lib and ../../../src/commands. Refute: the rules agree today (KERYX_HOME non-empty, else homedir), so this is cost to the next editor, not a wrong path now.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "debt",
  "evidence_kind": "consumer-trace",
  "global_id": "flow541-assistant-chat-r1#F-059"
 },
 {
  "id": "F-060",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/useAssistantChat.ts",
  "line": 81,
  "quote": "function isBusyRefusal(e: unknown): boolean {",
  "problem": "Four session-client rules that had one copy on base (useAcpSession.ts) now have two, copied verbatim rather than shared: isBusyRefusal (useAssistantChat.ts:81 = useAcpSession.ts:103), the stopReason-to-notice mapping and its texts (useAssistantChat.ts:387-390 = useAcpSession.ts:494-497), the `--profile` usage-error test (assistantChatModel.ts:53 = useAcpSession.ts:950-951) and the clientInfo literal with its already stale version \"0.2.5\" (assistantChatModel.ts:32 = useAcpSession.ts:982; package.json is 0.3.7). The file header says what the two hooks share 'is reused as is', which holds for AcpClient, the reducer, DialogQueue and answerAgentRequest but not for these.",
  "impact": "A later change to how keryx signals a busy session, a new stop reason, a new usage-error wording or the client version lands in one hook only, and the assistant chat and project sessions then classify the same keryx answer differently (for example one says 'Update keryx' and the other shows a generic exit). No user-visible effect today.",
  "suggested_fix": "Export the four from one module both hooks import (for example session/acpRules.ts: isBusyRefusal, stopReasonNotice(stopReason), isProfileUsageError(exit), DESKTOP_CLIENT_INFO) and make useAcpSession use it; keep assistantChatModel.isProfileUsageError as a re-export if its tests pin it.",
  "evidence": "base-diff: `git grep` at base 2fb767a16 finds each of the four only in apps/desktop/src/session/useAcpSession.ts (lines 103, 494, 951, 982); at head the same text is also in useAssistantChat.ts:81, :387-388 and assistantChatModel.ts:32, :53. Refute: read the useAssistantChat.ts header (lines 1-19), which gives a reason for a separate hook but not for copying these helpers; no shared module exports them.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "debt",
  "evidence_kind": "base-diff",
  "global_id": "flow541-assistant-chat-r1#F-060"
 },
 {
  "id": "F-061",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/assistantChatModel.ts",
  "line": 40,
  "quote": "const SHELL_BEHAVIOUR_PROFILES: ReadonlySet<string> = new Set([\"assistant\", \"shell\"]);",
  "problem": "Desktop restates three keryx contracts by hand with nothing that fails when they drift: SHELL_BEHAVIOUR_PROFILES (assistantChatModel.ts:40) claims to be `acp/profile.ts isShellBehaviourProfile`, but that predicate is `profile !== \"editor\"` (src/acp/profile.ts:40-42), an open set, while Desktop's is a closed set; REQUEST_CLASSES and FLOOR_CLASSES (settings/rightsDraft.ts:22, :37) mirror src/assistant/types.ts:10, :27. rightsDraft.test.ts imports only ./rightsDraft and assistantChatModel.test.ts pins no profile list, so no test compares a mirror with its source.",
  "impact": "The lists match today. A keryx that adds a shell-behaving profile is answered 'Update keryx to use the assistant chat' (servesAssistantChat false, status tooOld); a keryx that adds a non-floor request class shows no row for it in the rights editor unless rights.json already names it (classOrder lists only REQUEST_CLASSES plus classes named in the floor or the file), so the operator cannot set it from Desktop.",
  "suggested_fix": "Either have servesAssistantChat accept any profile other than \"editor\" (the keryx rule), or add a drift test in apps/desktop that imports src/acp/profile.ts and src/assistant/types.ts (the dev bridge already imports from ../../../src) and asserts Desktop's lists equal keryx's.",
  "evidence": "consumer-trace: servesAssistantChat (assistantChatModel.ts:43-46) -> useAssistantChat.ts connect -> `if (!servesAssistantChat(init)) setStatus({ kind: \"tooOld\" ... })` -> AssistantChat.tsx tooOld banner; classOrder (rightsDraft.ts:99-104) -> RightsEditor.tsx rows. Read src/acp/profile.ts:40-42 and src/assistant/types.ts:10-34. Refute: searched both test files' imports for the keryx sources: none.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "debt",
  "evidence_kind": "consumer-trace",
  "global_id": "flow541-assistant-chat-r1#F-061"
 },
 {
  "id": "F-062",
  "severity": "minor",
  "file": "src/acp/server.ts",
  "line": 983,
  "quote": "desktopAnswered: (outcome) => outcome.kind === \"result\",",
  "problem": "In askClientFor, the ask path tells the assistant leg the desktop 'answered' for every JSON-RPC result, including a declined question. Desktop's decline of a question card answers `{ outcome: \"cancelled\" }` as a result (apps/desktop/src/session/Approvals.tsx:457), which keryx itself reads as a decline (askUserAnswerFromResult, src/acp/ask-user.ts:66-71 returns ASK_USER_CANCEL). The option's own contract says the opposite: `desktopAnswered` is 'Whether the desktop's outcome is an answer (not a cancel or an error)' (src/acp/assistant-leg.ts:289-290), and the approval path's twin counts only a `selected` outcome (telegram-approval.ts onSettled, `outcome.value.outcome.outcome === \"selected\"`).",
  "impact": "In the assistant chat (relay rows, asker assistant-chat), an operator who declines a question in the chat card gets the Telegram message edited to 'Answered' / 'answered in the assistant chat', a later press is told 'Already answered in the chat.' (escalation.ts:287-288), and the decision journal records 'answered in the assistant chat' (assistant-leg.ts closeWhenSettledElsewhere). The question was declined, not answered, so the operator's audit trail and Telegram state say something untrue. No decision the session acts on changes. Not a delta from base: relay rows are new in this change; opted-in flow-540 sessions are unaffected because inChat requires an asker.",
  "suggested_fix": "Make the predicate match its contract: `desktopAnswered: (outcome) => outcome.kind === \"result\" && askUserAnswerFromResult(outcome.result, request) !== ASK_USER_CANCEL,` (both are already imported in server.ts). Add a chat-relay.test.ts case beside the one at :333-351 where the desktop resolves `{ kind: \"result\", result: { outcome: \"cancelled\" } }` and expect `resolution.reason` to be `settled-by-session`.",
  "evidence": "consumer-trace: Approvals.tsx:457 `const decline = () => onAnswer(pending, { outcome: \"cancelled\" });` -> client-requests outcome kind \"result\" -> server.ts:983 predicate true -> raceWithAssistant (assistant-leg.ts) sets settledBy = DESKTOP_ANSWERED and aborts with it -> assistant-leg.ts:161 `inChat` true for asker assistant-chat -> resolveRequest(..., reason ANSWERED_IN_CHAT_REASON) and journal note 'answered in the assistant chat' -> escalation.ts:287-288 sessionClosure 'Answered'. Refute: read ask-user.ts:66-71 (keryx treats `cancelled` as a decline, so the predicate is not intentionally broader); read telegram-approval.ts onSettled (the approval twin excludes cancelled); read chat-relay.test.ts:333-375: the ask-path test resolves a picked answer `{ answer: \"b\" }` and the cancelled test (:354) drives the approval path with a turn abort, so no test would fail if this were fixed or kept. No guard upstream or downstream of the predicate.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "diff-vs-description",
  "evidence_kind": "consumer-trace",
  "global_id": "flow541-assistant-chat-r1#F-062"
 },
 {
  "id": "F-063",
  "severity": "minor",
  "file": "src/assistant/rights.ts",
  "line": 85,
  "quote": "const extra = Object.keys(raw).find((key) => ![\"version\", \"revision\", \"default\", \"classes\", \"projects\", \"breaker\", \"deadlineSeconds\"].includes(key));",
  "problem": "The new writer always adds `revision` (rights-write.ts withRevision), but the base loader's closed key list refuses it. Base src/assistant/rights.ts:80 is `![\"version\", \"default\", \"classes\", \"projects\", \"breaker\", \"deadlineSeconds\"].includes(key)`, which returns `rights.json: unknown key \"revision\"`. Any keryx build older than this change therefore cannot read a rights file the new `keryx assistant rights set` wrote. The common case is the long-running assistant process itself: it loads rights.json on every request with the code it was started with, so after an upgrade and a `rights set` it keeps running the old loader. Nothing tells the operator to restart.",
  "impact": "Trigger: the assistant process is running from the older build (started before the upgrade), and the operator runs the new `keryx assistant rights set`. Outcome: every following request escalates with reason `rights-unavailable: ...` and no suggestion (answer-provider.ts run, `if (!loaded.ok) return escalate(...)`). The rights the operator just set, including `never`, are ignored until the process restarts. The failure is safe (everything still goes to the operator) but silent. After a downgrade the specification says an invalid rights file makes the assistant refuse to start (specification.md:88).",
  "suggested_fix": "Make the version skew visible. Have `rights set` print, when `assistant status` shows a running pid, that the running assistant reads the new file only after `keryx assistant stop && keryx assistant start` if it predates this release. Or note the restart in the specification's `rights set` paragraph and in docs/docs/cli-reference.md. Changing the loader is not the fix; the closed key list is deliberate.",
  "evidence": "base-diff: base src/assistant/rights.ts:80 (git show 2fb767a16c) has the key list without \"revision\". Head src/assistant/rights.ts:85 adds it. rights-write.ts writeLocked always writes withRevision(raw, previous + 1). The loader runs per request (answer-provider.ts createAssistantProvider: `(deps.rights ?? (() => loadRights(deps.dir)))()`), in the process's own code. Refute: read process.ts:200-284 (the run loop). There is no version handshake and no reload of code on upgrade. specification.md:90-92 defines `revision` but says nothing about older readers.",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "global_id": "flow541-assistant-chat-r1#F-063"
 },
 {
  "id": "F-064",
  "severity": "minor",
  "file": "src/commands/acp.ts",
  "line": 561,
  "quote": "      rememberModel: (choice) => rememberAcpModel(choice),",
  "problem": "The assistant profile inherits rememberModel. The Desktop assistant chat's model picker (AssistantChat.tsx:119 -> useAssistantChat.ts:492 session/set_config_option -> server.ts:1980 options.rememberModel -> acp.ts:561 -> rememberAcpModel acp.ts:451 updateShellConfig) writes keryx shell's saved provider/model. Keryx shell and the Desktop shell-profile process start new sessions on that model (acp.ts:415 loadShellConfig, acp.ts:222 resolveTuiStartup). On base only project surfaces wrote this default. Now the operator chat above projects moves it too.",
  "impact": "An operator who runs the chat on one model and projects on another gets project sessions on the chat's model after any switch in the chat. Nothing in the UI says the switch is global. Recoverable by switching back.",
  "suggested_fix": "Pass rememberModel only when profile !== \"assistant\", or give the assistant its own saved model key. If shared persistence is intended, say so in the chat's model picker and the --profile assistant help paragraph.",
  "evidence": "consumer-trace, read at head: apps/desktop/src/assistant/AssistantChat.tsx:114,119; apps/desktop/src/assistant/useAssistantChat.ts:486-495; src/acp/server.ts:1978-1983; src/commands/acp.ts:451-458,561,415,222. Refute: the base doc of rememberAcpModel (acp.ts:446-450) scopes the shared default to 'the terminal and the desktop' project sessions. keryx ctx rg -i model over the flow's plan.md, acceptance-criteria.md and context.md finds no decision on the chat's model persistence (one unrelated hit, AC5). The help text calls the assistant 'the shell profile', which explains the inheritance but does not decide it.",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "degradation_class": "default-change",
  "evidence_kind": "consumer-trace",
  "global_id": "flow541-assistant-chat-r1#F-064"
 },
 {
  "id": "F-065",
  "severity": "minor",
  "reviewer": "review-highload",
  "file": "src/assistant/config-write.ts",
  "quote": "const CONFIG_LOCK_TIMEOUT_MS = 5_000;",
  "problem": "Both new interactive locks pass `timeoutMs: 5_000` and keep the default `staleMs` of LOCK_STALE_MS = 10_000 (file-lock.ts). The file-lock header records this exact pairing as a fixed defect: \"with the shorter value a caller gave up before a genuinely crashed holder's lock became breakable, so every write failed for a window instead of waiting it out\". The same pair appears in src/assistant/rights-write.ts (`RIGHTS_LOCK_TIMEOUT_MS = 5_000`).",
  "evidence": "Suppose a `keryx assistant config set` / `telegram set-*` / `rights set` child is killed inside its critical section, for example when Desktop closes and kills the settings child. That leaves `config.json.lock` or `rights.json.lock` behind. Every write started in the next 10 s waits 5 s and then returns \"another write of ... holds its lock; try again\" (the `busy` result).",
  "impact": "For up to 10 s after a crashed writer, Desktop Settings saves and CLI writes fail with a busy message, and each one also blocks for 5 s. Nothing persisted is wrong and it heals itself, so this is minor.",
  "suggested_fix": "The critical sections are a few file operations long, so pass a short `staleMs` below the timeout, for example `{ timeoutMs: 5_000, staleMs: 2_000 }`, in both editAssistantConfigFile and replaceRightsFile, keeping timeout > stale as file-lock.ts requires.",
  "confidence": "medium",
  "class_scope": {
   "sites": [
    "src/assistant/config-write.ts:19 CONFIG_LOCK_TIMEOUT_MS / withFileLock in editAssistantConfigFile",
    "src/assistant/rights-write.ts:24 RIGHTS_LOCK_TIMEOUT_MS / withFileLock in replaceRightsFile"
   ],
   "enumeration_method": "Both withFileLock call sites added by this diff under src/assistant (the slice's only new lock users)."
  },
  "global_id": "flow541-assistant-chat-r1#F-065"
 },
 {
  "id": "F-066",
  "line": 303,
  "quote": "The host still forwards stale replies to the new owner; open for review.",
  "severity": "minor",
  "evidence": "T11 journal entry; no later entry closes it. Not verified in code.",
  "impact": "Possible stale reply delivered to a new chat owner.",
  "suggested_fix": "Reviewers of assistant_chat.rs and useAssistantChat.ts confirm the host drops replies addressed to a previous owner.",
  "confidence": "low",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-066",
  "file": ".metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/journal.md",
  "problem": "Possible stale reply delivered to a new chat owner."
 },
 {
  "id": "F-067",
  "severity": "minor",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "Ok(AssistantStartInfo { start: info, attached: true, pending_requests: inner.pending.snapshot() })",
  "problem": "attach sets the new owner before start_or_attach and the snapshot; a request line arriving in between is emitted to the new owner (listener already installed, answered at once) and also returned in pendingRequests, which the client replays at useAssistantChat.ts:308. AcpClient.handleLine does not dedupe request ids.",
  "impact": "Narrow window: an approval card raised twice, or a send_to_project forwarded twice (second delivery to the project).",
  "suggested_fix": "Dedupe replayed requests by id in the client, or exclude from the snapshot requests already emitted to this owner.",
  "evidence": "assistant_acp_start: attach, then start_or_attach, then snapshot; useAssistantChat.ts:236-261 listen before host.start(); client.ts:95-96 answers every method+id line.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-067"
 },
 {
  "id": "F-068",
  "severity": "minor",
  "file": "apps/desktop/src-tauri/src/projects.rs",
  "quote": "pub(crate) async fn show_project_for_assistant(app: AppHandle, owner: Webview, project: String) -> Result<String, String> {",
  "problem": "The switch hides the owner view and then activate_project runs close_over_cap(MAX_BACKGROUND=6), which evicts idle hidden views with no work; the owner's activity does not count the assistant chat's turn (and a welcome-screen owner is always idle).",
  "impact": "When the older hidden views are busy, the owner view is closed mid-request: the pending invoke and chat UI die and keryx waits out its 60 s.",
  "suggested_fix": "Exempt the assistant chat owner's label from over_cap, or report a running assistant turn as work.",
  "evidence": "projects.rs:294-304 over_cap; :626-631 activate_project -> close_over_cap; :27 MAX_BACKGROUND = 6.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-068"
 },
 {
  "id": "F-069",
  "severity": "minor",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "let previous = chat.inner.lock().unwrap().attach(&label);",
  "problem": "Ownership moves before start_or_attach. With no process running, an older start whose blocking work attaches last takes ownership (detaching the newer view) and is then refused START_SUPERSEDED, while the newer start launches the process.",
  "impact": "The owner shows 'exited', the launching view shows 'detached'; recoverable via Restart / Use here.",
  "suggested_fix": "On Err from start_or_attach restore the previous owner if the owner is still this label, or attach after a successful start_or_attach.",
  "evidence": "bridge.rs start_or_attach -> stop_older(key, start); test an_older_start_is_refused_even_when_the_newer_one_has_not_installed_yet shows the refusal.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-069"
 },
 {
  "id": "F-070",
  "severity": "minor",
  "file": "apps/desktop/src/session/useAcpSession.ts",
  "quote": "      if (!text.trim() || !live.current.reg.held.has(sessionId) || !winRef.current.convs[sessionId]) return false;",
  "problem": "`queuePrompt` adds the delivery to the session's queue even when that queue is paused (`queuePaused`, set by Stop with messages queued). deliverToSession then answers `queued: true`, and its own doc says the text 'goes out once that turn ends'. A paused queue does not drain: `pendingQueueSend` returns null while `conv.queuePaused` (reducer.ts:712).",
  "impact": "Named trigger: the operator pressed Stop on a project turn with messages queued, then started another turn by hand, and the assistant sends to that session during the turn. The assistant reports the text as queued to go out after the turn. It actually waits behind a paused queue until the operator presses Resume in that project. The text is visible in the queue, so it is not lost, only misreported.",
  "suggested_fix": "Have queuePrompt return the queue's paused state, or refuse when `conv.queuePaused`. Map that to either an error (`not-ready: the session's queue is paused; nothing was sent`) or a distinct answer the assistant can relay ('queued behind a paused queue'). Do not silently unpause the operator's queue.",
  "evidence": "useAcpSession.ts:1582-1583 checks only held and conv existence before `dispatch({ t: \"queueAdd\", sessionId, text })`. reducer.ts:993-998 queueAdd leaves `queuePaused` unchanged. reducer.ts:712 is `if (conv.queuePaused || conv.busy || ...) return null;`. sendToProject.ts:112 returns `{ sessionId, queued: true }`.",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-070"
 },
 {
  "id": "F-071",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/sendToProject.ts",
  "quote": "  if (fatal) return { kind: \"failed\", reason: \"not-ready: the project's keryx session could not start; nothing was sent\" };",
  "problem": "deliveryReadiness treats every `fatal` as 'the project's keryx session could not start'. useAcpSession also sets `fatal = { kind: \"leased\" }` when the operator opens a session that another window or process holds (useAcpSession.ts:748), while the window's keryx and its shown session keep working. While that FatalDialog is up, useAssistantDeliveries takes every delivery for the window and answers it with this error. That includes `newSession: true` deliveries, which do not need the leased session at all.",
  "impact": "A send that would have succeeded is refused with a false cause ('could not start'). The assistant tells the operator the project cannot take text even though the project is running. Narrow window (the lease dialog is open), and the result is a refusal rather than a false success.",
  "suggested_fix": "Fail at once only on fatals that mean the window cannot serve a session (`incompatible`, `noShell`). For `leased`, judge readiness by the phase, held and sessionId checks as usual, so the delivery goes to the shown session or a new one.",
  "evidence": "sendToProject.ts:86. useAcpSession.ts:84-88 (Fatal kinds), :748 `else setFatal({ kind: \"leased\", sessionId })` on a lease refusal from loadSession, and :1137/:1153, which clear it only when another session is loaded or created. useAssistantDeliveries.ts: `const report = readiness.kind === \"failed\" ? { error: readiness.reason } : await deliverToSession(...)`.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-071"
 },
 {
  "id": "F-072",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/useAssistantChat.ts",
  "quote": "        dispatch({ t: \"banner\", level: \"warn\", text: `The assistant chat could not be stopped first: ${errMessage(e)}` });",
  "problem": "The change does nothing. `restart` dispatches this warning when `host.stop()` fails ('said, not hidden'), then immediately `await connect()`. connect's first state change after drop is `dispatch({ t: \"clearBanners\" })` (useAssistantChat.ts:202), which removes the banner in the same tick, before it is ever drawn.",
  "impact": "A failed stop is hidden after all, contrary to the comment. The operator sees a plain reconnect and cannot tell that the old process may still be running (Restart then attaches to it instead of starting a new one).",
  "suggested_fix": "Dispatch the warning after `await connect()` returns (keep the error in a local), or make connect take a `keepBanners` flag for the restart path. Add a test: host.stop rejects, and the banner is present after restart.",
  "evidence": "useAssistantChat.ts:351-360 restart: try { await host.stop() } catch { dispatch banner } then `await connect()`. useAssistantChat.ts:202 in connect: `dispatch({ t: \"clearBanners\" });`. reducer.ts:1152-1153 clearBanners empties `banners`. No test under src/assistant asserts this text.",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-072"
 },
 {
  "id": "F-073",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "quote": "  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);",
  "problem": "`dirty` compares serialized drafts, so key order counts. `withLevel` removes a class and re-adds it at the end (rightsDraft.ts:82-83). Changing a row and then setting it back to its saved level leaves the draft different from `saved` by key order only. 'Add project' also leaves `projects[path] = {}`, which `rightsDocument` drops on write. In both cases Save is enabled with no real change. No row shows a 'Saved:' hint, because every level equals the saved one.",
  "impact": "Save stays enabled, and pressing it rewrites an identical rights.json with a higher revision. The 'Rights saved' notice claims a change that never happened. No data is lost.",
  "suggested_fix": "Compare semantically: `rightsDocument(draft, base) !== rightsDocument(saved, base)` with sorted keys, or a helper that compares default, then each class map, then non-empty project maps, ignoring order.",
  "evidence": "RightsEditor.tsx:77. rightsDraft.ts:81-84 `const { [cls]: _old, ...rest } = levels; return level === \"\" ? rest : { ...rest, [cls]: level };`. rightsDraft.ts:79 rightsDocument filters out empty projects. RightsEditor.tsx addProject adds `[path]: {}`.",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-073"
 },
 {
  "id": "F-074",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "quote": "  if (view.outcome !== \"ok\") return `The rights file cannot be used (${view.outcome}): ${view.detail}. Saving here replaces it.`;",
  "problem": "When rights.json is unusable, `read()` sets both `saved` and `draft` to `draftOf(null)` (suggest-only, no classes). The banner says 'Saving here replaces it', but Save is disabled until the draft differs. Changing Default and changing it back is not dirty again either (same key, same order). So the defaults document the banner offers cannot be saved: the operator has to set at least one class explicitly to write anything.",
  "impact": "The documented recovery from a broken rights file does not work as worded from Desktop. A workaround exists (set a class explicitly, or use the CLI).",
  "suggested_fix": "Treat `view.outcome !== \"ok\"` as dirty (or compare against a sentinel `saved = null`), so Save writes the shown draft and replaces the file.",
  "evidence": "RightsEditor.tsx:13 (banner text). RightsEditor.tsx read(): `const loaded = draftOf(next.outcome === \"ok\" ? next.rights : null); ... setSaved(loaded); setDraft(loaded);`. RightsEditor.tsx:181 `disabled={!dirty || saving}`.",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-074"
 },
 {
  "id": "F-075",
  "severity": "minor",
  "reviewer": "review-logic",
  "file": "apps/desktop/src/assistant/AssistantChat.dom.test.tsx",
  "quote": "await waitFor(() => text(b.el).includes(\"You said: long job\") && fake.loads.filter((id) => id === \"chat-1\").length >= 2);\n  expect(text(b.el)).toContain(\"long job\");",
  "problem": "The test 'a turn another view started keeps running: ... loads the whole chat when it ends' cannot fail if the reload after the turn never happens. The fake pushes every `session/load` into `loads` before it refuses a busy one, so with `busyRetryMs: 5` the refused retries alone reach `>= 2` before `finishTurn`. `done()` streams the final `agent_message_chunk` 'You said: long job' live to the current owner b, so the first half of the condition holds without any load. The last assertion `toContain(\"long job\")` is a substring of that streamed chunk, so it never proves that the replayed user message arrived.",
  "impact": "Coverage gap: a regression in which `scheduleReload` stops after the first busy refusal, or the successful reload is never applied, would still pass. b would then show only the streamed tail, not 'the whole chat' the test names.",
  "suggested_fix": "Record successful loads separately in the fake (for example `loaded.push(sessionId)` after the turnRunning check), take a count before `finishTurn()`, and wait for it to grow. Assert on the user bubble itself, for example a transcript user item whose text is exactly 'long job', not a substring of the agent text.",
  "evidence": "AssistantChat.dom.test.tsx: the fake's session/load does `this.loads.push(sessionId)` before `if (this.turnRunning) return ... session-busy`, and `done` emits `agent_message_chunk` with `You said: ${text}` to the owner. mount passes `chatOptions={{ busyRetryMs: 5 }}`. useAssistantChat.ts busy path: `created` plus streaming updates are shown before any successful load.",
  "confidence": "high",
  "degradation_class": "blind-test",
  "global_id": "flow541-assistant-chat-r1#F-075"
 },
 {
  "id": "F-076",
  "severity": "minor",
  "reviewer": "review-logic",
  "file": "apps/desktop/src/assistant/AssistantChat.dom.test.tsx",
  "quote": "  // Another view takes the chat before the operator answers: this view answers nothing (no \"cancelled\" goes out).\n  const b = await mount(fake, \"project-2\");\n  await waitFor(ready(b));\n  expect(fake.answers).toHaveLength(0);",
  "problem": "This assertion cannot fail for the regression it names. The old view's client could only answer 'cancelled' after `onDetached`, which the fake fires synchronously in `start` once `owner` has already moved to project-2. The fake's `receive` throws for any label that is not the owner before it records anything (`if (label !== this.owner) throw ...`), so a 'cancelled' from project-1 never reaches `fake.answers`.",
  "impact": "Coverage gap: if `drop` closed the client after `dialogs.dropAll()` instead of before it, the old view would send 'cancelled'. The test would still pass. (The real host refuses non-owner sends too, so production would also drop such a frame. The ordering rule the comment in `drop` relies on is still unguarded.)",
  "suggested_fix": "Have the fake record refused sends (for example `refused.push({ label, line })` before throwing) and assert that none came from project-1. Alternatively, assert on the old client's onReplyFailed or banner.",
  "evidence": "AssistantChat.dom.test.tsx FakeAssistant.receive: the first statement throws for a non-owner. FakeAssistant.start sets `this.owner = label` and then calls `onDetached` synchronously. useAssistantChat.ts drop: `client?.close(...)` comes before `dialogs.dropAll()`.",
  "confidence": "high",
  "degradation_class": "blind-test",
  "global_id": "flow541-assistant-chat-r1#F-076"
 },
 {
  "id": "F-077",
  "severity": "minor",
  "reviewer": "review-logic",
  "file": "apps/desktop/src/assistant/assistantChatModel.test.ts",
  "quote": "expect(servesAssistantChat({ protocolVersion: 1, _meta: { keryx: { profile: \"shell\" } } })).toBe(true);",
  "problem": "The test pins `servesAssistantChat` to accept `profile: \"shell\"` as a keryx that serves the assistant chat. No keryx started with `--profile assistant` reports `shell`. `keryxAcpProfileMeta` reports the profile it was given (`assistant`), and a keryx older than flow 541 refuses the flag with a usage error, which AC16 maps to tooOld. If some keryx did answer `shell`, the profile would be a plain shell without `projects_list`/`sessions_list` or the assistant workspace root. The chat would treat it as ready and send it the literal `cwd: \"~/.keryx/assistant\"` instead of showing 'Update keryx'.",
  "impact": "The branch is dead for every producer in this repository. For any producer that does take it, the result is a chat that looks ready but cannot do assistant work, where AC16 asks for the update message.",
  "suggested_fix": "Accept only `assistant` in `servesAssistantChat` (any other profile reads as tooOld with its version), and change this test to expect `false` for `shell`.",
  "evidence": "src/acp/profile.ts:267-269 (`keryxAcpProfileMeta` returns `profile` unchanged); src/acp/server.ts:2218 (`_meta.keryx` is built from `keryxAcpProfileMeta(profile, ...)`); apps/desktop/src/assistant/assistantChatModel.ts SHELL_BEHAVIOUR_PROFILES = {assistant, shell}; ASSISTANT_CWD = \"~/.keryx/assistant\".",
  "confidence": "medium",
  "global_id": "flow541-assistant-chat-r1#F-077"
 },
 {
  "id": "F-078",
  "severity": "minor",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "        // Cheap precheck: most lines are notifications without a top-level id.\n        if !line.contains(\"\\\"method\\\"\") {\n            return;\n        }\n        let Ok(envelope) = serde_json::from_str::<Envelope>(line) else { return };",
  "problem": "The precheck skips only lines without a top-level \"method\", i.e. responses; every ACP notification (session/update, the bulk of the stream) passes it and is fully scanned by serde_json. agent_line runs this while holding chat.inner, which the sync (main-thread) assistant_acp_send also locks.",
  "impact": "Per agent line (every streamed chunk, plus the full transcript replay on each re-attach) the parse runs under a mutex the main thread needs for sends; a line up to the 16 MiB frame can make a coinciding send wait for its parse. Unmeasured; small for normal chunks.",
  "suggested_fix": "Classify the line (request id / cancel id / nothing) outside the lock and take chat.inner only to apply the change; correct or remove the precheck comment.",
  "evidence": "agent_line: `let mut inner = chat.inner.lock().unwrap(); inner.pending.note_agent_line(&line);` then assistant_acp_send (a sync #[tauri::command], which Tauri runs on the main thread per bridge.rs acp_send's doc) does `let mut inner = chat.inner.lock().unwrap();`. ACP notifications carry a top-level \"method\", so contains(\"\\\"method\\\"\") is true for them.",
  "confidence": "medium",
  "reviewer": "review-performance",
  "degradation_class": "performance",
  "global_id": "flow541-assistant-chat-r1#F-078"
 },
 {
  "id": "F-079",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/useAssistantChat.ts",
  "quote": "      const stored = host.sessions.read();\n      if (stored) {\n        l.sessionId = stored;\n        const outcome = await loadSession(client, gen, stored);",
  "problem": "The chat's session id is persisted in localStorage (CHAT_SESSION_KEY) and session/load-ed by every view and every later launch; a new session starts only when keryx no longer knows the stored one. No user action starts a new assistant conversation (none in AssistantChat, the plan or the requirements package), so the transcript replayed on every attach grows without bound for the life of the install.",
  "impact": "Per connect (first Assistant visit per window per launch, each Use here ownership move, each Restart, the post-busy reload) the whole history is replayed through the host (per-line JSON parse under the chat mutex, wave-1 F-001), the reducer and the non-virtualised Transcript. Cost grows linearly with install lifetime. Unmeasured; growth is by construction but no scale was supplied, so minor.",
  "suggested_fix": "Add a New chat action that sends session/new and host.sessions.write(newId) so later attaches load only the current conversation, or have the assistant profile rotate the chat session after a stated bound; record the bound in the plan.",
  "evidence": "assistantChatModel.ts: `export const CHAT_SESSION_KEY = \"keryx.assistant.chatSessionId\";` with localChatSessionStore read/write; useAssistantChat.ts connect: stored id -> loadSession -> session/load; only `outcome === \"gone\"` falls through to session/new. keryx ctx rg for 'new chat|New chat|newChat' over apps/desktop/src/assistant and docs/requirements/keryx-operator-assistant finds only the 'gone' banner and its test; plan.md/acceptance-criteria.md name no chat lifetime. Transcript.tsx has no windowing (keryx ctx rg 'virtual|windowed|visibleRange').",
  "confidence": "medium",
  "reviewer": "review-performance",
  "degradation_class": "performance",
  "global_id": "flow541-assistant-chat-r1#F-079"
 },
 {
  "id": "F-080",
  "severity": "minor",
  "reviewer": "review-performance",
  "file": "src/assistant/callbacks.ts",
  "quote": "for (const id of listEscalatedIds(deps.dir)) {",
  "problem": "Every 1 s tick now also readdirSync's the whole (never-pruned) inbox and sorts it (escalation.ts:268-275; the sort is unused), and re-reads request + resolution for each pending assistant-chat row that recoverPending already read in the same tick. After a restart the first sweep reads three files per escalation ever posted.",
  "impact": "Small per tick today; grows with the inbox, which store.ts never prunes. Off any user-visible path.",
  "suggested_fix": "Drop the .sort(); derive escalated ids from the tick's existing inbox listing instead of a second readdir; skip ids the tick already knows are pending.",
  "evidence": "callbacks.ts:183 loop over listEscalatedIds each sweep; escalation.ts:271-275 readdirSync(...).filter(...).sort(); store.ts:217-227 listRequestIds scans the same inbox for recoverPending each tick (process.ts:243) and again inside escalatePending/sweep via listPending; pending chat rows hit `if (status.status === \"pending\") continue;` without being added to settledChecked.",
  "confidence": "medium",
  "degradation_class": "performance",
  "global_id": "flow541-assistant-chat-r1#F-080"
 },
 {
  "id": "F-081",
  "severity": "minor",
  "file": ".metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/journal.md",
  "quote": "  - The screenshots stay local and are not committed: they show the operator's real session titles and home paths. Their location is `screenshots/` in this flow directory, untracked.",
  "problem": "Screenshots that the journal itself says contain the operator's real session titles and home paths sit in the flow directory untracked and not ignored (git check-ignore exits 1; git status shows ?? .../screenshots/). Keeping them out of the public repository depends on every later committer remembering the journal line.",
  "impact": "A staging of the flow directory (flow-closing docs commit, git add of the flow path, or git add -A) commits personal data to a public repository. Today nothing has been committed and flow tooling does not stage the directory, so this is hardening.",
  "suggested_fix": "Add `.metaproject/flows/*/screenshots/` to .gitignore, or keep the screenshots outside the worktree and record only their path in the journal.",
  "evidence": "git check-ignore -v .metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/screenshots/t14-1-chat-connected.jpg -> exit 1; git status --short on the flow dir -> '?? .../screenshots/'. keryx ctx rg for \"add\" in src/flow and src/commands/flow*.ts: only test files run git add, so no tooling stages it automatically.",
  "confidence": "high",
  "reviewer": "review-security-code",
  "global_id": "flow541-assistant-chat-r1#F-081"
 },
 {
  "id": "F-082",
  "severity": "minor",
  "file": "src/acp/assistant-tools.ts",
  "quote": "return { output: JSON.stringify({ ...feed, sessions }), isError: false };",
  "problem": "sessions_list results are not flagged untrusted, but session names come from bus-presence and remote-registry records and from titles that can be model-written (server.ts:2717 titleFromPrompt(`${run.label}: ${run.task}`)) or set by an earlier project_session_send. The header's 'operator's own data' holds for projects_list, not for sessions_list.",
  "impact": "Injected text (<=80 chars) in a session name read by the chat does not mark the turn untrusted, so in trust/auto a following project_session_send runs unasked; the PRD injection mitigation holds only in ask mode.",
  "suggested_fix": "Return untrusted: true from sessions_list (InteractiveToolResult.untrusted: shown, but cannot authorize further tools this turn), and add a wire test: sessions_list then project_session_send in trust mode asks once.",
  "evidence": "assistant-tools.ts:16 header; assistant-tools.ts:195; interactive-tools.ts:25-26 untrusted semantics; session-feed.ts:113,126,137 name sources; server.ts:2717.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "global_id": "flow541-assistant-chat-r1#F-082"
 },
 {
  "id": "F-083",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/useAssistantDeliveries.ts",
  "quote": "const report = readiness.kind === \"failed\" ? { error: readiness.reason } : await deliverToSession(delivery, surface);",
  "problem": "The delivery hook and the production queuePrompt have no test. sendToProject.test.ts builds its own projectWindow surface with its own sendPrompt/queuePrompt/drain (queuePrompt gated on conv.held), and every App fixture stubs assistant_take_delivery to null. Production queuePrompt (useAcpSession.ts) gates on reg.held.has, !text.trim() and convs[sessionId]. The failed-readiness report, the one-at-a-time running/missed re-take and the catch have no assertion.",
  "impact": "A break in the hook (a delivery never reported, two taken at once, the wrong held predicate) leaves the suite green while the assistant's send_to_project times out in the host after 45 s.",
  "suggested_fix": "Render useAssistantDeliveries with a fake host and a fake take/result pair: assert that a failed readiness reports its reason, that two waiting deliveries are reported in order, and that a rejected assistantTakeDelivery does not wedge the next. Exercise the production queuePrompt through useAcpSession or extract its predicate and test it.",
  "evidence": "keryx ctx rg for queuePrompt and useAssistantDeliveries over apps/desktop/src finds only the interface, the hook, the wiring in useAcpSession.ts, the test-local surface and the null stubs in six fixtures. AC12's verify command is cargo test assistant (Rust only).",
  "confidence": "high",
  "blocking_merge": false,
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-083"
 },
 {
  "id": "F-084",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/AssistantChat.dom.test.tsx",
  "quote": "const settle = () => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });",
  "problem": "Absence checks wait a fixed real 20 ms (settle, used after Stop, after losing the chat and after Use here; also inline before the hidden-card assertion) and 80 ms (pause(80) in the new AssistantStatus hidden-view test). tdd-workflow Rule 6 forbids a fixed delay and its table defaults to major.",
  "impact": "Lowered to minor because these delays gate no positive assertion: they cannot cause a flaky red, only a false green when the code under test acts later than the delay. The adjudicator may apply the table default.",
  "suggested_fix": "End each absence check on a signal the test controls: await a barrier the fake resolves after the point where the send would happen, or advance fake timers by a stated amount, then assert nothing went out.",
  "evidence": "Lines: AssistantChat.dom.test.tsx 327 and 435 (definition), uses at 459, 492, 510, 516; AssistantStatus.dom.test.tsx 187. Each of those tests also has a positive artifact later (the Resume queue send, the overlay, the read after showing).",
  "confidence": "medium",
  "blocking_merge": false,
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-084"
 },
 {
  "id": "F-085",
  "line": 1156,
  "quote": "if (signal.aborted) withdraw();",
  "severity": "minor",
  "evidence": "No test drives sendToProjectFor with an aborted signal or a cancel; the timeout unit test injects its own sendToProject and the wire tests answer at once. Deleting the withdraw call or the permissionRequestIds registration leaves the tests green by reading (mutation not run: read-only lane).",
  "impact": "A request left pending at Desktop on cancel or timeout would not be caught.",
  "suggested_fix": "Wire test where the client never answers SEND and the wait is short or the turn is cancelled; assert the withdrawal reaches the client.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-085",
  "file": "src/acp/server.ts",
  "problem": "A request left pending at Desktop on cancel or timeout would not be caught."
 },
 {
  "id": "F-086",
  "line": 236,
  "quote": "const signal = ctx?.signal !== undefined ? AbortSignal.any([ctx.signal, timeout]) : timeout;",
  "severity": "minor",
  "evidence": "No test passes a ctx.signal that aborts; only the timeout path is exercised.",
  "impact": "Turn cancel could stop reaching the pending request unnoticed.",
  "suggested_fix": "Unit test invoking with an aborted ctx.signal and asserting the injected sendToProject sees an aborted signal and the error names an ended request, not the timeout.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-086",
  "file": "src/acp/assistant-tools.ts",
  "problem": "Turn cancel could stop reaching the pending request unnoticed."
 },
 {
  "id": "F-087",
  "line": 231,
  "quote": "// Looked up again: the registry may have changed while the operator was deciding.",
  "severity": "minor",
  "evidence": "No test changes listProjects between refuseBeforeApproval and invoke.",
  "impact": "The post-approval re-lookup is unprotected.",
  "suggested_fix": "listProjects returns the project once then nothing; assert invoke fails and nothing is sent.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-087",
  "file": "src/acp/assistant-tools.ts",
  "problem": "The post-approval re-lookup is unprotected."
 },
 {
  "id": "F-088",
  "line": 194,
  "quote": "const sessions = feed.sessions.map((row) => ({ ...row, name: sanitizeForDisplay(row.name), project: sanitizeForDisplay(row.project) }));",
  "severity": "minor",
  "evidence": "Sanitisation is tested for projects_list only; sessions_list fixtures carry clean names.",
  "impact": "Control characters in a session name could reach the model with the tests green.",
  "suggested_fix": "Unit case with an escape sequence in a session name and a newline in a project path.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-088",
  "file": "src/acp/assistant-tools.ts",
  "problem": "Control characters in a session name could reach the model with the tests green."
 },
 {
  "id": "F-089",
  "line": 187,
  "quote": "expect(feed.sourcesCovered).toEqual([\"session-lease\", \"bus-presence\"]);",
  "severity": "minor",
  "evidence": "Feed seams build unavailable and empty sources only; the partial status the tool description documents has no fixture.",
  "impact": "Changes to partial-source reporting go unnoticed.",
  "suggested_fix": "Add a partial-source fixture and assert its report row and sourcesCovered membership.",
  "confidence": "low",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-089",
  "file": "src/acp/assistant-tools.test.ts",
  "problem": "Changes to partial-source reporting go unnoticed."
 },
 {
  "id": "F-090",
  "line": 178,
  "quote": "const storeCwd = this.options.pinnedRoot !== undefined ? resolvedRoot : cwd;",
  "severity": "minor",
  "evidence": "assistant-profile.test.ts reloads only a held session (loadHeldSession); the registry's not-held load with a pinned root is not driven in this slice.",
  "impact": "Reloading a stored assistant session after a restart could fail with the tests green.",
  "suggested_fix": "Second harness on the same data dir loading the earlier session id under a different cwd.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-090",
  "file": "src/acp/session.ts",
  "problem": "Reloading a stored assistant session after a restart could fail with the tests green."
 },
 {
  "id": "F-091",
  "line": 163,
  "quote": "expect(await listedCwds(h, project)).toEqual([home]);",
  "severity": "minor",
  "evidence": "The shell-unchanged test lists with an explicit cwd only; the omitted-cwd path through storeCwd is covered for assistant only.",
  "impact": "Low.",
  "suggested_fix": "Add the omitted-cwd listing to the shell test.",
  "confidence": "low",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-091",
  "file": "src/acp/assistant-profile.test.ts",
  "problem": "Low."
 },
 {
  "line": 203,
  "quote": "if (!(await editClosed(record, closure.label, closure.closing))) continue;",
  "severity": "minor",
  "evidence": "Two behaviours the comment above closeSettledInChat states have no test. (1) 'a failed edit is retried on the next poll': no test makes editMessageText fail (FakeBotApi has failNext(method, error, count) at src/remote/fake-bot-api.ts:351, and a `keryx ctx rg failNext` over src/assistant finds no use for editMessageText), so nothing separates `continue` from falling through to settledChecked.add + writeEscalation(closedAt). (2) `if (status.status === \"pending\") continue;` (callbacks.ts:195): every sweep() call in chat-relay.test.ts (lines 297, 304, 324, 326, 370 of the diff numbering) runs after the row is already closed; no test sweeps while the chat row is still pending and sweeps again after it closes. Without the pending `continue`, the first sweep would reach the `status.status !== \"dropped\"` skip and add the row to settledChecked for good, and the production poller calls sweep on every poll while a row is pending (process.ts:263).",
  "impact": "The next edit to these two lines is unprotected. The failure they guard is a Telegram message left with live Allow/Deny buttons after the chat answered, which AC6 ('the message then shows the answered state') promises against.",
  "suggested_fix": "Add two cases to chat-relay.test.ts: (a) post the escalation, `api.failNext(\"editMessageText\", new BotApiError(\"network\", \"x\"))`, close the row in chat, sweep -> settledInChat [] and no closedAt, sweep again -> [row.id] and closedAt set; (b) sweep once while the chat row is pending (expect []), close it in chat, sweep -> [row.id].",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "id": "F-092",
  "global_id": "flow541-assistant-chat-r1#F-092",
  "file": "src/assistant/callbacks.ts",
  "problem": "The next edit to these two lines is unprotected. The failure they guard is a Telegram message left with live Allow/Deny buttons after the chat answered, which AC6 ('the message then shows the answered state') promises against."
 },
 {
  "line": 198,
  "quote": "if (record === undefined || record.closedAt !== undefined || status.status !== \"dropped\" || !closedBySession(status.resolution?.reason)) {",
  "severity": "minor",
  "evidence": "The guards that keep the sweep off rows it does not own have no fixture that separates them from the condition beside them. (a) `!isAssistantChatRequest(read.request)` (callbacks.ts:186): the only test of an ordinary row closed `settled-by-session` is telegram-callbacks.test.ts:126-138, which goes through a press, not through sweep(); the other two sweep tests there (228, 256) are expiry. No test sweeps an ordinary row closed settled-by-session and asserts no edit. (b) `status.status !== \"dropped\" || !closedBySession(...)`: no test sweeps a chat row that the operator answered in Telegram (status answered) or that expired (dropped, deadline-passed); the operator-press test in chat-relay.test.ts resolves by press and never sweeps afterwards. Those rows were already edited into their final state by commitAnswer / closeExpired, which is what the comment on callbacks.ts:197 says the guard is for.",
  "impact": "Removing either guard would double-edit the message of an operator-answered or expired chat row, or edit ordinary session rows the design leaves to the press path; as far as reading shows, the suite would stay green. Mutants M1 and M3 are listed so the orchestrator can confirm.",
  "suggested_fix": "In chat-relay.test.ts: after the operator's Telegram press call sweep() and expect settledInChat [] and `api.edits.length` unchanged; add an ordinary (no asker) row closed `settled-by-session` plus a sweep expecting [] and no edit; add an expired chat row case.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "id": "F-093",
  "global_id": "flow541-assistant-chat-r1#F-093",
  "file": "src/assistant/callbacks.ts",
  "problem": "Removing either guard would double-edit the message of an operator-answered or expired chat row, or edit ordinary session rows the design leaves to the press path; as far as reading shows, the suite would stay green. Mutants M1 and M3 are listed so the orchestrator can confirm."
 },
 {
  "line": 91,
  "quote": "const parsed = positiveInt(raw.revision, \"revision\", Number.MAX_SAFE_INTEGER);",
  "severity": "minor",
  "evidence": "`revision` is new validated input of parseRights, and `keryx ctx rg revision src/assistant/rights-file.test.ts src/assistant/rights-policy.test.ts` finds nothing. The only tests that touch it (rights-write.test.ts) pass values the writer itself generates, so they prove a valid revision is accepted and stored. No test hands the loader revision 0, -1, 1.5, \"3\" or a value above MAX_SAFE_INTEGER, so the rule 'optional, a positive whole number' (header of rights.ts) is pinned by no fixture.",
  "impact": "A hand-edited rights file with a bad revision could load and `rights show` print it while the header says the loader refuses it; the next edit to positiveInt or its call is unprotected.",
  "suggested_fix": "In rights-file.test.ts add a table over [0, -1, 1.5, \"3\", null, 2**53] expecting parseRights to return ok:false naming `revision`, plus one accepted case.",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "id": "F-094",
  "global_id": "flow541-assistant-chat-r1#F-094",
  "file": "src/assistant/rights.ts",
  "problem": "A hand-edited rights file with a bad revision could load and `rights show` print it while the header says the loader refuses it; the next edit to positiveInt or its call is unprotected."
 },
 {
  "line": 55,
  "quote": "return { ok: true, revision: typeof revision === \"number\" && Number.isSafeInteger(revision) && revision > 0 ? revision : 0 };",
  "severity": "minor",
  "evidence": "rights-write.test.ts covers the revision climbing from a valid previous revision (7 -> 8 -> 9) and from a writable previous file with revision 3. Not covered in the diff: a previous file that is not JSON (the revision-0 branch at line 50), a previous file whose revision is negative, zero, fractional or a string (the three-part filter on line 55), a previous file that exists but cannot be read (`unreadable`), a contended lock (`busy`), and the read-back mismatch (`write-failed`). `withRevision` (line 61) puts `revision` right after `version`, which the header promises, but no test reads the file text: the show test compares sorted keys of the view, not the file.",
  "impact": "These branches keep the revision from going backwards or silently resetting; each is unprotected against the next edit.",
  "suggested_fix": "Add cases: previous file `{ not json` -> next revision 1 and file replaced; previous `{\"version\":1,\"revision\":-5}` and `\"revision\":\"9\"` -> 1; a previous path that is a directory -> reason unreadable and nothing written; hold the lock from the test with withFileLock and expect `busy`; assert the file text starts with `{\\n  \"version\": 1,\\n  \"revision\": 1`.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "id": "F-095",
  "global_id": "flow541-assistant-chat-r1#F-095",
  "file": "src/assistant/rights-write.ts",
  "problem": "These branches keep the revision from going backwards or silently resetting; each is unprotected against the next edit."
 },
 {
  "id": "F-096",
  "line": 475,
  "quote": "if (!isShellBehaviourProfile(run.profile)) {",
  "severity": "minor",
  "evidence": "Changed from `run.profile !== \"shell\"` so the assistant profile gets the session sync sender. The only serveWithSessionSync calls in tests are src/commands/acp.test.ts:440 and :461 (profile \"shell\") and :468 (profile \"editor\"); a search for `assistant` in acp.test.ts returns nothing, and src/acp/assistant-profile.test.ts has no serveWithSessionSync call. No fixture passes profile \"assistant\", so the input that separates this gate from the old `!== \"shell\"` condition is never built. Reverting to `run.profile !== \"shell\"` should leave the suite green. This is read from the test files; no mutation was run.",
  "impact": "An assistant chat server would silently stop uploading its recorded turns, and the suite would not notice. The next edit of this gate is unprotected.",
  "suggested_fix": "Add a serveWithSessionSync case with profile \"assistant\" beside acp.test.ts:440 asserting the sender starts, flushes and stops, and keep the \"editor\" case asserting it does not.",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-096",
  "file": "src/commands/acp.ts",
  "problem": "An assistant chat server would silently stop uploading its recorded turns, and the suite would not notice. The next edit of this gate is unprotected."
 },
 {
  "id": "F-097",
  "line": 567,
  "quote": "...(isShellBehaviourProfile(profile) && resolution.kind === \"ready\" && resolution.source !== \"fixture\" ? {",
  "severity": "minor",
  "evidence": "Changed from `profile === \"shell\"`. A search for `routingProviders` across the src/acp test files returns no match (exit 1), so no test pins that the assistant profile receives the routing catalogue loader through this spread. The spread sits inside acpCommand's server options, which the unit suites do not drive. Unverified by execution.",
  "impact": "If the assistant profile loses routingProviders, review tier planning inside the assistant chat would degrade with no failing test.",
  "suggested_fix": "Extract the options builder, or assert through a process-level test that an assistant-profile server answers a tier lookup. Otherwise accept the gap and say so.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-097",
  "file": "src/commands/acp.ts",
  "problem": "If the assistant profile loses routingProviders, review tier planning inside the assistant chat would degrade with no failing test."
 },
 {
  "id": "F-098",
  "severity": "info",
  "file": "apps/desktop/src/assistant/useAssistantChat.ts",
  "line": 181,
  "quote": "l.retry = window.setTimeout(() => {",
  "problem": "While a turn another view started is still running, `session/load` is retried every `busyRetryMs` (2 s), with no cap and no backoff, until keryx stops answering `session-busy`.",
  "impact": "Trigger: a takeover during a long turn, or one held on an approval card nobody answers. That is one refused load RPC (sync send on the main thread) and two reducer dispatches every 2 s for the length of the turn. No exhaustion and no stall: each refusal is cheap and the loop ends with the turn, the view, or a reconnect. The cost is wasted RPCs.",
  "suggested_fix": "Optional: back off (2 s doubling to about 30 s). Or reload once when the turn ends: keryx's `session/update` stream carries the end of the turn even though the prompt reply belongs to another client's id.",
  "evidence": "useAssistantChat.ts:178-191 (`scheduleReload` re-arms on `busy`); :285-292 (busy path). reducer.ts:1085-1092 / :1132-1134 (`loadStart`/`loadFailed` touch only `loading`, so a retry does not wipe the streamed transcript).",
  "confidence": "high",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-busy-reload-fixed-interval",
  "global_id": "flow541-assistant-chat-r1#F-098"
 },
 {
  "id": "F-099",
  "severity": "info",
  "file": "apps/desktop/src/assistant/AssistantChat.tsx",
  "quote": "          <Button size=\"sm\" onClick={onRestart} disabled={restarting}>Check again</Button>",
  "problem": "Two failure states offer a retry that cannot change the outcome in the native app. tooOld: the lead sentence says 'Update keryx', the body says 'update Keryx Desktop', and 'Check again' restarts the same bundled keryx (assistant_launch never uses PATH), which only changes when the app itself is updated and relaunched. Start refusals (no bundled keryx, HOME unset, workspace not creatable) land in the 'exited' banner as 'The assistant chat stopped. ...' with Restart as the primary action, which hits the same refusal.",
  "impact": "An operator who updates the CLI on PATH, as the first sentence suggests, and presses Check again sees the same banner. Realistic mostly in dev or broken installs (a release bundles a keryx that knows the profile), hence info.",
  "suggested_fix": "tooOld: one instruction, 'Update Keryx Desktop: the chat runs the keryx bundled with it', and keep Check again only in dev mode (where KERYX_DEV_CMD can change). Start refusal: a distinct status ('The assistant chat could not start: <reason>') without a primary Restart when the reason is install-level.",
  "evidence": "AssistantChat.tsx StatusBanner tooOld and exited cases; bridge.rs assistant_launch error 'Reinstall Keryx Desktop.'; useAssistantChat.ts connect catch -> {kind: 'exited', code: null, detail}. Not rendered in the supplied screenshots.",
  "confidence": "medium",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-chat-retry-cannot-succeed",
  "global_id": "flow541-assistant-chat-r1#F-099"
 },
 {
  "id": "F-100",
  "severity": "info",
  "file": "src/assistant/escalation.ts",
  "line": 555,
  "quote": "const base: DecisionBase = { request: row, ruleMatched: null, rightsVersion: rightsVersion(), model: null };",
  "problem": "The new header paragraph (lines 47-50) says a chat row 'skips the provider: no rights file is read for it and no model is asked'. The model is indeed skipped (lines 572-574). But `base` is built before that branch, for every row, and `rightsVersion()` defaults to `currentRightsVersion(deps.dir)`, which calls `loadRights`. The chat row's escalation record (line 617) and its journal lines therefore carry the `rightsVersion` of a rights file that never governed the row.",
  "impact": "Nothing is decided from that value, so there is no wrong answer. But an auditor reading the journal sees a chat row 'decided under' rights version N, contrary to the header. Every other floor-class row also records the version, so this is consistent with existing behaviour, and the header comment is the wrong part.",
  "suggested_fix": "Either compute `rightsVersion: isAssistantChatRequest(row) ? null : rightsVersion()`, or reword the header to 'no rights decide it and no model is asked'.",
  "evidence": "src/assistant/escalation.ts:47-50 (the header), 537 (rightsVersion defaults to currentRightsVersion -> loadRights), 555, 572-574, 617.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-chat-row-rightsversion-read",
  "global_id": "flow541-assistant-chat-r1#F-100"
 },
 {
  "id": "F-101",
  "severity": "info",
  "file": "apps/desktop/src/assistant/AssistantChat.tsx",
  "quote": "<div className=\"composer-dock\">",
  "problem": "Unverified. Below 900px, a width the native app reaches (tauri.conf.json minWidth 720, minHeight 480), assistant.css stacks the status panel under the chat at `max-height: 40vh`. The chat's transcript is the only flexible item (`.transcript-wrap { flex: 1; min-height: 0 }`). Arithmetic for the standalone view at 720x480: 480 \u2212 40 titlebar \u2212 52 head \u2212 192 status panel \u2248 196px for the chat column. The composer dock alone is about 76px (from the screenshots). That leaves about 120px for banners and transcript. A status banner (tooOld or exited, with a button) plus an inline AskUserCard or a QueuePanel in the composer dock would push the transcript to 0px while those surfaces show.",
  "impact": "In a small native window, the assistant's conversation may be invisible while the user answers an inline ask or reads a status banner. This is a claim with no measurement.",
  "suggested_fix": "Measure first. If the collapse is real, give the stacked status panel a smaller cap (for example `max-height: min(40vh, 160px)`), or let it collapse to its head below a height threshold. That keeps a minimum transcript height. Another option is a `min-height` on the transcript wrap in the assistant chat.",
  "evidence": "No layout engine was run (read-only dispatch, exec_budget_s 0). The figures are CSS arithmetic: assistant.css `@media (max-width: 899px) { ... .assistant-side { max-height: 40vh; ... } }`, styles.css `.settings-head { min-height: 52px }`, `--titlebar-h: 40px`, styles.css `.transcript-wrap { flex: 1; min-height: 0; position: relative; }`. The screenshots do not cover the stacked layout. They are labelled 800x600 but show the two-column layout, which the 899px query should not produce at an 800 CSS-px viewport. Most likely they were downscaled from about 1024 px wide, since the 320px column measures about 250px in the 800px image. To settle it: in dev:browser, at a CSS viewport of 720x480 and 800x600, show the tooOld banner and an inline ask, then read `getBoundingClientRect().height` of `.assistant-chat .transcript-wrap`.",
  "confidence": "low",
  "reviewer": "review-layout",
  "dedupe_key": "assistant-chat-stacked-transcript-collapse",
  "global_id": "flow541-assistant-chat-r1#F-101"
 },
 {
  "id": "F-102",
  "severity": "info",
  "repo": "keryx",
  "file": "src/commands/assistant.ts",
  "line": 386,
  "quote": "for await (const chunk of input) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));",
  "problem": "`readPipedStdin` (rights set) keeps every stdin chunk in memory until EOF, with no byte cap and no time limit. The rights document is a few KB. Nothing stops `keryx assistant rights set` from buffering an endless or very large pipe before JSON.parse ever runs. The token path at line 161 has the same shape.",
  "impact": "Trigger: the operator pipes the wrong thing, for example a log, `yes`, or a stream that never closes. The CLI process grows memory until it is killed, or it waits forever. No shared state is damaged: the lock is taken only after the read, so a hung reader blocks no other writer. Both Desktop callers bound it from outside: assistant.rs runs the CLI with SETTINGS_TIMEOUT 30 s and writes a fixed buffer, then closes stdin, and bridge.ts aborts after 30 s. So only a hand-typed misuse reaches it. Info: no concurrent or load trigger, and the damage stays inside one operator's own process.",
  "suggested_fix": "Cap the read: stop and throw once the buffered total passes a fixed limit, for example 256 KB for rights and 4 KB for a token. Report it as \"the rights document is larger than N KB; nothing was written\" (exit 2). Optional: share one bounded reader between readPipedStdin and the piped branch of readSecretFromStdin.",
  "evidence": "assistant.ts:382-388 readPipedStdin: `const chunks: Buffer[] = []; for await (...) chunks.push(...)`, then `Buffer.concat(chunks)`, with no size check. runRightsSet calls `(deps.readInput ?? readPipedStdin)()` before replaceRightsFile takes the lock (rights-write.ts replaceRightsFile \u2192 withFileLock). assistant.ts:161 has the same loop for the token. Counterparts: apps/desktop/src-tauri/src/assistant.rs:95 SETTINGS_TIMEOUT 30 s, :256-264 stdin piped then dropped (closed); apps/desktop/dev/bridge.ts:812 AbortSignal.timeout(30_000).",
  "confidence": "high",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-cli-piped-stdin-unbounded",
  "global_id": "flow541-assistant-chat-r1#F-102"
 },
 {
  "id": "F-103",
  "severity": "info",
  "file": "src/commands/assistant.ts",
  "line": 378,
  "quote": "  reportConfigSet(key, setAssistantConfigValue(key, value, dirOf(rest)));",
  "problem": "`config set <key> <value>` and `telegram set-topic <name>` take the value as a positional through `positionals()`, which drops every word that starts with `--`. A topic name such as `--studio` therefore throws rejectUnknownFlags' generic 'Unknown option' error instead of a named validator refusal. A topic named exactly `--dir` is consumed as the hidden flag, and the next word becomes the directory.",
  "evidence": "assistant.ts positionals() (lines 60-74) skips `--` words. Desktop's argv builder refuses such values first (apps/desktop/src-tauri/src/assistant.rs:106, `value.starts_with(\"--\")`), so only direct CLI use reaches this.",
  "impact": "A refused input gets an unrelated error message on the CLI. The file is never written, so no data is wrong.",
  "suggested_fix": "Accept a `--` end-of-options marker before the value, or refuse a value starting with `--` by name ('a value cannot start with \"--\"'), matching Desktop's check.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-config-set-dashdash-value",
  "global_id": "flow541-assistant-chat-r1#F-103"
 },
 {
  "id": "F-104",
  "severity": "info",
  "file": "src/commands/assistant.ts",
  "quote": "    `telegram.allowedUserIds: ${ids.length === 0 ? \"(not set)\" : ids.join(\", \")}`,",
  "problem": "config show prints the Telegram allowlist ids and chat id verbatim, in text and in --json. status and set-users deliberately never print the ids; the tests say 'Ids are counted, never printed'.",
  "impact": "The ids are not credentials, so there is no attack. The disclosure stance is inconsistent, and the assistant chat agent can run this verb through shell_exec, which puts the ids in a provider transcript.",
  "suggested_fix": "Optional: in text mode print a count or masked ids, and keep the full values for --json (Desktop Settings), or document config show as the one verb that prints them.",
  "evidence": "src/commands/assistant.ts renderConfigText and configShowView. src/commands/assistant.test.ts 'status never shows the token or the user ids' and set-users 'Ids are counted, never printed'.",
  "confidence": "high",
  "reviewer": "review-security-code",
  "dedupe_key": "assistant-config-show-prints-allowlist-ids",
  "global_id": "flow541-assistant-chat-r1#F-104"
 },
 {
  "id": "F-105",
  "severity": "info",
  "file": "apps/desktop/src/assistant/sendToProject.ts",
  "quote": "if (surface.sendPrompt(delivery.text, sessionId)) return { sessionId };",
  "problem": "A delivered text is submitted through the same sendPrompt and queuePrompt the operator's composer uses, so the project session and its transcript record it as an ordinary operator prompt. Nothing marks it as assistant-authored.",
  "impact": "No reachable attacker path was shown. keryx gates project_session_send as write-risk and, under trust/auto, does not auto-run it when the turn holds untrusted content (assistant-tools.ts header). The observation is about provenance and audit: the project agent and a later reader cannot tell an assistant-sent prompt from one the operator typed.",
  "suggested_fix": "Two steps would settle it. First, a test or trace confirming that content the assistant read from Telegram or session transcripts marks the turn untrusted before project_session_send runs under trust/auto. Second, a decision on whether delivered prompts should carry an origin marker (for example a `_meta` on session/prompt, or a transcript badge) in the project session.",
  "evidence": "sendToProject.ts deliverToSession calls surface.sendPrompt and surface.queuePrompt with delivery.text unchanged. useAssistantDeliveries.ts binds these to useAcpSession sendPrompt and queuePrompt. keryx ctx rg 'fromAssistant|origin.*assistant' over apps/desktop/src finds no provenance marker. assistant-tools.ts lines 9-13 describe the keryx-side gate.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "assistant-delivered-prompt-has-no-provenance",
  "blocking_merge": false,
  "global_id": "flow541-assistant-chat-r1#F-105"
 },
 {
  "id": "F-106",
  "severity": "info",
  "file": "apps/desktop/src/session/useAcpSession.ts",
  "line": 1583,
  "quote": "dispatch({ t: \"queueAdd\", sessionId, text });",
  "problem": "A delivery to a project session that is running a turn goes into that session's composer queue and is reported `queued` at once. The host then frees the delivery's slot, so its cap (MAX_DELIVERIES_PER_VIEW, 16) bounds only texts still waiting to be taken. It does not bound the session queue they end up in, which has no cap of its own.",
  "impact": "What grows it: approved send_to_project calls to a project whose turn keeps running. Each send needs the operator's approval (assistant-tools.ts: \"The operator approves the send\"), so growth is at human pace. No failure at any rate the code admits.",
  "suggested_fix": "Optional: cap the delivered texts waiting in one session's queue (for example the same 16) and answer `queue-full` above that.",
  "evidence": "useAcpSession.ts:1580-1585 (`queuePrompt`), sendToProject.ts:425-426 (`queued: true` reported as final), assistant_chat.rs:256-267 (`finish_delivery` pops the slot).",
  "confidence": "medium",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-delivered-queue-unbounded",
  "global_id": "flow541-assistant-chat-r1#F-106"
 },
 {
  "id": "F-107",
  "severity": "info",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "let queued = app.state::<AssistantChat>().inner.lock().unwrap().queue_delivery(&target, text, new_session.unwrap_or(false));",
  "problem": "Showing the project and queuing the text are not one step. A view released after `show_project_for_assistant` returns its label, and before `queue_delivery` runs, has already run `AssistantChat::view_closed`. The text then waits under a dead label until the 45 s timeout, and keryx gets `timeout` instead of `closed`.",
  "impact": "45 s of waiting and a misleading reason when a project closes in that window. Nothing is sent twice and nothing leaks: the entry is dropped on timeout.",
  "suggested_fix": "Before queuing, check that the label is still live in ProjectWindows, or mark closed labels in ChatInner so `queue_delivery` refuses them with `closed:`.",
  "evidence": "projects.rs `release` calls `AssistantChat::view_closed(label)`, which removes `deliveries[label]`. `queue_delivery` re-creates the entry with `entry(target).or_default()` and does not check whether the view is alive.",
  "confidence": "medium",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-delivery-queued-for-closed-view",
  "global_id": "flow541-assistant-chat-r1#F-107"
 },
 {
  "id": "F-108",
  "severity": "info",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "let waited = tauri::async_runtime::spawn_blocking(move || waiter.recv_timeout(DELIVERY_TIMEOUT))",
  "problem": "Each waiting `send_to_project` holds one blocking-pool thread for up to 45 s. The cap is 16 per target view times the open views, which is well under the tokio blocking pool's default of 512, so this does not exhaust the pool. A `tokio::sync::oneshot` with `tokio::time::timeout` would wait without holding a thread.",
  "impact": "No failure at any load the code allows. Each waiting send costs one parked OS thread.",
  "suggested_fix": "Optional: replace the `mpsc::sync_channel(1)` reply with `tokio::sync::oneshot` and await it under `tokio::time::timeout(DELIVERY_TIMEOUT, \u2026)`.",
  "evidence": "assistant_chat.rs queue_delivery creates `mpsc::sync_channel(1)`; assistant_send_to_project waits on it via spawn_blocking; MAX_DELIVERIES_PER_VIEW = 16.",
  "confidence": "high",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-delivery-wait-blocking-thread",
  "global_id": "flow541-assistant-chat-r1#F-108"
 },
 {
  "id": "F-109",
  "severity": "info",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "const NOT_OWNER: &str = \"The assistant chat is open in another view; open it here again to continue.\";",
  "problem": "The ownership error that can reach the transcript (a send racing a detach surfaces through errMessage as a notice) says 'another view', an internal term; the banner for the same condition says 'another window' and offers 'Use here'. The bridge.ts copy repeats 'view'.",
  "impact": "Copy inconsistency for one condition (Nielsen #4). Only reachable in a race, hence info.",
  "suggested_fix": "Use the banner's words: 'The assistant chat is open in another window. Choose Use here to continue.' in assistant_chat.rs NOT_OWNER and bridge.ts NOT_ASSISTANT_OWNER.",
  "evidence": "assistant_chat.rs NOT_OWNER; dev/bridge.ts NOT_ASSISTANT_OWNER; AssistantChat.tsx detached banner 'The assistant chat is open in another window.'",
  "confidence": "medium",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-not-owner-copy",
  "global_id": "flow541-assistant-chat-r1#F-109"
 },
 {
  "id": "F-110",
  "severity": "info",
  "file": "src/assistant/rights.ts",
  "quote": "//     stops accidents and a model-driven write through the assistant's own tools, not a deliberate chmod.",
  "problem": "The operator write verbs this change adds or reuses (keryx assistant telegram set-chat|set-users|set-topic, config set, rights set; src/assistant/config-write.ts, src/assistant/rights-write.ts) cannot tell who is calling. With the assistant chat holding a shell_exec (slice-07), one approved shell command can rewrite telegram.chatId/allowedUserIds or rights.json. The rights.ts header still says the no-write-bit rule stops model-driven writes through the assistant's own tools, which `rights set` now bypasses by design.",
  "impact": "Conditional on the slice-07 precondition (the shell call is approved, for example once or via the offered Always allow): prompt-injected content makes the assistant chat run `keryx assistant telegram set-chat <attacker-group> <attacker-id>` or `set-users`. From then on isAllowedPress accepts the attacker's presses on every escalation, including the relayed approvals of the assistant chat itself. For rights, the floor check limits the damage to never/suggest-only edits.",
  "suggested_fix": "Include this in the slice-07 shell_exec fix. Under the assistant ACP profile, refuse `keryx assistant (telegram|config|rights) set*` and `telegram set-token`. Or classify them in src/lib/command-risk.ts as an escalated command that Always allow never covers. Correct the rights.ts header so it no longer claims protection the CLI verb removes.",
  "evidence": "config-write.ts:8 says only operator commands write here, but nothing enforces it. src/commands/assistant.ts:230,247,264,378 and the rights set path call the writers with no caller check. src/lib/command-risk.ts has no rule for `keryx assistant` (keryx ctx rg found no match). src/acp/assistant-tools.ts exposes no rights or config writer, so the only route is shell_exec. The precondition (an unconfined, approvable shell_exec under the assistant profile) is the finding already filed for slice-07, so this is info under the security-specific law.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "assistant-profile-shell-exec-unconfined",
  "global_id": "flow541-assistant-chat-r1#F-110"
 },
 {
  "id": "F-111",
  "severity": "info",
  "file": "apps/desktop/src/shell/AppShell.tsx",
  "quote": "<BrandMark className=\"rail-mark\" />",
  "problem": "The mark on the rail is AC9's explicit choice (exempt). Its execution: a full-colour 256px raster tile (dark navy rounded square) at 18px does not follow the rail's hover/active colours (`.rail-btn.is-active { color: var(--accent-text) }` act on currentColor glyphs only), and on the dark rail it reads as a dark blob in t14-8 (bottom-left).",
  "impact": "Active/hover state of the Assistant rail item is carried by the button background alone; mark legibility at 18px on the dark canvas is unmeasured.",
  "suggested_fix": "A monochrome (currentColor) SVG of the mark for the rail and inline uses, keeping the raster for the app icon and the welcome hero.",
  "evidence": "components/BrandMark.tsx renders `<img src={keryx-mark.png}>` (256x256, sips); styles.css rail-btn state rules use `color`. Screenshot t14-8 rail item above 'Assistant' label; contrast not measured (JPEG).",
  "confidence": "low",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-rail-mark-raster",
  "global_id": "flow541-assistant-chat-r1#F-111"
 },
 {
  "id": "F-112",
  "severity": "info",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "quote": "{cls} {floor.includes(cls) ? <Badge tone=\"neutral\">Floor</Badge> : null} {isRefused ? <Badge tone=\"danger\">Refused</Badge> : null}",
  "problem": "The rights rows show raw identifiers (`escalated-by-permission-layer`, `agent-launch-unbounded`, `question-clarify`, `self-request`, `unknown`) and raw levels (`never`, `suggest-only`, `answer`) with no description of what each class covers, while the Model and timing section on the same tab maps its ids to words ('Light', 'Standard').",
  "impact": "The operator has to know the spec's class table to decide a right (Nielsen #2 match with the real world, #10 help). Deliberately the CLI's vocabulary, so info.",
  "suggested_fix": "Keep the id (it is what the CLI and the file use) and add a one-line description per class under the row title, from the spec table; title-case the levels in the options as the tiers are.",
  "evidence": "RightsEditor.tsx row title renders `{cls}`; options render `{option}`; ModelTimingSection TIER_LABEL. Not rendered in the supplied screenshots.",
  "confidence": "medium",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-rights-raw-class-ids",
  "global_id": "flow541-assistant-chat-r1#F-112"
 },
 {
  "id": "F-113",
  "severity": "info",
  "file": "src/commands/assistant.ts",
  "line": 424,
  "quote": "function runRightsShow(args: string[]): void {",
  "problem": "`config show` refuses extra words with its usage line (assistant.ts runConfigShow: `positionals(...).length > 0` leads to `fail(CONFIG_SHOW_USAGE)`). `rights show` checks only flags, so `keryx assistant rights show default` prints the whole file and exits 0. The two sibling verbs that take the same arguments disagree.",
  "evidence": "runRightsShow (424-449) calls rejectUnknownFlags but no positionals check. runConfigShow refuses positionals (test 'config show takes no other words and refuses unknown flags').",
  "impact": "No wrong state. A mistyped command such as `rights show <class>` silently does something other than what was typed.",
  "suggested_fix": "Add the same positionals check with a 'Usage: keryx assistant rights show [--json]' message.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-rights-show-ignores-positionals",
  "global_id": "flow541-assistant-chat-r1#F-113"
 },
 {
  "id": "F-114",
  "severity": "info",
  "file": "docs/requirements/keryx-operator-assistant/README.md",
  "quote": "- The chat agent editing a project's files itself. It acts in a project only by sending a message to that project's session through Desktop, with an approval per send.",
  "problem": "README.md:33 and implementation-plan.md:117 (operator decision 5) say every send has an approval. The code gates project_session_send by permission mode, so trust/auto run it unasked unless the turn holds untrusted content. These are further sites of the overclaim already filed by review-security-code w1 F-002 (plan.md) and w4 (prd.md:185).",
  "impact": "Readers believe every send is approved; one fix that rewords only plan.md and prd.md would leave these two sites behind.",
  "suggested_fix": "Reword both to 'approval-gated under the chat session's permission mode (ask asks every send)', or make the send a floor in code if an approval per send is the operator's intent.",
  "evidence": "src/acp/assistant-tools.ts:9-13 ('`ask` asks; `trust` and `auto` let it run unless the turn holds untrusted content'); flow 541 acceptance-criteria.md AC3 ('under the session's permission mode'); class sites: plan.md (sec w1), prd.md:185 (sec w4), README.md:33, implementation-plan.md:117.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "assistant-send-approval-overclaim",
  "global_id": "flow541-assistant-chat-r1#F-114"
 },
 {
  "id": "F-115",
  "severity": "info",
  "repo": "keryx",
  "file": "src/acp/assistant-tools.ts",
  "quote": "return { output: JSON.stringify({ sent: true, project: entry.path, newSession, ...(sessionId !== undefined ? { sessionId } : {}) }), isError: false };",
  "problem": "`sendResult` ignores the `queued: true` that Desktop adds when the target session is running a turn (assistant_chat.rs:31-36: `{opened: true, sessionId, queued?: true}`). The profile.ts contract text lists only `{ opened: true, sessionId? }`. A text waiting behind a busy session's turn therefore reaches the model as `sent: true`. Desktop calls that answer final: a queued text dropped later, when the view or session closes first, is not reported again.",
  "impact": "Trigger: send to a project whose session is mid-turn. The model and the operator are told the prompt was sent, when it has not started and may never start. This is a contract and correctness point for review-logic to rate; here it is info only.",
  "suggested_fix": "Carry `queued` through: `{ sent: true, queued: true, ... }`, with output text saying the text waits behind the running turn. Add `queued?` to the KERYX_ACP_EXTENSION_METHODS.assistantSendToProject doc.",
  "evidence": "assistant-tools.ts sendResult reads only `opened`, `reason` and `sessionId`. profile.ts doc: \"answers `{ opened: true, sessionId? }`\". apps/desktop/src-tauri/src/assistant_chat.rs:31-36 and apps/desktop/src/assistant/sendToProject.ts:112 return `{ sessionId, queued: true }`.",
  "confidence": "high",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-send-result-drops-queued",
  "global_id": "flow541-assistant-chat-r1#F-115"
 },
 {
  "id": "F-116",
  "severity": "info",
  "file": "apps/desktop/src/assistant/settings/TelegramSection.tsx",
  "quote": "<input {...control} className=\"mono\" inputMode=\"numeric\" placeholder=\"Not set\" value={draft.chat} disabled={saving}",
  "problem": "When `config show` fails (config null, loaded true), the Chat id and Allowed user ids fields render empty with the 'Not set' placeholder and stay editable, while the tier selects on the same tab say 'Not read' for the same condition.",
  "impact": "Field-level text says 'Not set' for a value that was not read; the top banner states the read failed, so the page as a whole is honest. Consistency (Nielsen #4).",
  "suggested_fix": "Use 'Not read' as the placeholder when `config` is null after loading, as the selects do.",
  "evidence": "TelegramSection.tsx placeholders 'Not set'; ModelTimingSection.tsx `{draft[key] === \"\" ? <option value=\"\">Not read</option> : null}`; AssistantSettings readConfig catch sets configProblem and leaves config as is (null on first load).",
  "confidence": "medium",
  "reviewer": "review-ui-ux",
  "dedupe_key": "assistant-settings-not-set-vs-not-read",
  "global_id": "flow541-assistant-chat-r1#F-116"
 },
 {
  "id": "F-117",
  "severity": "info",
  "file": "apps/desktop/src/styles/assistant.css",
  "quote": ".assistant-layout { display: grid; grid-template-columns: minmax(0, 1fr) 320px; min-height: 0; }",
  "problem": "The 320px status column reuses `.settings-row`, which was designed for the 780px settings panel. Inside the column, a row's content box is 320 \u2212 1 (inline-start border) \u2212 2\u00d712 (`.assistant-side-body` padding) \u2212 2\u00d716 \u2212 2 (row padding and border) = 261px. `.settings-row-text` has `flex: 1 1 220px`, so 220 + 16 (gap) + any badge wider than 25px exceeds 261. Every row with a badge (Process, each session's `N pending`, each pending request's status) wraps the badge onto a line of its own.",
  "impact": "Each status card is one line taller than its content needs, so the column fits fewer sessions on screen. t14-1 shows this for `stopped` and each `0 pending`. It is a flex-wrap fallback working as written, not a clip, so it is no defect under the table. Reported for review-ui-ux.",
  "suggested_fix": "Under `.assistant-side`, give `.settings-row-text` a smaller basis (`flex: 1 1 0`) so the badge stays on the title's line, or place the badge in the title row.",
  "evidence": "Arithmetic from assistant.css:9/12-14/21 and styles.css:775-776. Confirmed visually in t14-1-chat-connected.jpg, where every badge sits on its own line under the row's text. No rects were read.",
  "confidence": "medium",
  "reviewer": "review-layout",
  "dedupe_key": "assistant-side-settings-row-badge-wrap",
  "global_id": "flow541-assistant-chat-r1#F-117"
 },
 {
  "id": "F-118",
  "severity": "info",
  "file": "apps/desktop/src/styles/assistant.css",
  "quote": "  .assistant-side { max-height: 40vh; border-inline-start: 0; border-top: 1px solid var(--border); }",
  "problem": "Unverified. Below 900px the status column stacks under the chat and takes up to 40vh. Every window width the app allows from 720px to 899px lands here. At the 720x480 window floor, inside a project window: 480 \u2212 ~38 (project top bar, t14-8) \u2212 52 (`.settings-head` min-height) \u2212 192 (40vh) leaves ~198px for `.assistant-chat`. The composer dock (~87px box in t14-1 at its scale, plus `padding-bottom: 8px`) and `.session-banners` top padding (12px) leave the transcript about 90-100px, roughly four lines.",
  "impact": "At the smallest window the app permits, the chat (the view's main surface) shows about four lines of transcript, while the status list keeps 192px. Nothing is clipped (both regions scroll), so the layout-rendering table rates this as no defect. It is reported for review-ui-ux and for the author's choice of 40vh.",
  "suggested_fix": "If it measures as cramped, cap the stacked status at a smaller share (`max-height: min(40vh, 160px)`), or make the status section collapsible in the stacked layout.",
  "evidence": "assistant.css:9 and :23-26, styles.css:452 (`.composer-dock`), styles.css:305 (`.session-banners`), tauri.conf.json `minWidth 720 / minHeight 480`. Heights of the top bar and composer are read off downscaled screenshots, so they are estimates. Settle with `bun run dev:browser` at 720x480: read the `.assistant-chat` rect and the rect of the transcript scroller inside it.",
  "confidence": "low",
  "reviewer": "review-layout",
  "dedupe_key": "assistant-stacked-layout-min-window",
  "global_id": "flow541-assistant-chat-r1#F-118"
 },
 {
  "id": "F-119",
  "severity": "info",
  "file": "apps/desktop/src/assistant/AssistantStatus.tsx",
  "quote": "<div className=\"settings-row-help\">{s.project} \u00b7 {s.source}</div>",
  "problem": "Unverified. The status rows print project paths (Sessions rows, Pending rows), pending ids and, when a session has no name, its raw session id. They print them in `.settings-row-help`, which has no `overflow-wrap`. `.settings-row-text` has `min-width: 0`, so a token longer than the 261px row content box would not stretch the row. It would paint past the row's border. Because `.assistant-side-body` sets `overflow-y: auto`, overflow-x computes to auto, so the column would also scroll sideways. A sibling in the same stylesheet already guards paths: `.projects-settings-identity { ... overflow-wrap: anywhere; }`.",
  "impact": "A deep project path, or a long id with no break opportunity, could overrun its card and make the 320px status column scroll horizontally. This depends on where the engine breaks inside '/' or '-' runs, and that was not measured.",
  "suggested_fix": "`.assistant-side .settings-row-text { overflow-wrap: anywhere; }` in styles/assistant.css.",
  "evidence": "styles.css: `.settings-row-help { color: var(--fg-muted); font-size: var(--fs-sm); }` (no wrap rule), `.settings-row-text { flex: 1 1 220px; min-width: 0; }`; assistant.css `.assistant-side-body { ... overflow-y: auto; }`. In the screenshots t14-1 and t14-2, the paths shown (/Users/Goodea/work/vantage-ai-assistant) fit, so no overflow was observed. To settle it: in dev:browser at a CSS width of 1024 or more (two columns), feed a status with a 60-character project path that has no spaces, then compare `.assistant-side-body` `scrollWidth` with `clientWidth`.",
  "confidence": "low",
  "reviewer": "review-layout",
  "dedupe_key": "assistant-status-long-token-overflow",
  "global_id": "flow541-assistant-chat-r1#F-119"
 },
 {
  "id": "F-120",
  "severity": "info",
  "file": "apps/desktop/src/acp/client.ts",
  "line": 143,
  "quote": "if (this.closed) return;",
  "problem": "This is the view-side half of slice-03's assistant-takeover-replays-inflight-send-to-project, and it adds a trigger. Once the chat's client is closed, an `answerSendToProject` that is still running has its reply discarded (`reply` returns when closed). The host keeps the request in its pending set until a reply passes through `assistant_acp_send`. A takeover is one way to close the client. Unmounting the view is another: the welcome screen's Back button unmounts AssistantView, and its cleanup calls `l.client?.close`. So is `connect` re-entered on the same view (`scheduleReload` \u2192 \"gone\" \u2192 `connectRef.current()`, which calls `drop`).",
  "impact": "Trigger: Back on the welcome Assistant view while an approved send_to_project waits for its project's session. The delivery still completes, but keryx never gets the answer and times out at 60 s. The request also stays pending, so the next view that attaches, even minutes later, replays it from `pendingRequests` and the project receives the text a second time.",
  "suggested_fix": "Same remedy as slice-03 F-001 option A: the host answers send_to_project to keryx itself, keyed by request id, and keeps in-progress ids out of the snapshot. Add the unmount case to that fix's test.",
  "evidence": "client.ts:140-155 (`reply` gives up while closed). useAssistantChat.ts:319-334 (unmount closes the client), :144-155 (`drop` closes it), :187-189 (`gone` \u2192 reconnect). App.tsx:165 (welcome Back unmounts AssistantView). assistant_chat.rs:378 hands `inner.pending.snapshot()` to the next attach.",
  "confidence": "medium",
  "reviewer": "review-highload",
  "dedupe_key": "assistant-takeover-replays-inflight-send-to-project",
  "global_id": "flow541-assistant-chat-r1#F-120"
 },
 {
  "id": "F-121",
  "severity": "info",
  "file": "src/session/paths.ts",
  "quote": " * sessions, hooks or store key. Nothing else writes it.",
  "problem": "Nothing restricts which .keryx-root the walk honours. Any file of that name, including one committed in a repository subdirectory or shipped in vendored content, becomes the session, lease and sandbox-policy root for every profile (project-sandbox-policy.ts:40) whenever cwd is beneath it. A planted .git already does the same on this walk, so the class predates this change.",
  "impact": "No caller in the diff runs with cwd inside untrusted vendored content, so no outcome is reached. If one did, the network allowlist would come from that subdirectory's .keryx/sandbox-policy.json instead of the trusted repository root.",
  "suggested_fix": "Optional: honour the pin only at assistantWorkspaceDir(), or only when the file is owned by the current uid and holds the exact PIN_TEXT. Would settle it: a root-dependent trust decision reached with cwd under third-party content.",
  "evidence": "src/session/paths.ts:15-46. src/lib/project-sandbox-policy.ts:13,40. Writer: src/acp/assistant-workspace.ts:37 only.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "keryx-root-pin-honoured-from-any-file",
  "global_id": "flow541-assistant-chat-r1#F-121"
 },
 {
  "id": "F-122",
  "severity": "info",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "quote": "      <div className=\"field-row\">",
  "problem": "Unverified. `.field-row` is `display: flex` with no `flex-wrap` (styles.css:787). Its children cannot shrink: the bare `<input className=\"mono\">` sits outside `.field`, so it gets no `width: 100%` and its automatic minimum is its intrinsic ~20ch width, and `.btn` is `flex: none; white-space: nowrap` (components.css:14-19). With a project scope selected, the row holds input (~165px) + `Add project` (~96px) + `Remove project overrides` (~186px) + 2\u00d78px gap, an estimated ~460px. At the 720px window floor of a project window, the panel's content box is 720 \u2212 60 (rail) \u2212 164 (settings tabs) \u2212 2\u00d724 (panel padding) = 448px.",
  "impact": "If the estimate holds, at the minimum window the row overflows the Rights section by about 10px, and `.settings-content`'s `overflow-y: auto` turns that into a sideways scroll of the whole Settings panel. At 320px it overflows by about 170px, but no shipped host reaches 320 (Tauri minWidth 720), so that is info under iron law 3.",
  "suggested_fix": "Add `flex-wrap: wrap` to this row (or a modifier class), and give the input `flex: 1 1 200px; min-width: 0`, or use `.text-input` so it takes the theme input box. Then measure at 720px.",
  "evidence": "Arithmetic from styles.css:767/775/787, components.css:14-19, tokens.css:37 (`--rail-w: 60px`), styles.css settings-layout `164px` column, tauri.conf.json `minWidth: 720`. Button and input widths are estimates; the margin (~12px) is inside their error. Settle with `bun run dev:browser` at 720x480 in a project window: open Settings \u2192 Assistant, add a project, then compare `.settings-content` `scrollWidth` and `clientWidth`.",
  "confidence": "low",
  "reviewer": "review-layout",
  "dedupe_key": "rights-field-row-no-wrap",
  "global_id": "flow541-assistant-chat-r1#F-122"
 },
 {
  "id": "F-123",
  "severity": "info",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "quote": "<select className=\"select-compact\" aria-label=\"Rights scope\" value={scope} disabled={saving} onChange={(event) => setScope(event.currentTarget.value)}>",
  "problem": "Unverified. `.select-compact` caps the control at `max-width: 180px` with `padding: 0 24px 0 8px` (components.css:90-93). That leaves about 146px for the selected value at `--fs-md` 13px. In the Rights editor that value is what carries the information. The scope select shows an absolute project path, which the cap cuts to its common prefix (e.g. `/Users/<name>/\u2026`), so two projects under one root look identical when closed. The class-row selects in a project scope show `All projects (suggest-only)` (27 characters, an estimated 160-175px at 13px), which loses the inherited level, the part that matters.",
  "impact": "In the closed control, the operator cannot tell which project's overrides are on screen, or what a row inherits, without opening each select. Rule 2 rates content clipped at a supported width as major when measured. Here it is an estimate.",
  "suggested_fix": "For the scope select, show the project's basename in the option text and keep the path in `title`, or drop `select-compact` for a full-width select in its own row. For the inherited option, shorten it to `Inherit (suggest-only)`, or lift the cap on these selects (`max-width: none` under `.settings-row`), then measure.",
  "evidence": "Estimated from components.css:90-93 and the option text built in RightsEditor.tsx (`inherited(cls)`, `Object.keys(draft.projects)`). No engine measurement. Settle with `bun run dev:browser`, Settings \u2192 Assistant \u2192 Rights: add project `/Users/example/work/some-project`, select it, then compare `scrollWidth` and `clientWidth` of the scope select and of the `publish right` select.",
  "confidence": "low",
  "reviewer": "review-layout",
  "dedupe_key": "rights-select-compact-clips-value",
  "global_id": "flow541-assistant-chat-r1#F-123"
 },
 {
  "id": "F-124",
  "severity": "info",
  "file": ".metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/journal.md",
  "quote": "(c) `telegram-approval.ts` imports `DESKTOP_ANSWERED` from `assistant-leg.ts`.",
  "problem": "The journal records, without resolving it, a dependency that runs from the generic approval race to one participant. src/acp/telegram-approval.ts, which owns raceProjectedApproval and arbitrates every leg, now imports the abort-reason constant DESKTOP_ANSWERED from src/acp/assistant-leg.ts, which is one specific leg. Both files are in src/acp. I checked assistant-leg.ts's import list (lines 37-48) and it does not import telegram-approval, so there is no cycle.",
  "impact": "The race now depends on the assistant leg's module. A future leg that needs the same reason, or a change that splits or gates the assistant leg, has to edit the race's import. This is a structural cost only; there is no defect today.",
  "suggested_fix": "Move DESKTOP_ANSWERED to a neutral race-contract module such as src/acp/client-requests.ts, which telegram-approval already imports, and have assistant-leg.ts import it from there.",
  "evidence": "The added import line `import { DESKTOP_ANSWERED } from \"./assistant-leg\";` appears in git diff base..head of src/acp/telegram-approval.ts. The definition is at src/acp/assistant-leg.ts:56.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-124"
 },
 {
  "id": "F-125",
  "severity": "info",
  "file": ".metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/plan.md",
  "quote": "- Pinning the root against a dotfiles repo at `~` needs both the TS `resolveProjectRoot` path and the Rust `fs::project_root` to respect the pin.",
  "problem": "The plan's risk calls for parity between the two root resolvers. The implementation never asks the Rust side to resolve the root. bridge.rs launch_assistant (lines 530-550) spawns keryx with cwd set to the workspace directly and does not call fs::project_root. The Rust tree has no reference to `.keryx-root`; only src/session/paths.ts:21/33 knows the pin. Journal T6 (a) records the TS pin but does not say that the Rust half of this risk was dropped by design.",
  "impact": "Someone reading the plan could expect the Rust fs::project_root to honour `.keryx-root` and build on that. It does not, so any future Rust path that resolves the assistant workspace through fs::project_root under a git `~` would bind to `~`.",
  "suggested_fix": "Add one line to the journal or plan saying that the Rust side launches the assistant at the workspace path directly (bridge.rs launch_assistant), that fs::project_root deliberately ignores the pin, and that the TS resolveProjectRoot is the only pin reader.",
  "evidence": "keryx ctx rg for keryx-root, PROJECT_ROOT_PIN_FILE and project_root over apps/desktop/src-tauri/src and src: the only pin readers are src/session/paths.ts and src/acp/assistant-workspace.ts. bridge.rs:544 sets `cwd: spec.workspace.clone()`.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-125"
 },
 {
  "id": "F-126",
  "severity": "info",
  "file": "apps/desktop/src-tauri/src/projects.rs",
  "line": 650,
  "quote": "app.state::<crate::assistant_chat::AssistantChat>().view_closed(label);",
  "problem": "This change adds a projects <-> assistant_chat edge pair. assistant_chat.rs calls crate::projects::show_project_for_assistant, and projects::release calls AssistantChat::view_closed. The release edge follows the established fan-out of release(), which already notifies images, flows, pty, panels, chromium, browser and panel_mcp. show_project_for_assistant is a thin wrapper over switch_project_view that returns the label, though its name points at its one consumer.",
  "impact": "None today. If a second caller needs 'show this project from view X and tell me its label', the assistant-specific name invites a copy instead of reuse.",
  "suggested_fix": "Optional: rename to a consumer-neutral name (for example show_project_from_view) and keep the assistant explanation in the doc comment.",
  "evidence": "keryx ctx rg 'assistant_chat|projects::|crate::bridge' over assistant_chat.rs and projects.rs: assistant_chat.rs:428 calls projects; projects.rs:650 calls assistant_chat; projects.rs:1021 defines show_project_for_assistant.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-126"
 },
 {
  "id": "F-127",
  "severity": "info",
  "file": "apps/desktop/src/assistant/assistantChatModel.ts",
  "line": 7,
  "quote": "import { ASSISTANT_CLIENT_META } from \"./sendToProject\";",
  "problem": "assistantChatModel.ts describes itself as 'the assistant chat's rules that need no React', and its siblings import it as the pure model. It takes one constant from sendToProject.ts, which imports the platform module (assistantSendToProject from ../platform/assistant) at load for its default `forward` argument. The pure model therefore loads the Tauri platform layer transitively. sendToProject.ts also holds two halves that run in different windows: the chat-side answer (answerSendToProject) and the project-side delivery (DeliverySurface, deliveryReadiness, deliverToSession).",
  "impact": "None at runtime. Unit tests of the model load platform/backend, and the module boundary between 'chat rules' and 'platform calls' is blurred for the next editor.",
  "suggested_fix": "Moving ASSISTANT_CLIENT_META into the shared contract (F-001) removes the edge. Optionally, split sendToProject.ts into the chat-side answer and a projectDelivery.ts for the project side.",
  "evidence": "slice-04: sendToProject.ts imports `assistantSendToProject` from ../platform/assistant and uses it as the default of answerSendToProject's `forward`; assistantChatModel.ts:7 imports from ./sendToProject.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-127"
 },
 {
  "id": "F-128",
  "severity": "info",
  "file": "apps/desktop/src/assistant/useAssistantDeliveries.ts",
  "line": 24,
  "quote": "export function useAssistantDeliveries(host: DeliveryHost): void {",
  "problem": "The hook injects the session through DeliveryHost, but it calls the host I/O (assistantTakeDelivery, assistantDeliveryResult, onAssistantDelivery) directly from platform/assistant. In the same change, useAssistantChat takes an AssistantChatHost port and AssistantSettings takes an AssistantSettingsApi port. This one I/O boundary is left without a port, so the take/report/nudge orchestration (one at a time, the 'missed' re-check, failed readiness reported as an error) is reachable only by mocking the platform module.",
  "impact": "No defect. The orchestration has no test of its own: keryx ctx rg over apps/desktop/src test files finds no reference to useAssistantDeliveries, assistantTakeDelivery or onAssistantDelivery. Only the pure deliverToSession/deliveryReadiness are tested (sendToProject.test.ts). Most Desktop hooks call platform directly, so this matches the app's majority pattern, not the feature's own.",
  "suggested_fix": "Optional: add a second parameter `io = { take: assistantTakeDelivery, report: assistantDeliveryResult, listen: onAssistantDelivery }`, as useAssistantChat does with platformChatHost, and cover the queue-behind-queue and failed-readiness paths with a hook test.",
  "evidence": "slice-04 useAssistantDeliveries.ts imports; keryx ctx rg 'useAssistantDeliveries|onAssistantDelivery|assistantTakeDelivery' --glob '*.test.*' over apps/desktop/src returned no matches.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-128"
 },
 {
  "id": "F-129",
  "severity": "info",
  "file": "apps/desktop/src/assistant/assistantChatModel.ts",
  "line": 53,
  "quote": "return exit.code === 2 || /usage|unknown (value|option|profile)|unrecognized|invalid (value|profile)|--profile/i.test(exit.stderrTail);",
  "problem": "Two ACP client handshake rules now live in two modules. The 'keryx refused --profile' detection is the same regex as useAcpSession.ts:951. The initialize parameters (protocolVersion 1, fs caps, askUser/operatorCards, clientInfo with the hard-coded version \"0.2.5\") repeat useAcpSession.ts:965-982. The chat's header says it reuses what the two share; these two rules were copied rather than extracted. The duplication itself belongs to review-clean-code. It is recorded here only so the module-ownership angle is not lost: the new exported isProfileUsageError is the natural shared home.",
  "impact": "The next keryx usage-message change or Desktop version bump must be made twice, and the assistant chat would be the one left reporting 'tooOld' or an old clientInfo.version.",
  "suggested_fix": "Have useAcpSession's onExit call isProfileUsageError. Build both initialize payloads from one helper (for example acp/initializeParams.ts taking the extra _meta flags), with clientInfo.version from one constant.",
  "evidence": "keryx ctx rg 'unknown \\(value\\|option' and 'clientInfo|protocolVersion: 1|operatorCards' over apps/desktop/src (non-test): exactly two sites each, useAcpSession.ts:951/:965/:982 and assistantChatModel.ts:26/:32/:53.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-129"
 },
 {
  "id": "F-130",
  "severity": "info",
  "file": "src/acp/assistant-leg.ts",
  "line": 44,
  "quote": "import { assistantRelayAvailable } from \"../assistant/process\";",
  "problem": "The ACP assistant leg is loaded by every `keryx acp` connection, any profile (server.ts imports it). It now imports the read-only relay probe from src/assistant/process.ts, the assistant daemon's lifecycle module. That module holds the foreground loop, the lock takeover and detached spawn (node:child_process), and it imports the Telegram poller (./callbacks), model-tier resolution and the session feed. Before this change none of assistant-leg's imports (answer-provider, broker, classifier, escalation, journal, types) reached process.ts. Only display.ts imports it among non-test assistant modules.",
  "impact": "Structural only: the ACP adapter's import graph now includes the daemon runtime for a two-file probe (the pid file and the Telegram config state). A later import-time effect or heavy dependency added to process.ts reaches every ACP connection.",
  "suggested_fix": "Move assistantRelayAvailable, with runningPid/readPid, into a small status module (for example src/assistant/presence.ts) that depends only on paths.ts and telegram-config.ts. Have process.ts and assistant-leg.ts both import it from there.",
  "evidence": "src/assistant/process.ts:23-37 (imports), :328-335 (assistantRelayAvailable). grep for imports of ./process and ./callbacks among src/assistant/*.ts (tests excluded): only display.ts and process.ts. git diff base..head of src/assistant/process.ts: +14 lines, the probe only.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-130"
 },
 {
  "id": "F-131",
  "severity": "info",
  "file": "src/acp/assistant-tools.ts",
  "line": 49,
  "quote": "export type SendToProjectFn = (request: SendToProjectRequest, signal: AbortSignal) => Promise<AcpClientRequestOutcome>;",
  "problem": "The send port hands the tool the raw JSON-RPC outcome type, and the tool decodes Desktop's answer shape ({ opened, reason, sessionId }) itself (sendResult, assistant-tools.ts:128-150). The sibling client requests map the transport answer in server.ts before it reaches the tool side: askClientFor maps it to an AskUserAnswer, and reviewDraftFor (server.ts:1126-1139) to a boolean. Here the request is emitted in server.ts (sendToProjectFor) while its answer is decoded in assistant-tools.ts, so one wire contract is split across two files.",
  "impact": "No defect. A change to the `_keryx/assistant/send_to_project` answer shape has to be made in the tool module, not beside the request emitter where the other extension answers are decoded.",
  "suggested_fix": "Optional: have sendToProjectFor return a typed `{ kind: \"opened\", sessionId? } | { kind: \"refused\", reason } | { kind: \"error\", ... } | { kind: \"unknown\", timedOut }` and keep only the wording in sendResult.",
  "evidence": "slice-07 hunks of src/acp/assistant-tools.ts (sendResult) and src/acp/server.ts (sendToProjectFor, reviewDraftFor, askClientFor).",
  "confidence": "medium",
  "reviewer": "review-architecture",
  "global_id": "flow541-assistant-chat-r1#F-131"
 },
 {
  "id": "F-132",
  "severity": "info",
  "reviewer": "review-architecture",
  "file": "src/assistant/escalation.ts",
  "line": 572,
  "quote": "    const outcome: AnswerOutcome = isAssistantChatRequest(row)",
  "problem": "escalatePending decides the outcome of a class of rows itself instead of through its AnswerProvider seam. The provider already returns floor-class with no model call for these rows (answer-provider.ts effectiveClass returns self-request for the asker; chat-relay.test.ts asserts 0 propose calls), so the skip exists only to carry a different reason string. ASSISTANT_CHAT_REASON (escalation.ts:497) is also kept here while the sibling reasons ANSWERED_IN_CHAT_REASON / SETTLED_BY_SESSION_REASON moved to types.ts, and it has the same value as ASSISTANT_CHAT_ASKER.",
  "evidence": "escalation.ts:572-574; answer-provider.ts effectiveClass first line `if (isAssistantChatRequest(request)) return \"self-request\";`; chat-relay.test.ts 'the provider never answers or asks the model for an assistant-chat row' expects `{ kind: \"escalate\", reason: \"floor-class\" }`.",
  "impact": "The policy for the chat floor lives in three modules (classifier, provider, escalation); fail-closed and intentional per the header, so no defect.",
  "suggested_fix": "Optional: let decidedBeforeModel/the provider return reason \"assistant-chat\" for these rows and drop the branch in escalatePending, or keep it and move ASSISTANT_CHAT_REASON into types.ts with the other reason constants.",
  "confidence": "medium",
  "global_id": "flow541-assistant-chat-r1#F-132"
 },
 {
  "id": "F-133",
  "severity": "info",
  "reviewer": "review-architecture",
  "file": "src/assistant/escalation.ts",
  "line": 268,
  "quote": "export function listEscalatedIds(dir?: string): string[] {",
  "problem": "A second module now lists the inbox directory by file name (readdirSync + existsSync); store.ts:217 listRequestIds is the existing owner of inbox listing and its header documents its single readdirSync. The escalation suffix is escalation.ts's own file, so cohesion is defensible.",
  "evidence": "escalation.ts:268-276 (diff lines 908-919); store.ts header lines 13-17 and listRequestIds at 217.",
  "impact": "Inbox layout knowledge is spread over two modules; no defect.",
  "suggested_fix": "None required; if the inbox layout grows, list sidecar files through one store helper.",
  "confidence": "low",
  "global_id": "flow541-assistant-chat-r1#F-133"
 },
 {
  "id": "F-134",
  "severity": "info",
  "reviewer": "review-architecture",
  "file": "src/commands/assistant.ts",
  "line": 283,
  "quote": "export type ConfigShowView =",
  "problem": "Placement: the file header (assistant.ts:3-4) says it is 'only the thin verb layer', and the status/pending view shapes that Desktop also renders live in src/assistant/display.ts. The new ConfigShowView/RightsShowView types, their builders (configShowView) and text renderers (renderConfigText, renderRightsText) are defined in the command module instead, although Desktop consumes the same JSON (apps/desktop/src/platform/assistant.ts:165-224).",
  "evidence": "src/commands/assistant.ts:283-345 and :391-450; src/assistant/display.ts holds buildStatusView/buildPendingView used by the same command.",
  "impact": "Defensible today since the CLI is the only producer, but the assistant's view contracts now live in two layers; a Shell /assistant config view would have to import from commands/. Distinct from the already-filed hand-copied contract finding, which is about the Desktop copies.",
  "suggested_fix": "Optional: move the two view types and builders into src/assistant/display.ts next to the status/pending views and keep only argument parsing and printing in commands/assistant.ts.",
  "confidence": "medium",
  "global_id": "flow541-assistant-chat-r1#F-134"
 },
 {
  "id": "F-135",
  "severity": "info",
  "reviewer": "review-architecture",
  "file": "src/commands/acp.ts",
  "line": 97,
  "quote": "if (!isShellBehaviourProfile(run.profile)) {",
  "problem": "isShellBehaviourProfile (src/acp/profile.ts:40-41) is defined negatively as `profile !== \"editor\"`, and this slice routes two more capabilities through it: the Hub session-sync sender (acp.ts:97) and the routing-providers loader (acp.ts:142). Any profile added later inherits session upload, routing and every shell extension by default instead of opting in; the assistant profile itself now starts a session-sync sender, which the plan does not mention (plan.md has no Hub/sync line).",
  "evidence": "src/acp/profile.ts:40-41; src/commands/acp.ts:97 and :142; acp.ts:140 keeps `profile === \"shell\"` for the Telegram preview by design (journal T6 concern c). The sender only uploads checkouts with a Hub binding (src/session/sync/sender.ts:77), so the workspace is unlikely to upload anything today.",
  "impact": "No defect now; the cost is that the shell-behaviour switch fails open for new profiles.",
  "suggested_fix": "Optional: define it positively (`profile === \"shell\" || profile === \"assistant\"`) so a new profile opts in.",
  "confidence": "medium",
  "global_id": "flow541-assistant-chat-r1#F-135"
 },
 {
  "id": "F-136",
  "severity": "info",
  "file": "apps/desktop/dev/bridge.ts",
  "quote": "// flows://changed, assistant://message|exit|error|detached|delivery. One",
  "problem": "The bridge's header lists assistant://error among the events it sends, but the bridge's assistant chat never emits it (the native host sends it for a dropped oversized line). The client listens for it (src/platform/assistant.ts:73).",
  "impact": "A reader of the bridge expects an error path that does not exist in dev mode.",
  "suggested_fix": "Drop `error` from the header's list, or note that the bridge has no oversized-line path.",
  "evidence": "Searched dev/ and src/platform/assistant.ts for \"assistant://error\": only the client listener matches; bridge.ts emits assistant://message, assistant://exit, assistant://detached and assistant://delivery only.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "diff-vs-description",
  "global_id": "flow541-assistant-chat-r1#F-136"
 },
 {
  "id": "F-137",
  "severity": "info",
  "file": "apps/desktop/src/assistant/sendToProject.ts",
  "line": 86,
  "quote": "if (fatal) return { kind: \"failed\", reason: \"not-ready: the project's keryx session could not start; nothing was sent\" };",
  "problem": "deliveryReadiness reads every `fatal` as terminal, but useAcpSession's `leased` fatal is not: it is set when the window loads a session another keryx holds (useAcpSession.ts:748) while the window's keryx keeps running, and it clears on the next load or new session (useAcpSession.ts:1137, :1153); the operator can also hide it (hideFatal). While it is set, useAssistantDeliveries (App.tsx:275) takes each delivery for that project and reports it failed with 'the project's keryx session could not start', including a newSession delivery that would succeed.",
  "impact": "An approved send to a project whose window last hit a leased session is refused with a cause that is not true. New behaviour, not a delta from base (base had no send_to_project); filed here for review-logic, not as degradation.",
  "suggested_fix": "Treat `fatal.kind === \"leased\"` as `wait` (or let a newSession delivery through) and keep `failed` for incompatible/noShell.",
  "evidence": "consumer-trace: App.tsx:275 passes `s` (fatal from useAcpSession) -> useAssistantDeliveries.ts readiness -> sendToProject.ts:86; Fatal kinds at useAcpSession.ts:84-88; set/clear sites at :748, :811, :1137, :1153. Refute: no guard on fatal.kind anywhere in deliveryReadiness or the hook.",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "consumer-trace",
  "global_id": "flow541-assistant-chat-r1#F-137"
 },
 {
  "id": "F-138",
  "severity": "info",
  "file": "src/acp/telegram-approval.ts",
  "line": 6,
  "quote": "import { DESKTOP_ANSWERED } from \"./assistant-leg\";",
  "problem": "On base telegram-approval.ts (the generic projection race) had only type imports plus ./telegram-decision. It now takes a runtime value from assistant-leg.ts, the module that plugs into it, which statically loads the assistant broker, escalation, journal and process modules (process.ts imports node:child_process spawn). The race now depends on one of its legs for a single string constant.",
  "impact": "No runtime change in production (server.ts already imports both). Every importer of the race, including telegram-approval.test.ts, now loads the assistant stack, and the next leg that needs a settle reason will be tempted to add another import in the same direction.",
  "suggested_fix": "Declare DESKTOP_ANSWERED in a leaf module both import (for example ./telegram-decision.ts beside DecisionSource, or a small settle-reasons module) and re-export it from assistant-leg.ts if callers rely on it there.",
  "evidence": "base-diff: `keryx ctx run -- git show 2fb767a16c:src/acp/telegram-approval.ts` shows the base imports (client-requests, protocol, remote/client types, telegram-decision); head line 6 adds the runtime import. Importers of telegram-approval at head (search-derived): server.ts, assistant-leg.test.ts, telegram-approval.test.ts, chat-relay.test.ts. assistant-leg.ts does not import telegram-approval, so there is no cycle.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "debt",
  "evidence_kind": "base-diff",
  "global_id": "flow541-assistant-chat-r1#F-138"
 },
 {
  "id": "F-139",
  "severity": "info",
  "file": "src/commands/assistant.ts",
  "line": 194,
  "quote": "    if (positionals(rest, [HIDDEN_DIR_FLAG]).length > 0 || rest.some((word) => word.startsWith(\"--\") && word !== HIDDEN_DIR_FLAG)) {",
  "problem": "`keryx assistant telegram set-token --dir=<path>` was accepted on base (rejectUnknownFlags with valueFlags [--dir] admits the = spelling, and dirOf reads it through optionValue). On head it is refused as an argument ('takes no arguments ... Nothing was saved'). Every other assistant verb still accepts --dir=<path>.",
  "impact": "Hidden test seam only. The Rust assistant.rs:150 and dev/bridge.ts:784 callers pass no --dir, so no shipped path breaks. The two spellings of one flag now disagree on a single verb.",
  "suggested_fix": "Exempt --dir= tokens with the rule dirOf uses: word === HIDDEN_DIR_FLAG || word.startsWith(`${HIDDEN_DIR_FLAG}=`).",
  "evidence": "base-diff: 2fb767a16c:src/commands/assistant.ts:177 `rejectUnknownFlags(rest, [HIDDEN_DIR_FLAG], \"assistant telegram set-token\", { valueFlags: [HIDDEN_DIR_FLAG] });`. Head: assistant.ts:194 as quoted. src/lib/args.ts optionValue (prefixed branch) and unreadableValueFlags (skips valueFlags) read at head.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "global_id": "flow541-assistant-chat-r1#F-139"
 },
 {
  "id": "F-140",
  "severity": "info",
  "file": "src/lib/config-dir.ts",
  "line": 491,
  "quote": "export function writeReadOnlyFileAtomic(file: string, body: string): void {",
  "problem": "A second copy of writeOwnerOnlyFileAtomic (config-dir.ts:461): the same temp-write, chmod, rename and unlink-on-failure body. Only the chmod mode differs (0o444 against 0o600).",
  "impact": "A later fix to the atomic-write contract has to land twice. This module's header records fixes that reached one writer and missed the others.",
  "suggested_fix": "One private writeFileAtomicWithMode(file, body, mode). Keep the two exports as one-line wrappers.",
  "evidence": "base-diff: config-dir.ts:461-479 (base function, unchanged) against :491-509 (added), read at head.",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "degradation_class": "debt",
  "evidence_kind": "base-diff",
  "global_id": "flow541-assistant-chat-r1#F-140"
 },
 {
  "id": "F-141",
  "severity": "info",
  "file": "src/assistant/config-write.ts",
  "line": 72,
  "quote": "  const result = withFileLock(`${file}.lock`, () => editLocked(file, edit, dir), { timeoutMs: CONFIG_LOCK_TIMEOUT_MS });",
  "problem": "set-chat used an unlocked read-validate-write on base. Now set-chat, set-users, set-topic and config set wait at most 5 s (CONFIG_LOCK_TIMEOUT_MS) for a lock judged stale only after 10 s (LOCK_STALE_MS, file-lock.ts:23). For 10 s after a writer dies mid-write, every call fails with 'another write of ... holds its lock; try again'.",
  "impact": "Negligible. The trigger is a writer killed inside a millisecond critical section, and the message says to retry. The lock fixes a real lost-update race, so the change is a net improvement.",
  "suggested_fix": "Optional: pass staleMs at or below the timeout (FileLockOptions allows it for a short critical section), so one call can break a dead writer's lock.",
  "evidence": "base-diff: 2fb767a16c:src/assistant/telegram-config.ts saveAssistantTelegramConfig (readConfigFile ... writeOwnerOnlyFileAtomic, no lock) against head config-write.ts:65-74 and file-lock.ts:23,32,117-118,138-160.",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "degradation_class": "behaviour-delta",
  "evidence_kind": "base-diff",
  "global_id": "flow541-assistant-chat-r1#F-141"
 },
 {
  "id": "F-142",
  "severity": "info",
  "reviewer": "review-highload",
  "file": "src/assistant/escalation.ts",
  "quote": "    const base: DecisionBase = { request: row, ruleMatched: null, rightsVersion: rightsVersion(), model: null };",
  "problem": "The rightsVersion stored in the escalation record and journal comes from its own loadRights (escalation.ts:555, currentRightsVersion). The provider's decision comes from a second loadRights (answer-provider.ts:134), and that decision is applied after a model call of up to 30 s (DEFAULT_PROPOSE_TIMEOUT_MS). With `keryx assistant rights set` now a first-class verb (and Desktop's rights editor), another process can replace rights.json between the two reads. The record would then name a rights file other than the one the decision used. A rights change that lands during the model call likewise does not affect the suggestion being prepared.",
  "evidence": "The two reads are separate file reads in the daemon, and rights-write replaces the file atomically from another process at any moment. rights.ts states that the content-hash rightsVersion exists so that \"a record names the file it was decided under\".",
  "impact": "An audit record can carry the wrong rightsVersion when a `rights set` lands in that window. No answer is given automatically in this phase (suggest-only), so the effect is limited to the audit field. The code is pre-existing; this diff only makes the trigger routine.",
  "suggested_fix": "Load rights once per row: have the provider return the LoadRightsResult (or rightsVersion) it decided under in the AnswerOutcome, and record that value in the escalation record and journal instead of calling rightsVersion() separately.",
  "confidence": "medium",
  "global_id": "flow541-assistant-chat-r1#F-142"
 },
 {
  "id": "F-143",
  "severity": "info",
  "problem": "Evidence gap rather than a defect: the screenshots supplied for this round are labelled 'viewport 800x600', yet they render the two-column assistant layout. assistant.css switches to one column below 900px, so either the capture was downscaled from a wider viewport, or the media query did not apply. Neither the stacked layout, which every native window from 720 to 899px wide gets, nor 320px has any visual evidence.",
  "impact": "Layout claims in this round about the narrow layout rest on arithmetic only.",
  "suggested_fix": "Record the CSS viewport (`innerWidth x innerHeight`) with each capture. Add one capture at 720x480 (the native minimum) and one at 320 wide in dev:browser.",
  "evidence": "In t14-1-chat-connected.jpg the status column is about 250 of 800 image pixels. At a true 800 CSS px the 899px query would stack it. 320 \u00d7 800 / 250 \u2248 1024 CSS px suggests a downscaled capture.",
  "confidence": "medium",
  "reviewer": "review-layout",
  "global_id": "flow541-assistant-chat-r1#F-143"
 },
 {
  "id": "F-144",
  "line": 1,
  "quote": "fix(review): drop stale lens rows",
  "severity": "info",
  "evidence": "The file holds a commit message with an AI attribution trailer, while brief.md says it is paste-identical to agent-conduct.mdc \u00a7 Dispatch form. I did not open agent-conduct.mdc to compare.",
  "impact": "Package hygiene only.",
  "suggested_fix": "Regenerate conduct.txt from agent-conduct.mdc.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-144",
  "file": ".metaproject/reviews/flow541-assistant-chat-r1/conduct.txt",
  "problem": "Package hygiene only."
 },
 {
  "id": "F-145",
  "line": 346,
  "quote": "The screenshots stay local and are not committed",
  "severity": "info",
  "evidence": "T14 journal note; the written record satisfies AC15 but the images cannot be opened by a reviewer.",
  "impact": "Evidence is checkable only by the operator.",
  "suggested_fix": "None required.",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-145",
  "file": ".metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/journal.md",
  "problem": "Evidence is checkable only by the operator."
 },
 {
  "id": "F-146",
  "severity": "info",
  "file": "apps/desktop/README.md",
  "quote": "`assistant_send_to_project` reaches only a project already open in another",
  "problem": "The README says the bridge delivers send_to_project only to a project open in *another* tab. The bridge looks up the target as the first connection whose realpath root equals the project (`[...connections].find((c) => c.data.root === real)`, dev/bridge.ts:719). It does not exclude the owner tab. So when the assistant is driven from a project tab and the agent targets that same project, the delivery goes to the owner tab itself. When two tabs show the same project, the first one in Set insertion order wins, whichever tab is in front.",
  "impact": "Documentation precision only. A developer reading the README expects a same-tab target to fail with open-failed, but it succeeds. No runtime defect in this slice.",
  "suggested_fix": "Say 'a project already open in a bridge tab (this one or another)', and note that the first tab showing that project gets it. Or, if 'another' is intended, exclude `ws` in the find at dev/bridge.ts:719.",
  "evidence": "README hunk at slice-02 lines 2177-2183; dev/bridge.ts:706-744 (assistantSendToProject); dev/bridge.ts:497-522 shows conn.root is set from realpathSync(cwd) for every project tab, including the assistant owner.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-146"
 },
 {
  "id": "F-147",
  "severity": "info",
  "file": ".metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/flow.json",
  "quote": "\"title\": \"Verify: live Desktop run of chat, project send and settings (AC15)\",",
  "problem": "None of T5-T14 records `acRefs` or `evidenceRefs`, although each dispatch names its criteria (for example T10 -> AC12, T11 -> AC9/AC16). T13 and T14 are recorded `status: done`, `disposition: completed` with `attempts.count: 0` and no log entry. The other implement tasks each carry a `started` attempt.",
  "impact": "The flow record cannot answer which task delivered which criterion, or where its evidence is, without reading the dispatch files and the journal. The flow validator only flags attempts.count 0 for failed/blocked (src/flow/service.ts:2071-2086), so nothing catches this. The T14 evidence does exist in journal.md (lines ~138-153). No runtime effect.",
  "suggested_fix": "When closing tasks, pass `acRefs` (and an evidence pointer such as the journal anchor or the screenshot folder for T14) through `keryx flow task done`. Record a `started` attempt for T13/T14 with `keryx flow task attempt`. Do not edit flow.json by hand.",
  "evidence": "slice-02 flow.json hunk lines 672-956 (every task acRefs: [] and evidenceRefs: []; T13/T14 attempts.count 0); src/flow/service.ts:1176-1218 (taskDone accepts acRefs/evidenceRefs); src/flow/service.ts:2071-2086 (attempt check limited to failed/blocked).",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-147"
 },
 {
  "id": "F-148",
  "severity": "info",
  "file": "apps/desktop/dev/bridge.ts",
  "quote": "if (!text.trim()) return { opened: false, reason: \"invalid: the text is empty\" };",
  "problem": "The bridge mirror lacks the 256 KiB MAX_SEND_TEXT_BYTES check Rust check_send applies.",
  "impact": "Dev mode answers large texts differently from the app (AC12 mirror).",
  "suggested_fix": "Add a byte-length check with the same 'invalid:' reason.",
  "evidence": "assistant_chat.rs check_send vs bridge.ts assistantSendToProject.",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-148"
 },
 {
  "id": "F-149",
  "severity": "info",
  "file": "apps/desktop/src-tauri/src/assistant.rs",
  "quote": "// A grandchild that kept the pipes open must not hold the answer: read what is there within a second.",
  "problem": "read_capped sends only after EOF or the cap, so with a pipe-holding grandchild the output is empty, not partial.",
  "impact": "None today: assistant start spawns its daemon with stdio 'ignore' (src/assistant/process.ts:391).",
  "suggested_fix": "Correct the comment, or stream chunks if a verb ever inherits stdio.",
  "evidence": "assistant.rs read_capped: take(MAX_OUTPUT).read_to_end then copy to sink, then tx.send.",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-149"
 },
 {
  "id": "F-150",
  "severity": "info",
  "reviewer": "review-logic",
  "file": "apps/desktop/src/assistant/AssistantChat.dom.test.tsx",
  "quote": "expect(text(a.el)).not.toContain(\"has no shell profile\");",
  "problem": "AssistantChat/AssistantView never render the project window's noShell fatal, so this negative check cannot fail. It is the AC16 'instead of the project noShell fatal' clause, so the positive checks before it ('Update keryx', '--profile assistant') carry the criterion. Also, the fake answers `initialize` even after the usage-error exit. The test therefore exercises only the order exit-then-send, not the real host's other order: the send is refused with 'The assistant chat is not running.' and the exit arrives afterwards. Production handles that order (`onExit` is read by generation only), but no test covers it.",
  "impact": "None at runtime; the AC16 test proves less than its wording says.",
  "suggested_fix": "Optional: make the fake's transport throw 'The assistant chat is not running.' while `usageError` is set, and deliver the exit after one microtask hop, so the send-fails-first order is the one tested.",
  "evidence": "AssistantChat.tsx StatusBanner has no noShell case. FakeAssistant.start (usageError) queues onExit but leaves `receive` answering. assistant_chat.rs:395 refuses a send to a process that is not running.",
  "confidence": "high",
  "global_id": "flow541-assistant-chat-r1#F-150"
 },
 {
  "id": "F-151",
  "severity": "info",
  "reviewer": "review-logic",
  "file": "apps/desktop/src/assistant/AssistantStatus.dom.test.tsx",
  "quote": "await waitFor(() => calls === hidden + 1);",
  "problem": "'showing it again reads once' is checked with `waitFor`, which passes the first time `calls` equals hidden+1. A second read straight after it (for example from both the visibility effect and a re-run of the mount effect) would not be caught.",
  "impact": "Coverage gap only.",
  "suggested_fix": "After the waitFor, `await pause(30)` and `expect(calls).toBe(hidden + 1)`.",
  "evidence": "AssistantStatus.tsx: the mount effect refreshes unconditionally, and the visible effect refreshes on false->true. The test has no check after the wait.",
  "confidence": "high",
  "global_id": "flow541-assistant-chat-r1#F-151"
 },
 {
  "id": "F-152",
  "severity": "info",
  "reviewer": "review-logic",
  "file": "apps/desktop/src/test/settings-view.fixture.tsx",
  "quote": "await check(\"The Assistant tab is in both windows' Settings and loads from the bundled keryx alone, with no project\", async () => {",
  "problem": "The scenario builds both 'window shapes' by hand around `SettingsView` with `assistant={<AssistantSettings />}`. It shows that SettingsView renders an Assistant tab when given the prop, not that the welcome screen and the project window pass it. AC10's 'in both the project window and the welcome screen' holds today only because App.tsx passes the prop at both sites (lines 159 and 1069), and no test reads them.",
  "impact": "No defect today; dropping the prop at either App site would not fail this test, and the tab would then show 'not available in this window'.",
  "suggested_fix": "Optional: assert the tab's content (not the fallback paragraph) through App in one of the App fixtures, or pull the prop into a shared constant used at both sites.",
  "evidence": "App.tsx:159 and :1069 both pass `assistant={<AssistantSettings />}`; SettingsView.tsx falls back to 'The assistant settings are not available in this window.'",
  "confidence": "high",
  "global_id": "flow541-assistant-chat-r1#F-152"
 },
 {
  "id": "F-153",
  "severity": "info",
  "file": "src/assistant/types.ts",
  "quote": "/** The audit record of specification section 6. Written by the journal (A1.6), declared here. */",
  "problem": "This slice renumbered the specification's 'Data contracts' from section 6 to section 7 (section 6 is now 'Chat agent and settings'); types.ts:76 and :111 still cite 'specification section 6' for AssistantRequest and AssistantDecision.",
  "impact": "A reader following the citation lands in the chat-agent section, not the data contracts.",
  "suggested_fix": "Change both citations to 'specification section 7'.",
  "evidence": "specification.md diff: '-## 6. Data contracts' '+## 7. Data contracts'; keryx ctx rg 'section [0-9]' over src/assistant, src/acp/assistant-leg.ts, src/commands/assistant.ts: only types.ts:76 and :111 cite the renumbered section; paths.ts, rights.ts, rights-write.ts (sections 2, 4), types.ts:9 (3.1) and assistant-tools.ts (6.2) are still correct.",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-153"
 },
 {
  "id": "F-154",
  "severity": "info",
  "file": "docs/docs/cli-reference.md",
  "quote": "Desktop answers `{opened: true, sessionId, queued?: true}` or `{opened: false,",
  "problem": "cli-reference gives the client's answer to _keryx/assistant/send_to_project twice with different shapes: '{opened: true, sessionId?}' (lines 600-601) and '{opened: true, sessionId, queued?: true}' (line 607).",
  "impact": "A client implementer cannot tell from the reference whether sessionId is optional or whether queued exists.",
  "suggested_fix": "State one shape: {opened: true, sessionId?, queued?: true} | {opened: false, reason}, noting Desktop always sets sessionId on success.",
  "evidence": "apps/desktop/src/platform/assistant.ts:84 (SendToProjectAnswer with sessionId?: string, queued?: true); apps/desktop/src-tauri/src/assistant_chat.rs:172-183 (opened() always sets session_id).",
  "confidence": "high",
  "reviewer": "review-logic",
  "global_id": "flow541-assistant-chat-r1#F-154"
 },
 {
  "id": "F-155",
  "severity": "info",
  "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
  "quote": "    let waited = tauri::async_runtime::spawn_blocking(move || waiter.recv_timeout(DELIVERY_TIMEOUT))",
  "problem": "Each in-flight send_to_project holds one blocking-pool thread for up to DELIVERY_TIMEOUT (45 s).",
  "impact": "Bounded by 16 deliveries per view and the agent's own request rate; no capacity issue at expected load.",
  "suggested_fix": "Optional: use a tokio oneshot reply with tokio::time::timeout instead of a std sync_channel waited on a blocking thread.",
  "evidence": "queue_delivery creates mpsc::sync_channel(1); assistant_send_to_project waits on it inside spawn_blocking with recv_timeout(DELIVERY_TIMEOUT).",
  "confidence": "high",
  "reviewer": "review-performance",
  "global_id": "flow541-assistant-chat-r1#F-155"
 },
 {
  "id": "F-156",
  "severity": "info",
  "file": "apps/desktop/src-tauri/src/projects.rs",
  "quote": "    same_folder(project, &open, |path| std::fs::canonicalize(path).ok())",
  "problem": "open_identity (canonicalize of the target and each open local view's cwd) and check_send's Path::is_dir run synchronously inside the async assistant_send_to_project command, outside spawn_blocking.",
  "impact": "Once per send, N = open project views (capped); negligible on local disks, a stalled runtime worker on a slow/network mount.",
  "suggested_fix": "Run check_send and open_identity on the blocking side (inside project_transition or a spawn_blocking), or accept as is.",
  "evidence": "assistant_send_to_project calls check_send(&project, &text) then show_project_for_assistant, whose first line is `let identity = open_identity(&app, &project);` before project_transition.",
  "confidence": "high",
  "reviewer": "review-performance",
  "global_id": "flow541-assistant-chat-r1#F-156"
 },
 {
  "id": "F-157",
  "severity": "info",
  "file": "apps/desktop/src/assistant/AssistantView.tsx",
  "quote": "        <AssistantChat chat={chat} visible={visible} />",
  "problem": "App.tsx keeps AssistantView mounted after its first visit (RetainedView, hidden attribute). While hidden, each per-frame flush of session/update re-renders AssistantChat, Transcript, QueuePanel and Composer, although nothing is on screen.",
  "impact": "Once per animation frame while an assistant turn streams with the view hidden; one pass over the memoised Transcript rows, which grow per F-001. Small today.",
  "suggested_fix": "Optional: skip rendering the Transcript (or render a placeholder) while visible is false, keeping the reducer updating, and render once on return.",
  "evidence": "App.tsx: `<RetainedView active={view === \"assistant\"} visible={view === \"assistant\"}>` around `<AssistantView visible={view === \"assistant\"} />`; RetainedView renders `<div className=\"view\" hidden={!visible}>{children}</div>`; AssistantChat renders Transcript unconditionally and uses `visible` only to gate dialogs.",
  "confidence": "high",
  "reviewer": "review-performance",
  "global_id": "flow541-assistant-chat-r1#F-157"
 },
 {
  "id": "F-158",
  "severity": "info",
  "file": "apps/desktop/src/platform/assistant.ts",
  "quote": "  const offs = await Promise.all([\n    listen<string>(\"assistant://message\", l.onMessage),",
  "problem": "If one of the four listen calls rejects, Promise.all rejects and the unlisten functions of the listeners that did register are lost; each later connect (Restart, Use here) registers another set.",
  "impact": "Only when a Tauri listen rejects (rare); leaked handlers are gen-guarded in useAssistantChat so they are inert, but they stay registered for the window's life.",
  "suggested_fix": "Use Promise.allSettled, call every fulfilled unlisten when any entry rejected, then rethrow the first rejection.",
  "evidence": "listenAssistantChat returns `() => offs.forEach((off) => off())` only on full success; useAssistantChat.connect catches the rejection and sets status exited without any unlisten to call.",
  "confidence": "medium",
  "reviewer": "review-performance",
  "global_id": "flow541-assistant-chat-r1#F-158"
 },
 {
  "id": "F-159",
  "severity": "info",
  "degradation_class": "performance",
  "reviewer": "review-performance",
  "file": "src/acp/assistant-tools.ts",
  "quote": "      const feed = await deps.listSessions();",
  "problem": "sessions_list calls listLiveSessions (wired in server.ts assistantToolsFor), which for each active registered project runs listSessions (src/session/store.ts:918: a synchronous readdirSync, then readFileSync and JSON.parse of every session's summary.json, then a sort, with no limit before the later .slice(0, 200)) and then sessionLeaseState for up to 200 sessions. It also runs listProjects, which does one statSync per registered project. All of this is synchronous and runs on the single event loop that serves this ACP connection's stdio frames. The scan code is from flow 540 and outside this diff. This diff adds the new path that reaches it: a tool the model may call on any turn.",
  "impact": "While the scan runs, the connection streams no updates and handles no session/cancel. Measured scale on this machine (~/.local/share/keryx/sessions): the largest project holds 100 sessions and the next holds 53, so a call costs roughly P x (sessions + leases) small reads, a few hundred in practice. That is tens of milliseconds at most, once per tool call, so no hot path is named. It would only become a cost for an operator with thousands of stored sessions per project.",
  "suggested_fix": "No change needed for this PR. If session stores grow, give listSessions a newest-first limit (read the directory's mtimes before parsing summaries), or make the feed's per-project reads async. Either belongs in session-feed.ts or store.ts and should be tracked separately.",
  "evidence": "src/acp/assistant-tools.ts sessionsListTool.invoke -> server.ts assistantToolsFor listSessions -> src/assistant/session-feed.ts:177 listLiveSessions -> :118 defaultLeases -> src/session/store.ts:918 listSessions (sync readdir and summary reads per session). `git diff --stat <base> -- src/assistant/session-feed.ts` is empty, so the scan predates this branch. Session counts come from listing the local data dir.",
  "confidence": "high",
  "global_id": "flow541-assistant-chat-r1#F-159"
 },
 {
  "id": "F-160",
  "severity": "info",
  "reviewer": "review-performance",
  "file": "src/assistant/callbacks.ts",
  "quote": "const settledChecked = new Set<string>();",
  "problem": "In-memory set gains one id per escalated row for the process lifetime with no eviction; its bound is the inbox file count, itself unpruned.",
  "impact": "Negligible memory (ids are at most 40 bytes).",
  "suggested_fix": "None now; revisit with any inbox retention or F-002's listing change.",
  "evidence": "callbacks.ts:175, adds at :187, :192, :199, :204; no delete anywhere in the handler.",
  "confidence": "high",
  "global_id": "flow541-assistant-chat-r1#F-160"
 },
 {
  "id": "F-161",
  "severity": "info",
  "reviewer": "review-performance",
  "file": "src/assistant/rights-write.test.ts",
  "quote": "const files = readdirSync(root, { recursive: true, encoding: \"utf8\" }).filter(",
  "problem": "The importer guard walks src/ recursively and reads every non-test source file to run one regex.",
  "impact": "Test wall time proportional to the source tree; no production cost.",
  "suggested_fix": "Optional: prefilter file contents on the substring 'rights-write' before the regex, or use an import index.",
  "evidence": "rights-write.test.ts 'no production module but src/commands/assistant.ts loads rights-write': readdirSync recursive + readFileSync per file, asserts files.length > 200.",
  "confidence": "high",
  "global_id": "flow541-assistant-chat-r1#F-161"
 },
 {
  "id": "F-162",
  "severity": "info",
  "file": "src/session/paths.ts",
  "quote": "if (existsSync(path.join(dir, \".git\")) || existsSync(path.join(dir, PROJECT_ROOT_PIN_FILE))) {",
  "problem": "resolveProjectRoot now performs two existsSync calls per non-root directory level (\".git\" and \".keryx-root\") instead of one.",
  "impact": "D extra stat syscalls per call for a cwd D levels below its root; microseconds. Callers (62 files) run it once per command start, session open, prompt binding or listed injected-title session; none in a per-keystroke, per-frame or per-file loop, so no measurable cost today.",
  "suggested_fix": "None needed. If a per-entry caller appears, memoize resolveProjectRoot by absolute cwd rather than dropping the pin check.",
  "evidence": "slice-09 src/session/paths.ts hunk; caller enumeration `keryx ctx rg \"resolveProjectRoot\\(\" src apps` (62 files; sampled store.ts:655/879/919, acp/session.ts:129, ctx.ts:174/484/513, doctor.ts:268/358/511, shell.ts:4356/4416/5066).",
  "confidence": "high",
  "reviewer": "review-performance",
  "global_id": "flow541-assistant-chat-r1#F-162"
 },
 {
  "id": "F-163",
  "severity": "info",
  "file": ".metaproject/flows/541-2026-12-15-assistant-chat-agent-full-agent-above-pr/plan.md",
  "quote": "- Prompt injection from project content into the chat agent: mitigated because every send to a project and every mutating tool is approval-gated, and the decider never sees the chat. Not eliminated.",
  "problem": "The plan's mitigation claim is broader than the implemented behaviour. src/acp/assistant-tools.ts:9-16 gates project_session_send by permission mode ('trust' and 'auto' let it run unless the turn holds untrusted content) and deliberately does not mark projects_list/sessions_list rows untrusted (journal T7 concern (d)). In trust/auto a send can go out without an approval.",
  "impact": "Readers of the plan and the threat model believe sends are always approved. Whether an attacker can exploit the gap (instructions carried in a session title or registered directory name, reaching a trust/auto turn that sends unasked) is not shown in this slice; what would settle it is the reviewer of the slice holding src/acp/assistant-tools.ts and the untrusted-content gate tracing a sessions_list title into such a turn.",
  "suggested_fix": "Reword the Risks line: sends are approval-gated in `ask`; in trust/auto only turns holding untrusted content ask, and projects_list/sessions_list rows are not marked untrusted (T7 decision, with its reason).",
  "evidence": "plan.md Risks section (slice-01 line 427); src/acp/assistant-tools.ts lines 9-16 at head; journal.md T7 concern (d) asking review to look at the untrusted marking.",
  "confidence": "high",
  "reviewer": "review-security-code",
  "global_id": "flow541-assistant-chat-r1#F-163"
 },
 {
  "id": "F-164",
  "severity": "info",
  "file": "src/acp/assistant-tools.ts",
  "quote": "risk: \"write\",",
  "problem": "project_session_send auto-approves in trust/auto, while the analogous action of handing a prompt to another agent (hc agent launch) is a hard floor in resolveApprovalDecision. R21/AC3 say 'under the session's permission mode' and the test pins trust-unasked; prd.md:185 says 'every send to a project ... is approval-gated'.",
  "impact": "A model-written prompt reaches another project's session (possibly in auto) with no human approval when the chat runs in trust; the PRD's stated mitigation overstates the code.",
  "suggested_fix": "Owner decision: either make the send a floor (approval meta flag like hcAgentLaunch; change the trust-mode test to expect one approval) or correct prd.md:185.",
  "evidence": "permission-mode.ts:142; assistant-tools.test.ts 'trust mode lets it run unasked'; prd.md:133, prd.md:185; specification.md \u00a76.2.",
  "confidence": "high",
  "reviewer": "review-security-code",
  "global_id": "flow541-assistant-chat-r1#F-164"
 },
 {
  "id": "F-165",
  "severity": "info",
  "file": "src/acp/assistant-tools.ts",
  "quote": "const byAddress = projects.filter((entry) => entry.path === requested || entry.path === identity || entry.projectId === requested);",
  "problem": "The operator approves the model's project string (e.g. a display name) without seeing the resolved path, and invoke re-resolves after the approval; a registry change during the approval can send to a path the operator never saw.",
  "impact": "Operator-only precondition; a send could land in a different same-named project than the one the operator had in mind.",
  "suggested_fix": "Show the resolved path in the approval and refuse in invoke when the re-resolved projectId differs from the pre-approval one.",
  "evidence": "assistant-tools.ts refuseBeforeApproval/invoke both call prepareSend; resolveProject matches by display name when no address matches.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "global_id": "flow541-assistant-chat-r1#F-165"
 },
 {
  "id": "F-166",
  "severity": "info",
  "file": "src/acp/assistant-tools.ts",
  "quote": "const sessions = feed.sessions.map((row) => ({ ...row, name: sanitizeForDisplay(row.name), project: sanitizeForDisplay(row.project) }));",
  "problem": "sessionId (session-supplied via remote registry and bus presence) and sources[].reason are not sanitized; JSON.stringify escapes C0 controls but bidi/format characters survive. The header claims every session-supplied name is stripped.",
  "impact": "Cosmetic/spoofing risk in what the model and the operator read; no terminal escape.",
  "suggested_fix": "Sanitize sessionId and reason too, or narrow the header comment.",
  "evidence": "assistant-tools.ts:16 header; session-feed.ts:113,137 sessionId sources; session-feed.ts:150,160,168 reason strings.",
  "confidence": "high",
  "reviewer": "review-security-code",
  "global_id": "flow541-assistant-chat-r1#F-166"
 },
 {
  "id": "F-167",
  "severity": "info",
  "file": "src/assistant/types.ts",
  "quote": "export function isAssistantChatRequest(request: Pick<AssistantRequest, \"asker\">): boolean {",
  "problem": "The session that writes the inbox row declares `asker` itself. store.ts:64 checks only that it is a known value, so any opted-in session under the operator's uid can label its row `assistant-chat`, and the Telegram card then says it was asked by the assistant's own chat (escalation.ts:346).",
  "impact": "Only the provenance shown to the operator is affected. The spoof moves the row toward the stricter outcome (self-request floor, no model call, no suggestion, still needs an allowed press), so nothing gets answered that otherwise would not be. The writer already has the operator's uid, so no privilege boundary is crossed.",
  "suggested_fix": "Optional: have the ACP server stamp the asker from the session profile (assistantSeamOptionsFor already does) and have the broker cross-check it against the session feed. Otherwise state the limit in the escalation.ts header, as callbacks.ts already does for press verification.",
  "evidence": "types.ts:58 decides on `request.asker` alone. store.ts:64 checks only isAssistantAsker. effectiveClass and classify both map the asker to self-request (fail closed), and the chat-relay test 'the provider never answers or asks the model for an assistant-chat row' confirms the strict direction.",
  "confidence": "high",
  "reviewer": "review-security-code",
  "global_id": "flow541-assistant-chat-r1#F-167"
 },
 {
  "id": "F-168",
  "severity": "info",
  "file": "apps/desktop/src/assistant/assistantChatModel.ts",
  "quote": "return exit.code === 2 || /usage|unknown (value|option|profile)|unrecognized|invalid (value|profile)|--profile/i.test(exit.stderrTail);",
  "problem": "No fixture separates the exit.code === 2 clause from the regex clause: every positive stderr also matches the regex. Same shape in rightsDraft (default \"never\" never loaded; stored version key absent from the fixture; classOrder sort hidden by insertion order) and sendToProject.parseSendToProject (whitespace-only text, provided sessionId).",
  "impact": "Reading only, mutation not run: the next edit to these gates is unprotected.",
  "suggested_fix": "Run candidates m01, m02, m06-m08, m18, m20, m23 and add a fixture for each survivor: code 2 with an unrelated stderr, a loaded default of never, a base carrying version, an extra class that sorts before insertion order.",
  "evidence": "assistantChatModel.test.ts and AssistantChat.dom.test.tsx stderr fixtures both contain --profile; rightsDraft.test.ts loaded has no version key and default suggest-only.",
  "confidence": "medium",
  "blocking_merge": false,
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-168"
 },
 {
  "id": "F-169",
  "severity": "info",
  "file": "apps/desktop/src/assistant/useAssistantChat.ts",
  "quote": "queueKept = stored === priorId;",
  "problem": "Branches with no assertion in slice 05: the stop-reason notices (max_tokens, max_turn_requests, refusal, cancelled), the attach restarting guard, and queueKept for a session that replaced the prior one (the queue-carry test covers only the same session).",
  "impact": "Reading only, mutation not run: a broken branch would not turn the suite red.",
  "suggested_fix": "Run m30-m34 and add a test per survivor: a prompt answered with each stopReason, a Use here pressed during a Restart, a queue kept across a replaced session.",
  "evidence": "AssistantChat.dom.test.tsx has no assertion on token limit, too many model requests, refused, or Stopped. text.",
  "confidence": "medium",
  "blocking_merge": false,
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-169"
 },
 {
  "id": "F-170",
  "line": 467,
  "quote": "profiles: [\"editor\", \"shell\", \"assistant\"],",
  "severity": "info",
  "evidence": "Profile list literal repeated in two tests beside function-derived assertions elsewhere.",
  "impact": "Maintenance only.",
  "suggested_fix": "Optional: derive from ACP_PROFILES.",
  "confidence": "low",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-170",
  "file": "src/acp/shell-profile.test.ts",
  "problem": "Maintenance only."
 },
 {
  "line": 253,
  "quote": "expect(Date.now() - started).toBeLessThan(DEADLINE_MS);",
  "severity": "info",
  "evidence": "The comment says the leg 'returns without waiting its deadline', but DEADLINE_MS is 120_000 while Bun's default per-test timeout is 5 s, so the test times out long before this assertion could fail. The assertions that actually separate 'unavailable at once' from 'wrote a row and waited' are `expect(answer).toBeUndefined()` and the empty-inbox checks after it.",
  "impact": "Reads as a latency guarantee it does not give; harmless to determinism.",
  "suggested_fix": "Drop the wall-clock line, or give the leg a short deadlineMs (for example 50 ms) and assert it resolves faster than that.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "id": "F-171",
  "global_id": "flow541-assistant-chat-r1#F-171",
  "file": "src/assistant/chat-relay.test.ts",
  "problem": "Reads as a latency guarantee it does not give; harmless to determinism."
 },
 {
  "line": 330,
  "quote": "return runningPid(dir, isAlive) !== null && telegramStatus(dir).state === \"configured\";",
  "severity": "info",
  "evidence": "chat-relay.test.ts (the 'process running but Telegram not configured' test) pins both halves of the conjunction: pid file present and Telegram configured, then pid removed. The `catch { return false }` after it (the unreadable pid or config file branch, R6) and listEscalatedIds's `.filter(isRequestId)` and `existsSync(inbox)` guards (escalation.ts:270, 274) have no test in this slice; the fixtures that would reach them (a garbage assistant.pid, a stray `x.y.escalation.json` in the inbox, a missing inbox) are not built. Judged by reading only.",
  "impact": "Small: each is a fail-closed fallback.",
  "suggested_fix": "One test with a garbage pid file and an unreadable config (expect false); one with a stray non-id escalation file and a missing inbox for listEscalatedIds.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "id": "F-172",
  "global_id": "flow541-assistant-chat-r1#F-172",
  "file": "src/assistant/process.ts",
  "problem": "Small: each is a fail-closed fallback."
 },
 {
  "id": "F-173",
  "line": 6752,
  "quote": "const refusedWriteBeforeApproval = tool.refuseBeforeApproval?.(input);",
  "severity": "info",
  "evidence": "The new block refuses a write-risk call before the operator is asked. src/acp/assistant-tools.test.ts:419 calls `byName[\"project_session_send\"].refuseBeforeApproval` directly on the tool, so the tool's refusal logic is pinned. No test among the src/commands agent*.test.ts files mentions refuseBeforeApproval or project_session_send, so the driver wiring is not shown to be pinned: deleting this block would leave a tool whose refusal is never consulted before approval. Another suite may cover it through the ACP server (not read: outside the slice); the existing delegate-path wiring at agent.ts:6674 is a separate branch. Predicted, not run: info at best.",
  "impact": "If the block is lost or moved after the approval request, the operator is asked to approve a send that cannot run, which is the behaviour this change set out to remove.",
  "suggested_fix": "Add a driver-level test with a write-risk tool whose refuseBeforeApproval returns a refusal and a requestApproval spy; assert the spy is never called, the result is the refusal, and confirmationDeclined ran for a card token.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-173",
  "file": "src/commands/agent.ts",
  "problem": "If the block is lost or moved after the approval request, the operator is asked to approve a send that cannot run, which is the behaviour this change set out to remove."
 },
 {
  "id": "F-174",
  "line": 384,
  "quote": "if (input.isTTY === true) throw new Error(\"standard input is a terminal\");",
  "severity": "info",
  "evidence": "readPipedStdin is exported and is the default reader for `rights set`. Every test injects `readInput`; a search finds only two matches of readPipedStdin in src, both in assistant.ts. The terminal refusal and the exit code 2 it leads to (runRightsSet catch) are therefore reached only with a stub that throws. Nothing reads real stdin in a test. Read from the test files; not run.",
  "impact": "A change that makes a `rights set` typed at a prompt hang instead of failing would pass the suite.",
  "suggested_fix": "Unit-test readPipedStdin with a fake stdin (isTTY true throws; a Readable of two chunks returns their concatenation), or run the CLI as a child with stdin closed.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "global_id": "flow541-assistant-chat-r1#F-174",
  "file": "src/commands/assistant.ts",
  "problem": "A change that makes a `rights set` typed at a prompt hang instead of failing would pass the suite."
 },
 {
  "id": "F-175",
  "reviewer": "review-frontend",
  "severity": "major",
  "file": "apps/desktop/src/assistant/settings/ModelTimingSection.tsx",
  "line": 55,
  "quote": "const changed = (key: AssistantConfigKey) => draft[key].trim() !== \"\" && draft[key].trim() !== saved[key];",
  "problem": "Model and timing can write back values it never re-read. Its draft is filled once from `config` (ModelTimingSection.tsx:47 `if (config && !initialized) {`), but `saved` follows the shared `config` prop. Any other section's save, or the banner's Retry, calls the shared `readConfig` (TelegramSection.tsx:144 and :172, ChatModelSection.tsx:108 and :125) and refreshes that prop. If another window or the CLI changed `deadlineSeconds` or a tier in the meantime, the old draft value now differs from `saved`, so `changed()` is true for a field the operator never touched. `save()` then runs `config set` for every changed key (line 65-67 `await api.configSet(key, draft[key].trim());`), with no re-read and no baseline check before writing. The other three writers on this tab got that check in T18/T19: RightsEditor.tsx:93-110, TelegramSection.tsx:143-157 and ChatModelSection.tsx:108-117 (`changed elsewhere`). This section did not, and no test covers it (AssistantSettings.dom.test.tsx has conflict tests only for rights, Chat id and Chat provider). Same defect at TelegramSection.tsx:163 for the topic (review-frontend W2-F1).",
  "impact": "Steps: (1) Open Settings \u2192 Assistant; the deadline field shows 120. (2) In a terminal run `keryx assistant config set deadlineSeconds 600`. (3) Back in Settings, change the Telegram topic and press Save Telegram. That re-reads config.json, so Model and timing now has saved=600 while its field still holds 120, and its Save button turns on with no edit. (4) Change the Triage tier and press Save model and timing. Desktop runs `config set tiers.triage \u2026` and also `config set deadlineSeconds 120`, silently reverting the CLI change. The assistant reads the deadline live, so sessions now give up after 120 s instead of 600 s. The same happens for a tier that another window changed.",
  "suggested_fix": "Give the section the same guard as its siblings. Keep a `baseline` set from each read. Before writing, call `readConfig()`; if any of the three keys differs from the baseline, refuse with the same 'changed elsewhere \u2026 reloaded' error and update only the baseline, keeping the draft (see r2 F-043). Also write only the keys whose draft differs from the baseline, not from the live `saved`, so a refresh by another section never turns an untouched field into a write. Add a dom test like the Chat provider conflict test.",
  "evidence": "apps/desktop/src/assistant/settings/ModelTimingSection.tsx:47 `if (config && !initialized) {`; :53 `const saved = config ? valuesOf(config) : EMPTY;`; :55 `const changed = (key: AssistantConfigKey) => draft[key].trim() !== \"\" && draft[key].trim() !== saved[key];`; :67 `await api.configSet(key, draft[key].trim());`. Guarded siblings: ChatModelSection.tsx:117 `The chat model changed elsewhere`, TelegramSection.tsx:154 `The Telegram settings changed elsewhere`, RightsEditor.tsx:102 `The rights changed since this tab loaded`. Shared refresher: AssistantSettings.tsx:97 `setConfig(view.config);`.",
  "confidence": "high",
  "class_scope": {
   "sites": [
    "apps/desktop/src/assistant/settings/ModelTimingSection.tsx:55 (unguarded)",
    "apps/desktop/src/assistant/settings/TelegramSection.tsx:143 (guarded, T18)",
    "apps/desktop/src/assistant/settings/ChatModelSection.tsx:108 (guarded, T19)",
    "apps/desktop/src/assistant/settings/RightsEditor.tsx:93 (guarded, T18)"
   ],
   "enumeration_method": "Every write in Settings \u2192 Assistant goes through AssistantSettingsApi (settings/api.ts:37-51). keryx ctx rg for `readConfig\\(|changed elsewhere|baseline` over apps/desktop/src/assistant/settings found re-read guards in Chat model, Telegram and Rights, and none in ModelTimingSection, the only other writer (configSet for tiers.* and deadlineSeconds). setToken and setTopic write a single value that is not derived from a read, so they are not in the class."
  },
  "merged_from": [
   "review-frontend-w2:W2-F1"
  ]
 },
 {
  "id": "F-176",
  "reviewer": "review-frontend",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/useAssistantChat.ts",
  "line": 362,
  "quote": "await connect();",
  "problem": "`restart` awaits `host.stop()` and then always calls `connect()`, without checking that the view is still mounted. The unmount cleanup (lines 323-337) bumps `l.gen`, unlistens and closes the client. But `connect` starts a new generation of its own. So if the view unmounts during the stop, `connect` subscribes again (`l.unlisten = off`, line 264, which nothing will ever call), calls `host.start()`, and holds the chat for a view that no longer exists.",
  "impact": "Steps: on the welcome screen, open Assistant. When the chat shows 'stopped' (or failed to start), press Restart, then press Back before the stop returns (a stuck keryx takes a while to stop). The restarted chat is now owned by the unmounted view. An Assistant view open in another window is detached ('open in another window'), though no visible view holds the chat. The unmounted view's four `assistant://` listeners and its AcpClient leak in this webview, and they keep handling every agent line after the next Assistant view mounts here.",
  "suggested_fix": "Keep a mounted flag, or the generation from before the stop, and return if it changed after `await host.stop()`: for example `const gen = l.gen; await host.stop(); if (l.gen !== gen) return; await connect();`. The cleanup's `l.gen++` then stops the reconnect. Any other path that reaches `connect` after an await needs the same guard.",
  "evidence": "apps/desktop/src/assistant/useAssistantChat.ts:355-362 `await host.stop();` ... `await connect();`, with no generation or mounted check. At :195-197 `connect` runs `const gen = ++l.gen;`, which overrides the bump the unmount cleanup made at :327. apps/desktop/src/App.tsx:166: the welcome Assistant's Back button can unmount the view at any time.",
  "confidence": "medium",
  "merged_from": [
   "review-frontend-w3:W3-F1"
  ]
 },
 {
  "id": "F-177",
  "reviewer": "review-frontend",
  "severity": "minor",
  "file": "apps/desktop/src/assistant/settings/RightsEditor.tsx",
  "line": 102,
  "quote": "The rights changed since this tab loaded",
  "problem": "The rights editor's conflict path reloads the draft (`await read()`, line 104) but does not touch `scope`. The successful-save path resets a scope the file no longer has (line 122); this path does not. When the scope names a project that only the draft held (added with Add project), or one the other writer removed, the scope select (line 157, `value={scope}`) has no option for it. The rows show that project's empty levels, the Default row is hidden, and 'Remove project overrides' is offered, so the next level the operator picks recreates an override for that path.",
  "impact": "Steps: in Settings > Assistant > Rights, type /tmp/p, press Add project, and set a level for a class. Save rights from another window (or run `keryx assistant rights set`). Press Save rights here. The conflict message appears and the project is gone from the list, but the editor is still scoped to /tmp/p. The select shows no matching entry, and new edits go to a project the operator no longer sees in the list.",
  "suggested_fix": "After the conflict reload, apply the same rule as after a save: `const loaded = await read(); if (scope !== ALL_PROJECTS && !(scope in loaded.projects)) setScope(ALL_PROJECTS);`. Or put the check inside `read()`, so every reload keeps the scope valid.",
  "evidence": "apps/desktop/src/assistant/settings/RightsEditor.tsx:101-110, the conflict branch: `setError(`The rights changed since this tab loaded ...`)`, then `await read();` with no scope check. :122 `if (scope !== ALL_PROJECTS && !(scope in loaded.projects)) setScope(ALL_PROJECTS);` runs only on the save path. :157 `<select ... value={scope}`.",
  "confidence": "high"
 },
 {
  "id": "F-178",
  "reviewer": "review-frontend",
  "severity": "minor",
  "file": "apps/desktop/src/platform/assistant.ts",
  "line": 229,
  "quote": "return JSON.parse(stdout) as AssistantRightsView;",
  "problem": "The rights editor can save a document it can never read back. `rights set` takes up to 256 KiB on both hosts: src-tauri/src/assistant.rs:98 `const MAX_RIGHTS: usize = 256 * 1024;` and dev/bridge.ts:936 `if (rights.length > 256 * 1024)`. Every `rights show --json` read is cut at 64 KiB: assistant.rs:243 `.take(MAX_OUTPUT as u64)` with MAX_OUTPUT 65_536 (:23), and bridge.ts:963 `stdout.slice(0, 65_536)`. Neither cut is reported as a truncation. Exit code 0 still yields `ok: true`, so `assistantRightsShow` parses half a document and throws 'returned an invalid response'. `rights show` also nests the rights one level deeper and adds path, floorClasses and the rest, so its output is larger than the document Desktop sent.",
  "impact": "After the operator saves a rights file above about 60 KiB (on the order of a hundred project overrides), RightsEditor.tsx:125 says 'The rights were saved but could not be read back'. From then on every load shows only the error banner with Retry, and the editor never renders until the file is shrunk from the CLI. This is unlikely at today's sizes, but it follows from the two limits the change set itself.",
  "suggested_fix": "Make the read limit cover the write limit. Give `rightsShow` (and `configShow`) an output cap above MAX_RIGHTS plus the view's overhead in both settings_call/read_capped and the bridge. Or lower MAX_RIGHTS, and the bridge's 256 KiB check, below what a 64 KiB read can return. Either way, report a cut output as truncated rather than letting it reach JSON.parse.",
  "evidence": "apps/desktop/src-tauri/src/assistant.rs:98 `const MAX_RIGHTS: usize = 256 * 1024;`; :243 `let _ = (&mut source).take(MAX_OUTPUT as u64).read_to_end(&mut kept);`; apps/desktop/dev/bridge.ts:936 `if (rights.length > 256 * 1024) throw new Error(\"The rights document is larger than 256 KiB.\");`; :963 `stdout: redactAssistantOutput(stdout.slice(0, 65_536), call.secret),`; apps/desktop/src/platform/assistant.ts:229 `return JSON.parse(stdout) as AssistantRightsView;`; apps/desktop/src/assistant/settings/RightsEditor.tsx:125 `setError(`The rights were saved but could not be read back: ${errMessage(cause)}`);`",
  "confidence": "medium"
 },
 {
  "id": "F-179",
  "reviewer": "review-frontend",
  "severity": "info",
  "file": "apps/desktop/src/platform/assistant.ts",
  "line": 267,
  "quote": "return JSON.parse(stdout) as AssistantConfigView;",
  "problem": "The `config show` and `rights show` views are external JSON, and they are cast to their types instead of being narrowed. This breaks the ts-js-node rule 'an untyped external payload (parsed JSON) is unknown \u2026 narrow it with a type guard'. Neither `schemaVersion` nor `outcome` is checked before the sections dereference `config.tiers.triage` (ModelTimingSection.tsx:20), `config.telegram.allowedUserIds.join` (TelegramSection.tsx:32) or `Object.entries(rights.projects)` (rightsDraft.ts:62) during render. Desktop bundles its own keryx, so no current input reaches a missing field. That makes this info, not a bug.",
  "impact": "None today. If the CLI view drifts (a renamed key, or a schemaVersion 2), the throw happens inside render and blanks the Settings tab, instead of producing the 'returned an invalid response' error the parse path already has.",
  "suggested_fix": "Accept the parsed value as `unknown`. Check `schemaVersion === 1` and the `outcome` discriminant, plus the fields the sections read, and throw the existing AssistantCliError('\u2026 returned an invalid response.') when they are missing.",
  "evidence": "apps/desktop/src/platform/assistant.ts:229 `return JSON.parse(stdout) as AssistantRightsView;`; :267 `return JSON.parse(stdout) as AssistantConfigView;`",
  "confidence": "high"
 }
]
```

## Token spend

token spend: unknown (57 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
