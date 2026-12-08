# Context

Collected deterministically by `keryx flow init` at 2026-12-08T03:09:36.432Z.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

## Related Memory

1. [1.676] keryx-gdctx-gdgraph-routing-index-cost-not-measured-before-shipping (known-mistake/accepted) - known-mistakes/keryx-gdctx-routing-index-cost-not-measured-before-shipping.md
   A mandatory context-injection rule's per-read cost multiplies by every subsequent turn and every subagent dispatch. Measure the re-billed cost across a realistic turn count and subagent fan-out before setting a rule's default scope, not just its one-time size.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:context, orchestration, keryx-cli, subagent-dispatch, entity:hard-gate rule, transcript re-sending, subagent-context-assembly, orient-runtime
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-5) and docs/requirements/keryx-context-measurement/context-loading.md author=unknown confirmedBy=Measured in context-loading.md: 41,556→42,133 tokens across 4 turns with full index re-billing
2. [1.652] Findings reach a review round through the report's keryx:findings block, and a round without one silently records none (known-mistake/accepted) - known-mistakes/review-ingest-discards-verdicts.md
   `keryx review ingest --report <md>` reads structured findings from a fenced ` ```json keryx:findings ` block inside the report. A report without that block ingests as `findings: in=0`, and every `--verifications` claim naming one of its findings is then discarded as unresolvable — because the finding it names is not in the round.
   claimType: known-mistake | confidence: high | version: 0.3.0
   scope: module:review, flow, entity:parseEmbeddedFindings, ManagedReviewInput.findings, flow-complete gate
   provenance: source=manual link=https://github.com/MrCipherSmith/keryx/pull/499 author=MrCipherSmith confirmedBy=flow 243 closed through the gate on round r06 with 3 findings, 3 refuted verdicts, 0 discarded
   caveat: Version 0.2.0 of this entry asserted the opposite — that `review ingest`
3. [1.624] A shell allowlist matched against the raw command string is not a security boundary (lesson/accepted) - lessons/allowlist-not-a-boundary.md
   A remembered glob pattern that is matched against a command string which is then handed to `/bin/sh -c` grants far more than it appears to. The pattern matches text; the shell re-interprets that text. Verified, not theorised: a live allowlist contained `bash *`, `python3 *`, `curl *`, `cd *`, `# *`, `docker *`, `sudo *`, and the exact string `rm -rf /` — each an arbitrary-execution grant that auto-approved with no prompt.
   claimType: lesson | confidence: high | version: 1.0.0
   scope: module:src/lib, src/commands, src/tui, entity:shell-permissions, command-risk, approval gate
   provenance: source=flow 115 (shell approval hardening), stress reports in `.metaproject/data/stress/` link=docs/decisions/keryx-harness/ADR-0009-destructive-command-escalation.md author=unknown confirmedBy=unknown
4. [1.596] A fix round needs its own review: three consecutive rounds each introduced a blocker (lesson/accepted) - lessons/a-fix-round-needs-its-own-review-three-consecutive-rounds-each-introduced-a-blocker.md
   On PR #215 (flow 127, project registry) three consecutive review-fix rounds each introduced a new blocker while closing the previous one. The defect was not in any single fix; it was in treating a fix as finished once it addressed the reported symptom.
   claimType: lesson | confidence: high | version: 0.5.0
   scope: module:core, entity:project-registry
   provenance: source=review rounds on PR #215 (flow 127), PR #216 (flow 128), PR #220 (flow 133) link=https://github.com/MrCipherSmith/keryx/pull/215 author=unknown confirmedBy=unknown
5. [1.593] gdctx-flag-allowlist-no-bundle-expansion (known-mistake/accepted) - known-mistakes/gdctx-flag-allowlist-no-bundle-expansion.md
   A per-flag string allowlist that doesn't expand POSIX-bundled short flags rejects the idiomatic form of a tool's own CLI habits (`-il` vs `-i -l`); expand-then-check, not check-then-reject, for any allowlisted boolean-flag set.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:ctx, ripgrep, flag-parsing, entity:buildRgCommand, RG_SAFE_FLAGS, RG_SAFE_VALUE_FLAGS
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-3) author=unknown confirmedBy=Reproduced this session via `keryx ctx rg -il "todo" src`

## Code Graph

- `.metaproject/data/gdgraph/artifacts/summary.md`
- `.metaproject/data/gdgraph/artifacts/module-map.json`

Use `keryx gdgraph affected <file>` for blast radius.

## Enabled Metaproject Modules

- gdgraph
- gdctx
- gdskills
- memory
- tasks
- health
- testing
- gdwiki
- security
- mcp

## Agent Findings

Requirements (the source of behaviour, not this file):

- `docs/requirements/hub-session-sync/specification.md` — section 6 (ownership, visibility, deletion), section 7 (Hub web row), section 9.1, criteria AC-26, AC-31, AC-32.
- `docs/requirements/hub-session-sync/protocol.md` — the routes, error codes, list pages, archive read, tombstones and the authorization table. The wire types are `src/hub/session-sync/contract.ts`.
- `docs/requirements/hub-session-sync/implementation-plan.md` — phase note P4 (reuse the existing transcript views; the service worker holds the application shell only, so private history is never cached on a device).

Hub side, read only by this flow:

- Routes under `/hub/v1/projects/<projectId>/synced-sessions`: `GET` list (`limit`, `cursor`, `nextCursor`), `GET /<id>`, `GET /<id>/archive?fromSeq=&limit=`, `POST /<id>/visibility`, `DELETE /<id>` (`src/hub/session-sync/http.ts`, decision in `authorization.ts`).
- A browser session cookie of a per-person sign-in resolves to the same principal id that owns the person's synced sessions; a cookie mutation needs the Hub origin. A bootstrap-token browser session and an agent are shared principals: they read `project` sessions and own none.
- A session the caller may not see answers 404 on every route. The owner of a deleted session gets 410 `session-deleted` with the tombstone. A non-owner action on a visible session is 403 `not-owner`.
- Test harness with per-person sign-in, cookies and personal tokens: `src/hub/session-sync/hub-harness.test-support.ts`. The existing authorization matrix: `src/hub/session-sync/authorization.http.test.ts`.
- `scripts/package-team-hub.ts` includes the whole `src/hub/session-sync` directory, so a new file there needs no allowlist line.

Stored line shape (what the archive returns): `UploadLine` in `src/session/sync/upload-serializer.ts` — `role` (`system|user|assistant|tool`), `content`, optional `ts`, `kind` (`message|compaction`), `source`, `provenance`, `injected`, `toolCalls[{id,name,arguments}]`, `toolCallId`, `isError`, `collapsed`, `packed`, `terminalContinuation`, `outputWithheld`. No `reasoning`, no `spillPath`. The Hub stores any JSON object, so the page must tolerate a line that lacks these fields.

Hub web application (`apps/hub-web`):

- Tabs and URL state: `src/app/navigation.ts` (`Tab`, `tabs`, `HubLocation`, `navigate`); view table, sidebar labels and icons: `src/app/App.tsx`.
- The closest existing feature built on these routes' sibling: `src/features/personal-tokens.tsx` with `tests/personal-tokens.case.tsx` (query keys under `scopeKey`, inline confirmation, focus handling, status region, a reply lost in transit).
- API client: `src/api/client.ts` (`getJson`, `postJson`, `deleteJson`, `ApiError`, `errorMessage`; it adds the `/hub/v1` prefix). Type-only imports from `src/hub/session-sync/contract.ts` are allowed; the module imports `node:crypto`, so no value import.
- Read-only transcript building block: `ChatTranscript` in `src/features/remote/session-transcript.tsx`; Markdown: `src/components/Markdown.tsx`; shared controls: `src/components/ui.tsx`.
- Identity: `useHub()` and `isPerPersonSignIn` in `src/app/hub-context.tsx`.
- i18n: one namespace per feature, English and Russian, registered in `src/i18n/index.ts`; `tests/localization.case.ts` compares the catalogs.
- Data access statement: `src/app/data-access.tsx` (`dataAccessStatements`), texts in `src/i18n/common.en.ts` / `common.ru.ts`, test `tests/data-access.case.tsx`, Hub-side pin `src/hub/data-access-statement.test.ts`. Its current `agents` sentence says an agent credential cannot read "these sessions"; an agent can read a `project` synced session, so the new sentences must say so and the lead must name the library.
- Touch sizing: one condition, `@media (max-width: 767px), (pointer: coarse)`; an unlayered feature stylesheet beats the layered global button rule, so a feature rule with its own control size needs its own block under that condition (note of P4a).
- Service worker: `public/sw.js` never answers `/hub/`, `/api`, `/mcp`, `/healthz` (tests `src/hub/web-pwa.test.ts`, `scripts/build-hub-web.test.ts`). The library adds no new prefix.
- Generated bundle: `src/hub/web-assets.generated.ts`, rebuilt with `bun run build:hub-web`; CI runs `bun scripts/build-hub-web.ts --check`.
- Browser test, not in CI: `KERYX_PLAYWRIGHT_CHANNEL=chrome bun --no-env-file apps/hub-web/tests/mobile-pwa.e2e.mjs --cells=en-375,en-320,ru-375,en-desktop`.
- Known at base, not ours: `bun run --cwd apps/hub-web typecheck` fails on `src/review/board-badges.ts(62,5)`.

Sibling phases: P2b (client uploader, pull request 1396) was open when this flow started and was merged into `docs/hub-session-sync` (`f6c2e822a`) while it ran; nothing here depends on it. Test data is seeded through the P1 routes.
