# Hub session sync protocol
Version: 0.3.4

Status: the Hub side is implemented by phase P1; the client phases consume it. This document describes the contract as the Hub implements it.

The push routes of phase P5 (section "Push notifications" at the end) are described from the same kind of module, `src/hub/push/contract.ts`. They are merged into the package branch (pull request 1406) and not released.

The wire contract is code: `src/hub/session-sync/contract.ts` holds the request and response types, the error codes, the default limits, the route builders and the digest functions. It imports nothing but `node:crypto`, so client code uses it without the Hub server. This document describes the same contract in prose; where the two differ, the module is wrong or this document is, and the difference is a defect to fix. Request validation lives in `src/hub/session-sync/requests.ts`, the authorization decision in `authorization.ts`, the synced-session and settings routes in `http.ts`, and the digest-relevant storage rules in `storage.ts`. The personal-token routes are in `personal-tokens-http.ts` and their storage is `personal-tokens.ts`. All of these are in the same directory.

All routes are under `/hub/v1`. Bodies and responses are JSON (`Content-Type: application/json`). Every response carries `Cache-Control: no-store`. The synced-session and settings routes do not use the Hub's `Idempotency-Key` header; the idempotency identity of a mutation is `operationId` in the body.

## Authentication

Every route needs a credential. Two kinds reach the synced-session routes.

- A bearer credential: `Authorization: Bearer <value>`. The value is a personal token, a Hub bootstrap token (operator, reviewer, agent) or a named agent token. When an `Authorization` header is present the Hub does not look at cookies.
- A browser session cookie, from the Hub's per-person sign-in or from a bootstrap human token. A cookie mutation must carry an `Origin` header equal to the Hub origin, else 403 `origin-denied`. A bearer request needs no `Origin`.

Only a per-person principal can own a synced session: a human principal with an issuer and a subject that is not read-only. A personal token and a per-person browser session both resolve to such a principal. The role (operator or reviewer) does not matter for owning sessions. A bootstrap operator or reviewer token, and every agent, are shared principals: they can read project-visible sessions and use the settings routes, but cannot create a session.

An unknown or malformed credential is 401 `unauthorized`. A project-scope refusal is 403 `project-scope-denied`.

### Personal tokens

A personal token lets a command-line client act as one person. Routes:

| Route | Behaviour |
|---|---|
| `GET /personal-tokens` | 200 `{ tokens }` of the caller, newest first, revoked tokens included with `revokedAt`. |
| `POST /personal-tokens` body `{ name, projectIds? }` | 201 `{ token, value }`. |
| `DELETE /personal-tokens/<id>` | 200 `{ token }` with `revokedAt` set. Repeating it keeps the first `revokedAt`. Another person's token or an unknown id is 404 `not-found`. |

Who may call them: only a browser session cookie of a per-person principal (human, issuer and subject present). A bootstrap operator or reviewer session, any bearer credential (a personal token included) and an agent fail with 403 `individual-account-required`. A cookie mutation passes the origin check. Other methods are 405 `method-not-allowed`.

Create body: no fields other than `name` and `projectIds` (else 400 `invalid-request`). The body is at most 16 KiB (413 `quota-exceeded` above it). `name` is a string; after trimming it is 1 to 100 characters, counted in Unicode code points. `projectIds`, when present, is a non-empty list of at most 1000 strings of 1 to 200 characters; duplicates are removed; the ids are not checked against existing projects. A token without `projectIds` can use every project its person can. A person holds at most 20 unrevoked tokens; the next create is 409 `token-limit-reached`.

A token object is `{ id, name, ownerId, issuer, subject, email, projectIds?, createdAt, lastUsedAt?, revokedAt? }`. `ownerId` is the person's principal id, the same value the person's browser sign-in has. `lastUsedAt` is refreshed at most once per ten minutes.

The token value is `kxp_` followed by 32 random bytes in base64url. It is returned only in the create response. The Hub stores only its SHA-256 digest.

A personal token has no expiry and is not tied to the identity-provider session: it keeps working after the person's browser session ends, until it is revoked or the person loses their role on the Hub. Revoke tokens that are no longer used.

Token create is not idempotent. The Hub keeps only a digest, so it cannot return the same value twice, and a repeated `POST` makes another token. A client whose create reply was lost does not know the value: it lists the tokens, revokes the one it cannot use (a token it never received shows in the list with no `lastUsedAt`) and creates again. Each unrevoked token counts towards the limit of 20.

Using a personal token: send it as a bearer credential. The Hub rebuilds the person's principal as a browser sign-in would, reading the role live from the roles file. Consequences:

| Situation | Answer |
|---|---|
| Unknown or revoked token | 401 `unauthorized` |
| The Hub has per-person sign-in disabled | 401 `unauthorized` |
| The person was removed from the roles file | 403 `access-denied` |
| The roles file cannot be read | 503 `access-unavailable` |
| `projectIds` present on the token | the principal's project list is exactly that list; any other project is 403 `project-scope-denied`. `GET /projects` lists only those projects. Creating a project (`POST /projects`, any non-GET request on the project collection itself) is 403 `project-scope-denied` for every principal that carries a project list, since a new project is outside every list. |
| `POST /hub/v1/session` (open a browser session) with the token | 401 `unauthorized`; a personal token cannot open a browser session |
| `/mcp` | 403 `agent-required` |

## Error body

```
{ "error": { "code", "message", "current?", "limit?", "tombstone?" } }
```

`current` is `{ generation, nextSeq, prefixDigest, contextVersion, contextDigest, uploadComplete }` and is present on `stale-expectation`. `limit` is `{ kind, max, actual }` with `kind` one of `request-bytes`, `line-bytes`, `archive-lines`, `owner-bytes` and is present on `sync-limit-exceeded` (not on a personal-token body-size refusal). `tombstone` is the deletion record and is present on `session-deleted`. `message` is for people; clients branch on `code`.

## Error codes

The codes in `SESSION_SYNC_ERROR_CODES` of the contract module:

| Code | Status | When |
|---|---|---|
| `unauthorized` | 401 | Unknown, revoked or missing credential. |
| `access-denied` | 403 | The person has no role on this Hub, or the sign-in changed while the request waited in the mutation queue. |
| `project-scope-denied` | 403 | The principal's project list excludes the project (a narrowed personal token, a named agent scoped to other projects); or the principal is confined to a project list and writes the project collection (`POST /projects`); or, for the Hub settings read and write, the principal is confined to a project list. |
| `not-found` | 404 | Unknown project (synced-session and project-settings routes), unknown session id or a session of another project, a session or tombstone the caller may not see, an unknown personal token, an unknown route under a session. |
| `individual-account-required` | 403 | The personal-token routes were called without a per-person browser session. |
| `personal-identity-required` | 403 | Creating a synced session by a principal that is not a per-person, non-read-only human. |
| `token-limit-reached` | 409 | The person already holds 20 unrevoked personal tokens. |
| `session-deleted` | 410 | The session is deleted and the caller is its owner; the body carries the tombstone. |
| `not-owner` | 403 | The caller may see the session but does not own it, on an owner action. |
| `not-origin-installation` | 403 | `installationId` of an append, replace or context request is not the session's origin installation. |
| `idempotency-conflict` | 409 | The `operationId` was accepted before in this session with a different request. |
| `session-sync-disabled` | 403 | Sync is disabled for the Hub or the project; the message says which. |
| `sync-limit-exceeded` | 413 | A request over a limit; `limit` says which. |
| `stale-expectation` | 409 | `expectedGeneration`, `expectedNextSeq`, `expectedPrefixDigest` or `context.contextVersion` differs from the Hub's; `current` holds the Hub's counters. |
| `forbidden-field` | 400 | A line is not an object, or has a top-level `reasoning` or `spillPath` key. |
| `invalid-request` | 400 | Malformed body, unknown field, field out of bounds, bad query parameter, a line nested deeper than 64 levels, a list `cursor` this Hub did not issue. |
| `digest-mismatch` | 400 | A client-sent `resultPrefixDigest` or `context.digest` differs from the Hub's value. |
| `context-not-found` | 404 | No context was uploaded for the current generation. |
| `json-required` | 400 | A body route without `Content-Type: application/json`. |
| `invalid-json` | 400 | Missing or unparsable JSON body. |
| `method-not-allowed` | 405 | A known route with an unsupported method. |
| `operator-required` | 403 | A settings write by a principal that is not a human operator that is not read-only. |
| `agent-scope-denied` | 403 | A named agent scoped to a project list calls a route outside `projects/<its project>` (this includes the Hub settings routes). |
| `agent-read-only` | 403 | A read-only named agent sends a non-GET request. |
| `origin-denied` | 403 | A cookie mutation whose `Origin` is not the Hub origin. |
| `quota-exceeded` | 413 | A personal-token create body over 16 KiB. |
| `access-unavailable` | 503 | The roles file cannot be read when a personal token is resolved. |
| `hub-busy` | 503 | The Hub's mutation queue or request slots are full, or the wait in the queue expired; the response carries `Retry-After: 1`. Retry the same request. |
| `hub-stopping` | 503 | The Hub is shutting down; `Retry-After: 1`. |
| `request-aborted` | 499 | The client abandoned the request while it waited in the queue. |
| `agent-credentials-unavailable` | 503 | The named-agent credentials file cannot be read when an agent token is resolved. |
| `internal-error` | 500 | An unexpected failure on the Hub; the message carries no detail. Nothing the request wrote is kept. |
| `closed` | 503 | The Hub application is closed. |
| `sso-required` | 401 | A cookie session opened with a bootstrap token is used together with a per-person assertion header; sign in through the identity provider again. |

The first rows are specific to these routes; the last sixteen (`json-required` onward) are the Hub's general codes that the routes pass through, with the same body shape and no extra fields. `agent-required` belongs to `/mcp` only and is not part of the list.

## Synced sessions

Routes are under `/hub/v1/projects/<projectId>/synced-sessions`. The project id and the session id in a path are URL-encoded; the contract module has a builder for each path. An unknown project is 404 `not-found`; a path of another shape under a session is 404 `not-found`; a known path with another method is 405 `method-not-allowed`.

| Route | Request body | Success |
|---|---|---|
| `POST <collection>` | `{ installationId, localSessionId, machineLabel, projectPath, meta, visibility? }` | 201 `{ session, created: true }`; if the owner already has the session of that origin: 200 `{ session, created: false }`; if that one is deleted: 410 `session-deleted`. |
| `GET <collection>?limit=&cursor=` | none | 200 `{ sessions, nextCursor? }`: one page of the caller's own sessions and the `project`-visible ones, no tombstones, newest `syncedAt` first (ties by id). See List pages. |
| `GET /<id>` | none | 200 `{ session }`. |
| `POST /<id>/append` | `AppendRequest` | 200 `{ receipt }`. |
| `POST /<id>/replace` | `ReplaceRequest` | 200 `{ receipt }`. |
| `POST /<id>/context` | `ContextRequest` | 200 `{ receipt }`. |
| `GET /<id>/archive?fromSeq=&limit=` | none | 200 `{ generation, fromSeq, lines: [{ seq, line }], nextSeq, hasMore }`. |
| `GET /<id>/context` | none | 200 `{ generation, contextVersion, digest, lines }`, or 404 `context-not-found`. |
| `POST /<id>/visibility` | `{ visibility }` | 200 `{ session }`. |
| `DELETE /<id>` | none | 200 `{ tombstone }`. |

### Request bodies

Every body is a JSON object. A field that is not listed is 400 `invalid-request`, including inside `meta`, `git`, `restoredFrom` and `context`. A count is a non-negative safe integer. A string length is in UTF-16 code units. `visibility` is `private` or `project`.

Create:

| Field | Type | Bounds |
|---|---|---|
| `installationId` | string | 1 to 200 |
| `localSessionId` | string | 1 to 200 |
| `machineLabel` | string | 0 to 500 |
| `projectPath` | string | 0 to 4096 |
| `meta` | object | see below |
| `visibility` | string, optional | `private` (the default) or `project` |

`meta` (also the `meta` of append and replace):

| Field | Type | Bounds |
|---|---|---|
| `title` | string | 0 to 2000 |
| `provider` | string | 0 to 200 |
| `model` | string | 0 to 200 |
| `createdAt`, `updatedAt` | string | 1 to 64; client times, not parsed as dates |
| `messageCounts` | object of counts | at most 64 keys; each key 1 to 100 characters |
| `compactionCount` | count | |
| `parentSessionId` | string, optional | 1 to 200 |
| `restoredFrom` | object, optional | `{ hubSessionId` (string 1 to 200), `generation` (count), `seq` (count) `}` |
| `git` | object | `{ remote` (0 to 2000), `branch` (0 to 500), `head` (0 to 200), `dirty` (boolean) `}`, all required |

`AppendRequest`:

| Field | Type | Notes |
|---|---|---|
| `operationId` | string 1 to 200 | idempotency identity |
| `installationId` | string 1 to 200 | must be the origin installation |
| `expectedGeneration` | count | |
| `expectedNextSeq` | count | |
| `expectedPrefixDigest` | string 1 to 200 | |
| `lines` | array | may be empty; each element a JSON object |
| `resultPrefixDigest` | string 1 to 200, optional | checked against the Hub's fold |
| `context` | `SyncContextUpload`, optional | |
| `meta` | `meta`, optional | replaces the session metadata |
| `more` | boolean, optional | |

`ReplaceRequest`: `operationId`, `installationId`, `expectedGeneration`, `lines`, `resultPrefixDigest?`, `more?` as above, and `context` and `meta`, which are required.

`ContextRequest`: `operationId`, `installationId`, `expectedGeneration`, `context`.

`SyncContextUpload`: `{ contextVersion, lines, digest? }`; `contextVersion` is a count, `lines` an array of JSON objects, `digest` a string of 1 to 200 characters.

`POST /visibility` body: `{ visibility }` only.

### List pages

`limit` is an integer of at least 1 (default 100; values above 500 are used as 500). `cursor` is an opaque string of 1 to 400 characters taken unchanged from the `nextCursor` of the previous page; the list is read from the position after it. A repeated or empty parameter, a `limit` below 1 or a `cursor` the Hub did not issue is 400 `invalid-request`. The Hub filters visibility before it cuts the page, so a page holds `limit` sessions the caller may see whenever that many remain; `nextCursor` is present exactly when more sessions follow. A session created or synced while a client pages can appear on a page already passed or be skipped, as the order is by `syncedAt`; a client that needs a complete list pages again.

### Session record

A session holds `id`, `projectId`, `ownerId`, `ownerLabel` (the owner's email, or the principal id when there is none, fixed at creation), `visibility`, `origin { installationId, localSessionId, machineLabel, projectPath }`, the `meta` fields `title`, `provider`, `model`, `createdAt`, `updatedAt`, `messageCounts`, `compactionCount`, optional `parentSessionId`, optional `restoredFrom`, `git { remote, branch, head, dirty }`, the counters `generation`, `nextSeq`, `prefixDigest`, `contextVersion`, `contextDigest`, `uploadComplete`, and the Hub times `createdOnHubAt` and `syncedAt` (ISO 8601). The Hub keeps an origin key, a SHA-256 of owner, project, installation and local session id; it is never returned.

Initial counters of a new session: `generation` 0, `nextSeq` 0, `prefixDigest` = `EMPTY_ARCHIVE_DIGEST`, `contextVersion` 0, `contextDigest` = `EMPTY_CONTEXT_DIGEST`, `uploadComplete` true, `createdOnHubAt` = `syncedAt` = the creation time. The first context upload therefore carries `contextVersion` 1.

Create is an upsert on the origin key: a client that lost the reply asks again and gets the same session with `created: false`. An existing session is returned unchanged; `meta` and `visibility` of the repeated request are ignored. Create is refused while sync is disabled even when the session exists.

### Receipt

`{ operationId, sessionId, generation, nextSeq, prefixDigest, contextVersion, contextDigest, acceptedLines, uploadComplete, syncedAt }`. The counters are those after the operation. `acceptedLines` is the number of `lines` of the request (0 for a context request). A session keeps its 256 most recent receipts. Append, replace and context set `syncedAt`; visibility does not.

### Append, replace, context

- Append writes `lines` at `seq` = `nextSeq` onward, then the optional `context`, then the optional `meta`, advances `nextSeq` and `prefixDigest`, and sets `uploadComplete` to `more !== true`.
- Replace opens generation `expectedGeneration + 1`: the entries and the context of the old generation are deleted, `nextSeq` restarts at 0 and `prefixDigest` at `EMPTY_ARCHIVE_DIGEST`, `lines` are stored from `seq` 0, the context is stored, `meta` replaces the metadata, and `uploadComplete` is set to `more !== true`. Receipts are kept across a replace.
- Context stores the context window of the current generation and changes nothing else except `syncedAt`; it does not change `uploadComplete`.
- `meta` replaces the client-supplied fields as a whole; an optional field it omits (`parentSessionId`, `restoredFrom`) is dropped.

### Order of checks

Before the checks below, in this order: the credential is authenticated (401); the project scope is checked (403 `project-scope-denied`, then the named-agent checks `agent-scope-denied` and `agent-read-only`); a cookie mutation passes the origin check; the project must exist (404); for a body route the content type (400 `json-required`), the body size against the request limit (413, see Limits), and the JSON syntax (400 `invalid-json`) are checked. For append, replace and context the body shape and bounds (400 `invalid-request`) are checked here too, so a malformed body is refused before ownership is looked at. Before any line is touched the Hub makes the cheap refusals, outside the queue, from one read of the session (the queue repeats them authoritatively): the session must exist in this project and the caller must be allowed to write it, with the same answers as steps 1 to 3 below; sync disabled for the Hub or the project is refused as step 5 does, unless a receipt for `operationId` exists; and a request that sends more `lines` than the archive-line limit, or more `context.lines` than that limit, is 413 `sync-limit-exceeded` with `limit.kind` `archive-lines` (`actual` is the archive total for `lines`, the number of lines sent for `context.lines`). A caller who fails one of these costs the Hub no more than reading and parsing the body. Only after these refusals is the nesting depth of every line checked (400 `invalid-request`, more than 64 levels, the line itself being level 1), so a too-deep line sent to a session the caller may not write is answered with that refusal, not with 400. The Hub then serialises, canonicalises and digests each line once, still outside the queue; the stored text, the size and the digest of a line come from that one pass. Line contents are not otherwise examined yet.

Then the mutation runs in the Hub's mutation queue and one SQLite transaction. The credential is authenticated again; a different principal is 403 `access-denied`. The project is looked up again: one deleted while the request waited is 404 `not-found`, for every synced-session write and for project settings writes. Nothing is written when any step refuses. For append, replace and context:

1. The session exists in this project, else 404 `not-found`. A deleted session is visible to its owner only: the owner gets 410 `session-deleted` with the tombstone, anyone else 404. A live session the caller may not see is 404.
2. The caller is the owner, else 403 `not-owner`.
3. `installationId` equals the origin installation, else 403 `not-origin-installation`.
4. A receipt for `operationId` exists in this session: it is returned with 200 when the request digest equals the stored one, else 409 `idempotency-conflict`. This comes before the checks below, so a retry after the counters moved, or while sync is disabled, still gets its original receipt.
5. Sync is disabled for the Hub or the project: 403 `session-sync-disabled`.
6. Limits: every line of `lines` and of `context.lines` against the line limit, then the archive line total, then the owner storage budget, else 413 `sync-limit-exceeded`.
7. Expectations, in one check: `expectedGeneration` equals the Hub's generation; for append also `expectedNextSeq` and `expectedPrefixDigest`; when a `context` is present (append, replace, context) `context.contextVersion` equals the stored `contextVersion + 1`. A mismatch is 409 `stale-expectation` with `current`.
8. Lines of `lines` and `context.lines` are objects without a top-level `reasoning` or `spillPath`, else 400 `forbidden-field`.
9. `resultPrefixDigest`, when sent, equals the fold the Hub computes over the uploaded lines (starting from the current `prefixDigest` for append and from `EMPTY_ARCHIVE_DIGEST` for replace), and `context.digest`, when sent, equals `contextDigest(context.lines)`, else 400 `digest-mismatch`.
10. Lines, context, counters, `meta` and the receipt are written.

Create runs in the same queue and transaction: the principal must be a per-person writer (403 `personal-identity-required`), sync must be enabled (403 `session-sync-disabled`), then the body is validated (400 `invalid-request`), then the upsert runs. Visibility runs the authorization of the table below, then validates its body. Delete runs the authorization and then the tombstone. Hub and project settings writes check the operator first, then the body.

### Idempotency

Append, replace and context are idempotent by `operationId`, scoped to the session. The request digest is the SHA-256 of the canonical JSON (see Digests) of `{ route, body }`, where `route` is `append`, `replace` or `context` and `body` is the validated request body in which every element of `lines` and of `context.lines` is replaced by its `lineDigest`. A `lineDigest` leaves out the top-level `ts` key, and the reason is that the local session store restamps `ts` on lines that have none, so a retry may differ in it only. A client does not compute the request digest; it only has to resend the same request. Every other field takes part: `operationId`, `installationId`, the expectations, `resultPrefixDigest`, `context` with its `digest`, `meta`, `more`. The same `operationId` on another route has another digest and is 409 `idempotency-conflict`.

A repeated request returns the receipt of the first acceptance, with the counters of that time, not the current ones. A request with a stale expectation is not recorded; the client refreshes from `error.current` (or `GET /<id>`) and sends a new `operationId` unless it is retrying the identical request. Receipts older than the 256 most recent are forgotten, and a deleted session loses all its receipts.

### Stale expectation

The 409 body is `{ error: { code: "stale-expectation", message, current } }` with `current` = `{ generation, nextSeq, prefixDigest, contextVersion, contextDigest, uploadComplete }` as the Hub holds them. A client uploading from its local archive compares `current` with its own state, appends the missing suffix when the Hub holds a prefix of it, and replaces when they diverge.

Client note: limits are checked before expectations (Order of checks, steps 6 and 7), so a client whose counters are behind can be answered 413 `sync-limit-exceeded` with `limit.kind` `archive-lines` or `owner-bytes` where a current client would have been answered `stale-expectation`: an append is counted on top of lines the Hub already holds. The client therefore re-reads the session before it treats such an answer as a real limit, adopts the Hub's counters when they differ from the ones it used and builds the request again, and it stops syncing the session only when the Hub's counters are the ones the refused request was built on. The other two kinds, `line-bytes` and `request-bytes`, do not depend on the counters and are final at once.

### Chunked uploads: `more` and `uploadComplete`

`more: true` on append or replace says further lines of the same upload follow. The Hub then stores `uploadComplete: false`; any append or replace without `more: true` stores `true`. The flag is on the session and in every receipt. The Hub does not block reads or uploads while it is false; a reader that wants a whole upload waits until it is true. A client splits a large upload into one replace (or append) with `more: true`, then appends with expectations taken from the previous receipt, the last one without `more`. Each request is checked against the limits on its own.

### Context versions

The Hub keeps one context window per session, for the current generation. `context.contextVersion` must equal the stored `contextVersion + 1` on every request that carries a context. The counter only moves forward: it is not reset by a replace, so the first context after a replace carries the previous version plus one, not 1. A context upload for a version that is not the next one is 409 `stale-expectation`. The Hub stores the context digest it computes. `GET /<id>/context` returns the stored context of the current generation and is 404 `context-not-found` before the first context upload of a session. A replace always stores a context, so after one the current generation has a context.

### Archive read

`fromSeq` is a count (default 0), `limit` an integer of at least 1 (default 500, values above 2000 are used as 2000). A repeated, empty or malformed parameter is 400 `invalid-request`. The page covers the current generation from `fromSeq`, in `seq` order. The Hub reads the sizes of the candidate lines first and loads only the lines the page will carry, so the memory of a read follows the size budget below, not the number of lines. A page also stops before its serialized JSON response, framing included, would exceed the request-size limit in UTF-8 bytes; its first line is always returned, so a single line can make a page larger than the limit. `nextSeq` is the `seq` after the last returned line (or `min(fromSeq, session nextSeq)` for an empty page) and `hasMore` is `nextSeq < session nextSeq`. A client pages with `fromSeq = nextSeq` until `hasMore` is false. The lines are returned as stored, with their original `ts`.

### Visibility

`POST /<id>/visibility` changes `visibility` of the caller's live session, returns `{ session }`, and does not change `syncedAt`. It works while sync is disabled.

### Delete and tombstones

`DELETE /<id>` by the owner replaces the session by a tombstone `{ id, projectId, ownerId, deleted: true, deletedAt, deletedBy }` with `deletedBy` `owner` or `retention`, and deletes its lines, context and receipts in the same transaction. It does not check the installation. Repeating it returns 200 with the same tombstone. Deleting an unknown id is 404. The origin key stays, so create for the same origin answers 410 `session-deleted` and never recreates the session.

When a project is deleted (the Hub allows it only with no live synced session in it), its tombstones and its session-sync setting row are deleted with it.

What each actor sees of a tombstone: the owner gets 410 `session-deleted` with the tombstone on every route (read, archive, context, upload, visibility, create of the same origin) except delete, which is 200. Everyone else gets 404 `not-found`, whatever the visibility was. A tombstone is never in a list.

## Digests

All digests are lowercase SHA-256 hex of the UTF-8 bytes of a string. Lines are JSON objects; they are digested in a canonical form that does not depend on key order and excludes the write timestamp.

| Value | Definition |
|---|---|
| `canonicalLine(line)` | `JSON.stringify` of the line with object keys sorted recursively and the top-level `ts` key removed. Keys are sorted by UTF-16 code unit order (the default JavaScript sort). Arrays keep their order. An object property whose value is `undefined` is left out. There is no whitespace; strings and numbers are written as ECMAScript `JSON.stringify` writes them. A nested `ts` key stays. |
| `lineDigest(line)` | SHA-256 of `canonicalLine(line)`. |
| `EMPTY_ARCHIVE_DIGEST` | SHA-256 of the text `keryx-synced-session-archive-v1`, which is `e20a7998f893c43b430019dcc66e3f7bcf9a9edb75c1d8778fe8b67b90f3a80c`. |
| `extendPrefixDigest(previous, line)` | SHA-256 of the text `previous`, a newline (`\n`), then `lineDigest(line)`. |
| prefix digest of a generation | `EMPTY_ARCHIVE_DIGEST` folded over the lines of the generation in `seq` order with `extendPrefixDigest`. |
| `EMPTY_CONTEXT_DIGEST` | SHA-256 of the text `keryx-synced-session-context-v1`, which is `79d27ebd5c98e03f50a99dfe5a3975114885980ed919175085a27ad1ce6dec79`. |
| `contextDigest(lines)` | The same fold over the context lines, starting from `EMPTY_CONTEXT_DIGEST`. The digest of an empty context is `EMPTY_CONTEXT_DIGEST`. |

The client implements the same definitions separately, in `src/session/sync/canonical.ts`. `src/hub/session-sync/digest-vectors.fixture.json` is the vector set both sides share: a test on the Hub side and a test on the client side each read it, so a change to either implementation that moves a digest fails one of them.

The Hub rejects a line that is not an object, or that has a top-level `reasoning` or `spillPath` key (also inside `context.lines`), with 400 `forbidden-field`. A line nested deeper than 64 levels is 400 `invalid-request`. An own key named `__proto__` is an ordinary key: it is kept and sorted like any other. The client removes these fields before upload; the Hub check is a second guard, not the redaction.

## Limits

Limits are Hub configuration, read from the environment at start. A request over a limit is refused whole with 413 `sync-limit-exceeded` and a `limit` object; the Hub never truncates.

| `limit.kind` | Environment variable | Default | What is measured |
|---|---|---|---|
| `request-bytes` | `KERYX_HUB_SESSION_SYNC_MAX_REQUEST_BYTES` | 8 MiB (8388608) | The request body in bytes. A declared `Content-Length` over the limit is refused without reading; otherwise the Hub stops reading once the limit is crossed, so `actual` is the declared length or the bytes read up to that point, not necessarily the full body size. |
| `line-bytes` | `KERYX_HUB_SESSION_SYNC_MAX_LINE_BYTES` | 1 MiB (1048576) | The UTF-8 size of `JSON.stringify` of one line of `lines` or `context.lines` as received, `ts` included. `actual` is the first offending line. |
| `archive-lines` | `KERYX_HUB_SESSION_SYNC_MAX_ARCHIVE_LINES` | 100000 | The archive size after the request: `nextSeq + lines.length` for append, `lines.length` for replace. Context lines are not counted in the archive total, but a request that sends more `context.lines` than this limit is refused the same way, before any line is processed. |
| `owner-bytes` | `KERYX_HUB_SESSION_SYNC_MAX_OWNER_BYTES` | 2 GiB (2147483648) | The stored bytes of one person on this Hub after the request, as described below. |

A value must be a positive integer; the request limit must not exceed 32 MiB (33554432), the Hub-wide body ceiling. An invalid value makes the Hub refuse to start. The current limits are returned by both settings reads.

`line-bytes` and `request-bytes` bound one request. `owner-bytes` bounds what one person stores: the sum, over every live session the person owns on this Hub (all projects), of the UTF-8 size of the stored lines of the current generation and of the stored context lines, each as `JSON.stringify` writes them. The Hub keeps this as a counter on each session, so checking it reads the person's session records and not their entries; the number of sessions a person may create is not bounded by this limit. An append adds the size of its lines (and replaces the context size when it carries a context), a replace sets both sizes to those of the request, and a context upload sets the context size. An upload is refused with 413 when the person's total after it would exceed the budget and exceed what the person stores now, so an upload that shrinks or keeps the total is never refused for the budget. `limit.actual` is that total after the upload, `limit.max` the budget. A deleted session (tombstone) stores nothing and frees its bytes. The budget is checked after the archive-line limit and before the expectations, so a client over budget learns it before it learns its counters are stale.

## Settings

| Route | Behaviour |
|---|---|
| `GET /hub/v1/session-sync/settings` | 200 `{ enabled, retentionDays, limits }` where `limits` is `{ maxRequestBytes, maxLineBytes, maxArchiveLines, maxOwnerBytes }`. Any authenticated principal that is not confined to a project list; a confined one is 403 `project-scope-denied`, for the write as well. |
| `POST /hub/v1/session-sync/settings` body `{ enabled?, retentionDays? }` | A principal confined to a project list is 403 `project-scope-denied`; otherwise human operator, not read-only, else 403 `operator-required`. At least one field is required. `enabled` is a boolean. `retentionDays` is `null` (keep until deleted, the default) or an integer 1 to 3650. Returns the new settings as the read does. |
| `GET /hub/v1/projects/<id>/session-sync/settings` | 200 `{ enabled, hubEnabled, projectEnabled, retentionDays, limits, canOwn }`. `enabled` is `hubEnabled && projectEnabled`; `retentionDays` is the Hub's value; `canOwn` says whether the caller is a per-person writer with access to the project. Unknown project: 404. |
| `POST /hub/v1/projects/<id>/session-sync/settings` body `{ enabled }` | Human operator, not read-only. Returns the project settings as the read does. |

Defaults: Hub enabled, every project enabled, retention `null`. An operator who reaches the Hub with a personal token is a human operator and may change settings.

Disabled sync refuses create, append, replace and context upload with 403 `session-sync-disabled`, with a message naming the Hub or the project, except that a retried operation whose receipt exists still returns it. Reads, visibility changes and delete keep working.

## Retention

With `retentionDays` set, a session whose `syncedAt` is older than that many days is deleted with `deletedBy: "retention"`, leaving a tombstone, and its lines, context and receipts are deleted. The sweep runs when the Hub application starts and every hour; changing the setting does not trigger it, so a new value acts at the next sweep. A sweep deletes at most 200 sessions per turn of the mutation queue. After a full batch it returns to the event loop (a zero-delay timer) before it asks for the next turn, so reads and answers of other requests run between batches, and a mutation already waiting in the queue runs before the next batch; the Hub is held for one batch at a time, never for the whole backlog. The startup sweep is the exception: it runs every batch back to back before the Hub serves any request. A sweep stops without starting another batch when the Hub is stopping. A sweep that fails is written to the Hub's error log and tried again at the next hour; the batches already done stay done. Retention is a Hub-wide value; there is no per-project retention. The default is to keep sessions until the owner deletes them.

## Authorization

Actors, as the routes tell them apart:

- Owner: the person who created the session, from the origin installation.
- Owner from another installation: the same person, with an `installationId` that is not the origin.
- Other person with project access: a different per-person principal whose project list includes the project (or that has none).
- Person without project access: a per-person principal whose personal token lists other projects.
- Shared bootstrap token: the operator or reviewer bootstrap token, or a browser session from one of them.
- Agent: the bootstrap agent token, or a named agent token (scoped to a project list, possibly read-only).

| Route | Owner | Owner, other installation | Other person with access; shared token; agent (live `project` session) | Same, live `private` session | Person without access or agent scoped elsewhere |
|---|---|---|---|---|---|
| Create | 201 / 200 | 201 / 200 | 201 / 200 for a per-person principal; 403 `personal-identity-required` for a shared token or agent | same | 403 `project-scope-denied` |
| List | own sessions and `project` ones | same | `project` ones only | `private` ones are left out | 403 `project-scope-denied` |
| Read, archive, context read | 200 | 200 | 200 | 404 `not-found` | 403 `project-scope-denied` |
| Append, replace, context upload | 200 | 403 `not-origin-installation` | 403 `not-owner` | 404 `not-found` | 403 `project-scope-denied` |
| Visibility, delete | 200 | 200 | 403 `not-owner` | 404 `not-found` | 403 `project-scope-denied` |

A deleted session answers as the tombstone rules above say: the owner (any installation) gets 410 `session-deleted` on every route but delete (200), anyone else 404; a person without project access still gets `project-scope-denied` first. A session of another project answers 404 in this project.

A read-only named agent additionally gets 403 `agent-read-only` on every non-GET request, create included, before the table applies. A named agent scoped to a project list outside the project gets `project-scope-denied`; on the Hub settings routes it gets `agent-scope-denied`. A per-person principal can own sessions whatever its role.

A session the caller may not see answers 404 `not-found` on every route, so its existence does not leak.

Synced history is stored without application-level encryption and the Hub operator can read it.

## Push notifications

Routes of phase P5. The wire contract is code: `src/hub/push/contract.ts` holds the types, the limits, the error codes and the path builders, and imports nothing. The web application declares its own copies of the types and paths it uses (`apps/hub-web/src/features/push/api.ts`); the Hub tests and the browser journey use the contract. The modules of `src/hub/push/` are:

| Module | Role |
|---|---|
| `contract.ts` | The wire contract: types, limits, error codes, paths, the click target and the urgency of a message. |
| `index.ts` | Assembles the Hub side of push (`createHubPush`): the configuration and its validation, availability, the routes, the sender and the notifier. |
| `http.ts` | The `/hub/v1/push` routes: config, subscriptions, presence. |
| `subscriptions.ts` | The stored subscriptions: list, save with the device limit, revoke, removal and the delivery time. |
| `keys.ts` | The Hub's key pair, one row of the Hub database. |
| `notifier.ts` | Decides who is told about a change of a session: recipients by role and project, presence, and the hold-back at the terminal. |
| `sender.ts` | The in-memory queue, the requests to push services and their outcomes. |
| `endpoint-policy.ts` | Which endpoints are accepted, and their stored form. |
| `web-push.ts` | The token (RFC 8292) and the message encryption (RFC 8291). |

The triggers are called from `src/hub/remote-v2/live-shells.ts` (live shells) and `src/hub/remote-v2/index.ts` (Hub sessions), and the environment variables are read in `src/hub/server.ts`. Only a browser can create a subscription, so these routes are used by the Hub web application and by nothing else.

Status of this section: every part is written from the code as it stands: the routes, the sender, the presence route and the triggers (what makes the Hub send, to whom, and when it holds a push back).

### Routes

All routes are under `/hub/v1/push`. A cookie mutation must carry an `Origin` equal to the Hub origin, else 403 `origin-denied`.

| Route | Request body | Success |
|---|---|---|
| `GET /push/config` | none | 200 `{ available, reason?, publicKey?, receives }` |
| `GET /push/subscriptions` | none | 200 `{ subscriptions }`, newest first |
| `POST /push/subscriptions` | `{ endpoint, keys: { p256dh, auth }, deviceName, locale }` | 201 `{ subscription }` |
| `DELETE /push/subscriptions/<id>` | none | 200 `{ subscription }`, the removed device |
| `POST /push/presence` | `{ projectId, kind, id }` | 200 `{ ok: true }` (see Presence) |

Who may call them: only a browser session cookie of a per-person principal (a human with an issuer and a subject). Every path under `/push` answers 403 `individual-account-required` to a bearer credential (a personal token included), to a bootstrap operator or reviewer session and to an agent, before the route is looked at. An unknown route under `/push` is 404 `not-found`; a known route with another method is 405 `method-not-allowed`.

`GET /push/config` returns `{ available: true, publicKey }` when push is enabled and the Hub's public origin is `https:`. `publicKey` is the base64url uncompressed P-256 point the browser passes as `applicationServerKey`. Otherwise it returns `{ available: false, reason }` with `reason` `disabled` (`KERYX_HUB_PUSH_ENABLED` is `false`) or `no-public-origin` (the public origin is missing or not `https:`). The Hub generates its key pair the first time `publicKey` is needed. `receives` says whether the caller's role, read from the roles file at this request, is one the Hub sends pushes to: `true` for an operator, `false` for a reviewer. It is present in every answer, also when push is not available; a client reads a missing field as `true`. The list and the revoke route work while push is not available; only create is refused.

A device is `{ id, deviceName, endpointDigest, locale, createdAt, lastDeliveredAt? }`. `endpointDigest` is the SHA-256 hex of the endpoint as the Hub stores it (see Create), so a browser can recognise its own subscription. The endpoint and the keys are never returned. `lastDeliveredAt` is set when a push service accepts a message for the device.

### Create

The page sends a create only after a press of Enable; nothing registers a device when the page opens. The page never sends a create for a subscription the browser held before the press: it replaces that subscription first. The body is at most 8 KiB (413 `quota-exceeded` above it). A field that is not listed, also inside `keys`, is 400 `invalid-request`.

| Field | Rule |
|---|---|
| `endpoint` | string of 1 to 2048 characters that passes the endpoint policy below, else 400 `push-endpoint-refused`; the Hub stores the normalised form (the parsed address without a fragment) and `endpointDigest` is its SHA-256 |
| `keys.p256dh` | base64url of a 65-byte uncompressed point on the P-256 curve, else 400 `invalid-request` |
| `keys.auth` | base64url of 16 bytes, else 400 `invalid-request` |
| `deviceName` | string; after trimming 1 to 100 characters, counted in Unicode code points |
| `locale` | `en` or `ru`; it fixes the language of the notification text |

Order of refusals: the principal (403), push not available (409 `push-unavailable`, before the body is read), the content type, size and syntax of the body (`json-required`, 413 `quota-exceeded`, `invalid-json`), the shape of the fields (400 `invalid-request`, the endpoint policy last, 400 `push-endpoint-refused`), then, in the Hub's mutation queue, the principal again (a different one is 403 `access-denied`) and the device limit.

A person holds at most 20 devices; a create that would add a twenty-first is 409 `subscription-limit-reached`. One endpoint is one row:

- A create with an endpoint the caller already holds replaces that row in place: the id stays, and the keys, the name and the locale are updated. It is not counted against the limit.
- A create with an endpoint another person holds moves the endpoint to the caller as a new device with a new id, and the previous owner's row is gone. The limit applies first. The Hub's own page does not send such a create.

Create is therefore idempotent for a client that lost the reply: it repeats the request and gets the same id.

### Revoke

`DELETE /push/subscriptions/<id>` removes the device and returns it. An id that is not the caller's, or does not exist, is 404 `not-found`; the answer does not say which. A message already queued for a revoked device is not sent: the subscription is read again when the message is about to go out. Revoking does not unsubscribe the browser. Disable on the device itself does that: the page asks the Hub first and the browser second, and a browser that keeps its subscription leaves the device off. Revoke of another device and Disable ask for no confirmation, and the page treats a 404 on revoke as done.

### Presence

`POST /push/presence` tells the Hub that a signed-in person is looking at one session right now. `kind` is `shell` (a live shell) or `session` (a Hub session) and `id` the live shell id or the Hub session id. The caller must be able to open the project, else 404 `not-found`. The Hub keeps `(person, kind, id)` and the time in memory only; nothing is stored and a restart forgets it. It keeps at most 20 marks for each person; beyond that the person's oldest mark is dropped. It keeps at most 10,000 marks in all; beyond that the oldest mark of anyone is dropped. The page reports at once when the session view is shown and the document is visible, again every 20 seconds, and when the document becomes visible again. The window in which a report holds notifications back is `KERYX_HUB_PUSH_PRESENCE_SECONDS`: 0, or an integer from 30 to 3600. `projectId` and `id` are strings of 1 to 200 characters; anything else is 400. The Hub does not check that the session exists, and a reviewer may report: a report only holds a notification back and reveals nothing.

### The push message

The body that a browser's push service delivers is encrypted (`aes128gcm`, RFC 8291). Its plain content is this JSON and nothing else:

```
{ "v": 1, "type", "kind", "projectId", "id", "lang" }
```

| Field | Value |
|---|---|
| `type` | `approval-waiting`, `question-waiting`, `turn-finished` or `share-lost` |
| `kind` | `shell` or `session` |
| `projectId` | the project id |
| `id` | the live shell id (`kind` `shell`) or the Hub session id (`kind` `session`) |
| `lang` | `en` or `ru`, the locale recorded when the device subscribed |

The message carries no title, no session or machine name, no project name and no text of the conversation. The service worker chooses the notification text from `type` and `lang`, tags the notification `<type>:<kind>:<id>` (a message that is not exactly this contract gets the generic text and the tag `keryx-hub:generic`) and sets `renotify`, so a repeat of the same event for the same session alerts again. A click opens, inside the web application, `/?project=<projectId>&view=sessions&shell=<id>` for a shell, `/?project=<projectId>&view=sessions&session=<id>` for a session, and `/?project=<projectId>&view=sessions` for `share-lost`. An approval or a question is answered only inside the signed-in application, never from the notification.

### The request to the push service

For each queued message the Hub makes one request:

```
POST <endpoint>
Authorization: vapid t=<token>, k=<public key>
Content-Encoding: aes128gcm
Content-Type: application/octet-stream
TTL: 3600
Urgency: high | normal
```

- The token is an ES256 JWT (RFC 8292) with `aud` the origin of the endpoint, `exp` twelve hours after the request and `sub` the Hub's public origin. `k` is the Hub's public key as `GET /push/config` returns it.
- `Urgency` is `high` for `approval-waiting` and `question-waiting` and `normal` for the other two types.
- The request is made with `redirect: "error"` and a time limit of 10 seconds. The response body is not read.
- The subscription is read when the request is built and the endpoint policy is applied again; a stored endpoint outside the policy is not called and is counted as refused.

What the Hub does with the answer:

| Answer | Effect |
|---|---|
| 2xx | The message counts as delivered and `lastDeliveredAt` is set. |
| 404 or 410 | The push service reports the subscription gone; the Hub removes it. |
| Any other status, a network error, a redirect or a timeout | The subscription is kept and the failure is counted. Nothing is retried. |

A push is a hint; the application shows the state itself. Nothing waits on disk: at most 256 messages wait in memory, and when more arrive the oldest is dropped. At most 10 requests to push services are in flight at once. Sending never runs inside the request or the store transaction that caused it.

### Endpoint policy

The endpoint comes from a browser, so it is an address the Hub is asked to call. It is accepted only when all of these hold: the scheme is `https`, the port is the default one, there is no user name or password in the URL, and the host name, compared in lower case, is equal to a built-in host or a subdomain of one, or matches an entry the administrator added with `KERYX_HUB_PUSH_ENDPOINT_HOSTS`. A plain entry matches that host only; an entry `*.suffix` matches every host under the suffix and not the suffix itself. An accepted endpoint is stored in its parsed form without a fragment.

The built-in hosts are `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `notify.windows.com` and `push.apple.com`. An administrator entry is a host name (that host only) or `*.suffix` (any host under the suffix, not the suffix itself); only a built-in host also covers the hosts under it. The policy is applied at subscribe time (400 `push-endpoint-refused`) and again at send time. Redirects are not followed.

### Errors

| Code | Status | When |
|---|---|---|
| `individual-account-required` | 403 | Any `/push` route without a per-person browser session. |
| `push-endpoint-refused` | 400 | The endpoint is outside the endpoint policy. |
| `push-unavailable` | 409 | Create while push is disabled or the public origin is not `https:`. |
| `subscription-limit-reached` | 409 | The person already holds 20 devices. |
| `invalid-request` | 400 | Malformed body, unknown field, bad key, name or locale; a presence report with a bad project or session id. |
| `quota-exceeded` | 413 | A push body over 8 KiB. |
| `not-found` | 404 | An unknown push route, or a device id that is not the caller's; presence for a project the caller cannot open. |
| `access-denied` | 403 | A create, revoke or presence report whose session is a different person's by the time it is handled. |
| `method-not-allowed` | 405 | A known push route with another method. |

The Hub's general codes (`origin-denied`, `access-denied`, `method-not-allowed`, `json-required`, `invalid-json`, `hub-busy`, `internal-error` and the rest) apply with the same body shape.

### Configuration

| Variable | Default | Accepted |
|---|---|---|
| `KERYX_HUB_PUSH_ENABLED` | `true` | `true` or `false`; anything else stops the Hub at start |
| `KERYX_HUB_PUSH_PRESENCE_SECONDS` | `60` | 0, or an integer from 30 to 3600 (the page reports every 20 seconds); 0 turns the hold-back off; an empty, non-integer or out-of-range value stops the Hub at start |
| `KERYX_HUB_PUSH_ENDPOINT_HOSTS` | empty | comma-separated host names or `*.suffix` entries, added to the built-in list; entries are lower-cased and empty ones skipped; a malformed entry stops the Hub at start |

### What triggers a push

Recipients, the hold-back and the exact triggers are decisions recorded in specification section 9.2. In short: a push goes to every device of each person whose role, read from the roles file when the trigger fires, is operator and who can open the project; a live shell or a Hub-started session starts waiting for an approval or a question, a turn finishes, or a live share with a running turn (a turn id) is lost; a person who reported presence for that session within the window gets none. A live shell that was used at the terminal within the window is held back for every recipient, not only the person at the terminal. Each trigger sends one push per device, and a repeated unchanged update sends nothing. A person who can no longer sign in is skipped and the person's devices are kept.

`approval-waiting` is sent for an approval the Hub can answer, once for each approval id. `question-waiting` is sent when a live shell reports that it waits for the person at the machine, which is a question or an approval the terminal did not share with the Hub (`canAnswer` false), also once for each approval id; a plain question is one wait from the moment the shell starts waiting for it until it stops, and a wait that directly follows another is announced as well. The Hub cannot answer it, and the notification says so. A Hub-started session sends `approval-waiting` and `turn-finished` only.

An approval or a question that is still waiting when the hold-back at the terminal ends is announced then, once, on the shell's next update. A held-back `turn-finished` or `share-lost` is dropped, and a push held back because the person's own page shows the session is not announced later. A turn is the terminal's turn id: a shell that is busy with no turn id (an open overlay, a queue that is not empty, a held lease) has no turn, and a queued turn that starts with no message sent through the Hub counts as started at the terminal; the `turn-finished` of the turn it replaced is sent before that mark. A message sent through the Hub marks the next turn as the Hub's for at most 15 seconds after the terminal took it. A shell's own returning poll does not retire it as lost.

A Hub stop drops the messages that wait for a push service and aborts those in flight; it does not wait for a push service.

### Key storage

The Hub's key pair is one row (`hub_push_key`) of the Hub database, next to the subscriptions (`hub_push_subscription`). A backup of the Hub database therefore holds the private key and every endpoint with its keys. The private key is never part of a reply or a log line. A Hub whose database is lost or replaced by an older one generates another pair, and the subscriptions made against the old public key no longer work: people subscribe again.
