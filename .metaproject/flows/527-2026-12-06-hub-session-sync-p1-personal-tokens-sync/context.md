# Context

## Requirements

- `docs/requirements/hub-session-sync/specification.md` — sections 3, 4, 5.2,
  5.3, 6 and acceptance criteria AC-6, AC-12, AC-13, AC-14, AC-15, AC-33.
- `docs/requirements/hub-session-sync/brainstorm.md` — decisions D-1..D-17,
  all settled; do not reopen.
- `docs/requirements/hub-session-sync/implementation-plan.md` — P1 note.

## Code facts (read 2026-12-07 on branch base `docs/hub-session-sync`)

- `src/hub/server.ts` — one `handle` function. `bearerIdentity` resolves a
  bearer token through `principalForToken` (bootstrap operator/reviewer token,
  named agents, bootstrap agent token). `authenticate` returns
  `{ actor, cookie }`. `accessPrincipal(identity)` builds the per-person
  principal `cloudflare:<sha256([issuer,subject])>` with the role read live
  from the roles file; it fails 403 `access-denied` when the e-mail has no role.
  A per-person principal is the one that has `issuer` and `subject`; the
  `preferences` route already tests exactly that and fails 403
  `individual-account-required`.
- Shared principals: `human:operator`, `human:reviewer` (no issuer/subject).
  Agent principals: `kind: "agent"`.
- `Principal.projectIds` undefined means every project. The generic check
  `project-scope-denied` (server.ts, after `authorizeAgentRequest`) already
  refuses a principal whose `projectIds` lacks `path[1]` for `projects/<id>/…`.
- Mutations run inside `serialized(...)` (mutation queue) and re-authenticate
  inside it. Cookie-authenticated non-GET requests pass `checkOrigin`.
- `readJson(request, maxBytes)` in server.ts bounds the body and fails 413
  `quota-exceeded`.
- `src/hub/store.ts` `openHubStore` opens `hub.sqlite`, runs `migrateRemote`,
  `migrateWork`, then `CREATE TABLE IF NOT EXISTS` for later additions
  (`hub_sessions`, `hub_user_preferences`). `store.workTransaction(action)`
  runs a synchronous SQLite transaction without touching the legacy aggregate.
- `src/hub/remote-v2/storage.ts` — the generic row pattern: `id TEXT PRIMARY
  KEY`, owner columns, `seq INTEGER`, `body TEXT NOT NULL CHECK(json_valid(body))`,
  indexes per owner column, `json_extract` for queries.
- `src/hub/work/http.ts` `createWorkHttp({...})` — the pattern for a route
  module wired into server.ts with injected `store`, `authenticate`,
  `checkOrigin`, `serialized`, `now`.
- `src/hub/server.sso.test.ts` — how a test builds an application with
  per-person sign-in (signed assertion, roles file, injected clock and keys).
- `src/hub/fixtures/*.test-support.ts` — frozen migration fixtures.
- `src/session/store.ts` `serializeJsonl` — an archive line is a JSON object
  with a top-level `ts` write timestamp that is restamped on each flush when
  the message has none; `spillPath` and `reasoning` are top-level fields.
- `apps/hub-web` — React application; `src/api/client.ts`, `src/api/types.ts`,
  `src/app/App.tsx`, `src/app/navigation.ts`, `src/i18n/*.{en,ru}.ts`,
  `tests/*.case.tsx`; read `apps/hub-web/CONTRACTS.md` and `DESIGN.md` first.
  After a change run `bun run build:hub-web` (regenerates
  `src/hub/web-assets.generated.ts`) and `bun run check:hub-web`.

## Lanes that must not be touched

- `src/session`, `src/commands`, `src/tui`, `src/acp` — another phase.
- `src/hub/connector.ts` import path and the document kinds in
  `src/hub/contracts.ts` — another phase. New types go to the new contract
  module, not to `contracts.ts`.

## Repository rules for every worker

- Code search through `keryx ctx rg`; read files with the file-read tool.
- Never `git stash`, never `git add -A`. Workers do not commit.
- `.metaproject/data/gdgraph/*` is rewritten by a hook; never list it as a
  changed file.
- The repository is public: no secrets, no real domains, no personal data, no
  external product names in code, docs, tests or fixtures. Test hosts are
  `hub.example` and `*.example`.
- About 36 `src/rewind` test failures on this machine are environmental; run
  only the targeted tests named in the task.
