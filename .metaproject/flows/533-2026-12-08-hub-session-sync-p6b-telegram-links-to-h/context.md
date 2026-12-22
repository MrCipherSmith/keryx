# Context

Sources: `docs/requirements/hub-session-sync/specification.md` (7.2, 9.1, 9.3,
AC-25, AC-32), `implementation-plan.md`, wiki `architecture/remote-control.md`,
two code maps made on 2026-12-08 (findings below, file:line as of `effb7f634`).

## Stored copy on the client

- `<sessionDir>/sync-state.json`, read by `readSessionSyncState(sessionDir)`
  (`src/session/sync/state.ts:109`), never throws, `undefined` when absent.
  Fields `hubUrl`, `hubProjectId`, `hubSessionId`, `stopped?`
  (`stopped.code === "session-deleted"` means the Hub copy is gone).
- The id is minted by the Hub on the first acknowledged upload, so it does not
  exist when a share or a topic opens. Anything that reports it must read it
  again later, not capture it at construction.
- Change feed: `subscribeSessionSyncStatus` (`src/session/sync/status.ts:116`).
- `state.ts` and `status.ts` hold no network code.

## Live share

- Wire contract `src/remote-control/live-shell.ts` (hand-written):
  `LiveShellUpdate` (machine POST body), `LiveShellSummary`, capability headers
  `liveShellContextHeader`, `liveShellStreamHeader`.
- Client transport `src/lib/hub-machine/live-shell-share.ts`: one POST per poll
  (`#poll`), `LiveShellHost` interface, private `Registration {url, headers,
  projectId, checkoutId}` built from the machine enrollment (`hubUrl`,
  mapping `projectId`). Construction sites: `src/tui/tui-shell.ts`
  (`handleHubShare`, host built near `LiveShellShare.open`) and
  `src/acp/hub-share.ts` (`AcpHubShares.#host`, deps wired in
  `src/acp/server.ts`; the session directory there is
  `registry.get(sessionId)?.handle.dir`).
- Hub `src/hub/remote-v2/live-shells.ts`: in-memory `Map<string, LiveShell>`,
  closed-key parser `parseUpdate` (an unknown body key is HTTP 400, so an older
  Hub refuses a new field: the client must gate the field on a capability
  header the Hub answers with, as `context` and `preview` are gated). The
  summary is rebuilt on every POST. Routes in `src/hub/remote-v2/index.ts`.
- Authority differs: the share authenticates with the machine secret and names
  no person; the live list is visible to everyone with project scope. A stored
  session is owned by a person and private by default
  (`canSeeSession`, `decideSessionAccess` in
  `src/hub/session-sync/authorization.ts`; lookup `store.sessionSync.get(id,
  projectId)`). So the identifier must be filtered per reader, or it tells a
  project member that a private stored session exists.
- Web: `apps/hub-web/src/features/remote/live-shells.tsx` (`LiveShells`,
  `LiveShellPane`), types imported from `src/remote-control/live-shell`;
  `apps/hub-web/src/app/navigation.ts` `navigate({ tab: "library",
  syncedSessionId })`; strings in `i18n/remote.en.ts`, `remote.ru.ts`.
  After a web change: `bun run build:hub-web`
  (check: `bun scripts/build-hub-web.ts --check`).
- Test bases: `src/hub/session-sync/web-library.http.test.ts` (per-person
  principals, `seed()`, `onlineMachine()`, live-shell POST/DELETE with the
  machine secret — the only test with a synced session and a live shell in one
  Hub; its former AC-32 test was renamed and must keep its new name),
  `src/hub/session-sync/hub-harness.test-support.ts`,
  `src/hub/remote-v2/live-shells.network.test.ts`,
  `src/lib/hub-machine/live-shell-share.test.ts`,
  `apps/hub-web/tests/live-shells.case.tsx`, `tests/navigation.case.tsx`.

## Telegram remote control

- Shell → serve contract `src/remote/protocol.ts`; server side
  `src/remote/http-surface.ts`. `register` (`RegisterBody`) and `heartbeat`
  (`SessionBody`, rebuilt by `sessionBody`) are the carriers that fit a value
  that appears after registration; unknown body keys are ignored by an older
  serve.
- Serve record `RemoteSessionRecord` (`src/remote/registry.ts`), persisted in
  `remote/sessions.json`; `RemoteHub` (`src/remote/hub.ts`): `doRegister`,
  `heartbeat`, `archive`, `queueStatus` (status notes), `send`.
- After a topic-kept session switch the serve record keeps the old session id,
  while the shell's live session changed: the link must be computed on the shell
  side from the live session.
- Clients: terminal through `RemoteBridge` (`src/remote/shell-bridge.ts`,
  constructed once in `src/tui/tui-shell.ts`); desktop through
  `TelegramSessionBindings` (`src/acp/telegram-session.ts`, `src/acp/server.ts`)
  which builds a `RemoteClient` directly. Shared: `src/remote/client.ts`
  (`RemoteClientOptions`, `register()`, `heartbeat()`).
- Rendering: HTML by default (`sendHtml`, `parseMode: "HTML"`), Markdown
  `[label](url)` becomes `<a href>` for an http(s) address
  (`src/remote/format-html.ts`), plain fallback sends the text as is. The wiki
  page still says no `parse_mode` is sent; that sentence is stale.
- Fake Bot API records `text`, `parseMode`, `inlineKeyboard` per message and
  validates HTML. Rigs: `makeRig()` (`remote.http.test-helpers.ts`, real serve
  listener + real `RemoteClient`), `makeHarness()` (`remote.test-helpers.ts`).
- Pins an added line or button would break: exact reply text
  (`roundtrip.test.ts`, `topic-history.test.ts`, command tests), approval card
  shape and first-message-with-keyboard lookups (`approval*.test.ts` and ten
  others), per-topic message counts (`approval-edit`, `prompt-reminder`,
  `orphan`). Guards: `no-live-network.test.ts` (no `fetch`/sockets in
  `src/remote` production files outside the three clients; no literal
  `https://` in `client.ts`), `redaction-sites.test.ts` (redaction call sites
  pinned).
- Import policy (`src/lib/import-policy.ts`, `import-zones.ts`): `src/remote` →
  `src/session/sync/*` and `src/lib/*` are allowed; `src/remote` → `src/hub/*`
  is not. `src/shell-source-audits.test.ts` forbids new tests that read the
  shell god-files as text.

## Traps from earlier phases

Whole-project `bun run typecheck` before each push; native command coverage
inventory after touching command sources; `team-hub-distribution` allowlist for
`src/hub`; pre-push security scan up to 20 minutes.
