# Review round 1 — pull request 1397 (hub session sync, phase P4b)

Base f6c2e822a41db50a6a96a70cd52231b8ab4b6f1d, head f8ed34b3c823a92b7bb580b2c6519aa5ec4e14ba. Mode: first round, full diff, five slices.

## Verdict

Changes requested: 2 major, 34 minor, 26 info after merging duplicates (77 reviewer findings, 62 canonical). No blocker.

## Major

- R1-009 (review-frontend; also review-logic, review-security-code): a session the Hub answers 404 for on a re-read stays on screen from the query cache, with its transcript, beside the "not found or not shared with you" notice.
- R1-015 (review-highload; also review-frontend, review-logic): a confirmed visibility change is written into the session cache without cancelling a read in flight; the older read can put the previous visibility back on the page. Verifier: confirmed by site-check for the visibility leg; the delete leg is not reachable through the page.

## Stages

- Reviewers: 32 dispatches (27 planned over 11 lenses, 5 of review-pr-contract added by `keryx review next`), all DONE or DONE_WITH_CONCERNS; one review-pr-contract reply was dispatched again because its form was not readable.
- Verifier: 1 pass (R1-015), confirmed, site-check, nothing executed.
- Premise judge: 36 findings of severity minor and above; 35 upheld, 1 challenged (R1-038: folded tool output stays mounted), 0 downgraded.
- Mutation pass: 26 mutants, 14 killed, 12 survived (research-evidence/mutation-1.md).
- Tests at the head: research-evidence/verify-tests-to-run-1.txt, exit 0.

## Not run

- Operator acts (plan confirmation card, the answer to the held finding R1-038, readiness waivers, `review complete`, publishing to the pull request): no operator in this run; left to the operator.
- Regression lens coverage was capped at 40 of 151 candidate files; 35 changed files are absent from the code graph.
- No reviewer executed anything (exec budget 0); browser evidence is the orchestrator's run of four cells.

Not verified: 1

- R1-009 (major) carries no verifier pass: the verifier ran on R1-015 only. Its proof is the failing test fix task T14 writes before the fix.
- Blast-radius chunk passes: 56 files cut by the cap were not reviewed (`keryx review chunks` not run); none of them is changed by this pull request.
- review-frontend names three stack rule files (react, mobx, storybook) that do not exist in this project; its scope is recorded as incomplete for that reason and was not retried.

## Report parity

## Review parity

- **Not verified:** Run mutant_candidates M1-M6 through `keryx review mutate`: none was run here (read-only dispatch, exec_budget_s 0). M4-M6 are the three shape checks of `tombstoneOf` that results/T12.json claims as va (review-testing-practices-w1:fu1, narrowed, remains: the survivors (tombstone shape checks, 410 code check, 5xx bound, paging guard, next-page error split, focus guard, navigation clause) have no assertion until fix task T14 adds one)
- **Not verified:** Run mutant_candidates M-01 to M-12 with `keryx review mutate` (nearest suites: tests/navigation.case.tsx for M-01 to M-04, tests/session-library-transcript.case.tsx for M-05 to M-09, M-11, M-12, tests (review-testing-practices-w2:fu1, narrowed, remains: the survivors (tombstone shape checks, 410 code check, 5xx bound, paging guard, next-page error split, focus guard, navigation clause) have no assertion until fix task T14 adds one)
- **Not verified:** Run mutant_candidates M7-M14 through `keryx review mutate` against tests/session-library.case.tsx: none was run here (read-only dispatch, exec_budget_s 0). M7 is the gate behind W3-F-005; M13 is the f (review-testing-practices-w3:fu1, narrowed, remains: the survivors (tombstone shape checks, 410 code check, 5xx bound, paging guard, next-page error split, focus guard, navigation clause) have no assertion until fix task T14 adds one)

```json keryx:findings
[
 {
  "id": "R1-001",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/transcript.tsx",
  "quote": "import { ChatTranscript, type ChatTranscriptEntry } from \"../remote/session-transcript\";\nimport \"../remote/session-workspace.css\";",
  "problem": "The session-library feature imports two internal files of the remote feature instead of its public surface. The public surface of remote is apps/hub-web/src/features/remote.tsx, which exports only MachinesView, SessionsView and RunsView; ChatTranscript is not exported there. The feature also loads remote's whole stylesheet (session-workspace.css) and its own stylesheet then overrides remote's class names: session-library.css has `.session-library-transcript .session-transcript-body { max-height: none; min-height: 0; overflow: visible; }` and `.session-library-transcript .session-message-content`. The markup in transcript.tsx is written against remote's classes (`session-message`, `session-avatar`, `session-message-header`, `session-message-content`, `session-transcript`, `session-transcript-header`). This is the condition `Another module's internal files imported instead of its index exports` of .metaproject/rules/core/clean-architecture.mdc, and it sits beside the CONTRACTS.md sentence that feature-local styles `must use a feature-specific class prefix`.",
  "impact": "No defect today; the cost lands on the next editor of features/remote. A rename or a layout change of `.session-transcript-body` or `.session-message*` in session-workspace.css, made for the live session workspace, silently changes or breaks the library transcript (for example the override that removes the inner scroller stops matching and a long history gets a second scroll box on a phone), and nothing in features/remote says a second feature depends on these names. ChatTranscript is also session-specific inside: its runtime rejects a submit with `Submit through the Hub session composer`, a sentence about a composer the library does not have.",
  "suggested_fix": "Give the shared part an owner both features may import. Move ChatTranscript and ChatTranscriptEntry (lines 12-52 of features/remote/session-transcript.tsx, which need nothing from session-timeline) to a shared module such as src/components/chat-transcript.tsx, and move the transcript rules it needs (`.session-transcript*`, `.session-thread`, `.session-message*`, `.session-avatar`) from session-workspace.css to a stylesheet that module imports; give the viewport a prop or a modifier class for `the page scrolls, not the box` instead of overriding it from session-library.css. Re-exporting ChatTranscript from features/remote.tsx would remove the internal path but would pull the lazy remote chunk into the library chunk, so the shared module is the better place.",
  "evidence": "Enumerated with `keryx ctx rg \"features/remote/|\\.\\./remote/\" apps/hub-web/src`: 2 matches, both in apps/hub-web/src/features/session-library/transcript.tsx (lines 7 and 8), reported complete. Before this change no file outside features/remote imported from inside it; App.tsx imports `../features/remote` (the facade). features/remote.tsx read at head: three export lines, none of them ChatTranscript. `keryx ctx rg \"session-workspace.css|session-transcript-body|session-message-content\" apps/hub-web/src --all`: the stylesheet is imported by remote/live-shells.tsx, remote/session-workspace.tsx and, new, session-library/transcript.tsx; `.session-transcript-body` is set by remote/session-transcript.tsx line 45 and overridden at session-library.css line 139. The frontend layer rule the skill names (.metaproject/rules/stacks/react/code-style-patterns.mdc) does not exist in this project (rules/stacks holds only ts-js-node), so the rating comes from the skill's row `Cross-module coupling: minor` and the clean-architecture.mdc Review severities row; no concrete defect is named, so it is not major.",
  "confidence": "high",
  "reviewer": "review-architecture",
  "dedupe_key": "session-library-imports-remote-internals",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/session-library/transcript.tsx:7",
    "apps/hub-web/src/features/session-library/transcript.tsx:8",
    "apps/hub-web/src/features/session-library/session-library.css:139",
    "apps/hub-web/src/features/session-library/session-library.css:147"
   ],
   "enumeration_method": "keryx ctx rg \"features/remote/|\\.\\./remote/\" apps/hub-web/src (2 matches, complete) for the imports; keryx ctx rg \"session-workspace.css|session-transcript-body|session-message-content\" apps/hub-web/src --all for the class-name overrides outside features/remote"
  },
  "blocking_merge": false
 },
 {
  "id": "R1-002",
  "severity": "info",
  "file": "apps/hub-web/src/features/session-library/api.ts",
  "quote": "const collectionPath = (projectId: string) => \"/projects/\" + encodeURIComponent(projectId) + \"/synced-sessions\";",
  "problem": "The route builders of src/hub/session-sync/contract.ts (syncedSessionsPath, syncedSessionPath, syncedSessionVisibilityPath, syncedSessionArchivePath, lines 337-360) are restated by hand in the browser code, and a third time as a regular expression in the fake Hub of the web tests (apps/hub-web/tests/session-library-support.tsx line 96). The reason given in the comment and in CONTRACTS.md is correct: contract.ts line 1 is `import { createHash } from \"node:crypto\"`, so the browser bundle can take only its types. The builders themselves use only `encodeURIComponent` and `HUB_API_PREFIX`; the one user of createHash is `sha256Hex` at line 368.",
  "impact": "None today. If a route of the contract changes, the web client and its fake Hub keep agreeing with each other and the unit suite stays green; only apps/hub-web/tests/mobile-pwa.e2e.mjs, which check:hub-web does not run, meets the real Hub. A deliberate choice with a sound reason, so no change is asked for in this pull request.",
  "suggested_fix": "When the contract is next touched: move the route builders and HUB_API_PREFIX to a module with no node import (for example src/hub/session-sync/routes.ts, re-exported from contract.ts) and import them in api.ts as values, the way features/managed-work/quick-contract.ts takes QUICK_MODES from src/hub/work/quick-modes. Or add one case that compares api.ts's paths with the contract's builders.",
  "evidence": "keryx ctx rg over src/hub/session-sync/contract.ts: `createHash` at lines 1 and 368 only; `HUB_API_PREFIX = \"/hub/v1\"` at 326, `const segment = ... encodeURIComponent(value)` at 328. keryx ctx rg \"contract|synced-sessions|hub/v1\" apps/hub-web/tests/session-library-support.tsx: a type import from the contract at line 8 and the literal route regex at line 96; no test compares the mirrored paths with the contract's builders. Precedent for a value import from src into the web bundle: apps/hub-web/src/features/managed-work/quick-contract.ts line 7.",
  "confidence": "medium",
  "reviewer": "review-architecture",
  "dedupe_key": "session-library-route-builders-mirrored",
  "location_class": "in-diff",
  "publication": "finding",
  "blocking_merge": false
 },
 {
  "id": "R1-003",
  "severity": "info",
  "file": "apps/hub-web/tests/browser-support.mjs",
  "quote": "if (import.meta.main && process.argv.includes(LIBRARY_FIXTURE_FLAG)) await runLibraryFixture();",
  "problem": "The module that every browser script imports for helpers is now also a process entry point: startLibraryFixture spawns `import.meta.filename` with a flag, and the file's last line runs a whole Hub fixture (startHub from src/hub/server.ts, an identity-provider signing key, a TLS edge, seeding through the sync routes). The other fixture of the same file is a file of its own, src/lib/hub-machine/trial.test-support.ts, which startFixture spawns by path.",
  "impact": "No defect. A helper library and an executable with Hub-server imports share one file, so the two fixtures are structured differently and a reader of the helpers has to carry about 190 lines of fixture process. No rule of the project forbids it, hence info.",
  "suggested_fix": "Optional: move runLibraryFixture, longArchive and edgeCertificate to their own file (for example apps/hub-web/tests/library-fixture.mjs) that startLibraryFixture spawns by path, as startFixture does for the trial fixture; keep the LIBRARY_* constants where the scripts import them.",
  "evidence": "browser-support.mjs: `return startFixture({ command: [bun, \"--no-env-file\", \"--config=/dev/null\", import.meta.filename, LIBRARY_FIXTURE_FLAG], readyKind: LIBRARY_READY });` and `const { startHub } = await import(path.join(root, \"src/hub/server.ts\"));`; against the default of startFixture, `path.join(root, \"src/lib/hub-machine/trial.test-support.ts\")`.",
  "confidence": "medium",
  "reviewer": "review-architecture",
  "dedupe_key": "browser-support-helpers-and-fixture-entry-point",
  "location_class": "in-diff",
  "publication": "omit"
 },
 {
  "id": "R1-004",
  "severity": "info",
  "file": "apps/hub-web/tests/session-library-transcript.case.tsx",
  "quote": "await act(() => page.client.resetQueries({ queryKey: [1, \"synced-session-archive\", \"p1\", \"s-open\"] }));",
  "problem": "The test writes the feature's archive query key by hand, although the feature exports the builder: hooks.ts builds the same key with `libraryKeys.archive(scopeKey, projectId, sessionId)` imported from ./api.",
  "impact": "No defect: if the key changes, the reset matches nothing and the test fails on its next assertion. The test is tied to the internal shape of the key rather than to the exported builder. Other test files of this package write keys by hand too (session-command-outcomes.case.tsx, managed-native-message.case.tsx), so this follows the local habit; info only.",
  "suggested_fix": "Optional: `page.client.resetQueries({ queryKey: libraryKeys.archive(1, \"p1\", \"s-open\") })` with `libraryKeys` imported from ../src/features/session-library/api.",
  "evidence": "apps/hub-web/src/features/session-library/hooks.ts: `import { libraryKeys, listSessions, readArchivePage, readSession, type SessionRead } from \"./api\";` and `const queryKey = libraryKeys.archive(scopeKey, projectId, sessionId);`. Hand-written keys elsewhere found with `keryx ctx rg queryKey apps/hub-web/tests --all`. Also raised by: review-frontend-w3, review-testing-practices-w2.",
  "confidence": "medium",
  "reviewer": "review-architecture",
  "dedupe_key": "transcript-test-hand-written-archive-query-key",
  "location_class": "in-diff",
  "publication": "omit"
 },
 {
  "id": "R1-005",
  "severity": "minor",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/results/T6.json",
  "quote": "The 410 time and cause need a second GET (see decision 1).",
  "problem": "Two worker results in the committed package state a condition the head no longer has, and nothing in the files themselves says they were superseded. results/T6.json: AC4 evidence says the deleted state needs a second GET, changed_files lists api.ts with a 'tombstone read', decision 1 describes readTombstone, AC10 is 'partial' and project_context_applied cites 'AbortSignal.timeout on the extra request'. At the head api.ts has no second request and no readTombstone (T12 removed it) and localization.case.ts lists the library catalogs. results/T9.json: status DONE_WITH_CONCERNS, every cell 'steps 1-16 passed, 17 failed', AC9 'partial', 'The script exits 1', and F-001 says 'When the connection returns the list loads by itself'; at the head the reads use networkMode always (hooks.ts ATTEMPT_OFFLINE), step 17 is reported passing by results/T13.json, and the list no longer loads by itself on reconnect. flow.json marks both tasks disposition 'completed' with empty evidenceRefs, so the only link from these results to their correction is the prose of journal.md.",
  "impact": "A reader, or a later flow or review step that takes results/T6.json or results/T9.json as the state of the work, reads a second request per deleted session, a partial AC10, a failing browser step and an auto-reload on reconnect, none of which is true of the code under review. The cost is on whoever audits the package; the product code is not affected.",
  "suggested_fix": "Leave the results as written and add the supersession where a reader of the file meets it: a note in each result (or evidenceRefs / a superseded-by field on T6 and T9 in flow.json through the flow CLI) naming T12 for the tombstone read and AC10, and T13 for step 17 and the reconnect behaviour.",
  "evidence": "Read on head: results/T6.json (summary_markdown decision 1, acceptance AC4 and AC10, changed_files, project_context_applied), results/T9.json (status, acceptance AC9, metrics.cells, findings F-001), results/T12.json, results/T13.json, journal.md. Read on head: apps/hub-web/src/features/session-library/api.ts (readSession: one getJson, tombstoneOf(error) from error.detail; no readTombstone), hooks.ts (ATTEMPT_OFFLINE = { networkMode: \"always\" } in three hooks). The files do not exist on base (new package), so the comparison is record against head code, not base against head. Refute attempt: journal.md does record both corrections ('fix task T12', 'T9 closes with this: its step 17 now passes'), which is why this is minor and not higher.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "dedupe_key": "flow-532-results-stale-vs-head",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/results/T6.json (second GET, readTombstone, AC10 partial)",
    ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/results/T9.json (step 17 failed, exit 1, AC9 partial, list loads by itself on reconnect)"
   ],
   "enumeration_method": "Read all five files under results/ in slice-02 and compared each statement about code with api.ts, hooks.ts, client.ts, owner-controls.tsx and session-library.css at the head; T10, T12 and T13 hold no statement the head contradicts."
  },
  "blocking_merge": false,
  "degradation_class": "diff-vs-description",
  "evidence_kind": "base-diff"
 },
 {
  "id": "R1-006",
  "severity": "minor",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/results/T6.json",
  "quote": "\"timestamp_utc\": \"2026-12-08T04:35:00Z\"",
  "problem": "Three results carry a timestamp_utc later than the commit that contains them. The head commit f8ed34b3c ('chore(flow): flow 532 package') is dated 2026-12-08T08:11:23+04:00, that is 04:11:23Z, and flow.json updatedAt is 04:11:23.704Z. results/T6.json says 04:35:00Z, although flow.json and journal.md record T6 done at 03:34:17Z and T12, which fixes T6's concerns, started at 03:34:47Z. results/T13.json and results/T9.json both say 04:20:00Z, although both tasks are recorded done at 04:11:23Z.",
  "impact": "Ordered by these fields the package says T6 finished after T12, T13 and the head commit, the reverse of what happened; a timeline or duration built from results is wrong. Only the records are affected.",
  "suggested_fix": "Have the orchestrator stamp results from its own clock when it accepts them (or drop the worker-written field), and correct the three values to the acceptance times flow.json already holds.",
  "evidence": "Read on head: results/T6.json, results/T13.json, results/T9.json (timestamp_utc), flow.json history (task-done T6 03:34:17.321Z, T13 04:11:23.376Z, T9 04:11:23.704Z; updatedAt 04:11:23.704Z), journal.md. Ran `git log -3 --format='%H %cI %s' f8ed34b3c823`: head committed 2026-12-08T08:11:23+04:00. The files are new in this change, so there is no base side to quote. Refute attempt: a time zone reading does not explain it, the fields end in Z and the flow's own times are UTC and earlier. Also raised by: review-frontend-w1.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "dedupe_key": "flow-532-results-timestamp-after-commit",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/results/T6.json (04:35:00Z)",
    ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/results/T13.json (04:20:00Z)",
    ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/results/T9.json (04:20:00Z)"
   ],
   "enumeration_method": "Read every file under results/ in slice-02 for a timestamp field: T10.json and T12.json carry none; the three listed do, and all three are later than the head commit."
  },
  "blocking_merge": false,
  "degradation_class": "debt",
  "evidence_kind": "base-diff"
 },
 {
  "id": "R1-007",
  "severity": "info",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/flow.json",
  "quote": "\"title\": \"Lane A: Hub test of the browser path (private by default, owner-only actions, storage outlives a live share)\",",
  "problem": "T5 and T7 were dispatched with output_contract schema subagent-result (dispatch/T5.json, dispatch/T7.json) and flow.json marks both done with disposition 'completed', but the package holds no results/T5.json and no results/T7.json; results/ has T6, T9, T10, T12 and T13 only. What survives of them is the journal's summary: '9 tests, 143 expects', 'six mutations of authorization.ts and the live-shell route', mutation M7 not caught, two tests not mutation-checked, the Hub pins not mutation-checked. The pull request text rests its 'Private by default, server-side' and 'not mutation-checked' statements on these two tasks.",
  "impact": "The list of mutations T5 was required to report ('report which mutations you ran') cannot be read from the package, so the claim that each assertion of web-library.http.test.ts can fail is supported by one journal sentence. Whether the flow tooling expects a result file per dispatch I did not establish, hence info.",
  "suggested_fix": "If the two subagent results still exist, add them to results/ as the other five were; if not, say in journal.md that they were not kept and list the six mutations there.",
  "evidence": "Listed .metaproject/flows/532-2026-12-08-hss-p4b-session-library/results and dispatch at the head (results: T10, T12, T13, T6, T9; dispatch: T10, T12, T13, T5, T6, T7, T9). Read flow.json tasks T5 and T7, dispatch/T5.json and dispatch/T7.json (output_contract), journal.md sections 'T5 accepted' and 'T7 accepted'. T8 also has no result, but it is recorded as orchestrator verification with no dispatch. Also raised by: review-testing-practices-w1.",
  "confidence": "medium",
  "reviewer": "review-degradation",
  "dedupe_key": "flow-532-results-missing-t5-t7",
  "location_class": "in-diff",
  "publication": "finding",
  "blocking_merge": false,
  "degradation_class": "debt",
  "evidence_kind": "base-diff"
 },
 {
  "id": "R1-008",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/api.ts",
  "quote": "list: (scopeKey: number, projectId: string) => [scopeKey, \"synced-sessions\", projectId] as const,",
  "problem": "The library's three query keys put a feature name before the project id (`[scopeKey, \"synced-sessions\" | \"synced-session\" | \"synced-session-archive\", projectId, ...]`). The shared contract, unchanged in this PR, gives the shape for feature keys as `[scopeKey,projectId,...]` (apps/hub-web/CONTRACTS.md: \"query keys features [scopeKey,projectId,...]\"), and the PR adds a paragraph to the same file that documents the second shape instead of following the first. The one place in the application that acts on the project prefix is `useRemoteEvents`: when the event socket of a project opens or reopens it runs `client.invalidateQueries({ queryKey: [scopeKey, id] })` (apps/hub-web/src/api/remote-hooks.ts, `refresh`, called from `transport.onopen`). `RemoteUpdates` is mounted above every project view, the library included (App.tsx renders it beside `views[location.tab]`), so every project-keyed view is read again when the connection returns and the library is the one project view that is not.",
  "impact": "No wrong result for the person: a failed library read shows its error and Retry, and the PR body states that the library does not read again by itself. The cost is structural. hooks.ts attributes that behaviour to `networkMode: \"always\"` (\"With this mode the query library also does not read again by itself when the connection returns: Retry does\"), while the application's own reconnect path would have re-read the library had the keys kept the contract's shape; the next person who adds a project-wide invalidation or removal by `[scopeKey, projectId]` will miss the library data without any signal, and CONTRACTS.md now holds two shapes for the same thing.",
  "suggested_fix": "Either key the library as `[scopeKey, projectId, \"synced-sessions\", ...]` (and the session and archive keys likewise), which makes it follow the reconnect re-read with no other code, or keep the shape and say in CONTRACTS.md and in the hooks.ts comment that it is chosen so the project-prefix invalidation of `useRemoteEvents` does not reach the library.",
  "evidence": "consumer-trace, read not run. Read api.ts `libraryKeys` (three keys, all with the feature name at index 1); CONTRACTS.md line 7 on base and head (same text) and the paragraph this PR adds; remote-hooks.ts `refresh` -> `client.invalidateQueries({ queryKey: [scopeKey, id] })`, invoked in `transport.onopen`; App.tsx where `RemoteUpdates` is rendered for every tab. Enumeration of prefix users: `keryx ctx rg '(invalidateQueries|removeQueries|resetQueries|cancelQueries)\\(\\{ ?queryKey: ?\\[[^,\\]]*scopeKey, ?[^,\\]\"]+\\] ?\\}' apps/hub-web/src` gives remote-hooks.ts:73 as the only project-prefix site. Refute: the header Refresh uses a key-less `invalidateQueries()` and does reach the library; the PR body names the no-auto-re-read outcome, so this is filed as structure, not as behaviour.",
  "confidence": "high",
  "reviewer": "review-degradation",
  "dedupe_key": "session-library-query-key-shape",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/session-library/api.ts (libraryKeys.list)",
    "apps/hub-web/src/features/session-library/api.ts (libraryKeys.session)",
    "apps/hub-web/src/features/session-library/api.ts (libraryKeys.archive)"
   ],
   "enumeration_method": "read of `libraryKeys` in api.ts, the only place the feature builds a key; hooks.ts takes every key from it (search-derived: `keryx ctx rg queryKey` over the feature's files in the slice)"
  },
  "blocking_merge": false,
  "degradation_class": "debt",
  "evidence_kind": "consumer-trace"
 },
 {
  "id": "R1-009",
  "severity": "major",
  "file": "apps/hub-web/src/features/session-library/session-view.tsx",
  "quote": "const live = read.data?.state === \"live\" ? read.data.session : undefined;",
  "problem": "The open session is rendered from `read.data` whatever the last read answered. When a re-read is refused with 404 (the owner made the session private again, or deleted it, and the reader is not the owner), TanStack Query keeps the previous `data` beside the new `error`. The page then shows the notice 'This session was not found or is not shared with you' and, under it, the cached title, the facts line saying 'Shared with the project', and `LibraryTranscript`. The archive query behaves the same way: its refetch fails with 404, `firstError` is shown, and `entries` are still built from the cached pages.",
  "impact": "Trigger: a non-owner opens a project-visible session, goes back to the list, the owner makes it private (or deletes it), and the non-owner opens it again within the cache lifetime (default gcTime 5 minutes; the query is stale after 15 s, so the mount refetches), or the browser reconnects while it is open. Outcome: the page contradicts itself and keeps displaying the full transcript of a session the Hub has just refused to this reader. `scope.risk_areas` names exactly this: 'client-side mirror of server visibility rules'. AC4's 'lose nothing already shown' covers a failed load; a 404 is the Hub's definite answer, not a failure in transit.",
  "suggested_fix": "Treat a 404 of the session read as the session's state, not as an error beside stale data: in `SyncedSessionView` derive `live` only when `!isMissing(error)`, and on a 404 from `readSession` drop what the cache holds of it (`removeQueries` for `libraryKeys.session` and `libraryKeys.archive`, and filter the row out of the list pages, as `sessionDeleted` already does). Add a case to `tests/session-library-transcript.case.tsx`: session read succeeds, then answers 404 on re-read; assert no facts line and no transcript.",
  "evidence": "session-view.tsx: `const error = useStickyError(read.error, read.isSuccess);` then `const live = read.data?.state === \"live\" ? read.data.session : undefined;` and `{live ? (<> ... <LibraryTranscript projectId={projectId} sessionId={sessionId} /> </>) : null}` \u2014 `live` does not look at `error`. transcript.tsx: `{entries.length > 0 || more || replaced ? (<ChatTranscript entries={entries}>` is independent of `firstError`. The existing test 'a failed re-read keeps the rows already shown beside the error' (tests/session-library.case.tsx:149) shows the data-kept-beside-error behaviour is relied on for the list; 'a session that is missing or not shared says so and retry re-fetches' (tests/session-library-transcript.case.tsx:345) covers only a first read. Queries: `staleTime: 15000`, `retry: false` in apps/hub-web/src/app/App.tsx. Not executed. Also raised by: review-logic-w3, review-security-code-w2.",
  "confidence": "medium",
  "reviewer": "review-frontend",
  "dedupe_key": "session-library:stale-session-shown-after-404",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/session-library/session-view.tsx:43 (session record: cached session rendered beside a 404)",
    "apps/hub-web/src/features/session-library/transcript.tsx:106 (archive: cached lines rendered beside a 404)",
    "apps/hub-web/src/features/session-library/list.tsx:32 (list: rows kept beside an error; correct here, a successful re-read drops the row)"
   ],
   "enumeration_method": "`keryx ctx rg --all \"useStickyError|isMissing\\(\" apps/hub-web/src/features/session-library`: three callers of useStickyError (list.tsx, session-view.tsx, transcript.tsx), each rendering query data independently of the error; isMissing is consulted only for the notice text in session-view.tsx."
  },
  "blocking_merge": false
 },
 {
  "id": "R1-010",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/hooks.ts",
  "quote": "if (!next || !element) return;",
  "problem": "`useFocusAfterRender` keeps a focus request for as long as its target is not mounted: `wanted.current` is cleared only once the element exists. `SessionList` asks for `row:<id>` on mount with no `within` guard, so the request for a row that is not among the loaded rows stays armed for the life of the list.",
  "impact": "Trigger: a session opened by address that is not in the first 50 rows, then 'Back to the session library'; the person presses 'Show more' and the page with that row arrives. Focus jumps from the 'Show more' button to that row, away from the control the person is operating. No data is affected.",
  "suggested_fix": "Drop the request when the target is absent on the render that follows the call for a mount-time request (or give the list call a `within` area as the owner controls do), so a late row cannot take focus.",
  "evidence": "hooks.ts: `const element = next && elements.current.get(next.target); if (!next || !element) return; wanted.current = null;`. list.tsx: `useEffect(() => { if (initialFocus) focus(initialFocus === \"announcer\" ? \"announcer\" : \"row:\" + initialFocus.row); }, []);`. view.tsx `onBack`: `setListFocus({ row: openId });`. Not executed. Also raised by: review-logic-w3.",
  "confidence": "medium",
  "reviewer": "review-frontend",
  "dedupe_key": "session-library:pending-focus-request",
  "location_class": "in-diff",
  "blocking_merge": false
 },
 {
  "id": "R1-011",
  "severity": "info",
  "file": "apps/hub-web/src/features/session-library/owner-controls.tsx",
  "quote": "cache.sessionChanged(await setSessionVisibility(projectId, session.id, wanted));",
  "problem": "Frontend law 3 (an API call made from a component's handler) applies to `changeVisibility` and `remove`: the component awaits `setSessionVisibility` and `deleteSession` itself and hand-keeps `busy`, the two error states and a `mounted` ref. Reported as the law requires, as `info`: `apps/hub-web/src/features/personal-tokens.tsx` (lines 152, 173) does the same, so this is a standing choice of the package, and no defect follows from it here.",
  "impact": "None at runtime. The pending, error and after-unmount handling is written by hand where other features of the package use `useMutation`.",
  "suggested_fix": "No change asked. If the two actions are ever touched again, a `useMutation` in hooks.ts with hook-level `onSuccess`/`onError` would carry the same after-unmount cache writes.",
  "evidence": "owner-controls.tsx imports `deleteSession, isDefiniteRefusal, libraryErrorMessage, setSessionVisibility` from ./api and awaits both in handlers. Sibling: `keryx ctx rg` for `await (postJson|deleteJson)` in features/*.tsx lists personal-tokens.tsx:152 and :173.",
  "confidence": "high",
  "reviewer": "review-frontend",
  "dedupe_key": "session-library:api-call-in-component",
  "location_class": "in-diff",
  "publication": "omit",
  "blocking_merge": false
 },
 {
  "id": "R1-012",
  "severity": "info",
  "file": "apps/hub-web/src/api/client.ts",
  "quote": "public readonly detail?: Readonly<Record<string, unknown>>,",
  "problem": "Frontend law 4 (`public` on a class member) applies to the new parameter property of `ApiError`. Reported as `info`: the two existing parameter properties beside it are `public status` and `public code`, and `apps/hub-web/eslint.config.js` does not enable `explicit-member-accessibility`, so the package does not hold this rule.",
  "impact": "None.",
  "suggested_fix": "No change asked. `readonly detail?` alone would declare the same property.",
  "evidence": "client.ts constructor: `public status: number, public code: string, message: string, public readonly detail?: ...`. eslint.config.js rules: only `@typescript-eslint/no-explicit-any`.",
  "confidence": "high",
  "reviewer": "review-frontend",
  "dedupe_key": "hub-web:apierror-public-member",
  "location_class": "in-diff",
  "publication": "omit",
  "blocking_merge": false
 },
 {
  "id": "R1-013",
  "severity": "minor",
  "file": "apps/hub-web/tests/session-library.case.tsx",
  "quote": "await act(async () => gate.release(reply({ session: mine })));",
  "problem": "In the test \"the controls are absent while the session is loading\" the intercept is `hub.intercept = () => gate.promise` for every request and is never narrowed or removed, and the gate is released with one Response object. The session read consumes that Response. Once the session is live, LibraryTranscript mounts and its archive request receives the same, already-read Response (whose body is also session-shaped, not an archive page).",
  "impact": "No wrong product behaviour: the test passes because it asserts only on the controls. The cost is for the next editor: the transcript of this test ends in a failed or malformed read that nobody intended, so an assertion added later in this test about the transcript, an alert or console output fails for a reason that is not in the code under test. The sibling tests avoid it by filtering the intercept on the request (`call.url.includes(\"cursor=\")`, `call.method === \"POST\"`).",
  "suggested_fix": "Gate only the session read, as the sibling tests do: `hub.intercept = (call) => (/synced-sessions\\/s-mine$/.test(call.url) ? gate.promise : undefined)`, or set `hub.intercept = undefined` before releasing the gate.",
  "evidence": "apps/hub-web/tests/session-library-support.tsx: the fetch mock returns `(await hub.intercept?.(call)) ?? answer(call)`, so every call gets the gate's Response; `deferred()` resolves one Response. apps/hub-web/src/api/client.ts:97 reads the reply with `await response.json()`. apps/hub-web/src/features/session-library/session-view.tsx:79 mounts `<LibraryTranscript>` only when the session is live, and hooks.ts `useSessionArchive` then requests the archive. Read, not run (exec budget 0): what the second `json()` on a consumed Response produces in this runner was not observed.",
  "confidence": "medium",
  "reviewer": "review-frontend",
  "dedupe_key": "session-library.case:controls-absent-while-loading:shared-response",
  "location_class": "in-diff"
 },
 {
  "id": "R1-014",
  "severity": "info",
  "file": "apps/hub-web/tests/session-library.case.tsx",
  "quote": "test(\"opening a row puts the session id into the location, and going back returns focus to that row\", async () => {",
  "problem": "The focus return to the opened row is pinned only for the page's own \"Back to the session library\" button. Opening a row pushes a history entry, so the browser's Back also returns to the list, and on that path the row is not focused: view.tsx sets `setListFocus(null)` in `onOpen` and sets `{ row: openId }` only inside `onBack`, which the popstate path never calls. Is focus return on the browser's Back intended? The site is view.tsx, outside this slice, and no requirement I read states it either way.",
  "impact": "None claimed. A keyboard or screen-reader user who leaves an open session with the browser's Back lands with focus on the document body instead of the row; whether that is a defect depends on an intent the package does not state.",
  "suggested_fix": "If it is intended to hold for both paths: record the opened row in `onOpen` (`setListFocus({ row: sessionId })`) instead of in `onBack`, and add a case that leaves through the location rather than the button.",
  "evidence": "apps/hub-web/src/features/session-library/view.tsx:21-25 (`onBack` sets `setListFocus({ row: openId })`) and :38-42 (`onOpen` sets `setListFocus(null)`); apps/hub-web/src/app/navigation.ts:82 `window.addEventListener(\"popstate\", emit)` and :122 `pushState`; list.tsx:27-29 focuses only when `initialFocus` is set. Read, not run.",
  "confidence": "medium",
  "reviewer": "review-frontend",
  "dedupe_key": "session-library:list-focus-on-browser-back",
  "location_class": "in-diff",
  "publication": "question"
 },
 {
  "id": "R1-015",
  "severity": "major",
  "file": "apps/hub-web/src/features/session-library/hooks.ts",
  "quote": "client.setQueryData(libraryKeys.session(scopeKey, projectId, session.id), read);",
  "problem": "Concurrency A2, read-modify-write on a shared cache entry with no cancellation. `sessionChanged` and `sessionDeleted` write the confirmed result of a mutation into the session query with `setQueryData` and do not cancel a fetch of that same query that is still in flight. The feature itself starts such fetches and then releases the controls: `changeVisibility` and `remove` call `cache.reread(session.id)` in their `catch` (an `invalidateQueries` on the session key, which refetches the mounted query) and set `busy` back to null in `finally` without waiting for it; the Retry button of the session page (`read.refetch()`) and the transcript's `reload` start one too, and the owner controls stay enabled during all three. A re-read sent before the next change reaches the Hub carries the old state; when its answer arrives after the change's answer it overwrites the confirmed value. `sessionChanged` then invalidates only the list key, so the session query is not read again.",
  "impact": "Trigger: a visibility reply is lost (5xx, timeout or dropped connection, the case the page words as 'result unknown'), the control is released at once, and the owner repeats or reverses the choice while the re-read is still out; on a slow link the re-read's answer arrives after the second change's answer. Outcome: the open session shows the value from before the change, both in the pressed choice and in the facts line, while the status region announces the new one. In the direction that matters, the owner confirmed sharing and the page shows 'Only me' / 'Private' for a session every project member, shared token and agent can now read. It stays so until the page is left and opened again after the 15 s stale time, or another change is made. With delete, the same late answer puts `state: \"live\"` back over the tombstone, so the address of a deleted session shows it as live with owner controls for the stale time. The Hub's stored state is correct in every case; only what the owner is told is wrong.",
  "suggested_fix": "Cancel the in-flight read before the write, the standard pattern for a manual cache write: in `sessionChanged` and `sessionDeleted` call `await client.cancelQueries({ queryKey: libraryKeys.session(scopeKey, projectId, id) })` before `setQueryData` (the query function already passes `signal` to `getJson`, so the request is aborted). Alternatively, or in addition, invalidate the session key after the write, as `rereadList` already does for the list: `invalidateQueries` cancels a running refetch by default and the read that replaces it is sent after the Hub applied the change. Add a case to `tests/session-library.case.tsx`: lost visibility reply, re-read held open, second change confirmed, re-read released with the old value, and the page must show the confirmed value.",
  "evidence": "hooks.ts `sessionChanged`: `client.setQueryData(libraryKeys.session(scopeKey, projectId, session.id), read); editList(...); rereadList();` and `rereadList = () => void client.invalidateQueries({ queryKey: listKey, refetchType: \"all\" })` (list key only). hooks.ts `reread`: `void client.invalidateQueries({ queryKey: libraryKeys.session(scopeKey, projectId, sessionId) });`. owner-controls.tsx `changeVisibility`: `} catch (error) { cache.reread(session.id); ... } finally { if (mounted.current) setBusy(null); }`; the choice buttons are `disabled={busy !== null}` only. Installed query library, apps/hub-web/node_modules/@tanstack/query-core/src/query.ts (5.105.0): a manual write leaves the fetch running (`...(!action.manual && { fetchStatus: 'idle' ...})` at the `success` reducer), and the fetch then writes its own answer (`const data = await retryer.start()` ... `this.setData(data)`). The Hub does not order these for the client: GETs of a session are answered outside the mutation queue (src/hub/session-sync/http.ts `sessions`: `authorizeSession(identity.actor, projectId, sessionId, \"read\"); return respond({ session })`), only `setVisibility` and `remove` go through `mutation`. No test of tests/session-library.case.tsx holds a re-read open across a second change (test names read; the lost-reply cases at lines 387, 406, 477, 498 settle the re-read before acting again). Not run: exec_budget_s is 0, so the interleaving is derived from the code, not observed. Also raised by: review-frontend-w2, review-logic-w3.",
  "confidence": "medium",
  "reviewer": "review-highload",
  "dedupe_key": "session-library-setquerydata-inflight-reread",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/session-library/hooks.ts:92 (sessionChanged, session key: unguarded)",
    "apps/hub-web/src/features/session-library/hooks.ts:98 (sessionDeleted, session key: unguarded)",
    "apps/hub-web/src/features/session-library/hooks.ts:84 (editList, list key: already safe, every caller follows it with rereadList, whose invalidateQueries cancels a running list refetch)"
   ],
   "enumeration_method": "`keryx ctx rg -n --all \"setQueryData|cancelQueries|invalidateQueries|resetQueries|removeQueries\" apps/hub-web/src/features/session-library`: three setQueryData writes, no cancelQueries anywhere in the feature; each write checked for an invalidation of the same key after it."
  },
  "blocking_merge": false
 },
 {
  "id": "R1-016",
  "severity": "info",
  "file": "apps/hub-web/src/features/session-library/api.ts",
  "quote": "const result = await postJson<SetVisibilityResponse>(sessionPath(projectId, sessionId) + \"/visibility\", { visibility });",
  "problem": "Resource B6, observation only. `postJson` and `deleteJson` record an operation key per distinct request in the client's module-level `operations` map and keep it after a network failure or a 5xx, until an identical request gets an answer below 500 or the person signs out. The Hub never reads that key on these routes: `syncedSessions.handle` is dispatched in src/hub/server.ts before the `idempotency-key` check, and `setVisibility` / `remove` in src/hub/session-sync/http.ts set an absolute value or a tombstone. So each lost visibility or delete reply leaves an entry that protects nothing, and at 100 entries the client refuses every non-GET with `pending-operation-limit`.",
  "impact": "No path to the limit is shown: it takes 100 distinct lost replies in one page lifetime (a reload empties the map), and failing closed at capacity is the documented choice of apps/hub-web/CONTRACTS.md and README.md. Recorded so the next change to these routes knows the retained key is not what makes a repeated visibility change or delete safe; the routes being absolute writes is.",
  "suggested_fix": "None asked. If the table is ever tightened, these two requests can be sent without retaining the key.",
  "evidence": "apps/hub-web/src/api/client.ts: `if (operations.size >= 100) throw new ApiError(429, \"pending-operation-limit\", ...)`, `if (response.status < 500) operations.delete(op);`, and the network `catch` throws without deleting. src/hub/server.ts: `const syncedSessionsResponse = await syncedSessions.handle(request, path, identity); if (syncedSessionsResponse) return syncedSessionsResponse;` precedes `const key = request.headers.get(\"idempotency-key\");`. src/hub/session-sync/http.ts: `return respond({ session: repository.setVisibility(sessionId, visibility) } satisfies SetVisibilityResponse);`.",
  "confidence": "high",
  "reviewer": "review-highload",
  "dedupe_key": "session-library-operation-key-retained-unused",
  "location_class": "pre-existing",
  "publication": "omit",
  "blocking_merge": false
 },
 {
  "id": "R1-017",
  "severity": "info",
  "file": "apps/hub-web/src/i18n/library.ru.ts",
  "quote": "showMoreLines: \"\u041f\u043e\u043a\u0430\u0437\u0430\u0442\u044c \u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0438\u0435 \u0441\u0442\u0440\u043e\u043a\u0438\",",
  "problem": "Unverified: the worst real case of this page, the longest catalog at the narrowest supported width, was not measured. The run has the cells en-375, en-320, ru-375 and en-desktop; there is no ru-320 cell. The Russian labels of the library's buttons are longer than the English ones (\"\u041f\u043e\u043a\u0430\u0437\u0430\u0442\u044c \u0441\u043b\u0435\u0434\u0443\u044e\u0449\u0438\u0435 \u0441\u0442\u0440\u043e\u043a\u0438\" 25 characters against \"Show more lines\" 15; \"\u041f\u043e\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044c \u0443\u0434\u0430\u043b\u0435\u043d\u0438\u0435\" against \"Confirm delete\"; \"\u0417\u0430\u0433\u0440\u0443\u0437\u0438\u0442\u044c \u0438\u0441\u0442\u043e\u0440\u0438\u044e \u0437\u0430\u043d\u043e\u0432\u043e\" against \"Reload the transcript\"; \"\u041d\u0430\u0437\u0430\u0434 \u043a \u0431\u0438\u0431\u043b\u0438\u043e\u0442\u0435\u043a\u0435 \u0441\u0435\u0441\u0441\u0438\u0439\" against \"Back to the session library\"), and `.hub-button` is an inline-flex box with no wrapping rule of its own in this feature.",
  "impact": "Rule 2 and Rule 3 of layout-rendering.mdc ask for 320 px with the longest real translation. Nothing measured says the Russian page clips or scrolls sideways at 320 px, and nothing measured says it does not. Reading the stylesheet, the button rows wrap (`.session-library-choice, .session-library-actions { flex-wrap: wrap }`, `.session-library-more { flex-wrap: wrap }`) and the inner width at 320 px is 258 px (measured fold width in en-320), which the longest Russian button should fit; that is reasoning, not a measurement.",
  "suggested_fix": "Add the cell to the checked set and record it: `KERYX_PLAYWRIGHT_CHANNEL=chrome bun --no-env-file apps/hub-web/tests/mobile-pwa.e2e.mjs --cells=ru-320`. The script already accepts any `<language>-<size>` pair, so no code change is needed. If it passes, list ru-320 among the cells in apps/hub-web/README.md and the PR's \"Browser run\" line.",
  "evidence": "layout-measurements.json, cells[].cell = [\"en-375\", \"en-320\", \"ru-375\", \"en-desktop\"]. Measured where both exist: library-share-confirmation smallest control 64.48 px (en-375, en-320) against 68.69 px (ru-375); library-offline smallest control 55.88 px (en) against 89.19 px (ru-375); library-other-persons-session 196.25 px (en) against 209.95 px (ru-375). Session row at en-320: 262 x 88 px; tool call fold at en-320: 258 x 44 px. No ru row exists at 320 px.",
  "confidence": "high",
  "reviewer": "review-layout",
  "dedupe_key": "session-library:ru-320-not-measured",
  "location_class": "pr-process",
  "publication": "finding",
  "blocking_merge": false
 },
 {
  "id": "R1-018",
  "severity": "info",
  "file": "apps/hub-web/src/features/session-library/session-library.css",
  "quote": ".session-library-more > p {\n  min-width: 0;\n  flex: 1 1 14rem;\n}",
  "problem": "Unverified: several rendered states of the library have boxes of their own and were never on screen in the browser run, so their geometry at 320 px and 375 px is not measured. (a) The failed-next-page row: `.session-library-more` with a button and a `flex: 1 1 14rem` alert paragraph beside it, in the list and in the transcript. (b) The re-uploaded-session row: the `generationChanged` paragraph, the \"Reload the transcript\" button and \"Show more lines\" in one `.session-library-more`. (c) The owner-control failures: `.session-library-error` under the visibility choice and under delete, with the `uncertain` sentence appended. (d) The shared-token notice above the list, and the list's own \"Show more\" (the fixture has 5 sessions, the page size is 50). (e) The 404, 410 and upload-incomplete notices of an open session, and an open session, transcript page, visibility change or delete while offline.",
  "impact": "AC9 (no horizontal scroll and touch-size controls at 375 px and 320 px) is shown for the screens the run reaches, not for these. The PR's own \"Not verified\" list names (d) and the offline part of (e); it does not name (a), (b), (c) or the 404/410/upload-incomplete notices. By the stylesheet each of these wraps (`overflow-wrap: anywhere` on `.session-library-error`, `.session-library-more > [role=\"alert\"]` and `.session-library-confirm`; `min-width: 0` on the paragraph; `flex-wrap: wrap` on the row), so I expect no overflow; that expectation is not a measurement.",
  "suggested_fix": "Either extend steps 11-17 of apps/hub-web/tests/mobile-pwa.e2e.mjs to reach these states and call `libraryScreen(...)` on each (a refused visibility change and a refused delete through route interception; a failed archive page the same way; a seeded list of more than 50 sessions; a shared-token sign-in), or add (a), (b), (c) and the 404/410/upload-incomplete notices to the PR's \"Not verified\" list so the gap is on record.",
  "evidence": "layout-measurements.json, keys of cells[].measured.library: library-list, library-session-opened, library-transcript, library-transcript-folds-open, library-transcript-end, library-share-confirmation, library-session-shared, library-list-after-sharing, library-list-private-again, library-delete-confirmation, library-list-after-delete, library-other-persons-session, library-offline, library-online-again. None of them is a failed-next-page, re-uploaded, refused-change, shared-token, 404, 410 or upload-incomplete screen. apps/hub-web/tests/mobile-pwa.e2e.mjs calls `libraryScreen` only for those 14 names.",
  "confidence": "high",
  "reviewer": "review-layout",
  "dedupe_key": "session-library:states-not-measured",
  "location_class": "pr-process",
  "publication": "finding",
  "blocking_merge": false
 },
 {
  "id": "R1-019",
  "severity": "minor",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/plan.md",
  "quote": "10. Statement of AC-26: three sentences are appended to the data access panel",
  "problem": "plan.md (status \"fixed for freeze\") says three sentences are appended to the data access panel. The code appends four: `syncedStored`, `syncedPrivate`, `syncedProject`, `syncedHost` in `dataAccessStatements` (apps/hub-web/src/app/data-access.tsx:10). journal.md (\"Four sentences appended\"), AC7 (four facts) and the PR body (\"four sentences\") all say four.",
  "impact": "No runtime effect. A reader who checks the panel against the plan finds a count that does not match the code or the other records of the same flow.",
  "suggested_fix": "Correct decision 10 of plan.md to four sentences, or add a journal line that the plan's count was superseded.",
  "evidence": "apps/hub-web/src/app/data-access.tsx:10 `[..., \"host\", \"syncedStored\", \"syncedPrivate\", \"syncedProject\", \"syncedHost\"]`; journal.md \"## 2026-12-08 \u2014 T7 accepted\": \"Four sentences appended to the data access panel\".",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "flow532-plan-three-vs-four-sentences",
  "location_class": "in-diff"
 },
 {
  "id": "R1-020",
  "severity": "minor",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/tasks.md",
  "quote": "Task definitions live here; task **statuses** live in flow.json and are managed",
  "problem": "tasks.md says task definitions live in it, and its table \"Task definitions of this flow\" ends at T11. The journal records two more tasks, T12 (API client keeps the error body; localization test lists the library catalogs) and T13 (offline reads fail visibly), each with a dispatch and a result file in the same package. Neither has a row, so the files they changed have no owner in the table: apps/hub-web/src/api/client.ts, apps/hub-web/tests/client.case.ts and apps/hub-web/tests/localization.case.ts (T12), and the network mode in apps/hub-web/src/features/session-library/hooks.ts (T13).",
  "impact": "No runtime effect. The ownership and criteria table is incomplete for two of the nine executed tasks; whoever resumes or audits the flow from tasks.md does not see that the shared API client was changed by this flow.",
  "suggested_fix": "Add rows T12 and T13 to the table with their files and criteria (T12: AC4, AC10; T13: AC4).",
  "evidence": "journal.md: \"task-added: T12: Fix: the API client keeps the error body ...\" and \"task-added: T13: Fix: opened offline, the library shows the connection error with Retry ...\"; tasks.md table rows T5 to T11 only; scope lists dispatch/T12.json, dispatch/T13.json, results/T12.json, results/T13.json.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "dedupe_key": "flow532-tasks-md-missing-t12-t13",
  "location_class": "in-diff"
 },
 {
  "id": "R1-021",
  "severity": "info",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/context.md",
  "quote": "No `reasoning`, no `spillPath`. The Hub stores any JSON object",
  "problem": "The field list of `UploadLine` in context.md reads as complete and omits `trailStep?: number` (src/session/sync/upload-serializer.ts:97, present since commit 876a2cb31 of 2026-12-07, before the flow started).",
  "impact": "None observed: the transcript model reads named fields only and shows any line of another shape as folded JSON, so an extra field changes nothing on the page.",
  "suggested_fix": "None required. If the record is kept as reference, add `trailStep` to the list.",
  "evidence": "src/session/sync/upload-serializer.ts:85-102 (`UploadLine` type); apps/hub-web/src/features/session-library/transcript-model.ts:49-79 reads role, content, ts, outputWithheld, toolCallId, isError, toolCalls, kind.",
  "confidence": "high",
  "reviewer": "review-logic",
  "location_class": "in-diff",
  "publication": "omit"
 },
 {
  "id": "R1-022",
  "severity": "info",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/context.md",
  "quote": "Sibling phases: P2b (client uploader, pull request 1396) is not merged; nothing here depends on it.",
  "problem": "context.md says P2b is not merged, and description.md gives \"P2b is changing in an open pull request\" as the reason the `keryx hub status` sentence is out of scope. journal.md (\"## 2026-12-08 \u2014 base moved\") records that P2b was merged into the base and into this branch during the flow. The two earlier records were not updated.",
  "impact": "None on behaviour. The reason recorded for leaving the `keryx hub status` sentence of AC-26 out no longer holds as written; the PR body gives a different one (outside this phase's paths).",
  "suggested_fix": "None required; the journal carries the correction.",
  "evidence": "journal.md: \"The parent session reported that phase P2b (pull request 1396) is merged into `docs/hub-session-sync` (`f6c2e822a`).\"",
  "confidence": "high",
  "reviewer": "review-logic",
  "location_class": "in-diff",
  "publication": "omit"
 },
 {
  "id": "R1-023",
  "severity": "minor",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/dispatch/T13.json",
  "quote": "\"created_at\": \"2026-12-08T03:15:00Z\",",
  "problem": "All seven dispatch files (T5, T6, T7, T9, T10, T12, T13) carry the same provenance.created_at, 2026-12-08T03:15:00Z, and flow.json contradicts it for each of them. T5, T6 and T7 were started at 03:12:29 to 03:12:30, before the stated creation time. T12 was added at 03:34:46, T9 started at 03:38:54, and T13 was added at 04:01:38. The T13 dispatch text quotes finding F-001 of results/T9.json, which could not exist at 03:15.",
  "impact": "The creation time of a dispatch cannot be used to order it against the flow history or against the result it answers; anyone auditing the run from these records gets a wrong sequence.",
  "suggested_fix": "Write the real creation time into each dispatch, or drop the field from these records if the tool that writes them does not know it.",
  "evidence": "dispatch/T5.json, T6.json, T7.json, T9.json, T10.json, T12.json, T13.json: `\"created_at\": \"2026-12-08T03:15:00Z\"`. flow.json history: `\"at\": \"2026-12-08T03:12:29.581Z\" ... \"T5: started (attempt 1)\"`, `\"at\": \"2026-12-08T04:01:38.638Z\" ... \"task-added\" ... \"T13: ...\"`.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "flow-532-dispatch-created-at-constant",
  "location_class": "in-diff"
 },
 {
  "id": "R1-024",
  "severity": "minor",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/results/T12.json",
  "quote": "\"not_verified\": [\"bun scripts/build-hub-web.ts --check (bundle is rebuilt by the orchestrator)\"]",
  "problem": "results/T12.json and results/T10.json are not in the shape their dispatches ask for (`\"schema\": \"subagent-result\"`). src/gdskills/contracts/subagent-result.schema.json requires contract_version, run_id, dispatch_id, acceptance, artifacts, findings, questions, errors, metrics and timestamp_utc, wants changed_files as objects with path and change, and refuses other top-level keys. Both files lack those fields, list changed_files as plain strings and add keys of their own (verification, not_verified, not_checked, notes, task, project_context_applied). The T12 dispatch assigns AC4 and AC10, and its result has no acceptance entry for either.",
  "impact": "The record does not say, per criterion, whether T12 met AC4 and AC10; that is only in free text. A tool that validates or reads results by the schema rejects or skips these two files, while T6, T9 and T13 follow it.",
  "suggested_fix": "Rewrite the two results in the subagent-result shape, with an acceptance entry for AC4 and AC10 in T12, or record in the journal that they were accepted in free form.",
  "evidence": "dispatch/T12.json: `\"schema\": \"subagent-result\"`. src/gdskills/contracts/subagent-result.schema.json lines 6 to 21: `\"additionalProperties\": false, \"required\": [\"contract_version\", \"run_id\", \"dispatch_id\", \"status\", \"summary\", \"acceptance\", ...]`. results/T12.json has the keys status, summary, changed_files, verification, project_context_applied, not_verified only.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "flow-532-results-t10-t12-not-subagent-result",
  "location_class": "in-diff"
 },
 {
  "id": "R1-025",
  "severity": "info",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/flow.json",
  "quote": "\"title\": \"Review of the full diff, fix round, independent delta review\",",
  "problem": "The dependency lists of flow.json do not match the order the work needed. T11 (review) depends on T5, T6, T7 and T8 only, not on the browser run T9, the documentation T10 or the fix tasks T12 and T13. T9 depends on T6 only, while its dispatch tells the worker that the committed bundle is current, which is the output of T8. T13 has no dependency though it fixes a finding of T9.",
  "impact": "None at the head: every task except T11 is done. The record would have let the review start before the browser run and both fixes.",
  "suggested_fix": "Add T9, T10, T12 and T13 to the dependsOn of T11, and T8 to that of T9, when the tasks are added.",
  "evidence": "flow.json, T11: `\"dependsOn\": [\"T5\", \"T6\", \"T7\", \"T8\"]`; T9: `\"dependsOn\": [\"T6\"]`; T12 and T13: `\"dependsOn\": []`. dispatch/T9.json: `src/hub/web-assets.generated.ts is current; do not rebuild it`.",
  "confidence": "medium",
  "reviewer": "review-logic",
  "dedupe_key": "flow-532-dependson-gaps",
  "location_class": "in-diff"
 },
 {
  "id": "R1-026",
  "severity": "info",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/dispatch/T10.json",
  "quote": "\"Follow rules/process/git-concurrency.mdc: never git stash; never git add -A.\",",
  "problem": "All seven dispatch files point the worker at `rules/process/git-concurrency.mdc`. No file exists at that path at the head; the rule is `.metaproject/rules/process/git-concurrency.mdc`.",
  "impact": "A worker that opens the path as written finds nothing. The two prohibitions are repeated in the same sentence, so the working rule still reached the worker.",
  "suggested_fix": "Write the path with its `.metaproject/` prefix in the dispatch template.",
  "evidence": "`git show HEAD:rules/process/git-concurrency.mdc` fails; `git show HEAD:.metaproject/rules/process/git-concurrency.mdc` succeeds. Every other path the seven dispatches name in files_to_read and context_refs exists at the head.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "flow-532-dispatch-dead-rule-path",
  "location_class": "in-diff"
 },
 {
  "id": "R1-027",
  "severity": "info",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/dispatch/T10.json",
  "quote": "No tests are needed for prose; if the repository has a docs check that can run locally in under two minutes, run it and report.",
  "problem": "The T10 dispatch gives two instructions that cannot both be followed: the task says no tests are needed, and its constraints say `Tests first: write the tests, run them and record that they fail for the intended reason, then make them pass. Report the red and the green run in your result.` The T5 dispatch has the same pair: its task says the first run may already pass, its constraints demand a recorded red run.",
  "impact": "The worker has to choose which sentence to obey. Both chose the task text and said so (results/T10.json: `tests-first not applicable to prose, per dispatch`), so nothing was lost here.",
  "suggested_fix": "Leave the tests-first constraint out of dispatches whose intent is docs or a test of existing behaviour.",
  "evidence": "dispatch/T10.json and dispatch/T5.json, last entry of constraints, against their task.description.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "flow-532-dispatch-tests-first-contradiction",
  "location_class": "in-diff"
 },
 {
  "id": "R1-028",
  "severity": "minor",
  "file": "apps/hub-web/tests/browser-support.mjs",
  "quote": "  process.on(\"SIGINT\", stop);\n  process.on(\"SIGTERM\", stop);\n  await new Promise(() => {});",
  "problem": "`runLibraryFixture` installs its SIGTERM/SIGINT handlers only after the Hub is started, both people are signed in, five sessions are seeded, the certificate is made and the ready line is printed. `startFixture` ends a fixture that is not ready in time with `child.kill(\"SIGTERM\")`, and that timer is cleared the moment the ready line arrives, so the timeout's SIGTERM can only ever arrive while no handler is installed. The process then dies by the default action and `release()` never runs. The parent cannot remove the directory either: its path is known only from the ready line (`ready.root`), which never came. The comment in `startFixture` on that path says \"The fixture removes its own processes and files on SIGTERM\", which is not true of this fixture at the only time that path sends the signal.",
  "impact": "A start-up that exceeds `readyMs` (or a Ctrl-C of the script during start-up) leaves `keryx-library-fixture-*` in the temporary directory with the Hub data directory, `roles.json`, `edge-key.pem` and `edge-cert.pem`. The Hub and the edge live in the fixture process and die with it, so no process is left; only files. No input that makes start-up exceed 90 s is shown, hence minor. The cost is to whoever debugs a hung start and to the next fixture written from this one: the trial fixture has the same shape.",
  "suggested_fix": "Register the two signal handlers before the first acquisition (right after `mkdtempSync`), with `stop` calling `release()`; `release` already tolerates an undefined `hub` and `edge`. Then the timeout's SIGTERM removes the directory as the `startFixture` comment says.",
  "evidence": "apps/hub-web/tests/browser-support.mjs: `const directory = mkdtempSync(path.join(realpathSync(tmpdir()), \"keryx-library-fixture-\"));` is the first statement of the work; `process.on(\"SIGTERM\", stop);` follows `console.log(JSON.stringify({ kind: LIBRARY_READY, root: directory, ...` . In `startFixture`: `const timer = setTimeout(() => { late = true; ... child.kill(\"SIGTERM\");` and `if (value.kind === readyKind) { clearTimeout(timer); resolve(value); }`; `[\"fixture files\", () => rmSync(ready.root, { recursive: true, force: true })]` is reachable only after `ready` resolved. Sibling with the same order: src/lib/hub-machine/trial.test-support.ts:181 (`console.log(JSON.stringify({kind:'trial-ready',...}));let stopping=false;...process.on('SIGTERM',stop);`), pre-existing and not in this diff.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "library-fixture-signal-handlers-after-ready",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [
    "apps/hub-web/tests/browser-support.mjs (runLibraryFixture, in-diff)",
    "src/lib/hub-machine/trial.test-support.ts:181 (pre-existing, same order)"
   ],
   "enumeration_method": "The fixtures `startFixture` can start are its two `command` values: the default (src/lib/hub-machine/trial.test-support.ts) and `startLibraryFixture` (browser-support.mjs with --session-library-fixture). `keryx ctx rg --all \"SIGTERM|SIGINT\"` over trial.test-support.ts, and the slice text for browser-support.mjs."
  }
 },
 {
  "id": "R1-029",
  "severity": "minor",
  "file": "src/hub/session-sync/web-library.http.test.ts",
  "quote": "test(\"a deleted session is gone for the other person and is not revived by their refused delete\", async () => {",
  "problem": "The test title says the other person's delete is refused and does not revive the session, but the body never sends a delete (or any write) as the other person: after the owner's DELETE it only lists and loops over [\"get\", \"archive\", \"context\"] with otherWeb. The owner's view of the tombstone after the other person's attempt is not read either.",
  "impact": "The second half of the title is unpinned. `decideSessionAccess` answers a non-owner's action on a tombstone with 404 (src/hub/session-sync/authorization.ts, `if (!owner) return refuse(404, \"not-found\");`), and `remove` in http.ts calls `repository.tombstone(...)` after that decision; a change that let a non-owner's DELETE or visibility POST reach a tombstone would pass this test. The cost is to the next editor, who reads the title as coverage.",
  "suggested_fix": "Add the missing half: `for (const name of [\"visibility\", \"delete\"] as const) expect(code(await route(otherWeb, name, id))).toBe(\"404 not-found\")`, then assert the owner still gets `410 session-deleted` on `get`. Or shorten the title to what the body proves.",
  "evidence": "Test body in slice-05: `expect((await ownerWeb(syncedSessionPath(projectId, id), \"DELETE\")).status).toBe(200); expect(await listed(otherWeb, id)).toBe(false); for (const name of [\"get\", \"archive\", \"context\"] as const) ...` and nothing after it. Also raised by: review-testing-practices-w3.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "web-library-http-test:deleted-session:refused-delete-not-exercised",
  "location_class": "in-diff"
 },
 {
  "id": "R1-030",
  "severity": "minor",
  "file": "src/hub/session-sync/web-library.http.test.ts",
  "quote": "/** One route for one session id, as the library page calls it. `visibility` always asks for the opposite of \"private\" so a wrongly allowed call would change state. */",
  "problem": "`route(web, \"visibility\", id)` always posts `{ visibility: \"project\" }`. In two tests the session is already `project` when a non-owner calls it, so a wrongly applied call would change nothing, and the `ownerView(id)` check that follows (`toEqual({ visibility: \"project\", archiveLines: 2 })`, commented \"Neither refused call changed anything\") cannot tell an applied visibility change from a refused one.",
  "impact": "For the visibility route in these two tests only the status line (`403 not-owner`) is evidence; the state check after it is vacuous. A refusal that still wrote the value would pass. The delete half of the same check does work (a deleted session would answer 410 to `ownerView`).",
  "suggested_fix": "Let `route` take the value to ask for, and in the two tests with a shared session ask for `private`, so `ownerView` returning `project` proves the refused call wrote nothing. Correct the comment to match.",
  "evidence": "Sites: test \"once the owner shares it the other person can list and read it, and still cannot change or delete it\" (session set to `project` by the owner first) and test \"project-visible: both list and read it, and neither may change or delete it\" (`seed(\"project\")`). In the tests on a private session the helper does ask for the opposite value and the check is sound. Also raised by: review-testing-practices-w3.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "web-library-http-test:route-visibility:same-value-on-project-session",
  "location_class": "in-diff"
 },
 {
  "id": "R1-031",
  "severity": "minor",
  "file": "src/hub/session-sync/web-library.http.test.ts",
  "quote": "const shared = await machineCall(\"POST\", { projectId, checkoutId: \"checkout\", title: \"Shared shell\", busy: false });",
  "problem": "The AC6 test is titled \"a synced session outlives its live share\", but the live shell it shares (a random `shellId`, title \"Shared shell\") has no relation to the synced session seeded by `seed(\"project\")`: the session was created through the sync routes with a personal token and was never live-shared. The test shows that ending some live shell of the project leaves an unrelated stored session listed and readable.",
  "impact": "The assertions after the DELETE of the live shell would hold with or without the share, so the test cannot fail for the property in its title; it would fail only if ending a live shell removed every stored session of the project. AC-32 (\"After a live-shared session with sync on ends, its transcript is still readable in the session library\") and flow AC6 are recorded as verified by this command. The pull request and specification section 7.2 state that no link exists between a live shell and its stored copy, so this is a limit of what can be tested today, not a defect of the Hub.",
  "suggested_fix": "Name the test for what it proves (the library routes do not depend on the live list), and say in the test comment and in the AC6 record that the live shell and the stored session are two unrelated objects of one project. When a live share carries a session identifier, replace it with a test that shares the session it then reads.",
  "evidence": "`const { id } = await seed(\"project\");` then `const shellId = randomUUID();` and the machine POST quoted above; `id` and `shellId` never meet. Specification 7.2: \"The live-shell summary carries no session identifier\".",
  "confidence": "medium",
  "reviewer": "review-logic",
  "dedupe_key": "web-library-http-test:ac6:live-shell-unrelated-to-stored-session",
  "location_class": "in-diff"
 },
 {
  "id": "R1-032",
  "severity": "minor",
  "file": "src/hub/data-access-statement.test.ts",
  "quote": "withSyncedHub((hub) => pinned(\"A private synced session answers not-found to everyone but its owner, whatever the credential.\", async () => {",
  "problem": "The three new pins report a broken fact through `pinned`, whose message (`STATEMENT`) tells the editor to correct `dataAccess.statements` in `apps/hub-web/src/i18n/common.en.ts` and `common.ru.ts`. The same four facts are also stated by the `access` sentence of `apps/hub-web/src/i18n/library.en.ts` and `library.ru.ts`, shown above the library list, and specification 7.2 says both places are pinned by this file. The message does not name the library catalogs.",
  "impact": "When one of these pins fails after an intended change of the Hub, the editor is sent to two of the four texts; the sentence on the library page stays as it was and keeps saying who can read synced history in the old way. No test would catch it: `session-library.case.tsx` asserts that sentence only against its own wording.",
  "suggested_fix": "Give the synced-session pins their own message that names `access` in `library.en.ts` and `library.ru.ts` beside `dataAccess.statements`, or extend `STATEMENT` with those two files.",
  "evidence": "`apps/hub-web/src/features/session-library/list.tsx`: `<p className=\"session-library-access\">{t(\"access\")}</p>`; `session-library.case.tsx` test \"states above the list who can read synced history\" matches `stored on this Hub without application-level encryption`, `private session can be read by its owner`, `agents and shared tokens included`, `whoever runs the Hub can read all of it`. Specification 7.2: \"The page repeats above the list, and the data access panel states ... The sentences are pinned against the Hub's behaviour in `src/hub/data-access-statement.test.ts`.\" Also raised by: review-testing-practices-w3.",
  "confidence": "high",
  "reviewer": "review-logic",
  "dedupe_key": "data-access-statement-test:pinned-message:library-catalogs-not-named",
  "location_class": "in-diff"
 },
 {
  "id": "R1-033",
  "severity": "minor",
  "file": "apps/hub-web/tests/session-library.case.tsx",
  "quote": "test(\"a session the Hub returns on two pages is shown once, where it first appeared\", async () => {",
  "problem": "The test builds by hand a second page that repeats a session of the first page, and pins `listedSessions` in `hooks.ts`, whose comment gives the reason: \"The Hub orders by sync time, so a session synced while the person pages can come back on a later page\". The Hub's list is a keyset page, newest `syncedAt` first, and a later page holds only rows with `syncedAt` below the cursor (or equal with a greater id). A session synced again gets a newer `syncedAt` and moves before the cursor, so it cannot come back on a later page.",
  "impact": "The guard and its test cover a reply the Hub does not produce; the code behaves correctly either way. The cost is the wrong reason left in the comment and in the test title: the next reader takes it that the Hub can repeat a row across pages and that the list handles a real case.",
  "suggested_fix": "Keep the guard if it is wanted as protection for React keys, and say so: state in the comment and the test title that the Hub's cursor does not repeat a row and the filter only protects the list from a duplicate key. Or drop the guard and the test.",
  "evidence": "`src/hub/session-sync/storage.ts`, `selectPage`: `AND (?=0 OR json_extract(body,'$.syncedAt')<? OR (json_extract(body,'$.syncedAt')=? AND id>?))` + `ORDER BY json_extract(body,'$.syncedAt') DESC, id LIMIT ?`; `listByProject` builds `nextCursor` from the last row of the page. Not verified: whether `syncedAt` can ever move backwards for a stored session (the writers of `syncedAt` were not enumerated).",
  "confidence": "medium",
  "reviewer": "review-logic",
  "dedupe_key": "session-library:list-dedupe:reply-the-hub-cursor-cannot-produce",
  "location_class": "in-diff",
  "class_scope": {
   "sites": [],
   "enumeration_method": "Negative enumeration of the producers of a list page: the only one is `listByProject` in src/hub/session-sync/storage.ts (called from `list` in src/hub/session-sync/http.ts), read at the head. Its keyset predicate admits to a later page only rows strictly after the cursor in (syncedAt DESC, id) order, so no row of an earlier page qualifies. The web client asks later pages only through `fetchNextPage` with that cursor, and a refetch of the infinite query re-reads the pages in order with fresh cursors."
  }
 },
 {
  "id": "R1-034",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/transcript.tsx",
  "quote": "() => (current ?? []).flatMap((page) => toTranscriptEntries(page.generation, page.lines)).map((entry) => toChatEntry(entry, t, language)),",
  "problem": "The transcript keeps every loaded archive page mounted and rebuilds the whole entry list whenever `query.data` changes. Each press of \"Show more lines\" adds 200 lines and maps all lines loaded so far again into new entry objects with new `render` closures, which are handed to `ChatTranscript` as a new array; nothing windows the list (results/T6.json, decision 10: the inner scroll of the reused transcript is removed and the page scrolls).",
  "impact": "Hot path: one press of \"Show more lines\" x all lines loaded so far. For a stored session of 4,000 lines the twentieth press maps and reconciles 4,000 entries, assistant lines as Markdown, and all 4,000 stay in the document. The work per press grows with the length already read, so a long session gets slower to page the further a person reads on a phone. Not measured: no timing was run (exec budget 0), and whether Markdown parses unchanged lines again was not established, so this is rated as an inefficiency off a measured hot path, not as a bottleneck.",
  "suggested_fix": "Measure first on a seeded session of a few thousand lines (the browser test already seeds a long archive). If the later presses are slow: map each archive page to entries once (a memo keyed by the page object, so loaded pages keep their entry identities and only the new page is mapped), and consider `content-visibility: auto` on `.session-message` in the feature stylesheet so off-screen lines are not laid out.",
  "evidence": "transcript.tsx: the `useMemo` above depends on `[query.data, t, language]` and `query.data` is a new object after every fetched page; `<ChatTranscript entries={entries}>` receives the whole list. apps/hub-web/src/features/remote/session-transcript.tsx:34 builds `new Map(entries.map(...))` over all entries on each change. apps/hub-web/src/features/session-library/api.ts: `ARCHIVE_PAGE_SIZE = 200`. The archive length has no client-side bound; the Hub-side bound was not read.",
  "confidence": "medium",
  "reviewer": "review-performance",
  "dedupe_key": "session-library-transcript-rerender-all-lines",
  "location_class": "in-diff"
 },
 {
  "id": "R1-035",
  "severity": "info",
  "file": "apps/hub-web/src/features/session-library/hooks.ts",
  "quote": "const rereadList = () => void client.invalidateQueries({ queryKey: listKey, refetchType: \"all\" });",
  "problem": "The list is an infinite query, and a re-read of an infinite query fetches every page it holds, one after another. So each confirmed visibility change, each delete and each unknown result sends as many list requests as the person has loaded pages, although `editList` has already written the new state into the cached pages.",
  "impact": "Frequency: one owner action x the list pages loaded (50 sessions each). With one or two pages this is one or two requests and is not a cost; with ten pages loaded it is ten sequential requests per action. Bounded by what a person has paged through, so no change is asked for. The comment gives the reason for `refetchType: \"all\"` (the list is current when the person goes back) and that reason holds; this only records what the re-read costs.",
  "suggested_fix": "None required. If lists of several hundred sessions become usual, a `maxPages` limit on the list query or a reset to the first page after an owner action bounds it.",
  "evidence": "apps/hub-web/node_modules/@tanstack/query-core (5.105.0) src/infiniteQueryBehavior.ts:102-117: `const remainingPages = pages ?? oldPages.length` and the loop `while (currentPage < remainingPages)`. `keryx ctx rg maxPages apps/hub-web/src`: no match. hooks.ts: `sessionChanged`, `sessionDeleted` and `reread` each call `rereadList()`.",
  "confidence": "high",
  "reviewer": "review-performance",
  "dedupe_key": "session-library-list-reread-all-pages",
  "location_class": "in-diff"
 },
 {
  "id": "R1-036",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/transcript.tsx",
  "quote": "const time = entry.ts ? formatDate(entry.ts, language) : undefined;",
  "problem": "Each transcript line with a timestamp calls formatDate, and formatDate (apps/hub-web/src/i18n/format.ts:1, not changed by this PR) builds a new Intl.DateTimeFormat on every call: `new Intl.DateTimeFormat(language==='ru'?'ru-RU':'en-GB',{dateStyle:'medium',timeStyle:'short'}).format(date)`. renderEntry runs inside the `render` closure of every entry, so the formatter is built once per loaded line on every render of the transcript, not once per language.",
  "impact": "Hot path: every render of ChatTranscript's messages, times the loaded lines (200 per archive page, the Hub allows up to 100000 lines per archive, src/hub/session-sync/contract.ts:94). Constructing a locale formatter is far costlier than calling `format` on an existing one, so the per-render cost of a long transcript grows with a constant this line can remove. It multiplies the already-known re-render of every loaded line on each further page. Not measured.",
  "suggested_fix": "Build the formatter once per language and reuse it: a module-level cache in i18n/format.ts keyed by locale (two entries), so every caller benefits, or a `useMemo` formatter in LibraryTranscript passed to renderEntry.",
  "evidence": "transcript.tsx: `const time = entry.ts ? formatDate(entry.ts, language) : undefined;` inside renderEntry, called from `render: () => renderEntry(entry, t, language)`; format.ts:1 constructs `new Intl.DateTimeFormat(...)` per call. The same helper is called once per list row in facts.tsx (`formatDate(session.syncedAt, language)`), 50 rows per list page.",
  "confidence": "medium",
  "reviewer": "review-performance",
  "dedupe_key": "session-library:formatDate-per-line-intl-construct",
  "location_class": "in-diff",
  "blocking_merge": false
 },
 {
  "id": "R1-037",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/hooks.ts",
  "quote": "getNextPageParam: (last) => (last.hasMore && last.nextSeq > last.fromSeq ? last.nextSeq : undefined),",
  "problem": "The archive infinite query keeps every loaded page under the query client's defaults (`staleTime: 15000` in App.tsx, default cache retention of five minutes, no `maxPages`, no `refetchOnMount` override). An infinite query that is stale when its view mounts again is read again page by page, in sequence, for every page it holds. Leaving an open session and opening it again more than 15 seconds later therefore requests every archive page the person had loaded, not the first one. `Retry` (`query.refetch()`) after a failed read of a session with cached pages does the same.",
  "impact": "Path: reopening a session within the cache retention after reading P pages costs P sequential GETs of 200 lines each (a line may be up to 1 MiB, src/hub/session-sync/contract.ts:93) and one full re-map and re-render when they land, for content that is append-only within a generation. The cost is on the Hub and on a phone connection, and grows with how far the person had read. The size of real archives on a deployment is not known to me, so this is `minor`, not `major`. The query library's behaviour is stated from its documented contract for version 5 (package.json pins 5.105.0); I did not run it.",
  "suggested_fix": "Give the archive query its own freshness: `staleTime: Infinity` (the stored lines of one generation do not change; the generation check and `reload` already cover a re-upload) or `refetchOnMount: false`, and drop the pages when the session view is left (`gcTime: 0`, as features/remote/live-shells.tsx:145 does) so a reopened session starts from its first page.",
  "evidence": "hooks.ts useSessionArchive: `useInfiniteQuery({ ...ATTEMPT_OFFLINE, queryKey, queryFn: ..., initialPageParam: 0, getNextPageParam: ... })` with no staleTime, gcTime, maxPages or refetchOnMount; App.tsx: `queries: { retry: false, refetchOnWindowFocus: false, staleTime: 15000 }`; `keryx ctx rg \"maxPages|gcTime|refetchOnMount\" apps/hub-web/src` finds only live-shells.tsx:145. The list query (`useSyncedSessionList`) has the same shape on return from a session; its re-read cost is the finding already known from the first slice and is not counted again here.",
  "confidence": "medium",
  "reviewer": "review-performance",
  "dedupe_key": "session-library:archive-refetch-all-pages-on-remount",
  "location_class": "in-diff",
  "blocking_merge": false
 },
 {
  "id": "R1-038",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/transcript.tsx",
  "quote": "<pre>{text}</pre>",
  "problem": "Fold puts the whole text of a tool call's arguments, a tool result or an unknown line into the DOM as a `<pre>` child of a closed `<details>`. The text is mounted, and reconciled on every re-render of the line, whether or not the person ever opens the fold.",
  "impact": "Per tool line, times the loaded lines. Tool output is the bulk of a coding session's archive and one stored line may be up to 1 MiB (src/hub/session-sync/contract.ts:93, `DEFAULT_MAX_LINE_BYTES`); a page is 200 lines. Each such text is held twice (query cache and a DOM text node) and compared again on every render of the transcript, for content that is hidden by default. On a phone this is memory and render time spent on text nobody asked to see. Not measured; no real archive size is known, hence `minor`.",
  "suggested_fix": "Render the body only while the fold is open: track `open` from the `toggle` event of `<details>` and mount `<pre>{text}</pre>` when it is true.",
  "evidence": "transcript.tsx Fold: `<details className=\"session-library-fold\"><summary>{label}</summary><pre>{text}</pre></details>`, used for `entry.json` (unknown line), `entry.text` (tool result) and `call.arguments` (each tool call).",
  "confidence": "medium",
  "reviewer": "review-performance",
  "dedupe_key": "session-library:fold-mounts-hidden-text",
  "location_class": "in-diff",
  "blocking_merge": false
 },
 {
  "id": "R1-039",
  "severity": "minor",
  "file": "docs/requirements/hub-session-sync/README.md",
  "line": 5,
  "quote": "Phase P2b (outbox, sender, commands, client reactions) is implemented in a pull request into the package branch; it is not merged and not released.",
  "problem": "The PR body lists the requirements package under Documentation and edits its delivery state: README.md is bumped from 0.3.1 to 0.3.2 and gains a P4b status sentence on line 6, and implementation-plan.md is bumped to 0.2.2 and gains a P4b paragraph at line 11. The P2b sentence directly above the new one is left as it was and still says P2b is 'not merged'. The base commit of this PR, f6c2e822a, is 'Merge pull request #1396 from MrCipherSmith/feat-/hss-p2b-uploader-30adea', and the flow journal records '## 2026-12-08 \u2014 base moved ... phase P2b (pull request 1396) is merged into `docs/hub-session-sync` (`f6c2e822a`)'. The same stale claim is in implementation-plan.md lines 8-9 ('pull request into the package branch; it is not merged and not released') and 12 of the base text, and README.md line 3 still says 'implementation started, nothing merged yet'. Both files now state two phases as in-flight pull requests when one of them is already in the branch this PR targets.",
  "impact": "A reader of the delivery-state paragraph, the one place the package says what exists, is told the uploader is not in the package branch and may conclude the library has no upload side to read from. The paragraph is the one this PR chose to update, so it is the one a reader trusts as current. No runtime effect.",
  "suggested_fix": "In README.md (line 3 and line 5) and implementation-plan.md (lines 8-9), say that P2b is merged into the package branch (pull request 1396, f6c2e822a) and not released, and keep the P4b sentence as it is.",
  "evidence": "git show f6c2e822a41db50a6a96a70cd52231b8ab4b6f1d:docs/requirements/hub-session-sync/README.md shows the P2b sentence unchanged at base; git diff of the head against base for README.md and implementation-plan.md shows only the version line and the P4b sentences changed; keryx ctx rg for 'P2b|not merged' in the package prints implementation-plan.md 8:7, 9:45, 12:62 and README.md 5:7; journal.md in slice-01 carries the 'base moved' entry; git merge-base --is-ancestor f6c2e822a HEAD returns 0.",
  "confidence": "high",
  "reviewer": "review-pr-contract",
  "dedupe_key": "docs-hub-session-sync-p2b-recorded-not-merged",
  "location_class": "in-diff"
 },
 {
  "id": "R1-040",
  "severity": "minor",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/context.md",
  "line": 119,
  "quote": "Sibling phases: P2b (client uploader, pull request 1396) is not merged; nothing here depends on it.",
  "problem": "The flow's own journal records that P2b was merged into the branch and into this one before the bundle rebuild ('The parent session reported that phase P2b (pull request 1396) is merged into `docs/hub-session-sync` (`f6c2e822a`). Merged into this branch after the T6 boundary commit'). context.md still says it is not merged, and description.md gives that as the reason the `keryx hub status` sentence is out of scope: 'it lives in `src/commands`, which P2b is changing in an open pull request.' Its Outcome criteria line has the same premise: 'a feature whose upload side (P2b) is not merged yet'. The PR body states the out-of-scope reason differently ('it lives in `src/commands`, outside this phase's paths'), so the record and the body now give two reasons, and only the body's is still true.",
  "impact": "The flow package is the record a later reader uses to decide whether the `keryx hub status` sentence can now be done: description.md tells them it waits for an open P2b pull request, which no longer exists, so the item can look blocked when it is not. The 'not measured' outcome line also reads as if there is still no upload side to observe.",
  "suggested_fix": "Update context.md (the Sibling phases line) and description.md (Out of Scope and Outcome criteria) to say P2b is merged (1396, f6c2e822a) and that the status sentence is left because `src/commands` is outside this phase's paths, matching the PR body.",
  "evidence": "journal.md in slice-01 holds the 'base moved' entry; context.md line 119 and description.md lines 30, 38-39 of the diff slice carry the 'not merged' premise; the PR body 'Open' section gives the other reason; git log shows f6c2e822a as the merge of #1396.",
  "confidence": "high",
  "reviewer": "review-pr-contract",
  "dedupe_key": "flow-532-p2b-recorded-not-merged",
  "location_class": "pr-process"
 },
 {
  "id": "R1-041",
  "severity": "minor",
  "file": "docs/requirements/hub-session-sync/implementation-plan.md",
  "quote": "visibility control (AC-31, AC-32, the rest of AC-26), after P2b.",
  "problem": "The PR body says \"Covers AC-31, AC-32 and the rest of AC-26\" and the unchanged phase-split text of implementation-plan.md (line 41) gives P4b \"the rest of AC-26\". The same file, in the paragraph this PR adds (lines 15-16), says P4b does not deliver \"the `keryx hub status` sentence of AC-26\". AC-26 (specification.md:747) reads \"The product states who can read synced history, including the Hub operator.\" The PR body's own Open section repeats that the hub status sentence is \"not delivered here; it lives in `src/commands`, outside this phase's paths\". So after this PR the plan still assigns all of the rest of AC-26 to P4b, while the new paragraph and specification 7.2 say part of it is not delivered, and no document names the phase that will deliver it.",
  "impact": "A reader of the plan table (row P4 lists AC-26) or of the PR title area concludes that AC-26 is closed by P4b; the undelivered `keryx hub status` sentence has no owner phase and can be dropped when P4b is merged and P5/P6 are planned.",
  "suggested_fix": "In implementation-plan.md line 40-41 split AC-26 (\"the web part of AC-26\") and add the `keryx hub status` sentence to a named phase or to an explicit open item; word the PR body \"the web part of AC-26\".",
  "evidence": "PR body: \"Covers AC-31, AC-32 and the rest of AC-26.\" and \"The `keryx hub status` sentence of AC-26 is not delivered here\". implementation-plan.md:41 (unchanged by this diff) \"visibility control (AC-31, AC-32, the rest of AC-26), after P2b.\" against implementation-plan.md:15-16 (added) \"the `keryx hub status` sentence of AC-26 and a link from a live shell to its stored copy are not delivered\". specification.md:452 \"The `keryx hub status` sentence of section 6 and AC-26. The statement is in the Hub web application only\". Read with the Read tool at head f8ed34b3c. Also raised by: review-pr-contract-w5.",
  "confidence": "high",
  "reviewer": "review-pr-contract",
  "dedupe_key": "pr-contract:ac26-rest-vs-undelivered",
  "location_class": "in-diff"
 },
 {
  "id": "R1-042",
  "severity": "info",
  "problem": "Unverified claim: the PR body states \"Hub tests \u2014 `src/hub/session-sync`, the statement pins, the service worker and the packaging scripts: 645 tests, 0 fail, 1 skip.\" The test output supplied for this round (research-evidence/verify-tests-to-run-1.txt) ran a different set: the web suite (565 tests), then `bun test` on upload-serializer, web-library.http and data-access-statement (57 pass, 4 todo, 0 fail, 61 tests in 3 files), then two desktop files (76 pass). It contains no run of `src/hub/session-sync` as a directory, `src/hub/web-pwa.test.ts` or the packaging scripts, and it shows 4 todo where the body says 1 skip.",
  "impact": "The 645 figure and the 1 skip cannot be reproduced from what a reviewer holds; the 4 todo in the supplied run are not accounted for in the body.",
  "suggested_fix": "Run `bun test src/hub/session-sync src/hub/data-access-statement.test.ts src/hub/web-pwa.test.ts` plus the packaging scripts at the head and paste the totals, or drop the figure from the body.",
  "evidence": "Paths that would settle it: `bun test src/hub/session-sync src/hub/web-pwa.test.ts scripts/package-team-hub.test.ts` output at f8ed34b3c. Not run here (exec budget 0).",
  "confidence": "medium",
  "reviewer": "review-pr-contract",
  "dedupe_key": "pr-contract:hub-test-count-unverified",
  "location_class": "pr-process"
 },
 {
  "id": "R1-043",
  "severity": "minor",
  "file": "apps/hub-web/src/i18n/common.en.ts",
  "quote": "agents: \"An agent credential cannot read the sessions listed under \u201cSessions\u201d or the shared running shells. It can read a stored session in the session library that is visible to the project.\",",
  "problem": "Claim of the PR body: \"**Data access panel** \u2014 four sentences on who can read synced history, the short form of AC-26.\" The diff adds four sentences (syncedStored, syncedPrivate, syncedProject, syncedHost) and also rewrites two sentences that already existed, in both locales: the panel `lead` (\"This is about the sessions listed under \u201cSessions\u201d, the running shells shared with a project, and the session library of synced sessions.\") and the `agents` sentence, which changed from \"An agent credential cannot read these sessions or shared running shells.\" to the text quoted above, and in common.ru.ts from \"\u2026\u043d\u0435 \u0434\u0430\u044e\u0442 \u0447\u0438\u0442\u0430\u0442\u044c \u044d\u0442\u0438 \u0441\u0435\u0441\u0441\u0438\u0438 \u0438 \u0434\u043e\u0441\u0442\u0443\u043f\u043d\u044b\u0435 \u0437\u0430\u043f\u0443\u0449\u0435\u043d\u043d\u044b\u0435 \u043e\u0431\u043e\u043b\u043e\u0447\u043a\u0438.\" to a version that adds \"\u0421\u043e\u0445\u0440\u0430\u043d\u0451\u043d\u043d\u0443\u044e \u0441\u0435\u0441\u0441\u0438\u044e \u0438\u0437 \u0431\u0438\u0431\u043b\u0438\u043e\u0442\u0435\u043a\u0438, \u0432\u0438\u0434\u0438\u043c\u0443\u044e \u043f\u0440\u043e\u0435\u043a\u0442\u0443, \u0430\u0433\u0435\u043d\u0442 \u043f\u0440\u043e\u0447\u0438\u0442\u0430\u0442\u044c \u043c\u043e\u0436\u0435\u0442.\"",
  "impact": "The body tells a reviewer or the owner that the change adds four sentences. The `agents` sentence is a security statement about what an agent credential can read; its meaning for live sessions is re-worded and a new capability is stated inside it. A reader who checks only the four new keys misses it. The code is not wrong; the description understates the statement change.",
  "suggested_fix": "Add to the Data access panel bullet of the PR body: the panel lead and the `agents` sentence are re-worded (EN and RU) to separate live sessions from the library, and the `agents` sentence now says an agent can read a project-visible stored session.",
  "evidence": "pr-context.md, \"What changed\", Data access panel bullet; slice-03 hunks of apps/hub-web/src/i18n/common.en.ts and common.ru.ts (lines with `lead:` and `agents:` marked - and +). Counted: 4 added keys in apps/hub-web/src/app/data-access.tsx `dataAccessStatements`, 2 changed existing keys per locale. Also raised by: review-pr-contract-w4.",
  "confidence": "high",
  "reviewer": "review-pr-contract",
  "location_class": "pr-process"
 },
 {
  "id": "R1-044",
  "severity": "info",
  "file": "apps/hub-web/tests/mobile-pwa.e2e.mjs",
  "quote": "Steps 1\u201317 pass in all four cells:",
  "problem": "Unverified from this lane. The body claims the real-browser run passes steps 1-17 in four cells (en-375, en-320, ru-375, en-desktop). The package holds the Vitest and bun test output (verify-tests-to-run-1.txt) but no output or evidence file of the browser run, and this dispatch runs nothing (exec_budget_s: 0). The script and the README agree on the step list and the checks.",
  "impact": "The browser-run claim rests on the author's word; the e2e is the only proof in a real browser of the cache contents, the offline Retry and the touch sizes.",
  "suggested_fix": "Attach the `mobile-pwa-evidence.json` of the four cells, or state in the body that the run is not reproducible from the package. To settle: the evidence file written under --out for the four cells.",
  "evidence": "pr-context.md 'Browser run' bullet; research-evidence/ holds only verify-tests-to-run-1.txt.",
  "confidence": "medium",
  "reviewer": "review-pr-contract",
  "location_class": "pr-process"
 },
 {
  "id": "R1-045",
  "severity": "minor",
  "file": "src/hub/data-access-statement.test.ts",
  "quote": "checked by reading the code and are not pinned.",
  "problem": "The file header, left unchanged by the diff, says: \"What is stored, what a machine credential reads and where a shared shell is held were checked by reading the code and are not pinned.\" The diff adds to this file a test titled \"synced history is stored as plain text in the Hub database, private sessions included\" that pins what is stored (`expect(bytes).toContain(`private ${hub.marker}`)`), and two tests that pin what a shared token and an agent credential read of a synced session. The header now says the opposite of what the file does for synced history.",
  "impact": "The header is the map a maintainer reads to learn which facts of the data access statement are guarded. It tells them the storage fact is unguarded, so they may skip the tripwire or re-add a pin that exists. The PR body's Not verified line (\"The Hub-side statement pins ... were not mutation-checked\") relies on the same file being described correctly.",
  "suggested_fix": "Update the header: name the synced-session facts that are now pinned (private and project reads by person, shared token and agent; plain-text storage of synced rows) and keep \"not pinned\" only for the machine credential and the shared shell.",
  "evidence": "src/hub/data-access-statement.test.ts header comment (quoted) against the added `describe(\"facts behind the sentences about the synced session library\"` block, test \"synced history is stored as plain text in the Hub database, private sessions included\".",
  "confidence": "high",
  "reviewer": "review-pr-contract",
  "dedupe_key": "pr-contract:stale-pin-header",
  "location_class": "in-diff"
 },
 {
  "id": "R1-046",
  "severity": "info",
  "file": "docs/requirements/hub-session-sync/specification.md",
  "quote": "A refusal the Hub still returns (`not-owner`, `not-found`, `session-deleted`)",
  "problem": "Specification 7.2 lists three refusals the page shows as their own message. The tests in session-library.case.tsx cover a visibility refusal for a fourth, `project-scope-denied`, and a delete refusal for `agent-read-only` and `hub-busy`, and the catalog test lists ten codes. Whether 7.2 means a closed list or examples is not stated. Unverified: whether the Hub can answer `project-scope-denied` to a visibility change at all (a related finding on unreachable fixtures is already reported).",
  "impact": "A reader of 7.2 takes the list as the set of refusals the page distinguishes; the tests and the catalog distinguish more.",
  "suggested_fix": "Say in 7.2 that the page has a message for each refusal code of these routes and name the catalog (`errors.*` in `library.en.ts`), or list the codes the tests pin.",
  "evidence": "specification.md 7.2 \"Owner controls\" (quoted) against session-library.case.tsx visibility refusals table (`not-owner`, `not-found`, `session-deleted`, `project-scope-denied`) and the test \"every refusal these routes can answer has its own message in the library namespace\". Not verified: Hub source for which codes the visibility route can return.",
  "confidence": "low",
  "reviewer": "review-pr-contract",
  "dedupe_key": "pr-contract:refusal-list-7-2",
  "location_class": "in-diff",
  "publication": "omit"
 },
 {
  "id": "R1-047",
  "severity": "info",
  "file": ".metaproject/flows/532-2026-12-08-hss-p4b-session-library/dispatch/T10.json",
  "quote": "\"Root: /Users/Goodea/goodea/keryx/.claude/worktrees/hss-p4b-session-library-16e68e. Before the first write run",
  "problem": "The committed flow records carry absolute paths of the author's machine: the home directory with the local account name in the `Root:` constraint of all seven dispatch files, and the per-user scratch directory `/private/tmp/claude-502/s/160539317601/scratchpad/...` in dispatch/T13.json, dispatch/T9.json, results/T13.json and results/T9.json. The same dispatch files state in their own constraints that the repository is public and must hold no personal data, and agent-conduct item 4 says no personal data in commits.",
  "impact": "No attack vector: a local account name and a temporary directory name give no access to anything, so this asks for no change by itself. It is recorded because the rule the records quote and the records disagree. It is the established practice of this repository, not something this change introduces: `keryx ctx rg -l \"/Users/\" .metaproject/flows` lists 156 files of earlier flow packages with the same shape, so under shared law 4 it is a standing decision and stays `info`.",
  "suggested_fix": "None required for this pull request. If the owner wants the rule and the records to agree, it is one decision for the flow tooling (write the root as a placeholder or a path relative to the repository when a dispatch is saved), not an edit of these files.",
  "evidence": "Read of slice-02: dispatch/T10.json, T12.json, T13.json, T5.json, T6.json, T7.json, T9.json each hold the `Root: /Users/...` constraint; scratch paths in dispatch/T13.json and dispatch/T9.json descriptions and in the `artifacts` of results/T13.json and results/T9.json. Precedent enumerated with `keryx ctx rg -l \"/Users/\" .metaproject/flows`: 156 files (120 listed by the tool, among them flows 528, 515, 469, 312, 185).",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "flow-records-absolute-local-paths",
  "location_class": "pr-process",
  "publication": "omit",
  "blocking_merge": false
 },
 {
  "id": "R1-048",
  "severity": "info",
  "file": "apps/hub-web/src/features/session-library/api.ts",
  "quote": "collectionPath(projectId) + \"/\" + encodeURIComponent(sessionId);",
  "problem": "`encodeURIComponent` leaves '.' and '..' unchanged, and the session id comes straight from the `synced` address parameter (`navigation.ts`: `p.get(\"synced\") || undefined`). With `?project=P&view=library&synced=..` the path handed to `fetch` is `/hub/v1/projects/P/synced-sessions/..`, which URL parsing collapses to `/hub/v1/projects/P/`: the read goes to a route other than the one the builder names. The same holds for `project=..` in `collectionPath`.",
  "impact": "No gain shown, hence info. The requests a crafted link causes are GETs with the person's own session. The owner controls (POST visibility, DELETE) render only when the answer carries `session.ownerId === principal.id`, and I found no Hub route under the collapsed paths that answers in that shape; what the Hub answers at `/hub/v1/projects/P/` was not checked. It would become a real finding if some GET under `/hub/v1/projects/<id>/` returned an object with a `session` owned by the caller, because Delete would then be sent to the collapsed path.",
  "suggested_fix": "Reject an id that is '.' or '..' (or does not match the Hub's id shape) in `navigation.ts` `read()` before it becomes `syncedSessionId`, or in `sessionPath`. Not required for this change.",
  "evidence": "api.ts `collectionPath`/`sessionPath`; navigation.ts `read()`; apps/hub-web/src/api/client.ts `request` only refuses a path that does not start with '/' or starts with '//'. Pre-existing sibling of the same shape: apps/hub-web/src/api/remote.ts:12 `remoteProject=(projectId:string)=>'/projects/'+encodeURIComponent(projectId)`; src/hub/session-sync/contract.ts `segment` does the same on the Hub side. Enumerated with `keryx ctx rg \"encodeURIComponent\\((sessionId|projectId|id)\\)\" apps/hub-web/src/api apps/hub-web/src/features/remote` (2 hits) plus the two builders of this diff; other features were not enumerated.",
  "confidence": "medium",
  "reviewer": "review-security-code",
  "dedupe_key": "session-library-dot-segment-id-in-path",
  "location_class": "in-diff",
  "publication": "finding",
  "blocking_merge": false
 },
 {
  "id": "R1-049",
  "severity": "minor",
  "file": "apps/hub-web/tests/session-library.case.tsx",
  "quote": "    page.view.unmount();\n    await act(async () => gate.release(reply({ sessions: [mine] })));\n    expect(document.body.textContent).not.toContain(\"Refactor the parser\");\n    expect(errors).not.toHaveBeenCalled();",
  "problem": "The test `a reply that lands after the page was left writes nothing to the screen and raises no error` asserts only absent state: the title is not in the document and console.error was not called. Nothing in it proves the list request was sent before the page was left, so it passes when the library never reads at all.",
  "impact": "The cell `loading x unmount` of the plan's matrix is counted as covered by a test that cannot go red when the read is removed or never starts. The next edit to the list hook is unprotected for this case.",
  "suggested_fix": "Add one positive artifact before the unmount: `await waitFor(() => expect(hub.count(\"GET\", /synced-sessions\\?/)).toBe(1));`, and after the release assert that no further request followed. The sibling test `a reply or an error of the old project does not follow into the new one` in the same file would gain the same from an assertion that the `/projects/p1/` request was made.",
  "evidence": "An observed run, recorded by the worker in .metaproject/flows/532-2026-12-08-hss-p4b-session-library/results/T6.json (summary_markdown, RED 2, with `view.tsx` returning null): the test is among the 11 that passed, \"which is a negative guard and cannot fail against an empty page\". The test body at the head has no assertion on `hub.calls`. Lens table: a test that asserts only falsy state, with no positive artifact that the path ran, is `minor`.",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "dedupe_key": "session-library.case:reply-after-unmount:falsy-only",
  "location_class": "in-diff"
 },
 {
  "id": "R1-050",
  "severity": "info",
  "file": "apps/hub-web/tests/session-library-transcript.case.tsx",
  "quote": "  test(\"a deleted session whose tombstone cannot be read still says it was deleted\", async () => {",
  "problem": "After T12 removed the second request, this test sends the same reply as the `no tombstone` case of the loop just above it (`failure(\"session-deleted\", 410)` against `failure(\"session-deleted\", 410, {})`, and `extra` defaults to `{}`) and asserts a subset of what that case asserts. Its name still describes the removed situation, a tombstone read that fails.",
  "impact": "None on signal: the behaviour is pinned by the loop case. One redundant test whose name points at a request that no longer exists.",
  "suggested_fix": "Delete it, or keep one of the two.",
  "evidence": "tests/session-library-transcript.case.tsx: the loop `[\"no tombstone\", {}]` with `expect(hub.count(\"GET\", /s-dead$/)).toBe(1)`, then this test; tests/session-library-support.tsx `failure(code, status, extra = {})`; results/T12.json: \"the second request is removed\".",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "dedupe_key": "session-library-transcript.case:tombstone-cannot-be-read:duplicate",
  "location_class": "in-diff"
 },
 {
  "id": "R1-051",
  "severity": "minor",
  "file": "apps/hub-web/tests/mobile-pwa.e2e.mjs",
  "quote": "expect(\"back online, Retry was pressed and the list was asked for again\", !!pressedAt && listRequests.length > 0, cell.measured.library.backOnline);",
  "problem": "Step 17 is titled `Retry loads the list once online`, and the script computes the number that would show it (`requestsAfterRetry: pressedAt ? listRequests.filter((at) => at >= pressedAt - 50).length : 0`) but only stores it in the evidence. The assertion is `listRequests.length > 0`: any list request after the connection returned satisfies it, including one the page made by itself before Retry was pressed. The comment two lines above says this can happen (`The page may read the list again by itself once it is back online, which takes Retry away before it is pressed`), which is the opposite of what hooks.ts states for `networkMode: \"always\"` (`the query library also does not read again by itself when the connection returns: Retry does`) and of the decision in the pull request description.",
  "impact": "The code behaves correctly today and the unit case pins it (tests/session-library.case.tsx, `opened offline, the list shows the connection error with Retry\u2026`, which counts list reads 1, 2, 3). The cost is to the browser evidence: if a later change makes the list re-read on reconnect, step 17 still passes whenever the click lands before the button unmounts, and the pull request line `Retry loads it once online` is then reported from a run that did not show it. The stale comment also tells the next reader that a self-read is expected.",
  "suggested_fix": "Assert what the step names: `!!pressedAt && cell.measured.library.backOnline.requestsAfterRetry > 0`, and add a second `expect` that no list request precedes the press (`listRequests.every((at) => at >= pressedAt - 50)`), so a self-read on reconnect fails the step. Replace the comment with the decision (the library does not read again by itself; Retry does).",
  "evidence": "apps/hub-web/tests/mobile-pwa.e2e.mjs step 17 at the head: the `view.on(\"request\", \u2026)` listener is attached after the offline part, so `listRequests` holds every list request made once the listener exists, whoever started it. `requestsAfterRetry` appears once in apps/hub-web (`keryx ctx rg \"requestsAfterRetry|read again by itself\" apps/hub-web docs/requirements/hub-session-sync`: one match in the script, in the assignment, and one in hooks.ts line 18). Read, not run: no browser run was allowed in this dispatch. Also raised by: review-logic-w4.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "dedupe_key": "e2e-step17-retry-request-not-asserted",
  "location_class": "in-diff",
  "blocking_merge": false
 },
 {
  "id": "R1-052",
  "severity": "info",
  "file": "apps/hub-web/tests/session-library-transcript.case.tsx",
  "quote": "[\"a tombstone of the wrong shape\", { tombstone: { id: \"s-dead\", deleted: false, deletedAt: 5 } }],",
  "problem": "The one `wrong shape` fixture breaks every check of `tombstoneOf` at once (apps/hub-web/src/features/session-library/api.ts lines 58-60): `projectId` and `ownerId` are missing, `deleted` is false, `deletedAt` is a number and `deletedBy` is absent. No fixture breaks exactly one of them, so no single check is separated from the ones beside it. Not run: this is read from the fixture and the function, and the five matching mutants are in mutant_candidates (M-05 to M-08).",
  "impact": "None on behaviour. If the mutants survive, a later edit that drops one check (for example accepts any `deletedBy`) goes unnoticed, and the page would print a tombstone of a shape the contract does not have.",
  "suggested_fix": "Start from a valid tombstone and make the loop one case per broken field: `deleted: false`, `deletedAt: 5`, `deletedBy: \"admin\"`, no `ownerId`, no `projectId`, each expecting the plain `This session was deleted from the Hub.` sentence.",
  "evidence": "api.ts lines 54-62 read at the head; the fixture line quoted. The two positive cases (`owner`, `retention`) carry a complete tombstone, so they do not separate the checks either. What would settle it: `keryx review mutate` on M-05 to M-08 against tests/session-library-transcript.case.tsx.",
  "confidence": "medium",
  "reviewer": "review-testing-practices",
  "dedupe_key": "tombstone-shape-fixture-breaks-all-checks",
  "location_class": "in-diff",
  "blocking_merge": false
 },
 {
  "id": "R1-053",
  "severity": "info",
  "file": "apps/hub-web/tests/data-access.case.tsx",
  "quote": "expect(ru.statements.syncedProject).toMatch(/\u0430\u0433\u0435\u043d\u0442/);",
  "problem": "The content checks of the four synced-history sentences are uneven between the languages. English pins the shared access token and the agent in `syncedProject` and the Hub host in `syncedHost`; Russian pins only the agent in `syncedProject` and has no check of `syncedHost` at all.",
  "impact": "None today. A later edit of the Russian text that drops the shared-token reader or the host sentence's meaning still passes, while AC7 asks the application to state both; the key-parity test only proves the key exists and is not empty.",
  "suggested_fix": "Add the two missing Russian checks beside the existing ones: the shared-token wording in `ru.statements.syncedProject` and the host wording in `ru.statements.syncedHost`.",
  "evidence": "The test `the synced history sentences say what is stored, who reads private and project sessions, and the host` in the slice: five English content assertions on the synced sentences, three Russian ones. The Russian catalog text itself was not read; the claim is about the assertions only.",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "dedupe_key": "data-access-ru-statement-checks-uneven",
  "location_class": "in-diff",
  "blocking_merge": false
 },
 {
  "id": "R1-054",
  "severity": "minor",
  "file": "apps/hub-web/tests/session-library.case.tsx",
  "quote": "      hub.intercept = (call) => (call.method === \"POST\" ? failure(code, status) : undefined);",
  "problem": "The loop `a visibility change refused with ${code} keeps the old value and shows its own message beside the control` refuses only the POST. The re-read that the page starts after every failed change (`cache.reread(session.id)` in owner-controls.tsx) is answered by the fake Hub with the live session. For three of the four codes the Hub cannot answer like that: `session-deleted`, `not-found` and `project-scope-denied` are decided before the action is looked at, so the read of the same session is refused with the same code. The test then asserts a page state that follows a re-read the Hub never gives: `Project` still pressed, `Only me` enabled, focus back on it.",
  "impact": "For `session-deleted` the real sequence is: POST 410, re-read 410, `readSession` returns the deleted state, `SyncedSessionView` takes `OwnerControls` off the page, and the alert the test looks for leaves with it. That sequence has no test for a visibility change, and the case reads as coverage of it. For `not-found` and `project-scope-denied` the load error that appears beside the kept controls is not pinned.",
  "suggested_fix": "Make the fake Hub's state say what the code says, and drop the intercept for these cases: before the click, move the session to `hub.tombstones` (`session-deleted`) or remove it from `hub.sessions` (`not-found`); `fakeHub` already answers 410 and 404 for both the POST and the read. Then assert what the page shows after the re-read (the deleted notice and no controls; the `missing` notice with Retry). Keep the intercept form for `not-owner` only.",
  "evidence": "Producer: src/hub/session-sync/authorization.ts, `decideSessionAccess`: `if (!hasProjectAccess(principal, projectId)) return refuse(403, \"project-scope-denied\");`, `if (target.kind === \"none\") return refuse(404, \"not-found\");`, `return action === \"delete\" ? ALLOW : refuse(410, \"session-deleted\");` (the owner of a tombstone gets 410 for `read` and for `visibility` alike). Consumer: apps/hub-web/src/features/session-library/session-view.tsx renders `OwnerControls` only under `live`, and `live` is undefined once `read.data.state` is `deleted`. Read at head f8ed34b3c. Lens table: a fixture that pins a value the producer cannot emit is `minor`.",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "dedupe_key": "session-library.case:visibility-refusal:reread-answers-live",
  "location_class": "in-diff"
 },
 {
  "id": "R1-055",
  "severity": "minor",
  "file": "src/hub/data-access-statement.test.ts",
  "quote": "  test(\"a private synced session is read by its owner only: another person, a shared token and an agent get 404\", () =>",
  "problem": "The pin for the sentence \"a private synced session can be read only by its owner\" makes fifteen reads and every one expects 404 and the absence of the marker. The owner is not among `READERS` and never reads the private session, so the half \"is read by its owner\" is not pinned in this file, and the test has no positive read of that session at all.",
  "impact": "A Hub that answered 404 for a private session to everyone, the owner included, keeps this pin green while the sentence in both catalogs is false. Specification section 7.2 and AC7 name this file as the place where each sentence is pinned. The owner's read is covered for the cookie path in web-library.http.test.ts, so the behaviour is not untested; this tripwire is.",
  "suggested_fix": "Expose the owner's headers from `withSyncedHub` and add, in the same test, the three reads by the owner: status 200, and for `archive` and `context` the text contains `hub.marker`.",
  "evidence": "`const READERS: readonly Reader[] = [\"another person\", \"shared operator token\", \"shared reviewer token\", \"bootstrap agent\", \"named agent\"];`; the body asserts `expect([reader, route, response.status]).toEqual([reader, route, 404]);` and `expect(text).not.toContain(hub.marker);` only. `ownerHeaders` is used for seeding and is not passed to `run`. Lens table: a test that asserts only falsy state, with no positive artifact, is `minor`.",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "dedupe_key": "data-access-statement:private-owner-only:owner-never-reads",
  "location_class": "in-diff"
 },
 {
  "id": "R1-056",
  "severity": "minor",
  "file": "apps/hub-web/tests/session-library.case.tsx",
  "quote": "    [\"hub-busy\", 503, /The Hub is busy\\. Try again in a moment\\. \\(hub-busy\\)/],",
  "problem": "The pull request states the rule \"a `5xx` or a network failure is shown as result unknown; a `4xx` is a refusal\". The code is `isDefiniteRefusal` in api.ts (`error.status >= 400 && error.status < 500`). Every assertion that the unknown-result sentence appears uses a thrown `TypeError` (lost in transit, offline). The only change answered with a 5xx is this delete case, and it asserts the lead and the message, not the sentence. The three delete refusals also never assert that the sentence is absent for a 4xx; only the visibility loop does.",
  "impact": "The upper bound of `isDefiniteRefusal` has no assertion: a 503 reply to a delete or a visibility change may or may not say that the result is unknown and the suite does not tell. The next edit to that function is unprotected for the 5xx half of the rule.",
  "suggested_fix": "In the delete loop, assert per case: for `hub-busy` `expect(alert.textContent).toMatch(/did not confirm the request, so the result is unknown/)`, for the two 4xx codes `not.toMatch(/did not confirm/)`. Add one 5xx case to the visibility loop the same way.",
  "evidence": "`keryx ctx rg \"did not confirm|isDefiniteRefusal|uncertain\" apps/hub-web/tests apps/hub-web/src`: in tests/session-library.case.tsx the sentence is asserted present in four tests, each with `throw new TypeError(\"network down\")` or `goOffline`, and asserted absent once, in the visibility loop (all four codes 4xx). No test of the library asserts it for an `ApiError` with status 500 or above. Not a mutation result: the mutant is M7 below and was not run. Rated by tdd-workflow.mdc, Review severities: a branch with no test is `minor`.",
  "confidence": "high",
  "reviewer": "review-testing-practices",
  "dedupe_key": "session-library.case:isDefiniteRefusal:5xx-unknown-not-asserted",
  "location_class": "in-diff"
 },
 {
  "id": "R1-057",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/session-library.css",
  "quote": ".session-library-fold > summary {\n  display: flex;",
  "problem": "Criterion: Nielsen #6 (recognition), Nielsen #4 (consistency). The fold summary is set to display: flex, which takes away the disclosure triangle a summary draws as a list item, and nothing replaces it. A folded tool call, tool output or unknown line is a bordered box with muted 12 px text and no sign that it opens; open and closed look the same apart from the content below.",
  "impact": "A reader of a transcript does not see that 'Output' or 'Tool call: read_file' can be opened, least of all on a phone where there is no pointer cursor. On desktop the closed folds read as empty, disabled fields. Tool calls and results are most of an agent session, so most of the stored history stays unread unless the reader guesses.",
  "suggested_fix": "Keep the 44 px touch height and add a visible indicator: a chevron in summary::before that turns on details[open], or keep display: list-item and centre the text with padding instead of flex. Check it in the three phone cells and on desktop.",
  "evidence": "Screenshots of the supplied run: en-375-step12-library-session-opened-screen.png (closed 'Tool call: read_file', no marker), en-375-step12-library-transcript-folds-open-screen.png (open folds, no marker), en-desktop-step12-library-transcript-screen.png (three closed folds that read as empty fields). Code: the rule quoted is the only rule for the summary besides focus and min-height; no ::before, ::after or ::marker rule exists in session-library.css. Seen in Chrome only.",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "session-library-fold-no-disclosure-marker",
  "class_scope": {
   "sites": [
    "apps/hub-web/src/features/session-library/transcript.tsx Fold (unknown line)",
    "apps/hub-web/src/features/session-library/transcript.tsx Fold (tool output)",
    "apps/hub-web/src/features/session-library/transcript.tsx Fold (tool call)"
   ],
   "enumeration_method": "keryx ctx rg '<summary|<details' over apps/hub-web/src: the library has one details element, in the Fold component of transcript.tsx, with three call sites in renderEntry; the other details of the application keep the default marker or style the summary as a button and are not touched by this diff."
  }
 },
 {
  "id": "R1-058",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/owner-controls.tsx",
  "quote": "<div role=\"group\" aria-label={t(\"visibilityLabel\")} className=\"session-library-choice\">",
  "problem": "Criterion: WCAG 3.3.2 Labels or Instructions, Nielsen #2. The question the two buttons answer, 'Who can read this session', exists only as aria-label. On screen the panel 'Owner's controls' shows two buttons, 'Only me' and 'Project', with no label. 'Project' alone does not say that it shares the session; it reads as a link to the project.",
  "impact": "The control that decides who can read a private session is the one control on the page whose purpose a sighted person has to guess. The confirmation that follows explains it, so nothing is shared by mistake, but the person learns what the button does only by pressing it.",
  "suggested_fix": "Show the label: render t('visibilityLabel') as visible text above the buttons and point the group at it with aria-labelledby, so the visible and the accessible name are the same text.",
  "evidence": "Screenshots en-375-step12-library-session-opened-screen.png and en-desktop-step12-library-transcript-screen.png: under 'Owner's controls' there are only 'Only me', 'Project' and 'Delete from the Hub'. The sibling groups that use aria-label alone (workflow.tsx 'boardLabel' with List/Board, theme and language switches) have self-describing options; 'Project' is not one.",
  "confidence": "medium",
  "reviewer": "review-ui-ux",
  "dedupe_key": "session-library-visibility-choice-no-visible-label"
 },
 {
  "id": "R1-059",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/api.ts",
  "quote": "return errorMessage(error);",
  "problem": "Criterion: Nielsen #9 (error recovery in plain language), State: error. The library has its own sentences for refusals but none for a lost connection, so a failed read falls through to the shared 'network-error' text, which is written for a write: 'Connection interrupted. Retry an unchanged operation to reconcile its result.' The pull request makes the offline read fail visibly on purpose, so this is the sentence a person on a phone without signal gets.",
  "impact": "Opening the library offline shows 'The sessions could not be loaded. Connection interrupted. Retry an unchanged operation to reconcile its result. (network-error)'. Nothing was changed and there is nothing to reconcile; the person needs to hear that there is no connection and that Retry reads again. The same sentence follows a failed session read, transcript read and 'Show more'.",
  "suggested_fix": "Add 'network-error' to the errors map of library.en.ts and library.ru.ts with a read-side sentence, for example 'No connection to the Hub. Check the connection and press Retry.' libraryErrorMessage already prefers the library's own sentence. For the two owner actions the existing 'uncertain' sentence already covers the unknown result.",
  "evidence": "Screenshot en-375-step17-library-offline-screen.png shows the text quoted above. library.en.ts errors holds not-found, session-deleted, not-owner, project-scope-denied, invalid-request, agent-read-only, agent-scope-denied, hub-busy, hub-stopping, internal-error and no network-error; common.en.ts errors['network-error'] is the sentence shown.",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "session-library-offline-read-uses-write-error-sentence"
 },
 {
  "id": "R1-060",
  "severity": "minor",
  "file": "apps/hub-web/src/features/session-library/session-library.css",
  "quote": "  background: var(--hub-subtle);\n  font-size: 11px;\n  font-weight: 600;\n  color: var(--hub-muted);",
  "problem": "Criterion: WCAG 1.4.3 Contrast (Minimum). The visibility chip ('Private', 'Shared with the project') is --hub-muted on --hub-subtle at 11 px, weight 600: #61756b on #edf2ef is 4.35:1 in the light theme, under the 4.5:1 floor for text of that size.",
  "impact": "The one word that says who can read a session is the lowest-contrast text of the row and of the open session, at the smallest size of the page. Rated minor, not major: it is metadata beside the title, not the primary text, and it misses the floor by 0.15.",
  "suggested_fix": "Use the pair the shared StatusBadge uses for a neutral state, slate-600 on slate-100 (#52675c on #edf2ef, 5.37:1), or --hub-ink on --hub-subtle (11.55:1). The dark theme pair already passes (6.35:1).",
  "evidence": "Computed from the tokens in apps/hub-web/src/styles.css :root: --hub-muted #61756b, --hub-subtle #edf2ef, ratio 4.35:1 against 4.5:1. Other library pairs computed and passing in light and dark: muted on canvas 4.56 / 8.19, muted on surface 4.92 / 7.28, accent on accent-soft 6.33 / 5.37 ('Yours' badge and the pressed choice), danger on surface 6.80 / 7.84. Not measured on the render.",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "session-library-visibility-chip-contrast"
 },
 {
  "id": "R1-061",
  "severity": "info",
  "file": "apps/hub-web/src/i18n/library.ru.ts",
  "quote": "private: \"\u041f\u0440\u0438\u0432\u0430\u0442\u043d\u0430\u044f\",",
  "problem": "Criterion: Nielsen #4 (consistency), polish. The same two states carry several names in the texts this change adds. English: the chip says 'Private' and the button under it 'Only me'; the chip says 'Shared with the project', the button 'Project', the access sentence 'a project session', the data access panel 'visible to the project'. Russian: the library says '\u041f\u0440\u0438\u0432\u0430\u0442\u043d\u0430\u044f' and '\u041f\u0440\u0438\u0432\u0430\u0442\u043d\u0443\u044e \u0441\u0435\u0441\u0441\u0438\u044e', the data access panel of the same change says '\u041b\u0438\u0447\u043d\u0443\u044e \u0441\u0438\u043d\u0445\u0440\u043e\u043d\u0438\u0437\u0438\u0440\u043e\u0432\u0430\u043d\u043d\u0443\u044e \u0441\u0435\u0441\u0441\u0438\u044e' and '\u0432 \u0442\u043e\u043c \u0447\u0438\u0441\u043b\u0435 \u043b\u0438\u0447\u043d\u044b\u0435'.",
  "impact": "A person who reads the data access panel and then the library meets two words for one state and has to work out that they are the same. No behaviour is wrong.",
  "suggested_fix": "Pick one word per state in each language and use it in the chip, the choice, the confirmation, the access sentence and the four synced* statements of common.en.ts and common.ru.ts.",
  "evidence": "library.en.ts visibilityShown and visibilityChoice; library.ru.ts visibilityShown.private '\u041f\u0440\u0438\u0432\u0430\u0442\u043d\u0430\u044f' and access '\u041f\u0440\u0438\u0432\u0430\u0442\u043d\u0443\u044e \u0441\u0435\u0441\u0441\u0438\u044e'; common.ru.ts dataAccess.statements.syncedPrivate '\u041b\u0438\u0447\u043d\u0443\u044e \u0441\u0438\u043d\u0445\u0440\u043e\u043d\u0438\u0437\u0438\u0440\u043e\u0432\u0430\u043d\u043d\u0443\u044e \u0441\u0435\u0441\u0441\u0438\u044e', syncedHost '\u0432 \u0442\u043e\u043c \u0447\u0438\u0441\u043b\u0435 \u043b\u0438\u0447\u043d\u044b\u0435'. Screenshot en-375-step12-library-session-opened-screen.png shows 'Private' directly above the pressed 'Only me'.",
  "confidence": "high",
  "reviewer": "review-ui-ux",
  "dedupe_key": "session-library-visibility-terms-differ"
 },
 {
  "id": "R1-062",
  "severity": "info",
  "file": "apps/hub-web/src/features/session-library/transcript.tsx",
  "quote": "user: { mark: \"U\", tone: \"human\" },",
  "problem": "Criterion: Nielsen #4 (consistency), polish. The stored transcript marks the person 'U' and the assistant 'A'; the live transcripts of the same application, whose styles this one reuses, mark them 'H' and 'K' (features/remote/live-shells.tsx, features/remote/sessions.tsx). The marks are Latin letters in the Russian interface too; they are hidden from assistive technology and the role is named in text beside them, so nothing is lost.",
  "impact": "The same conversation looks slightly different live and stored. Cosmetic.",
  "suggested_fix": "Use the marks of the live transcript, or leave as is if the difference is meant to tell a stored copy from a live session.",
  "evidence": "keryx ctx rg 'session-avatar' over apps/hub-web/src: live-shells.tsx renders message.role === \"assistant\" ? \"K\" : \"H\", sessions.tsx renders \"H\"; transcript.tsx renders U, A, S, T and ?.",
  "confidence": "medium",
  "reviewer": "review-ui-ux",
  "dedupe_key": "session-library-avatar-marks-differ-from-live"
 }
]
```

## Token spend

token spend: unknown (32 dispatch(es), none reported usage)

_Reviewer dispatches only: the orchestrating session's own tokens are not counted._
