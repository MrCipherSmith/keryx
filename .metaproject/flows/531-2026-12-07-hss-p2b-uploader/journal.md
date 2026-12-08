# Flow Journal

- 2026-12-07T18:52:43.689Z - flow created
- 2026-12-07T19:04:13.976Z - task-added: T5: Align client digests with the Hub contract; shared digest vectors read by both sides
- 2026-12-07T19:04:14.307Z - task-added: T6: Session-sync mode on the Hub binding and keryx hub session-sync
- 2026-12-07T19:04:14.607Z - task-added: T7: Durable per-session outbox and stop marker in the sync state
- 2026-12-07T19:04:14.919Z - task-added: T8: Hub client and single-session uploader
- 2026-12-07T19:04:15.220Z - task-added: T9: Sender runtime, install points, keryx sessions sync, sessions list SYNC column, CLI reference
- 2026-12-07T19:04:15.515Z - task-added: T10: Sync status indicator: shell notices, _keryx/session_sync update, desktop label
- 2026-12-07T19:04:15.828Z - task-added: T11: Two-installation integration test against a real in-process Hub and the acceptance-criterion matrix
- 2026-12-07T19:04:16.120Z - task-added: T12: Typecheck, lint, targeted tests, import policy, config-dir guards, CLI reference coverage, Team Hub packaging, native coverage inventory
- 2026-12-07T19:04:16.441Z - task-added: T13: Requirements package state for P2b and the user-facing session sync page
- 2026-12-07T19:04:16.743Z - task-done: T1: Collect remaining context
- 2026-12-07T19:04:17.050Z - task-done: T2: Implement per plan
- 2026-12-07T19:04:17.357Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-07T19:04:48.203Z - frozen: 18 criteria; checksum recorded
- 2026-12-07T19:04:48.541Z - started
- 2026-12-07T19:05:55.047Z - task-attempt: T5: started (attempt 1) — 531-T5
- 2026-12-07T19:05:55.622Z - task-attempt: T6: started (attempt 1) — 531-T6
- 2026-12-07T19:05:56.180Z - task-attempt: T7: started (attempt 1) — 531-T7
- 2026-12-07T19:08:39.818Z - task-done: T6: Session-sync mode on the Hub binding and keryx hub session-sync

- T6 accepted (STATUS: DONE): binding sync mode and `keryx hub session-sync`; 71 pass / 1 skip on the targeted tests, typecheck clean. Worker did not open the resolved must_read rule files individually (enforcement is warn); diff read by the orchestrator.
- 2026-12-07T19:09:06.205Z - task-done: T5: Align client digests with the Hub contract; shared digest vectors read by both sides

- T5 accepted (STATUS: DONE): client digests aligned with the Hub contract; shared fixture `src/hub/session-sync/digest-vectors.fixture.json` (10 cases) read by both sides; 214 pass on the targeted tests. Expected values were generated once with the Hub implementation; the two seeds equal the literals in protocol.md.
- 2026-12-07T19:10:26.317Z - task-done: T7: Durable per-session outbox and stop marker in the sync state

- T7 accepted (STATUS: DONE): outbox.ts and the stop record in state.ts; 96 pass on targeted tests. Concerns carried forward: (1) `writeSessionSyncState` without `stopped` drops an existing stop record — the uploader must carry it or use the helpers (put into the T8 brief); (2) entry read-modify-write is not locked across processes, the revision check is the mitigation; (3) the outbox directory is listed with a glob scan because the readers guard refuses `readdirSync(` next to a path resolver.
- 2026-12-07T19:10:27.146Z - task-attempt: T8: started (attempt 1) — 531-T8

- T8 first result (STATUS: DONE_WITH_CONCERNS): hub-client.ts and uploader.ts, 62 tests against the real in-process Hub, 60 of 63 single-change mutations killed. The worker wrote code before tests (TDD order not kept; the mutation run is the evidence the tests can fail).
  - Hub behaviour differing from the brief: limits are checked before expectations, so a client whose counters are behind can get `sync-limit-exceeded` instead of `stale-expectation`; the uploader re-reads the session once on an `archive-lines` / `owner-bytes` refusal and stops only when the counters were current. Kept.
  - `behavior_changes` flagged `needs_operator`. This is a dispatched run with no operator in the session; the orchestrator decided each and reports them in the PR as decisions the owner did not make:
    1. create runs before the local limit check, so a never-synced over-limit session leaves an empty Hub session (metadata only) — kept, because a stop record needs a Hub session id;
    2. `retryStopped` keeps the stop record until the retry succeeds — kept (matches plan D-b);
    3. lock file inside the session directory — rejected (specification 3.2); moved under `<dataDir>/sync/locks/` in a follow-up to the same worker;
    4. local `request-bytes` stops for a line or a context that fits no request — kept;
    5. one extra session read on a no-change upload — kept;
    6. a limit refusal of the create request itself is `failed`, not `stopped` — kept.
  - Follow-up sent to the same dispatch id: lock location, deciding Hub-versus-project disabled from the settings route instead of message text, the stale empty-digest literal in state.ts, split of uploader.ts (851 lines) into upload-plan.ts, missing clip tests.
  - Carried forward: a Hub session id unknown to the Hub (Hub data reset) ends as a non-retryable failure a person resolves; `HubSyncTransportError` keeps no `cause` on purpose (a fetch error may reference the request with its token).
- 2026-12-07T19:45:36.267Z - task-done: T8: Hub client and single-session uploader
- 2026-12-07T19:45:37.116Z - task-attempt: T9: started (attempt 1) — 531-T9

- T9 first result (STATUS: DONE_WITH_CONCERNS): sender.ts, status.ts, sessions-sync.ts, install points in shell.ts and acp.ts, SYNC column; 454 pass on the targeted set, 221 pass on the shell and agent-server suites next to the edits; 26 single-behaviour mutations killed after three tests were strengthened.
  - Concerns: (1) sessions.fork.test.ts title offset and (2) cli.test.ts banner lines edited outside the file list — accepted, both forced by the required changes; (3) existing shell tests would start a real sender on the developer data directory — fixed in a follow-up (environment switch and inert sender under test); (4) a binding made from a subdirectory is not found: the binding is looked up at the checkout root — documented, reported in the PR; (5) install-point flush calls had no test — follow-up.
  - Orchestrator decisions on undecided behaviour: flush must not halt the sender (changed); outbox entries of a project now `off` or unbound are removed at drain (changed); the rest of the worker's choices stand (blocked entries wait the capped interval, `busy` is an ordinary retryable failure, refusals are not reported through onOutcome, the SYNC column sits before TITLE).
- 2026-12-07T20:23:12.058Z - task-done: T9: Sender runtime, install points, keryx sessions sync, sessions list SYNC column, CLI reference
- 2026-12-07T20:23:23.037Z - task-attempt: T10: started (attempt 1) — 531-T10
- 2026-12-07T20:23:23.606Z - task-attempt: T11: started (attempt 1) — 531-T11
- 2026-12-07T20:24:12.087Z - task-attempt: T13: started (attempt 1) — 531-T13
- 2026-12-07T20:38:51.145Z - task-done: T11: Two-installation integration test against a real in-process Hub and the acceptance-criterion matrix


## T11 — two-installation integration test (commit e9772406d)

- `src/session/sync/sync-integration.test.ts`, 16 tests against the real in-process Hub; no production file changed, no defect found.
- 30 single mutations of production code were tried by the worker; 29 killed. The survivor (success removes an entry refreshed during upload) is covered by `sender.test.ts`.
- Interpretations: cross-installation write is driven by a planted sync state of another installation; "one tombstone" is shown by 410 on read, absence from the list and a refused re-create; the Hub is the in-process app, not a socket.
- 2026-12-07T20:44:22.539Z - task-done: T10: Sync status indicator: shell notices, _keryx/session_sync update, desktop label
- 2026-12-07T20:47:33.745Z - task-done: T13: Requirements package state for P2b and the user-facing session sync page


## T10 — status indicator (commits 4ac62b5bd, d49f5c10c)

- `status.ts` gained a process-local change feed (`noteSessionSyncOutcome`, `subscribeSessionSyncStatus`, `subscribeSessionSyncNotices`, `sessionSyncOutcomeObserver`) and the line wording; `src/acp/session-sync-status.ts` sends `_keryx/session_sync`; the desktop client shows a title-bar label.
- Orchestrator correction: the worker imported `blockedAction` from `src/commands/sessions-sync.ts` into `src/session/sync/status.ts`. Moved the function into `status.ts`; the command imports it from there.
- Full-screen shell now stops the sender after its exit flush unless it falls through to the readline shell.
- Native coverage inventory regenerated after the `tui-shell.ts` edit.
- Decisions of this task (not the owner's): notice wording; the token variable is named generically in notices because the outcome does not carry the binding; readline notices only on an interactive run; a first plain `synced` prints nothing in the shells; desktop labels and colours; the desktop clears the state on release.
- Not covered by a test: the subscription inside the full-screen shell, the `keryx acp` observer wiring, CSS colours. Native window and full-screen UI were not opened.

## T13 — docs (commit 9a5ff05c0)

- Requirements package notes (specification 7.1, protocol client notes), user guide `docs/docs/guides/team-hub-session-sync.md`, nav entries. Indicator statements re-checked against T10's code. `mkdocs build --strict` not run (mkdocs is not installed here).
- 2026-12-07T20:52:24.104Z - ac-confirmed: AC1: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:24.428Z - ac-confirmed: AC2: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:24.752Z - ac-confirmed: AC3: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:25.072Z - ac-confirmed: AC4: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:25.398Z - ac-confirmed: AC5: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:25.731Z - ac-confirmed: AC6: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:26.043Z - ac-confirmed: AC7: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:26.372Z - ac-confirmed: AC8: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:26.683Z - ac-confirmed: AC9: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:26.994Z - ac-confirmed: AC10: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:27.370Z - ac-confirmed: AC11: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:27.686Z - ac-confirmed: AC12: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:28.009Z - ac-confirmed: AC13: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:28.347Z - ac-confirmed: AC14: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:28.674Z - ac-confirmed: AC15: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:28.996Z - ac-confirmed: AC16: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:29.300Z - ac-confirmed: AC17: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:29.619Z - ac-confirmed: AC18: frozen exec command passed at 9a5ff05c0 (2026-12-08) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-07T20:52:29.929Z - task-done: T12: Typecheck, lint, targeted tests, import policy, config-dir guards, CLI reference coverage, Team Hub packaging, native coverage inventory
