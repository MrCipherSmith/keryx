Partial review: files-covered waived by the operator: Отказ: 18 служебных файлов .metaproject (dispatch, gdgraph, wiki) и фикстуры, срезанные лимитом blast radius, не ревьюим; цитаты из кода до исправлений T19-T23 больше не находятся в файлах
Partial review: blast-radius waived by the operator: Отказ: 18 служебных файлов .metaproject (dispatch, gdgraph, wiki) и фикстуры, срезанные лимитом blast radius, не ревьюим; цитаты из кода до исправлений T19-T23 больше не находятся в файлах
Partial review: quotes-located waived by the operator: Отказ: 18 служебных файлов .metaproject (dispatch, gdgraph, wiki) и фикстуры, срезанные лимитом blast radius, не ревьюим; цитаты из кода до исправлений T19-T23 больше не находятся в файлах

# Review report — flow 541 assistant chat agent, round 2 (fix delta)

Target: feat/assistant-chat-agent, fix commits 170188e4238fa16bfd3d4846eac451d056da0d2f..77c422b46 (56 files of src, apps, docs; flow bookkeeping files left out of the slices). Round-1 package flow541-assistant-chat-r1 is attached as prior findings (it was never completed, so keryx treated this as a fallback round over this range).

Recheck at 887118989 (after fix commits b73b90679 and 887118989): all 8 majors re-run and refuted (no longer reproduce); evidence in research-evidence/recheck-887118989.json. F-015 and F-027 rechecks rest on the repo's new regression tests, not the original scratch harnesses; the dev-bridge half of F-015 was not re-run.

Evidence level: ran — review-verifier on all 8 majors (8 confirmed by execution: throwaway tests and scripts in the session scratchpad, each with a control run); a final recheck by execution of every fixed finding at 01b6efbfb, 2cab5641 and d3a4b431 (15 refuted); premise judge (1 pass, deep tier) over the 8 majors; minors and infos are otherwise reviewer-read only
Plan estimate vs actual: no recorded plan estimate; actual 86 min from first to last raw reply (27 replies); pauses over 10 min: 1 (78 min), 8 min without them
опциональные роли не запускались: review-clean-code, review-style (включить: --style или --with-role <роль> у `keryx review start|required`, либо reviewRoles в routing.config.json)

Totals: blocker 0, major 8, minor 25, info 14 (47 findings after merging same-defect majors from several lenses; provenance in research-evidence/finding-provenance.json).

## Stage counts
- dropped by pre-filter: not run separately
- refuted by the verifier: 0 of 8
- downgraded by the premise judge: 1 (F-021 major→minor)
- held by the premise judge: 0
- retained: the rest

## Round-1 closures
Every reviewer checked the round-1 majors the fix commits claimed to close. Closed at head by every lens that read them: F-001, F-002, F-005, F-006..F-011, F-013, F-014, F-016..F-019, F-021, F-079. Half-closed (re-filed here as majors): round-1 F-004 (here F-028), F-015 (here F-020), F-020 (here F-015), F-064 (here F-006, F-037, F-001). Round-1 F-027 is half-closed as a minor (here F-021).

## Not run
- dispatch-check: not run (same tier workaround as round 1: expert→opus, standard→sonnet)
- : not run
- mutation pass: not run; review-testing-practices listed 6 mutant candidates, reviewers were read-only
- reviewers review-core-boundaries and review-flow-graph: no slice routed to them
- live Telegram, native Desktop click-through; review-layout measured nothing (file:// pages refuse scripts in the Browser pane)

## Coverage limits
- the disk was full during verification (about 770 MB free); verifier B's first cargo run failed with ENOSPC and no verdict rests on it; the F-015 verdict rests on a small serde-only crate copied from HEAD's assistant_chat.rs
- review-performance skimmed the Desktop tests, fixtures and docs at the head of slice-02
- the code graph predates the fix commits' new files; reviewers found consumers by reading and keryx ctx rg

## Major

- **F-001** (review-architecture) `apps/desktop/src/assistant/settings/ChatModelSection.tsx` — The assistant chat's provider and model are one value split over two config keys, and this round gives them two writers with different granularity: Settings → Assistant writes `chat.provider` and `chat.model` one `config set` at a time, choosing which keys to write by comparing the draft with `saved`, which is the `config` read when the tab loaded; the chat's own model switch (`rememberModelFor("assistant")` → `rememberAssistantChatModel`, src/commands/acp.ts) writes both keys as a pair. Nothing re-reads before the Settings write (unlike the T18 fixes for rights and the Telegram chat/users), and there is no pair-write verb.
- **F-006** (review-architecture) `src/commands/acp.ts` — The assistant chat's own provider/model is read in `acpCommand`'s startup (src/commands/acp.ts), once, into `resolveAcpProvider` → `options.providerId/modelId` of `runAcpServer`, which fixes `launchChoice` for the life of the process; a new session starts on `rememberedValue` (the last model picked in the chat on this connection) or on that launch model (src/acp/server.ts `launchChoice`, `startOnRememberedModel`). Nothing re-reads `chat.provider`/`chat.model` per session. The user-facing contract written in this round says otherwise: Settings → Assistant "Saving takes effect on the chat's next session." (ChatModelSection.tsx) and `keryx assistant config set chat.*` prints "The assistant chat reads it when it starts a chat session." (src/commands/assistant.ts). Desktop keeps one `keryx acp --profile assistant` process across views, takeovers and New chat (assistant_chat.rs attach; useAssistantChat `newChat` sends `session/new` on the same process).
- **F-015** (review-highload) `apps/desktop/src-tauri/src/assistant_chat.rs` — A send_to_project outlives the chat process that asked for it. `ended()` (agent_exited, assistant_acp_stop) clears only `pending` and `turns`; `launched()` clears `in_flight` but leaves `deliveries` alone. The claimed send keeps running in its spawn_blocking wait (45 s untaken, 120 s more once taken), the project view still takes the queued text and submits it to its session, and `finish_send` then discards the answer because the generation moved or no process runs. The fix withdraws a queued text only on keryx's `$/cancel_request`, which a stopped or crashed process never sends. The dev bridge has the same gap: `assistantChatStop` and the exit handler leave `inFlight` and `deliveries` running, and the launch path clears `inFlight` without finishing its deliveries.
- **F-020** (review-highload) `src/assistant/escalation.ts` — A row's deadline is still decided from two different reads. The session reads `deadlineSeconds` once, at submit (answer-provider.ts:204), waits that long, and never writes when it gives up (broker.ts awaitResolution: 'Never writes, so a session that gives up leaves the row pending'). escalatePending, however, decides whether to post and records `deadlineMs` from `deps.deadlineMs`, the assistant's live value at posting time (process.ts:285 `deadlineMs: liveDeadlineMs()`). A row submitted under 120 s and posted after a raise to 600 s is posted with endsAt = raisedAt + 600 s and recorded `deadlineMs: 600000`. callbacks' `isExpired` then takes min(600000, live 600000), so a press at 300 s is accepted though the session fell back at 120 s. The record comment '(the session read the same value when it asked)' holds only when config.json did not change between submit and post.
- **F-021** (review-highload) `src/acp/assistant-project-refresh.ts` — The bounded refresh bounds the tool's wait but not the resource behind it. Every call starts a new async `stat` for every registered path, including paths whose stat from an earlier call has not returned. Nothing remembers a check in flight. The file header says the abandoned check 'holds one libuv thread until the mount answers'; in fact it holds one pool thread per call per hung path. keryx runs on Bun (package.json engines bun, build --target bun), whose async fs work runs on a bounded worker pool, as libuv's does under Node. Each `projects_list` call and each `project_session_send` invoke (assistant-tools.ts:195 and :268) adds k stuck workers for k dead paths. After pool-size/k calls the pool is full of stats that never return, and every async fs operation of the assistant's ACP process queues behind them until the mount gives up. Each call also fans out one stat per registered project with no concurrency cap.
- **F-027** (review-logic) `apps/desktop/src/assistant/useAssistantChat.ts` — New chat checks for a running turn only before it awaits `session/new`. Neither `sendPrompt` nor `submit` (nor the queue arbiter effect) checks `startingChat`, and the composer is not disabled while `newChatBusy`. A message sent during the round trip starts a turn on the previous session (`l.sessionId` still names it); when `session/new` answers, newChat removes that conversation (`dialogs.dropSession(previous)`, `removed`) and switches `l.sessionId` to the new session while the turn keeps running in keryx.
- **F-028** (review-logic) `src/acp/assistant-tools.ts` — A `queued: true` answer is now reported as `sent: false, queued: true`, but the note and the tool description tell the model the text 'is sent when that turn ends'. Desktop answers `queued` whenever it could put the text in the session's composer queue (`deliverToSession` -> `queuePrompt`, which only checks `held`), including when that queue is paused. A paused queue is not drained when the turn ends: `pendingQueueSend` returns null while `conv.queuePaused` (reducer.ts:712), and `queueAdd` keeps the pause while the queue is non-empty (reducer.ts:1022). The text waits until the operator resumes the queue by hand. It is also queued when no turn runs at all (a /compact in flight, a caller hold), where 'behind the running turn' is wrong.
- **F-037** (review-regression) `src/commands/acp.ts` — The assistant chat's own model selection (`chat.provider`/`chat.model`, review r1 F-064) drops the endpoint of the chosen model, so the next assistant chat start builds the provider against its default endpoint. `rememberModelFor("assistant")` saves through `rememberAssistantChatModel`, which writes only `choice.providerId` and `choice.modelId` (acp.ts:137). `AcpModelChoice.baseUrl` (src/acp/models.ts:28) is discarded, although the choice list fills it from auth.json `baseUrls` (pinned by acp.test.ts 'a saved per-provider endpoint (auth.json baseUrls) is what a switch is built against'). On the next start, `resolveAcpProvider` passes the chat pair as `providerArg`/`modelArg` (acp.ts:266-269). `resolveTuiStartup`'s flag branch (src/commands/shell.ts:3628-3636) then sets `initial` with only the `--base-url` flag and never reads `savedCfg.baseUrl` or `baseUrls[provider]`. `make(initial.provider, initial.model, initial.baseUrl)` (acp.ts:296) goes to `realMakeProvider`/`makeProvider`, which use only `opts.baseUrl` (shell.ts:1448-1452). The provider therefore gets its built-in endpoint. Before the delta, the assistant profile saved through `rememberAcpModel`, which keeps `choice.baseUrl` (acp.ts:497-504). The start then took the saved-selection branch, which applies `savedCfg.baseUrl` (shell.ts:3644).

## Minor

- **F-002** (review-architecture) `apps/desktop/src/session/useAcpSession.ts` — The session layer's rule "the turn slot is free" (held, no turn, no keryx command in flight, no load holding it for its caller) now exists in three hand-written copies in useAcpSession.ts: `sendTerminalResults` (the `l.reg.commands.has(sessionId) || l.reg.heldForCaller.has(sessionId)` guard), the `arbitrate` filter, and the new `canStartTurn`. The public `sendPrompt` still enforces only the first two parts, and its doc comment tells callers to call `canStartTurn` first, so the invariant is pushed out to each caller (now `deliverToSession` in the assistant module).
- **F-004** (review-architecture) `src/acp/assistant-project-refresh.ts` — What makes a registered path an initialized keryx project (`<path>/.metaproject` is a directory) is a project-registry rule owned by `src/lib/project-registry.ts` (`isInitializedProject`, private, synchronous). The bounded refresh restates it in `src/acp/assistant-project-refresh.ts` as its own async `isInitialized`, and also re-derives `state: active|missing` from it, instead of the registry module exporting an async/bounded check that both the shared helper and the assistant tools use.
- **F-005** (review-architecture) `docs/requirements/keryx-operator-assistant/prd.md` — T17 changed the `_keryx/assistant/send_to_project` answer contract: the host (not the client) answers keryx; `cancelled` is a new refusal word (a withdrawn, untaken send); a text the project view took but never reported on is answered with a JSON-RPC error (-32000) saying the outcome is unknown, after 45 s + 120 s, not with `timeout ... nothing was sent` at 45 s. R21 was amended in this round (T16) but still lists the old seven words and "Desktop gives up after 45 s with `timeout`"; specification section 6.2 (`Desktop delivery`) still says "The client answers ...", lists the seven words and "Desktop waits 45 s ... then answers `timeout`". The code comments (assistant_chat.rs module doc, platform/assistant.ts `SendToProjectAnswer`) carry the new contract.
- **F-007** (review-architecture) `src/commands/acp.ts` — The layout of the assistant's `config.json` (section/key nesting, how a missing or non-object section is treated) is owned by `src/assistant/config-write.ts` (`withNested`, `setAssistantConfigValue`, `SETTABLE_CONFIG_KEYS`). `rememberAssistantChatModel` in the ACP command module re-implements that nesting for the `chat` section by hand inside an `editAssistantConfigFile` callback, so the command layer now knows the persisted document shape of another module.
- **F-008** (review-degradation) `apps/desktop/src-tauri/src/projects.rs` — show_project_for_assistant now returns the owner's own label when the owner view shows the target project, after only `touch` (projects.rs:253, which bumps recency and does not change `front`). It never activates that view. Two reachable cases: (a) a send to project B switched the owner's window to B (switch_project_view -> activate_project), so the owner view A is hidden; a later send to A now goes to the hidden view A while the window keeps showing B; (b) the owner view shows the chat (view === "assistant") and the send targets its own project: the text goes into the project session behind the chat view. Base (round-1 F-019) opened a second view of the folder and activated it, so the delivery was on screen (with the duplicate keryx F-019 reported).
- **F-010** (review-degradation) `docs/requirements/keryx-operator-assistant/specification.md` — T17 changed the send_to_project wire contract: a new refusal word `cancelled` (keryx withdrew the request before a view took the text), a JSON-RPC error with code -32000 instead of a result when a view took the text and then closed or never reported, a taken text waited for up to 45 + 120 s instead of 45 s, and a text queued (answer `queued: true`) also when a keryx command or a load holds the session's slot, not only when a turn runs. The docs this delta amended still describe base: spec 6.2 lists the old seven words and 'Desktop waits 45 s ... then answers `timeout`'; PRD R21 (rewritten in T16) lists the same seven words and 'gives up after 45 s with `timeout`'; cli-reference lines 607-612 likewise; the keryx tool's queued note says 'queued behind the running turn ... sent when that turn ends' when it may wait behind /compact. The Rust module doc (assistant_chat.rs) and platform/assistant.ts carry the new contract, so the two halves disagree.
- **F-014** (review-degradation) `src/commands/acp.ts` — Settings refuses a model without a provider but saves a provider with the model left 'Not chosen' (ChatModelSection.save checks only `model !== "" && provider === ""`; choosing a provider clears the model), and `config set chat.provider x` alone is accepted. readAssistantChatSelection then returns undefined with no warning, so the chat starts on keryx shell's selection while Settings and `config show` display the saved provider. The same half pair given as flags is refused loudly (acp.ts:244-251).
- **F-016** (review-highload) `apps/desktop/src-tauri/src/assistant_chat.rs` — A taken delivery whose report never comes blocks every later delivery for that view for up to 165 s (DELIVERY_TIMEOUT + TAKEN_REPORT_TIMEOUT). `take_delivery` returns None while the front is taken, so each send queued behind it is never taken and times out at 45 s. The report is lost when `assistantDeliveryResult` rejects (useAssistantDeliveries swallows it in its catch) or when the project webview reloads between take and report (same label, so `view_closed` never runs). The bridge's `assistant_take_delivery` gates the same way.
- **F-017** (review-highload) `apps/desktop/src-tauri/src/assistant_chat.rs` — The generation is checked under the chat lock, but the process is looked up afterwards. `assistant_acp_start` registers the new process in AppState inside `start_or_attach` and bumps the generation only later, in `inner.launched()` under a fresh chat lock. A send claimed by the old process whose report lands in that gap passes `finish_send` (generation not bumped yet) and `session(CHANNEL)` returns the new process, which receives the old request's answer.
- **F-018** (review-highload) `apps/desktop/src/assistant/settings/ChatModelSection.tsx` — The chat's provider and model are one choice but are saved by two separate `keryx assistant config set` processes. `readAssistantChatSelection` (src/commands/acp.ts) reads both when the chat starts a session. If a session starts between the two writes, or the second write fails (5 s config lock timeout, CLI failure, refusal), the chat runs on a pair nobody chose: the new provider with the previous provider's model. The comment "a model is never saved under a provider that was refused" covers only the other failure order.
- **F-022** (review-highload) `src/assistant/process.ts` — The relay probe trusts `telegram-state.json`, but runAssistant writes it only once per tick, after escalatePending and the sweep. escalatePending goes through the pending rows one at a time and gives each non-chat row a model call of up to 30 s, so a tick can last minutes. A poller that ends on a 409 conflict during that time is still published as `active` until the tick ends.
- **F-029** (review-logic) `src/assistant/escalation.ts` — The record's `deadlineMs` is documented as 'the session deadline when the message was posted (the session read the same value when it asked)', and isExpired uses it as the upper bound. It is the daemon's live read at post time (`deadlineMs: liveDeadlineMs()` per tick), not the session's read at ask time; the request itself carries no deadline. A `config set deadlineSeconds` raise between a session's ask and the next poll records the raised value, so a press after that session stopped waiting can still be recorded as an answer.
- **F-030** (review-logic) `src/assistant/callbacks.ts` — The attempt count is not kept in memory: each sweep recomputes it from the record on disk (`(record.closeAttempts ?? 0) + 1`). When `writeEscalation` keeps failing, the count never advances, `attempts < MAX_CLOSE_ATTEMPTS` stays true, and the edit is retried every 5 s for as long as the process runs, which is the unbounded retry F-001/F-002 removed.
- **F-031** (review-logic) `docs/requirements/keryx-operator-assistant/prd.md` — R21 (amended in this round) still lists the refusal words without `cancelled`, which Desktop now answers when keryx withdraws a send, and still says Desktop 'gives up after 45 s with `timeout`'. A text the project view took is now waited for 120 s more and answered with a JSON-RPC error saying the outcome is unknown, not a `timeout` refusal.
- **F-032** (review-logic) `src/commands/acp.ts` — The chat uses its own selection only when both keys are set; a provider saved alone is ignored without a word, and Settings allows saving exactly that (choosing a provider clears the model to 'Not chosen', and Save is enabled). The Settings hint then says 'Not chosen: the chat starts on keryx's default model', while the code falls back to keryx shell's saved selection.
- **F-033** (review-performance) `apps/desktop/dev/bridge.ts:608` — assistantAttentionNow() re-parses every kept pending line with JSON.parse, and announceAttention() calls it after every agent stdout line (pump callback) and every client send. The change gate (`now.pending === attention.pending`) runs only after the full recompute. The Rust host avoids this: PendingRequest stores `method` once at insert and operator_requests() only filters.
- **F-034** (review-performance) `src/assistant/callbacks.ts:462` — In sweep, `readEscalation` (a sync file read and JSON parse) was moved ahead of the expiry test, because isExpired now needs the record's recorded deadline. Before, `if (!isExpired(request)) continue;` skipped every unexpired row without touching its escalation file. Now every pending row costs a file read on every sweep, whether or not it can be expired.
- **F-035** (review-performance) `src/acp/assistant-project-refresh.ts:60` — round-1 F-027 is half-closed. The event loop no longer blocks, but a check that loses the race is abandoned, not cancelled, and nothing remembers that the path did not answer. Every later projects_list call, and every project_session_send invoke, issues a fresh stat for each unreachable path. Each one parks a worker thread in the fs pool until the mount answers.
- **F-038** (review-testing-practices) `src/commands/acp.ts:609` — The next edit to the serve wiring can send the assistant chat's model choice back into keryx shell's auth.json, the exact defect F-064 reported, with the suite green.
- **F-039** (review-testing-practices) `src/assistant/process.ts:400` — A telegram-state.json left `active` by a daemon that died, read next to a newer daemon's pid file, would make the relay claim availability and swallow a request into a row nobody posts; the next edit to this gate is unprotected.
- **F-040** (review-testing-practices) `apps/desktop/src/assistant/useAssistantAttention.ts:32` — The rail can silently stop showing an approval that waits while the chat view is hidden, which is the F-005 outcome, with no failing test.
- **F-041** (review-testing-practices) `apps/desktop/src/assistant/AssistantChat.dom.test.tsx:131` — If the real host drifts from the fake, this test still passes; the double-delivery guard rests on the Rust tests alone. Not a defect in the fix.
- **F-043** (review-ui-ux) `apps/desktop/src/assistant/settings/TelegramSection.tsx` — A save refused because the settings changed elsewhere throws away the operator's unsaved edits. TelegramSection replaces the whole draft with the fresh values (`setDraft(now)`), so a typed chat id and user list are gone; RightsEditor's refusal calls `read()`, which does `setDraft(loaded)`, so every level the operator changed in the rights table is reset. The message then asks the operator to 'check them and save again', but what they meant to save is no longer on screen.
- **F-044** (review-ui-ux) `apps/desktop/src/assistant/AssistantView.tsx` — New chat replaces the conversation in one click, with no confirm and no Undo, and Desktop has no way back to the old one. `newChat` drops the previous session's dialogs and transcript (`dispatch({ t: "removed", sessionId: previous })`) and overwrites the one stored chat session id (`host.sessions.write(r.sessionId)`). The assistant chat has no session list: the stored id is the only session any view ever loads. The button's tooltip says the old chat 'is kept by keryx but no longer opened', which is true and leaves the operator nothing to open it with.
- **F-045** (review-ui-ux) `apps/desktop/src/assistant/settings/TelegramSection.tsx` — Two section-wide conditions are reported as an error of the Chat id field: the stale-settings refusal and 'could not be re-read'. SettingsField then sets `aria-invalid` on the Chat id input (red border via `.field [aria-invalid="true"]`) and announces the alert as that field's error, also when the operator only edited Allowed user ids and the Chat id is valid and untouched.

## Info

- **F-003** (review-architecture) `apps/desktop/src-tauri/src/assistant_chat.rs` — The host's attention count ("approval cards and questions waiting for the operator") is computed by exclusion: every pending agent → client request except `send_to_project`. The list of requests that actually raise an operator dialog lives in the client (`session/agentRequests.ts`: `session/request_permission`, `_keryx/ask_user`; `_keryx/prepare_review` is answered without a dialog). The bridge repeats the same exclusion (`method !== SEND_TO_PROJECT`).
- **F-009** (review-degradation) `apps/desktop/src-tauri/src/assistant_chat.rs` — take_delivery now marks the front delivery taken and answers None while it is taken. A project view whose webview reloads (not a close: view_closed does not run) after taking a text never reports it; the reloaded hook's take gets None, so every later text queued for that view waits behind the taken one until its 45 + 120 s wait drops it, and each of those times out after 45 s as `nothing was sent`. On base the reloaded view re-took the same front text and the queue moved on (at the cost of a possible double send, which the fix deliberately prevents).
- **F-011** (review-degradation) `src/acp/assistant-tools.ts` — The host now answers a text a view took and then lost (CLOSED_TAKEN, reachable within keryx's 60 s wait) with a JSON-RPC error. keryx's error branch renders every error as 'project_session_send failed: the client refused the request for <project> (-32000: closed: ... whether it was sent is unknown)'. 'refused' and 'whether it was sent is unknown' contradict; a model may read 'refused' and send again.
- **F-012** (review-degradation) `src/assistant/config.ts` — config.json now gains a top-level `chat` block as soon as the operator saves a chat model (Settings or an in-chat pick, rememberAssistantChatModel). The loader refuses unknown top-level keys, so a keryx built before this change that reads the same file refuses the whole config: an older running assistant then reads no Telegram chat (fail closed: posts nothing, no press counts) and an older session's askViaAssistant falls back to the default deadline. Whether that older keryx can be the one reading the file (Desktop bundles its own keryx; a terminal `keryx` on PATH may be older) is outside the code. If true: minor, the assistant's Telegram relay stops after a chat model is saved until both binaries match.
- **F-013** (review-degradation) `src/assistant/process.ts` — The comment says 'A poll that failed before Telegram ran', but tick.error is also set when escalatePending or the sweep throws after the loop is running (process.ts:301-303). Such a poll publishes `not-configured`, so assistantRelayAvailable answers false for that poll and a chat approval raised in that window goes to the chat card only. escalatePending catches most failures itself, so the trigger is an inbox read/write error.
- **F-019** (review-highload) `apps/desktop/src/assistant/settings/TelegramSection.tsx` — The Telegram chat-id save re-reads the config and then calls `set-chat` in a separate CLI process. A users list another editor writes between the re-read and `set-chat` is still overwritten. This is the window the brief records as known and deferred for the T18 rights save; the Telegram path is a second site of that class.
- **F-023** (review-highload) `src/assistant/process.ts` — Once the poller ends on a conflict, `telegram` stays defined, so `connectTelegram` is never tried again: the relay is off until the assistant restarts. The probe correctly says unavailable, so F-016's disagreement does not return. But the new docs say the chat card alone decides 'while ... Telegram reports a conflict', which reads as temporary.
- **F-024** (review-highload) `src/commands/acp.ts` — A model switch in the assistant chat now writes config.json from the long-running ACP server. `editAssistantConfigFile` takes `withFileLock`, which waits synchronously (Bun.sleepSync, 15 ms steps) for up to CONFIG_LOCK_TIMEOUT_MS = 5 s. server.ts:1983 calls `options.rememberModel?.(choice)` synchronously, so that wait runs on the ACP event loop. Normal contention (a CLI `config set` holding the lock for milliseconds) costs nothing. A lock left by a writer that crashed less than LOCK_STALE_MS (10 s) ago blocks every frame of the chat for 5 s and then fails the save. The config-write.ts header ('Only operator commands write here ...') no longer lists every writer.
- **F-025** (review-layout) `apps/desktop/src/assistant/AssistantView.tsx` — Unverified. The New chat button is a direct child of `.settings-head`, which is `display: flex; justify-content: space-between`. The project window renders two children (the title and New chat), so the button sits at the right edge. The welcome-screen Assistant renders three (the title, New chat and the `actions` Back button). With three children, space-between places New chat in the middle of the bar, away from both the title and Back. Its x-position then depends on the window width. By arithmetic only (not measured): at 720px the two free gaps are each about (720 − 32 padding − title − New chat − Back) / 2.
- **F-026** (review-layout) `apps/desktop/src/assistant/settings/ChatModelSection.tsx` — Unverified. In picking mode, the Chat provider and Chat model selects use `.select-compact`, which caps the control at `max-width: 180px` with `padding: 0 24px 0 8px` (components.css). That leaves about 146px for the selected text at `--fs-md` (13px). The model option text is keryx's model config option name (`label: option.name`, from App.tsx reviewModels). A saved model that is not in the list is shown by its raw id. A long name or id is cut when the select is closed, so two models that differ only in their suffix look the same. This is the shape round-1 F-123 reported for the Rights editor selects, now on a new surface.
- **F-036** (review-performance) `src/assistant/process.ts:261` — While `telegram` is undefined (Telegram not set up, token missing, or lock held elsewhere), every poll calls connectTelegram: loadAssistantBot (config.json plus token file, sync), a bot client build, and for lock-held a lock attempt. The same state was previously settled once at start.
- **F-042** (review-testing-practices) `apps/desktop/src/assistant/settings/AssistantSettings.dom.test.tsx:379` — Maintenance cost only.
- **F-046** (review-ui-ux) `apps/desktop/src/assistant/settings/ChatModelSection.tsx` — The section says a saved provider/model applies to 'the chat's next session', but nothing tells the operator when that is. The chat reloads its one stored session on every attach and launch, so a next session only starts through the new New chat button in the Assistant view (or when keryx forgets the stored one). An operator who saves a model and keeps chatting, or restarts the app, may expect the new model.
- **F-047** (review-ui-ux) `apps/desktop/src/assistant/useAssistantChat.ts` — While `session/new` runs, New chat only turns disabled: no spinner, no 'Starting…' label, and the old transcript stays until the new session arrives. Every other async button on the touched surfaces swaps its label ('Saving…').

## Added after review-frontend (operator asked to run it; keryx's required set had left it out)

- F-048 (minor, review-frontend, from raw/review-frontend-w1.txt W1-F1): New chat throws away the old conversation's queued messages and says nothing. Its guard lets it run whenever no turn is running, also when a Stop paused a queue that still holds messages. When session/new answers, newChat removes the previous conversation (`removed`). The reducer drops that conversa
- F-049 (minor, review-frontend, from raw/review-frontend-w1.txt W1-F2): T19 added a conflict path to ChatModelSection after 77c422b46 to close r2 F-001. It repeats two round-2 defects at a third site. (1) As in F-043, a refused save replaces the operator's draft with the reloaded pair (`setDraft(now)`), so the provider and model they picked are lost. (2) As in F-045, tw
- review-frontend waves 2 and 3: no findings (slice-02 frontend hunks are tests only; slice-03 holds no frontend code).

```json keryx:findings
{
 "findings": [
  {
   "id": "F-001",
   "severity": "major",
   "file": "apps/desktop/src/assistant/settings/ChatModelSection.tsx",
   "quote": "for (const key of order.filter(changed)) {",
   "problem": "The assistant chat's provider and model are one value split over two config keys, and this round gives them two writers with different granularity: Settings \u2192 Assistant writes `chat.provider` and `chat.model` one `config set` at a time, choosing which keys to write by comparing the draft with `saved`, which is the `config` read when the tab loaded; the chat's own model switch (`rememberModelFor(\"assistant\")` \u2192 `rememberAssistantChatModel`, src/commands/acp.ts) writes both keys as a pair. Nothing re-reads before the Settings write (unlike the T18 fixes for rights and the Telegram chat/users), and there is no pair-write verb.",
   "impact": "Trigger: Settings \u2192 Assistant is open (provider P0 loaded), the operator picks provider P1/model M1 in the assistant chat, then in Settings changes only the model to M2 (a P0 model) and saves. `changed(\"chat.provider\")` is false against the stale `saved`, so only `chat.model` is written. Outcome: config.json holds `chat.provider: P1, chat.model: M2`, a pair neither surface chose; the next chat process starts on it (readAssistantChatSelection takes it when both are set) and its first prompt fails on an unknown model, while the tab shows P0.",
   "suggested_fix": "Give the pair one write path: a config-write function (and CLI verb, e.g. `config set-chat-model <provider> <model>` or `config set chat <provider>/<model>`) that writes both keys in one locked edit, used by Settings, the Rust/bridge `configSet` mirrors and `rememberAssistantChatModel`. Until then, re-read the config before the Settings write and refuse with the same \"changed elsewhere, reloaded\" message T18 uses for the Telegram chat when either key differs from what the tab loaded.",
   "evidence": "ChatModelSection.tsx: `saved = config ? valuesOf(config) : EMPTY`; `changed = (key) => draft[key].trim() !== saved[key]`; `for (const key of order.filter(changed)) { await api.configSet(key, ...) }` with no re-read. src/commands/acp.ts `rememberAssistantChatModel` writes `{ ...previous, provider: choice.providerId, model: choice.modelId }`; src/acp/server.ts:1983 calls it on every explicit model switch. Same stale-snapshot class as round-1 F-011, whose fix covered only RightsEditor and TelegramSection.",
   "confidence": "medium",
   "reviewer": "review-architecture",
   "class_scope": {
    "sites": [
     "apps/desktop/src/assistant/settings/ChatModelSection.tsx (save: per-key configSet from load-time saved)",
     "src/commands/acp.ts rememberAssistantChatModel (pair write from the chat's model switch)",
     "src/assistant/config-write.ts setAssistantConfigValue (per-key path behind `config set chat.provider|chat.model`)",
     "apps/desktop/src-tauri/src/assistant.rs SettingsAction::ConfigSet (per-key mirror)",
     "apps/desktop/dev/bridge.ts case \"configSet\" (per-key mirror)"
    ],
    "enumeration_method": "keryx ctx rg -n 'chat\\.provider|chat\\.model|chat: \\{|\"chat\"\\]' over src, apps/desktop/src, apps/desktop/src-tauri/src, apps/desktop/dev (tests and docs excluded), keeping only writes of the assistant config's chat block (Telegram `chat:` objects in src/remote are unrelated); every writer is one of the per-key `config set` path (CLI, Rust, bridge, Settings) or rememberAssistantChatModel. ModelTimingSection writes independent single keys (no pair), so it is not in the class."
   }
  },
  {
   "id": "F-002",
   "severity": "minor",
   "file": "apps/desktop/src/session/useAcpSession.ts",
   "quote": "return reg.held.has(sessionId) && !reg.hasTurn(sessionId) && !reg.commands.has(sessionId) && !reg.heldForCaller.has(sessionId);",
   "problem": "The session layer's rule \"the turn slot is free\" (held, no turn, no keryx command in flight, no load holding it for its caller) now exists in three hand-written copies in useAcpSession.ts: `sendTerminalResults` (the `l.reg.commands.has(sessionId) || l.reg.heldForCaller.has(sessionId)` guard), the `arbitrate` filter, and the new `canStartTurn`. The public `sendPrompt` still enforces only the first two parts, and its doc comment tells callers to call `canStartTurn` first, so the invariant is pushed out to each caller (now `deliverToSession` in the assistant module).",
   "impact": "Structural: the next rule added to the slot (another command kind, another hold) has to be added in three places and remembered by every caller of `sendPrompt` that must not be refused by keryx; a miss reproduces F-021 for that caller. No current defect.",
   "suggested_fix": "Extract one `slotFree(reg, sessionId)` predicate in the session registry (or the hook) and use it in `sendTerminalResults`, `arbitrate` and `canStartTurn`; consider a `sendPromptIfFree` (or a flag on `sendPrompt`) so callers cannot forget the check.",
   "evidence": "useAcpSession.ts: sendTerminalResults `if (!client || !l.initialized || !l.reg.held.has(sessionId) || l.reg.hasTurn(sessionId) || l.reg.commands.has(sessionId) || l.reg.heldForCaller.has(sessionId)) return null;`; arbitrate `&& !l.reg.heldForCaller.has(c.sessionId) && !l.reg.commands.has(c.sessionId)`; canStartTurn doc: \"`sendPrompt` checks only the first two, so a caller that must not have its prompt refused by keryx ... checks this first\".",
   "confidence": "high",
   "reviewer": "review-architecture",
   "class_scope": {
    "sites": [
     "apps/desktop/src/session/useAcpSession.ts sendTerminalResults guard",
     "apps/desktop/src/session/useAcpSession.ts arbitrate filter",
     "apps/desktop/src/session/useAcpSession.ts canStartTurn",
     "apps/desktop/src/assistant/sendToProject.ts deliverToSession (caller that must remember the check)"
    ],
    "enumeration_method": "keryx ctx rg `reg\\.commands\\.has|heldForCaller\\.has` in apps/desktop/src/session/useAcpSession.ts: three matches (562, 645, 1586)."
   }
  },
  {
   "id": "F-003",
   "severity": "info",
   "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
   "quote": "self.lines.iter().filter(|r| r.method != SEND_TO_PROJECT_METHOD).count()",
   "problem": "The host's attention count (\"approval cards and questions waiting for the operator\") is computed by exclusion: every pending agent \u2192 client request except `send_to_project`. The list of requests that actually raise an operator dialog lives in the client (`session/agentRequests.ts`: `session/request_permission`, `_keryx/ask_user`; `_keryx/prepare_review` is answered without a dialog). The bridge repeats the same exclusion (`method !== SEND_TO_PROJECT`).",
   "impact": "Today every other agent \u2192 client request is answered at once, so the count is right. A future non-operator agent \u2192 client request that waits (or `prepare_review` while it is pending) would light the rail's \"an approval waits for you\".",
   "suggested_fix": "Count by inclusion (an explicit set of operator-dialog methods shared by host and bridge, named next to `answerAgentRequest`), or leave a comment at `answerAgentRequest` that a new waiting method must be added to the host's exclusion.",
   "evidence": "assistant_chat.rs `operator_requests`; dev/bridge.ts `assistantAttentionNow`; apps/desktop/src/session/agentRequests.ts lines 24-43.",
   "confidence": "medium",
   "reviewer": "review-architecture"
  },
  {
   "id": "F-004",
   "severity": "minor",
   "file": "src/acp/assistant-project-refresh.ts",
   "quote": "return (await stat(path.join(projectPath, \".metaproject\"))).isDirectory();",
   "problem": "What makes a registered path an initialized keryx project (`<path>/.metaproject` is a directory) is a project-registry rule owned by `src/lib/project-registry.ts` (`isInitializedProject`, private, synchronous). The bounded refresh restates it in `src/acp/assistant-project-refresh.ts` as its own async `isInitialized`, and also re-derives `state: active|missing` from it, instead of the registry module exporting an async/bounded check that both the shared helper and the assistant tools use.",
   "impact": "Structural: a change to the rule (another marker file, a symlink policy, a different `missing` meaning) has to be made in two modules, and the assistant's `projects_list` would silently disagree with `serve`, the session feed and the shell about a project's state if only one is changed. No current defect: the two definitions agree today.",
   "suggested_fix": "Export an async `isInitializedProjectAsync(path)` (or `refreshProjectStateBounded`) from `src/lib/project-registry.ts`, keep `isInitializedProject` beside it, and have `listProjectsBounded` call the exported one; the operator's decision (only the assistant tools use the bounded read) is unaffected.",
   "evidence": "src/lib/project-registry.ts:581-582 `function isInitializedProject(projectPath: string): boolean { return statSync(path.join(projectPath, \".metaproject\"), { throwIfNoEntry: false })?.isDirectory() === true;`; src/acp/assistant-project-refresh.ts `isInitialized` and `return { ...entry, state: answer ? \"active\" : \"missing\" };`.",
   "confidence": "high",
   "reviewer": "review-architecture",
   "class_scope": {
    "sites": [
     "src/lib/project-registry.ts isInitializedProject",
     "src/acp/assistant-project-refresh.ts isInitialized"
    ],
    "enumeration_method": "keryx ctx rg -n '\\.metaproject\"\\)' in src/lib/project-registry.ts and the slice's src/acp files: one definition in each."
   }
  },
  {
   "id": "F-005",
   "severity": "minor",
   "file": "docs/requirements/keryx-operator-assistant/prd.md",
   "quote": "The refusal words are `invalid`, `path-missing`, `open-failed`, `queue-full`, `not-ready`, `closed` and `timeout`.",
   "problem": "T17 changed the `_keryx/assistant/send_to_project` answer contract: the host (not the client) answers keryx; `cancelled` is a new refusal word (a withdrawn, untaken send); a text the project view took but never reported on is answered with a JSON-RPC error (-32000) saying the outcome is unknown, after 45 s + 120 s, not with `timeout ... nothing was sent` at 45 s. R21 was amended in this round (T16) but still lists the old seven words and \"Desktop gives up after 45 s with `timeout`\"; specification section 6.2 (`Desktop delivery`) still says \"The client answers ...\", lists the seven words and \"Desktop waits 45 s ... then answers `timeout`\". The code comments (assistant_chat.rs module doc, platform/assistant.ts `SendToProjectAnswer`) carry the new contract.",
   "impact": "The requirements package is the contract between keryx (`src/acp/assistant-tools.ts`) and Desktop's answer; a reader implementing or testing against it misses `cancelled` and the unknown-outcome error. No runtime effect: keryx's `sendResult` already handles an error answer and any `opened: false` reason.",
   "suggested_fix": "Amend R21 and spec 6.2: the host answers once per request id; add `cancelled`; state that a taken text without a report is answered as a JSON-RPC error with an unknown outcome (never \"nothing was sent\") after the further 120 s wait, usually after keryx's own 60 s wait has ended.",
   "evidence": "prd.md R21 (this round's text); specification.md:155 and :158 (`The client answers ...`, `Desktop waits 45 s for the project's session to take the text, then answers timeout`); apps/desktop/src-tauri/src/assistant_chat.rs module doc and `CANCELLED`, `UNKNOWN_OUTCOME_CODE`, `TAKEN_REPORT_TIMEOUT`; apps/desktop/src/platform/assistant.ts `SendToProjectAnswer` doc lists `cancelled`.",
   "confidence": "high",
   "reviewer": "review-architecture",
   "class_scope": {
    "sites": [
     "docs/requirements/keryx-operator-assistant/prd.md R21",
     "docs/requirements/keryx-operator-assistant/specification.md:155",
     "docs/requirements/keryx-operator-assistant/specification.md:158"
    ],
    "enumeration_method": "keryx ctx rg -n 'queue-full' docs/requirements/keryx-operator-assistant: prd.md R21 and specification.md 155/157; 157 (16 per view) is still correct."
   }
  },
  {
   "id": "F-006",
   "severity": "major",
   "file": "src/commands/acp.ts",
   "quote": "assistantChat: readAssistantChatSelection(undefined",
   "problem": "The assistant chat's own provider/model is read in `acpCommand`'s startup (src/commands/acp.ts), once, into `resolveAcpProvider` \u2192 `options.providerId/modelId` of `runAcpServer`, which fixes `launchChoice` for the life of the process; a new session starts on `rememberedValue` (the last model picked in the chat on this connection) or on that launch model (src/acp/server.ts `launchChoice`, `startOnRememberedModel`). Nothing re-reads `chat.provider`/`chat.model` per session. The user-facing contract written in this round says otherwise: Settings \u2192 Assistant \"Saving takes effect on the chat's next session.\" (ChatModelSection.tsx) and `keryx assistant config set chat.*` prints \"The assistant chat reads it when it starts a chat session.\" (src/commands/assistant.ts). Desktop keeps one `keryx acp --profile assistant` process across views, takeovers and New chat (assistant_chat.rs attach; useAssistantChat `newChat` sends `session/new` on the same process).",
   "impact": "Trigger: the assistant chat is running in Desktop; the operator chooses provider P/model M in Settings \u2192 Assistant, saves, and starts a New chat (or waits for the next session). Outcome: the new session runs on the launch model or the model last picked in the chat, not P/M, although Settings said the save takes effect on the next session; P/M applies only after the chat process restarts (Restart in the chat, or quitting Desktop). The F-064 requirement \"the chat has its own model, chosen in Settings\" is therefore only half met.",
   "suggested_fix": "Either read the selection per session: give `runAcpServer` an assistant-profile seam (e.g. `assistantChatModel: () => AssistantChatSelection | undefined`) consulted in `session/new` before `rememberedValue`/`launchChoice`, and have Settings' save clear the connection's remembered pick or let the explicit Settings choice win; or keep the read-once design and change the contract: Settings and `config set` say \"applies when the assistant chat restarts\" and Settings offers a restart of the chat process after a save. Update R20/spec 6.1 wording to whichever is chosen.",
   "evidence": "src/commands/acp.ts:561 (the only call of readAssistantChatSelection outside tests) inside the startup `resolveAcpProvider(...)`; src/acp/server.ts:1736 `const launchChoice = acpModelChoice(options.providerId, options.modelId);` and the `rememberedValue` / `startOnRememberedModel` comment \"A NEW session starts on it ... else on the launch model\"; apps/desktop/src/assistant/settings/ChatModelSection.tsx:95 \"Saving takes effect on the chat's next session.\"; src/commands/assistant.ts:280 \"The assistant chat reads it when it starts a chat session.\"; apps/desktop/src-tauri/src/bridge.rs:492 `ASSISTANT_ACP_ARGS = [\"acp\", \"--profile\", \"assistant\"]` (no flags, so the config is the only source). Round-1 F-064 was claimed closed by T15/T18.",
   "confidence": "high",
   "reviewer": "review-architecture",
   "class_scope": {
    "sites": [
     "src/commands/acp.ts:561 readAssistantChatSelection at process start (the only reader)",
     "apps/desktop/src/assistant/settings/ChatModelSection.tsx:95 'Saving takes effect on the chat's next session.'",
     "src/commands/assistant.ts:280 'The assistant chat reads it when it starts a chat session.'",
     "apps/desktop/src/assistant/settings/ChatModelSection.tsx:2 header comment 'read when the assistant chat starts a session'"
    ],
    "enumeration_method": "keryx ctx rg -n 'readAssistantChatSelection\\(' over src and apps/desktop/src: one production call (acp.ts:561) plus tests; keryx ctx rg -n -F 'next session' / 'starts a chat session' / 'starts a session' over the changed Desktop and CLI files for the per-session claims. docs/docs/cli-reference.md and the spec say only 'starts on chat.provider and chat.model', which is ambiguous, not wrong."
   },
   "merged_from": [
    "review-degradation",
    "review-logic"
   ],
   "merged_problems": [
    "chat.provider/chat.model are read exactly once, at process start: acp.ts:561 passes readAssistantChatSelection() to resolveAcpProvider, whose pair becomes runAcpServer's providerId/modelId, i.e. server.ts:1736 `launchChoice`, fixed for the process lifetime. A new session starts on `rememberedValue` (an in-chat pick, server.ts:1992-1993) or on launchChoice; nothing re-reads the assistant config. Desktop's assistant chat is one long-lived process (assistant_chat.rs start_or_attach attaches to the running one; New chat sends session/new to it). Yet `config set chat.*` prints 'The assistant chat r",
    "`chat.provider`/`chat.model` are read once per process: acp.ts calls `readAssistantChatSelection` while resolving the provider at startup, and the result becomes `options.providerId/modelId`. In server.ts a new session starts on `launchChoice` or on `rememberedValue` (the last in-process switch); nothing re-reads the assistant config. The Desktop assistant chat's process is long-lived (shared by every view, kept across views, ended only by Restart or app exit), so a value saved in Settings or with `config set` does not reach the chat's next session, including one opened with New chat. Both tex"
   ]
  },
  {
   "id": "F-007",
   "severity": "minor",
   "file": "src/commands/acp.ts",
   "quote": "return { ...doc, chat: { ...previous, provider: choice.providerId, model: choice.modelId } };",
   "problem": "The layout of the assistant's `config.json` (section/key nesting, how a missing or non-object section is treated) is owned by `src/assistant/config-write.ts` (`withNested`, `setAssistantConfigValue`, `SETTABLE_CONFIG_KEYS`). `rememberAssistantChatModel` in the ACP command module re-implements that nesting for the `chat` section by hand inside an `editAssistantConfigFile` callback, so the command layer now knows the persisted document shape of another module.",
   "impact": "Structural: a change to how the chat selection is stored (a renamed key, a combined `provider/model` value, the pair write W1-F1 asks for) must be made in config-write.ts and in src/commands/acp.ts; a miss writes a document the loader refuses, which disables the whole assistant config (decider, relay) until fixed. No current defect: the write is validated by `editAssistantConfigFile`.",
   "suggested_fix": "Add `setAssistantChatModel(provider, model, dir)` to src/assistant/config-write.ts (one locked edit of both keys via `withNested`) and call it from `rememberAssistantChatModel`; the same function can back a pair-write CLI verb for Settings (W1-F1).",
   "evidence": "src/commands/acp.ts rememberAssistantChatModel: `const previous = typeof doc[\"chat\"] === \"object\" && doc[\"chat\"] !== null && !Array.isArray(doc[\"chat\"]) ? ... : {};` duplicating config-write.ts `withNested`'s `const previous = isRecord(doc[section]) ? doc[section] : {};`.",
   "confidence": "high",
   "reviewer": "review-architecture"
  },
  {
   "id": "F-008",
   "severity": "minor",
   "file": "apps/desktop/src-tauri/src/projects.rs",
   "quote": "if inner.shows(owner.label(), &identity) {",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "consumer-trace",
   "problem": "show_project_for_assistant now returns the owner's own label when the owner view shows the target project, after only `touch` (projects.rs:253, which bumps recency and does not change `front`). It never activates that view. Two reachable cases: (a) a send to project B switched the owner's window to B (switch_project_view -> activate_project), so the owner view A is hidden; a later send to A now goes to the hidden view A while the window keeps showing B; (b) the owner view shows the chat (view === \"assistant\") and the send targets its own project: the text goes into the project session behind the chat view. Base (round-1 F-019) opened a second view of the folder and activated it, so the delivery was on screen (with the duplicate keryx F-019 reported).",
   "impact": "The duplicate view of F-019 is gone, but the operator no longer sees the send land in case (a): R21 says Desktop 'opens or focuses that project's window' and the operator decision says acting in a project is 'visible in the UI'. The text is delivered correctly; only the visibility is lost.",
   "suggested_fix": "In the early return, bring the owner view forward when it is not front (`if !inner.is_front(owner.label())` then activate it in its window, as switch_project_view's `Some((view, true, _))` branch does for another window), and leave case (b) as is or switch the view to the session only if the operator should watch it.",
   "evidence": "Read projects.rs:1027-1045 (early return with touch only), projects.rs:253-259 (touch sets `shown`, not `front`), projects.rs:1069-1104 (switch_project_view activates the target and hides the caller via activate_project), assistant_chat.rs send_claimed (delivers to the returned label). Refute: no activation on the early-return path; useAssistantDeliveries runs in the hidden webview, so delivery succeeds unseen. Round-1 F-019 itself (second view) is closed.",
   "confidence": "medium",
   "reviewer": "review-degradation"
  },
  {
   "id": "F-009",
   "severity": "info",
   "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
   "quote": "fn take_delivery(&mut self, label: &str) -> Option<DeliveryRequest> {",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "base-diff",
   "problem": "take_delivery now marks the front delivery taken and answers None while it is taken. A project view whose webview reloads (not a close: view_closed does not run) after taking a text never reports it; the reloaded hook's take gets None, so every later text queued for that view waits behind the taken one until its 45 + 120 s wait drops it, and each of those times out after 45 s as `nothing was sent`. On base the reloaded view re-took the same front text and the queue moved on (at the cost of a possible double send, which the fix deliberately prevents).",
   "impact": "Rare trigger (a webview reload mid-delivery); sends to that project fail for about two minutes, truthfully reported as not sent.",
   "suggested_fix": "Release a taken delivery back to untaken, or answer it unknown, when the view's page loads again (an on_page_load hook or a take from a fresh hook instance carrying a page-generation id).",
   "evidence": "base: `fn take_delivery(&self, label)` returned `waiting.front()` without a mark; head: assistant_chat.rs take_delivery returns None while `front.taken`; view_closed is called only from the close path (assistant_chat.rs:582), no page-load hook found by `keryx ctx rg 'view_closed|PageLoad|on_page_load' apps/desktop/src-tauri/src`.",
   "confidence": "medium",
   "reviewer": "review-degradation"
  },
  {
   "id": "F-010",
   "severity": "minor",
   "file": "docs/requirements/keryx-operator-assistant/specification.md",
   "quote": "The reason starts with one of these words: `invalid`, `path-missing`, `open-failed`, `queue-full`, `not-ready`, `closed`, `timeout`.",
   "degradation_class": "diff-vs-description",
   "evidence_kind": "base-diff",
   "problem": "T17 changed the send_to_project wire contract: a new refusal word `cancelled` (keryx withdrew the request before a view took the text), a JSON-RPC error with code -32000 instead of a result when a view took the text and then closed or never reported, a taken text waited for up to 45 + 120 s instead of 45 s, and a text queued (answer `queued: true`) also when a keryx command or a load holds the session's slot, not only when a turn runs. The docs this delta amended still describe base: spec 6.2 lists the old seven words and 'Desktop waits 45 s ... then answers `timeout`'; PRD R21 (rewritten in T16) lists the same seven words and 'gives up after 45 s with `timeout`'; cli-reference lines 607-612 likewise; the keryx tool's queued note says 'queued behind the running turn ... sent when that turn ends' when it may wait behind /compact. The Rust module doc (assistant_chat.rs) and platform/assistant.ts carry the new contract, so the two halves disagree.",
   "impact": "A reader of the requirements or the CLI reference (or a non-Desktop client implementing the request) gets a contract that omits a refusal word and the error answer; the brief asks for doc/code mismatches after the R21 amendment to be reported.",
   "suggested_fix": "Add `cancelled` and the unknown-outcome JSON-RPC error (and the 45 + 120 s taken wait) to spec 6.2, PRD R21 and cli-reference; say the text is queued while the session's turn slot is held (a turn, a command such as /compact, a load); word the tool note as 'queued until the session's turn slot is free'.",
   "evidence": "head assistant_chat.rs module doc lists `cancelled` and the JSON-RPC error; specification.md:155 and :158, prd.md R21 (line 133), cli-reference.md:607-612 list only base words and the 45 s timeout; assistant-tools.ts sendResult note 'queued behind the running turn'; sendToProject.ts deliverToSession queues when canStartTurn is false. Refute: none of these docs were left untouched on purpose (R21 was edited in this delta).",
   "class_scope": {
    "sites": [
     "docs/requirements/keryx-operator-assistant/specification.md:155",
     "docs/requirements/keryx-operator-assistant/specification.md:158",
     "docs/requirements/keryx-operator-assistant/prd.md:133",
     "docs/docs/cli-reference.md:607",
     "src/acp/assistant-tools.ts (sendResult queued note)",
     "apps/desktop/src-tauri/src/assistant_chat.rs (module doc, already correct)",
     "apps/desktop/src/platform/assistant.ts (SendToProjectAnswer doc, already correct)"
    ],
    "enumeration_method": "keryx ctx rg 'cancelled|queue-full|45 s|whether it was sent' over docs/requirements/keryx-operator-assistant and docs/docs/cli-reference.md, plus every doc comment of the send contract in the slice-01/slice-02 diffs"
   },
   "confidence": "high",
   "reviewer": "review-degradation"
  },
  {
   "id": "F-011",
   "severity": "info",
   "file": "src/acp/assistant-tools.ts",
   "quote": "the client refused the request for ${where}",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "consumer-trace",
   "problem": "The host now answers a text a view took and then lost (CLOSED_TAKEN, reachable within keryx's 60 s wait) with a JSON-RPC error. keryx's error branch renders every error as 'project_session_send failed: the client refused the request for <project> (-32000: closed: ... whether it was sent is unknown)'. 'refused' and 'whether it was sent is unknown' contradict; a model may read 'refused' and send again.",
   "impact": "Possible duplicate send by the agent after a view closed mid-delivery; the message text itself carries the truth.",
   "suggested_fix": "For code -32000 (or any error), say 'the client could not say whether the text reached a session (<message>)' instead of 'refused'.",
   "evidence": "assistant_chat.rs SendAnswer::Unknown line() writes `error: {code: UNKNOWN_OUTCOME_CODE, message}`; assistant-tools.ts sendResult `outcome.kind === \"error\"` branch.",
   "confidence": "medium",
   "reviewer": "review-degradation"
  },
  {
   "id": "F-012",
   "severity": "info",
   "file": "src/assistant/config.ts",
   "quote": "const top = unknownKeys(raw, [\"telegram\", \"deadlineSeconds\", \"breaker\", \"tiers\", \"chat\"], \"config.json\");",
   "degradation_class": "default-change",
   "evidence_kind": "base-diff",
   "problem": "config.json now gains a top-level `chat` block as soon as the operator saves a chat model (Settings or an in-chat pick, rememberAssistantChatModel). The loader refuses unknown top-level keys, so a keryx built before this change that reads the same file refuses the whole config: an older running assistant then reads no Telegram chat (fail closed: posts nothing, no press counts) and an older session's askViaAssistant falls back to the default deadline. Whether that older keryx can be the one reading the file (Desktop bundles its own keryx; a terminal `keryx` on PATH may be older) is outside the code. If true: minor, the assistant's Telegram relay stops after a chat model is saved until both binaries match.",
   "impact": "Version skew between Desktop's bundled keryx and the PATH keryx.",
   "suggested_fix": "Check: with a released keryx (pre-flow-541) run `keryx assistant config show` against a config.json containing {\"chat\":{\"provider\":\"x\",\"model\":\"y\"}} and see whether it is refused.",
   "evidence": "base parseAssistantConfig unknownKeys list had no `chat`; head adds it; rememberAssistantChatModel writes it.",
   "confidence": "low",
   "reviewer": "review-degradation"
  },
  {
   "id": "F-013",
   "severity": "info",
   "file": "src/assistant/process.ts",
   "quote": "reportTelegramState(tick.error === undefined ? (tick.telegram?.state ?? \"not-configured\") : \"not-configured\");",
   "degradation_class": "behaviour-delta",
   "evidence_kind": "consumer-trace",
   "problem": "The comment says 'A poll that failed before Telegram ran', but tick.error is also set when escalatePending or the sweep throws after the loop is running (process.ts:301-303). Such a poll publishes `not-configured`, so assistantRelayAvailable answers false for that poll and a chat approval raised in that window goes to the chat card only. escalatePending catches most failures itself, so the trigger is an inbox read/write error.",
   "impact": "Rare: one poll without relay after an inbox I/O error; base reported configured throughout.",
   "suggested_fix": "Publish the poller's state (or keep the last reported one) when the error came after Telegram ran; reserve `not-configured` for a failure of recoverPending.",
   "evidence": "process.ts:269-306 read; escalation.ts:557-666 catches send and record failures.",
   "confidence": "medium",
   "reviewer": "review-degradation"
  },
  {
   "id": "F-014",
   "severity": "minor",
   "file": "src/commands/acp.ts",
   "quote": "return provider !== null && model !== null ? { provider, model } : undefined;",
   "degradation_class": "diff-vs-description",
   "evidence_kind": "consumer-trace",
   "problem": "Settings refuses a model without a provider but saves a provider with the model left 'Not chosen' (ChatModelSection.save checks only `model !== \"\" && provider === \"\"`; choosing a provider clears the model), and `config set chat.provider x` alone is accepted. readAssistantChatSelection then returns undefined with no warning, so the chat starts on keryx shell's selection while Settings and `config show` display the saved provider. The same half pair given as flags is refused loudly (acp.ts:244-251).",
   "impact": "The operator sees a provider chosen for the chat that is not used, with nothing saying why.",
   "suggested_fix": "Refuse a provider without a model in Settings (as the reverse is), or warn on stderr / in the chat when only one of the two is set.",
   "evidence": "acp.ts readAssistantChatSelection; ChatModelSection.tsx save guard and provider onChange clearing chat.model; acp.ts:244-251 refuses a half flag pair.",
   "confidence": "high",
   "reviewer": "review-degradation"
  },
  {
   "id": "F-015",
   "severity": "major",
   "reviewer": "review-highload",
   "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
   "quote": "    fn ended(&mut self) {\n        self.pending.clear();\n        self.turns.clear();\n    }",
   "problem": "A send_to_project outlives the chat process that asked for it. `ended()` (agent_exited, assistant_acp_stop) clears only `pending` and `turns`; `launched()` clears `in_flight` but leaves `deliveries` alone. The claimed send keeps running in its spawn_blocking wait (45 s untaken, 120 s more once taken), the project view still takes the queued text and submits it to its session, and `finish_send` then discards the answer because the generation moved or no process runs. The fix withdraws a queued text only on keryx's `$/cancel_request`, which a stopped or crashed process never sends. The dev bridge has the same gap: `assistantChatStop` and the exit handler leave `inFlight` and `deliveries` running, and the launch path clears `inFlight` without finishing its deliveries.",
   "evidence": "round-1 F-020 (the text is still submitted after the requester withdrew) still reproduces when the requester is the process itself. Trace: assistant_send_to_project claims under generation g -> send_claimed queues delivery d for project-3 (view still starting its session) -> operator presses Stop/Restart -> assistant_acp_stop calls inner.ended() (pending/turns only) -> deliveries[project-3] still holds d -> useAssistantDeliveries takes d once the session is ready and deliverToSession sends the prompt -> answer_keryx: finish_send(key, g) returns None (launched bumped generation, or session(CHANNEL) is None) -> nothing is reported anywhere. The module doc at assistant_chat.rs says the `$/cancel_request` of \"a stopped turn\" drops an untaken text; a stopped process is the same intent with no cancel line.",
   "impact": "Trigger: Stop or restart of the assistant chat, or keryx exiting, while an approved send still waits for a project view (the view the send just opened is still starting its keryx, or its slot is held; up to 45 s). Outcome: the project's session runs a turn the operator meant to abort by stopping the chat, and neither the old nor the new chat hears about it.",
   "suggested_fix": "Before clearing, withdraw every in-flight send: in `ended()` and at the top of `launched()` call `self.withdraw(key)` for each key of `in_flight` (an untaken delivery is removed and its waiter answered `cancelled`; a taken one is left to its real report, which is then dropped by the generation check). Mirror it in bridge.ts: call `withdrawSend(key)` for every `assistantChat.inFlight` key in `assistantChatStop`, in the proc exit handler, and before `inFlight.clear()` at launch. Add a host test: claim, queue, `ended()`, then `take_delivery` returns None and the waiter reads `cancelled:`.",
   "confidence": "high",
   "class_scope": {
    "sites": [
     "apps/desktop/src-tauri/src/assistant_chat.rs:342 (ended, called from agent_exited and assistant_acp_stop)",
     "apps/desktop/src-tauri/src/assistant_chat.rs:333 (launched, clears in_flight, keeps deliveries)",
     "apps/desktop/dev/bridge.ts:754 (assistantChatStop)",
     "apps/desktop/dev/bridge.ts:719 (proc exit handler)",
     "apps/desktop/dev/bridge.ts:684 (launch clears inFlight without finishing deliveries)"
    ],
    "enumeration_method": "keryx ctx rg 'fn ended|fn launched|function assistantChatStop|assistantChat.proc = null;|inFlight.clear' over assistant_chat.rs and dev/bridge.ts: every place the chat's process ends or is replaced; none touches deliveries"
   },
   "dedupe_key": "assistant-send-outlives-chat-process",
   "merged_from": [
    "review-logic"
   ],
   "merged_problems": [
    "When the assistant chat's keryx exits, is stopped or is restarted, nothing withdraws the deliveries its sends queued. `ended()` (agent_exited, assistant_acp_stop) clears only `pending` and `turns`; `launched()` clears `in_flight` and `settled` but not `deliveries`. A text still waiting for its project view stays in `deliveries`, the view takes it on its next nudge and submits it to the project's session; the answer is then dropped (`answer_keryx` finds no session or a newer generation). The dev bridge mirrors it: its stop and exit handlers and its launch reset `pending`/`turns`/`inFlight` but "
   ]
  },
  {
   "id": "F-016",
   "severity": "minor",
   "reviewer": "review-highload",
   "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
   "quote": "        let front = self.deliveries.get_mut(label)?.front_mut()?;\n        if front.taken {\n            return None;\n        }",
   "problem": "A taken delivery whose report never comes blocks every later delivery for that view for up to 165 s (DELIVERY_TIMEOUT + TAKEN_REPORT_TIMEOUT). `take_delivery` returns None while the front is taken, so each send queued behind it is never taken and times out at 45 s. The report is lost when `assistantDeliveryResult` rejects (useAssistantDeliveries swallows it in its catch) or when the project webview reloads between take and report (same label, so `view_closed` never runs). The bridge's `assistant_take_delivery` gates the same way.",
   "evidence": "useAssistantDeliveries.ts: `await assistantDeliveryResult(delivery.id, report);` inside `try { ... } catch { /* The host could not be reached: it times the delivery out ... */ }`. Before the fix the front could be taken again (the F-018 double delivery); the claim traded that for a head-of-line stall with no bound below 165 s.",
   "impact": "Trigger: one lost report (IPC failure or view reload mid-delivery). Outcome: for about two minutes every other send to that project is refused as `timeout: ... nothing was sent`. The reason is true, so nothing is mis-reported; the cost is a stalled project queue.",
   "suggested_fix": "On the view, retry a failed `assistantDeliveryResult` a few times before giving up. On the host, let a freshly mounted delivery hook declare earlier takes lost, for example an `assistant_take_delivery` carrying a mount nonce that settles a taken front from another nonce as `Unknown` and moves on.",
   "confidence": "medium",
   "dedupe_key": "assistant-taken-delivery-head-of-line"
  },
  {
   "id": "F-017",
   "severity": "minor",
   "reviewer": "review-highload",
   "file": "apps/desktop/src-tauri/src/assistant_chat.rs",
   "quote": "    let id = app.state::<AssistantChat>().inner.lock().unwrap().finish_send(key, generation);\n    let Some(id) = id else { return };\n    let Some(proc) = app.state::<AppState>().session(CHANNEL) else { return };",
   "problem": "The generation is checked under the chat lock, but the process is looked up afterwards. `assistant_acp_start` registers the new process in AppState inside `start_or_attach` and bumps the generation only later, in `inner.launched()` under a fresh chat lock. A send claimed by the old process whose report lands in that gap passes `finish_send` (generation not bumped yet) and `session(CHANNEL)` returns the new process, which receives the old request's answer.",
   "evidence": "assistant_chat.rs:653 `start_or_attach(CHANNEL, start, || bridge::launch_assistant(&app))?` then :654-657 `let mut inner = chat.inner.lock().unwrap(); ... inner.launched();`. Sends wait up to 165 s regardless of the process, so a report can arrive during a restart. The InFlight doc says \"an answer is written only to that process\".",
   "impact": "Trigger: restart of the chat while a send claimed by the old process gets its report. Outcome: the new keryx gets an unsolicited JSON-RPC response (logged by src/acp/server.ts:4316 as an unexpected response); it would settle the wrong request only if its own outstanding request reused that id.",
   "suggested_fix": "Keep the process in the claim: store the `Arc<AcpProcess>` (or a process identity) in `InFlight` at `claim_send` and write the answer to it only if it is still the running one. Or bump the generation in the same critical section that registers the process.",
   "confidence": "medium",
   "dedupe_key": "assistant-answer-keryx-generation-gap"
  },
  {
   "id": "F-018",
   "severity": "minor",
   "reviewer": "review-highload",
   "file": "apps/desktop/src/assistant/settings/ChatModelSection.tsx",
   "quote": "    const order: ChatConfigKey[] = provider === \"\" ? [\"chat.model\", \"chat.provider\"] : [\"chat.provider\", \"chat.model\"];",
   "problem": "The chat's provider and model are one choice but are saved by two separate `keryx assistant config set` processes. `readAssistantChatSelection` (src/commands/acp.ts) reads both when the chat starts a session. If a session starts between the two writes, or the second write fails (5 s config lock timeout, CLI failure, refusal), the chat runs on a pair nobody chose: the new provider with the previous provider's model. The comment \"a model is never saved under a provider that was refused\" covers only the other failure order.",
   "evidence": "The picker clears the model draft when the provider changes (`edit(\"chat.model\", \"\")`), so a provider switch is saved as provider=X, then model=\"\". Between the two, config.json holds X with the old model. The ACP side already writes both keys in one locked edit (`rememberAssistantChatModel`).",
   "impact": "Trigger: the second write fails, or New chat or an attach starts a session during the save. Outcome: the chat session starts on a mismatched provider/model (a provider error or the wrong model) until the operator saves again.",
   "suggested_fix": "Write the pair in one locked edit: a verb that takes both (for example `config set-chat-model <provider> <model>`) backed by `editAssistantConfigFile`, as `rememberAssistantChatModel` does.",
   "confidence": "medium",
   "dedupe_key": "assistant-chat-model-pair-non-atomic"
  },
  {
   "id": "F-019",
   "severity": "info",
   "reviewer": "review-highload",
   "file": "apps/desktop/src/assistant/settings/TelegramSection.tsx",
   "quote": "      const current = await readConfig();",
   "problem": "The Telegram chat-id save re-reads the config and then calls `set-chat` in a separate CLI process. A users list another editor writes between the re-read and `set-chat` is still overwritten. This is the window the brief records as known and deferred for the T18 rights save; the Telegram path is a second site of that class.",
   "evidence": "TelegramSection.tsx:144 re-read, then the `saveChatAndUsers` step writes chat id and users together through `telegram set-chat`.",
   "impact": "No new outcome beyond the deferred rights window; recorded so the deferral names both sites.",
   "suggested_fix": "When the deferred item is taken up, give `telegram set-chat` an expected-current guard (compare-and-set under the config lock), as for rights.",
   "confidence": "high",
   "dedupe_key": "assistant-settings-reread-then-write-window"
  },
  {
   "id": "F-020",
   "severity": "major",
   "reviewer": "review-highload",
   "file": "src/assistant/escalation.ts",
   "quote": "    const endsAt = Date.parse(row.raisedAt) + deps.deadlineMs;",
   "problem": "A row's deadline is still decided from two different reads. The session reads `deadlineSeconds` once, at submit (answer-provider.ts:204), waits that long, and never writes when it gives up (broker.ts awaitResolution: 'Never writes, so a session that gives up leaves the row pending'). escalatePending, however, decides whether to post and records `deadlineMs` from `deps.deadlineMs`, the assistant's live value at posting time (process.ts:285 `deadlineMs: liveDeadlineMs()`). A row submitted under 120 s and posted after a raise to 600 s is posted with endsAt = raisedAt + 600 s and recorded `deadlineMs: 600000`. callbacks' `isExpired` then takes min(600000, live 600000), so a press at 300 s is accepted though the session fell back at 120 s. The record comment '(the session read the same value when it asked)' holds only when config.json did not change between submit and post.",
   "evidence": "round-1 F-015 ('the two sides of one row then judge its deadline from different values') still reproduces for every row submitted before a raise and posted after it. escalation.ts:579 `const endsAt = Date.parse(row.raisedAt) + deps.deadlineMs;` and :643 `...(Number.isSafeInteger(deps.deadlineMs) && deps.deadlineMs > 0 ? { deadlineMs: deps.deadlineMs } : {})`. The new test 'a row posted before a raise keeps the deadline it was posted with' covers only a raise after the post. The window is real: rows stay pending while the assistant is stopped, and a running assistant posts sequentially, with each non-chat row waiting up to DEFAULT_PROPOSE_TIMEOUT_MS (30 s) for the model, plus DEFAULT_POLL_MS (1 s).",
   "impact": "Trigger: `keryx assistant config set deadlineSeconds` (or Settings) raises the deadline while rows wait unposted, e.g. the assistant was stopped, or is triaging earlier rows. Outcome: Telegram posts requests no session still waits for, and a press resolves the row `answered` by the operator and journals an operator decision the session never received: a persisted record that does not match what happened.",
   "suggested_fix": "Stamp the session's own deadline on the request at submit: add `deadlineMs` to AssistantRequest, set by askViaAssistant to the value it passes to awaitResolution and validated by the broker. Then use min(request.deadlineMs, live) for escalatePending's `endsAt`, for the recorded `deadlineMs`, and in callbacks' `isExpired`. A request without the field (written before) keeps today's behaviour.",
   "confidence": "high",
   "class_scope": {
    "sites": [
     "src/assistant/escalation.ts:579 (endsAt from the live deadline: decides whether to post)",
     "src/assistant/escalation.ts:643 (records the live deadline as the row's deadline)",
     "src/assistant/callbacks.ts isExpired (falls back to the live value when record.deadlineMs is absent)",
     "src/assistant/answer-provider.ts:204 (the session's value is known here but never persisted)",
     "src/assistant/process.ts:285 (passes liveDeadlineMs() to escalatePending)"
    ],
    "enumeration_method": "keryx ctx rg 'deadlineMs' over src/assistant/{escalation,callbacks,answer-provider,process,broker}.ts: every reader and writer of a row's deadline; only answer-provider knows the session's value, and nothing stores it"
   },
   "dedupe_key": "assistant-deadline-stamped-at-post-not-submit",
   "merged_from": [
    "review-security-code"
   ],
   "merged_problems": [
    "The escalation record's `deadlineMs`, the upper bound a press is judged by (callbacks.ts isExpired: min(record.deadlineMs, deadline now)), is `deps.deadlineMs` of escalatePending, which process.ts fills with `liveDeadlineMs()` at the tick that posts the row. The session's own deadline is read earlier, at ask time (answer-provider.ts `deps.deadlineMs ?? currentDeadlineMs(deps.dir)`), and is not stored on the request (AssistantRequest has no deadline field). The record's doc comment says 'the session read the same value when it asked'; that holds only if config.json did not change between the as"
   ]
  },
  {
   "id": "F-021",
   "severity": "major",
   "reviewer": "review-highload",
   "file": "src/acp/assistant-project-refresh.ts",
   "quote": "        const answer = await Promise.race([initialized(entry.path).catch(() => false), deadline]);",
   "problem": "The bounded refresh bounds the tool's wait but not the resource behind it. Every call starts a new async `stat` for every registered path, including paths whose stat from an earlier call has not returned. Nothing remembers a check in flight. The file header says the abandoned check 'holds one libuv thread until the mount answers'; in fact it holds one pool thread per call per hung path. keryx runs on Bun (package.json engines bun, build --target bun), whose async fs work runs on a bounded worker pool, as libuv's does under Node. Each `projects_list` call and each `project_session_send` invoke (assistant-tools.ts:195 and :268) adds k stuck workers for k dead paths. After pool-size/k calls the pool is full of stats that never return, and every async fs operation of the assistant's ACP process queues behind them until the mount gives up. Each call also fans out one stat per registered project with no concurrency cap.",
   "evidence": "round-1 F-027 (a hung mount stalls the assistant session) is only moved, not closed: the event-loop stall becomes a worker-pool stall after a few calls. assistant-project-refresh.ts header: 'The abandoned check is left to the OS: it holds one libuv thread until the mount answers.' The refresh runs per call (server.ts:1072 `refreshProjects: (onWarn) => listProjectsBounded(...)`). The tool description tells the model a stale row was 'not checked now', which invites another `projects_list`. The pool size was not measured on this machine (confidence medium).",
   "impact": "Trigger: a registered project on an unresponsive hard-mounted volume (F-027's own premise) and a handful of projects_list/project_session_send calls in the long-lived assistant chat. Outcome: the chat's other file work (tool reads and writes, session persistence through fs.promises) hangs until the mount answers, while this tool keeps answering 'stale' within 2 s.",
   "suggested_fix": "Keep a module-level `Map<string, Promise<boolean>>` of checks in flight. A path whose earlier check has not settled is answered `stale` at once and no new stat is started for it; the entry is deleted when the stat finally settles. Optionally skip a timed-out path for a cooldown. Cap concurrent stats per call (for example 4). Correct the header's 'one libuv thread'.",
   "confidence": "medium",
   "class_scope": {
    "sites": [
     "src/acp/assistant-project-refresh.ts:57 (the per-path stat raced against the deadline)",
     "src/acp/server.ts:1072 (refreshProjects wired per call)",
     "src/acp/assistant-tools.ts:195 (projects_list invoke)",
     "src/acp/assistant-tools.ts:268 (project_session_send invoke)"
    ],
    "enumeration_method": "keryx ctx rg 'refreshProjects|listProjectsBounded' over src/acp (tests excluded): one producer and every caller"
   },
   "dedupe_key": "assistant-project-refresh-leaks-pool-threads"
  },
  {
   "id": "F-022",
   "severity": "minor",
   "reviewer": "review-highload",
   "file": "src/assistant/process.ts",
   "quote": "      reportTelegramState(tick.error === undefined ? (tick.telegram?.state ?? \"not-configured\") : \"not-configured\");",
   "problem": "The relay probe trusts `telegram-state.json`, but runAssistant writes it only once per tick, after escalatePending and the sweep. escalatePending goes through the pending rows one at a time and gives each non-chat row a model call of up to 30 s, so a tick can last minutes. A poller that ends on a 409 conflict during that time is still published as `active` until the tick ends.",
   "evidence": "process.ts:281-300: `poller.status()` is read after `await escalatePending(...)` and `await ...sweep()`; :306 publishes then. assistantRelayAvailable (process.ts) returns true for `state === \"active\"` with a live pid.",
   "impact": "Trigger: a second consumer of the bot token causes a 409 while the assistant triages several rows. Outcome: for the rest of that tick the chat's relay leg still posts approvals to Telegram whose presses this process no longer receives. The chat card still answers, so the cost is dead Telegram buttons for that window.",
   "suggested_fix": "Publish the state when the poller's status changes (an onStatus hook from UpdatePoller), or at least before escalatePending as well as after it. Alternatively, have the probe reject a state file older than a few poll intervals and refresh its mtime each tick.",
   "confidence": "medium",
   "dedupe_key": "assistant-relay-state-published-per-tick"
  },
  {
   "id": "F-023",
   "severity": "info",
   "reviewer": "review-highload",
   "file": "src/assistant/process.ts",
   "quote": "                  state: poller.state === \"conflict\" ? \"conflict\" : \"active\",",
   "problem": "Once the poller ends on a conflict, `telegram` stays defined, so `connectTelegram` is never tried again: the relay is off until the assistant restarts. The probe correctly says unavailable, so F-016's disagreement does not return. But the new docs say the chat card alone decides 'while ... Telegram reports a conflict', which reads as temporary.",
   "evidence": "process.ts:259 `if (telegram === undefined) { ... connectTelegram(); }`; nothing resets `telegram` after `poller.state === \"conflict\"`. docs/docs/cli-reference.md and specification 6.3 use 'while'.",
   "impact": "No wrong outcome shown; a recovery the docs suggest does not happen.",
   "suggested_fix": "Either stop the dead poller and set `telegram = undefined` on conflict so the next poll reconnects (with a backoff), or say in the docs that a conflict needs a restart.",
   "confidence": "high",
   "dedupe_key": "assistant-telegram-conflict-no-reconnect"
  },
  {
   "id": "F-024",
   "severity": "info",
   "reviewer": "review-highload",
   "file": "src/commands/acp.ts",
   "quote": "  const saved = editAssistantConfigFile((doc) => {",
   "problem": "A model switch in the assistant chat now writes config.json from the long-running ACP server. `editAssistantConfigFile` takes `withFileLock`, which waits synchronously (Bun.sleepSync, 15 ms steps) for up to CONFIG_LOCK_TIMEOUT_MS = 5 s. server.ts:1983 calls `options.rememberModel?.(choice)` synchronously, so that wait runs on the ACP event loop. Normal contention (a CLI `config set` holding the lock for milliseconds) costs nothing. A lock left by a writer that crashed less than LOCK_STALE_MS (10 s) ago blocks every frame of the chat for 5 s and then fails the save. The config-write.ts header ('Only operator commands write here ...') no longer lists every writer.",
   "evidence": "src/assistant/config-write.ts:18 `const CONFIG_LOCK_TIMEOUT_MS = 5_000;` and :76 `withFileLock(..., { timeoutMs: CONFIG_LOCK_TIMEOUT_MS })`; src/lib/file-lock.ts:23 `LOCK_STALE_MS = 10_000`, :34 `sleepSync`; src/acp/server.ts:1983.",
   "impact": "Rare: needs a crashed config writer within 10 s of a model switch. No outcome beyond a 5 s stall and a failed save was shown.",
   "suggested_fix": "Pass a short lock timeout (for example 250 ms) from `rememberAssistantChatModel`, and report a contended save as not saved instead of waiting. Update the config-write.ts header to name the ACP assistant chat as a writer.",
   "confidence": "high",
   "dedupe_key": "assistant-chat-model-save-sync-lock-on-acp-loop"
  },
  {
   "id": "F-025",
   "severity": "info",
   "reviewer": "review-layout",
   "file": "apps/desktop/src/assistant/AssistantView.tsx",
   "quote": "          <Icon name=\"plus\" size={13} /> New chat",
   "problem": "Unverified. The New chat button is a direct child of `.settings-head`, which is `display: flex; justify-content: space-between`. The project window renders two children (the title and New chat), so the button sits at the right edge. The welcome-screen Assistant renders three (the title, New chat and the `actions` Back button). With three children, space-between places New chat in the middle of the bar, away from both the title and Back. Its x-position then depends on the window width. By arithmetic only (not measured): at 720px the two free gaps are each about (720 \u2212 32 padding \u2212 title \u2212 New chat \u2212 Back) / 2.",
   "impact": "If confirmed, the welcome screen shows a lone button floating mid-header, and the project window shows it at the far right. The same control would sit in a different place on the two surfaces of the one chat. There is no clipping or overflow claim.",
   "suggested_fix": "Group the header's actions so they line up the same way on both surfaces. One way: wrap New chat and `{actions}` in one container, e.g. `<div className=\"settings-head-actions\">` with `display: flex; gap: var(--sp-2)`, so `.settings-head` always has two children.",
   "evidence": "styles.css `.settings-head { display: flex; align-items: center; justify-content: space-between; gap: var(--sp-3); ... }`. AssistantView.tsx renders `<h1>`, the New chat `<Button>` and `{actions}` as siblings. App.tsx (welcome) `<AssistantView actions={<Button size=\"sm\" onClick={() => setWelcomeAssistant(false)}>Back</Button>} />`; App.tsx (project) `<AssistantView visible={view === \"assistant\"} />` with no actions. Probe tried: a scratch HTML page at /private/tmp/claude-502/s/906515792823/scratchpad/layout-probe/probe.html, linking tokens.css, themes.css, styles.css, components.css and assistant.css, with hosts at 720 and 1180px. The Browser pane opened it over file:// but refused javascript_exec and screenshots on a local file. Settle it by rendering the welcome Assistant at 720 and 1180px and reading `getBoundingClientRect()` of the title, New chat and Back.",
   "confidence": "medium"
  },
  {
   "id": "F-026",
   "severity": "info",
   "reviewer": "review-layout",
   "file": "apps/desktop/src/assistant/settings/ChatModelSection.tsx",
   "quote": "className=\"select-compact\" value={draft[\"chat.model\"]}",
   "problem": "Unverified. In picking mode, the Chat provider and Chat model selects use `.select-compact`, which caps the control at `max-width: 180px` with `padding: 0 24px 0 8px` (components.css). That leaves about 146px for the selected text at `--fs-md` (13px). The model option text is keryx's model config option name (`label: option.name`, from App.tsx reviewModels). A saved model that is not in the list is shown by its raw id. A long name or id is cut when the select is closed, so two models that differ only in their suffix look the same. This is the shape round-1 F-123 reported for the Rights editor selects, now on a new surface.",
   "impact": "If confirmed, the operator cannot read which model is saved without opening the select. The Saved: hint shows the full value only while the field is changed.",
   "suggested_fix": "Drop `select-compact` for these two selects, so `.field select { width: 100% }` gives them the section's width. Or give the field a wider cap, and set the full value as the select's `title`.",
   "evidence": "components.css `.select-compact { height: 28px; padding: 0 24px 0 8px; ... font-size: var(--fs-md); max-width: 180px; }`, and `.field select { width: 100% }` does not lift max-width. ChatModelSection.tsx uses both selects with className=\"select-compact\". App.tsx `reviewModels`: `[{ provider, model, label: option.name }]`. Not measured, for the probe limitation named in LY-001. Settle it by rendering Settings -> Assistant in a project window at the 720px window floor with the longest model name keryx lists, and reading the select's clientWidth and scrollWidth.",
   "confidence": "medium"
  },
  {
   "id": "F-027",
   "severity": "major",
   "file": "apps/desktop/src/assistant/useAssistantChat.ts",
   "quote": "if (startingChat.current || !client || !l.initialized || l.turn || (previous && winRef.current.convs[previous]?.busy)) return false;",
   "problem": "New chat checks for a running turn only before it awaits `session/new`. Neither `sendPrompt` nor `submit` (nor the queue arbiter effect) checks `startingChat`, and the composer is not disabled while `newChatBusy`. A message sent during the round trip starts a turn on the previous session (`l.sessionId` still names it); when `session/new` answers, newChat removes that conversation (`dialogs.dropSession(previous)`, `removed`) and switches `l.sessionId` to the new session while the turn keeps running in keryx.",
   "impact": "Operator clicks New chat and presses Enter before keryx answers session/new: the message disappears from the view, its turn runs in an abandoned session whose streamed updates have no conversation to land in, and any approval it raises is answered `cancelled` because `admit` now compares against the new session id. `l.turn` stays true until that hidden turn ends, so the new chat cannot send meanwhile either.",
   "suggested_fix": "Refuse (or queue on the new session) in `sendPrompt`/`submit` while `startingChat.current` is true, and/or disable the composer while `newChatBusy`; after the `session/new` await, re-check `l.turn` and, if a turn started meanwhile, keep the previous session instead of removing it.",
   "evidence": "useAssistantChat.ts newChat (head lines ~380-406): guard before `await client.request(\"session/new\", ...)`, no re-check after; sendPrompt (409-443) guards only `l.turn` and `convs[sessionId]?.busy`; AssistantView passes `canStartNewChat` only to the New chat button; AssistantChat.tsx wires `onSend={(text) => chat.submit(text)}` with no busy gate.",
   "confidence": "medium",
   "reviewer": "review-logic",
   "class_scope": {
    "sites": [
     "apps/desktop/src/assistant/useAssistantChat.ts:457 (submit -> sendPrompt)",
     "apps/desktop/src/assistant/useAssistantChat.ts:481 (queue arbiter effect -> sendPrompt)"
    ],
    "enumeration_method": "grep `sendPrompt(` in useAssistantChat.ts: the two callers that can start a turn on `l.sessionId`; neither reads `startingChat`/`newChatBusy`."
   }
  },
  {
   "id": "F-028",
   "severity": "major",
   "file": "src/acp/assistant-tools.ts",
   "quote": "note: `queued behind the running turn in ${where}; it is sent when that turn ends, and is lost if the session closes first`,",
   "problem": "A `queued: true` answer is now reported as `sent: false, queued: true`, but the note and the tool description tell the model the text 'is sent when that turn ends'. Desktop answers `queued` whenever it could put the text in the session's composer queue (`deliverToSession` -> `queuePrompt`, which only checks `held`), including when that queue is paused. A paused queue is not drained when the turn ends: `pendingQueueSend` returns null while `conv.queuePaused` (reducer.ts:712), and `queueAdd` keeps the pause while the queue is non-empty (reducer.ts:1022). The text waits until the operator resumes the queue by hand. It is also queued when no turn runs at all (a /compact in flight, a caller hold), where 'behind the running turn' is wrong.",
   "impact": "Project session with a paused queue (the operator pressed Stop with a message queued, then started another turn): the assistant sends to it, Desktop answers queued, keryx tells the model, and the model tells the operator, that the text goes out when the turn ends. It does not; it sits paused with no further report. Round-1 F-004 named this paused-queue case; the fix changed only the `sent` flag.",
   "suggested_fix": "Have Desktop say why it queued: add `paused: true` to the answer when the target conversation's queue is paused (or refuse with `not-ready: the project's queue is paused; nothing was sent`, or unpause it explicitly), and word keryx's note from that: 'waits in the session's queue; sent when the session is free' / 'waits in a paused queue until the operator resumes it'. Update the tool description and PRD R21 to match.",
   "evidence": "Round-1 F-004 still reproduces for a paused queue: F-004's text says the queued text 'stays put while the project's queue is paused (reducer `queueAdd` does not unpause, `pendingQueueSend` returns null while `queuePaused`)'. Head: sendToProject.ts deliverToSession queues whenever `canStartTurn` is false; useAcpSession.ts:1593 queuePrompt checks only text/held/conv; reducer.ts:712 and :1022 as quoted above; assistant-tools.ts note and description ('waits in its queue until the running turn ends').",
   "confidence": "medium",
   "reviewer": "review-logic",
   "class_scope": {
    "sites": [
     "src/acp/assistant-tools.ts:sendResult (queued note)",
     "src/acp/assistant-tools.ts:projectSessionSendTool description ('waits in its queue until the running turn ends')",
     "apps/desktop/src/assistant/sendToProject.ts:deliverToSession (queue branch, no pause check)",
     "apps/desktop/src/session/useAcpSession.ts:1593 (queuePrompt)",
     "docs/requirements/keryx-operator-assistant/prd.md:R21 ('waits in its queue (`sent: false, queued: true`)')"
    ],
    "enumeration_method": "The one producer of a `queued` answer (deliverToSession -> surface.queuePrompt -> useAcpSession queuePrompt) and every text that says when a queued text goes out: grep 'queued' in src/acp/assistant-tools.ts and the requirements package; reducer queuePaused reads (grep `queuePaused` in reducer.ts) for the drain condition."
   }
  },
  {
   "id": "F-029",
   "severity": "minor",
   "file": "src/assistant/escalation.ts",
   "quote": "...(Number.isSafeInteger(deps.deadlineMs) && deps.deadlineMs > 0 ? { deadlineMs: deps.deadlineMs } : {}),",
   "problem": "The record's `deadlineMs` is documented as 'the session deadline when the message was posted (the session read the same value when it asked)', and isExpired uses it as the upper bound. It is the daemon's live read at post time (`deadlineMs: liveDeadlineMs()` per tick), not the session's read at ask time; the request itself carries no deadline. A `config set deadlineSeconds` raise between a session's ask and the next poll records the raised value, so a press after that session stopped waiting can still be recorded as an answer.",
   "impact": "Narrow window (one poll between submit and post), so the cost is mostly the false invariant the comment states; the outcome when hit is the original F-015 outcome (an answer recorded for a session that already fell back).",
   "suggested_fix": "Write the session's deadline into the request at submitRequest (e.g. `deadlineAt` or `deadlineMs` on AssistantRequest) and judge expiry by it; or correct the record comment to say it is the daemon's read at post time.",
   "evidence": "process.ts run loop passes `deadlineMs: liveDeadlineMs()` to escalatePending on every tick; answer-provider.ts reads `currentDeadlineMs(deps.dir)` at ask time; types.ts/broker.ts carry no per-request deadline (keryx ctx rg 'deadline' over types.ts/broker.ts).",
   "confidence": "medium",
   "reviewer": "review-logic"
  },
  {
   "id": "F-030",
   "severity": "minor",
   "file": "src/assistant/callbacks.ts",
   "quote": "// The count stays in memory through the backoff; a restart may then try once more than the cap.",
   "problem": "The attempt count is not kept in memory: each sweep recomputes it from the record on disk (`(record.closeAttempts ?? 0) + 1`). When `writeEscalation` keeps failing, the count never advances, `attempts < MAX_CLOSE_ATTEMPTS` stays true, and the edit is retried every 5 s for as long as the process runs, which is the unbounded retry F-001/F-002 removed.",
   "impact": "Only under a persistent record-write failure; the comment misleads the next editor about the bound.",
   "suggested_fix": "Keep a per-id in-memory attempt count beside `retryAt` and use `max(memory, record.closeAttempts)`; or correct the comment.",
   "evidence": "callbacks.ts closeSettledInChat at head: `const record = readEscalation(id, deps.dir)` each pass, `attempts = (record.closeAttempts ?? 0) + 1`, catch block only emits `record-failed`.",
   "confidence": "high",
   "reviewer": "review-logic"
  },
  {
   "id": "F-031",
   "severity": "minor",
   "file": "docs/requirements/keryx-operator-assistant/prd.md",
   "quote": "The refusal words are `invalid`, `path-missing`, `open-failed`, `queue-full`, `not-ready`, `closed` and `timeout`.",
   "problem": "R21 (amended in this round) still lists the refusal words without `cancelled`, which Desktop now answers when keryx withdraws a send, and still says Desktop 'gives up after 45 s with `timeout`'. A text the project view took is now waited for 120 s more and answered with a JSON-RPC error saying the outcome is unknown, not a `timeout` refusal.",
   "impact": "Requirements and code disagree on the answer contract of `_keryx/assistant/send_to_project`; the next change written against R21 misses two outcomes.",
   "suggested_fix": "Add `cancelled` to the word list and describe the taken-but-unreported path (an error whose message says whether it was sent is unknown) next to the 45 s timeout.",
   "evidence": "assistant_chat.rs module doc and platform/assistant.ts SendToProjectAnswer list `cancelled`; assistant_chat.rs TAKEN_REPORT_TIMEOUT (120 s) and SendAnswer::Unknown.",
   "confidence": "high",
   "reviewer": "review-logic"
  },
  {
   "id": "F-032",
   "severity": "minor",
   "file": "src/commands/acp.ts",
   "quote": "return provider !== null && model !== null ? { provider, model } : undefined;",
   "problem": "The chat uses its own selection only when both keys are set; a provider saved alone is ignored without a word, and Settings allows saving exactly that (choosing a provider clears the model to 'Not chosen', and Save is enabled). The Settings hint then says 'Not chosen: the chat starts on keryx's default model', while the code falls back to keryx shell's saved selection.",
   "impact": "An operator who saves only a provider sees it stored and shown as saved, and the chat keeps running on the shell's model; the hint names a different fallback than the one used.",
   "suggested_fix": "Refuse saving a provider without a model in ChatModelSection (as it already refuses a model without a provider), or warn in the hint that both are needed; word the fallback as 'keryx shell's current model'.",
   "evidence": "ChatModelSection.tsx save() refuses only `model !== \"\" && provider === \"\"`; provider select onChange calls `edit(\"chat.model\", \"\")`; acp.ts help text and PRD R20 say 'when both are set ... the shell's current selection otherwise'.",
   "confidence": "high",
   "reviewer": "review-logic"
  },
  {
   "id": "F-033",
   "reviewer": "review-performance",
   "severity": "minor",
   "file": "apps/desktop/dev/bridge.ts",
   "line": 608,
   "quote": "if ((JSON.parse(line) as Json).method !== SEND_TO_PROJECT) pending++;",
   "problem": "assistantAttentionNow() re-parses every kept pending line with JSON.parse, and announceAttention() calls it after every agent stdout line (pump callback) and every client send. The change gate (`now.pending === attention.pending`) runs only after the full recompute. The Rust host avoids this: PendingRequest stores `method` once at insert and operator_requests() only filters.",
   "impact": "Per streamed session/update line (tens to hundreds per second while a turn streams) the bridge does pending-count JSON.parses. The pending map is unbounded in the bridge (the Rust side caps it at 256) and holds approval cards and send lines, normally 0 to a few, so the cost is small. It sits in the browser dev bridge only (apps/desktop/dev), not the shipped Tauri host.",
   "suggested_fix": "Store the method (or an operator/non-operator flag) next to the line when trackAgentLine sets it, or keep a running operator-pending counter updated in trackAgentLine, and drop the per-line parse. Optionally cap `pending` like the Rust side.",
   "evidence": "apps/desktop/dev/bridge.ts: announceAttention() is called in the stdout pump after trackAgentLine for each line; assistantAttentionNow() iterates assistantChat.pending.values() and parses each. Compare src-tauri assistant_chat.rs PendingRequest.method / operator_requests().",
   "confidence": "medium"
  },
  {
   "id": "F-034",
   "reviewer": "review-performance",
   "severity": "minor",
   "file": "src/assistant/callbacks.ts",
   "line": 462,
   "quote": "const record = readEscalation(request.id, deps.dir);",
   "problem": "In sweep, `readEscalation` (a sync file read and JSON parse) was moved ahead of the expiry test, because isExpired now needs the record's recorded deadline. Before, `if (!isExpired(request)) continue;` skipped every unexpired row without touching its escalation file. Now every pending row costs a file read on every sweep, whether or not it can be expired.",
   "impact": "The poll loop runs every DEFAULT_POLL_MS = 1 s and sweeps all `listPending` rows; listPending already reads each request file, so this roughly doubles the per-poll file reads for pending rows. Pending rows are normally a handful, so the cost is small and does not scale beyond that.",
   "suggested_fix": "Keep a cheap pre-filter: skip when raisedAt + max(live deadline, any plausible recorded deadline) is still in the future. A lower bound is enough, because the effective deadline is min(record, live) and so never exceeds the live one. Test `Date.parse(request.raisedAt) + deadlineNow > now()` first and continue, then read the record only for rows past the live deadline. The recorded deadline can only shorten the window, so also skip the read when the row is under the shortest deadline the config allows.",
   "evidence": "src/assistant/callbacks.ts sweep loop at head: `const record = readEscalation(...)` precedes `if (!isExpired(request, record, deadlineNow)) continue;`. process.ts DEFAULT_POLL_MS = 1_000.",
   "confidence": "medium"
  },
  {
   "id": "F-035",
   "reviewer": "review-performance",
   "severity": "minor",
   "file": "src/acp/assistant-project-refresh.ts",
   "line": 60,
   "quote": "const answer = await Promise.race([initialized(entry.path).catch(() => false), deadline]);",
   "problem": "round-1 F-027 is half-closed. The event loop no longer blocks, but a check that loses the race is abandoned, not cancelled, and nothing remembers that the path did not answer. Every later projects_list call, and every project_session_send invoke, issues a fresh stat for each unreachable path. Each one parks a worker thread in the fs pool until the mount answers.",
   "impact": "With a hard-mounted volume that stopped answering, each tool call adds one parked worker per unreachable path. Under Node's default 4-thread libuv pool, four such calls would starve every other async fs call, DNS lookup and crypto job in the ACP process until the mount returns, a stall of the whole connection again, and now accumulating. Bun's work pool is larger, so the exposure depends on the runtime. The trigger is environmental (a dead network mount), the same reason round 1 rated it minor.",
   "suggested_fix": "Keep a module-level map path -> in-flight check promise: while a check for a path is still pending, reuse it (race the same promise against the new deadline) instead of starting another stat, and report the row stale at once. This bounds parked workers to one per unreachable path.",
   "evidence": "assistant-project-refresh.ts: `listProjectsBounded` builds a new `initialized(entry.path)` call per entry per invocation; the file header says 'The abandoned check is left to the OS: it holds one libuv thread until the mount answers.' invoke in assistant-tools.ts calls refreshProjects on every send and on every projects_list. Round-1 F-027 (review-highload).",
   "confidence": "medium"
  },
  {
   "id": "F-036",
   "reviewer": "review-performance",
   "severity": "info",
   "file": "src/assistant/process.ts",
   "line": 261,
   "quote": "connectTelegram();",
   "problem": "While `telegram` is undefined (Telegram not set up, token missing, or lock held elsewhere), every poll calls connectTelegram: loadAssistantBot (config.json plus token file, sync), a bot client build, and for lock-held a lock attempt. The same state was previously settled once at start.",
   "impact": "One to a few small sync file reads per second for as long as the assistant idles unconfigured. It is the price of picking up a late token or chat without a restart (round-1 F-016) and each read is microseconds, so this is a note, not a defect.",
   "suggested_fix": "None needed. If it ever matters, retry on a slower cadence (every N ticks) or stat the config and token mtimes before re-reading.",
   "evidence": "process.ts loop: `if (telegram === undefined) { connectTelegram(); }` at the top of each iteration; DEFAULT_POLL_MS = 1_000.",
   "confidence": "medium"
  },
  {
   "id": "F-037",
   "severity": "major",
   "reviewer": "review-regression",
   "file": "src/commands/acp.ts",
   "quote": "    providerArg: chat?.provider ?? parsed.provider,",
   "problem": "The assistant chat's own model selection (`chat.provider`/`chat.model`, review r1 F-064) drops the endpoint of the chosen model, so the next assistant chat start builds the provider against its default endpoint. `rememberModelFor(\"assistant\")` saves through `rememberAssistantChatModel`, which writes only `choice.providerId` and `choice.modelId` (acp.ts:137). `AcpModelChoice.baseUrl` (src/acp/models.ts:28) is discarded, although the choice list fills it from auth.json `baseUrls` (pinned by acp.test.ts 'a saved per-provider endpoint (auth.json baseUrls) is what a switch is built against'). On the next start, `resolveAcpProvider` passes the chat pair as `providerArg`/`modelArg` (acp.ts:266-269). `resolveTuiStartup`'s flag branch (src/commands/shell.ts:3628-3636) then sets `initial` with only the `--base-url` flag and never reads `savedCfg.baseUrl` or `baseUrls[provider]`. `make(initial.provider, initial.model, initial.baseUrl)` (acp.ts:296) goes to `realMakeProvider`/`makeProvider`, which use only `opts.baseUrl` (shell.ts:1448-1452). The provider therefore gets its built-in endpoint. Before the delta, the assistant profile saved through `rememberAcpModel`, which keeps `choice.baseUrl` (acp.ts:497-504). The start then took the saved-selection branch, which applies `savedCfg.baseUrl` (shell.ts:3644).",
   "impact": "This affects an operator whose provider needs a saved endpoint: Ollama on another host, a gateway or internal endpoint saved in auth.json `baseUrls`, or an OpenAI-compatible endpoint. After that operator picks a model in the assistant chat, or saves Chat provider/Chat model in Settings \u2192 Assistant (ChatModelSection writes the same keys, also without an endpoint), the next start of the chat runs against the provider's default endpoint. The start can come from a Desktop relaunch, a chat restart or the process exiting. Turns then fail with a connection error, or reach the provider's public endpoint instead of the operator's gateway. Before the delta, the restarted chat ran on the saved endpoint. This is reached by the ordinary model picker in the chat. The flag branch also ignores the saved endpoint when `chat.provider` equals keryx shell's saved provider.",
   "suggested_fix": "Keep the endpoint with the chat's selection. Either save `choice.baseUrl` beside the pair (for example `chat.baseUrl`, validated by `parseAssistantConfig` and cleared when a choice has none, as `rememberAcpModel` does), or resolve it at start for `chat.provider` by the shell's own rule: `baseUrls[provider]`, else `savedCfg.baseUrl` when `savedCfg.provider === provider` (the rule src/commands/review-desk-provider.ts:17 already applies). Then pass it to `resolveTuiStartup` as `baseUrl`, without letting a `--base-url` flag lose precedence. Add a case to the F-064 block of src/commands/acp.test.ts: auth.json with `baseUrls: { deepseek: <url> }`, a remembered chat choice carrying that `baseUrl`, and a restart through `resolveAcpProvider`. The test must assert that `makeProvider` receives the URL.",
   "evidence": "Traced at head 77c422b46 by reading, not run. Write: acp.ts:132-139 `rememberAssistantChatModel` \u2192 `editAssistantConfigFile(... chat: { ...previous, provider: choice.providerId, model: choice.modelId })`, with no baseUrl. Read: acp.ts:561 `readAssistantChatSelection` \u2192 acp.ts:266-274 `resolveTuiStartup({ providerArg: chat?.provider ?? parsed.provider, modelArg: chat?.model ?? parsed.model, baseUrl: parsed.baseUrl, ... })` \u2192 shell.ts:3628 `if (providerArg !== undefined && modelArg !== undefined) return { initial: baseUrl === undefined ? { provider, model } : {..., baseUrl} }` (flag only) versus shell.ts:3644 `const savedBase = savedCfg.baseUrl ?? baseUrl` (saved branch, the base behaviour). Build: acp.ts:296 \u2192 shell.ts:1448-1452 `makeProvider(name, model, { fetch, ...(baseUrl !== undefined ? { baseUrl } : {}), ...oauth })`; src/harness/provider/make-provider.ts:90 reads only `opts`. Base save path: acp.ts:497-504 `rememberAcpModel` writes `...(choice.baseUrl !== undefined ? { baseUrl: choice.baseUrl } : {})`. Round-1 F-064 (src/commands/acp.ts:561, the assistant profile inherited `rememberAcpModel`) is closed for the shell's selection and half-closed for the chat's own: the endpoint of the chat's choice is lost (round-1 F-064 still reproduces as a wrong restart model binding when the choice carries a baseUrl). The new tests in acp.test.ts (F-064 block) use providers with no saved endpoint, so they cannot see this.",
   "confidence": "high",
   "blocking_merge": false,
   "class_scope": {
    "sites": [
     "src/commands/acp.ts:268",
     "src/commands/acp.ts:137"
    ],
    "enumeration_method": "`keryx ctx rg` for `rememberModel|providerArg|assistantChat|readAssistantChatSelection` over src/commands/acp.ts and src/acp/server.ts. `rememberModel` has one producer for the assistant profile (`rememberModelFor`, acp.ts:609 \u2192 acp.ts:137) and one consumer (server.ts:1983). The chat selection has one reader (`readAssistantChatSelection`, acp.ts:561), and it reaches the start resolver at one place (acp.ts:266-269). `resolveTuiStartup` (src/commands/shell.ts:3614) is the only start resolver, and its flag branch is the one that ignores saved endpoints. The Settings writer (apps/desktop/src/assistant/settings/ChatModelSection.tsx) has no endpoint to save. It reaches the same start site, so it is covered by acp.ts:268 and is not a separate breaking caller."
   }
  },
  {
   "id": "F-038",
   "line": 609,
   "quote": "rememberModel: rememberModelFor(profile),",
   "severity": "minor",
   "evidence": "Round-1 F-064 is closed in the helpers: the new tests in src/commands/acp.test.ts call `rememberModelFor(...)` and `resolveAcpProvider({}, { assistantChat })` directly with injected deps. The two production call sites that connect them to the server are not driven by any test: acp.ts:609 (`rememberModel: rememberModelFor(profile)`) and acp.ts:561 (`assistantChat: readAssistantChatSelection(...)` for `profile === \"assistant\"`). Replacing line 609 with `rememberAcpModel` (the pre-fix behaviour) or dropping the line-561 spread leaves all new tests green, since none builds the serve options. Searched src/commands/acp.test.ts and src/acp/server.test.ts for rememberModel / assistantChat: only the direct helper calls match.",
   "impact": "The next edit to the serve wiring can send the assistant chat's model choice back into keryx shell's auth.json, the exact defect F-064 reported, with the suite green.",
   "suggested_fix": "Add one test that builds the assistant-profile server options with a stub, performs a model switch, and asserts `chat.model` is written and auth.json is untouched; and that a session started with `chat.*` set uses it.",
   "confidence": "medium",
   "reviewer": "review-testing-practices",
   "file": "src/commands/acp.ts",
   "problem": "The next edit to the serve wiring can send the assistant chat's model choice back into keryx shell's auth.json, the exact defect F-064 reported, with the suite green."
  },
  {
   "id": "F-039",
   "line": 400,
   "quote": "return runtime !== undefined && runtime.pid === pid && runtime.state === \"active\";",
   "severity": "minor",
   "evidence": "The F-016 tests pin `state` (not-configured, active, lock-held all asserted) and the missing runtime file. No fixture builds a runtime file whose pid differs from the pid file: the daemon tests start `runAssistant` with pid 4242 and write both consistently, and the static test writes no runtime file at all. Deleting `runtime.pid === pid` leaves chat-relay.test.ts green.",
   "impact": "A telegram-state.json left `active` by a daemon that died, read next to a newer daemon's pid file, would make the relay claim availability and swallow a request into a row nobody posts; the next edit to this gate is unprotected.",
   "suggested_fix": "Add a case writing a runtime file `{ pid: 1, state: \"active\" }` next to a pid file for another live pid and asserting `assistantRelayAvailable` is false.",
   "confidence": "medium",
   "reviewer": "review-testing-practices",
   "file": "src/assistant/process.ts",
   "problem": "A telegram-state.json left `active` by a daemon that died, read next to a newer daemon's pid file, would make the relay claim availability and swallow a request into a row nobody posts; the next edit to this gate is unprotected."
  },
  {
   "id": "F-040",
   "line": 32,
   "quote": "if (alive && !heard && now) setAttention(now);",
   "severity": "minor",
   "evidence": "Round-1 F-005 (rail attention) is pinned only for the pure `railAttention` mapping and for AppShell given an `assistantAttention` prop (ProjectNavigation.dom.test.tsx). Nothing renders `useAssistantAttention` or App. The hook's initial read, the `heard` newer-wins race and the unlisten cleanup, and App.tsx:278/983 passing the hook's value into AppShell, are unpinned. Replacing App's value with a constant `\"idle\"`, or dropping `!heard`, leaves every test green. Only the platform fixture asserts that `assistantAttention()` is callable.",
   "impact": "The rail can silently stop showing an approval that waits while the chat view is hidden, which is the F-005 outcome, with no failing test.",
   "suggested_fix": "A small DOM test for the hook with the platform mocked: an initial `{pending:1}` read shows `action`; an event heard before the read resolves wins over the stale read; unmount unlistens.",
   "confidence": "medium",
   "reviewer": "review-testing-practices",
   "file": "apps/desktop/src/assistant/useAssistantAttention.ts",
   "problem": "The rail can silently stop showing an approval that waits while the chat view is hidden, which is the F-005 outcome, with no failing test."
  },
  {
   "id": "F-041",
   "line": 131,
   "quote": "pendingRequests: [...this.pending].filter(([id]) => !this.inFlight.has(id)).map(([, line]) => line)",
   "severity": "minor",
   "evidence": "The F-006..F-009 test asserts one forward and one answer, but the rules that make that true (a request in flight is not handed to the taking view, a request id runs once, the host settles and deletes the pending entry) are implemented inside the test's own FakeAssistant (`inFlight`, `settled`, the filter above, `this.pending.delete(key)`). The real counterpart is the Rust `claim_send`, covered by cargo tests outside this slice. The DOM test therefore pins only the client's half (passes the request id, writes no answer, forwards what it is handed). Its closing negative check waits a fixed 20 ms (line 398), where tdd-workflow asks for a wait on a state.",
   "impact": "If the real host drifts from the fake, this test still passes; the double-delivery guard rests on the Rust tests alone. Not a defect in the fix.",
   "suggested_fix": "State in the test comment that the host rule is pinned by the cargo test (and name it), and replace the 20 ms sleep with a wait on a state (for example that b's mount finished replaying).",
   "confidence": "low",
   "reviewer": "review-testing-practices",
   "file": "apps/desktop/src/assistant/AssistantChat.dom.test.tsx",
   "problem": "If the real host drifts from the fake, this test still passes; the double-delivery guard rests on the Rust tests alone. Not a defect in the fix."
  },
  {
   "id": "F-042",
   "line": 379,
   "quote": "expect(cli.count(\"configShow\")).toBe(4);",
   "severity": "info",
   "evidence": "The count pins how many times the editor re-reads the config (load, two re-reads before chat id writes, one read back). It is the F-011 mechanism, but a harmless extra or dropped re-read breaks it, while the F-011 behaviour is already pinned by the two dedicated tests. Also: round-1 F-018, F-019 and F-020 have no regression test in slice-02; they depend on the Rust host tests, which this slice does not contain.",
   "impact": "Maintenance cost only.",
   "suggested_fix": "Assert the observable (the saved value, the verb sequence) rather than the read count, or keep the count with a comment tying it to F-011.",
   "confidence": "medium",
   "reviewer": "review-testing-practices",
   "file": "apps/desktop/src/assistant/settings/AssistantSettings.dom.test.tsx",
   "problem": "Maintenance cost only."
  },
  {
   "id": "F-043",
   "severity": "minor",
   "reviewer": "review-ui-ux",
   "file": "apps/desktop/src/assistant/settings/TelegramSection.tsx",
   "quote": "        setDraft(now);\n        setBaseline(now);",
   "problem": "A save refused because the settings changed elsewhere throws away the operator's unsaved edits. TelegramSection replaces the whole draft with the fresh values (`setDraft(now)`), so a typed chat id and user list are gone; RightsEditor's refusal calls `read()`, which does `setDraft(loaded)`, so every level the operator changed in the rights table is reset. The message then asks the operator to 'check them and save again', but what they meant to save is no longer on screen.",
   "impact": "Trigger: the operator edits Chat id and Allowed user ids (or several rights rows) while another window or `keryx assistant config/rights` changes the same settings, then presses Save. Outcome: the save is refused (correct) and the operator's edits are erased; they must remember and retype them. Criterion: State: error, input kept; Nielsen #9 (help users recover from errors). Settings is a secondary view, so minor by the ui-anti-slop table.",
   "suggested_fix": "On a conflict, update only the baseline (Telegram) or `view`/`saved` (rights) from the fresh read and keep the draft, so the next save compares against what keryx holds now. The existing 'Saved: X' hints and the rights table's saved-level column then show the operator both their edit and the other editor's value side by side; the refusal text becomes 'changed elsewhere: the saved values are shown beside your edits; save again to replace them'. The no-silent-overwrite guarantee is kept because the operator saves again knowingly.",
   "evidence": "TelegramSection.tsx save(): on `normal(field, now[field]) !== normal(field, baseline[field])` it runs `setDraft(now); setBaseline(now);` then the 'They are reloaded: check them and save again' error. RightsEditor.tsx save(): on `revisionOf(current) !== revisionOf(view)` it calls `await read()`, and `read` does `setView(next); setSaved(loaded); setDraft(loaded);`. The reason in the comments (avoid overwriting another editor's change, review r1 F-011) is served by the refusal itself; discarding the draft is not needed for it (shared law 4 read).",
   "confidence": "high",
   "dedupe_key": "assistant-settings-conflict-discards-draft",
   "class_scope": {
    "sites": [
     "apps/desktop/src/assistant/settings/TelegramSection.tsx: save() conflict branch `setDraft(now)`",
     "apps/desktop/src/assistant/settings/RightsEditor.tsx: save() revision-conflict branch `await read()`"
    ],
    "enumeration_method": "Read every save() in apps/desktop/src/assistant/settings/ (TelegramSection, ModelTimingSection, ChatModelSection, RightsEditor). Only TelegramSection and RightsEditor have a stale-write refusal; ModelTimingSection and ChatModelSection write per key and have none."
   }
  },
  {
   "id": "F-044",
   "severity": "minor",
   "reviewer": "review-ui-ux",
   "file": "apps/desktop/src/assistant/AssistantView.tsx",
   "quote": "        <Button size=\"sm\" onClick={() => void chat.newChat()} disabled={!chat.canStartNewChat}",
   "problem": "New chat replaces the conversation in one click, with no confirm and no Undo, and Desktop has no way back to the old one. `newChat` drops the previous session's dialogs and transcript (`dispatch({ t: \"removed\", sessionId: previous })`) and overwrites the one stored chat session id (`host.sessions.write(r.sessionId)`). The assistant chat has no session list: the stored id is the only session any view ever loads. The button's tooltip says the old chat 'is kept by keryx but no longer opened', which is true and leaves the operator nothing to open it with.",
   "impact": "Trigger: the operator clicks New chat (deliberately or by mistake, it sits next to the title and, on the welcome screen, near Back) while the conversation holds context they still need (a plan, a list of projects it was told about). Outcome: the transcript disappears from every window for good, as far as Desktop goes. Criterion: destructive action with no confirm or Undo (ui-anti-slop Review severities), Nielsen #3 (user control and freedom). New chat is a secondary action of the Assistant view, so minor.",
   "suggested_fix": "Either ask once ('Start a new chat? The current conversation will no longer be shown here.' with Cancel/Start new chat, skipped when the transcript is empty), or keep the previous session id and offer a short-lived Undo toast that writes it back and reloads it. If keeping old chats reachable is wanted later, a small 'Earlier chats' list over keryx's stored sessions would make the tooltip's promise usable.",
   "evidence": "AssistantView.tsx: the New chat Button calls chat.newChat() directly, title 'Start a new conversation with the assistant. The current one is kept by keryx but no longer opened.' useAssistantChat.ts newChat(): `dialogs.dropSession(previous); dispatch({ t: \"removed\", sessionId: previous });` and `host.sessions.write(r.sessionId);`. `keryx ctx rg 'session/list|listSessions|sessions.write|sessions.read' apps/desktop/src/assistant`: only the stored-id read at connect and the two writes; the file header says session/list belongs to project windows only. F-079 (round 1) asked for the action; the action is fine, its lack of recovery is what this finding is about.",
   "confidence": "high",
   "dedupe_key": "assistant-new-chat-no-confirm-no-undo",
   "class_scope": {
    "sites": [
     "apps/desktop/src/assistant/AssistantView.tsx: New chat Button"
    ],
    "enumeration_method": "Searched apps/desktop/src/assistant for every caller of newChat and every write of the stored chat session id (`keryx ctx rg 'newChat|sessions.write'`): one UI trigger (AssistantView) and the connect-time write that only replaces a session keryx no longer knows."
   }
  },
  {
   "id": "F-045",
   "severity": "minor",
   "reviewer": "review-ui-ux",
   "file": "apps/desktop/src/assistant/settings/TelegramSection.tsx",
   "quote": "        setErrors({ chat: \"The Telegram settings changed elsewhere (another window or the CLI) since this tab loaded. They are reloaded: check them and save again. Nothing was overwritten.\" });",
   "problem": "Two section-wide conditions are reported as an error of the Chat id field: the stale-settings refusal and 'could not be re-read'. SettingsField then sets `aria-invalid` on the Chat id input (red border via `.field [aria-invalid=\"true\"]`) and announces the alert as that field's error, also when the operator only edited Allowed user ids and the Chat id is valid and untouched.",
   "impact": "Trigger: the operator changes only Allowed user ids; another editor changed the topic meanwhile; Save. Outcome: the Chat id field turns red and its screen-reader description says it is in error, though nothing is wrong with it; the operator looks for a fault in the chat id. Criterion: WCAG 3.3.1 Error Identification (the item in error is identified; here a valid item is identified), Nielsen #9. Not on the primary flow, so minor.",
   "suggested_fix": "Report the two section-wide conditions in a section-level `Banner tone=\"warn\"` (or the error line under the Save button), as RightsEditor does with its `error` state, and keep field errors for refusals that name a field.",
   "evidence": "TelegramSection.tsx save(): `setErrors({ chat: \"The saved Telegram settings could not be re-read, so nothing was changed. Retry.\" })` and `setErrors({ chat: \"The Telegram settings changed elsewhere ...\" })`; the conflict test covers chat, users and topic. SettingsField.tsx passes `aria-invalid: true` to the control whenever `error` is set and renders the error with role=\"alert\". components.css: `.field [aria-invalid=\"true\"] { border-color: var(--danger); }`.",
   "confidence": "high",
   "dedupe_key": "telegram-section-conflict-on-chat-field"
  },
  {
   "id": "F-046",
   "severity": "info",
   "reviewer": "review-ui-ux",
   "file": "apps/desktop/src/assistant/settings/ChatModelSection.tsx",
   "quote": "Saving takes effect on the chat's next session.",
   "problem": "The section says a saved provider/model applies to 'the chat's next session', but nothing tells the operator when that is. The chat reloads its one stored session on every attach and launch, so a next session only starts through the new New chat button in the Assistant view (or when keryx forgets the stored one). An operator who saves a model and keeps chatting, or restarts the app, may expect the new model.",
   "impact": "Unverified against a live run: whether a restart keeps the old model was not observed. If it does, the setting looks ignored until the operator discovers New chat. Nielsen #1 and #10.",
   "suggested_fix": "Say it in the operator's terms: 'Applies to the next chat you start with New chat in the Assistant view; the current chat keeps its model.' Optionally add a link-styled action that opens the Assistant view.",
   "evidence": "ChatModelSection.tsx help paragraph; useAssistantChat.ts connect loads `host.sessions.read()` and newChat is the only path to session/new besides a forgotten session (F-079 evidence). The keryx side that reads chat.provider/chat.model at session start is in slice-03 and was not read here.",
   "confidence": "medium"
  },
  {
   "id": "F-047",
   "severity": "info",
   "reviewer": "review-ui-ux",
   "file": "apps/desktop/src/assistant/useAssistantChat.ts",
   "quote": "    canStartNewChat: status.kind === \"ready\" && !state.busy && !newChatBusy,",
   "problem": "While `session/new` runs, New chat only turns disabled: no spinner, no 'Starting\u2026' label, and the old transcript stays until the new session arrives. Every other async button on the touched surfaces swaps its label ('Saving\u2026').",
   "impact": "Unmeasured: if session/new takes longer than ~300 ms the operator sees a greyed button and an unchanged chat with no sign that anything is happening. Nielsen #1.",
   "suggested_fix": "Pass `aria-busy` and swap the label to 'Starting\u2026' (or the kit Spinner) while `newChatBusy` is true, as the Settings sections do with 'Saving\u2026'.",
   "evidence": "useAssistantChat.ts: `setNewChatBusy(true)` around `client.request(\"session/new\", ...)`; AssistantView.tsx renders the same 'New chat' content in every state. Timing of session/new not measured (no render, no live run).",
   "confidence": "medium"
  },
  {
   "id": "F-048",
   "reviewer": "review-frontend",
   "severity": "minor",
   "file": "apps/desktop/src/assistant/useAssistantChat.ts",
   "line": 398,
   "quote": "dispatch({ t: \"removed\", sessionId: previous });",
   "problem": "New chat throws away the old conversation's queued messages and says nothing. Its guard lets it run whenever no turn is running, also when a Stop paused a queue that still holds messages. When session/new answers, newChat removes the previous conversation (`removed`). The reducer drops that conversation together with its `queue`, and the new session starts with an empty queue. The queued messages are never sent anywhere and nothing tells the operator.",
   "impact": "Steps: while the assistant answers, type a follow-up (it joins the queue). Press Stop: the queue pauses and New chat becomes enabled. Click New chat. The queued follow-up disappears from the view and is never sent. Nothing says it was dropped, so the operator has to remember it and type it again. The repo's own test shows this: 'after stop' is queued, New chat completes, and promptSessions stays ['chat-1'].",
   "suggested_fix": "Do not drop the queue silently. Pick one: (a) move the old conversation's queue to the new session, still paused, so the operator can resume or remove it; (b) keep New chat disabled while the queue holds messages, by adding `queue.length === 0` to `canStartNewChat` and to the newChat guard, with a title that says why; (c) when the queue is not empty, ask for confirmation and say how many queued messages will be discarded. Add a test that asserts what happens to the queued text.",
   "evidence": "useAssistantChat.ts:388 `if (startingChat.current || !client || !l.initialized || l.turn || (previous && winRef.current.convs[previous]?.busy)) return false;` does not check the queue. useAssistantChat.ts:396-399 calls `dialogs.dropSession(previous); dispatch({ t: \"removed\", sessionId: previous });`. reducer.ts:1174 `const { [a.sessionId]: _gone, ...convs } = state.convs;` drops the conversation and its queue. useAssistantChat.ts:566 `canStartNewChat: status.kind === \"ready\" && !state.busy && !newChatBusy`. AssistantChat.dom.test.tsx:636-653 queues 'after stop', stops, runs New chat, resumes the queue and expects only ['chat-1']; nothing in it checks what happened to the queued text. Checked at 887118989. Round-2 F-044 is about the lost transcript; the unsent queued input is a separate loss that F-044 does not cover.",
   "confidence": "high"
  },
  {
   "id": "F-049",
   "reviewer": "review-frontend",
   "severity": "minor",
   "file": "apps/desktop/src/assistant/settings/ChatModelSection.tsx",
   "line": 114,
   "quote": "if (FIELDS.some(({ key }) => now[key] !== baseline[key])) {",
   "problem": "T19 added a conflict path to ChatModelSection after 77c422b46 to close r2 F-001. It repeats two round-2 defects at a third site. (1) As in F-043, a refused save replaces the operator's draft with the reloaded pair (`setDraft(now)`), so the provider and model they picked are lost. (2) As in F-045, two conditions that concern the whole section, 'changed elsewhere' and 'could not be re-read', are shown as errors of the Chat provider field. That field then gets aria-invalid and a red border, even when it is valid and untouched.",
   "impact": "Steps: open Settings > Assistant and pick Chat provider = anthropic and Chat model = sonnet. Before pressing Save chat model, switch the model inside the assistant chat (the chat writes the pair). The save is refused, as it should be, but the reload replaces the picked pair with the chat's pair, so the operator has to pick it again. The Chat provider select is announced and drawn as being in error. The cost is small: two selects to redo. But a fix for F-043/F-045 that covers only TelegramSection and RightsEditor would leave this site broken.",
   "suggested_fix": "Fix it together with F-043/F-045. On a conflict, update `baseline` and keep `draft`, so the hint shows 'Saved: <their pair>' next to the operator's choice. Show the conflict and re-read messages as a section-level alert instead of `errors[\"chat.provider\"]`.",
   "evidence": "ChatModelSection.tsx:110 `setErrors({ \"chat.provider\": \"The saved chat model could not be re-read, so nothing was changed. Retry.\" });`. ChatModelSection.tsx:114-117: `setDraft(now); setBaseline(now); setErrors({ \"chat.provider\": \"The chat model changed elsewhere ...`. TelegramSection.tsx save() has the same shape (`setDraft(now); setBaseline(now); setErrors({ chat: ... })`). That one is already reported as r2 F-043/F-045, which name only TelegramSection and RightsEditor. Present at 887118989.",
   "confidence": "high"
  }
 ]
}
```

## Token spend

token spend: unknown (27 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
