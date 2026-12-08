**Changes requested — 1 Blocker, 12 Major, 45 Minor, 8 questions.** The upload protocol, redaction and digest code held under every lens; the risk is in how the client is wired into the CLI, the shells and the checkout binding.
Reviewed `9870d1f3f` against `origin/docs/hub-session-sync` · round 1 · PR #1396 · CI red: Core tests (2/4) on `src/flow/verify-exec-files.test.ts`.
Evidence level: ran — the round's listed tests (`research-evidence/verify-tests-to-run-1.txt`), and the verifier's probes for the blocker and the majors (`research-evidence/verifications.json`).

### Blocker

**F-001. `keryx sessions sync` cannot be reached from the CLI.** [`src/commands/sessions.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/sessions.ts), in the diff. Raised by `review-degradation`.
`keryx sessions sync` cannot be reached from the CLI. `main()` in src/cli.ts refuses any first subcommand of a group that `knownSubcommandsFor` does not list (`if (known !== undefined && sub !== undefined && !sub.startsWith("-") && !known.includes(sub) && !privateServeCommand)` prints the unknown-command line, sets exit code 1 and returns before `route`). The table still reads `["sessions", ["list", "fork", "export", "path", "help"]]` and the same for `session` (src/lib/group-subcommands.ts); the diff does not touch that file. The change adds the branch quoted here, the usage line `keryx sessions list|fork <id>|export <id>|path|sync [<id>]`, the help text and the user guide, all naming a command the router answers with "unknown command". The one dispatch test (`through \`keryx sessions sync\`: the subcommand is dispatched...` in src/commands/sessions.sync.test.ts) calls `sessionsCommand(
Probe (confirmed, execution): From a temp cwd with HOME in scratch: `bun --no-env-file src/cli.ts sessions sync` -> 'Unknown command: sync. Run `keryx sessions --help` for the list.' exit=1; `session sync x` the same, exit=1.
Fix: Add `"sync"` to both the `sessions` and the `session` entries in src/lib/group-subcommands.ts, and add one test that goes through the router (run `cli.ts` with `sessions sync` in an unconnected temp checkout and expect the "Session sync is off" refusal, not the unknown-command line), or assert `knownSubcommandsFor("sessions")` contains `sync` the way skills-remove.test.ts does for its subcommand.

### Major

**F-002. The description and the guide say the desktop label shows the session's sync state (PR body: 'Status indicator — ...** [`src/session/sync/sender.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.ts), in the diff. Raised by `review-degradation`.
The description and the guide say the desktop label shows the session's sync state (PR body: 'Status indicator — ... a title-bar label in the desktop client'; guide: 'The desktop app shows the state of a session as a label'; guide table: `pending` = 'History is waiting to be sent ... with `manual`, run `keryx sessions sync`', `synced` = 'The Hub holds everything the last completed turn produced'). The diff feeds the label only from `noteSessionSyncOutcome`, and that is called only from the sender's `onOutcome`, which fires only after an upload the same process made in `auto` mode. Recording a turn in the outbox notifies nobody. Trigger: checkout in `manual` mode, a session that was synced earlier is opened in the desktop app (session/load re-sends `synced`), the user sends a prompt and the turn completes. Outcome: the outbox entry is written (so `keryx sessions list` says `pending`), no 
Probe (confirmed, execution): label.test.ts (bun test): real Sender in manual mode + acpSessionSyncUpdates, emitSessionSyncSignal turn-completed, flush -> local sessionSyncStatus = pending, updates sent to the desktop = []. Same for off (status none, nothing sent). Stale 'Synced' on the client itself was not rendered.
Fix: Tell the feed when the records change, not only after an upload: call the status observer after `enqueueOutboxEntry` in `Sender.record` (both modes) and after the `removeOutboxEntry` for an `off`/unbound checkout in `drainOnce`, so `pending` and `none` reach the client. For changes made by another process (`keryx sessions sync` in a terminal) re-derive on the next turn-completed signal for the held session, or state in the guide and in the tooltip that the label is as of the last report. For `of

**F-003. `keryx hub session-sync` looks the binding up for the current directory, while the code that actually syncs looks it up for the checkout root.** [`src/hub/client-command.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/hub/client-command.ts), in the diff. Raised by `review-degradation`.
`keryx hub session-sync` looks the binding up for the current directory, while the code that actually syncs looks it up for the checkout root. In a subdirectory of a connected checkout whose mode is `auto`, `keryx hub session-sync` prints `Session sync: off` (no binding for that directory, and `sessionSyncMode()` maps that to `off`), although a shell started in the same subdirectory records and uploads its turns. `keryx hub session-sync off` from there fails with `not connected` instead of turning sync off.
Probe (confirmed, execution): subdir.ts: binding saved and mode auto at repo root via HubConnector; same connector with cwd=<root>/pkg -> sessionSyncMode() = 'off'; setSessionSyncMode('off') throws 'This checkout is not connected to Team Hub; run keryx hub connect first.'
Fix: Resolve the git top level before constructing the connector in `sessionSyncCommand` (`hubGit(cwd, ["rev-parse", "--show-toplevel"])` is available inside src/hub, falling back to cwd outside a repository), or at least print that this directory has no binding instead of `off` when `status.connection` is null. Add a test that runs the show and set paths from a subdirectory.

**F-004. The binding now carries a user setting, and its other writers still write back a copy read before their network calls.** [`src/hub/connector.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/hub/connector.ts), in the diff. Raised by `review-degradation`.
The binding now carries a user setting, and its other writers still write back a copy read before their network calls. `submit` reads the binding, makes two Hub requests (a tracked-file snapshot of up to 20 MB), then saves `{ ...binding, lastRevisionId }`; `pull --apply` and `connect` have the same shape. A `keryx hub session-sync off` that lands while one of them is in flight is overwritten with the earlier mode. On the base branch the fields at risk were revision ids only.
Probe (confirmed, execution): stale.ts: mode auto, fake global fetch calls setSessionSyncMode('off') from a second connector during the submit POST; after submit() sessionSyncMode() = 'auto' and lastRevisionId = r1. The off was overwritten.
Fix: Have every writer re-read the binding immediately before saving and change only its own field (a small `updateBinding(patch)` used by submit, pull, connect and setSessionSyncMode), or keep the mode out of the object those commands rewrite.

**F-005. Every exit path of `keryx shell` and `keryx acp` now awaits `sessionSync.flush(3000)`, and the flush drains the whole outbox of the data directory (every project, not the session being closed).** [`src/session/sync/sender.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.ts), in the diff. Raised by `review-degradation`.
Every exit path of `keryx shell` and `keryx acp` now awaits `sessionSync.flush(3000)`, and the flush drains the whole outbox of the data directory (every project, not the session being closed). When an `auto` checkout has a due entry and the Hub neither answers nor refuses within 3 s (dropped packets: VPN off, firewalled or sleeping host, slow proxy; also a first upload that takes longer than 3 s), the exit waits the full 3 s. Then `stop()` (or `process.exit` on the signal path) abandons the request, and the abandoned failure is discarded before `recordOutcome`, so no attempt is counted and no `nextAttemptAt` is written: the entry stays due, and the next process pays the same 3 s. A failure is only recorded after a request times out by itself, 30 s x 3 sends = 90 s into a drain, so a process that lives less than that never writes a backoff. On the base branch no exit waited on the networ
Probe (confirmed, execution): probe.test.ts: auto entry, fetch held until abort, flush(800) waited 801 ms; after stop() the entry is attempts 0, status pending, no nextAttemptAt (still due). Not shown: the cross-project drain on a --print run, and the 3000 ms value itself (constant, read).
Fix: When the flush deadline passes with a request still unanswered, write the retry bookkeeping before abandoning (count the attempt, or at least set `nextAttemptAt`), so the next process finds the entry not due. Separately, do not drain on exit in a process whose run is not interactive (or flush only the sessions this process recorded), and correct the comment at the start site.

**F-006. The shell never prints the `Session sync: blocked|failing|stopped` line for the session it has open when that session's problem state was first reported to the process feed while the shell was not listening for it: befor.** [`src/tui/tui-shell.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/tui/tui-shell.ts), in the diff. Raised by `review-degradation`.
The shell never prints the `Session sync: blocked|failing|stopped` line for the session it has open when that session's problem state was first reported to the process feed while the shell was not listening for it: before this subscription exists (it is made only after the startup picker and the held-session choice), or while another session was open. `noteSessionSyncOutcome` records the state in the process-wide `shown` map whether or not any listener took it, and drops every later outcome with the same state and reason, so the one notification is spent on nobody. Trigger: a session whose outbox entry is `blocked` (for example `token-missing` in a terminal without the token variable) from an earlier process and past its 15-minute `nextAttemptAt`; start `keryx shell`, pick that session in the startup picker (or start a new session and `/resume` it). The sender's start drain runs 1.5 s af
Probe (confirmed, execution): feed.test.ts: blocked/token-missing entry noted with no listener, then subscribeSessionSyncNotices for that session and the same outcome noted twice -> 0 lines printed while sessionSyncStatus = blocked. Control (subscribed first) prints 1 line. Shell wiring itself not run.
Fix: When the shell subscribes, and each time it switches session (`applyOpened` in the TUI, the matching point in the readline REPL), read `sessionSyncStatus(dir)` once and print `sessionSyncStatusText(status)` when it is a notice state, the way `acpSessionSyncUpdates.resend` does. Then make the status test's `open = other.dir` step repeat the SAME reason instead of a new one, so it fails without the fix.

**F-007. Stale read-modify-write of hub.json can undo a session-sync mode change (turn-off reverted to auto).** [`src/hub/connector.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/hub/connector.ts), in the diff. Raised by `review-highload`.

Probe (confirmed, execution): stale.ts (same run as F-004): sessionSync set to off by a second connector while submit() was in flight; submit's saveBinding({...binding}) restored auto. Result: 'mode after submit: auto'.
Fix: Serialise binding mutations with a lock (reuse acquireContextLock on a binding lock path) and make every save re-read the binding under the lock and patch only its own field (updateBinding(patch)), instead of writing a snapshot taken before network I/O. At minimum, submit/pull should patch lastRevisionId/lastAppliedRevisionId onto a fresh read.

**F-008. The outbox's header says the single background sender and the turn hook are the only writers, so read-modify-write on an entry is left unlocked.** [`src/session/sync/outbox.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/outbox.ts), in the diff. Raised by `review-highload`.
The outbox's header says the single background sender and the turn hook are the only writers, so read-modify-write on an entry is left unlocked. The outbox lives under the shared data directory, and every interactive keryx process starts its own sender (startSessionSyncSender) that drains ALL entries, not only its own sessions'. `keryx sessions sync` is a third writer. So several processes do check-then-act on one entry file: removeOutboxEntryIfUnchanged reads the entry, compares the revision, then unlinks; enqueueOutboxEntry, recordOutboxFailure and recordOutboxBlocked read the entry and then write it back whole. The revision check protects against an enqueue between the upload and the remove only inside one process; across processes it is a classic TOCTOU.
Probe (confirmed, execution): outbox-run.ts: process A loops read + removeOutboxEntryIfUnchanged, process B does 3000 enqueues and reads back each; 12 rounds -> 11 B revisions found deleted though A never read them (rounds 0,1,2,3,7,10,11). Cross-process lost update reproduced.
Fix: Make the outbox's compare-and-write atomic across processes: take the shared file lock (withFileLock in lib/file-lock) per entry file around enqueue, recordOutboxFailure, recordOutboxBlocked and removeOutboxEntryIfUnchanged (a lock beside the entry, named from the same hash), or make the entry append-only with a monotonic revision and let the remover unlink only through a rename-then-verify step. If the lock is judged too heavy, at minimum re-read the revision after a write and requeue when it m

**F-009. The sender finds a checkout's binding with `new HubConnector({ cwd: session.projectPath })`.** [`src/session/sync/sender.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.ts), in the diff. Raised by `review-logic`.
The sender finds a checkout's binding with `new HubConnector({ cwd: session.projectPath })`. `projectPath` is `resolveProjectRoot(cwd)` at session creation (src/session/store.ts:665, src/session/paths.ts:19: the nearest ancestor holding `.git`). The binding file is keyed by `digest(resolve(cwd))` of the directory the command ran in (src/hub/connector.ts:116-118), and `keryx hub connect` / `keryx hub session-sync` pass `process.cwd()` unchanged (src/hub/client-command.ts:64, :102). When the person runs `keryx hub session-sync auto` (or connect) from a subdirectory of the repository, the mode is stored under the subdirectory's key, `status()` for the git root answers `connection: null`, `bindingOf` returns "none", `record()` writes no entry and `drainOnce` deletes any entry. The command printed `Session sync: auto` and showed the privacy notice, yet nothing is ever queued, sent or shown (s
Probe (confirmed, execution): subdir.ts: mode set to auto under <repo2>/pkg (sessionSyncMode there = auto); hubBindingResolver({cacheRoot})(<repo2> git root) -> undefined, so the sender sees no binding and records nothing.
Fix: Make the two keys agree. Either resolve the project root in `hubCommand` before building the connector (so connect, session-sync and the resolver use `resolveProjectRoot(process.cwd())`), or have `hubBindingResolver` try `projectPath` and, when no binding exists there, fall back to the binding of the checkout root the connect ran in; at minimum make `keryx hub session-sync <mode>` refuse or warn when `resolve(cwd) !== resolveProjectRoot(cwd)`. Add a test that connects from `<root>/sub` and drive

**F-010. The shell learns of a sync problem only from a change event that fires after this subscription exists and while `liveSession.dir` is the session the event is about.** [`src/tui/tui-shell.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/tui/tui-shell.ts), in the diff. Raised by `review-logic`.
The shell learns of a sync problem only from a change event that fires after this subscription exists and while `liveSession.dir` is the session the event is about. It never reads the current status of the session it opens. The feed deduplicates per session for the whole process (`noteSessionSyncOutcome`: `if (status.state === (last?.state ?? "none") && status.reason === last?.reason) return;`), and it records what it 'showed' even when no listener was subscribed or the listener filtered the event out. So a problem state recorded (a) before this line runs or (b) while another session was open is spent: the same state and reason for that session is never notified again in this process. (a) The sender is started in src/commands/shell.ts before any surface (`startSessionSyncSender({ onOutcome: sessionSyncOutcomeObserver() })`) and drains the entries an earlier process left after `DEFAULT_ST
Probe (confirmed, execution): feed.test.ts: (a) outcome before subscribe -> 0 lines; (b) outcome noted while another session was open, then switched to it and same outcome again -> 0 lines. The listener never reads the current status. Shell UI itself not run.
Fix: Give the shells the catch-up the agent server already has: when a session becomes the open one (after this subscription is made, and at each place `liveSession` is replaced by an opened or resumed session), read `sessionSyncStatus(liveSession.dir)` and print `sessionSyncStatusText(status)` when the state is `failing`, `blocked` or `stopped`. Putting it inside `subscribeSessionSyncNotices` (print the current problem line once on subscribe, and expose a `sessionOpened()` hook for a switch) fixes t

**F-011. Each call of `nextStep` re-folds the archive prefix digest from line 0 with a synchronous sha256 per line, and does so twice.** [`src/session/sync/upload-plan.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/upload-plan.ts), in the diff. Raised by `review-performance`.
Each call of `nextStep` re-folds the archive prefix digest from line 0 with a synchronous sha256 per line, and does so twice. `decideArchiveUpload` (canonical.ts) runs `prefixDigestAt(canonicalLines, seq)` to compare with the acknowledged digest, and `withLines` then runs `prefixDigestAt(archive.canonical, from + count)` for `resultPrefixDigest`. `extendPrefixDigest` also re-hashes the full canonical text of every line (`lineDigest(canonical)`) plus a second small sha256 each time. `UploadRun.converge` calls `nextStep` once per request, so a session sent in k chunks (and each stale-expectation round) repeats both full passes: about 2*k*N line hashes. Nothing caches the digest of the prefix already acknowledged, although the receipt of the previous step returns exactly that digest (`ack.prefixDigest`) and the digest after `from + count` lines can be folded forward from it.
Probe (unverifiable, execution): perf.test.ts: one prefixDigestAt fold = 9 ms at ~5 MB, 178 ms at ~100 MB (100k lines), so the unit cost is real; the 2*k folds per upload were not instrumented, so the multiplicity and the user-visible stall were not reproduced.
Fix: Fold forward instead of re-folding: in `appendStep`, compute `resultPrefixDigest` by extending `ack.prefixDigest` with the canonical lines [seq, seq+count) (`extendPrefixDigest` is already exported), which makes each chunk cost its own size. Let `nextStep` take the already verified decision instead of calling `decideArchiveUpload` each step: verify the prefix once per `uploadSession` call (or only after a refresh/stale adoption), and after a receipt trust the receipt's counters because the reque

**F-012. The background sender drains the outbox entries of EVERY checkout under the data directory (`drainOnce` iterates `listOutboxEntries(this.deps.dataDir).entries` with no filter on the process's own checkout, and `start()` .** [`src/session/sync/sender.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.ts), in the diff. Raised by `review-security-code`.
The background sender drains the outbox entries of EVERY checkout under the data directory (`drainOnce` iterates `listOutboxEntries(this.deps.dataDir).entries` with no filter on the process's own checkout, and `start()` schedules that drain 1.5 s after start for "entries an earlier process left behind"). For each entry it resolves that entry's own binding (its Hub URL and its `tokenEnv` NAME) and then reads the token VALUE from the current process's environment. Nothing ties a token value to the Hub it was issued by. `keryx hub connect` writes the same default name, `KERYX_HUB_TOKEN`, into every binding (src/hub/connector.ts:224), so two checkouts bound to two different Hubs name the same variable. Trigger: checkout A is bound to Hub A and checkout B to Hub B, both with the default variable name and mode `auto`, the value set per terminal or per directory (direnv); B has an outbox entry 
Probe (confirmed, execution): probe.test.ts: bindings A (:7001) and B (:7002) on two Hub URLs sharing tokenEnv KERYX_HUB_TOKEN, outbox entry of checkout B, sender started with env token for A and real hubBindingResolver, fake fetch -> request to http://127.0.0.1:7002/.../session-sync/settings with 'Bearer TOKEN-ISSUED-BY-HUB-A'.
Fix: Make the sender use the process environment only for the checkout(s) the process itself runs in: drain only entries whose `projectPath` resolves to the project root(s) this process signalled turns for (or whose resolved binding equals, by URL and project id, the binding of the process's own checkout), and leave every other entry for a process started in its own checkout or for `keryx sessions sync` there. Add a test with two bindings on two Hub origins that share a `tokenEnv` name and assert tha

**F-013. `storedSessionRunKind` is the send-time guard that keeps unattended sessions on the machine ("read again at send time: an outbox entry is only an identifier").** [`src/session/sync/sender.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.ts), in the diff. Raised by `review-security-code`.
`storedSessionRunKind` is the send-time guard that keeps unattended sessions on the machine ("read again at send time: an outbox entry is only an identifier"). It recognises an unattended run only by `runMode` in `summary.json`, and no production code writes that field: `createSession` (src/session/store.ts:656) takes no run mode and builds a summary without one, and the only non-test mentions of the summary's `runMode` are its type, its parser (store.ts:54, 382), `signal.ts` and this guard. A summary without the field reads as `interactive`. Sessions of non-interactive runs do exist in the same store: the readline shell persists a session for a `--print` one-shot prompt and for piped input and emits its signal with `interactive: false` (src/commands/shell.ts:2681, 5152). Trigger: `keryx sessions sync <id>` with the id of such a session, in a checkout whose mode is `manual` or `auto`. Ou
Probe (confirmed, execution): probe.test.ts: session from the real createSession (no runMode in the summary): storedSessionRunKind = 'interactive'; syncSession with a fake fetch made 1 request (outcome failed, not refused). createSession has no runMode option. Real --print shell path not run.
Fix: Give the guard something real to read. Either record the run kind in the summary where the session is created or first persisted (the readline shell when `interactive !== true`, and any other unattended creator), or record interactivity positively (an interactive surface stamps the summary, and `keryx sessions sync <id>` refuses a session that carries no such stamp and was never queued by an interactive turn). Replace the hand-patched summaries in the refusal tests with a session produced by the

### Minor

<details open><summary><b>Minor (45)</b></summary>

- **F-014. The protocol's digest definition (canonical line, line digest, prefix digest chaining, the two seed strings) is written twice: once in src/hub/session-sync/contract.ts (canonicalLine, lineDigest, extendPrefixDigest) and .** [`src/session/sync/canonical.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/canonical.ts), in the diff — The protocol's digest definition (canonical line, line digest, prefix digest chaining, the two seed strings) is written twice: once in src/hub/session-sync/contract.ts (canonicalLine, lineDigest, extendPrefixDigest) and again here. The header of canonical.ts justifies this with 'This module does not import the Hub', bu Fix: Either reuse the contract's functions from canonical.ts (the session-side variant works on the already-computed canonical string, so it can call `extendPrefixDigestWith` and export the two seeds from the contract), or co
- **F-015. hubBindingResolver re-derives the token variable of a binding: the default name and the name pattern `/^[A-Za-z_][A-Za-z0-9_]*$/` are written again here, beside `HubConnector`, which owns the binding.** [`src/session/sync/sender.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.ts), in the diff — hubBindingResolver re-derives the token variable of a binding: the default name and the name pattern `/^[A-Za-z_][A-Za-z0-9_]*$/` are written again here, beside `HubConnector`, which owns the binding. The same default and pattern already sit in src/hub/connector.ts (lines 182 and 224), src/hub/mcp-bridge.ts (15-16) and Fix: Export one `resolveTokenEnvName(binding)` (default plus validation) from src/hub/connector.ts, next to `readSessionSyncMode`, and call it here.
- **F-016. The test 'every state is sent, the quiet ones too: pending and synced ...' calls the outcome observer by hand right after `enqueueOutboxEntry`.** [`src/acp/session-sync-status.test.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/acp/session-sync-status.test.ts), in the diff — The test 'every state is sent, the quiet ones too: pending and synced ...' calls the outcome observer by hand right after `enqueueOutboxEntry`. In production nothing calls the observer after an enqueue: the sender reports only after an upload (src/session/sync/sender.ts:526-528). The test therefore proves the listener  Fix: Add one test that goes through the real sender: start `startSessionSyncSender` with `onOutcome: sessionSyncOutcomeObserver(dataDir)` and a `manual` binding, emit a turn-completed signal for a held session and assert the 
- **F-017. On the full-screen shell's exit the new `await sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS)` is the first statement of the `finally`, ahead of `reviewAgentsHost?.close()`, the chat bus leave and lease release, and `mcpR.** [`src/commands/shell.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/shell.ts), in the diff — On the full-screen shell's exit the new `await sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS)` is the first statement of the `finally`, ahead of `reviewAgentsHost?.close()`, the chat bus leave and lease release, and `mcpRuntime.close()`. On base those ran at once. The process has no SIGINT/SIGTERM/SIGHUP handler at that Fix: Run the cleanup first and the flush last in the full-screen `finally` (as the readline `finally` already does), and in the signal path start the flush alongside `sweepAll`/`closeMcp` under the existing cleanup timeout in
- **F-018. The flush also runs where no interactive session is ending.** [`src/commands/shell.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/shell.ts), in the diff — The flush also runs where no interactive session is ending. (a) When the full-screen shell cannot start and the run falls through to readline, the `finally` still awaits `sessionSync.flush(3000)` before the readline interface is created; `flush` calls `requestDrain` at once, so entries an earlier process left are uploa Fix: Skip the flush when `fallsThroughToReadline` is true (the readline `finally` flushes at the real exit), and start the sender inert, or without the start drain and exit flush, when the run is not interactive.
- **F-019. `keryx sessions list` now puts a 10-column SYNC cell between MODEL and TITLE in every row.** [`src/commands/sessions.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/sessions.ts), in the diff — `keryx sessions list` now puts a 10-column SYNC cell between MODEL and TITLE in every row. The title used to start at column 69 and now starts at column 79, for every user, including the default (sync off, cell always blank). A reader of the table by column offset breaks the way the repository's own test did (`line.sli Fix: Put SYNC after TITLE is not possible for a free-width last column, so either print the column only when at least one listed session has a state other than `none`, or narrow it and keep the trouble line as the detail.
- **F-020. The exit flush deadline is declared twice: here as a private constant and in src/commands/shell.ts as the exported `SESSION_SYNC_EXIT_FLUSH_MS`, with two doc comments.** [`src/commands/acp.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/acp.ts), in the diff — The exit flush deadline is declared twice: here as a private constant and in src/commands/shell.ts as the exported `SESSION_SYNC_EXIT_FLUSH_MS`, with two doc comments. acp.ts already imports from `./shell`. Only the shell copy is pinned by a test. Fix: Import the exported constant from `./shell` (or move it beside the sender and import it in both).
- **F-021. The test named `also after the standalone client rewrites it` does not run the standalone client's rewrite; it carries a copy of the two regular expressions from src/hub/client-main.ts:4.** [`src/hub/session-sync-mode.test.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/hub/session-sync-mode.test.ts), in the diff — The test named `also after the standalone client rewrites it` does not run the standalone client's rewrite; it carries a copy of the two regular expressions from src/hub/client-main.ts:4. A change to the rewrite there (a pattern that also swallows the new line) leaves this test green. Fix: Export the rewritten help from a module both client-main.ts and the test import (for example `STANDALONE_HUB_HELP` in client-command.ts), and assert on that.
- **F-022. The change adds second copies of rules that already have one home.** [`src/session/sync/upload-plan.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/upload-plan.ts), in the diff — The change adds second copies of rules that already have one home. (1) The metadata bounds: `BOUNDS` (title 2000, provider/model/head/parentSessionId 200, machineLabel/branch 500, projectPath 4096, remote 2000, time 64) restates the Hub's private `ID_MAX`, `LABEL_MAX`, `PATH_MAX`, `TITLE_MAX`, `TEXT_MAX` and the litera Fix: Export the bounds from src/hub/session-sync/contract.ts (the module both sides already share) and read them in requests.ts and upload-plan.ts; export `MODE_RANK` from uploader.ts; import the flush constant in acp.ts; exp
- **F-023. Four comments added by the change state something the code does not do.** [`src/session/sync/outbox.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/outbox.ts), in the diff — Four comments added by the change state something the code does not do. (1) outbox.ts: `failing` 'stops retrying'; the sender writes a capped `nextAttemptAt` for a failing entry and `drainOnce` sends it again when due (specification 7.1 says the same). (2) outbox.ts header: 'the single background sender and the turn ho Fix: Reword the four comments to what the code does: failing entries are retried at the capped interval; writers are every sender process and the command; the sender records nothing for a non-interactive run but still drains;
- **F-024. `keryx sessions list` now prints a 10-column SYNC field before TITLE for every checkout, including one that is not connected to a Hub or has sync off, where it is always blank.** [`src/commands/sessions.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/sessions.ts), in the diff — `keryx sessions list` now prints a 10-column SYNC field before TITLE for every checkout, including one that is not connected to a Hub or has sync off, where it is always blank. TITLE starts at column 79 instead of 69. Fix: Print the SYNC column only when at least one listed session has a state other than `none`, or place it after TITLE.
- **F-025. The reason and the one-line explanation of a problem state (failing, blocked, stopped) live only in the title attribute of a non-focusable span.** [`apps/desktop/src/session/SessionSyncStatus.tsx`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/apps/desktop/src/session/SessionSyncStatus.tsx), in the diff — The reason and the one-line explanation of a problem state (failing, blocked, stopped) live only in the title attribute of a non-focusable span. Keyboard and touch users never see what to do (for example set the token variable). Fix: Make the status focusable (tabIndex 0) with aria-label/aria-description carrying the message, or surface a problem state through the existing banner mechanism.
- **F-026. The tooltip shows keryx's message verbatim.** [`apps/desktop/src/session/sessionSync.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/apps/desktop/src/session/sessionSync.ts), in the diff — The tooltip shows keryx's message verbatim. That message is the terminal line from sessionSyncStatusText/sessionSyncStatusLine: it starts with 'Session sync: <state> (<reason>)' and holds markdown backticks around `keryx sessions sync`. The GUI shows both literally and repeats the state the label already says. Fix: Accept as the shared wording, or strip the 'Session sync: ' prefix and backticks in sessionSyncTitle; or have the server send a GUI-neutral message.
- **F-028. The rejection assertion is neither awaited nor returned, and the test goes on to start further runs of the same command on the same fixtures.** [`src/commands/sessions.sync.test.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/sessions.sync.test.ts), in the diff — The rejection assertion is neither awaited nor returned, and the test goes on to start further runs of the same command on the same fixtures. Fix: Write `await expect(...).rejects.toThrow(...)` in these places, so a failed assertion belongs to the test that made it.
- **F-029. setSessionSyncMode is an unlocked read-modify-write of the binding.** [`src/hub/connector.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/hub/connector.ts), in the diff — The command reads the trusted binding, spreads it and rewrites both copies with no lock. A concurrent `keryx hub sync`/`pull` that saves lastRevisionId/lastAppliedRevisionId between the read and the write has its update overwritten, and a concurrent writer can overwrite the mode. Fix: Take the same lock the other binding writers use, or re-read inside it, if one exists; otherwise accept and note.
- **F-030. The bare `keryx sessions sync` walks every queued session of the project strictly one after another and does not stop on an outcome that is the same for all of them (a Hub that does not answer, a token the Hub rejects, s.** [`src/commands/sessions-sync.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/sessions-sync.ts), in the diff — The bare `keryx sessions sync` walks every queued session of the project strictly one after another and does not stop on an outcome that is the same for all of them (a Hub that does not answer, a token the Hub rejects, sync disabled for the Hub). Fix: After a `blocked` outcome whose reason does not depend on the session (token-rejected, sync-disabled-hub, sync-disabled-project, personal-identity-required) or after a `failed` transport outcome, stop the loop and report
- **F-031. On SIGINT/SIGTERM/SIGHUP in the readline shell the bounded session-sync flush (up to 3 s) now runs inside `preserve`, which `makeSignalShutdown` awaits before `release()` (bus leave, lease release) and before the backgro.** [`src/commands/shell.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/shell.ts), in the diff — On SIGINT/SIGTERM/SIGHUP in the readline shell the bounded session-sync flush (up to 3 s) now runs inside `preserve`, which `makeSignalShutdown` awaits before `release()` (bus leave, lease release) and before the background-job sweep and MCP close. Fix: Either run the flush concurrently with the job sweep and MCP close (they are independent), or cap it lower on the signal path than the normal-exit 3 s.
- **F-033. uploadSession returns `failed` with code `busy` and retryable true when another process holds the session's upload lock.** [`src/session/sync/sender.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.ts), in the diff — uploadSession returns `failed` with code `busy` and retryable true when another process holds the session's upload lock. recordOutcome treats it like any retryable failure: attempts + 1, status `retrying`, and after OUTBOX_MAX_ATTEMPTS (5) `failing` with the capped 15 minute delay. Every process drains every entry (F-0 Fix: Do not count `busy` as an attempt: in recordOutcome leave the entry untouched (or set only a short nextAttemptAt) when outcome.code === 'busy'. Optionally let a process drain only entries whose session it opened, and lea
- **F-034. withTransportRetry resends a request up to twice with no delay between sends, and every outbox entry is tried independently, one after another, with no shared knowledge that the Hub just was unreachable.** [`src/session/sync/uploader.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/uploader.ts), in the diff — withTransportRetry resends a request up to twice with no delay between sends, and every outbox entry is tried independently, one after another, with no shared knowledge that the Hub just was unreachable. Each hop has its own 30 s timeout (HUB_SYNC_REQUEST_TIMEOUT_MS). Fix: Add a short pause with jitter between transport resends, and in drainOnce stop the pass (or skip the remaining entries of the same hub URL) after one transport failure, leaving the remaining entries for the next schedule
- **F-036. Each upload re-reads and re-redacts the whole session, canonicalizes and hashes every line, and then nextStep recomputes the acknowledged prefix digest from line 0 (decideArchiveUpload) on every step, plus prefixDigestAt.** [`src/session/sync/canonical.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/canonical.ts), in the diff — Each upload re-reads and re-redacts the whole session, canonicalizes and hashes every line, and then nextStep recomputes the acknowledged prefix digest from line 0 (decideArchiveUpload) on every step, plus prefixDigestAt(archive.canonical, from + count) in withLines for every request body. All of it is synchronous CPU  Fix: Cache the canonical lines and the running prefix digests of the serialized session between steps of one call (the uploader already holds `material`), compute the digests incrementally once, and let decideArchiveUpload ta
- **F-037. The T10 task description asks the pure text function to produce a line for `retrying` ("for `retrying`, `failing`, `blocked` and `stopped` a line naming the state and the reason") and a notice on every change of state.** [`.metaproject/flows/531-2026-12-07-hss-p2b-uploader/dispatch/T10.json`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/.metaproject/flows/531-2026-12-07-hss-p2b-uploader/dispatch/T10.json), in the diff — The T10 task description asks the pure text function to produce a line for `retrying` ("for `retrying`, `failing`, `blocked` and `stopped` a line naming the state and the reason") and a notice on every change of state. A constraint of the same dispatch says the shells print nothing for `retrying`. The two instructions  Fix: Leave as is (planning record) or note in the journal that the text function covers retrying for the ACP message while the shells filter it out.
- **F-038. `scheduleNext` waits until the earliest `nextAttemptAt` still ahead, with no upper bound.** [`src/session/sync/sender.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.ts), in the diff — `scheduleNext` waits until the earliest `nextAttemptAt` still ahead, with no upper bound. The backoff writes at most now + 15 min, but `nextAttemptAt` is a stored absolute time: if the clock moved backward after it was written (a wrong clock corrected later, a restored image), the entry holds a time far in the future.  Fix: Bound the wait to the backoff cap, and treat an entry whose `nextAttemptAt` is more than `OUTBOX_BACKOFF_CAP_MS` ahead of now as due: `const at = Math.min(Date.parse(...), nowMs + OUTBOX_BACKOFF_CAP_MS)` in both `isDue` 
- **F-039. `syncSession` documents "Never throws", and only the upload is inside the try.** [`src/session/sync/sender.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.ts), in the diff — `syncSession` documents "Never throws", and only the upload is inside the try. `recordOutcome` (outbox writes via `writeOwnerOnlyFileAtomic`, `unlinkIfPresent` which rethrows anything but ENOENT) runs outside it, so a full disk or a permission error in `<data dir>/sync/outbox` rejects `syncSession`. In the drain that a Fix: Wrap `recordOutcome` in the same fixed-message guard (return the upload outcome with `requeued: false` when recording throws), or correct the doc comment and catch in the command.
- **F-040. The comment on `OUTBOX_MAX_ATTEMPTS` says a `failing` entry is no longer retried.** [`src/session/sync/outbox.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/outbox.ts), in the diff — The comment on `OUTBOX_MAX_ATTEMPTS` says a `failing` entry is no longer retried. Specification 7.1 and the code say the opposite: a `failing` entry is tried again at the capped 15-minute interval (`recordOutcome` writes `nextAttemptAt` after `cappedDelayMs()`, `isDue` and `scheduleNext` honour it) and by the command. Fix: Reword: "... marks the entry `failing`; it is then retried only at the capped interval."
- **F-041. `fitCount` copies the tail of the size array on every call, and `appendStep` calls it twice per step (closing envelope, then partial envelope).** [`src/session/sync/upload-plan.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/upload-plan.ts), in the diff — `fitCount` copies the tail of the size array on every call, and `appendStep` calls it twice per step (closing envelope, then partial envelope). Fix: Iterate with an index from `from` instead of slicing: `for (let i = from; i < sizes.length; i += 1)`.
- **F-042. Every upload call, including the steady-state one after a single new turn, reads both session files whole, redacts every line to a fixed point, canonicalizes and hashes the whole archive and context, and `materialOf` run.** [`src/session/sync/uploader.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/uploader.ts), in the diff — Every upload call, including the steady-state one after a single new turn, reads both session files whole, redacts every line to a fixed point, canonicalizes and hashes the whole archive and context, and `materialOf` runs `JSON.stringify` on every line for its byte size, before the first request. Only the new tail is s Fix: Compare the session files' size and mtime (or a digest of the raw files) with a value saved next to the acknowledged counters and return `synced` with no work when nothing changed; or keep the serialized upload and its c
- **F-043. The PR body section 'Acceptance criteria (specification section 11)' maps specification criteria to tests, but the frozen flow criteria AC12 (shared digest vectors), AC13 (token never persisted or printed), AC15 (session.** [`.metaproject/flows/531-2026-12-07-hss-p2b-uploader/acceptance-criteria.md`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/.metaproject/flows/531-2026-12-07-hss-p2b-uploader/acceptance-criteria.md), in the diff — The PR body section 'Acceptance criteria (specification section 11)' maps specification criteria to tests, but the frozen flow criteria AC12 (shared digest vectors), AC13 (token never persisted or printed), AC15 (sessions sync/list CLI, SYNC column), AC16 (status indicator) and AC18 (import policy, packaging closure, n Fix: 
- **F-045. The PR body says 'Status indicator — shell notices, a `_keryx/session_sync` update on the shell profile, a title-bar label in the desktop client', and the diff adds `export const SESSION_SYNC = "_keryx/session_sync";` in.** [`docs/requirements/keryx-desktop-client/specification.md`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/docs/requirements/keryx-desktop-client/specification.md), in the diff — The PR body says 'Status indicator — shell notices, a `_keryx/session_sync` update on the shell profile, a title-bar label in the desktop client', and the diff adds `export const SESSION_SYNC = "_keryx/session_sync";` in apps/desktop/src/session/sessionSync.ts, a new extension the client reads from `initialize._meta.ke Fix: Add a short subsection after 3.9.5c for `_keryx/session_sync` with `{ sessionSync: { state, reason?, message? } }` and the seven states, pointing to the session sync guide, or state in specification 7.1 that the wire is 
- **F-046. The PR adds a shell-profile ACP extension, `_keryx/session_sync` (advertised in `initialize._meta.keryx.extensions`, with the payload `{ sessionSync: { state, reason?, message?.** [`src/acp/protocol.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/acp/protocol.ts), in the diff — The PR adds a shell-profile ACP extension, `_keryx/session_sync` (advertised in `initialize._meta.keryx.extensions`, with the payload `{ sessionSync: { state, reason?, message? } }`). PR body: "a `_keryx/session_sync` update on the shell profile". No document describes it: `keryx ctx rg session_sync docs apps` finds it Fix: Add a short section next to 3.9.5c in docs/requirements/keryx-desktop-client/specification.md (or in hub-session-sync specification 7.1 with a link from there) giving the method name, the payload, the seven states, and t
- **F-047. The PR adds `keryx sessions sync [<id>] [--json]` and a SYNC column and updates docs/docs/cli-reference.md, the user guide and the CLI usage text.** [`docs/docs/complete-setup-and-agent-workflows.md`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/docs/docs/complete-setup-and-agent-workflows.md), in the diff — The PR adds `keryx sessions sync [<id>] [--json]` and a SYNC column and updates docs/docs/cli-reference.md, the user guide and the CLI usage text. The command table of docs/docs/complete-setup-and-agent-workflows.md:769-771 lists `sessions list [--json]`, `fork` and `export` only, and describes `list` as "Sessions for  Fix: Add a `keryx sessions sync [<id>]` row to the table and mention the SYNC column in the `list` row; optionally widen the `sessions` group line in src/cli-registry.ts.
- **F-051. The notice prints `tokenEnv` straight from the stored binding.** [`src/hub/client-command.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/hub/client-command.ts), in the diff — The notice prints `tokenEnv` straight from the stored binding. `setSessionSyncMode` gates on `status()`, which validates `url`, `projectId` and `checkoutId` only; `binding()` is a bare `JSON.parse`. The sender validates the same field (`ENV_NAME` in `hubBindingResolver`, src/session/sync/sender.ts) and treats a non-mat Fix: Apply in `sessionSyncCommand` (or in `setSessionSyncMode`) the check the sender applies: default an absent `tokenEnv` to `KERYX_HUB_TOKEN`, require `/^[A-Za-z_][A-Za-z0-9_]*$/`, and refuse with the existing "Invalid Hub 
- **F-052. The file header says the token "is cut out of any text that did not originate here" and `scrubDetail` also bounds such text to 300 characters, but that applies only to `error.message`.** [`src/session/sync/hub-client.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/hub-client.ts), in the diff — The file header says the token "is cut out of any text that did not originate here" and `scrubDetail` also bounds such text to 300 characters, but that applies only to `error.message`. The tombstone's strings come from the Hub's answer unscrubbed and unbounded, and `deletedAt` is formatted into the stop message (`delet Fix: Accept `deletedAt` only when it is a short ISO timestamp (bounded length, timestamp pattern) and pass the other tombstone strings through the same scrub-and-bound helper, or narrow the header's sentence to what is done.
- **F-053. Every answer is read whole into memory before it is parsed, for metadata routes whose answers are a few hundred bytes (settings, receipt, session, error).** [`src/session/sync/hub-client.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/hub-client.ts), in the diff — Every answer is read whole into memory before it is parsed, for metadata routes whose answers are a few hundred bytes (settings, receipt, session, error). The only bound is the 30 s request timeout. The Hub is the trusted side and the binding admits only https or loopback, so nothing reaches this today; the client runs Fix: Read with a byte cap suited to the route (a small one for everything but the archive page) and turn an overrun into `HubSyncTransportError` with reason `invalid-response`.
- **F-054. sameSessionSync compares state, reason and message.** [`apps/desktop/src/session/sessionSync.test.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/apps/desktop/src/session/sessionSync.test.ts), in the diff — sameSessionSync compares state, reason and message. The test pins the state and the reason comparisons only. No fixture sends the same state and reason with a different message, so the `a.message === b.message` clause is unpinned. This is a mutant_candidate (drop that clause); it was not run (exec_budget_s 0), so this  Fix: Add to the test 'an unchanged report ... a new reason in the same state does': said(blocked, 's1', { state: 'blocked', reason: 'token-missing', message: 'new' }) must not be the same object, and shownView(...).sessionSyn
- **F-055. The adjacency assertion compares two lookups that can both be null.** [`apps/desktop/src/panels/SideTabs.dom.test.tsx`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/apps/desktop/src/panels/SideTabs.dom.test.tsx), in the diff — The adjacency assertion compares two lookups that can both be null. This test never asserts that .hub-share exists, and it also passes if the status span were the first child with the share control not drawn. The test claims 'beside the Team Hub switch' but only proves it when the share control is present. Fix: Assert `expect(document.querySelector('.hub-share')).not.toBeNull()` before the sibling check, or compare against the element: `expect(status?.previousElementSibling?.classList.contains('hub-share')).toBe(true)`.
- **F-056. The stylesheet test asserts the exact source text of two CSS rules, whitespace included.** [`apps/desktop/src/session/sessionSync.test.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/apps/desktop/src/session/sessionSync.test.ts), in the diff — The stylesheet test asserts the exact source text of two CSS rules, whitespace included. It pins formatting of the file, not what the user sees: reordering declarations, a shorthand, or adding a declaration fails it while the rendering is unchanged, and a changed token colour with identical text still passes. This is a Fix: Prefer asserting that the selectors exist (regex on `.session-sync-state.is-failing` and its siblings) and that the warn colour is set by them, or drop the test and rely on the existing token lint. If kept, loosen it to 
- **F-057. The ACP process wiring is pinned by no test: the sender start with dataDir and the observer, and the finally-block `await sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS); sessionSync.stop();`.** [`src/commands/acp.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/acp.ts), in the diff — The ACP process wiring is pinned by no test: the sender start with dataDir and the observer, and the finally-block `await sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS); sessionSync.stop();`. The shell got a `startSessionSync` seam and shell-session-sync.test.ts that fails when a flush is dropped; acpCommand has no such Fix: Add a `startSessionSync` seam to acpCommand's runtime (as ShellCommandRuntime has) and a recording-sender test asserting start, then flush:3000, then stop, and that onOutcome reaches the status feed.
- **F-058. Floating assertions: `expect(...).rejects` is not awaited here, in `expect(run).rejects.toThrow("the renderer failed");` in the same file, and in `expect(run(w, ws, "auto", ["--force"])).rejects.toThrow(/--force/);` in s.** [`src/commands/shell-session-sync.test.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/shell-session-sync.test.ts), in the diff — Floating assertions: `expect(...).rejects` is not awaited here, in `expect(run).rejects.toThrow("the renderer failed");` in the same file, and in `expect(run(w, ws, "auto", ["--force"])).rejects.toThrow(/--force/);` in src/commands/sessions.sync.test.ts (3 sites, found with `rejects.toThrow` over the two files). A mism Fix: Use `await expect(...).rejects.toThrow(...)` at all three sites.
- **F-059. Mutation candidate, not run (exec_budget_s is 0): delete the `rich.interactive === true` gate.** [`src/commands/shell.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/commands/shell.ts), in the diff — Mutation candidate, not run (exec_budget_s is 0): delete the `rich.interactive === true` gate. The readline-shell tests that reach the notice are the fall-through test (stdin is a TTY, so interactive) and a `--print` run in which no outcome is ever reported, so no fixture builds the non-interactive run with an outcome  Fix: In the `--print` test, call `options()?.onOutcome?.(ref, REFUSED)` after the turn signal and assert the notice text is absent from stdout.
- **F-060. Mutation candidate, not run: delete `if (!stopping)`.** [`src/acp/server.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/acp/server.ts), in the diff — Mutation candidate, not run: delete `if (!stopping)`. The test `after the connection ended nothing more is sent` ends the connection first, and `sessionSyncUpdates?.close()` then unsubscribes, so the listener is gone and the guard is never what stops the send. No fixture notes an outcome in the window after `stopping = Fix: Either drop the guard as redundant with close(), or pin it: note an outcome from inside a teardown that runs after `stopping` is set and assert no frame follows.
- **F-061. The 'data directory that cannot be written / resolver that throws' part asserts only falsy state (no wire traffic, no unhandled rejection) with no positive artifact that the failing path was entered.** [`src/session/sync/sender.test.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.test.ts), in the diff — The 'data directory that cannot be written / resolver that throws' part asserts only falsy state (no wire traffic, no unhandled rejection) with no positive artifact that the failing path was entered. Fix: Count calls of the throwing `resolveBinding` (expect it to be >= 1 after idle()), and assert the blocked enqueue was attempted for `broken` (e.g. a spy dataDir or an onOutcome/log hook), before the negative assertions.
- **F-062. The last assertion of the KERYX_SESSION_SYNC=off test pins the ambient environment set by src/lib/test-preload.ts, not behaviour of the unit under test.** [`src/session/sync/sender.test.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/sender.test.ts), in the diff — The last assertion of the KERYX_SESSION_SYNC=off test pins the ambient environment set by src/lib/test-preload.ts, not behaviour of the unit under test. Fix: Move the preload guarantee to a test of the preload (or drop it); keep the test about the sender's own switch.
- **F-063. The heartbeat test hard-codes the interval (10_000) and the stale age (5 minutes) instead of deriving them from the uploader's LOCK_HEARTBEAT_MS / LOCK_STALE_MS (uploader.ts:147-148).** [`src/session/sync/uploader.test.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/src/session/sync/uploader.test.ts), in the diff — The heartbeat test hard-codes the interval (10_000) and the stale age (5 minutes) instead of deriving them from the uploader's LOCK_HEARTBEAT_MS / LOCK_STALE_MS (uploader.ts:147-148). The test is correct today, but a deliberate change of either constant breaks it with an opaque assertion, and it pins the exact boundary Fix: Export the two constants (or a test-support accessor) and advance by LOCK_HEARTBEAT_MS, plant the lock at now - 2 * LOCK_STALE_MS.
- **F-064. The reason and the remedy for a problem state (failing, blocked, stopped) live only in the native title attribute of a non-focusable span.** [`apps/desktop/src/session/SessionSyncStatus.tsx`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/apps/desktop/src/session/SessionSyncStatus.tsx), in the diff — The reason and the remedy for a problem state (failing, blocked, stopped) live only in the native title attribute of a non-focusable span. The visible text is just 'Sync failing' / 'Sync blocked' / 'Sync stopped'. keryx's one-line message carries 'what to do', and the guide's blocked and stopped states each need a pers Fix: Surface the message for retrying/failing/blocked/stopped where it can be read without hover: an inline-banner with tone-warn like HubShareNotice (dismissible, role=status), or make the label a focusable button/popover th
- **F-066. The visible label does not name what is being synced or where: 'Synced', 'Sync pending', 'Sync failing'.** [`apps/desktop/src/session/sessionSync.ts`](https://github.com/MrCipherSmith/keryx/blob/9870d1f3f4e46dc2bacd802eaacacc708a390aa5/apps/desktop/src/session/sessionSync.ts), in the diff — The visible label does not name what is being synced or where: 'Synced', 'Sync pending', 'Sync failing'. It sits directly after the Team Hub share control, whose own state word reads 'Off' / shared. The title bar can read 'Off Synced', two unrelated Hub features side by side, and only the hover tooltip says the sync is Fix: Put the destination in the visible text, for example 'Hub sync pending', 'Hub synced', 'Hub sync failing', or add a small icon and aria-label that names the Team Hub. Keep the label in step with sessionSyncLabel and the 

</details>

### Questions

Held by the premise judge for the owner; none was answered in this round (unattended), so each stays held.

- **F-027 (minor, challenged).** The test pins the exact text of two CSS rules, including spacing and selector order. The desktop app's tests pin stylesheet rules as text in eight older files. Keep the new sync-label test in that shape, or loosen it?
- **F-032 (minor, challenged).** The two binding copies are written one after the other, not atomically together. The checkout's `.metaproject/hub.json` is a mirror no code reads; the trusted copy is written first. Leave the two writes as they are, or act on this?
- **F-035 (minor, owner-decision).** An outbox entry whose session directory no longer exists (or whose summary cannot be read) is recorded as `failing` with the capped delay and is retried forever; nothing removes it. The specification says a failing outbox entry stays. Should an entry whose session directory is gone (or that has failed for N days) be dropped instead?
- **F-044 (minor, owner-decision).** The 18 AC confirmations and signatures (acConfirmed AC1..AC18, 'signatures' array) each record the git user.email of the checkout: 36 occurrences of a personal GitHub noreply address, in a public repository. Flow 531's record holds the GitHub noreply address 36 times, as every earlier flow record does. Is that acceptable in this public repository?
- **F-048 (minor, challenged).** Test titles tag acceptance criteria with numbers the specification gives to other criteria. The test titles carry flow 531's criterion numbers, as tests across the repository do; the PR body uses specification section 11 numbers. Keep the flow numbers?
- **F-049 (minor, challenged).** The PR body maps criteria to this file by the numbering of specification section 11: `| AC-7 | sync-integration.test.ts (Hub database bytes) |`, `| AC-14 | ... The integration test titles carry flow 531's criterion numbers, as tests across the repository do. Keep them, or renumber to specification section 11?
- **F-050 (minor, challenged).** The PR body maps acceptance criteria to tests using specification section 11 numbering ('AC-15 | uploader.test.ts, upload-plan.test.ts', 'AC-27 | ... The uploader test headers carry flow 531's criterion numbers, as tests across the repository do. Keep them, or renumber to specification section 11?
- **F-065 (minor, challenged).** The status span is role="status" (a polite live region) for every state, including the routine ones. The sync label is a polite status for every state, like the Team Hub share label beside it. Keep that, or announce only the problem states?

<details><summary><b>Verified clean</b></summary>

- Token handling — the security lens read the token path in `hub-client.ts`, `sender.ts` and `uploader.ts`: the token is read from the environment at send time, is not written to the outbox, the sync state or an error message, and redirects are refused.
- Digests — `src/session/sync/canonical.ts` was compared with `src/hub/session-sync/contract.ts`; the shared fixture is read by a test on each side.
- PR body claims — the PR-contract lens checked the body's claims against all ten slices; the mismatches it found are filed as findings.

</details>

<details><summary><b>How this review was run</b></summary>

- **Workflow:** `review-orchestrator`, run inline in the session that wrote the change; severity per the canonical rubric of the skill.
- **Scope:** `origin/docs/hub-session-sync..9870d1f3f`, round 1, PR #1396, ten slices. Unchecked commits: none at the time of the round.
- **Models:** not recorded per reviewer (the drivers name the planned model; the host dispatched reviewers on Claude Sonnet 5.5 and the premise judge on Claude Opus 5.5).
- **Tools:** `keryx review start|slice|next|dispatch-check|verify-run|ledger build|chunks|ingest`; `gh pr checks` for CI state.
- **Skills:** the reviewer contracts under `.metaproject/skills/gdskills/review/`, each read by its reviewer from its payload.
- **Subagents:** 65 reviewer dispatches over ten slices (architecture, degradation, frontend, highload, layout, logic, performance, pr-contract, regression, security-code, testing-practices, ui-ux), one verifier pass, two premise passes, and the blast-radius chunk passes of `review-regression`.
- **Fallback:** every reviewer via `general-purpose` with its `SKILL.md` named in the payload, because the host has no native agent type for them.
- **Not run:** mutation pass — not run in this round. Operator cards (plan confirmation, premise decisions, completion) — no operator was present; the held findings stay held. Publication to GitHub — the operator's decision; nothing was posted.
- **Selection:** `--all`, defaults (unattended).
- **Verification:** annotate. Confirmed 12, refuted 0, unverifiable 1, unverified 103. Removed 0.
- **Stage counts:** pre-filter dropped: not recorded. Premise: upheld 58, downgraded 0, held 8. Retained 116.
- **Deviations:** the premise passes ran alongside the verifier pass, not after it; the first premise pass received claim and argument together. 22 reviewer results carried no `reviewer` field and were attributed from the name of their dispatch. The chunk passes read the files at the reviewed commit with `git show`, because the working tree had moved on to the fixes.
- **Context:** flow 531.
- **Follow-up file:** none.
- **Reviewed at:** 2026-12-07T21:46:36.097Z

</details>

```json keryx:findings
[
 {
  "id": "F-001",
  "severity": "blocker",
  "file": "src/commands/sessions.ts",
  "quote": "if (sub === \"sync\") {",
  "problem": "`keryx sessions sync` cannot be reached from the CLI. `main()` in src/cli.ts refuses any first subcommand of a group that `knownSubcommandsFor` does not list (`if (known !== undefined && sub !== undefined && !sub.startsWith(\"-\") && !known.includes(sub) && !privateServeCommand)` prints the unknown-command line, sets exit code 1 and returns before `route`). The table still reads `[\"sessions\", [\"list\", \"fork\", \"export\", \"path\", \"help\"]]` and the same for `session` (src/lib/group-subcommands.ts); the diff does not touch that file. The change adds the branch quoted here, the usage line `keryx sessions list|fork <id>|export <id>|path|sync [<id>]`, the help text and the user guide, all naming a command the router answers with \"unknown command\". The one dispatch test (`through \\`keryx sessions sync\\`: the subcommand is dispatched...` in src/commands/sessions.sync.test.ts) calls `sessionsCommand([\"sync\"])` directly, below the router, so it passes while the real command is refused.",
  "impact": "AC-27 (\"manual sends only on `keryx sessions sync`\") and the size-limit retry of AC-15 (`keryx sessions sync <id>`) have no reachable entry point: in `manual` mode nothing is ever sent, a `blocked` or `failing` session cannot be retried by the person, and every notice and help line that says \"`keryx sessions sync` tries again now\" points at a command that exits 1 with an unknown-command message. Blocker shape 4: the change claims work that cannot be invoked.",
  "suggested_fix": "Add `\"sync\"` to both the `sessions` and the `session` entries in src/lib/group-subcommands.ts, and add one test that goes through the router (run `cli.ts` with `sessions sync` in an unconnected temp checkout and expect the \"Session sync is off\" refusal, not the unknown-command line), or assert `knownSubcommandsFor(\"sessions\")` contains `sync` the way skills-remove.test.ts does for its subcommand.",
  "evidence": "consumer-trace, read not run. src/cli.ts:173-180 (the guard and its early return), src/lib/group-subcommands.ts:289-290 (no `sync`), `git diff --stat base..head -- src/lib/group-subcommands.ts src/cli.ts` lists neither file. refute: read src/cli.ts:144-183 for a bypass before the guard (only `--help` interception and the private `serve` pair); searched src/cli.test.ts, src/lib and the sessions tests for `sessions sync` through `main()` or a table assertion: none. Not run: exec budget is 0, so the refusal was not observed on a terminal.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "class_scope": {
   "sites": [
    "src/lib/group-subcommands.ts:289 (sessions: sync missing)",
    "src/lib/group-subcommands.ts:290 (session alias: sync missing)",
    "keryx hub session-sync (correct: `hub` has no entry in GROUP_SUBCOMMANDS, so the router does not check it)"
   ],
   "enumeration_method": "every subcommand the diff adds to a CLI group (USAGE_BODY and help text changes in the slice plus the PR body: `sessions sync`, `hub session-sync`) checked against GROUP_SUBCOMMANDS, the only table src/cli.ts:173 reads; `keryx ctx rg \"sessions|session\\\"\" src/lib/group-subcommands.ts` and `\"hub\"|session-sync` in the same file"
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-002",
  "severity": "major",
  "file": "src/session/sync/sender.ts",
  "quote": "if (binding.mode === \"auto\") this.scheduleDrain(this.drainDelayMs);",
  "problem": "The description and the guide say the desktop label shows the session's sync state (PR body: 'Status indicator — ... a title-bar label in the desktop client'; guide: 'The desktop app shows the state of a session as a label'; guide table: `pending` = 'History is waiting to be sent ... with `manual`, run `keryx sessions sync`', `synced` = 'The Hub holds everything the last completed turn produced'). The diff feeds the label only from `noteSessionSyncOutcome`, and that is called only from the sender's `onOutcome`, which fires only after an upload the same process made in `auto` mode. Recording a turn in the outbox notifies nobody. Trigger: checkout in `manual` mode, a session that was synced earlier is opened in the desktop app (session/load re-sends `synced`), the user sends a prompt and the turn completes. Outcome: the outbox entry is written (so `keryx sessions list` says `pending`), no `_keryx/session_sync` update is sent, and the title bar keeps `Synced` with the tooltip 'This session's history is copied to the Team Hub.' for the rest of the connection. The reverse also holds: a session loaded as `Sync pending` stays so after `keryx sessions sync` ran in a terminal. The same stale `Synced` is shown after the mode is set to `off` or under KERYX_SESSION_SYNC=off: the re-send derives `synced` from the sync-state file alone while new turns are no longer recorded at all.",
  "impact": "A person who turned sync on to have a copy off the machine reads `Synced` and the sentence that the history is copied, while the latest turns exist only locally and, in `manual` or `off`, nothing will send them. The indicator is wrong in the one mode where the person has to act for the upload to happen.",
  "suggested_fix": "Tell the feed when the records change, not only after an upload: call the status observer after `enqueueOutboxEntry` in `Sender.record` (both modes) and after the `removeOutboxEntry` for an `off`/unbound checkout in `drainOnce`, so `pending` and `none` reach the client. For changes made by another process (`keryx sessions sync` in a terminal) re-derive on the next turn-completed signal for the held session, or state in the guide and in the tooltip that the label is as of the last report. For `off`, either do not re-send `synced` when the checkout's mode is `off`, or word the tooltip as 'copied up to the last sync'.",
  "evidence": "Read, not run. Trace: turn completes in keryx acp shell profile -> src/acp/server.ts:3090 emits the turn-completed signal -> Sender.onSignal -> Sender.record (src/session/sync/sender.ts:449-462) enqueues and, for `manual`, returns; no observer call. Sender.report (sender.ts:532-540) is the only caller of onOutcome and is reached only from drainOnce after `if (binding.mode !== \"auto\") continue;` (sender.ts:524-528). onOutcome is sessionSyncOutcomeObserver (src/commands/acp.ts:520, src/commands/shell.ts:4147) -> noteSessionSyncOutcome (src/session/sync/status.ts:128) -> acpSessionSyncUpdates listener (src/acp/session-sync-status.ts:41-44) -> desktop reducer `case SESSION_SYNC` -> SessionSyncStatus -> sessionSyncTitle (apps/desktop/src/session/sessionSync.ts:63). Refute attempts: (1) another caller of the feed: `keryx ctx rg \"noteSessionSyncOutcome|sessionSyncOutcomeObserver|onOutcome\" src apps` (non-test) shows only status.ts (definition), sender.ts, commands/acp.ts:520 and commands/shell.ts:4147 for session sync; (2) a server-side send on turn end: `sessionSyncUpdates` is used in src/acp/server.ts only at 627 (creation), 3592 and 3634 (resend after session/load) and 3902 (close); (3) a client-side poll: the desktop reads the state only from the update (apps/desktop/src/session: reducer.ts, sessionSync.ts, SessionSyncStatus.tsx); (4) a stated reason: specification 7.1 and the PR body's 'Not verified' section name the acp wiring as typechecked only and say nothing about the label in `manual`; the comment in session-sync-status.ts says 'Every state is sent, `pending` and `synced` included'. The base has no indicator, so this is filed as the description disagreeing with the diff, not as a regression of base behaviour.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "class_scope": {
   "sites": [
    "src/session/sync/sender.ts:461 (turn recorded in the outbox, feed not told; `manual` never drains)",
    "src/session/sync/sender.ts:520 (entry removed for an off/unbound checkout, feed not told)",
    "src/session/sync/sender.ts:602 (KERYX_SESSION_SYNC=off: inert sender, no feed at all, re-send still answers from disk)",
    "src/session/sync/status.ts:58 (`synced` derived from the sync-state file alone, whatever the checkout's mode)",
    "src/acp/session-sync-status.ts:50 (re-send on session/load: the only update a `manual` session ever gets)",
    "src/commands/acp.ts:520 (the feed's only source in keryx acp)",
    "src/commands/shell.ts:4147 (the feed's only source in keryx shell; the shell notices are silent for pending, so no wrong text there)",
    "apps/desktop/src/session/sessionSync.ts:63 (the tooltip sentence that becomes false)",
    "docs/docs/guides/team-hub-session-sync.md (state table and 'The desktop app shows the state of a session as a label')"
   ],
   "enumeration_method": "Every place the two sync records change (enqueueOutboxEntry, removeOutboxEntry, recordOutboxBlocked, recordOutboxFailure, the uploader's state writes) was read in src/session/sync/sender.ts and compared with the callers of the feed found by `keryx ctx rg \"noteSessionSyncOutcome|sessionSyncOutcomeObserver|onOutcome\" src apps` (non-test) and the uses of `sessionSyncUpdates` in src/acp/server.ts; the desktop readers come from `keryx ctx rg \"sessionSync|SESSION_SYNC|session_sync\" apps/desktop/src`. Changes made by another process (`keryx sessions sync`) are a further member with no site in this process."
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-003",
  "severity": "major",
  "file": "src/hub/client-command.ts",
  "quote": "await sessionSyncCommand(rest, { cwd: process.cwd() });",
  "problem": "`keryx hub session-sync` looks the binding up for the current directory, while the code that actually syncs looks it up for the checkout root. In a subdirectory of a connected checkout whose mode is `auto`, `keryx hub session-sync` prints `Session sync: off` (no binding for that directory, and `sessionSyncMode()` maps that to `off`), although a shell started in the same subdirectory records and uploads its turns. `keryx hub session-sync off` from there fails with `not connected` instead of turning sync off.",
  "impact": "The command that answers \"is my history being uploaded from here?\" gives the wrong answer on a privacy setting, and the attempt to turn it off from the same place is refused with a message that says the checkout is not connected.",
  "suggested_fix": "Resolve the git top level before constructing the connector in `sessionSyncCommand` (`hubGit(cwd, [\"rev-parse\", \"--show-toplevel\"])` is available inside src/hub, falling back to cwd outside a repository), or at least print that this directory has no binding instead of `off` when `status.connection` is null. Add a test that runs the show and set paths from a subdirectory.",
  "evidence": "consumer-trace, read not run. src/hub/client-command.ts:64 passes process.cwd(); src/hub/connector.ts:118 keys the trusted binding by digest(cwd); connector.ts:155-156 returns `off` for a null connection. src/commands/sessions-sync.ts:124-130 resolves `resolveProjectRoot(cwd)` and passes it to hubBindingResolver; src/session/sync/sender.ts:76-88 states `projectPath` must be the checkout root. docs/docs/cli-reference.md:418 calls it the git top level. refute: the guide (team-hub-session-sync.md:49-52) tells the user to run `hub connect` at the top level, which covers connect, not the show path; the test `a checkout that is not connected refuses to set a mode` pins `off` for a directory with no binding, which is right for an unconnected checkout and wrong for a subdirectory of a connected one. Not verified: that the turn signal's `projectPath` is the git top level in every shell start (taken from the sender's own comment and the docs).",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "class_scope": {
   "sites": [
    "src/hub/client-command.ts:64 (process.cwd(), the defect)",
    "src/commands/sessions-sync.ts:124 (resolveProjectRoot, correct)",
    "src/session/sync/sender.ts:450 (signal.projectPath, checkout root by its contract)",
    "src/session/sync/sender.ts:513 (entry.projectPath, same)"
   ],
   "enumeration_method": "keryx ctx rg --all 'hubBindingResolver|startSessionSyncSender|checkoutRoot|sessionSyncMode\\(' src: every non-test reader of the session sync mode; 1 of 4 uses the current directory"
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-004",
  "severity": "major",
  "file": "src/hub/connector.ts",
  "quote": "await this.saveBinding({ ...binding, lastRevisionId: revision.id });",
  "problem": "The binding now carries a user setting, and its other writers still write back a copy read before their network calls. `submit` reads the binding, makes two Hub requests (a tracked-file snapshot of up to 20 MB), then saves `{ ...binding, lastRevisionId }`; `pull --apply` and `connect` have the same shape. A `keryx hub session-sync off` that lands while one of them is in flight is overwritten with the earlier mode. On the base branch the fields at risk were revision ids only.",
  "impact": "A user turns sync off, the command prints `Session sync: off`, and a concurrent submit, pull or connect in the same checkout silently restores `auto`: history keeps being uploaded after it was switched off. The window is the length of the other command's requests, so it needs two commands in one checkout at once (a second terminal, or an agent running `keryx hub submit`).",
  "suggested_fix": "Have every writer re-read the binding immediately before saving and change only its own field (a small `updateBinding(patch)` used by submit, pull, connect and setSessionSyncMode), or keep the mode out of the object those commands rewrite.",
  "evidence": "base-diff plus consumer-trace, read not run. src/hub/connector.ts:430 reads the binding, :431 and :447 are requests, :450 saves the stale copy; :533 read, :534-542 requests, :630 save; :215 read, :229 request, :236 save. setSessionSyncMode (:170-171) is the new writer. Base 9f6f352d: HubBinding has no sessionSync, so the same lost update could only drop lastRevisionId/lastAppliedRevisionId. refute: looked for a lock around the binding write, found acquireContextLock only in sync() (:367), which does not save the binding; saveBinding (:174-180) takes none.",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "class_scope": {
   "sites": [
    "src/hub/connector.ts:171 (setSessionSyncMode)",
    "src/hub/connector.ts:236 (connect)",
    "src/hub/connector.ts:450 (submit)",
    "src/hub/connector.ts:630 (pull)"
   ],
   "enumeration_method": "keryx ctx rg --all 'saveBinding\\(|hub\\.json|trustedBindingPath|HubBinding\\b' src excluding tests: four callers of saveBinding, the only writer of both binding copies; src/lib/hub-machine/context.ts overrides binding() and never saves"
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-005",
  "severity": "major",
  "file": "src/session/sync/sender.ts",
  "quote": "if (outcome.kind === \"failed\" && options.discardFailure?.() === true) return { outcome: total, requeued: false };",
  "problem": "Every exit path of `keryx shell` and `keryx acp` now awaits `sessionSync.flush(3000)`, and the flush drains the whole outbox of the data directory (every project, not the session being closed). When an `auto` checkout has a due entry and the Hub neither answers nor refuses within 3 s (dropped packets: VPN off, firewalled or sleeping host, slow proxy; also a first upload that takes longer than 3 s), the exit waits the full 3 s. Then `stop()` (or `process.exit` on the signal path) abandons the request, and the abandoned failure is discarded before `recordOutcome`, so no attempt is counted and no `nextAttemptAt` is written: the entry stays due, and the next process pays the same 3 s. A failure is only recorded after a request times out by itself, 30 s x 3 sends = 90 s into a drain, so a process that lives less than that never writes a backoff. On the base branch no exit waited on the network. The wait also applies to runs the sender is said to ignore: a `keryx shell --print` or piped run starts the sender (shell.ts, before mode selection) and flushes in the readline `finally`; its own session is `unattended` and is never recorded, so the flush there can only upload other sessions.",
  "impact": "With one unsent session of any `auto` checkout and a Hub that hangs, every shell exit on the machine, in any project, interactive or scripted, and every Ctrl-C of the readline shell, takes 3 s longer than on base, repeatedly, until some process stays alive about 90 s past its drain. On the signal path the session lease and bus presence are also held for those 3 s, because `release()` runs after `preserve`. Scripted `keryx shell --print` loops pay it per invocation.",
  "suggested_fix": "When the flush deadline passes with a request still unanswered, write the retry bookkeeping before abandoning (count the attempt, or at least set `nextAttemptAt`), so the next process finds the entry not due. Separately, do not drain on exit in a process whose run is not interactive (or flush only the sessions this process recorded), and correct the comment at the start site.",
  "evidence": "Read, not run. Trace: src/commands/shell.ts `const sessionSync = (runtime.startSessionSync ?? startSessionSyncSender)(...)` sits before mode selection; flush sites `await sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS)` in the full-screen `finally`, in `preserveThenFlushSessionSync` (the SIGINT/SIGTERM `preserve`, awaited before `release()` in `makeSignalShutdown`) and in the readline `finally` that also ends a `--print` run; src/commands/acp.ts the same in its `finally`. sender.ts: `flush` -> `settle` -> `requestDrain` -> `drainOnce` iterates `listOutboxEntries(this.deps.dataDir).entries` with no filter on project or session; `isDue` is true for an entry without `nextAttemptAt`; `syncSession(..., { discardFailure: () => this.halted })` returns before `recordOutcome` once halted. hub-client.ts `HUB_SYNC_REQUEST_TIMEOUT_MS = 30_000`, uploader.ts `TRANSPORT_RESENDS = 2`. Base: the same hunks are additions in `git diff 9f6f352d..9870d1f3 -- src/commands/shell.ts src/commands/acp.ts`; base `preserve` was `async () => { await finalizerBox.current?.(); }`. Refute: looked for a guard that skips the exit drain in a non-interactive run or when the entry belongs to another project: none (`flush` returns early only on `halted`; `startSessionSyncSender` is inert only for `KERYX_SESSION_SYNC=off`). Looked for a stated reason: specification 7.1 documents the 3 s bound and shell-session-sync.test.ts pins the flush for a one-prompt run, sender.test.ts pins that an abandoned request is not counted; each piece is deliberate, but neither text states the repeat without backoff or the wait in runs whose own session is never synced, and the comment at the start site says the sender 'ignores every run that is not interactive'. A refused or unresolvable connection fails fast and is recorded, so this does not trigger there.",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "class_scope": {
   "sites": [
    "src/commands/shell.ts: full-screen shell finally (`await sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS)` then `if (!fallsThroughToReadline) sessionSync.stop()`)",
    "src/commands/shell.ts: preserveThenFlushSessionSync, used as `preserve` of makeSignalShutdown (SIGINT/SIGTERM, no stop, process.exit)",
    "src/commands/shell.ts: readline finally (interactive, piped and --print runs)",
    "src/commands/acp.ts: acpCommand finally",
    "src/session/sync/sender.ts: syncSession discardFailure return",
    "src/session/sync/sender.ts: Sender.drainOnce (no project or session filter)"
   ],
   "enumeration_method": "`keryx ctx rg --all \"startSessionSyncSender|SESSION_SYNC_EXIT_FLUSH_MS|preserveThenFlushSessionSync|\\.flush\\(\" src` excluding tests and src/session/sync: two starters (shell.ts, acp.ts); then `keryx ctx rg --all \"sessionSync\\b|sessionSync\\.\" src/commands/shell.ts src/commands/acp.ts`: four flush sites, three stop sites. Every flush site waits; none records a backoff."
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-006",
  "severity": "major",
  "file": "src/tui/tui-shell.ts",
  "quote": "const stopSessionSyncNotices = subscribeSessionSyncNotices(() => liveSession.dir, (line) => { if (!destroyed) io.onSystem?.(`${line}\\n`); });",
  "problem": "The shell never prints the `Session sync: blocked|failing|stopped` line for the session it has open when that session's problem state was first reported to the process feed while the shell was not listening for it: before this subscription exists (it is made only after the startup picker and the held-session choice), or while another session was open. `noteSessionSyncOutcome` records the state in the process-wide `shown` map whether or not any listener took it, and drops every later outcome with the same state and reason, so the one notification is spent on nobody. Trigger: a session whose outbox entry is `blocked` (for example `token-missing` in a terminal without the token variable) from an earlier process and past its 15-minute `nextAttemptAt`; start `keryx shell`, pick that session in the startup picker (or start a new session and `/resume` it). The sender's start drain runs 1.5 s after start (`DEFAULT_START_DELAY_MS`), a missing token is refused without a request, the outcome is noted with no matching listener, and every later attempt returns the same state and reason. Outcome: the session is open, every turn stays unsent, and the shell says nothing for the life of the process. The mirror case also holds: a session noted `failing` while not open and opened later prints `Session sync: sent to the Hub` on recovery with no problem line before it. This is not a regression from the base branch (the base has no notices); it is the new feature not doing what the guide and the status test's own comment say.",
  "impact": "A person working in a session whose history is not reaching the Hub is not told, in the surface whose purpose is to tell them; they learn it only from `keryx sessions list`. The agent server does not have the gap: it sends the current state when a session is loaded (`resend`).",
  "suggested_fix": "When the shell subscribes, and each time it switches session (`applyOpened` in the TUI, the matching point in the readline REPL), read `sessionSyncStatus(dir)` once and print `sessionSyncStatusText(status)` when it is a notice state, the way `acpSessionSyncUpdates.resend` does. Then make the status test's `open = other.dir` step repeat the SAME reason instead of a new one, so it fails without the fix.",
  "evidence": "consumer-trace, read not run. src/commands/shell.ts: `const sessionSync = (runtime.startSessionSync ?? startSessionSyncSender)({ onOutcome: sessionSyncOutcomeObserver() });` starts the sender before any surface. src/session/sync/sender.ts: `start()` calls `this.scheduleDrain(this.startDelayMs)` with `DEFAULT_START_DELAY_MS = 1_500`; `drainOnce` walks every outbox entry of the data directory and calls `this.report(session, attempt.outcome)`; a blocked result is recorded with `nextAttemptAt: after(cappedDelayMs())`, so an entry from an earlier day is due. src/session/sync/status.ts `noteSessionSyncOutcome`: `if (status.state === (last?.state ?? \"none\") && status.reason === last?.reason) return;` after `shown.set(...)` ran unconditionally on the first report; `subscribeSessionSyncNotices` filters with `if (change.sessionDir !== sessionDir()) return;`. src/tui/tui-shell.ts subscribes only at the quoted line, after `hostStatus.markReady()` and the initial prompt, and `applyOpened` (`liveSession = opened.handle;`) reads no status. Blind test: src/session/sync/status.test.ts, the step commented `Another session's failure is not this shell's to print, until the shell has that session open.` sets `open = other.dir` and then records a failure with a DIFFERENT code (`not-found` after `transport`), the one input that prints; with the same code `printed` stays at 4. Refute: searched for any read of the current status in the shells (`keryx ctx rg 'sessionSyncStatus\\(|sessionSyncStatusText\\(|sessionSyncStatusLine\\('` over src and apps, tests excluded): only status.ts itself, src/acp/session-sync-status.ts (`resend`) and src/commands/sessions.ts (the listing); no shell site. Refute: the guide (docs/docs/guides/team-hub-session-sync.md, `The states you will see`) says the shell prints when the open session `turns` failing, blocked or stopped, which a strict reading limits to a change while open; the test comment and the agent server's `resend` show the intent is wider, and the orphan recovery line is wrong under either reading. Not shown by a run: how long the TUI takes to reach the subscription without a picker; the picker and `/resume` paths do not depend on it.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "class_scope": {
   "sites": [
    "src/tui/tui-shell.ts: subscribeSessionSyncNotices(() => liveSession.dir, ...) (no initial read; applyOpened reads none)",
    "src/commands/shell.ts: stopSessionSyncNotices = subscribeSessionSyncNotices(() => live?.dir, ...) (same shape, readline REPL)",
    "src/acp/session-sync-status.ts: acpSessionSyncUpdates (already correct: resend() sends the current state on session load)",
    "src/session/sync/status.test.ts: the `open = other.dir` step (cannot see the gap)"
   ],
   "enumeration_method": "keryx ctx rg 'subscribeSessionSyncNotices|subscribeSessionSyncStatus|noteSessionSyncOutcome|sessionSyncOutcomeObserver' over src and apps: three subscribers of the feed (two shells, the agent server), each read; chat-shell.ts has no subscriber."
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-007",
  "severity": "major",
  "file": "src/hub/connector.ts",
  "quote": "await this.saveBinding({ ...binding, lastRevisionId: revision.id });",
  "title": "Stale read-modify-write of hub.json can undo a session-sync mode change (turn-off reverted to auto)",
  "suggested_fix": "Serialise binding mutations with a lock (reuse acquireContextLock on a binding lock path) and make every save re-read the binding under the lock and patch only its own field (updateBinding(patch)), instead of writing a snapshot taken before network I/O. At minimum, submit/pull should patch lastRevisionId/lastAppliedRevisionId onto a fresh read.",
  "reviewer": "review-highload",
  "class_scope": {
   "sites": [
    "src/hub/connector.ts:171 (setSessionSyncMode)",
    "src/hub/connector.ts:236 (connect)",
    "src/hub/connector.ts:450 (submit)",
    "src/hub/connector.ts:630 (pull apply)"
   ],
   "enumeration_method": "keryx ctx rg --all for saveBinding in src/hub/connector.ts: 4 callers, all write a binding snapshot read earlier; none takes a lock; submit and pull hold the snapshot across Hub requests"
  },
  "evidence_kind": "probe",
  "problem": "Stale read-modify-write of hub.json can undo a session-sync mode change (turn-off reverted to auto)",
  "impact": "Not stated by the reviewer.",
  "evidence": "await this.saveBinding({ ...binding, lastRevisionId: revision.id });",
  "confidence": "medium"
 },
 {
  "id": "F-008",
  "severity": "major",
  "file": "src/session/sync/outbox.ts",
  "quote": "if (entry.revision === revision) return unlinkIfPresent(entryFile(sessionDir, dataDir));",
  "problem": "The outbox's header says the single background sender and the turn hook are the only writers, so read-modify-write on an entry is left unlocked. The outbox lives under the shared data directory, and every interactive keryx process starts its own sender (startSessionSyncSender) that drains ALL entries, not only its own sessions'. `keryx sessions sync` is a third writer. So several processes do check-then-act on one entry file: removeOutboxEntryIfUnchanged reads the entry, compares the revision, then unlinks; enqueueOutboxEntry, recordOutboxFailure and recordOutboxBlocked read the entry and then write it back whole. The revision check protects against an enqueue between the upload and the remove only inside one process; across processes it is a classic TOCTOU.",
  "impact": "Process A finishes uploading session S, reads the entry (revision R1 equals the one it started with). Between that read and the unlink, process B's turn hook enqueues S again (revision R2, newer turn). A then unlinks the R2 entry: the new turn is never uploaded until yet another turn of S arrives, and if S ends there its last turn stays unsynced with no pending marker (status shows `synced`). The same window lets a recordOutboxFailure from a draining process B overwrite a fresh enqueue with the old revision (read R1, enqueue writes R2, B writes R1 + attempts+1), after which A's removeOutboxEntryIfUnchanged(R1) succeeds and deletes the newer turn's marker. Trigger: two keryx sessions (or one session and `keryx sessions sync`) on one machine with the Hub in auto mode, one session's turn landing while another process is finishing or failing an upload of it. The window is short but this is exactly the concurrent-sessions case the lens treats as certain to happen, and the outcome is a lost update.",
  "suggested_fix": "Make the outbox's compare-and-write atomic across processes: take the shared file lock (withFileLock in lib/file-lock) per entry file around enqueue, recordOutboxFailure, recordOutboxBlocked and removeOutboxEntryIfUnchanged (a lock beside the entry, named from the same hash), or make the entry append-only with a monotonic revision and let the remover unlink only through a rename-then-verify step. If the lock is judged too heavy, at minimum re-read the revision after a write and requeue when it moved, and correct the header comment, which now states a premise (one writer) that the process model contradicts.",
  "evidence": "outbox.ts header: 'Read-modify-write on one entry is not locked: the single background sender and the turn hook are the only writers'. sender.ts startSessionSyncSender is called once per process and Sender.drainOnce iterates listOutboxEntries(...) for every entry regardless of which process queued it. src/commands/sessions-sync.ts is a further consumer (grep: outbox is used only by sender.ts, outbox.ts and sessions-sync.ts). removeOutboxEntryIfUnchanged: readOutboxEntry, compare, unlinkIfPresent as three separate steps.",
  "confidence": "medium",
  "reviewer": "review-highload",
  "class_scope": {
   "sites": [
    "src/session/sync/outbox.ts:enqueueOutboxEntry (read existing, write merged)",
    "src/session/sync/outbox.ts:recordOutboxFailure (read, write attempts+1)",
    "src/session/sync/outbox.ts:recordOutboxBlocked (read, write blocked)",
    "src/session/sync/outbox.ts:removeOutboxEntryIfUnchanged (read, compare, unlink or reset write)",
    "src/session/sync/sender.ts:recordOutcome (reads attempts, then recordOutboxFailure)"
   ],
   "enumeration_method": "read all of outbox.ts in the slice; every exported mutator begins with readOutboxEntry and ends in writeEntry or unlinkSync with no lock; `keryx ctx rg 'outbox' src --glob '!src/session/sync/**' -l` plus `rg 'removeOutboxEntry|listOutboxEntries' src --glob '!*.test.ts'` showed the only callers outside outbox.ts are sender.ts and commands/sessions-sync.ts"
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-009",
  "severity": "major",
  "file": "src/session/sync/sender.ts",
  "quote": "const connector = new HubConnector({ cwd: projectPath,",
  "problem": "The sender finds a checkout's binding with `new HubConnector({ cwd: session.projectPath })`. `projectPath` is `resolveProjectRoot(cwd)` at session creation (src/session/store.ts:665, src/session/paths.ts:19: the nearest ancestor holding `.git`). The binding file is keyed by `digest(resolve(cwd))` of the directory the command ran in (src/hub/connector.ts:116-118), and `keryx hub connect` / `keryx hub session-sync` pass `process.cwd()` unchanged (src/hub/client-command.ts:64, :102). When the person runs `keryx hub session-sync auto` (or connect) from a subdirectory of the repository, the mode is stored under the subdirectory's key, `status()` for the git root answers `connection: null`, `bindingOf` returns \"none\", `record()` writes no entry and `drainOnce` deletes any entry. The command printed `Session sync: auto` and showed the privacy notice, yet nothing is ever queued, sent or shown (status stays `none`, no shell notice).",
  "impact": "Silent wrong result on a named input: the explicitly chosen `auto` mode has no effect and no surface says so. History the person believes is being copied to the Hub is not.",
  "suggested_fix": "Make the two keys agree. Either resolve the project root in `hubCommand` before building the connector (so connect, session-sync and the resolver use `resolveProjectRoot(process.cwd())`), or have `hubBindingResolver` try `projectPath` and, when no binding exists there, fall back to the binding of the checkout root the connect ran in; at minimum make `keryx hub session-sync <mode>` refuse or warn when `resolve(cwd) !== resolveProjectRoot(cwd)`. Add a test that connects from `<root>/sub` and drives a session of `<root>`.",
  "evidence": "src/session/sync/sender.ts `hubBindingResolver` (diff slice-09); src/hub/connector.ts:116-118 (binding path = digest of resolved cwd); src/hub/client-command.ts:64 and :102 (`cwd: process.cwd()`); src/session/store.ts:665 and src/session/paths.ts:19-35 (project root = nearest `.git` ancestor). Not executed (read-only round): the chain is read from these lines at the head SHA.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "class_scope": {
   "sites": [
    "src/session/sync/sender.ts: hubBindingResolver (used by Sender.record and Sender.drainOnce through bindingOf)",
    "src/commands/sessions-sync.ts (the command resolves the binding through the same resolver)",
    "src/hub/client-command.ts:25-38 sessionSyncCommand (writes the mode under process.cwd())"
   ],
   "enumeration_method": "keryx ctx rg for `new HubConnector(` and `hubBindingResolver` under src (non-test): the sender resolver takes `projectPath` (git root), every command site takes `process.cwd()`; they agree only when the person runs the command at the repository root."
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-010",
  "severity": "major",
  "file": "src/tui/tui-shell.ts",
  "quote": "const stopSessionSyncNotices = subscribeSessionSyncNotices(() => liveSession.dir, (line) => { if (!destroyed) io.onSystem?.(`${line}\\n`); });",
  "problem": "The shell learns of a sync problem only from a change event that fires after this subscription exists and while `liveSession.dir` is the session the event is about. It never reads the current status of the session it opens. The feed deduplicates per session for the whole process (`noteSessionSyncOutcome`: `if (status.state === (last?.state ?? \"none\") && status.reason === last?.reason) return;`), and it records what it 'showed' even when no listener was subscribed or the listener filtered the event out. So a problem state recorded (a) before this line runs or (b) while another session was open is spent: the same state and reason for that session is never notified again in this process. (a) The sender is started in src/commands/shell.ts before any surface (`startSessionSyncSender({ onOutcome: sessionSyncOutcomeObserver() })`) and drains the entries an earlier process left after `DEFAULT_START_DELAY_MS = 1_500`; this subscription is made only after provider selection, the resume picker and the held-session choice, just before `await done`. (b) The drain uploads every due outbox entry of the data directory, not only the open session's, and the TUI reassigns `liveSession` on `/new`, `/clear` and resume (`liveSession = opened.handle;`).",
  "impact": "Named paths. 1) A session was left with a pending or blocked outbox entry by an earlier shell (offline exit, or token variable unset; a blocked entry is due again after the capped interval). `keryx shell` is started with the token still unset and the person spends more than 1.5 s in the resume picker before picking that session: the start drain attempts it, the outcome is `blocked (token-missing)`, the feed records it with no listener, and every later `blocked (token-missing)` outcome of that session is dropped as unchanged. The shell prints no `Session sync:` line for the whole process while nothing reaches the Hub. 2) Same start, but the Hub answers that the session was deleted: the state turns `stopped` before the subscription; after that `record()` writes no entry for a stopped session, so no outcome ever follows and the person keeps working in a session that will never sync, untold. 3) No timing needed: the shell has session A open, the start drain blocks or fails session B (the listener returns at `change.sessionDir !== sessionDir()`), the person resumes B in the same shell: B's unchanged problem is never printed. This contradicts the user guide ('The shell where a session is open also prints one line, starting `Session sync:`, when that session turns `failing`, `blocked` or `stopped`') and the doc comment of `subscribeSessionSyncNotices` ('a shell that switched sessions hears about the one it shows now'). The `keryx acp` surface does not have the gap: `acpSessionSyncUpdates.resend` reads `sessionSyncStatus` when a client loads a session.",
  "suggested_fix": "Give the shells the catch-up the agent server already has: when a session becomes the open one (after this subscription is made, and at each place `liveSession` is replaced by an opened or resumed session), read `sessionSyncStatus(liveSession.dir)` and print `sessionSyncStatusText(status)` when the state is `failing`, `blocked` or `stopped`. Putting it inside `subscribeSessionSyncNotices` (print the current problem line once on subscribe, and expose a `sessionOpened()` hook for a switch) fixes the readline shell at the same time. Subscribing earlier alone does not fix path 3. Add a test to src/session/sync/status.test.ts: note a blocked outcome for a session with no subscriber (and with a subscriber whose open session is another), then open that session and expect the line.",
  "evidence": "src/tui/tui-shell.ts: the subscription is the last statement before `try { await done; }`, after `hostStatus.markReady()` and the initial prompt. src/commands/shell.ts: `const sessionSync = (runtime.startSessionSync ?? startSessionSyncSender)({ onOutcome: sessionSyncOutcomeObserver() });` runs before the TUI is launched. src/session/sync/sender.ts: `start()` calls `this.scheduleDrain(this.startDelayMs)` with `DEFAULT_START_DELAY_MS = 1_500`; `drainOnce` iterates `listOutboxEntries(this.deps.dataDir).entries` (all sessions) and calls `this.report(session, attempt.outcome)`; `record()` returns early on `readSessionSyncState(signal.sessionDir)?.stopped !== undefined`. src/session/sync/status.ts: `noteSessionSyncOutcome` writes `shown.set(sessionDir, …)` before iterating listeners and returns early on an unchanged state and reason; `subscribeSessionSyncNotices` returns on `change.sessionDir !== sessionDir()`. src/session/sync/outbox.ts: `enqueueOutboxEntry` keeps `status`, `nextAttemptAt` and `lastError` of an existing entry, so a new turn does not produce a different state. src/acp/session-sync-status.ts: `resend` is the catch-up the shells lack. Read, not run: exec budget is 0.",
  "confidence": "high",
  "reviewer": "review-logic",
  "class_scope": {
   "sites": [
    "src/tui/tui-shell.ts (subscribeSessionSyncNotices before `await done`; no status read at open or at `liveSession = opened.handle`)",
    "src/commands/shell.ts (`if (rich.interactive === true) stopSessionSyncNotices = subscribeSessionSyncNotices(() => live?.dir, …)`; same gap in the readline shell)",
    "src/session/sync/status.ts (`subscribeSessionSyncNotices`: change-only, no current-status read; `noteSessionSyncOutcome`: process-wide dedupe recorded without regard to listeners)",
    "src/acp/session-sync-status.ts (already correct: `resend` reads the current status on session load)"
   ],
   "enumeration_method": "`keryx ctx rg --all -n \"subscribeSessionSyncNotices|sessionSyncOutcomeObserver|noteSessionSyncOutcome|startSessionSyncSender|subscribeSessionSyncStatus\\(\" src apps`: three production subscribers of the feed (tui-shell.ts, shell.ts, acp/session-sync-status.ts) and two production sender starts (shell.ts, acp.ts). Each subscriber was read for a read of `sessionSyncStatus` at session open: only the acp one has it. The desktop client reads the acp update and is covered by `resend`."
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-011",
  "severity": "major",
  "file": "src/session/sync/upload-plan.ts",
  "quote": "resultPrefixDigest: prefixDigestAt(archive.canonical, from + count),",
  "problem": "Each call of `nextStep` re-folds the archive prefix digest from line 0 with a synchronous sha256 per line, and does so twice. `decideArchiveUpload` (canonical.ts) runs `prefixDigestAt(canonicalLines, seq)` to compare with the acknowledged digest, and `withLines` then runs `prefixDigestAt(archive.canonical, from + count)` for `resultPrefixDigest`. `extendPrefixDigest` also re-hashes the full canonical text of every line (`lineDigest(canonical)`) plus a second small sha256 each time. `UploadRun.converge` calls `nextStep` once per request, so a session sent in k chunks (and each stale-expectation round) repeats both full passes: about 2*k*N line hashes. Nothing caches the digest of the prefix already acknowledged, although the receipt of the previous step returns exactly that digest (`ack.prefixDigest`) and the digest after `from + count` lines can be folded forward from it.",
  "impact": "All of it runs synchronously on the main thread of the interactive process (shell.ts and acp.ts start the sender in-process). Frequency: once per drain, which is queued 500 ms after every interactive turn in `auto` mode, so every turn pays at least the decide pass (N line hashes) plus the append pass (N + new lines), on top of the serializer's own `prefixDigest` pass. N goes up to the Hub default of 100,000 archive lines and the request cap is 8 MiB (contract.ts DEFAULT_MAX_ARCHIVE_LINES, DEFAULT_MAX_REQUEST_BYTES). First upload or a replace of a 100 MB session is about 13 chunks, so about 26 full-archive hash passes (~2.6 GB of sha256 input, seconds of a blocked event loop: typing, TUI render and ACP replies stall). Steady-state per turn on a 5-10 MB session is two to three extra full hash passes, tens of milliseconds blocked per turn. Reasoned counts, not a measurement.",
  "suggested_fix": "Fold forward instead of re-folding: in `appendStep`, compute `resultPrefixDigest` by extending `ack.prefixDigest` with the canonical lines [seq, seq+count) (`extendPrefixDigest` is already exported), which makes each chunk cost its own size. Let `nextStep` take the already verified decision instead of calling `decideArchiveUpload` each step: verify the prefix once per `uploadSession` call (or only after a refresh/stale adoption), and after a receipt trust the receipt's counters because the request carried `resultPrefixDigest` the Hub verified. For `replaceStep` the chunk after the first is likewise an append from the acknowledged digest. Optionally cache the line digests next to `canonical` so a second pass does not re-hash the line text.",
  "evidence": "canonical.ts: `decideArchiveUpload` -> `prefixDigestAt(canonicalLines, seq) !== acknowledged.prefixDigest`; `prefixDigestAt` loops `digest = extendPrefixDigest(digest, canonicalLines[index]!)` from EMPTY_PREFIX_DIGEST; `extendPrefixDigest` = `sha256Hex(`${prefix}\\n${lineDigest(canonical)}`)`. upload-plan.ts: `nextStep` -> `decideArchiveUpload(...)`, then `appendStep`/`replaceStep` -> `withLines` -> `prefixDigestAt(archive.canonical, from + count)`. uploader.ts: `converge` loop calls `nextStep` once per step. upload-serializer.ts also computes `prefixDigest(canonical)` once per `serializeSessionForUpload`. Callers enumerated with `keryx ctx rg` over src (non-test, non-hub): prefixDigestAt in upload-plan.ts and canonical.ts, prefixDigest in upload-serializer.ts; the tool's output was partial (11 of 16 matches shown), the three sites below are the ones read in the diff.",
  "confidence": "medium",
  "reviewer": "review-performance",
  "class_scope": {
   "sites": [
    "src/session/sync/canonical.ts:decideArchiveUpload (prefixDigestAt(canonicalLines, seq))",
    "src/session/sync/upload-plan.ts:withLines (prefixDigestAt(archive.canonical, from + count))",
    "src/session/sync/upload-serializer.ts:serializeSessionForUpload (prefixDigest(canonical))"
   ],
   "enumeration_method": "keryx ctx rg for prefixDigestAt|prefixDigest\\(|decideArchiveUpload over src excluding tests and src/hub; read the three call sites in slice-09. The ripgrep summary was partial (11 of 16), the remaining matches were in files outside this change or in tests."
  }
 },
 {
  "id": "F-012",
  "severity": "major",
  "file": "src/session/sync/sender.ts",
  "quote": "token: () => deps.env[binding.tokenEnv],",
  "problem": "The background sender drains the outbox entries of EVERY checkout under the data directory (`drainOnce` iterates `listOutboxEntries(this.deps.dataDir).entries` with no filter on the process's own checkout, and `start()` schedules that drain 1.5 s after start for \"entries an earlier process left behind\"). For each entry it resolves that entry's own binding (its Hub URL and its `tokenEnv` NAME) and then reads the token VALUE from the current process's environment. Nothing ties a token value to the Hub it was issued by. `keryx hub connect` writes the same default name, `KERYX_HUB_TOKEN`, into every binding (src/hub/connector.ts:224), so two checkouts bound to two different Hubs name the same variable. Trigger: checkout A is bound to Hub A and checkout B to Hub B, both with the default variable name and mode `auto`, the value set per terminal or per directory (direnv); B has an outbox entry left (a retry, a block, a turn queued just before exit). The person starts `keryx shell` or `keryx acp` in checkout A with Hub A's token exported. Outcome: the start drain picks B's entry, resolves B's binding and sends `GET <Hub B>/…/settings` with `Authorization: Bearer <Hub A's personal token>`.",
  "impact": "A personal Hub token is disclosed to a Hub it was not issued for. Attack vector: the operator of Hub B (or anything that logs request headers on it) reads the Authorization header of an ordinary sync request and holds a personal token for Hub A, which reads and writes that person's private synced sessions and the projects the token covers on Hub A. Without a hostile operator the visible outcome is still wrong: Hub B answers 401, B's sessions turn `blocked (token-rejected)` and the person is told to replace a token that is valid. `keryx sessions sync` does not have the defect: it works only on the current project with the current binding.",
  "suggested_fix": "Make the sender use the process environment only for the checkout(s) the process itself runs in: drain only entries whose `projectPath` resolves to the project root(s) this process signalled turns for (or whose resolved binding equals, by URL and project id, the binding of the process's own checkout), and leave every other entry for a process started in its own checkout or for `keryx sessions sync` there. Add a test with two bindings on two Hub origins that share a `tokenEnv` name and assert that no request to the second origin carries the first token.",
  "evidence": "src/session/sync/sender.ts: `for (const entry of listOutboxEntries(this.deps.dataDir).entries) {` in `drainOnce` (no project filter); `binding = await this.bindingOf(entry.projectPath);`; `uploadOnce` passes `token: () => deps.env[binding.tokenEnv]`; `sessionSyncUploadDeps` defaults `env` to `process.env`. src/commands/shell.ts:4147 and src/commands/acp.ts:518 start the sender with the default environment and resolver. src/hub/connector.ts:224 writes `tokenEnv: this.options.tokenEnv ?? \"KERYX_HUB_TOKEN\"` for every binding. src/session/sync/uploader.ts `runUpload` makes `projectSettings()` its first request, after `refusalFromState`, which compares the session's state with the entry's own binding and so passes. Not executed: exec budget is 0, the path was read, not run.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "class_scope": {
   "sites": [
    "src/session/sync/sender.ts (uploadOnce: token read for a binding other than the process's own checkout, reached from Sender.drainOnce)",
    "src/commands/sessions-sync.ts:130 (binding of the current project only; correct)",
    "src/hub/connector.ts:182 (binding of the connector's own cwd; correct)",
    "src/hub/work/cli.ts:111 (own binding; correct)",
    "src/tui/quick-start-command.ts:125 (own binding; correct)",
    "src/hub/mcp-bridge.ts:17 (explicit endpoint and variable; correct)"
   ],
   "enumeration_method": "keryx ctx rg --all -n \"tokenEnv|KERYX_HUB_TOKEN\" src --glob '!*.test.ts' --glob '!*.generated.ts' --glob '!*.test-support.ts' (44 matches, 10 files): every site that turns a variable name into a token value was read; only the sender resolves the name from a binding of a checkout other than the one the process runs in."
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-013",
  "severity": "major",
  "file": "src/session/sync/sender.ts",
  "quote": "const stated = runMode === undefined || runMode === \"interactive\" ? runMode : \"unattended\";",
  "problem": "`storedSessionRunKind` is the send-time guard that keeps unattended sessions on the machine (\"read again at send time: an outbox entry is only an identifier\"). It recognises an unattended run only by `runMode` in `summary.json`, and no production code writes that field: `createSession` (src/session/store.ts:656) takes no run mode and builds a summary without one, and the only non-test mentions of the summary's `runMode` are its type, its parser (store.ts:54, 382), `signal.ts` and this guard. A summary without the field reads as `interactive`. Sessions of non-interactive runs do exist in the same store: the readline shell persists a session for a `--print` one-shot prompt and for piped input and emits its signal with `interactive: false` (src/commands/shell.ts:2681, 5152). Trigger: `keryx sessions sync <id>` with the id of such a session, in a checkout whose mode is `manual` or `auto`. Outcome: `syncSession` does not refuse it and its history is uploaded. The tests that cover the refusal add the field by hand (`patchSummary(…, { runMode: \"unattended\" })`), and the helper's comment in this slice says it writes the summary \"as an unattended run's writer leaves it\"; there is no such writer.",
  "impact": "History the specification and the user guide say never leaves the machine is sent to the Hub (specification AC-28: unattended, scheduled and external-agent run sessions are never uploaded; 7.1: \"refused in every mode\"; guide: sync does not \"upload a session of an unattended run\"). No attacker is needed and none is claimed: the person names the session, and the refusal they were promised does not happen. The background path is not affected (a non-interactive signal writes no outbox entry), and external-agent records are refused correctly through the `acp:` provider prefix.",
  "suggested_fix": "Give the guard something real to read. Either record the run kind in the summary where the session is created or first persisted (the readline shell when `interactive !== true`, and any other unattended creator), or record interactivity positively (an interactive surface stamps the summary, and `keryx sessions sync <id>` refuses a session that carries no such stamp and was never queued by an interactive turn). Replace the hand-patched summaries in the refusal tests with a session produced by the real non-interactive path.",
  "evidence": "keryx ctx rg --all -n \"runMode\" src --glob '!*.test.ts': for the session summary only src/session/store.ts:54 (type), :382 (parser), src/session/sync/signal.ts:56/60, src/session/sync/sender.ts:124-127; no writer. keryx ctx rg --all -n '\"unattended\"' src (non-test): no summary writer among 27 matches. src/session/store.ts:656-699 `createSession` writes no `runMode`. src/commands/shell.ts:5152 `isInteractiveReplRun` and :2681 `emitSessionSyncSignal({ …, interactive: rich.interactive === true })` show a persisted session for a non-interactive run. src/commands/sessions-sync.ts:174-184 sends a session found by id through `syncSession`. Tests: sender.test.ts:263/737, sessions.sync.test.ts:360, sync-integration.test.ts:928 patch the field in. Not executed (exec budget 0). Scheduled and trigger-dispatched runs were not traced to a session creator; the proven path is the readline shell's one-shot and piped runs.",
  "confidence": "high",
  "reviewer": "review-security-code",
  "class_scope": {
   "sites": [
    "src/session/sync/sender.ts storedSessionRunKind (the only send-time reader of the marker)",
    "src/session/store.ts:656 createSession (writes no runMode)",
    "src/commands/shell.ts:924 and :2521 (create sessions for interactive and non-interactive readline runs alike, no marker)",
    "src/session/issues/issue-session.ts:112 (no marker)",
    "src/harness/external/acp-run.ts:332 and write-run.ts:435 (marked through the acp: provider prefix; correct)",
    "src/session/sync/sender.test-support.ts patchSummary (the only writer of runMode, test-only)"
   ],
   "enumeration_method": "keryx ctx rg --all -n \"runMode\" src --glob '!*.test.ts' and keryx ctx rg --all -n \"createSession\\(\" src --glob '!*.test.ts' --glob '!*.test-support.ts' (14 matches, 10 files): every creator of a store session was checked for a run-mode marker."
  },
  "evidence_kind": "probe"
 },
 {
  "id": "F-014",
  "severity": "minor",
  "file": "src/session/sync/canonical.ts",
  "quote": "export const EMPTY_PREFIX_DIGEST: string = sha256Hex(\"keryx-synced-session-archive-v1\");",
  "problem": "The protocol's digest definition (canonical line, line digest, prefix digest chaining, the two seed strings) is written twice: once in src/hub/session-sync/contract.ts (canonicalLine, lineDigest, extendPrefixDigest) and again here. The header of canonical.ts justifies this with 'This module does not import the Hub', but hub-client.ts and upload-plan.ts in the same directory already import the Hub's contract module, which depends on node:crypto alone. The stated reason for the copy therefore does not hold, and the two copies are kept equal only by digest-vectors.fixture.json and a test on each side.",
  "impact": "A change to the protocol's digest (a new seed, a new canonical rule) has to be made in two places; a divergence is caught by the vectors test, not by the compiler. Cost lands on the next editor of the protocol, not on a current behaviour.",
  "suggested_fix": "Either reuse the contract's functions from canonical.ts (the session-side variant works on the already-computed canonical string, so it can call `extendPrefixDigestWith` and export the two seeds from the contract), or correct the header to say why the copy is kept (for example, that the contract may move to a package of its own) and keep the vectors test as the guard.",
  "evidence": "canonical.ts header lines 13-19 of the diff; contract.ts exports canonicalLine, lineDigest, extendPrefixDigestWith, extendPrefixDigest (src/hub/session-sync/contract.ts:388-400, found with keryx ctx rg); hub-client.ts and upload-plan.ts import from '../../hub/session-sync/contract'.",
  "confidence": "medium",
  "reviewer": "review-architecture"
 },
 {
  "id": "F-015",
  "severity": "minor",
  "file": "src/session/sync/sender.ts",
  "quote": "const DEFAULT_TOKEN_ENV = \"KERYX_HUB_TOKEN\";",
  "problem": "hubBindingResolver re-derives the token variable of a binding: the default name and the name pattern `/^[A-Za-z_][A-Za-z0-9_]*$/` are written again here, beside `HubConnector`, which owns the binding. The same default and pattern already sit in src/hub/connector.ts (lines 182 and 224), src/hub/mcp-bridge.ts (15-16) and src/hub/work/cli.ts (111-112); this makes a fourth set.",
  "impact": "A change to the default variable or to what a valid name is must be made in four places; one that is missed makes session sync read a different variable than `keryx hub connect` and the MCP bridge do, and the person sees 'token missing' with the right variable set.",
  "suggested_fix": "Export one `resolveTokenEnvName(binding)` (default plus validation) from src/hub/connector.ts, next to `readSessionSyncMode`, and call it here.",
  "evidence": "keryx ctx rg 'KERYX_HUB_TOKEN|tokenEnv|A-Za-z_\\]\\[A-Za-z0-9_' src/hub: connector.ts:182,224; mcp-bridge.ts:15-16; work/cli.ts:111-112. Sender site: `ENV_NAME` and `DEFAULT_TOKEN_ENV` in the diff.",
  "confidence": "high",
  "reviewer": "review-architecture"
 },
 {
  "id": "F-016",
  "severity": "minor",
  "file": "src/acp/session-sync-status.test.ts",
  "quote": "enqueueOutboxEntry(held.ref, w.dataDir);\n      w.note(held);\n      recordOutboxFailure(held.dir, \"retrying\", { code: \"transport\", message: \"The Hub did not answer.\", nextAttemptAt: LATER }, w.dataDir);",
  "problem": "The test 'every state is sent, the quiet ones too: pending and synced ...' calls the outcome observer by hand right after `enqueueOutboxEntry`. In production nothing calls the observer after an enqueue: the sender reports only after an upload (src/session/sync/sender.ts:526-528). The test therefore proves the listener forwards `pending` when told, and cannot fail on the fact that a recorded turn is never told (F-001). The desktop reducer test in this slice (apps/desktop/src/session/sessionSync.test.ts) likewise feeds `pending` updates directly.",
  "impact": "The suite is green while `pending` after a turn never reaches a client; a later change to the sender's reporting has no test that would notice either way.",
  "suggested_fix": "Add one test that goes through the real sender: start `startSessionSyncSender` with `onOutcome: sessionSyncOutcomeObserver(dataDir)` and a `manual` binding, emit a turn-completed signal for a held session and assert the `_keryx/session_sync` update the client gets (after F-001 is fixed: `pending`).",
  "evidence": "Read, not run: src/acp/session-sync-status.test.ts world().note is `sessionSyncOutcomeObserver(dataDir)(held.ref)` and is the only way the tests of that file raise a change; src/session/sync/sender.ts:532-540 is the only production caller of the observer.",
  "confidence": "high",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-017",
  "severity": "minor",
  "file": "src/commands/shell.ts",
  "quote": "if (!fallsThroughToReadline) sessionSync.stop();",
  "problem": "On the full-screen shell's exit the new `await sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS)` is the first statement of the `finally`, ahead of `reviewAgentsHost?.close()`, the chat bus leave and lease release, and `mcpRuntime.close()`. On base those ran at once. The process has no SIGINT/SIGTERM/SIGHUP handler at that point (they are registered only further down, for the readline shell), so for up to 3 s the shell has left the alternate screen, looks hung, and a Ctrl-C or a closed terminal window ends it before any of that cleanup runs. The signal path has the same order: `preserveThenFlushSessionSync` puts the flush inside `preserve`, which `makeSignalShutdown` awaits before `sweepAll()` and `closeMcp()`, and a second signal after one second exits without either. The readline `finally` has the right order (MCP closed, then the flush).",
  "impact": "Only for a checkout in `auto` mode whose Hub does not answer within the deadline: exit is held up to 3 s with MCP server children, the review-agents host and the chat lease still alive, and an impatient second signal skips their teardown. A user with sync off pays a directory listing.",
  "suggested_fix": "Run the cleanup first and the flush last in the full-screen `finally` (as the readline `finally` already does), and in the signal path start the flush alongside `sweepAll`/`closeMcp` under the existing cleanup timeout instead of in front of them.",
  "evidence": "base-diff: the slice shows the two added lines placed before `reviewAgentsSessionOpen = false;` in the `finally`, and `preserve: async () => { await finalizerBox.current?.(); }` replaced by `preserveThenFlushSessionSync(...)`. Handlers: `keryx ctx rg \"process\\.(on|once)\\(\" src/commands/shell.ts src/tui/tui-shell.ts` returns only the `exit` debug hook and the three readline registrations at shell.ts:4764-4770. The tests in shell-session-sync.test.ts pin `[\"start\", \"ui-returned\", \"flush:3000\", \"stop\"]` and do not record the cleanup, so they cannot see the order. Not run.",
  "confidence": "medium",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-018",
  "severity": "minor",
  "file": "src/commands/shell.ts",
  "quote": "fallsThroughToReadline = true;",
  "problem": "The flush also runs where no interactive session is ending. (a) When the full-screen shell cannot start and the run falls through to readline, the `finally` still awaits `sessionSync.flush(3000)` before the readline interface is created; `flush` calls `requestDrain` at once, so entries an earlier process left are uploaded, for every project in the outbox, before the prompt appears. On an install without the optional renderer that is every start. (b) A `--print` run starts the same sender; its own turns are not recorded, but the start drain and the exit flush still upload other sessions' due entries and hold the one-shot's exit up to 3 s. The comment at the start site says the sender \"ignores every run that is not interactive\", which is true of recording only.",
  "impact": "Start-up of the fallback shell and exit of scripted `keryx shell --print` calls can wait up to 3 s on a slow Hub, in `auto` checkouts with due entries. On base neither path made a request.",
  "suggested_fix": "Skip the flush when `fallsThroughToReadline` is true (the readline `finally` flushes at the real exit), and start the sender inert, or without the start drain and exit flush, when the run is not interactive.",
  "evidence": "consumer-trace, read not run: src/session/sync/sender.ts `flush` -> `settle` -> `requestDrain` -> `drainOnce` iterates `listOutboxEntries(this.deps.dataDir).entries` with no project or run-kind filter; `onSignal` is the only place `runKind` is checked. shell.ts: the sender is started before the surface is chosen, and the readline `finally` flushes for `--print` too (test `readline shell, one prompt` pins exactly that).",
  "confidence": "medium",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-019",
  "severity": "minor",
  "file": "src/commands/sessions.ts",
  "quote": "pad(sync.state === \"none\" ? \"\" : sync.state, 10) +",
  "problem": "`keryx sessions list` now puts a 10-column SYNC cell between MODEL and TITLE in every row. The title used to start at column 69 and now starts at column 79, for every user, including the default (sync off, cell always blank). A reader of the table by column offset breaks the way the repository's own test did (`line.slice(69)` had to become `line.slice(79)`).",
  "impact": "On an 80-column terminal the title wraps after one character instead of eleven, and any script cutting the table by position reads the wrong field. `--json` is unaffected (a key was added).",
  "suggested_fix": "Put SYNC after TITLE is not possible for a free-width last column, so either print the column only when at least one listed session has a state other than `none`, or narrow it and keep the trouble line as the detail.",
  "evidence": "base-diff: base header `pad(\"ID\", 10) + pad(\"UPDATED\", 22) + pad(\"MSGS\", 6) + pad(\"LIVE\", 7) + pad(\"MODEL\", 24) + \"TITLE\"`, head adds `pad(\"SYNC\", 10)`; sessions.fork.test.ts changed 69 to 79 in the same diff. No other parser of the table was found in src, apps or scripts (`keryx ctx rg \"sessions list\"`).",
  "confidence": "high",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-020",
  "severity": "minor",
  "file": "src/commands/acp.ts",
  "quote": "const SESSION_SYNC_EXIT_FLUSH_MS = 3_000;",
  "problem": "The exit flush deadline is declared twice: here as a private constant and in src/commands/shell.ts as the exported `SESSION_SYNC_EXIT_FLUSH_MS`, with two doc comments. acp.ts already imports from `./shell`. Only the shell copy is pinned by a test.",
  "impact": "A change of the deadline in one place leaves the agent server on the old value with nothing failing.",
  "suggested_fix": "Import the exported constant from `./shell` (or move it beside the sender and import it in both).",
  "evidence": "base-diff: both declarations are added by this slice; `import { GRANT_REFRESH_TIMEOUT_MS, realMakeProvider, resolveTuiStartup, withSavedBaseUrls } from \"./shell\";` is already in acp.ts.",
  "confidence": "high",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-021",
  "severity": "minor",
  "file": "src/hub/session-sync-mode.test.ts",
  "quote": "const standalone = HUB_HELP.replace(/^ {2}serve.*\\n/m, \"\").replace(/^ {2}import.*\\n(?: {8,}.*\\n)?/m, \"\");",
  "problem": "The test named `also after the standalone client rewrites it` does not run the standalone client's rewrite; it carries a copy of the two regular expressions from src/hub/client-main.ts:4. A change to the rewrite there (a pattern that also swallows the new line) leaves this test green.",
  "impact": "The claim in the test's name is not what it checks; the next edit of client-main.ts has to know to update a second copy.",
  "suggested_fix": "Export the rewritten help from a module both client-main.ts and the test import (for example `STANDALONE_HUB_HELP` in client-command.ts), and assert on that.",
  "evidence": "base-diff, read not run. keryx ctx rg 'serve\\.\\*' src lists exactly two sites: src/hub/client-main.ts:4 and src/hub/session-sync-mode.test.ts:180. client-main.ts runs hubCommand at import, so the test cannot import it as written.",
  "confidence": "high",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-022",
  "severity": "minor",
  "file": "src/session/sync/upload-plan.ts",
  "quote": "const BOUNDS = {",
  "problem": "The change adds second copies of rules that already have one home. (1) The metadata bounds: `BOUNDS` (title 2000, provider/model/head/parentSessionId 200, machineLabel/branch 500, projectPath 4096, remote 2000, time 64) restates the Hub's private `ID_MAX`, `LABEL_MAX`, `PATH_MAX`, `TITLE_MAX`, `TEXT_MAX` and the literal 64 in src/hub/session-sync/requests.ts; the two agree today and nothing ties them. (2) `MODE_RANK` is declared identically in sender.ts and uploader.ts. (3) `SESSION_SYNC_EXIT_FLUSH_MS = 3_000` is exported from shell.ts and declared again in acp.ts. (4) The default token variable `KERYX_HUB_TOKEN` is a new literal in sender.ts (`DEFAULT_TOKEN_ENV`) and inside a sentence in status.ts, beside the two literals connector.ts already had.",
  "impact": "A Hub bound that moves makes the client clip too little; the create or the closing append is then refused as `invalid-request`, which the client records as a non-retryable failure, and the session never syncs. Nothing fails at build time when the copies drift.",
  "suggested_fix": "Export the bounds from src/hub/session-sync/contract.ts (the module both sides already share) and read them in requests.ts and upload-plan.ts; export `MODE_RANK` from uploader.ts; import the flush constant in acp.ts; export the default token variable name from connector.ts.",
  "evidence": "Read both sides at head: upload-plan.ts `BOUNDS`, requests.ts `parseMeta`/`parseCreate` with `ID_MAX = 200`, `LABEL_MAX = 500`, `PATH_MAX = 4096`, `TITLE_MAX = 2000`, `TEXT_MAX = 2000`. Field by field the bounds are the same (title, provider, model, createdAt, updatedAt, parentSessionId, git.remote, git.branch, git.head, machineLabel, projectPath), so there is no behaviour difference today. On base requests.ts held the only copy; upload-plan.ts, sender.ts, uploader.ts and status.ts are new files in this change.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "class_scope": {
   "sites": [
    "src/session/sync/upload-plan.ts: BOUNDS",
    "src/hub/session-sync/requests.ts: ID_MAX, LABEL_MAX, PATH_MAX, TITLE_MAX, TEXT_MAX",
    "src/session/sync/sender.ts: MODE_RANK",
    "src/session/sync/uploader.ts: MODE_RANK",
    "src/commands/shell.ts: SESSION_SYNC_EXIT_FLUSH_MS",
    "src/commands/acp.ts: SESSION_SYNC_EXIT_FLUSH_MS",
    "src/session/sync/sender.ts: DEFAULT_TOKEN_ENV",
    "src/session/sync/status.ts: UNNAMED_TOKEN_ENV"
   ],
   "enumeration_method": "read of every constant declared in the slice's files against `keryx ctx rg` for the same value or name in src/hub/session-sync/requests.ts, src/hub/connector.ts, src/commands/shell.ts and src/commands/acp.ts"
  }
 },
 {
  "id": "F-023",
  "severity": "minor",
  "file": "src/session/sync/outbox.ts",
  "quote": "/** After this many failed attempts a caller marks the entry `failing` and stops retrying. */",
  "problem": "Four comments added by the change state something the code does not do. (1) outbox.ts: `failing` 'stops retrying'; the sender writes a capped `nextAttemptAt` for a failing entry and `drainOnce` sends it again when due (specification 7.1 says the same). (2) outbox.ts header: 'the single background sender and the turn hook are the only writers'; there is one sender per process, so several shells, `keryx acp` and `keryx sessions sync` all write the same entry files without a lock. (3) shell.ts at the sender start: 'It ignores every run that is not interactive'; such a run still drains and flushes (F-001). (4) uploader.ts header, step 5: the sentence breaks off ('or nothing. The' followed by '(`upload-plan.ts`). The loop performs it').",
  "impact": "The next person who changes the retry rule or the outbox writes reads a single-writer, stop-on-failing design that is not the one in the code; the unlocked read-modify-write is safe only by the revision check, and the comment hides that it is cross-process.",
  "suggested_fix": "Reword the four comments to what the code does: failing entries are retried at the capped interval; writers are every sender process and the command; the sender records nothing for a non-interactive run but still drains; restore the broken sentence.",
  "evidence": "Read: sender.ts `recordOutcome` writes `recordOutboxFailure(sessionDir, \"failing\", { ..., nextAttemptAt: after(cappedDelayMs()) }, ...)` and `drainOnce` skips an entry only by `isDue`; `startSessionSyncSender` is called in src/commands/shell.ts and src/commands/acp.ts, and src/commands/sessions-sync.ts calls `syncSession` in a third process; uploader.ts header lines around 'Converge.'.",
  "confidence": "high",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-024",
  "severity": "minor",
  "file": "src/commands/sessions.ts",
  "quote": "pad(\"ID\", 10) + pad(\"UPDATED\", 22) + pad(\"MSGS\", 6) + pad(\"LIVE\", 7) + pad(\"MODEL\", 24) + pad(\"SYNC\", 10) + \"TITLE\",",
  "problem": "`keryx sessions list` now prints a 10-column SYNC field before TITLE for every checkout, including one that is not connected to a Hub or has sync off, where it is always blank. TITLE starts at column 79 instead of 69.",
  "impact": "A user who never syncs loses ten columns of title in every row (on an 80-column terminal the title starts at the last column), and anything that reads the text table by position reads the wrong field. `--json` only gains a key.",
  "suggested_fix": "Print the SYNC column only when at least one listed session has a state other than `none`, or place it after TITLE.",
  "evidence": "Base and head of the same line, from `git diff 9f6f352d..9870d1f3 -- src/commands/sessions.ts`: base `pad(\"ID\", 10) + pad(\"UPDATED\", 22) + pad(\"MSGS\", 6) + pad(\"LIVE\", 7) + pad(\"MODEL\", 24) + \"TITLE\"`, head adds `pad(\"SYNC\", 10)`; the row adds `pad(sync.state === \"none\" ? \"\" : sync.state, 10)`. `sessionSyncStatus` returns `none` when there is neither a sync state nor an outbox entry.",
  "confidence": "high",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-025",
  "severity": "minor",
  "file": "apps/desktop/src/session/SessionSyncStatus.tsx",
  "quote": "title={sessionSyncTitle(sync)}>{sessionSyncLabel(sync)}</span>",
  "problem": "The reason and the one-line explanation of a problem state (failing, blocked, stopped) live only in the title attribute of a non-focusable span. Keyboard and touch users never see what to do (for example set the token variable).",
  "suggested_fix": "Make the status focusable (tabIndex 0) with aria-label/aria-description carrying the message, or surface a problem state through the existing banner mechanism.",
  "reviewer": "review-frontend",
  "impact": "Not stated by the reviewer.",
  "evidence": "title={sessionSyncTitle(sync)}>{sessionSyncLabel(sync)}</span>",
  "confidence": "medium"
 },
 {
  "id": "F-026",
  "severity": "minor",
  "file": "apps/desktop/src/session/sessionSync.ts",
  "quote": "if (sessionSyncNeedsAttention(sync.state)) return sync.message ?? sync.reason ?? SESSION_SYNC_LABEL[sync.state];",
  "problem": "The tooltip shows keryx's message verbatim. That message is the terminal line from sessionSyncStatusText/sessionSyncStatusLine: it starts with 'Session sync: <state> (<reason>)' and holds markdown backticks around `keryx sessions sync`. The GUI shows both literally and repeats the state the label already says.",
  "suggested_fix": "Accept as the shared wording, or strip the 'Session sync: ' prefix and backticks in sessionSyncTitle; or have the server send a GUI-neutral message.",
  "reviewer": "review-frontend",
  "impact": "Not stated by the reviewer.",
  "evidence": "if (sessionSyncNeedsAttention(sync.state)) return sync.message ?? sync.reason ?? SESSION_SYNC_LABEL[sync.state];",
  "confidence": "medium"
 },
 {
  "id": "F-027",
  "severity": "minor",
  "file": "apps/desktop/src/session/sessionSync.test.ts",
  "quote": "expect(css).toContain(\".session-sync-state { font-size: var(--fs-sm); color: var(--fg-subtle); white-space: nowrap; }\");",
  "problem": "The test pins the exact text of two CSS rules, including spacing and selector order. Any reformat or token rename fails it without any visible regression.",
  "suggested_fix": "Drop it, or check only that the class names used by the component exist in the stylesheet.",
  "reviewer": "review-frontend",
  "impact": "Not stated by the reviewer.",
  "evidence": "expect(css).toContain(\".session-sync-state { font-size: var(--fs-sm); color: var(--fg-subtle); white-space: nowrap; }\");",
  "confidence": "medium"
 },
 {
  "id": "F-028",
  "severity": "minor",
  "file": "src/commands/sessions.sync.test.ts",
  "quote": "expect(run(w, ws, \"auto\", [\"--force\"])).rejects.toThrow(/--force/);",
  "problem": "The rejection assertion is neither awaited nor returned, and the test goes on to start further runs of the same command on the same fixtures.",
  "impact": "If the assertion does not complete before the test ends, a regression in the unknown-flag refusal can pass silently or surface as an unhandled rejection in a later test. The same shape appears in shell-session-sync.test.ts for preserve() and for the throwing shellCommand run.",
  "suggested_fix": "Write `await expect(...).rejects.toThrow(...)` in these places, so a failed assertion belongs to the test that made it.",
  "evidence": "slice-04, sessions.sync.test.ts 'an unknown flag is refused by name...'; shell-session-sync.test.ts 'a failing finalizer still flushes' and 'full-screen shell that throws'. Bun was not run (exec budget 0), so whether Bun blocks on an un-awaited rejects is unverified.",
  "confidence": "low",
  "reviewer": "review-frontend"
 },
 {
  "id": "F-029",
  "severity": "minor",
  "file": "src/hub/connector.ts",
  "quote": "const binding: HubBinding = { ...await this.binding(), sessionSync: mode };\n        await this.saveBinding(binding);",
  "title": "setSessionSyncMode is an unlocked read-modify-write of the binding",
  "problem": "The command reads the trusted binding, spreads it and rewrites both copies with no lock. A concurrent `keryx hub sync`/`pull` that saves lastRevisionId/lastAppliedRevisionId between the read and the write has its update overwritten, and a concurrent writer can overwrite the mode.",
  "suggested_fix": "Take the same lock the other binding writers use, or re-read inside it, if one exists; otherwise accept and note.",
  "reviewer": "review-frontend",
  "impact": "Not stated by the reviewer.",
  "evidence": "const binding: HubBinding = { ...await this.binding(), sessionSync: mode };\n        await this.saveBinding(binding);",
  "confidence": "medium"
 },
 {
  "id": "F-030",
  "severity": "minor",
  "file": "src/commands/sessions-sync.ts",
  "quote": "const { outcome } = await syncSession(upload, binding, target, id !== undefined ? { retryStopped: true } : {});",
  "problem": "The bare `keryx sessions sync` walks every queued session of the project strictly one after another and does not stop on an outcome that is the same for all of them (a Hub that does not answer, a token the Hub rejects, sync disabled for the Hub).",
  "impact": "Trigger: N sessions are queued and the Hub is unreachable or rejects the token; one command run costs N sequential requests, each as slow as the transport timeout, and each failure advances that entry's attempt count and backoff, so one run can move every queued session to `failing`. Bounded by one run and by the person who typed it, hence minor.",
  "suggested_fix": "After a `blocked` outcome whose reason does not depend on the session (token-rejected, sync-disabled-hub, sync-disabled-project, personal-identity-required) or after a `failed` transport outcome, stop the loop and report the remaining sessions as not attempted, the way the sender can short-circuit on a global block.",
  "evidence": "The loop `for (const target of targets) { const { outcome } = await syncSession(...) ... results.push(...) }` has no early exit; `targets` comes from `queuedTargets`, which lists the whole outbox of the project. The per-attempt bookkeeping is in syncSession (another slice); not re-verified here.",
  "confidence": "medium",
  "reviewer": "review-highload"
 },
 {
  "id": "F-031",
  "severity": "minor",
  "file": "src/commands/shell.ts",
  "quote": "preserve: preserveThenFlushSessionSync(() => finalizerBox.current?.(), sessionSync),",
  "problem": "On SIGINT/SIGTERM/SIGHUP in the readline shell the bounded session-sync flush (up to 3 s) now runs inside `preserve`, which `makeSignalShutdown` awaits before `release()` (bus leave, lease release) and before the background-job sweep and MCP close.",
  "impact": "Trigger: a signal while the Hub is slow and an upload is in flight. The session lease, the bus presence and the tracked background jobs' process groups stay up to 3 s longer than before; a supervisor whose stop grace is shorter than finalizer + 3 s + cleanup kills the shell with SIGKILL before the job sweep, leaving job process groups and MCP children behind. A second signal after `forceGraceMs` (1 s) still forces the exit, so an interactive Ctrl-C is not stuck.",
  "suggested_fix": "Either run the flush concurrently with the job sweep and MCP close (they are independent), or cap it lower on the signal path than the normal-exit 3 s.",
  "evidence": "makeSignalShutdown: `try { await parts.preserve(); } catch { failed = true; }` then `release()`, then `Promise.allSettled([sweepAll(), closeMcp()])`; the new test 'the flush runs after the finalizer and before the session is released' pins this order on purpose, so it is a design choice whose cost is the delayed sweep, not a defect in the test.",
  "confidence": "medium",
  "reviewer": "review-highload"
 },
 {
  "id": "F-032",
  "severity": "minor",
  "file": "src/hub/connector.ts",
  "quote": "await atomic(this.trustedBindingPath, binding);",
  "title": "The two binding copies are written one after the other, not atomically together",
  "suggested_fix": "Document that the trusted copy is authoritative, or write the mirror first and the trusted copy last so the authoritative one is always the newer.",
  "reviewer": "review-highload",
  "problem": "The two binding copies are written one after the other, not atomically together",
  "impact": "Not stated by the reviewer.",
  "evidence": "await atomic(this.trustedBindingPath, binding);",
  "confidence": "medium"
 },
 {
  "id": "F-033",
  "severity": "minor",
  "file": "src/session/sync/sender.ts",
  "quote": "const attempts = (readOutboxEntry(sessionDir, dataDir)?.attempts ?? 0) + 1;",
  "problem": "uploadSession returns `failed` with code `busy` and retryable true when another process holds the session's upload lock. recordOutcome treats it like any retryable failure: attempts + 1, status `retrying`, and after OUTBOX_MAX_ATTEMPTS (5) `failing` with the capped 15 minute delay. Every process drains every entry (F-001), so the entry of a session that process A is uploading healthily is also tried by B, C and so on at their startup drain and at each requeue.",
  "impact": "With several keryx processes on one machine, a healthy upload that takes a while (a long session, chunked) accumulates `busy` results from the other processes' drains; five of them put the entry into `failing` with a 15 minute nextAttemptAt, and the shell of that session can print a `failing` notice (NOTICE_STATES) for a session that is syncing fine. If A then fails once, the entry already sits at a long backoff. Not data loss; wrong status and a delayed retry.",
  "suggested_fix": "Do not count `busy` as an attempt: in recordOutcome leave the entry untouched (or set only a short nextAttemptAt) when outcome.code === 'busy'. Optionally let a process drain only entries whose session it opened, and leave the rest to their own process or to the command.",
  "evidence": "uploader.ts: 'return outcome ?? failed(\"busy\", \"Another process is uploading this session; it is retried later.\", true);'; sender.ts recordOutcome case \"failed\" has no branch for code busy.",
  "confidence": "medium",
  "reviewer": "review-highload"
 },
 {
  "id": "F-034",
  "severity": "minor",
  "file": "src/session/sync/uploader.ts",
  "quote": "if (!(error instanceof HubSyncTransportError) || resends >= TRANSPORT_RESENDS) throw error;",
  "problem": "withTransportRetry resends a request up to twice with no delay between sends, and every outbox entry is tried independently, one after another, with no shared knowledge that the Hub just was unreachable. Each hop has its own 30 s timeout (HUB_SYNC_REQUEST_TIMEOUT_MS).",
  "impact": "Hub down or black-holed with K queued entries (for example after a long offline period): a drain spends up to K x 3 x 30 s serially (the first request of each is the settings read) before it ends, and a refused-connection Hub gets 3 immediate hits per entry per drain. Per-entry backoff bounds the repeat, so it is a stall and a mild retry burst, not a runaway. Entries that failed together also share their backoff schedule (jitter is at most 25 percent), so they come back together.",
  "suggested_fix": "Add a short pause with jitter between transport resends, and in drainOnce stop the pass (or skip the remaining entries of the same hub URL) after one transport failure, leaving the remaining entries for the next scheduled drain.",
  "evidence": "uploader.ts withTransportRetry has no sleep; sender.ts drainOnce loops `for (const entry of listOutboxEntries(...).entries)` and calls syncSession for each with no per-hub failure memory.",
  "confidence": "medium",
  "reviewer": "review-highload"
 },
 {
  "id": "F-035",
  "severity": "minor",
  "file": "src/session/sync/sender.ts",
  "quote": "outcome = runKind === \"unreadable\" ? UNREADABLE_SUMMARY : await uploadOnce(deps, binding, ref, options.retryStopped === true);",
  "problem": "An outbox entry whose session directory no longer exists (or whose summary cannot be read) is recorded as `failing` with the capped delay and is retried forever; nothing removes it. No code outside sender.ts, outbox.ts and sessions-sync.ts touches the outbox, so removing a session does not clean its entry. Both drainOnce and scheduleNext read and parse every outbox file synchronously (Glob scanSync plus readConfigFile per file), on every drain and again after it.",
  "impact": "The outbox grows by one file per queued session that is later removed or damaged and never shrinks; each drain (every process, every 15 minutes at least, plus every queued turn) does O(entries) synchronous reads on the event loop of an interactive process, and the session list keeps showing a permanent `failing` state for a session that no longer exists. Slow growth, but unbounded by design.",
  "suggested_fix": "Treat a missing session directory as terminal: drop the entry (and report nothing), and cap the age of a `failing` entry (for example drop or park entries older than N days, visible only through the command). Read the outbox once per drain and pass the listing to scheduleNext instead of listing it twice.",
  "evidence": "recordOutcome case \"unreadable\" calls recordOutboxFailure(..., \"failing\", ...) with nextAttemptAt = after(cappedDelayMs()) and never removeOutboxEntry; storedSessionRunKind returns \"unreadable\" for a missing summary.json (readConfigFile not ok).",
  "confidence": "medium",
  "reviewer": "review-highload"
 },
 {
  "id": "F-036",
  "severity": "minor",
  "file": "src/session/sync/canonical.ts",
  "quote": "if (prefixDigestAt(canonicalLines, seq) !== acknowledged.prefixDigest) {",
  "problem": "Each upload re-reads and re-redacts the whole session, canonicalizes and hashes every line, and then nextStep recomputes the acknowledged prefix digest from line 0 (decideArchiveUpload) on every step, plus prefixDigestAt(archive.canonical, from + count) in withLines for every request body. All of it is synchronous CPU work, and the sender runs inside the interactive process, 500 ms after each turn.",
  "impact": "For a long session the work per turn grows with the history, not with the new lines: about 3N sha256 folds per step, and a chunked upload of k requests costs O(N x k). On a session of tens of thousands of lines this is a blocking stall of the interactive UI after each turn, for an upload that sends one new line. Magnitude not measured (the Hub's maxArchiveLines value was not read here).",
  "suggested_fix": "Cache the canonical lines and the running prefix digests of the serialized session between steps of one call (the uploader already holds `material`), compute the digests incrementally once, and let decideArchiveUpload take the prefix digest at `seq` from that cache. Longer term, verify only the tail against the state file when the file's mtime and size are unchanged.",
  "evidence": "canonical.ts prefixDigestAt loops from 0 to count; upload-plan.ts nextStep calls decideArchiveUpload(material.upload.archive.canonical, ...) on every call and withLines calls prefixDigestAt(archive.canonical, from + count); UploadRun.converge calls nextStep once per request.",
  "confidence": "low",
  "reviewer": "review-highload"
 },
 {
  "id": "F-037",
  "severity": "minor",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/dispatch/T10.json",
  "quote": "In the shells `retrying` and `pending` print nothing: notices appear only on a change to failing, blocked or stopped",
  "problem": "The T10 task description asks the pure text function to produce a line for `retrying` (\"for `retrying`, `failing`, `blocked` and `stopped` a line naming the state and the reason\") and a notice on every change of state. A constraint of the same dispatch says the shells print nothing for `retrying`. The two instructions disagree about whether a retrying line is shown.",
  "impact": "Gate input is ambiguous; an implementer or a later reader cannot tell if a retrying notice is a defect or intended. AC16 itself names only failing, blocked and stopped, so the delivered behaviour is not affected.",
  "suggested_fix": "Leave as is (planning record) or note in the journal that the text function covers retrying for the ACP message while the shells filter it out.",
  "evidence": "dispatch/T10.json, task.description part 1 versus the constraints entry beginning \"In the shells\"; AC16 text in the same file.",
  "confidence": "medium",
  "reviewer": "review-logic"
 },
 {
  "id": "F-038",
  "severity": "minor",
  "file": "src/session/sync/sender.ts",
  "quote": "if (earliest !== undefined) this.scheduleDrain(earliest - nowMs);",
  "problem": "`scheduleNext` waits until the earliest `nextAttemptAt` still ahead, with no upper bound. The backoff writes at most now + 15 min, but `nextAttemptAt` is a stored absolute time: if the clock moved backward after it was written (a wrong clock corrected later, a restored image), the entry holds a time far in the future. `isDue` then skips the entry until that time, and `scheduleDrain(earliest - nowMs)` hands `setTimeout` a delay that can exceed 2^31-1 ms (about 24.8 days).",
  "impact": "On a runtime that clamps such a delay to 1 ms (Node does; not verified on this Bun) the sender re-lists the outbox every millisecond for as long as the entry stays in the future; on one that does not, the entry is not retried for the whole skew. Either way a session with a skewed `nextAttemptAt` does not sync until the time passes or the command is run.",
  "suggested_fix": "Bound the wait to the backoff cap, and treat an entry whose `nextAttemptAt` is more than `OUTBOX_BACKOFF_CAP_MS` ahead of now as due: `const at = Math.min(Date.parse(...), nowMs + OUTBOX_BACKOFF_CAP_MS)` in both `isDue` and `scheduleNext`.",
  "evidence": "Sender.scheduleNext and isDue in slice-09; outboxBackoffDelayMs caps the written delay at OUTBOX_BACKOFF_CAP_MS, nothing caps the read side. Not executed.",
  "confidence": "low",
  "reviewer": "review-logic"
 },
 {
  "id": "F-039",
  "severity": "minor",
  "file": "src/session/sync/sender.ts",
  "quote": "if (!recordOutcome(deps, ref.sessionDir, before, outcome)) return { outcome: total, requeued: false };",
  "problem": "`syncSession` documents \"Never throws\", and only the upload is inside the try. `recordOutcome` (outbox writes via `writeOwnerOnlyFileAtomic`, `unlinkIfPresent` which rethrows anything but ENOENT) runs outside it, so a full disk or a permission error in `<data dir>/sync/outbox` rejects `syncSession`. In the drain that aborts the whole pass (`drainUntilQuiet` catches, `scheduleNext` then sees no entry whose time is still ahead and schedules nothing), so the other due entries wait for the next turn or the exit flush. `keryx sessions sync` calls `syncSession` directly (src/commands/sessions-sync.ts:184).",
  "impact": "An outbox write error turns into a rejected promise in the command and a silently stalled drain in the sender; the upload itself had already succeeded or failed with a proper outcome that is then lost.",
  "suggested_fix": "Wrap `recordOutcome` in the same fixed-message guard (return the upload outcome with `requeued: false` when recording throws), or correct the doc comment and catch in the command.",
  "evidence": "slice-09 `syncSession`, `recordOutcome`, `unlinkIfPresent`, `Sender.drainUntilQuiet`.",
  "confidence": "medium",
  "reviewer": "review-logic"
 },
 {
  "id": "F-040",
  "severity": "minor",
  "file": "src/session/sync/outbox.ts",
  "quote": "After this many failed attempts a caller marks the entry `failing` and stops retrying.",
  "problem": "The comment on `OUTBOX_MAX_ATTEMPTS` says a `failing` entry is no longer retried. Specification 7.1 and the code say the opposite: a `failing` entry is tried again at the capped 15-minute interval (`recordOutcome` writes `nextAttemptAt` after `cappedDelayMs()`, `isDue` and `scheduleNext` honour it) and by the command.",
  "impact": "A reader of the outbox module takes `failing` for terminal and may \"fix\" the sender into dropping retries, or misread a status text.",
  "suggested_fix": "Reword: \"... marks the entry `failing`; it is then retried only at the capped interval.\"",
  "evidence": "specification.md:282-285; slice-09 outbox.ts constant comment vs sender.ts `recordOutcome`.",
  "confidence": "high",
  "reviewer": "review-logic"
 },
 {
  "id": "F-041",
  "severity": "minor",
  "file": "src/session/sync/upload-plan.ts",
  "quote": "for (const size of sizes.slice(from)) {",
  "problem": "`fitCount` copies the tail of the size array on every call, and `appendStep` calls it twice per step (closing envelope, then partial envelope).",
  "impact": "O(k*N) element copies for a k-chunk upload of N lines (N up to 100,000); small next to the hashing in F-001 but an avoidable allocation per step.",
  "suggested_fix": "Iterate with an index from `from` instead of slicing: `for (let i = from; i < sizes.length; i += 1)`.",
  "evidence": "upload-plan.ts `fitCount`: `for (const size of sizes.slice(from))`; `appendStep` calls `fitCount(material.archiveBytes, ack.seq, lineBudget(closing, ...))` and, when it does not fit, again with `partial`.",
  "confidence": "high",
  "reviewer": "review-performance"
 },
 {
  "id": "F-042",
  "severity": "minor",
  "file": "src/session/sync/uploader.ts",
  "quote": "const upload = serializeSessionForUpload(env.sessionDir, env.git !== undefined ? { git: env.git } : undefined);",
  "problem": "Every upload call, including the steady-state one after a single new turn, reads both session files whole, redacts every line to a fixed point, canonicalizes and hashes the whole archive and context, and `materialOf` runs `JSON.stringify` on every line for its byte size, before the first request. Only the new tail is sent, but the whole session is processed each time. There is no cheap 'nothing changed since the acknowledged state' exit before this work.",
  "impact": "Per interactive turn in `auto` mode (one drain per turn burst, debounced 500 ms), CPU and sync file reads proportional to the whole session size on the main thread. Linear, and the design needs the digest check for correctness, so this is a cost to tune rather than a defect; no measurement is in the diff.",
  "suggested_fix": "Compare the session files' size and mtime (or a digest of the raw files) with a value saved next to the acknowledged counters and return `synced` with no work when nothing changed; or keep the serialized upload and its canonical lines per session in memory between drains and re-serialize only when the files changed. Measure on a 10 MB session before and after.",
  "evidence": "uploader.ts `runUpload` calls `serializeSessionForUpload` and `materialOf` on every call; upload-plan.ts `materialOf` maps `bytesOf` (JSON.stringify + Buffer.byteLength) over archive and context lines.",
  "confidence": "medium",
  "reviewer": "review-performance"
 },
 {
  "id": "F-043",
  "severity": "minor",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/acceptance-criteria.md",
  "quote": "- AC13: The personal token is read only from the environment variable the binding names",
  "problem": "The PR body section 'Acceptance criteria (specification section 11)' maps specification criteria to tests, but the frozen flow criteria AC12 (shared digest vectors), AC13 (token never persisted or printed), AC15 (sessions sync/list CLI, SYNC column), AC16 (status indicator) and AC18 (import policy, packaging closure, native coverage) have no row in that table. The body presents the table as the acceptance criteria while 5 of the 18 frozen criteria are absent from it.",
  "reviewer": "review-pr-contract",
  "impact": "Not stated by the reviewer.",
  "suggested_fix": "Not given by the reviewer.",
  "evidence": "- AC13: The personal token is read only from the environment variable the binding names",
  "confidence": "medium"
 },
 {
  "id": "F-044",
  "severity": "minor",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json",
  "quote": "\"basis\": \"derived\"",
  "problem": "The 18 AC confirmations and signatures (acConfirmed AC1..AC18, 'signatures' array) each record the git user.email of the checkout: 36 occurrences of a personal GitHub noreply address, in a public repository. The recorded 'source' text itself says: 'this is who RAN the command, which is not necessarily who signed. Pass --signed-by to record the actual signer.' The flow dispatches' own constraint says no e-mail addresses of real people in committed files.",
  "reviewer": "review-pr-contract",
  "impact": "Not stated by the reviewer.",
  "suggested_fix": "Not given by the reviewer.",
  "evidence": "\"basis\": \"derived\"",
  "confidence": "medium"
 },
 {
  "id": "F-045",
  "severity": "minor",
  "file": "docs/requirements/keryx-desktop-client/specification.md",
  "quote": "#### 3.9.5c Hub share — `_keryx/hub_share`",
  "problem": "The PR body says 'Status indicator — shell notices, a `_keryx/session_sync` update on the shell profile, a title-bar label in the desktop client', and the diff adds `export const SESSION_SYNC = \"_keryx/session_sync\";` in apps/desktop/src/session/sessionSync.ts, a new extension the client reads from `initialize._meta.keryx.extensions`. The desktop client specification documents every such extension in its own subsection (3.9.5c for `_keryx/hub_share`, 3.9.6 'All new methods join KERYX_ACP_EXTENSION_METHODS ... the client checks for them and hides a feature the connected keryx does not advertise'). A search for `session_sync` over docs finds no section there; the file is not in the diff.",
  "impact": "A reader of the desktop client specification, the place the shell-profile extension wire contract lives, finds no description of the `_keryx/session_sync` update, its states or the rule that the label is hidden without the extension. The wire is only described in code comments and the P2b notes of the hub-session-sync spec. No runtime effect.",
  "suggested_fix": "Add a short subsection after 3.9.5c for `_keryx/session_sync` with `{ sessionSync: { state, reason?, message? } }` and the seven states, pointing to the session sync guide, or state in specification 7.1 that the wire is defined only there.",
  "evidence": "slices/slice-03.diff: apps/desktop/src/session/sessionSync.ts adds SESSION_SYNC; docs/requirements/keryx-desktop-client/specification.md:986-1001 documents _keryx/hub_share in the same way; `keryx ctx rg session_sync docs` lists only docs/requirements/keryx-shell-split/audits-tui-other.md, not the desktop-client specification.",
  "confidence": "medium",
  "reviewer": "review-pr-contract"
 },
 {
  "id": "F-046",
  "severity": "minor",
  "file": "src/acp/protocol.ts",
  "quote": "export const KERYX_SESSION_SYNC_UPDATE = \"_keryx/session_sync\";",
  "problem": "The PR adds a shell-profile ACP extension, `_keryx/session_sync` (advertised in `initialize._meta.keryx.extensions`, with the payload `{ sessionSync: { state, reason?, message? } }`). PR body: \"a `_keryx/session_sync` update on the shell profile\". No document describes it: `keryx ctx rg session_sync docs apps` finds it only in apps/desktop sources and tests. Its sibling extension has a section in docs/requirements/keryx-desktop-client/specification.md (`#### 3.9.5c Hub share — `_keryx/hub_share``, which states the payload and the states), and §3.9.6 says \"All new methods join `KERYX_ACP_EXTENSION_METHODS` and appear in `initialize._meta.keryx.extensions`\". That spec is not touched by the diff.",
  "impact": "A client author (the desktop app, an editor integration) reading the desktop-client spec for the shell-profile wire finds no mention of the update, its states, its once-per-change and re-send-after-load behaviour, or that `message` is for people only.",
  "suggested_fix": "Add a short section next to 3.9.5c in docs/requirements/keryx-desktop-client/specification.md (or in hub-session-sync specification 7.1 with a link from there) giving the method name, the payload, the seven states, and the send-on-change and re-send-after-`session/load` rules.",
  "evidence": "src/acp/protocol.ts adds KERYX_SESSION_SYNC_UPDATE and AcpSessionSyncState; docs/requirements/keryx-desktop-client/specification.md:986-1007 documents `_keryx/hub_share` and states the advertising rule; no docs/ hit for session_sync.",
  "confidence": "high",
  "reviewer": "review-pr-contract"
 },
 {
  "id": "F-047",
  "severity": "minor",
  "file": "docs/docs/complete-setup-and-agent-workflows.md",
  "quote": "| `keryx sessions export <id>` | Export a transcript as Markdown. |",
  "problem": "The PR adds `keryx sessions sync [<id>] [--json]` and a SYNC column and updates docs/docs/cli-reference.md, the user guide and the CLI usage text. The command table of docs/docs/complete-setup-and-agent-workflows.md:769-771 lists `sessions list [--json]`, `fork` and `export` only, and describes `list` as \"Sessions for this project, newest first; forks marked `↳`\", with no `sync` row and no SYNC column. The group description in src/cli-registry.ts reads \"List or export per-project shell sessions\" and is also not updated. README.md and docs/docs/onboarding.md name `list|fork|export` as examples, not as a full list, so they are not counted.",
  "impact": "A reader who works from the setup and workflows page does not learn that `sessions sync` exists or that `sessions list` shows a SYNC column. The command is only found in cli-reference and the guide.",
  "suggested_fix": "Add a `keryx sessions sync [<id>]` row to the table and mention the SYNC column in the `list` row; optionally widen the `sessions` group line in src/cli-registry.ts.",
  "evidence": "`keryx ctx rg \"sessions (list|sync)|list\\|fork\" docs README.md` over docs and README; docs/docs/complete-setup-and-agent-workflows.md is not in the diff stat of `docs/`.",
  "confidence": "medium",
  "reviewer": "review-pr-contract"
 },
 {
  "id": "F-048",
  "severity": "minor",
  "file": "src/session/sync/sender.test.ts",
  "quote": "test(\"manual: the turn is recorded and nothing is sent until the command path runs (AC9)\"",
  "title": "Test titles tag acceptance criteria with numbers the specification gives to other criteria",
  "problem": "The PR body maps AC-27 and AC-28 to sender.test.ts, but the tests that cover them are labelled with other numbers: the manual-mode test says (AC9), the unattended/external-agent test says (AC10), the blocked-reasons test says (AC9, AC13), the deletion test says (AC7), and the retry test says AC3/AC14 and AC13/AC14. In specification section 11, AC-9 is the native-adapter restore criterion, AC-10 the restore origin note, AC-7 the stored-row credential check, and AC-14 the delete/tombstone criterion. The manual and administrator-disabled behaviour is AC-27 and the unattended behaviour is AC-28. The same labels (AC9, AC10 in 'Scenarios 8 and 9', AC7 in 'Scenario 7') appear in sync-integration.test.ts.",
  "reviewer": "review-pr-contract",
  "impact": "Not stated by the reviewer.",
  "suggested_fix": "Not given by the reviewer.",
  "evidence": "test(\"manual: the turn is recorded and nothing is sent until the command path runs (AC9)\"",
  "confidence": "medium"
 },
 {
  "id": "F-049",
  "severity": "minor",
  "file": "src/session/sync/sync-integration.test.ts",
  "quote": "no installation appends to another's session (AC17)",
  "problem": "The PR body maps criteria to this file by the numbering of specification section 11: `| AC-7 | sync-integration.test.ts (Hub database bytes) |`, `| AC-14 | ... sync-integration.test.ts |`, `| AC-29 | sync-integration.test.ts |`. The test titles in the same file use another numbering: the two-installation test is `(AC17)` (spec AC-6; spec AC-17 is the shared-metaproject secret finding), the token test `(AC13)` (spec AC-13 is 'a shared or agent principal cannot create a synced session'), the fixture-bytes test `(AC6)` (spec AC-7), the deletion tests `(AC7)` (spec AC-14), the checkpoint test `(AC11)` (spec AC-29; spec AC-11 is restore into another Hub project), manual/disabled `(AC9)` (spec AC-27; spec AC-9 is provider adapters), run kinds `(AC10)` (spec AC-28; spec AC-10 is the restore origin note). The chunked and lost-reply tests carry `(AC14)`, which the spec assigns to deletion and retention. The same mismatch is in sender.test.ts, uploader.test.ts and sessions.sync.test.ts (e.g. `Limits (AC8)`, spec AC-15). Only AC-1, AC-2, AC-3 and AC-5 agree in this file.",
  "impact": "A reader who looks for the test of AC-7, AC-14 or AC-29 by searching the label finds a different criterion's test, or none (no `AC29` string exists in src/session/sync). The labels cannot be used to trace a criterion to its test, and a criterion with no test is hidden by a label that looks like coverage. No runtime effect.",
  "suggested_fix": "Renumber the labels in the test titles and section comments to specification section 11 (or add the spec number beside the plan-local one), so they match the PR body table.",
  "evidence": "pr-context.md acceptance table rows AC-7, AC-14, AC-29; docs/requirements/hub-session-sync/specification.md section 11, lines 570-620 (AC-6, AC-7, AC-9, AC-10, AC-13, AC-14, AC-15, AC-17, AC-27, AC-28, AC-29); keryx ctx rg 'AC-?29|AC29' src/session/sync returned 0 matches.",
  "confidence": "high",
  "reviewer": "review-pr-contract"
 },
 {
  "id": "F-050",
  "severity": "minor",
  "file": "src/session/sync/uploader.test.ts",
  "quote": "// ── Limits (AC8) ──",
  "problem": "The PR body maps acceptance criteria to tests using specification section 11 numbering ('AC-15 | uploader.test.ts, upload-plan.test.ts', 'AC-27 | ... uploader.test.ts ...', 'AC-14 | uploader.test.ts ...'). The section headers of uploader.test.ts use a different numbering: 'Limits (AC8)', 'Deletion (AC7)', 'Sync disabled by the administrator (AC9)', 'Chunked uploads (AC14)', 'Tokens (AC13)'. In specification.md section 11, AC-8 is restore on a second installation, AC-7 is no credential in stored Hub rows, AC-9 is native adapter replay cases, AC-14 is delete and retention with a tombstone, AC-13 is shared or agent principals cannot create a session. Size limits are AC-15, deletion is AC-14, administrator-disabled sync is AC-27. Only 'Lost replies and stale expectations (AC4)' agrees with the specification. The same stale labels appear in sync-integration.test.ts and sender.test.ts (for example 'manual ... (AC9)' where the spec says AC-27).",
  "impact": "A reader tracing an acceptance criterion from the PR table or the specification to its test, or from a test header back to the specification, lands on the wrong criterion. Code is unaffected.",
  "suggested_fix": "Relabel the headers and test names to specification section 11 numbers (limits AC-15, deletion AC-14, disabled sync AC-27, tokens AC-13/AC-33, chunked and resume AC-3/AC-4), or state in the test file which numbering it uses.",
  "evidence": "uploader.test.ts headers 'Limits (AC8)', 'Deletion (AC7)', 'Sync disabled by the administrator (AC9)' versus docs/requirements/hub-session-sync/specification.md lines 572, 575, 579, 597, 600, 602; keryx ctx rg 'AC ?-?(8|13|14|9)' over src/session/sync and src/hub/session-sync found 18 matches in 3 files, 5 in uploader.test.ts.",
  "confidence": "high",
  "reviewer": "review-pr-contract"
 },
 {
  "id": "F-051",
  "severity": "minor",
  "file": "src/hub/client-command.ts",
  "quote": "Syncing needs a personal token in the environment variable ${binding.tokenEnv}.",
  "problem": "The notice prints `tokenEnv` straight from the stored binding. `setSessionSyncMode` gates on `status()`, which validates `url`, `projectId` and `checkoutId` only; `binding()` is a bare `JSON.parse`. The sender validates the same field (`ENV_NAME` in `hubBindingResolver`, src/session/sync/sender.ts) and treats a non-matching or non-string value as an unreadable binding. So for a binding whose `tokenEnv` is absent, not a string or not a variable name, this command prints `undefined` or the raw stored text (control characters included) and reports sync as switched on, while the sender then refuses that binding.",
  "impact": "No attacker path: the value comes from the user's own config directory, and `connect` cannot store a token there by mistake (a `--token-env` value that is not a set variable fails before the binding is saved). The cost is a notice that names a variable the sender will not accept, and raw stored text written to the terminal. Hardening only.",
  "suggested_fix": "Apply in `sessionSyncCommand` (or in `setSessionSyncMode`) the check the sender applies: default an absent `tokenEnv` to `KERYX_HUB_TOKEN`, require `/^[A-Za-z_][A-Za-z0-9_]*$/`, and refuse with the existing \"Invalid Hub connection binding.\" error otherwise, so the command and the sender agree on which bindings are usable. Sharing one exported validator from src/hub/connector.ts keeps the two from drifting.",
  "evidence": "src/hub/connector.ts `setSessionSyncMode`: `const binding: HubBinding = { ...await this.binding(), sessionSync: mode };` after a `status()` that never reads `tokenEnv`. src/session/sync/sender.ts `hubBindingResolver`: `if (typeof tokenEnv !== \"string\" || !ENV_NAME.test(tokenEnv)) throw new SessionSyncBindingUnreadableError();`. src/hub/connector.ts `token()` throws \"Hub token environment variable is empty\" inside `connect`'s `request`, before `saveBinding`.",
  "confidence": "high",
  "reviewer": "review-security-code"
 },
 {
  "id": "F-052",
  "severity": "minor",
  "file": "src/session/sync/hub-client.ts",
  "quote": "if (typeof id !== \"string\" || typeof projectId !== \"string\" || typeof ownerId !== \"string\" || typeof deletedAt !== \"string\") return undefined;",
  "problem": "The file header says the token \"is cut out of any text that did not originate here\" and `scrubDetail` also bounds such text to 300 characters, but that applies only to `error.message`. The tombstone's strings come from the Hub's answer unscrubbed and unbounded, and `deletedAt` is formatted into the stop message (`deletedMessage` in uploader.ts) that `recordStop` persists in `sync-state.json`; the stop message has no length bound of its own (the outbox clips at 500 characters, the sync state does not). The code behaves correctly against the Hub in this repository; the cost is that the stated rule holds for one field of four and the next field added will copy the weaker pattern.",
  "impact": "Hardening and an over-stated guarantee: a Hub answer decides the size and content of a string written to the session directory and shown by `keryx sessions list` on every run. It is escaped for the terminal where it is printed (status.ts and sessions.ts use `terminalSafe`).",
  "suggested_fix": "Accept `deletedAt` only when it is a short ISO timestamp (bounded length, timestamp pattern) and pass the other tombstone strings through the same scrub-and-bound helper, or narrow the header's sentence to what is done.",
  "evidence": "hub-client.ts `toTombstone` returns the Hub's strings as they are; `parseErrorBody` scrubs only `error.message`. uploader.ts `deletedMessage` interpolates `tombstone.deletedAt`; `recordStop` → `writeSessionSyncStop` writes the message; state.ts `isStopRecord` requires only `typeof record.message === \"string\"`.",
  "confidence": "medium",
  "reviewer": "review-security-code"
 },
 {
  "id": "F-053",
  "severity": "minor",
  "file": "src/session/sync/hub-client.ts",
  "quote": "return { status: response.status, ok: response.ok, text: await response.text() };",
  "problem": "Every answer is read whole into memory before it is parsed, for metadata routes whose answers are a few hundred bytes (settings, receipt, session, error). The only bound is the 30 s request timeout. The Hub is the trusted side and the binding admits only https or loopback, so nothing reaches this today; the client runs inside the person's shell and agent-server process.",
  "impact": "Defence in depth: a misbehaving Hub or reverse proxy in front of it decides how much memory an interactive shell holds during a background drain.",
  "suggested_fix": "Read with a byte cap suited to the route (a small one for everything but the archive page) and turn an overrun into `HubSyncTransportError` with reason `invalid-response`.",
  "evidence": "hub-client.ts `exchange`; callers `request` (all routes). No size check between `fetchImpl` and `JSON.parse`.",
  "confidence": "medium",
  "reviewer": "review-security-code"
 },
 {
  "id": "F-054",
  "severity": "minor",
  "file": "apps/desktop/src/session/sessionSync.test.ts",
  "quote": "expect(shownView(said(blocked, \"s1\", { state: \"blocked\", reason: \"token-rejected\" })).sessionSync?.reason).toBe(\"token-rejected\");",
  "problem": "sameSessionSync compares state, reason and message. The test pins the state and the reason comparisons only. No fixture sends the same state and reason with a different message, so the `a.message === b.message` clause is unpinned. This is a mutant_candidate (drop that clause); it was not run (exec_budget_s 0), so this is a reading, not a mutation result.",
  "suggested_fix": "Add to the test 'an unchanged report ... a new reason in the same state does': said(blocked, 's1', { state: 'blocked', reason: 'token-missing', message: 'new' }) must not be the same object, and shownView(...).sessionSync?.message must be 'new'.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "expect(shownView(said(blocked, \"s1\", { state: \"blocked\", reason: \"token-rejected\" })).sessionSync?.reason).toBe(\"token-rejected\");",
  "confidence": "medium"
 },
 {
  "id": "F-055",
  "severity": "minor",
  "file": "apps/desktop/src/panels/SideTabs.dom.test.tsx",
  "quote": "expect(status?.previousElementSibling).toBe(document.querySelector(\".hub-share\"));",
  "problem": "The adjacency assertion compares two lookups that can both be null. This test never asserts that .hub-share exists, and it also passes if the status span were the first child with the share control not drawn. The test claims 'beside the Team Hub switch' but only proves it when the share control is present.",
  "suggested_fix": "Assert `expect(document.querySelector('.hub-share')).not.toBeNull()` before the sibling check, or compare against the element: `expect(status?.previousElementSibling?.classList.contains('hub-share')).toBe(true)`.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "expect(status?.previousElementSibling).toBe(document.querySelector(\".hub-share\"));",
  "confidence": "medium"
 },
 {
  "id": "F-056",
  "severity": "minor",
  "file": "apps/desktop/src/session/sessionSync.test.ts",
  "quote": "expect(css).toContain(\".session-sync-state { font-size: var(--fs-sm); color: var(--fg-subtle); white-space: nowrap; }\");",
  "problem": "The stylesheet test asserts the exact source text of two CSS rules, whitespace included. It pins formatting of the file, not what the user sees: reordering declarations, a shorthand, or adding a declaration fails it while the rendering is unchanged, and a changed token colour with identical text still passes. This is a change-detector on a source string.",
  "suggested_fix": "Prefer asserting that the selectors exist (regex on `.session-sync-state.is-failing` and its siblings) and that the warn colour is set by them, or drop the test and rely on the existing token lint. If kept, loosen it to the selectors and the `var(--warn)` token.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "expect(css).toContain(\".session-sync-state { font-size: var(--fs-sm); color: var(--fg-subtle); white-space: nowrap; }\");",
  "confidence": "medium"
 },
 {
  "id": "F-057",
  "severity": "minor",
  "file": "src/commands/acp.ts",
  "quote": "const sessionSync = startSessionSyncSender({\n    ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}),\n    onOutcome: sessionSyncOutcomeObserver(parsed.dataDir),\n  });",
  "problem": "The ACP process wiring is pinned by no test: the sender start with dataDir and the observer, and the finally-block `await sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS); sessionSync.stop();`. The shell got a `startSessionSync` seam and shell-session-sync.test.ts that fails when a flush is dropped; acpCommand has no such seam and no test (the only test file mentioning sync under src/acp, found with `keryx ctx rg` over src/commands/acp.test.ts and src/acp, is session-sync-status.test.ts, which drives runAcpServer and never starts a sender).",
  "suggested_fix": "Add a `startSessionSync` seam to acpCommand's runtime (as ShellCommandRuntime has) and a recording-sender test asserting start, then flush:3000, then stop, and that onOutcome reaches the status feed.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "const sessionSync = startSessionSyncSender({\n    ...(parsed.dataDir !== undefined ? { dataDir: parsed.dataDir } : {}),\n    onOutcome: sessionSyncOutcomeObserver(parsed.dataDir),\n  });",
  "confidence": "medium"
 },
 {
  "id": "F-058",
  "severity": "minor",
  "file": "src/commands/shell-session-sync.test.ts",
  "quote": "expect(preserve()).rejects.toThrow(\"the finalizer failed\");",
  "problem": "Floating assertions: `expect(...).rejects` is not awaited here, in `expect(run).rejects.toThrow(\"the renderer failed\");` in the same file, and in `expect(run(w, ws, \"auto\", [\"--force\"])).rejects.toThrow(/--force/);` in src/commands/sessions.sync.test.ts (3 sites, found with `rejects.toThrow` over the two files). A mismatch surfaces as an unhandled rejection after the line instead of failing the assertion, and a promise that resolves instead of rejecting is never observed by the test.",
  "suggested_fix": "Use `await expect(...).rejects.toThrow(...)` at all three sites.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "expect(preserve()).rejects.toThrow(\"the finalizer failed\");",
  "confidence": "medium"
 },
 {
  "id": "F-059",
  "severity": "minor",
  "file": "src/commands/shell.ts",
  "quote": "if (rich.interactive === true) stopSessionSyncNotices = subscribeSessionSyncNotices(() => live?.dir, (line) => agentIo.onSystem?.(`${line}\\n`));",
  "problem": "Mutation candidate, not run (exec_budget_s is 0): delete the `rich.interactive === true` gate. The readline-shell tests that reach the notice are the fall-through test (stdin is a TTY, so interactive) and a `--print` run in which no outcome is ever reported, so no fixture builds the non-interactive run with an outcome that separates the gate from its absence. The comment's claim that `--print` and piped runs keep their output to the answer is unpinned. Read-based, not a run result.",
  "suggested_fix": "In the `--print` test, call `options()?.onOutcome?.(ref, REFUSED)` after the turn signal and assert the notice text is absent from stdout.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "if (rich.interactive === true) stopSessionSyncNotices = subscribeSessionSyncNotices(() => live?.dir, (line) => agentIo.onSystem?.(`${line}\\n`));",
  "confidence": "medium"
 },
 {
  "id": "F-060",
  "severity": "minor",
  "file": "src/acp/server.ts",
  "quote": "send: (sessionId, sessionSync) => { if (!stopping) sendUpdate(sessionId, { sessionUpdate: KERYX_SESSION_SYNC_UPDATE, sessionSync }); },",
  "problem": "Mutation candidate, not run: delete `if (!stopping)`. The test `after the connection ended nothing more is sent` ends the connection first, and `sessionSyncUpdates?.close()` then unsubscribes, so the listener is gone and the guard is never what stops the send. No fixture notes an outcome in the window after `stopping = true` and before `close()` runs. Read-based, not a run result.",
  "suggested_fix": "Either drop the guard as redundant with close(), or pin it: note an outcome from inside a teardown that runs after `stopping` is set and assert no frame follows.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "send: (sessionId, sessionSync) => { if (!stopping) sendUpdate(sessionId, { sessionUpdate: KERYX_SESSION_SYNC_UPDATE, sessionSync }); },",
  "confidence": "medium"
 },
 {
  "id": "F-061",
  "severity": "minor",
  "file": "src/session/sync/sender.test.ts",
  "quote": "expect(broken.wire.log).toEqual([]);\n    expect(throwing.wire.log).toEqual([]);",
  "problem": "The 'data directory that cannot be written / resolver that throws' part asserts only falsy state (no wire traffic, no unhandled rejection) with no positive artifact that the failing path was entered.",
  "impact": "If the sender never subscribed, or the signal never reached it, `escaped` stays empty and both wire logs stay empty: the block passes with the containment code absent.",
  "suggested_fix": "Count calls of the throwing `resolveBinding` (expect it to be >= 1 after idle()), and assert the blocked enqueue was attempted for `broken` (e.g. a spy dataDir or an onOutcome/log hook), before the negative assertions.",
  "evidence": "Read the two rigs in the 'emit returns at once' test; nothing observes that the resolver or enqueue ran.",
  "confidence": "high",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-062",
  "severity": "minor",
  "file": "src/session/sync/sender.test.ts",
  "quote": "expect(process.env[SESSION_SYNC_SWITCH_ENV]).toBe(\"off\");",
  "problem": "The last assertion of the KERYX_SESSION_SYNC=off test pins the ambient environment set by src/lib/test-preload.ts, not behaviour of the unit under test.",
  "impact": "A developer or CI job that exports KERYX_SESSION_SYNC=on (the preload only fills it when undefined) fails an otherwise correct test, and the preload default is not itself pinned anywhere else if the preload line is deleted in a run without that export being absent.",
  "suggested_fix": "Move the preload guarantee to a test of the preload (or drop it); keep the test about the sender's own switch.",
  "evidence": "preload sets `if (process.env.KERYX_SESSION_SYNC === undefined)`; the test reads the same variable back.",
  "confidence": "high",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-063",
  "severity": "minor",
  "file": "src/session/sync/uploader.test.ts",
  "quote": "jest.advanceTimersByTime(10_000);",
  "problem": "The heartbeat test hard-codes the interval (10_000) and the stale age (5 minutes) instead of deriving them from the uploader's LOCK_HEARTBEAT_MS / LOCK_STALE_MS (uploader.ts:147-148). The test is correct today, but a deliberate change of either constant breaks it with an opaque assertion, and it pins the exact boundary (advance == interval).",
  "suggested_fix": "Export the two constants (or a test-support accessor) and advance by LOCK_HEARTBEAT_MS, plant the lock at now - 2 * LOCK_STALE_MS.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "jest.advanceTimersByTime(10_000);",
  "confidence": "medium"
 },
 {
  "id": "F-064",
  "severity": "minor",
  "file": "apps/desktop/src/session/SessionSyncStatus.tsx",
  "quote": "title={sessionSyncTitle(sync)}",
  "problem": "The reason and the remedy for a problem state (failing, blocked, stopped) live only in the native title attribute of a non-focusable span. The visible text is just 'Sync failing' / 'Sync blocked' / 'Sync stopped'. keryx's one-line message carries 'what to do', and the guide's blocked and stopped states each need a person to act (set a token, ask an administrator, run keryx sessions sync <id>).",
  "impact": "Keyboard, touch and many screen-reader users cannot reach a title tooltip, so they see that sync is blocked but never why or what to do. The desktop has no control for sync and no banner (the Team Hub share failure does get a HubShareNotice banner), so the remedy is effectively hidden. In manual mode 'Sync pending' also never says that keryx sessions sync must be run. Nielsen #9 (error recovery) and #10 (help).",
  "suggested_fix": "Surface the message for retrying/failing/blocked/stopped where it can be read without hover: an inline-banner with tone-warn like HubShareNotice (dismissible, role=status), or make the label a focusable button/popover that shows sessionSyncTitle(sync). For pending in manual mode, name the command in the text.",
  "evidence": "SessionSyncStatus renders <span ... role=\"status\" title={sessionSyncTitle(sync)}> with no tabIndex or other route to the text; sessionSyncTitle returns sync.message ?? sync.reason for problem states. WCAG 2.2 AA floor: information in a hover-only tooltip (1.4.13 / 2.1.1 intent); under the rule's table this is an 'other WCAG floor miss', minor because the state itself is visible as text and the primary task (chat) is unaffected. Unverified on a render.",
  "confidence": "medium",
  "reviewer": "review-ui-ux"
 },
 {
  "id": "F-065",
  "severity": "minor",
  "file": "apps/desktop/src/session/SessionSyncStatus.tsx",
  "quote": "role=\"status\" title={sessionSyncTitle(sync)}",
  "problem": "The status span is role=\"status\" (a polite live region) for every state, including the routine ones. A normal auto-mode turn moves the label pending to synced, so the reducer changes the text on every completed turn.",
  "impact": "A screen-reader user hears 'Sync pending' then 'Synced' after each turn, competing with the agent's own output; the quiet states are not something a person has to act on. Nielsen #8 (minimalism). The element also mounts with its text already in place, so the first announcement is unreliable either way.",
  "suggested_fix": "Keep role=\"status\" (or aria-live=\"polite\") only for retrying, failing, blocked and stopped; render pending and synced as plain text. Or give the region a stable container that is always mounted and changes text only on a problem.",
  "evidence": "SessionSyncStatus applies role=\"status\" unconditionally; the test 'it is a status and no control' asserts role=\"status\" on every non-none state (STATES.length - 1). The sibling HubShareControl uses the same pattern, so this is consistent but repeats the same noise. Not verified with a screen reader.",
  "confidence": "low",
  "reviewer": "review-ui-ux"
 },
 {
  "id": "F-066",
  "severity": "minor",
  "file": "apps/desktop/src/session/sessionSync.ts",
  "quote": "pending: \"Sync pending\",",
  "problem": "The visible label does not name what is being synced or where: 'Synced', 'Sync pending', 'Sync failing'. It sits directly after the Team Hub share control, whose own state word reads 'Off' / shared. The title bar can read 'Off  Synced', two unrelated Hub features side by side, and only the hover tooltip says the sync is a copy of history to the Team Hub.",
  "impact": "A person who has not read the guide cannot tell that 'Off' (live share) and 'Synced' (history copy) are different mechanisms, or that 'Synced' while sharing is Off is not a contradiction. Nielsen #2 (match the real world) and #4 (consistency of terms: the share is 'Team Hub', the sync is not).",
  "suggested_fix": "Put the destination in the visible text, for example 'Hub sync pending', 'Hub synced', 'Hub sync failing', or add a small icon and aria-label that names the Team Hub. Keep the label in step with sessionSyncLabel and the tests that pin it.",
  "evidence": "SESSION_SYNC_LABEL values carry no 'Hub' or 'Team Hub'; the title-bar test asserts previousElementSibling is .hub-share, so the two are adjacent by design. Visual adjacency is inferred from the code and the DOM test, not from a render.",
  "confidence": "medium",
  "reviewer": "review-ui-ux"
 },
 {
  "id": "F-067",
  "severity": "info",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json",
  "quote": "\"value\": \"200531777+MrCipherSmith@users.noreply.github.com\",",
  "problem": "flow.json records the signer identity of each AC confirmation as a GitHub noreply address (derived from git config user.email), repeated in history and in every signature entry. The repository is public. It is a noreply alias, not a private mailbox, and it is the owner's own already-public commit identity, so this is not a leak of a private address.",
  "impact": "Personal-data surface in a public repo; low because the alias is the one already in every commit author line. Noted so the owner can decide, since the dispatches say no e-mail addresses in committed files.",
  "suggested_fix": "None required. If the project wants no identity in flow records, sign with --signed-by using a handle instead of the derived address.",
  "evidence": "flow.json history entries 'ac-confirmed ... (signed: 200531777+...@users.noreply.github.com [derived])' and the signatures array, 18 entries each.",
  "confidence": "high",
  "reviewer": "review-architecture"
 },
 {
  "id": "F-068",
  "severity": "info",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/resolved/T10.implement.json",
  "quote": "\"usedBytes\": 0,",
  "problem": "The resolved-context budget block of T5, T10 and T13 reports usedBytes 0 while listing 9-13 must_read/on_demand entries with non-zero bytes (e.g. 2654, 4676). The accounting field does not reflect the entries it describes.",
  "impact": "Machine-written gate input with an inconsistent budget counter; cannot trigger the 131072 limit, so no behavioural effect seen. Possibly a tool quirk where bundled sources are not counted.",
  "suggested_fix": "None for this PR; if the counter is meant to sum entry bytes, report it to the tool owner.",
  "evidence": "Same usedBytes: 0 with non-zero per-entry bytes in resolved/T5, T10, T13 JSON.",
  "confidence": "medium",
  "reviewer": "review-architecture"
 },
 {
  "id": "F-069",
  "severity": "info",
  "file": "docs/docs/guides/team-hub-session-sync.md",
  "quote": "Session sync copies the history of your interactive Keryx sessions to a Team",
  "problem": "The user guide, the cli-reference rows and the mkdocs/index entries describe session sync as available behaviour with no 'not released' note, while the spec and README of this same change say P2b is implemented in a pull request into the package branch, not merged and not released.",
  "impact": "If docs/docs is published from a branch that ships before the feature is released, readers get instructions for commands that do not exist in their build. Not a structural defect; it depends on how docs are published.",
  "suggested_fix": "Confirm docs/docs is only published at release, or add the same 'not released' delivery-state line the requirements docs carry.",
  "evidence": "docs/requirements/hub-session-sync/specification.md section 5.2 delivery-state paragraph versus docs/docs/guides/team-hub-session-sync.md, which has no such paragraph.",
  "confidence": "low",
  "reviewer": "review-architecture"
 },
 {
  "id": "F-070",
  "severity": "info",
  "file": "src/commands/acp.ts",
  "quote": "const SESSION_SYNC_EXIT_FLUSH_MS = 3_000;",
  "problem": "The exit-flush deadline of the session sync sender is defined twice: privately in src/commands/acp.ts and exported from src/commands/shell.ts (`export const SESSION_SYNC_EXIT_FLUSH_MS = 3_000;`). The same \"flush, then stop\" exit sequence is also written out at four exits (acp finally, TUI finally, readline finally, signal shutdown). The policy of a session-layer component (sender) is therefore owned by two command modules, not by src/session/sync/sender.ts. acp.ts already imports from ./shell, so the constant was reachable.",
  "impact": "Changing the deadline in one command leaves the other on the old value. No wrong behaviour today; both are 3000. The duplication itself belongs to review-clean-code; it is listed here only for the placement of the policy.",
  "suggested_fix": "Export the deadline (and optionally a `closeSessionSyncSender(sender)` doing flush then stop) from src/session/sync/sender.ts and use it in shell.ts and acp.ts.",
  "evidence": "diff of src/commands/acp.ts adds `const SESSION_SYNC_EXIT_FLUSH_MS = 3_000;`; diff of src/commands/shell.ts adds `export const SESSION_SYNC_EXIT_FLUSH_MS = 3_000;`. src/commands/acp.ts already imports `GRANT_REFRESH_TIMEOUT_MS, realMakeProvider, resolveTuiStartup, withSavedBaseUrls` from \"./shell\".",
  "confidence": "high",
  "reviewer": "review-architecture"
 },
 {
  "id": "F-071",
  "severity": "info",
  "file": "src/commands/shell.ts",
  "quote": "export function preserveThenFlushSessionSync(",
  "problem": "A sender-lifecycle helper (`preserveThenFlushSessionSync`) and its constant are added to src/commands/shell.ts, a file the repository is already splitting (shell god-file split program). The helper has no shell-specific content: it composes a finalizer and `SessionSyncSender.flush`. It sits in the command module only because the signal handler is there.",
  "impact": "Adds to the god file and makes the sender's exit contract (flush after the finalizer, even when it throws) discoverable only from shell.ts; the acp exit path re-implements it inline without the try/finally ordering guarantee. No violation of a named rule; observation only.",
  "suggested_fix": "If F-001 is taken, move this helper next to the sender so both commands share one exit sequence.",
  "evidence": "diff of src/commands/shell.ts: helper defined at module level; src/commands/acp.ts `finally` calls `sessionSync.flush(...)` then `sessionSync.stop()` directly.",
  "confidence": "medium",
  "reviewer": "review-architecture"
 },
 {
  "id": "F-072",
  "severity": "info",
  "file": "src/session/sync/index.ts",
  "quote": "export * from \"./sender\";",
  "problem": "The barrel of the session-sync module now re-exports sender.ts, which imports `HubConnector` from src/hub/connector. A consumer that wants only the local bookkeeping (state, outbox, status, signal) and imports the barrel now loads the Hub connector and its filesystem and network dependencies. The direction (session depends on hub) has no cycle: src/hub has no import of src/session.",
  "impact": "Not a violation of a named rule; noted because the barrel's header says the network code is `hub-client` and `uploader`, while `sender` also reaches the Hub through the connector.",
  "suggested_fix": "None required. If startup cost or a later cycle matters, let callers import the leaf files, or take `hubBindingResolver` into its own file so the barrel's heavy dependency is opt-in.",
  "evidence": "index.ts and the imports of sender.ts in the diff; keryx ctx rg 'from \"(\\.\\./)+session' src/hub (non-test) found no match.",
  "confidence": "medium",
  "reviewer": "review-architecture"
 },
 {
  "id": "F-073",
  "severity": "info",
  "file": "src/hub/connector.ts",
  "quote": "url: url.replace(/\\/$/, \"\"), projectId, checkoutId: old?.checkoutId ?? randomUUID(), tokenEnv: this.options.tokenEnv ?? \"KERYX_HUB_TOKEN\"",
  "problem": "Pre-existing: connecting again without `--token-env` resets the binding's `tokenEnv` to KERYX_HUB_TOKEN (and drops lastRevisionId/lastAppliedRevisionId). This change keeps the session sync mode across the same re-connect, so a checkout connected with `--token-env TEAM_SYNC_TOKEN` and mode `auto` keeps `auto` and from then on reads the personal token from a different variable than the one the `session-sync` notice named.",
  "impact": "Not blocking and not caused by this change. Sync after such a re-connect would look for the token in KERYX_HUB_TOKEN; how the uploader reports that was not traced in this wave.",
  "suggested_fix": "Recommended follow-up issue: keep `old.tokenEnv` on a re-connect that names none, the same way the mode is kept.",
  "evidence": "base-diff: the line is identical on base 9f6f352d and head; the new lines directly below it keep `sessionSync`. sender.ts:94 reads `tokenEnv` from the stored binding.",
  "confidence": "medium",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-074",
  "severity": "info",
  "file": "src/session/sync/uploader.ts",
  "quote": "const upload = serializeSessionForUpload(env.sessionDir, env.git !== undefined ? { git: env.git } : undefined);",
  "problem": "In `auto` mode every completed turn leads, 500 ms later, to a synchronous pass over the whole session inside the interactive process (the full-screen shell, the readline shell, the agent server the desktop app talks to): both transcript files are read and parsed, every line's text goes through the path withholder and through `redactSensitiveText` until it stops changing (two passes or more for a line the first pass changed), every line is canonicalised and stringified again for its size, and the prefix digest chain is hashed three times per request (`prefixDigest`, `decideArchiveUpload`, `withLines`). The work grows with the archive, not with the turn, and nothing is cached between turns; a chunked upload repeats the hash chain per chunk. The start drain does the same for every pending session 1.5 s after a shell starts. On base no per-turn work of this kind ran. How long it takes on a real long session was not measured (no run allowed). If true: major, the shell or the desktop stream stalls after every turn of a long session for as long as the pass takes.",
  "impact": "Unmeasured. A stall of the event loop delays keystrokes, rendering and the agent server's stream.",
  "suggested_fix": "Check: time `serializeSessionForUpload` plus `materialOf` and one `nextStep` on a session with a 20 MB archive (and on one at the default `maxArchiveLines`, 100000) and compare with the frame budget of the full-screen shell.",
  "evidence": "Read: uploader.ts `runUpload` calls `serializeSessionForUpload` on every call, with no cache; sender.ts `syncSession` calls it per round (up to `MAX_UPLOAD_ROUNDS`); upload-serializer.ts `toUploadLines` -> `toUploadLine` -> `scrub` -> `redactToFixedPoint` (synchronous, up to `MAX_REDACTION_PASSES`); upload-plan.ts `materialOf` (`archiveBytes: upload.archive.lines.map(bytesOf)`), `nextStep` -> `decideArchiveUpload`, `withLines` -> `prefixDigestAt`. Refute: looked for a size cut-off, a worker or a yield between lines: none.",
  "confidence": "medium",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-075",
  "severity": "info",
  "file": "src/commands/shell.ts",
  "quote": "const sessionSync = (runtime.startSessionSync ?? startSessionSyncSender)({ onOutcome: sessionSyncOutcomeObserver() });",
  "problem": "The sender is started about 430 lines before the first `try` whose `finally` flushes and stops it. Awaited calls in between (`refreshSavedGrants`, `buildOrientation`, `loadLinkedProjectsPromptBlock`, `resolveTuiStartup`) can reject; then nothing calls `stop()`. src/cli.ts sets `process.exitCode` and does not call `process.exit`, so an upload the start drain began (1.5 s after start, `auto` with a pending entry) keeps the process alive until its requests end. Which of those calls rejects in practice was not established. If true: minor, a failed start leaves the process running until the in-flight upload ends or times out.",
  "impact": "Unshown. At worst a shell that failed to start does not return to the prompt for the length of one request timeout chain.",
  "suggested_fix": "Check: in shell-session-sync.test.ts make `checkVersion` or the startup resolution reject after the sender was started and assert `stop` was called; or start the sender inside the first try.",
  "evidence": "Read: shell.ts start site and the list of awaits between it and the full-screen `try` (`keryx ctx rg \"throw |process\\.exit|await \" src/commands/shell.ts`, lines between the start and the try); src/cli.ts has `process.exitCode = ...` only. The sender's timers are unreferenced; its requests are not.",
  "confidence": "low",
  "reviewer": "review-degradation"
 },
 {
  "id": "F-076",
  "severity": "info",
  "file": "apps/desktop/src/session/reducer.ts",
  "quote": "sessionSync: undefined, lostReason: c.held ? reason : c.lostReason,",
  "problem": "Checked: the sync state is cleared on release and a reload gets keryx's resent state (src/acp/session-sync-status.ts resend, which sends nothing for state none). No defect found; recorded as a verified path.",
  "reviewer": "review-frontend",
  "impact": "Not stated by the reviewer.",
  "suggested_fix": "Not given by the reviewer.",
  "evidence": "sessionSync: undefined, lostReason: c.held ? reason : c.lostReason,",
  "confidence": "medium"
 },
 {
  "id": "F-077",
  "severity": "info",
  "file": "src/commands/sessions-sync.ts",
  "quote": "in this project. Nothing was sent. Use `keryx sessions list`.",
  "problem": "findSession returns undefined both for no match and for an ambiguous prefix or title, so an ambiguous id is reported as an unknown session.",
  "impact": "A user who types a short prefix shared by two sessions is told the session does not exist, and the exit code and the JSON refusal code `unknown-session` say the same. Same behaviour as `sessions export`, so not new to this change.",
  "suggested_fix": "Optional: say 'no session, or more than one, matches' in the message, or leave as is for consistency with export and fork.",
  "evidence": "src/session/store.ts findSession: returns the match only when matches.length === 1, else undefined.",
  "confidence": "high",
  "reviewer": "review-frontend"
 },
 {
  "id": "F-078",
  "severity": "info",
  "file": "src/hub/session-sync-mode.test.ts",
  "quote": "await f.connector.submit(\"nothing\").catch(() => undefined);",
  "title": "Test swallows every submit error before asserting on binding fields",
  "problem": "The call only serves to leave the binding untouched or populated; its outcome is ignored, so the test does not show what it ran for.",
  "suggested_fix": "Drop the call; the copies are rewritten explicitly below it.",
  "reviewer": "review-frontend",
  "impact": "Not stated by the reviewer.",
  "evidence": "await f.connector.submit(\"nothing\").catch(() => undefined);",
  "confidence": "medium"
 },
 {
  "id": "F-079",
  "severity": "info",
  "file": "src/session/sync/status.ts",
  "quote": "const shown = new Map<string, Shown>();",
  "title": "Module-level notification map grows with each uploaded session directory and is never pruned",
  "problem": "`shown` keeps one record per session directory this process uploaded; only `resetSessionSyncStatusFeed` (tests) clears it. The comment states the cost is one small record per session.",
  "suggested_fix": "None required. If a long-lived host is measured to matter, drop the entry when a session is deleted or archived.",
  "reviewer": "review-frontend",
  "impact": "Not stated by the reviewer.",
  "evidence": "const shown = new Map<string, Shown>();",
  "confidence": "medium"
 },
 {
  "id": "F-080",
  "severity": "info",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json",
  "quote": "\"value\": \"200531777+MrCipherSmith@users.noreply.github.com\"",
  "title": "Flow record stores a derived git identity (GitHub noreply address) in a public repository",
  "suggested_fix": "Optional: record confirmations with an explicit `--signed-by` handle instead of the derived address, or accept this as known flow-CLI output.",
  "reviewer": "review-highload",
  "problem": "Flow record stores a derived git identity (GitHub noreply address) in a public repository",
  "impact": "Not stated by the reviewer.",
  "evidence": "\"value\": \"200531777+MrCipherSmith@users.noreply.github.com\"",
  "confidence": "medium"
 },
 {
  "id": "F-081",
  "severity": "info",
  "file": "src/session/sync/status.ts",
  "quote": "const shown = new Map<string, Shown>();",
  "problem": "The status feed's `shown` map gets one record per session directory the process ever reported an upload outcome for, and is never pruned (only a test reset clears it).",
  "impact": "Trigger: a long-lived `keryx acp` process (desktop client) that uploads many sessions over days. Growth is one small record per session, bounded by the number of sessions in the data directory, so no exhaustion is shown; noted for the owner of the feed.",
  "suggested_fix": "None needed now; prune the entry when a session is released from the connection, or cap the map, if sessions per process ever become unbounded.",
  "evidence": "src/session/sync/status.ts: `shown.set(sessionDir, {...})` in noteSessionSyncOutcome, `shown.clear()` only in resetSessionSyncStatusFeed. The file is in another slice; read for context.",
  "confidence": "high",
  "reviewer": "review-highload"
 },
 {
  "id": "F-082",
  "severity": "info",
  "file": "src/hub/session-sync-mode.test.ts",
  "quote": "process.chdir(current.cwd);",
  "title": "Tests mutate process-global cwd, env and console.log",
  "suggested_fix": "None needed now.",
  "reviewer": "review-highload",
  "problem": "Tests mutate process-global cwd, env and console.log",
  "impact": "Not stated by the reviewer.",
  "evidence": "process.chdir(current.cwd);",
  "confidence": "medium"
 },
 {
  "id": "F-083",
  "severity": "info",
  "file": "src/session/sync/sender.ts",
  "quote": "fetch: (input, init) => base(input, { ...init, signal: init.signal ? AbortSignal.any([init.signal, abandoned]) : abandoned }),",
  "problem": "One AbortSignal.any composite is created per Hub request over the lifetime of a process-long `abandoned` signal. In runtimes that hold dependent signals strongly this would grow with the number of requests; the spec's wording and current engines release them, so this is a note, not a defect, and it was not verified for this runtime.",
  "impact": "None shown. Worth a test that counts request-signal listeners after many uploads if the sender is meant to live for days.",
  "suggested_fix": "None required; if the runtime retains them, build the composite once per upload instead of per request.",
  "evidence": "sender.ts Sender constructor; no runtime check done (read-only round).",
  "confidence": "low",
  "reviewer": "review-highload"
 },
 {
  "id": "F-084",
  "severity": "info",
  "file": "apps/desktop/src/styles.css",
  "quote": ".session-sync-state { font-size: var(--fs-sm); color: var(--fg-subtle); white-space: nowrap; }",
  "title": "Unverified: the new nowrap title-bar label at the narrowest window width",
  "problem": "The label ('Sync pending' ... 'Sync stopped') is a nowrap, non-shrinking flex item placed after .hub-share in .titlebar-session-controls (inside .titlebar-left, min-width:0 in a minmax(0,1fr) grid track). The title (.titlebar-title: flex:1; min-width:0; ellipsis) absorbs shrink first, so the likely outcome is a shorter title, not a clipped label. Whether the left cluster (sidebar toggle, Telegram, Team Hub switch + state, sync label, title) still fits at the narrowest window the desktop client allows was not measured.",
  "reviewer": "review-layout",
  "impact": "Not stated by the reviewer.",
  "suggested_fix": "Not given by the reviewer.",
  "evidence": ".session-sync-state { font-size: var(--fs-sm); color: var(--fg-subtle); white-space: nowrap; }",
  "confidence": "medium"
 },
 {
  "id": "F-085",
  "severity": "info",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/journal.md",
  "quote": "signed: 200531777+MrCipherSmith@users.noreply.github.com [derived]",
  "problem": "The journal records the author's GitHub noreply address (numeric id plus login) in every ac-confirmed line, 18 times.",
  "impact": "A GitHub noreply address is the public-by-design alias, so this is not a secret and not a defect; noted only because the brief asks about personal data in flow records and the repository is public.",
  "suggested_fix": "None required. If the owner wants flow journals free of any account identifier, the flow tooling would have to stop writing the signer; not a change for this PR.",
  "evidence": "journal.md ac-confirmed lines for AC1..AC18.",
  "confidence": "high",
  "reviewer": "review-logic"
 },
 {
  "id": "F-086",
  "severity": "info",
  "file": "src/session/sync/uploader.test.ts",
  "quote": "expect(existsSync(lockOf(local.dir))).toBe(true);\n      during.push(filesIn(local.dir));",
  "title": "An assertion inside a transport hook surfaces as a retried transport failure, not as the assertion",
  "problem": "Hooks run inside the wrapped fetch, so a failing `expect` there is thrown into HubSyncClient.exchange, which turns it into a HubSyncTransportError and retries it (three tries). The test still fails, through a later assertion on the outcome or on `during`, but the original message is lost.",
  "suggested_fix": "Optional: have the hook record the violation in an array and assert on that array after the call.",
  "reviewer": "review-logic",
  "impact": "Not stated by the reviewer.",
  "evidence": "expect(existsSync(lockOf(local.dir))).toBe(true);\n      during.push(filesIn(local.dir));",
  "confidence": "medium"
 },
 {
  "id": "F-087",
  "severity": "info",
  "file": "src/session/sync/outbox.ts",
  "quote": "Read-modify-write on one entry is not locked: the single background sender and",
  "problem": "The header states the sender and the turn hook are the only writers, but each `keryx shell` / `keryx acp` process runs its own sender, plus `keryx sessions sync`; all share one outbox directory. Between `removeOutboxEntryIfUnchanged` reading the revision and `unlinkIfPresent`, another process can `enqueueOutboxEntry` for the same session; that turn's entry is then unlinked.",
  "impact": "Narrow window, and bounded: the next turn of the session queues it again and the upload sends the whole current history by counters, not by entry, so nothing is lost for good. Noted because the stated single-writer premise is not what the processes do.",
  "suggested_fix": "None needed now; correct the header to name the cross-process case, or take the per-session upload lock around the revision check and unlink.",
  "evidence": "slice-09 outbox.ts header and removeOutboxEntryIfUnchanged; sender.ts startSessionSyncSender (one per process).",
  "confidence": "medium",
  "reviewer": "review-logic"
 },
 {
  "id": "F-088",
  "severity": "info",
  "file": "src/commands/sessions.ts",
  "quote": "sync: sessionSyncStatus(sessionDir(cwd, s.id))",
  "problem": "`keryx sessions list` now reads two more small files per session (the sync state and the outbox entry) through `sessionSyncStatus`, one pair per row, with no batching.",
  "impact": "Linear in the number of sessions of the project, the same order as `listSessions`, which already reads one summary per session. Both readers return absent on an unusable file and never throw. No measurement was supplied; at a few hundred sessions this is a few hundred tiny reads on a one-shot command, not a hot path.",
  "suggested_fix": "None needed. If a project with thousands of sessions makes the listing slow, read the outbox once with `listOutboxEntries` and look rows up in a map, as `queuedTargets` in sessions-sync.ts already does for the other command.",
  "evidence": "src/session/sync/status.ts `sessionSyncStatus` calls `readSessionSyncState` and `readOutboxEntry` (one `readConfigFile` each); the call sits inside the `listSessions(cwd).map(...)` of the `list` branch.",
  "confidence": "medium",
  "reviewer": "review-performance"
 },
 {
  "id": "F-089",
  "severity": "info",
  "file": "src/commands/sessions.ts",
  "quote": "import { sessionsCommand } from \"./sessions-sync\";",
  "problem": "`sessions.ts` imports `sessions-sync.ts` at the top, and that pulls `session/sync/sender` (which imports `hub/connector`) into every `keryx sessions list|fork|export|path` start, although only `sessions sync` uses it.",
  "impact": "Command start cost for the other sessions subcommands, unmeasured. Only a problem if `hub/connector` is heavy at load; if the CLI already loads the sessions command lazily, it costs nothing for other commands.",
  "suggested_fix": "If a startup measurement shows a cost, load it where it is used: `const { sessionsSyncCommand } = await import(\"./sessions-sync\")` inside the `sync` branch.",
  "evidence": "src/session/sync/sender.ts line 25: `import { HubConnector, readSessionSyncMode, type SessionSyncMode } from \"../../hub/connector\";`. No before/after timing in the payload.",
  "confidence": "low",
  "reviewer": "review-performance"
 },
 {
  "id": "F-090",
  "severity": "info",
  "file": "src/commands/shell.ts",
  "quote": "await sessionSync.flush(SESSION_SYNC_EXIT_FLUSH_MS);",
  "problem": "Every exit of `keryx shell` (full-screen, readline, signal) and of `keryx acp` now waits up to 3 s for session history to reach the Hub. On the fall-through from the full-screen shell to readline the flush runs twice, once in each `finally`.",
  "impact": "Worst case adds 3 s to process exit when an upload is in flight and the Hub is slow; zero when nothing is queued, assuming the sender's `flush` returns at once on an idle sender (the sender is outside this slice). The bound is constant, named and covered by tests, and the second flush on fall-through is bounded by the same deadline. A design choice of hub-session-sync 5.2, not a defect.",
  "suggested_fix": "None needed. Only if exit latency is reported: lower the constant, or skip the flush when the outbox is empty.",
  "evidence": "SESSION_SYNC_EXIT_FLUSH_MS = 3_000 in src/commands/shell.ts and src/commands/acp.ts; the call sites sit in the `finally` of the TUI branch, the readline `finally`, `preserveThenFlushSessionSync` and the acp `finally`.",
  "confidence": "medium",
  "reviewer": "review-performance"
 },
 {
  "id": "F-091",
  "severity": "info",
  "file": "src/session/sync/sender.ts",
  "quote": "recordOutboxFailure(sessionDir, \"failing\", { code: outcome.code, message: outcome.message, nextAttemptAt: after(cappedDelayMs()) }, dataDir, nowIso);",
  "problem": "A non-retryable failure and a `failing` or `blocked` entry stay in the outbox and are retried at the 15 minute cap indefinitely; each retry that gets past the settings read re-runs the full serialization of F-003. The cap bounds the rate (one attempt per entry per 15 min), so it is not a leak, and the outbox holds one small file per session.",
  "impact": "Bounded background cost per stuck session; noted for completeness. Not an issue unless many sessions are stuck at once.",
  "suggested_fix": "None required. Consider a longer cap or a stop for a failure class that cannot change without a person (the `blocked` reasons already tell the person what to do).",
  "evidence": "sender.ts `recordOutcome` cases `blocked`, `failed` (non-retryable) and `unreadable` all set `nextAttemptAt: after(cappedDelayMs())`; `scheduleNext` re-arms the timer from the earliest `nextAttemptAt`.",
  "confidence": "medium",
  "reviewer": "review-performance"
 },
 {
  "id": "F-092",
  "severity": "info",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/acceptance-criteria.md",
  "quote": "- AC8: (spec AC-15) A session with a line over the Hub's line limit",
  "problem": "PR body row 'AC-15 | uploader.test.ts, upload-plan.test.ts' differs from the frozen verify command for this criterion, which runs only src/session/sync/uploader.test.ts. Unverified whether upload-plan.test.ts asserts the limit-stop reason; it is outside this slice.",
  "reviewer": "review-pr-contract",
  "impact": "Not stated by the reviewer.",
  "suggested_fix": "Not given by the reviewer.",
  "evidence": "- AC8: (spec AC-15) A session with a line over the Hub's line limit",
  "confidence": "medium"
 },
 {
  "id": "F-093",
  "severity": "info",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/acceptance-criteria.md",
  "quote": "- AC17: Two installations with separate data directories and different checkout paths upload to one real in-process Hub",
  "problem": "PR body says 'The integration test runs three installations'; the frozen criterion says two. sync-integration.test.ts builds named installations through install(w, { name: ... }) (a, d, fixture, ...), but I did not confirm three are live in one test. Unverified; no contradiction filed.",
  "reviewer": "review-pr-contract",
  "impact": "Not stated by the reviewer.",
  "suggested_fix": "Not given by the reviewer.",
  "evidence": "- AC17: Two installations with separate data directories and different checkout paths upload to one real in-process Hub",
  "confidence": "medium"
 },
 {
  "id": "F-094",
  "severity": "info",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json",
  "quote": "\"title\": \"Self-review and prepare draft PR\",\n      \"kind\": \"review\",\n      \"origin\": \"scaffold\",\n      \"status\": \"todo\"",
  "problem": "flow.json at the head has status in-progress and T4 (self-review) still todo, while the PR is presented as complete. No PR claim is contradicted (the body says nothing about T4); noted because the flow state shows an open review task. Unverified whether flow.json is updated before merge.",
  "reviewer": "review-pr-contract",
  "impact": "Not stated by the reviewer.",
  "suggested_fix": "Not given by the reviewer.",
  "evidence": "\"title\": \"Self-review and prepare draft PR\",\n      \"kind\": \"review\",\n      \"origin\": \"scaffold\",\n      \"status\": \"todo\"",
  "confidence": "medium"
 },
 {
  "id": "F-095",
  "severity": "info",
  "file": "src/acp/session-sync-status.test.ts",
  "quote": "describe(\"AC16 — the shell profile tells the client how a session's sync stands\", () => {",
  "problem": "The PR body maps tests to \"Acceptance criteria (specification section 11)\", where AC-16 is \"Import uploads documents of the new kinds\" (docs/requirements/hub-session-sync/specification.md:614). This test is labelled AC16 but covers the flow's own acceptance criterion AC16 (the status notice and update; .metaproject/flows/531-2026-12-07-hss-p2b-uploader/acceptance-criteria.md:34). The PR body table lists no row for the status indicator, which spec section 7 row 552 names (\"Shell and desktop | ... sync status indicator\"), so the indicator work has no stated acceptance mapping.",
  "impact": "A reader matching test names against specification section 11 reads this file as a test of import; the indicator criterion is invisible in the PR's acceptance table.",
  "suggested_fix": "Label the test by the flow's criterion (for example \"flow 531 AC16\") or by its spec row, and add an indicator row to the PR body's table.",
  "evidence": "specification.md:614 versus session-sync-status.test.ts describe title and flow 531 acceptance-criteria.md:34.",
  "confidence": "medium",
  "reviewer": "review-pr-contract"
 },
 {
  "id": "F-096",
  "severity": "info",
  "file": ".metaproject/reviews/2026-12-07-review-flow-github-com-mrciphersmith-keryx-pull-1396/pr-context.md",
  "quote": "The personal token is read at send time from the environment variable the binding names. It is not written to the outbox, the sync state, a log, an error message or command output.",
  "title": "PR body has no checklist boxes; the rows checked are its prose claims (unverified where noted)",
  "problem": "The body carries no checklist, so no box contradicts the diff. Claims checkable against slice-06: backoff 5 s doubling to 15 min and failing after 5 attempts (outbox.test.ts pins 5_000 ... 900_000 and OUTBOX_MAX_ATTEMPTS = 5: consistent); no token in outbox, sync state, error messages (hub-client.test.ts, sender.test.ts and status.test.ts assert the token is absent from errors, stored files and notice lines: consistent); KERYX_SESSION_SYNC=off makes the sender inert (sender.test.ts: consistent; it also asserts process.env value is 'off', so it depends on the test preload, which is outside this slice and was not opened). Documentation outside the diff was not examined for this slice: it contains tests only and changes no user-visible string.",
  "reviewer": "review-pr-contract",
  "impact": "Not stated by the reviewer.",
  "suggested_fix": "Not given by the reviewer.",
  "evidence": "The personal token is read at send time from the environment variable the binding names. It is not written to the outbox, the sync state, a log, an error message or command output.",
  "confidence": "medium"
 },
 {
  "id": "F-097",
  "severity": "info",
  "problem": "The PR body acceptance table does not list AC-6 (append from another installation or principal rejected), although the integration test of slice-07 exercises it: it writes another installation's sync state into an intruder session and asserts refusals of 403/404. The plan assigns AC-6 to P1 (the Hub side), so the omission may be deliberate; the table is incomplete only if the client side is meant to claim it.",
  "impact": "A reader of the table cannot see that the client side is tested against the Hub's origin and owner checks.",
  "suggested_fix": "Add the row, or state that AC-6 is P1's and only exercised here.",
  "evidence": "implementation-plan.md P1 row lists AC-6, AC-13, AC-33; the P2 row does not list AC-6. Unverified which the author intends.",
  "confidence": "low",
  "reviewer": "review-pr-contract"
 },
 {
  "id": "F-098",
  "severity": "info",
  "file": "src/session/sync/uploader.test.ts",
  "problem": "Unverified rows: the PR body's CI list shows most checks pending, so no claim that depends on CI can be settled from this slice. The body's 'Not verified' statement (only the in-process Hub was used) matches slice 08, where every test uses createSyncHarness.",
  "impact": "None; recorded so the claim rows are accounted for.",
  "suggested_fix": "None.",
  "evidence": "pr-context.md CI and Not verified sections; slice-08 header comment 'No Hub answer is invented'.",
  "confidence": "medium",
  "reviewer": "review-pr-contract"
 },
 {
  "id": "F-099",
  "severity": "info",
  "file": ".metaproject/flows/531-2026-12-07-hss-p2b-uploader/flow.json",
  "quote": "\"source\": \"git config user.email in this checkout — this is who RAN the command, which is not necessarily who signed. Pass --signed-by to record the actual signer.\"",
  "problem": "flow.json records the committer's GitHub noreply address 36 times (18 `ac-confirmed` history details and 18 `signatures[].identity.value`), in a public repository. It is machine-written by the flow CLI from `git config user.email`.",
  "impact": "None beyond what the commits already publish: the value is a GitHub-issued pseudonymous noreply alias, not a mailbox, and it is the author address of the commits in this very range. No secret or private contact detail is disclosed. Recorded so the round shows the value was seen and judged, not missed.",
  "suggested_fix": "No change asked. If the project ever wants flow records free of any address, that is a change to the flow CLI's signature record for every flow, not to this package.",
  "evidence": "Read slice-02 in full (flow.json section). `keryx ctx rg -c \"users.noreply.github.com\" .metaproject/flows --glob flow.json` lists 121 tracked flow.json files carrying the same shape (shared law 4: an established sibling convention). `git log -3 --format='%h %ae' 9870d1f3f` shows an author address on each of the three head commits (the routed output redacts the value, so equality with the flow.json value was not compared character by character).",
  "confidence": "high",
  "reviewer": "review-security-code"
 },
 {
  "id": "F-100",
  "severity": "info",
  "file": "docs/docs/guides/team-hub-session-sync.md",
  "quote": "- the absolute path of the project, as text to display, and the name of the\n  machine (its host name).",
  "problem": "The section 'What is uploaded, and what never is' reads as the complete list of what leaves the machine, and it does not name the installation identifier. The uploader passes it into the create request (`createRequestOf(material, env.installationId, env.machineLabel)` in src/session/sync/uploader.ts), and the append, replace and context requests carry `installationId` as well (protocol.md, Idempotency).",
  "impact": "No attacker gain: the identifier is a random UUID written by src/session/sync/state.ts (`installationId: randomUUID()`), not derived from the machine or the person. A reader who takes the list as exhaustive is told slightly less than what the Hub stores about the installation.",
  "suggested_fix": "Add one bullet to the 'Uploaded' list: a random identifier of this Keryx installation, which the Hub uses to accept writes only from the installation that created the copy.",
  "evidence": "src/session/sync/uploader.ts `const request = createRequestOf(material, env.installationId, env.machineLabel);`; src/session/sync/state.ts `installationId: randomUUID()`; the guide's own last section says 'Only the Keryx installation that created a Hub copy writes to it', which presupposes the identifier. The request body beyond these two arguments was not enumerated field by field in this wave.",
  "confidence": "medium",
  "reviewer": "review-security-code"
 },
 {
  "id": "F-101",
  "severity": "info",
  "file": "src/commands/sessions-sync.ts",
  "quote": "return { ...head, code: outcome.code, message: outcome.message, retryable: outcome.retryable };",
  "problem": "The `--json` answers carry the recorded upload message as it is, while the table form of the same data is passed through `terminalSafe`. `JSON.stringify` escapes U+0000..U+001F only, so DEL, the C1 controls (U+0080..U+009F) and bidi controls in a message reach stdout raw. The message can be the Hub's own `error.message` (hub-client.ts `parseErrorBody` cuts the token and the length, not control characters). Same shape in `keryx sessions list --json` (`sync.detail`) and in `resultJson` for `stopped`, `blocked` and `unreadable`.",
  "impact": "None shown. It needs a Hub that answers with a crafted error message and a person who prints the JSON to a terminal that acts on 8-bit C1 or bidi characters; the Hub is the trusted side of this contract (hub-client.ts says so) and JSON output is for programs. `sessions list --json` already prints `title` the same way on the base branch, so this follows the existing convention for JSON output.",
  "suggested_fix": "No change required. If JSON output is ever meant to be terminal-safe too, apply `terminalSafe` to `message`/`detail` once where the record is read (`sessionSyncStatus`, and where the uploader builds a `failed` outcome) instead of at each printer. What would settle it: a decision whether `--json` output is in the terminal-safety contract.",
  "evidence": "src/commands/sessions-sync.ts `resultJson` (message raw) vs `finish` (table line wrapped in `terminalSafe`); src/commands/sessions.ts list `--json` row `sync: sync.state === \"none\" ? null : sync` vs `syncTroubleLine` (wrapped); src/session/sync/hub-client.ts `scrubDetail` (token and length only); src/session/sync/uploader.ts:292 `failed(error.code ?? \"unknown\", error.message, retryable)`.",
  "confidence": "medium",
  "reviewer": "review-security-code"
 },
 {
  "id": "F-102",
  "severity": "info",
  "file": "src/commands/sessions-sync.ts",
  "quote": ".entries.filter((entry) => resolveProjectRoot(entry.projectPath) === project)",
  "problem": "`keryx sessions sync` without an id picks outbox entries by the `projectPath` the entry file states and uploads the directory the same file states in `sessionDir`, under the binding of the current checkout. Nothing checks that `entry.sessionDir` is a session directory of that project (`sessionDir(project, entry.sessionId, dataDir)`); `listOutboxEntries` checks only that the file name is the hash of the `sessionDir` it names. The background drain has the same shape (sender.ts:511-525 resolves the binding from `entry.projectPath` and uploads `entry.sessionDir`).",
  "impact": "None shown. An entry whose two fields disagree can only come from a write into the owner-only outbox directory, and whoever can write there already reads every session and the token variable. The sender writes both fields from one session handle. Stated for the record because the Hub project a session's history goes to is decided by a field nothing cross-checks.",
  "suggested_fix": "No change required. Defence in depth, if wanted: in `queuedTargets` keep only entries whose `sessionDir` equals `sessionDir(project, entry.sessionId, dataDir)` (the function already builds that map for titles), and the same test before the upload in the sender's drain.",
  "evidence": "src/commands/sessions-sync.ts `queuedTargets`; src/session/sync/outbox.ts `listOutboxEntries` (`fileNameFor(entry.sessionDir) !== name`) and `writeOwnerOnlyFileAtomic`; src/session/sync/sender.ts:511-525. Not verified: whether `serializeSessionForUpload` refuses a directory outside the sessions store (uploader.ts:524 passes `env.sessionDir` straight in; the serializer is not in this slice).",
  "confidence": "low",
  "reviewer": "review-security-code"
 },
 {
  "id": "F-103",
  "severity": "info",
  "file": "src/session/sync/sender.ts",
  "quote": "if ((options.env ?? process.env)[SESSION_SYNC_SWITCH_ENV] === \"off\") return INERT_SENDER;",
  "problem": "The process switch that the test preload of this slice sets (`KERYX_SESSION_SYNC=off` in src/lib/test-preload.ts) matches the exact string `off` only. `0`, `false`, `OFF` or an empty value leave the sender running in whatever mode the binding stores. The code and the comment state `off` and nothing else, so this is the documented behaviour, not a defect of this slice; it is recorded because a switch whose purpose is to stop uploads fails open on any other spelling. The file belongs to another slice of this round.",
  "impact": "None shown in the code under review: the preload sets the exact value, and no caller that sets another spelling was found. What would settle it: a decision on whether the switch should accept the usual off spellings, or refuse to start on an unrecognised value.",
  "suggested_fix": "No change asked. If the owner wants the switch strict, treat any set value other than an explicit enabling one as off, or accept `off|0|false` case-insensitively.",
  "evidence": "src/session/sync/sender.ts `startSessionSyncSender`; src/lib/test-preload.ts `if (process.env.KERYX_SESSION_SYNC === undefined) { process.env.KERYX_SESSION_SYNC = \"off\"; }`. Search: `keryx ctx rg KERYX_SESSION_SYNC src` (18 matches, 8 files; the listing shown was partial, 16 of 18).",
  "confidence": "medium",
  "reviewer": "review-security-code"
 },
 {
  "id": "F-104",
  "severity": "info",
  "file": "apps/desktop/src/session/SessionView.tsx",
  "quote": "{visible && !host && ready ? <SessionSyncStatus s={s} /> : null}",
  "problem": "The gate has three terms. The DOM test drives `host` (remote) and the extension, but no fixture hides the indicator by `visible: false` or by a not-ready session, so those two terms are unpinned. This is a mutant_candidate (delete `visible &&`, delete `ready`); not run. The sibling HubShareControl line has the same gate, so this is shared with the existing switch.",
  "suggested_fix": "Optional: one mount with visible=false and one with a session that is not ready, each asserting no .session-sync-state.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "{visible && !host && ready ? <SessionSyncStatus s={s} /> : null}",
  "confidence": "medium"
 },
 {
  "id": "F-105",
  "severity": "info",
  "file": "src/commands/sessions.list.test.ts",
  "quote": "const entryFile = path.join(dataDir, \"sync\", \"outbox\", `${createHash(\"sha256\").update(dirOf(ids.pending)).digest(\"hex\")}.json`);",
  "problem": "The test hard-codes the outbox's private file layout (directory and sha256-of-session-dir file name) to corrupt one entry. If the layout changes, the write lands in a stray file and the later `cell(ids.pending) === \"\"` assertion fails loudly, but the failure points at the listing, not at this coupling. Same shape in sessions.sync.test.ts for the trusted binding copy name.",
  "suggested_fix": "Export a path helper from outbox.ts and the binding store and use it in both tests.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "const entryFile = path.join(dataDir, \"sync\", \"outbox\", `${createHash(\"sha256\").update(dirOf(ids.pending)).digest(\"hex\")}.json`);",
  "confidence": "medium"
 },
 {
  "id": "F-106",
  "severity": "info",
  "file": "src/session/sync/status.test.ts",
  "quote": "const hostile = sessionSyncStatusText({ state: \"failing\", reason: \"unknown\", detail: \"first\\nsecond \\u001b[31mred\" });\n      expect(hostile).not.toContain(\"\\n\");",
  "problem": "The hostile-input check asserts only absence of newline and ESC, with no positive assertion on what survives.",
  "impact": "A mutant that drops the whole detail (or the line) passes; the sanitiser is pinned only against 'contains control characters'.",
  "suggested_fix": "Add expect(hostile).toContain(\"first second\") (or the exact expected line).",
  "evidence": "Read the test; the same file asserts exact text for every other state.",
  "confidence": "medium",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-107",
  "severity": "info",
  "file": "src/session/sync/sender.test.ts",
  "quote": "const bind = (cwd: string, sessionSync: unknown): void => {",
  "problem": "The first test redefines inline the helper that the module already provides as `bindingStore` (cache root, hashed file name, binding JSON).",
  "impact": "Two copies of the on-disk binding layout in one file: a layout change must be edited twice and one copy is read as the other.",
  "suggested_fix": "Use `bindingStore(ws, w)` in the first test.",
  "evidence": "Compare the inline block with `function bindingStore` below it in the same file.",
  "confidence": "high",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-108",
  "severity": "info",
  "file": "src/session/sync/hub-client.test.ts",
  "quote": "test(\"settings, create, append, replace, context and the reads round-trip\"",
  "problem": "One test walks six routes and about a dozen behaviours in sequence, each step depending on the previous.",
  "impact": "A failure at step two hides steps three to six and the name does not say which behaviour broke.",
  "suggested_fix": "Split into one test per route sharing a created session via beforeAll.",
  "evidence": "Read the test body.",
  "confidence": "medium",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-109",
  "severity": "info",
  "file": "src/session/sync/state.test.ts",
  "quote": "prefixDigest: \"sha256:abc\"",
  "problem": "The shared INPUT fixture (a context line of this diff, now reused by the new stop-record tests) carries a prefixDigest the Hub cannot emit (a 64-hex sha256, per canonical.test and the vectors).",
  "impact": "The new stop tests pin state shape with a value the producer never writes; they cannot catch a digest-format check if one is added.",
  "suggested_fix": "Use 'a'.repeat(64) as the other new tests (status.test.ts SYNCED) already do.",
  "evidence": "state.test.ts INPUT vs status.test.ts SYNCED; digest-vectors.fixture.json shows 64-hex values.",
  "confidence": "medium",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-110",
  "severity": "info",
  "file": "src/hub/connector.ts",
  "quote": "throw Error(status.error === \"unreadable-binding\" ? \"Cannot read Hub connection binding.\" : \"Invalid Hub connection binding.\");",
  "problem": "Candidate mutant, not run: setSessionSyncMode's two refusal messages for an unreadable and an invalid binding have no test; session-sync-mode.test.ts exercises only the not-connected refusal.",
  "impact": "Not executed (exec_budget_s 0, no run-tests): this is a prediction, not a result.",
  "suggested_fix": "Add a test that damages the trusted copy and expects each message, then run the mutant.",
  "evidence": "Read of session-sync-mode.test.ts: 'a checkout that is not connected refuses...' is the only refusal case.",
  "confidence": "low",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-111",
  "severity": "info",
  "file": "src/session/sync/sync-integration.test.ts",
  "quote": "leaseFile: lease,",
  "problem": "The 'by name' leak scan includes the whole lease file text (`leaseFile: lease`) and later `served = JSON.stringify(copy)` is searched for every forbidden value. The Hub database stores history lines as JSON strings and JSON.stringify escapes quotes and newlines, so a multi-line or quoted value (the lease file is JSON text) that leaked would be stored in escaped form and `bytes.includes(lease)` / `served.includes(value)` would still be false. For the single-token markers (all plain ASCII, no quote/newline) the scan is sound.",
  "impact": "The `leaseFile` entry can pass when the lease file leaks. Not an uncovered case today: `leaseToken` and `leaseInstanceId` are scanned separately as plain tokens, so a leak of the file's secret content is still caught. The entry only reads as stronger coverage than it is.",
  "suggested_fix": "Drop the `leaseFile` entry, or scan its JSON-escaped form (JSON.stringify(lease).slice(1, -1)) as well. Keep `served.includes` for plain markers only.",
  "evidence": "Fixture markers read in fixture.test-support.ts (all plain single-line tokens except the lease file, which is JSON text read from owner.json); hub-harness.test-support.ts databaseBytes reads hub.sqlite and -wal as latin1, so stored JSON escapes are in the bytes as written. Reasoned from reading; no mutation was run.",
  "confidence": "medium",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-112",
  "severity": "info",
  "file": "src/session/sync/upload-plan.test.ts",
  "quote": "expect(bytes(oneMore) + 256).toBeGreaterThan(1600);",
  "problem": "The 'a chunk is as full as the limit allows' assertion hard-codes 256, the module-private REQUEST_MARGIN_BYTES, and only bounds under-fill from the production side of that constant. A larger margin (smaller chunks) still passes it, since the one-more-line body is then even further above the line; only the `<= 1600` upper bound and the comparison to production's own margin are pinned.",
  "impact": "Chunk size regressions toward more, smaller requests are not caught by this test; a change of the margin silently changes what the test means.",
  "suggested_fix": "Export the margin from upload-plan.ts and use it in the test, and assert that the first chunk's size is within one line of `1600 - margin` (bytes(first) > 1600 - margin - sizeOfOneLine).",
  "evidence": "upload-plan.ts: `const REQUEST_MARGIN_BYTES = 256;` and `lineBudget` = maxRequestBytes - bytesOf(envelope) - REQUEST_MARGIN_BYTES. Mutant M3 below was not run.",
  "confidence": "medium",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-113",
  "severity": "info",
  "file": "src/session/sync/upload-plan.test.ts",
  "quote": "const bare = metaOf({ ...uploadOf(lines(1)), summary: { title: \"A session\", messageCount: 2.9, archiveMessageCount: -3, compactCount: Number.NaN } }, undefined, NOW);",
  "problem": "toCount clamps with `Math.min(Number.MAX_SAFE_INTEGER, ...)`, but no fixture supplies a finite count above 2^53 (or Infinity), so that upper clamp has no case that separates it from no clamp. Floor, the negative clamp and the NaN branch are pinned.",
  "impact": "The Hub rejects a non-safe integer; a regression that drops the clamp is unprotected. Low reach: message counts that large do not occur.",
  "suggested_fix": "Add `messageCount: Number.MAX_SAFE_INTEGER * 4` (expect MAX_SAFE_INTEGER) and `Infinity` (expect 0, per the isFinite branch) to the same test.",
  "evidence": "upload-plan.ts toCount. Listed as mutant M5; not run.",
  "confidence": "medium",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-114",
  "severity": "info",
  "file": "src/session/sync/upload-plan.test.ts",
  "quote": "expect(message).toBe(limitMessage(\"the archive\", { kind: \"archive-lines\", max: 5, actual: 6 }));",
  "problem": "Expected strings for the archive-lines, archive line, context line cases are built by calling the production `limitMessage`, so they pin the subject and the numbers passed, not the text. Only the first test and the request-size tests also assert literal fragments.",
  "impact": "A change of the message wording (shown to the operator as the reason sync stopped) cannot fail the line/archive cases. The first case adds `toContain` of two fragments, which covers the shared template once.",
  "suggested_fix": "Keep the helper for arguments, and pin the full text once with a literal string in one test.",
  "evidence": "upload-plan.ts limitMessage is a single template shared by every case; the first test already asserts literal fragments, so impact is small.",
  "confidence": "high",
  "reviewer": "review-testing-practices"
 },
 {
  "id": "F-115",
  "severity": "info",
  "file": "src/session/sync/uploader.test.ts",
  "quote": "timeoutSignal: on.timeoutSignal,",
  "problem": "Every upload in this file injects timeoutSignal, and the 'hang' fault aborts at once, so the production default (real AbortSignal.timeout and its duration) is never exercised here. Only the mapping from an aborted signal to a retryable 'transport' outcome is pinned.",
  "suggested_fix": "Add one small test of the default timeout wiring (assert a signal is passed on each request and its configured duration), or note where it is covered.",
  "reviewer": "review-testing-practices",
  "impact": "Not stated by the reviewer.",
  "evidence": "timeoutSignal: on.timeoutSignal,",
  "confidence": "medium"
 },
 {
  "id": "F-116",
  "severity": "info",
  "file": "apps/desktop/src/styles.css",
  "quote": ".session-sync-state { font-size: var(--fs-sm); color: var(--fg-subtle); white-space: nowrap; }",
  "problem": "Unverified: the 12px-class text (--fs-sm) in --fg-subtle and --warn on the title-bar background was not measured. The slice does not show the token values, and no render was supplied.",
  "impact": "If either pair is under 4.5:1 the state, which is conveyed by text, is hard to read for low-vision users. Failing/blocked/stopped differ from retrying only by the --warn colour, but the text also differs, so this is not a color-only signal.",
  "suggested_fix": "Compute the --fg-subtle on titlebar and --warn on titlebar pairs in both themes from the theme tokens (or measure on a render). The neighbouring .hub-share-state uses the same tokens, so one check settles both.",
  "evidence": "Cannot be settled from the diff: styles.css reuses var(--fg-subtle) and var(--warn) already used by .hub-share-state / .hub-share.is-lost, with no values shown. Filed as info per the unmeasured-claim rule.",
  "confidence": "low",
  "reviewer": "review-ui-ux"
 }
]
```

## Token spend

token spend: unknown (65 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
