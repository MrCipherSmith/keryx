# Hub session sync protocol
Version: 0.1.0

Status: the Hub side lands with phase P1; the client phases consume it. Until P1 is merged, every route below is planned.

The wire contract is code: `src/hub/session-sync/contract.ts` holds the request and response types, the error codes, the default limits, the route builders and the digest functions. It imports nothing but `node:crypto`, so client code uses it without the Hub server. This document describes the same contract in prose; where the two differ, the module is wrong or this document is, and the difference is a defect to fix.

All routes are under `/hub/v1`. Bodies and responses are JSON.

## Error body

```
{ "error": { "code", "message", "current?", "limit?", "tombstone?" } }
```

`current` is `{ generation, nextSeq, prefixDigest, contextVersion, contextDigest, uploadComplete }`. `limit` is `{ kind, max, actual }` with `kind` one of `request-bytes`, `line-bytes`, `archive-lines`. `tombstone` is the deletion record of a deleted session.

## Error codes

| Code | Status | Meaning |
|---|---|---|
| `unauthorized` | 401 | Unknown or revoked credential. |
| `access-denied` | 403 | The person has no role on this Hub. |
| `project-scope-denied` | 403 | The principal has no access to the project. |
| `not-found` | 404 | Unknown id, or a session the caller may not see. |
| `individual-account-required` | 403 | The personal-token routes need a per-person sign-in session. |
| `personal-identity-required` | 403 | Creating a synced session needs a per-person principal. |
| `token-limit-reached` | 409 | The person already holds 20 unrevoked personal tokens. |
| `session-deleted` | 410 | The session is deleted; the body carries the tombstone. |
| `not-owner` | 403 | The caller may see the session but does not own it. |
| `not-origin-installation` | 403 | `installationId` is not the session's origin installation. |
| `idempotency-conflict` | 409 | The `operationId` was accepted before with a different request. |
| `session-sync-disabled` | 403 | Session sync is disabled for the Hub or the project; the message says which. |
| `sync-limit-exceeded` | 413 | A request over a limit; `limit` says which. |
| `stale-expectation` | 409 | Generation, next sequence, prefix digest or context version differs from the Hub's; `current` holds the Hub's counters. |
| `forbidden-field` | 400 | A line is not an object, or has a top-level `reasoning` or `spillPath` key. |
| `invalid-request` | 400 | Malformed body or parameter. |
| `digest-mismatch` | 400 | A client-sent `resultPrefixDigest` or `context.digest` differs from the Hub's value. |
| `context-not-found` | 404 | No context was uploaded for the current generation. |

## Personal tokens

A personal token lets a command-line client act as one person. All three routes require a browser session of a per-person principal (kind human, issuer and subject present). A bootstrap operator or reviewer session, any bearer credential including a personal token, and an agent fail with 403 `individual-account-required`. Cookie mutations pass the existing origin check.

| Route | Behaviour |
|---|---|
| `GET /personal-tokens` | `{ tokens }` of the caller, newest first, revoked tokens included with `revokedAt`. |
| `POST /personal-tokens` body `{ name, projectIds? }` | 201 `{ token, value }`. `name` is 1 to 100 characters after trimming. `projectIds` narrows the token to those projects. At most 20 unrevoked tokens per person, else 409 `token-limit-reached`. |
| `DELETE /personal-tokens/<id>` | 200 `{ token }` with `revokedAt`. Idempotent. Another person's token or an unknown id is 404 `not-found`. |

The token value is `kxp_` followed by 32 random bytes in base64url. It is returned only in the create response. The Hub stores its SHA-256 digest, never the value. A personal token is sent as a bearer credential. It resolves to the same principal id as the person's browser sign-in, with the role read live from the roles file, so a person removed from it is refused, and a Hub with per-person sign-in disabled refuses the token. The token's `projectIds` become the principal's project list. A personal token cannot open a browser session. `lastUsedAt` is refreshed at most once per ten minutes.

## Synced sessions

Routes are under `/hub/v1/projects/<projectId>/synced-sessions`. The project id and the session id in a path are URL-encoded. The idempotency identity of a mutation is `operationId` in the body, not a header.

| Route | Body | Result |
|---|---|---|
| `POST` (collection) | `installationId`, `localSessionId`, `machineLabel`, `projectPath`, `meta`, optional `visibility` | 201 `{ session, created: true }`. If a session with the same owner, project, installation and local id exists: 200 `{ session, created: false }`. If that one is deleted: 410 `session-deleted`. |
| `GET` (collection) | none | `{ sessions }`: the caller's own and `project`-visible ones, no tombstones, newest `syncedAt` first. |
| `GET /<id>` | none | `{ session }`. |
| `POST /<id>/append` | `operationId`, `installationId`, `expectedGeneration`, `expectedNextSeq`, `expectedPrefixDigest`, `lines`, optional `resultPrefixDigest`, `context`, `meta`, `more` | `{ receipt }`. |
| `POST /<id>/replace` | `operationId`, `installationId`, `expectedGeneration`, `lines`, `context`, `meta`, optional `resultPrefixDigest`, `more` | `{ receipt }`. Opens generation `expectedGeneration + 1`, deletes the entries and context of the old generation, stores `lines` from `seq` 0. |
| `POST /<id>/context` | `operationId`, `installationId`, `expectedGeneration`, `context` | `{ receipt }`. |
| `GET /<id>/archive?fromSeq=&limit=` | none | `{ generation, fromSeq, lines: [{ seq, line }], nextSeq, hasMore }` of the current generation. `limit` defaults to 500, at most 2000. A page also stops before it would exceed the request-size limit. |
| `GET /<id>/context` | none | `{ generation, contextVersion, digest, lines }`, or 404 `context-not-found`. |
| `POST /<id>/visibility` | `{ visibility }` | `{ session }`. |
| `DELETE /<id>` | none | `{ tombstone }`. Repeating it returns the same tombstone. |

`context` in a request is `{ contextVersion, lines, digest? }`. `contextVersion` must equal the stored `contextVersion + 1`.

`more: true` on append or replace says further lines of the same upload follow. The Hub then stores `uploadComplete: false`, otherwise `true`. A reader sees the flag on the session and in the receipt, and waits while it is false.

A receipt is `{ operationId, sessionId, generation, nextSeq, prefixDigest, contextVersion, contextDigest, acceptedLines, uploadComplete, syncedAt }`. A session keeps its 256 most recent receipts.

### Session record

A session holds `id`, `projectId`, `ownerId`, `ownerLabel`, `visibility` (`private` or `project`), `origin { installationId, localSessionId, machineLabel, projectPath }`, `title`, `provider`, `model`, `createdAt`, `updatedAt` (client times), `messageCounts`, `compactionCount`, optional `parentSessionId`, optional `restoredFrom { hubSessionId, generation, seq }`, `git { remote, branch, head, dirty }`, the counters `generation`, `nextSeq`, `prefixDigest`, `contextVersion`, `contextDigest`, `uploadComplete`, and the Hub times `createdOnHubAt` and `syncedAt`. The Hub keeps an origin key, a SHA-256 of owner, project, installation and local session id; it is never returned.

A deleted session keeps a tombstone `{ id, projectId, ownerId, deleted: true, deletedAt, deletedBy }` with `deletedBy` either `owner` or `retention`. Its entries, context and receipts are deleted in the same transaction.

### Order of checks

Append, replace and context run these checks in one serialized transaction. Nothing is written when any step refuses.

1. The session exists and the caller may see it, else 404 `not-found`.
2. The session is deleted: 410 `session-deleted` with the tombstone.
3. The caller is the owner, else 403 `not-owner`.
4. `installationId` equals the origin installation, else 403 `not-origin-installation`.
5. A receipt for `operationId` exists: return it when the request digest matches, else 409 `idempotency-conflict`. This comes before the expectation check, so a retry after the counters moved still gets its original receipt.
6. Session sync is disabled for the Hub or the project: 403 `session-sync-disabled`.
7. Limits: 413 `sync-limit-exceeded`.
8. Expectations: `expectedGeneration`; for append also `expectedNextSeq` and `expectedPrefixDigest`; for context the `contextVersion`. A mismatch is 409 `stale-expectation` with the current counters.
9. Line validation: 400 `forbidden-field` or `invalid-request`.
10. `resultPrefixDigest` and `context.digest`, when sent, equal what the Hub computed, else 400 `digest-mismatch`.
11. Write lines, context, counters, `meta` and the receipt.

### Idempotency

Create is an upsert on the origin key: a client that lost the reply asks again and converges. Append, replace and context are idempotent by `operationId`: a repeated request returns the original receipt, and the same `operationId` with a different request is 409 `idempotency-conflict`. A request with a stale expectation is refused with the Hub's counters, and the client recomputes from them.

## Digests

All digests are lowercase SHA-256 hex. Lines are JSON objects; they are digested in a canonical form that does not depend on key order and excludes the write timestamp, because the local session store restamps lines that have none.

| Value | Definition |
|---|---|
| `canonicalLine(line)` | JSON text of the line with object keys sorted recursively, arrays in order, and the top-level `ts` key left out. A nested `ts` key stays. |
| `lineDigest(line)` | SHA-256 of `canonicalLine(line)`. |
| `EMPTY_ARCHIVE_DIGEST` | SHA-256 of the text `keryx-synced-session-archive-v1`. |
| `extendPrefixDigest(previous, line)` | SHA-256 of `previous`, a newline, then `lineDigest(line)`. The prefix digest of a generation starts at `EMPTY_ARCHIVE_DIGEST`. |
| `EMPTY_CONTEXT_DIGEST` | SHA-256 of the text `keryx-synced-session-context-v1`. |
| `contextDigest(lines)` | The same fold, starting from `EMPTY_CONTEXT_DIGEST`. |

The Hub rejects a line that is not an object, or that has a top-level `reasoning` or `spillPath` key, with 400 `forbidden-field`. The client removes these fields before upload; the Hub check is a second guard, not the redaction.

## Limits

Limits are Hub configuration, read from the environment at start. A request over a limit is refused whole with 413 `sync-limit-exceeded`; the Hub never truncates.

| Limit | Environment variable | Default |
|---|---|---|
| Maximum request body | `KERYX_HUB_SESSION_SYNC_MAX_REQUEST_BYTES` | 8 MiB, at most the Hub-wide 32 MiB |
| Maximum line body | `KERYX_HUB_SESSION_SYNC_MAX_LINE_BYTES` | 1 MiB |
| Maximum archive lines per session | `KERYX_HUB_SESSION_SYNC_MAX_ARCHIVE_LINES` | 100000 |

## Settings

| Route | Behaviour |
|---|---|
| `GET /hub/v1/session-sync/settings` | `{ enabled, retentionDays, limits }`. Any authenticated principal not confined to a project list. |
| `POST /hub/v1/session-sync/settings` body `{ enabled?, retentionDays? }` | Human operator, not read-only. `retentionDays` is `null` (keep until deleted, the default) or an integer 1 to 3650. |
| `GET /hub/v1/projects/<id>/session-sync/settings` | `{ enabled, hubEnabled, projectEnabled, retentionDays, limits, canOwn }`. `enabled` is the effective value; `canOwn` says whether the caller could own a synced session. |
| `POST /hub/v1/projects/<id>/session-sync/settings` body `{ enabled }` | Human operator, not read-only. |

Disabled sync refuses create, append, replace and context with 403 `session-sync-disabled` and a message naming the Hub or the project. Reads, visibility changes and delete keep working.

## Retention

With `retentionDays` set, a session whose `syncedAt` is older than that many days is deleted with `deletedBy: "retention"`, leaving a tombstone. The sweep runs at application start and hourly. The default is to keep sessions until the owner deletes them.

## Authorization

| Action | Allowed for |
|---|---|
| Create | A per-person principal (human, issuer and subject present) with access to the project and not read-only. Anything else is 403 `personal-identity-required`. |
| List, read, download archive and context | The owner. For a `project`-visible session, any principal with access to the project, shared and agent principals included. |
| Append, replace, context | The owner, from the origin installation. |
| Visibility, delete | The owner. |

A session the caller may not see answers 404 `not-found` on every route, so its existence does not leak. A principal who may see a session but is not its owner gets 403 `not-owner` on owner actions. A principal without access to the project is refused by the existing `project-scope-denied` check before these routes. A tombstone is visible to its owner only: `GET /<id>` answers 410 `session-deleted` with the tombstone for the owner and 404 for anyone else.

Synced history is stored without application-level encryption and the Hub operator can read it.
