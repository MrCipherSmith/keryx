# Flow Journal

- 2026-12-06T22:01:39.333Z - flow created
- 2026-12-06T22:04:17.942Z - task-added: T5: Wire contract module, digest vectors test and protocol.md draft (AC9, AC12)
- 2026-12-06T22:04:18.272Z - task-added: T6: Personal tokens: storage, routes, bearer resolution and tests (AC1, AC2)
- 2026-12-06T22:04:18.601Z - task-added: T7: Synced-session tables, additive migration, repository and frozen-dump migration test (AC3)
- 2026-12-06T22:04:18.932Z - task-added: T8: Failing authorization-matrix tests for every synced-session route (AC5)
- 2026-12-06T22:04:19.277Z - task-added: T9: Synced-session routes, settings, limits, retention and protocol tests (AC4-AC8)
- 2026-12-06T22:04:19.607Z - task-added: T10: Hub web personal-tokens page and regenerated assets (AC10, AC11)
- 2026-12-06T22:04:19.935Z - task-added: T11: Reconcile protocol.md, README index and Version lines with the implementation (AC12)
- 2026-12-06T22:04:20.277Z - task-added: T12: Run targeted Hub tests, check:hub-web, web asset check and typecheck
- 2026-12-06T22:04:20.607Z - task-added: T13: Review the diff with review-orchestrator and fix blocker and major findings
- 2026-12-06T22:04:28.407Z - frozen: 12 criteria; checksum recorded
- 2026-12-06T22:04:28.736Z - started
- 2026-12-06T22:04:29.068Z - task-done: T1: Collect remaining context
- 2026-12-06T22:04:29.391Z - task-done: T2: Implement per plan
- 2026-12-06T22:04:29.724Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-06T22:04:30.067Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-06T22:05:14.638Z - task-attempt: T5: started (attempt 1) — 527-T5

## T5 accepted (DONE_WITH_CONCERNS)

Worker decisions plan.md did not fix, all accepted: `canonicalJson` exported for request digests; canonical form drops `undefined` values; error-code list includes the existing Hub codes `unauthorized`, `access-denied`, `project-scope-denied`; `SyncedSessionMeta` groups the client-supplied fields; `ReplaceRequest` requires `context` and `meta`. Error envelope follows plan.md and the existing `HubError` shape, not the generic api-contracts rule. Worker did not read four must_read rules in full and said so.
- 2026-12-06T22:08:28.891Z - task-done: T5: Wire contract module, digest vectors test and protocol.md draft (AC9, AC12)
- 2026-12-06T22:08:29.865Z - task-attempt: T6: started (attempt 1) — 527-T6
- 2026-12-06T22:08:47.069Z - task-attempt: T10: started (attempt 1) — 527-T10

## T6 accepted (DONE_WITH_CONCERNS)

Decisions accepted: `invalid-request` for validation; `projectIds` non-empty, at most 1000 ids of at most 200 characters, not checked against existing projects; name counted in code points; create body capped at 16 KiB; extra index `hub_personal_token_owner`; a personal token on `/mcp` is 403 `agent-required`; `POST /session` with a personal token is 401. Worker applied four stack rules from the dispatch without opening them and said so.
- 2026-12-06T22:12:10.716Z - task-done: T6: Personal tokens: storage, routes, bearer resolution and tests (AC1, AC2)
- 2026-12-06T22:12:11.749Z - task-attempt: T7: started (attempt 1) — 527-T7

## T10 accepted (DONE_WITH_CONCERNS)

Page opens from the interface-settings popover as a `tokens` tab (`?view=tokens`); revoke confirmation is inline. Concern kept open: `bun run check:hub-web` stops at the web typecheck on `src/review/board-badges.ts(62,5) TS2698`, a file this flow does not touch and that the new code does not import; lint, 418 web tests and the asset freshness check pass when run separately. Not reproduced on a clean checkout; PR CI decides. Not clicked through in a browser.
- 2026-12-06T22:15:19.266Z - task-done: T10: Hub web personal-tokens page and regenerated assets (AC10, AC11)

## T7 accepted (DONE_WITH_CONCERNS)

Frozen dump taken from base commit aedb4fb5e (extract to a scratch directory, base code reopening its own database is a fixed point). Decisions accepted: counters start at generation 0 / seq 0 / contextVersion 0; contextVersion keeps counting across replace; receipts ordered by a per-session ordinal; Hub and project sync default enabled, retention default null; `setVisibility` does not move `syncedAt`; tombstones do not block project deletion; three extra `IF NOT EXISTS` indexes. The fixture issuer host is the placeholder the existing sign-in test already uses; accepted. Not verified by the worker: HTTP behaviour, whole src/hub suite.
- 2026-12-06T22:19:53.639Z - task-done: T7: Synced-session tables, additive migration, repository and frozen-dump migration test (AC3)
- 2026-12-06T22:19:54.474Z - task-attempt: T8: started (attempt 1) — 527-T8

## T8 accepted (DONE)

337 red tests (324 matrix cells, 8 create cells, 5 share/un-share flows), failing on missing routes only. Choices pinned where plan.md was silent: default visibility `private`; a tombstone answers 410 to the owner on every route but delete (200, same tombstone) and 404 to everyone else; the 410 check precedes the installation check; agents on owner-only routes of a visible session get 403 `not-owner`; an extra `outside-agent` actor. Shared test harness `hub-harness.test-support.ts`.
- 2026-12-06T22:25:16.530Z - task-done: T8: Failing authorization-matrix tests for every synced-session route (AC5)
- 2026-12-06T22:25:17.473Z - task-attempt: T9: started (attempt 1) — 527-T9

## T9 accepted (DONE_WITH_CONCERNS, one follow-up round on the same dispatch)

Changed on follow-up: the request digest leaves out the top-level `ts` of every line, so a retry after the store restamped lines returns its receipt; a per-person reviewer may own a session; the body reader stops at the configured limit. Decisions accepted: own bounded body reader (reports `actual`); body shape is validated after authentication and before the ownership checks; a wrong `context.contextVersion` on append and replace is 409 `stale-expectation`; settings writes need a human operator (403 `operator-required`), including an operator person presenting a personal token; an unknown project is 404; reads run outside the mutation queue; an `outside-agent` gets `project-scope-denied` on session routes through one added check in server.ts; metadata bounds (title 2000, ids 200, paths 4096, 64 count keys); no HTTP hook for the retention sweep. `protocol.http.test.ts` and `authorization.test.ts` were written after the code, not red-first.
- 2026-12-06T22:37:17.674Z - task-done: T9: Synced-session routes, settings, limits, retention and protocol tests (AC4-AC8)
- 2026-12-06T22:37:17.994Z - task-attempt: T11: started (attempt 1) — 527-T11

## T11 accepted (DONE)

protocol.md rewritten from the code, Version 0.2.0. The worker reported code inconsistencies; four go to a fix task before review (T14): the contract error-code list omits codes the routes answer; the contract header names a stale protocol version; the Hub settings write lacks the project-scope refusal its read has; the archive page byte budget ignores framing. Left as documented behaviour: create does not refresh metadata of an existing session; `request-bytes` `actual` is a lower bound when no length is declared; a retention change acts at the next sweep; receipts older than 256 operations are forgotten.
- 2026-12-06T22:41:25.962Z - task-done: T11: Reconcile protocol.md, README index and Version lines with the implementation (AC12)
- 2026-12-06T22:41:26.258Z - task-added: T14: Fix contract and route inconsistencies found while documenting
- 2026-12-06T22:41:26.548Z - task-attempt: T14: started (attempt 1) — 527-T14

## T14 accepted (DONE)

Four fixes verified by the orchestrator (473 session-sync tests pass, lint and typecheck clean): the contract error-code list is complete and guarded by a scan test; the contract header no longer names a version; a project-confined principal is refused on the Hub-wide settings write; an archive page is budgeted on its serialized response. `agent-required` is not answered by these routes and left the document. protocol.md is Version 0.2.1.
- 2026-12-06T22:45:39.877Z - task-done: T14: Fix contract and route inconsistencies found while documenting
- 2026-12-06T22:47:06.860Z - task-done: T12: Run targeted Hub tests, check:hub-web, web asset check and typecheck
- 2026-12-06T23:07:55.784Z - task-added: T15: Fix review round 1 findings: server (archive read budget, scope, races, pagination, storage budget)
- 2026-12-06T23:07:56.114Z - task-added: T16: Fix review round 1 findings: tokens page (value kept on project switch, focus, retry safety)
- 2026-12-06T23:08:11.420Z - task-attempt: T15: started (attempt 1)
- 2026-12-06T23:08:11.749Z - task-attempt: T16: started (attempt 1)
- 2026-12-06T23:16:57.964Z - task-done: T16: Fix review round 1 findings: tokens page (value kept on project switch, focus, retry safety)
- 2026-12-06T23:24:44.488Z - task-done: T15: Fix review round 1 findings: server (archive read budget, scope, races, pagination, storage budget)

## 2026-12-07 — Review round 1 and fix round (T13, T15, T16)

- Round 1 (package `.metaproject/reviews/2026-12-06-review-flow-docs-hub-session-sync`, head de55f6028): 26 reviewer dispatches over 4 slices, 105 raw findings merged into 67 canonical: 0 blocker, 12 major, 46 minor, 9 info. Ingested unverified: no verifier wave and no premise wave were run. Not run: chunk passes over 54 dependents dropped by the blast-radius cap; browser checks; review-core-boundaries and review-flow-graph (no slice routed).
- A mutation pass ran: web files 48 mutants, 20 killed; server files 89 mutants, 45 killed. The server pass overlapped the start of the fix lane, so its two baselines are of an edited tree.
- T16 (commit 44e573370): tokens page keeps the one-time value across a project switch; focus is moved at each step of revoke; a lost create reply refetches and warns; Shell-level tests pin the page wiring. Left: the name limit and route path stay page constants with a comment naming the contract constants; the shared web client still sends an idempotency header the Hub ignores on token create.
- T15 (commit 837bb8fc2): archive read bounded by its byte budget; paged session list; per-owner stored-bytes budget (`owner-bytes`, default 2 GiB); a token narrowed to projects cannot create a project; project re-checked inside the mutation queue; lines prepared once before the queue; retention sweep in batches with logged failures; line nesting bounded at 64; error-code list completed; protocol.md 0.3.0. The worker confirmed the red state before the fix only for the narrowed-token and project-recheck tests.
- Verified at 837bb8fc2: `bun test src/hub` 1273 pass, 0 fail; hub-web suite 444 pass, 0 fail; `bun run typecheck` clean; eslint clean on the touched paths; `bun scripts/build-hub-web.ts --check` verified.
- Round 2 is a delta round over de55f6028..837bb8fc2, narrowed to ten dispatches on the slices that carry the fix commits. The second-look slices and the remaining roles of the tool's 43-dispatch plan were not run.
- 2026-12-06T23:37:26.143Z - task-added: T17: Fix review round 2 findings: tokens page (value kept on shell error branches, lost revoke reply)
- 2026-12-06T23:37:26.496Z - task-added: T18: Fix review round 2 findings: server (work before authorization, purge scans, sweep yielding, archive size pass)
- 2026-12-06T23:37:26.815Z - task-attempt: T17: started (attempt 1)
- 2026-12-06T23:37:51.761Z - task-attempt: T18: started (attempt 1)
- 2026-12-06T23:40:53.473Z - task-done: T17: Fix review round 2 findings: tokens page (value kept on shell error branches, lost revoke reply)
- 2026-12-06T23:50:05.114Z - task-done: T18: Fix review round 2 findings: server (work before authorization, purge scans, sweep yielding, archive size pass)

## 2026-12-07 — Review round 2, second fix round and confirmation pass (T13, T17, T18)

- Round 2 (package `.metaproject/reviews/2026-12-06-review-flow-docs-hub-session-sync-r02`, delta de55f6028..837bb8fc2): ten reviewer dispatches. 0 blocker, 6 distinct major: four were round 1 fixes that were only partial or that added cost (archive size pass still read every row; the sweep never returned to the event loop; the new project purge scanned whole tables; the per-line pass ran before the ownership and line-count checks) and two on the tokens page (the value still lost on a failed project-list refetch or a vanished project; a lost revoke reply left a revoked row with a failure alert).
- T17 (commit 1de66ded3) and T18 (commit 7e5d6d626) fixed all six, each with a test seen failing first. Left as minors: list cursor is not a seek; the retention query rescans per batch; no cap on sessions per owner (documented); the startup sweep and the one-time `bytes` backfill run before the Hub listens.
- Merged `origin/docs/hub-session-sync` (flow 526 and a docs commit) without conflicts. Verified on the merged tree: `bun test src/hub src/lib/import-policy.live.test.ts` 1305 pass, 0 fail; hub-web suite 452 pass, 0 fail; typecheck clean; eslint clean on the touched paths; web assets fresh.
- Confirmation pass over the two round 2 fix commits (three reviewers, results in `raw-confirm/`, not a managed round): every claim closed, 0 blocker, 0 major, 9 minor. One of the minors, the order of the nesting-depth check in protocol.md, is corrected. Round 2 was not ingested and no verifier or premise wave ran in either round.
- Not verified: the tokens page in a real browser; a live Hub; `bun run check:hub-web` end to end on this machine (its typecheck step stops on an untouched file, `src/review/board-badges.ts`).
- 2026-12-06T23:57:31.699Z - task-done: T13: Review the diff with review-orchestrator and fix blocker and major findings
