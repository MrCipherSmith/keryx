# Plan

This file is the design every task builds from. Where it fixes a name, a
route, a status or an error code, that is the contract; a worker who finds a
reason to deviate reports it instead of deviating silently.

## 1. Files

| Path | Holds |
|---|---|
| `src/hub/session-sync/contract.ts` | The wire contract: request/response types, error codes, limits defaults, route builders, canonical line and digest functions. Imports nothing but `node:crypto`. Client code imports this module. |
| `src/hub/session-sync/personal-tokens.ts` | Personal-token table, create/list/revoke/resolve. |
| `src/hub/session-sync/storage.ts` | Synced-session tables, additive migration, repository. |
| `src/hub/session-sync/authorization.ts` | Pure decision function: (principal, session, action) → allow or a refusal code. |
| `src/hub/session-sync/http.ts` | `createSessionSyncHttp({...})`: all routes of this flow, wired into `server.ts` like `createWorkHttp`. |
| `src/hub/server.ts` | Wiring only: personal-token bearer resolution, route dispatch, limits configuration, retention timer. |
| `src/hub/store.ts` | Calls the migration, exposes the two repositories, project-deletion blocker for retained synced sessions. |
| `apps/hub-web/...` | The personal-tokens page. |
| `docs/requirements/hub-session-sync/protocol.md` | Prose description of the contract. |

## 2. Personal tokens (D-9, specification section 6)

Table `hub_personal_token (id TEXT PRIMARY KEY, ownerId TEXT NOT NULL, digest
TEXT NOT NULL UNIQUE, body TEXT NOT NULL CHECK(json_valid(body)))`, created
with `CREATE TABLE IF NOT EXISTS`. `body` holds `id`, `name`, `ownerId`,
`issuer`, `subject`, `email`, optional `projectIds`, `createdAt`, optional
`lastUsedAt`, optional `revokedAt`. The token value is never stored; `digest`
is its SHA-256.

Token value: `kxp_` followed by 32 random bytes in base64url. Shown once, in
the create response only.

Routes, all under `/hub/v1`:

| Route | Behaviour |
|---|---|
| `GET /personal-tokens` | `{ tokens: PersonalToken[] }` of the caller, newest first, revoked ones included with `revokedAt`. |
| `POST /personal-tokens` body `{ name, projectIds? }` | 201 `{ token: PersonalToken, value }`. `name` is 1–100 characters after trim. `projectIds`, when given, narrows the token to those projects. At most 20 unrevoked tokens per person: 409 `token-limit-reached`. |
| `DELETE /personal-tokens/<id>` | 200 `{ token }` with `revokedAt`; idempotent; another person's or an unknown id is 404 `not-found`. |

All three require a cookie session of a per-person principal (`kind` human,
`issuer` and `subject` present). Anything else — bootstrap operator or
reviewer token session, any bearer credential including a personal token, an
agent — fails 403 `individual-account-required`. Cookie mutations pass the
existing origin check.

Resolution, in `bearerIdentity`: bootstrap and agent tokens resolve as today;
otherwise a token with the `kxp_` prefix is looked up by digest. Unknown or
revoked: 401 `unauthorized`. Found: the principal is built through the same
`accessPrincipal` path as a browser sign-in from the stored issuer, subject
and e-mail, so the role is read live from the roles file and a person removed
from it is refused; per-person sign-in disabled on the Hub also refuses the
token. The token's `projectIds` become the principal's `projectIds`. The
principal id equals the person's browser principal id. `lastUsedAt` is
refreshed at most once per ten minutes. `POST /session` keeps accepting only
bootstrap human tokens: a personal token cannot open a browser session.

## 3. Synced-session storage (specification section 3.1)

Four tables with one shape, the generic row pattern:

```
id TEXT PRIMARY KEY, projectId TEXT, sessionId TEXT, generation INTEGER,
seq INTEGER CHECK(seq IS NULL OR seq>=0), body TEXT NOT NULL CHECK(json_valid(body))
```

| Table | Row | id |
|---|---|---|
| `synced_session` | one per synced session, or its tombstone | Hub session id (UUID minted by the Hub) |
| `synced_session_entry` | one per archive line | `<sessionId>:<generation>:<seq>`; unique index on `(sessionId, generation, seq)` |
| `synced_session_context` | one per session: the latest context window of the current generation | `<sessionId>` |
| `synced_session_operation` | one receipt per accepted operation | `<sessionId>:<operationId>` |

Settings live in `synced_session_setting (id TEXT PRIMARY KEY, body TEXT NOT
NULL CHECK(json_valid(body)))`: row `hub` and rows `project:<projectId>`.

Indexes: `synced_session(projectId, id)`, an index on
`json_extract(body,'$.ownerId')`, a unique index on
`json_extract(body,'$.originKey')`.

Migration: `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS` only.
No existing table, row, index or schema marker changes, so an older Hub binary
still starts on the migrated database. The proof is a test that builds a
database from a frozen dump taken from the code before this flow, records every
table's schema and rows, opens it with the new store twice, and compares.

## 4. Session record

`SyncedSession`: `id`, `projectId`, `ownerId`, `ownerLabel` (the owner's
e-mail as the Hub already holds it), `visibility` (`private` | `project`),
`origin { installationId, localSessionId, machineLabel, projectPath }`,
`title`, `provider`, `model`, `createdAt`, `updatedAt` (client times),
`messageCounts` (record of numbers), `compactionCount`, optional
`parentSessionId`, optional `restoredFrom { hubSessionId, generation, seq }`,
`git { remote, branch, head, dirty }`, counters `generation`, `nextSeq`,
`prefixDigest`, `contextVersion`, `contextDigest`, `uploadComplete`,
`createdOnHubAt`, `syncedAt` (Hub times).

`originKey` = SHA-256 of `[ownerId, projectId, installationId,
localSessionId]`, kept in the row (and in the tombstone) and never returned.

Tombstone: the row body is replaced by `{ id, projectId, ownerId, originKey,
deleted: true, deletedAt, deletedBy: "owner" | "retention" }`; entries, context
and receipts of the session are deleted in the same transaction.

## 5. Digests (in `contract.ts`, shared by client and Hub)

- `canonicalLine(line)`: JSON text of the line with object keys sorted
  recursively, arrays in order, and the top-level `ts` key left out.
- `lineDigest(line)` = SHA-256 hex of `canonicalLine(line)`.
- `EMPTY_ARCHIVE_DIGEST` = SHA-256 hex of `keryx-synced-session-archive-v1`.
- `extendPrefixDigest(previous, line)` = SHA-256 hex of
  `previous + "\n" + lineDigest(line)`. The prefix digest of a generation
  starts at `EMPTY_ARCHIVE_DIGEST`.
- `contextDigest(lines)`: the same fold starting from SHA-256 hex of
  `keryx-synced-session-context-v1`.

A line is a JSON object. The Hub rejects a line that is not an object, or that
has a top-level `reasoning` or `spillPath` key, with 400 `forbidden-field`:
the client must have removed them (specification 5.1); this is a second guard,
not the redaction.

## 6. Session routes

All under `/hub/v1/projects/<projectId>/synced-sessions`. Mutations carry
their idempotency identity in the body (`operationId`), not in a header.

| Route | Body | Result |
|---|---|---|
| `POST ` (collection) | `CreateSyncedSessionRequest`: `installationId`, `localSessionId`, `machineLabel`, `projectPath`, `meta`, optional `visibility` | 201 `{ session, created: true }`; when a session with the same owner, project, installation and local id exists: 200 `{ session, created: false }`; when that one is tombstoned: 410 `session-deleted`. |
| `GET ` (collection) | — | `{ sessions }`: the caller's own plus `project`-visible ones, no tombstones, newest `syncedAt` first. |
| `GET /<id>` | — | `{ session }`. |
| `POST /<id>/append` | `operationId`, `installationId`, `expectedGeneration`, `expectedNextSeq`, `expectedPrefixDigest`, `lines`, optional `resultPrefixDigest`, optional `context`, optional `meta`, optional `more` | `{ receipt }` |
| `POST /<id>/replace` | `operationId`, `installationId`, `expectedGeneration`, `lines`, optional `resultPrefixDigest`, `context`, `meta`, `more` | `{ receipt }`; opens generation `expectedGeneration + 1`, deletes the entries and context of the old generation, stores `lines` from `seq` 0. |
| `POST /<id>/context` | `operationId`, `installationId`, `expectedGeneration`, `context` | `{ receipt }` |
| `GET /<id>/archive?fromSeq=&limit=` | — | `{ generation, fromSeq, lines: [{ seq, line }], nextSeq, hasMore }` of the current generation; `limit` default 500, maximum 2000; the page also stops before it exceeds the request-size limit. |
| `GET /<id>/context` | — | `{ generation, contextVersion, digest, lines }`, or 404 `context-not-found` when none was uploaded for the current generation. |
| `POST /<id>/visibility` | `{ visibility }` | `{ session }` |
| `DELETE /<id>` | — | `{ tombstone }`; repeating it returns the same tombstone. |

`context` in a request is `{ contextVersion, lines, digest? }`.
`contextVersion` must equal the stored `contextVersion + 1`.

`more: true` on append or replace says further lines of the same upload
follow; the Hub then stores `uploadComplete: false`, otherwise `true`. A reader
sees it on the session and in the receipt.

Receipt: `{ operationId, sessionId, generation, nextSeq, prefixDigest,
contextVersion, contextDigest, acceptedLines, uploadComplete, syncedAt }`.

Order of checks for append, replace and context, all inside one serialized
SQLite transaction:

1. session exists and the caller may see it, else 404 `not-found`;
2. tombstoned → 410 `session-deleted` with the tombstone;
3. caller is the owner, else 403 `not-owner`;
4. `installationId` equals the origin installation, else 403
   `not-origin-installation`;
5. a receipt for `operationId` exists → return it when the request digest
   matches, else 409 `idempotency-conflict`. This comes before the
   expectation check so a retry after the counters moved still gets its
   original receipt;
6. session sync disabled for the Hub or the project → 403
   `session-sync-disabled`;
7. limits → 413 `sync-limit-exceeded`;
8. expectations (`expectedGeneration`, and for append `expectedNextSeq` and
   `expectedPrefixDigest`; for context `contextVersion`) → 409
   `stale-expectation` with the current counters;
9. line validation → 400 `forbidden-field` / `invalid-request`;
10. `resultPrefixDigest` / `context.digest`, when sent, equal what the Hub
    computed, else 400 `digest-mismatch`;
11. write lines, context, counters, `meta`, receipt. Nothing is written when
    any earlier step refuses.

Receipts are kept for the 256 most recent operations of a session.

Error body: `{ error: { code, message, current?, limit?, tombstone? } }`.
`current` is `{ generation, nextSeq, prefixDigest, contextVersion,
contextDigest, uploadComplete }`. `limit` is `{ kind: "request-bytes" |
"line-bytes" | "archive-lines", max, actual }`.

## 7. Authorization (specification 5.3 and 6)

| Action | Allowed for |
|---|---|
| create | a per-person principal (human, `issuer` and `subject` present) with access to the project and not read-only; anything else 403 `personal-identity-required` |
| list, read, download archive and context | the owner; for a `project`-visible session any principal with access to the project, shared and agent principals included |
| append, replace, context | the owner, from the origin installation |
| visibility, delete | the owner |

A session the caller may not see answers 404 `not-found` on every route, so
its existence does not leak. A principal who may see but is not the owner gets
403 `not-owner` on owner actions. A principal without access to the project is
refused by the existing `project-scope-denied` check before these routes.

A tombstone is visible to its owner only: `GET /<id>` answers 410
`session-deleted` with the tombstone for the owner and 404 for anyone else.

## 8. Settings, limits, retention

Limits are Hub configuration (`HubServerConfig.sessionSync`), read from the
environment by `loadHubConfig`:

| Setting | Environment variable | Default |
|---|---|---|
| maximum request body | `KERYX_HUB_SESSION_SYNC_MAX_REQUEST_BYTES` | 8 MiB (at most the Hub-wide 32 MiB) |
| maximum line body | `KERYX_HUB_SESSION_SYNC_MAX_LINE_BYTES` | 1 MiB |
| maximum archive lines per session | `KERYX_HUB_SESSION_SYNC_MAX_ARCHIVE_LINES` | 100000 |

A request over a limit is refused whole; the Hub never truncates.

Administrator settings, stored in `synced_session_setting`:

| Route | Behaviour |
|---|---|
| `GET /hub/v1/session-sync/settings` | `{ enabled, retentionDays, limits }`; any authenticated principal not confined to a project list. |
| `POST /hub/v1/session-sync/settings` body `{ enabled?, retentionDays? }` | human operator, not read-only; `retentionDays` is `null` (keep until deleted, the default) or an integer 1–3650. |
| `GET /hub/v1/projects/<id>/session-sync/settings` | `{ enabled, hubEnabled, projectEnabled, retentionDays, limits, canOwn }`; `enabled` is the effective value, `canOwn` says whether the caller could own a synced session. |
| `POST /hub/v1/projects/<id>/session-sync/settings` body `{ enabled }` | human operator, not read-only. |

Disabled sync refuses create, append, replace and context with 403
`session-sync-disabled` and a message naming the Hub or the project. Reads,
visibility change and delete keep working.

Retention: with `retentionDays` set, a session whose `syncedAt` is older than
that many days is tombstoned with `deletedBy: "retention"`. The sweep runs at
application start and hourly on an unreferenced timer cleared on close, and is
callable from a test with an injected clock.

## 9. Web page

A "Personal tokens" page of the Hub web application for the signed-in person:
a name field and create action, the list with name, created, last used and
state, a revoke action with confirmation, and the new token's value shown once
with a copy action and a statement that it will not be shown again and that it
goes into the environment variable named by the checkout's Hub binding. Under
a shared-token sign-in the page explains that personal tokens, and therefore
session sync, need a per-person sign-in. English and Russian strings.

### State × event matrix

| state \ event | create | revoke | leave the page | retry |
|---|---|---|---|---|
| loading | create disabled | — | no state write after unmount | — |
| loaded, empty | request sent; on success the value panel shows and the list gains the token | — | — | — |
| loaded, has tokens | same | confirmation, then the row shows as revoked; a failed revoke leaves the row and shows the error inline | — | — |
| value shown once | a second create replaces the shown value | revoking that token hides the value | the value is dropped; it is not kept in any store or draft | — |
| load failed | create disabled | — | — | re-fetch; error stays until success |
| create failed | name field keeps its text; error inline (limit reached has its own message) | — | — | create again |
| shared-token sign-in | no form, explanation only | — | — | — |

## 10. Trade-offs taken

- Idempotency identity in the body, not the `Idempotency-Key` header: the
  receipt has to be bound to the session, and the generic replay table of the
  legacy aggregate must not grow with session traffic.
- Create is an upsert on the origin key rather than an operation with a
  receipt: a client that lost the reply converges by asking again.
- Replace deletes the old generation at once. A reader in the middle of a long
  replace sees `uploadComplete: false` and waits.
- One context row per session (the latest), not a history of contexts: restore
  needs only the latest, and old contexts hold rewound content.
- The installation identifier is client-asserted (specification 5.3); the
  owner check is the boundary.
- Personal tokens carry an optional project list. It is not in the
  specification; it costs one field and lets "no more access than the person
  has" be narrowed, and it is what makes a non-member human testable through
  HTTP.
