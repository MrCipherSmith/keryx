# Tasks

Task definitions live here; task **statuses** live in flow.json and are managed
only via `keryx flow task done <id> <taskId>`.

| ID | Kind | Title |
|----|------|-------|
| T1 | context | Collect remaining context |
| T2 | implement | (scaffold row; superseded by T5–T10) |
| T3 | test | (scaffold row; superseded by T11) |
| T4 | review | Review rounds and pull request against docs/hub-session-sync |
| T5 | implement | Align client digests with the Hub contract; shared digest vectors read by both sides |
| T6 | implement | Session-sync mode on the Hub binding and `keryx hub session-sync` |
| T7 | implement | Durable per-session outbox and stop marker in the sync state |
| T8 | implement | Hub client and single-session uploader (create, append, replace, context, chunks, stale convergence, limits, deletion, disabled, token reasons) |
| T9 | implement | Sender runtime (listener, background drain, backoff, resume, exit flush), install points, `keryx sessions sync`, `sessions list` SYNC column, CLI reference |
| T10 | implement | Sync status indicator: shell notices, `_keryx/session_sync` update, desktop label |
| T11 | test | Two-installation integration test against a real in-process Hub and the acceptance-criterion matrix |
| T12 | verify | Typecheck, lint, targeted tests, import policy, config-dir guards, CLI reference coverage, Team Hub packaging, native coverage inventory |
| T13 | docs | Requirements package state for P2b and the user-facing session sync page |

## Task notes

**T5.** `src/session/sync/canonical.ts`: archive seed = SHA-256 of `keryx-synced-session-archive-v1`, context seed =
SHA-256 of `keryx-synced-session-context-v1`, a `contextDigest` over canonical texts, `undefined` properties left out, an
own `__proto__` key kept as a key (protocol.md "Digests"). `upload-serializer.ts` uses the context seed for
`context.digest`. Fixture `src/hub/session-sync/digest-vectors.fixture.json` with expected values written out as
literals (generated once, then fixed), read by `src/session/sync/digest-vectors.test.ts` and
`src/hub/session-sync/digest-vectors.test.ts`. Existing tests updated to the new seeds.

**T6.** `HubBinding.sessionSync`, `HubConnector.sessionSyncMode()` (fail closed to `off`) and
`setSessionSyncMode(mode)`, `connect()` keeps the stored mode, `keryx hub session-sync [off|manual|auto]` in
`src/hub/client-command.ts` with help text. `keryx hub status` output is unchanged. Tests in
`src/hub/session-sync-mode.test.ts`. No import from `src/session` into `src/hub`.

**T7.** `src/session/sync/outbox.ts`: one file per session under `<dataDir>/sync/outbox/`, written with the helpers of
`src/lib/config-dir.ts`; entry = schema version, session id, session directory, project path, enqueued-at, a revision
that changes on every enqueue, attempts, next-attempt time, status (`pending` | `retrying` | `failing` | `blocked`),
last error `{ code, message, at }`. Functions to enqueue, list, read, record an attempt result and remove only when the
revision is unchanged. `state.ts`: optional `stopped { code: "session-deleted" | "sync-limit-exceeded", message, at }`
that round-trips and never invalidates a file written without it. Tests `outbox.test.ts`, `state.test.ts`.

**T8.** `src/session/sync/hub-client.ts` (fetch injected, bearer token, 30 s timeout, `redirect: "error"`, typed error with
status, code, `current`, `limit`, `tombstone`; route builders and types from the contract module) and
`src/session/sync/uploader.ts` (`uploadSession` returning a typed outcome). Tests `uploader.test.ts` use
`createSyncHarness` of `src/hub/session-sync/hub-harness.test-support.ts` with `fetch` routed to `harness.app.fetch`;
transport faults are injected around that fetch, never by faking Hub answers.

**T9.** `src/session/sync/sender.ts` (`startSessionSyncSender` → `{ flush(deadlineMs), stop() }`, clock, timers and fetch
injected), installed once in `shellCommand` and `acpCommand`; bounded flush at the awaited exit points.
`src/commands/sessions-sync.ts` for the command body, dispatched from `sessions.ts`. `SYNC` column and `sync` JSON field.
`docs/docs/cli-reference.md` `## sessions` and `## hub` sections.

**T10.** `src/session/sync/status.ts` (derive the shown state of a session from outbox entry and sync state; subscribe to
changes), notices in both shells, `_keryx/session_sync` in `src/acp` modelled on `_keryx/hub_share`, desktop reducer field
and status label modelled on `apps/desktop/src/session/hubShare.ts`.

**T11.** `src/session/sync/sync-integration.test.ts`: two data directories, two checkout paths, one Hub; fixture session
from `fixture.test-support.ts`; Hub restart through `harness.reopen()`.
