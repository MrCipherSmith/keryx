# Context

Sources: `docs/requirements/hub-session-sync/specification.md` section 9.2 and AC-21..AC-23;
`implementation-plan.md` P5 note ("runtime's own cryptography", "local push endpoint"); sibling
notes of P4a and P4b; two read-only code surveys of `src/hub` and `apps/hub-web` (2026-12-08).

## Hub server facts

- No router: each feature exposes `handle(request, path, identity)` returning `undefined` for
  foreign paths. Model: `src/hub/session-sync/personal-tokens-http.ts`, wired in
  `src/hub/server.ts` next to `personalTokens.handle`. `individual(identity)` there is the
  per-person gate (cookie, human, issuer and subject) answering 403 `individual-account-required`.
- Cookie mutations already pass `checkOrigin` in `server.ts` before feature handlers run.
- Storage: idempotent `CREATE TABLE IF NOT EXISTS` from `openHubStore` (`src/hub/store.ts`); a new
  table must be added to `NEW_TABLES` in `src/hub/session-sync/migration.test.ts`.
- `accessPrincipal(identity)` in `server.ts` rebuilds a person's principal from
  `{ issuer, subject, email, expiresAt }` and re-reads the roles file on each call; the personal
  token path (`personalTokenPrincipal`) shows the call with a stored identity.
- Live shares are live shells: `src/hub/remote-v2/live-shells.ts`, in memory, fed by machine
  polls into `forMachine`, which overwrites state without comparing; `expire()` deletes a shell
  whose heartbeat is older than 15 s (called from a 20 s maintenance timer in
  `remote-v2/index.ts` and at the start of each live-shell call). A live shell has no owner:
  every operator who can open the project may control it, a reviewer may read it.
- Hub-started sessions and runs are durable: `src/hub/remote-v2/events.ts` `ingestRunEvent`
  (`approval-request`; `state` with a terminal set); a replayed event returns before any write.
  The frame is applied inside `store.writeTransaction` in `remote-v2/index.ts` (WebSocket
  `message`, frame `run-event`).
- No event bus, no viewer registry, no record of local activity at the terminal, no logger
  module (`console.error` with the error name only), no outbound HTTP helper and no SSRF guard.
  Outbound precedents: `cloudflare-access.ts` (injectable fetch, `redirect: "error"`, timeout) and
  `work/git-observer.ts`.
- The only persisted generated secret is `cursorSecret()` in `src/hub/work/storage.ts`.
- Config is environment only (`loadHubConfig`, `validateConfig` in `server.ts`); tests pass a
  `HubServerConfig`. Deployment passes env by explicit lists in `deploy/team-hub/`.
- `scripts/package-team-hub.ts` includes `src/hub` subdirectories one by one: a new
  `src/hub/push/` needs its own `include` line; `scripts/package-team-hub.test.ts` catches a miss.
  Only `.ts` files ship; tests must be `*.test.ts`, helpers `*.test-support.ts`.
- `src/hub` is import zone `core`: no import from `harness`, `tui`, `session`, `remote`,
  `commands`, `acp`, `mcp`.
- Test harness with per-person sign-in and an injected clock:
  `src/hub/session-sync/hub-harness.test-support.ts`. Live-shell network tests:
  `src/hub/remote-v2/live-shells.network.test.ts`, fixture `remote-v2/fixture.test-support.ts`.

## Hub web facts

- `apps/hub-web/public/sw.js` is a template; `src/hub/web-pwa.test.ts` evaluates the shipped
  worker with a stub `self` (one handler per event type, no `registration`, no
  `clients.matchAll`), requires exactly one `.put(` in the text and one `const SHELL =` line.
- Personal tokens page is the model for a per-person page: tab `tokens` in
  `apps/hub-web/src/app/navigation.ts` (`menuTabs`), entry button in `PersonalSettings` in
  `apps/hub-web/src/app/App.tsx`, React Query for the list, plain async functions for mutations,
  tests `apps/hub-web/tests/personal-tokens.case.tsx` and `personal-tokens-shell.case.tsx`.
- API client: `apps/hub-web/src/api/client.ts` (`getJson`, `postJson`, `deleteJson`, `ApiError`).
- URLs: `/?project=<id>&view=sessions&shell=<id>` (live shell),
  `/?project=<id>&view=sessions&session=<id>` (Hub-started session).
- Live shell view: `apps/hub-web/src/features/remote/live-shells.tsx`; Hub-started session view:
  `apps/hub-web/src/features/remote/sessions.tsx` (`SessionDetail`).
- No shared visibility hook; nothing tells the Hub that a page shows a session.
- Catalogs: `apps/hub-web/src/i18n/<ns>.<en|ru>.ts`, registered in `i18n/index.ts`, parity test
  `tests/localization.case.ts` (namespace tuples listed there); the browser run loads `remote`,
  `common`, `library` only (`tests/browser-support.mjs` `dictionaries`).
- Data access statement: `apps/hub-web/src/app/data-access.tsx` (`dataAccessStatements`), keys
  `dataAccess.statements.*` in `common.en.ts` / `common.ru.ts`.
- Touch size: `@media (max-width: 767px), (pointer: coarse)`; feature stylesheets are unlayered.
- Sign-out lives in `App.tsx`.
- Browser journey: `apps/hub-web/tests/mobile-pwa.e2e.mjs`; only its second fixture
  (`startLibraryFixture`) has a per-person sign-in on an HTTPS origin.
- After any change under `apps/hub-web`: `bun run build:hub-web`, commit
  `src/hub/web-assets.generated.ts`.
- `bun run --cwd apps/hub-web typecheck` fails at base on `src/review/board-badges.ts(62,5)`;
  not ours.

## Constraints from the program

Stay inside `src/hub`, `apps/hub-web`, `scripts/package-team-hub.ts`, `deploy/team-hub`, `docs`
and the requirements package. `App.tsx` and `navigation.ts` are shared navigation: minimal
edits, named in the pull request. No new npm dependency. No test that reads a shell god-file as
source text.
