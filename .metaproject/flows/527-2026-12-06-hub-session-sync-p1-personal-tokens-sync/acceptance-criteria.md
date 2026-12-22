# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: A person with a per-person browser session creates, lists and revokes personal tokens; the create response is the only place the value appears; the database holds only its SHA-256 digest; a revoked token is refused with 401; a browser session opened with a shared bootstrap token, any bearer credential and an agent cannot create one (403 `individual-account-required`). (specification AC-33) [verify: exec `bun test src/hub/session-sync/personal-tokens.http.test.ts`]
- AC2: A personal token resolves to the same principal id as the person's browser sign-in with the role read live: after the person is removed from the role mapping the token is refused; a token narrowed to a project list is refused on other projects; a personal token cannot open a browser session. [verify: exec `bun test src/hub/session-sync/personal-tokens.http.test.ts`]
- AC3: Opening a database built from a frozen dump of the pre-flow schema with data leaves the schema text and every row of every pre-existing table byte-identical, adds the new tables, and a second open changes nothing. [verify: exec `bun test src/hub/session-sync/migration.test.ts`]
- AC4: Append and replace are idempotent by operation id (a repeat returns the original receipt and stores no duplicate line; the same id with another payload is 409 `idempotency-conflict`); a stale generation, next seq or prefix digest is rejected with 409 `stale-expectation` carrying the current counters and stores nothing; the prefix digest ignores the top-level `ts` of a line; replace opens the next generation and removes the old one. (specification AC-4 server half) [verify: exec `bun test src/hub/session-sync/protocol.http.test.ts`]
- AC5: Authorization matrix over every synced-session route for owner, other project member, non-member, shared-token principal, agent principal and the owner's second installation: only the owner from the origin installation appends, replaces or uploads context; only the owner changes visibility or deletes; a private session is absent from another principal's list and its read and download answer 404; after sharing it is listed and downloadable by a project member and after un-sharing it is not; a shared or agent principal cannot create a synced session. (specification AC-6, AC-12 server half, AC-13) [verify: exec `bun test src/hub/session-sync/authorization.http.test.ts`]
- AC6: Delete by the owner and the retention sweep remove the session's entry, context and receipt rows and leave a tombstone with identifier, owner and deletion time; a later append, replace, context upload or create for the same origin answers 410 `session-deleted`. (specification AC-14 server half) [verify: exec `bun test src/hub/session-sync/protocol.http.test.ts`]
- AC7: A request over the configured request-size, line-size or archive-line limit is refused with 413 `sync-limit-exceeded` naming the limit, its maximum and the actual value, and stores nothing. (specification AC-15 server half) [verify: exec `bun test src/hub/session-sync/protocol.http.test.ts`]
- AC8: With session sync disabled by the administrator for the Hub or for one project, create, append, replace and context upload answer 403 `session-sync-disabled`, while list, download, visibility change and delete still work; only a human operator changes the settings. [verify: exec `bun test src/hub/session-sync/protocol.http.test.ts`]
- AC9: `src/hub/session-sync/contract.ts` imports no module other than `node:crypto`, and its digest functions match fixed vectors. [verify: exec `bun test src/hub/session-sync/contract.test.ts`]
- AC10: The personal-tokens page of the Hub web application creates a token and shows its value once, lists tokens, revokes one after confirmation, and under a shared-token sign-in shows the explanation instead of the form. [verify: exec `bun run check:hub-web`]
- AC11: The generated web assets match the web application source and the project type-checks. [verify: exec `bun scripts/build-hub-web.ts --check && bun run typecheck`]
- AC12: `docs/requirements/hub-session-sync/protocol.md` describes routes, payloads, error codes, idempotency and limits as implemented, is linked from the package README, and every changed package file has its `Version` line bumped. [verify: judged]
