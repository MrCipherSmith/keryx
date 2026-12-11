# Context

Collected deterministically by `keryx flow init` at 2026-12-08T06:40:59.234Z.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

## Related Memory

1. [1.572] Flow ids are allocated per clone, not per checkout (constraint/accepted) - constraints/flow-ids-allocated-per-clone.md
   `flow init` reserves its number in the git common directory, so every linked worktree of one clone shares the id space. A number, once handed out, is never reused — not even after the flow directory is deleted or renumbered.
   claimType: constraint | confidence: high | version: 1.0.0
   scope: module:tasks, entity:flow
   provenance: source=flow 116 (fix duplicate flow ids) link=.metaproject/flows/116-2026-07-22-fix-duplicate-flow-ids-nextflowid-races- author=unknown confirmedBy=unknown
2. [1.549] keryx-gdctx-gdgraph-routing-index-cost-not-measured-before-shipping (known-mistake/accepted) - known-mistakes/keryx-gdctx-routing-index-cost-not-measured-before-shipping.md
   A mandatory context-injection rule's per-read cost multiplies by every subsequent turn and every subagent dispatch. Measure the re-billed cost across a realistic turn count and subagent fan-out before setting a rule's default scope, not just its one-time size.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:context, orchestration, keryx-cli, subagent-dispatch, entity:hard-gate rule, transcript re-sending, subagent-context-assembly, orient-runtime
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-5) and docs/requirements/keryx-context-measurement/context-loading.md author=unknown confirmedBy=Measured in context-loading.md: 41,556→42,133 tokens across 4 turns with full index re-billing
3. [1.513] A shell allowlist matched against the raw command string is not a security boundary (lesson/accepted) - lessons/allowlist-not-a-boundary.md
   A remembered glob pattern that is matched against a command string which is then handed to `/bin/sh -c` grants far more than it appears to. The pattern matches text; the shell re-interprets that text. Verified, not theorised: a live allowlist contained `bash *`, `python3 *`, `curl *`, `cd *`, `# *`, `docker *`, `sudo *`, and the exact string `rm -rf /` — each an arbitrary-execution grant that auto-approved with no prompt.
   claimType: lesson | confidence: high | version: 1.0.0
   scope: module:src/lib, src/commands, src/tui, entity:shell-permissions, command-risk, approval gate
   provenance: source=flow 115 (shell approval hardening), stress reports in `.metaproject/data/stress/` link=docs/decisions/keryx-harness/ADR-0009-destructive-command-escalation.md author=unknown confirmedBy=unknown
4. [1.46] gdctx-flag-allowlist-no-bundle-expansion (known-mistake/accepted) - known-mistakes/gdctx-flag-allowlist-no-bundle-expansion.md
   A per-flag string allowlist that doesn't expand POSIX-bundled short flags rejects the idiomatic form of a tool's own CLI habits (`-il` vs `-i -l`); expand-then-check, not check-then-reject, for any allowlisted boolean-flag set.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:ctx, ripgrep, flag-parsing, entity:buildRgCommand, RG_SAFE_FLAGS, RG_SAFE_VALUE_FLAGS
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-3) author=unknown confirmedBy=Reproduced this session via `keryx ctx rg -il "todo" src`
5. [1.46] gdctx-redaction-ignores-trust-tag (known-mistake/accepted) - known-mistakes/gdctx-redaction-ignores-trust-tag.md
   A `SecuritySource` tag (`trusted-project`) can be threaded all the way to a redaction call and still have zero effect on the policy outcome if the resolver only branches on `category`. Verify a trust axis actually changes a decision before shipping the tag, not just that the tag is present in the type.
   claimType: known-mistake | confidence: high | version: 0.1.0
   scope: module:security, redaction, policy-resolution, entity:resolveDecision, buildFinding, SecuritySource, policyFor, image-url policy
   provenance: source=flow 320 (W7 gdgraph/gdctx correctness) link=docs/requirements/keryx-agent-platform-expansion/workstreams/W7-graph-ctx-correctness.md (GDCTX-2) author=unknown confirmedBy=Reproduced this session via `keryx ctx read README.md --mode full`

## Code Graph

- `.metaproject/data/gdgraph/artifacts/summary.md`
- `.metaproject/data/gdgraph/artifacts/module-map.json`

Use `keryx gdgraph affected <file>` for blast radius.

## Findings (read from the code at effb7f634, nothing run)

Requirements: `docs/requirements/hub-session-sync/specification.md` sections 5.4, 5.5, 6, 7, 11; `protocol.md` (the wire contract, code in `src/hub/session-sync/contract.ts`); `brainstorm.md` decisions D-4, D-5, D-7, D-11, D-14, D-15.

Session store (`src/session/store.ts`)
- `createSession({ cwd, dataDir?, provider?, model?, title?, parentSessionId?, id? })` (656) creates the directory for the checkout root of `cwd`; `persistHistory(handle, context, { archive, title, provider, model })` (857) is the normal write path (redacts, writes context, archive, transcript, summary). `forkSession` (1016) is the model: `createSession` in the target checkout, then `persistHistory`.
- `SessionSummary` (37-64) has no free-form field; `readSummaryFile` (349-389) rebuilds the summary from an allowlist, so a new field must be added to the type and to that allowlist or it is dropped on the next persist.
- The history line in memory is `NormalizedMessage` (`src/harness/provider/types.ts:227`); on disk `TranscriptLine` (store.ts:94), written by `serializeJsonl` (470) and read by `readJsonl` (572) through an allowlist. A new line flag needs all three.
- `createdAt` and `updatedAt` are stamped by the store; a restore cannot keep the Hub's values through this path.

Upload form (`src/session/sync/upload-serializer.ts`)
- `UploadLine` (85-102): `role, content, ts?, kind?, source?, provenance?, injected?, toolCalls?, toolCallId?, isError?, collapsed?, trailStep?, packed?, terminalContinuation?, outputWithheld?`. No `reasoning`, no `spillPath`, no slate frame line. A line that had a spilled output carries `outputWithheld: true` (500).
- `serializeSessionForUpload(sessionDir, { git? })` (545) gives `archive.prefixDigest` and `context.digest`; these are the digests the Hub stores, so a restored session can be proven equal by serializing it again.

Hub client (`src/session/sync/hub-client.ts`)
- `HubSyncClient` (239) has `projectSettings, createSession, getSession, append, replace, uploadContext, readArchive, readContext`. It has no list, visibility or delete method; the contract has the paths and types (`syncedSessionsListPath`, `syncedSessionVisibilityPath`, `syncedSessionPath`, `ListSyncedSessionsResponse`, `SetVisibilityRequest`, `DeleteSyncedSessionResponse`).
- Errors are thrown: `HubSyncRequestError` (status, code, tombstone…), `HubSyncTransportError`, `HubSyncTokenMissingError`.
- Binding for a checkout: `hubBindingResolver()` in `src/session/sync/sender.ts:93` → `{ url, projectId, tokenEnv, mode }`; the token is read from `env[binding.tokenEnv]`.
- Upload metadata is built in `metaOf` (`src/session/sync/upload-plan.ts:82`); it never sends `restoredFrom`. The Hub accepts and stores `meta.restoredFrom { hubSessionId, generation, seq }` (`src/hub/session-sync/requests.ts:88`).
- Sync state: `src/session/sync/state.ts` (`writeSessionSyncStop`, `readSessionSyncState`); outbox: `src/session/sync/outbox.ts`.
- Git: `collectCheckoutGitState(cwd)` and `normalizeGitRemote(url)` in `src/session/sync/git-state.ts`; the Hub record holds `git { remote, branch, head, dirty }` with empty strings for unknown.

Test support
- Real in-process Hub: `createSyncHarness` (`src/hub/session-sync/hub-harness.test-support.ts`), `syncWorld`, `syncWire`, `workspace`, `turns`, `hubLines` (`src/session/sync/sender.test-support.ts`), two installations in `src/session/sync/sync-integration.test.ts`, fixture session `buildSyncFixtureSession` (`src/session/sync/fixture.test-support.ts`).
- Command tests against the real Hub: `src/commands/sessions.sync.test.ts` (`run(...)` at 50, token-leak check in `afterEach`).

Provider adapters (`src/harness/provider`)
- Registry `makeProvider` (`make-provider.ts:90`): anthropic, openai, openai-codex (the OpenAI serializer), gemini, ollama (the compatible engine), every other name the compatible engine `OpenAiCompatEngine` (`compat/openai-compat-provider.ts:562`), else `FakeProvider`.
- No adapter sends stored reasoning text; each reads only the replay items it owns and treats their absence as nothing to add. None guards locally.
- The only mode documented as rejecting is the compatible engine with `grant.reasoning.replay === "deepseek"` and a request that carries tools (`resolveAssistantReplay`, 385-416; comment 371-375; preset by base URL host in `src/commands/providers.ts:234-252`). The rejection is a remote 400, not a local check. A model on that host that does not reason never produces replay data, so "replay data is absent" alone does not tell a restored line from a native one.
- There is no capability flag for it: `ProviderCapabilities` (`types.ts:409`) and `ProviderDescription` (428).
- Request build sites in `src/commands/agent.ts`: `messages: [...history]` at about 3852, 5348 and 5446.
- Existing plain-text record of a tool exchange: `recordLine` and `argDigest` in `src/session/prune.ts` (103-132).
- Adapter request tests stub `fetch` and parse the body: `compat/openai-compat-replay.test.ts` (helpers at 28-59), `openai/openai-reasoning.test.ts`, `anthropic/anthropic-reasoning.test.ts`, `gemini/gemini-provider.test.ts`.

Notes to the model
- There is no queue of pending notes. A harness note is a history line `{ role: "user", content, provenance: "harness", injected: true }` (`src/acp/server.ts:2468` `appendInjectedNotes`; `src/commands/agent.ts:3060`). A `system` role line is dropped by the gemini adapter, so the note must be a `user` line.
- `runAgentTurn(io, deps, history, userLine, options)` is `src/commands/agent.ts:2451`; it is called by `src/commands/shell.ts`, `src/tui/tui-shell.ts` and `src/acp/server.ts`.

CLI
- `src/commands/sessions.ts` dispatches on `args[0]`; `src/commands/sessions-sync.ts` is the model for a subcommand module (returns the exit code, injected `write`, `writeError`, `resolveBinding`, `env`, `fetch`). `rejectUnknownFlags` in `src/lib/args.ts:124`.
- `src/cli-reference-coverage.test.ts` requires every `sub === "x"` of `sessions.ts` to be named in the `## sessions` section of `docs/docs/cli-reference.md` (384-435). `## hub` is at 8316.
- `keryx hub status`: `src/hub/client-command.ts:137-143` prints `JSON.stringify(status.connection, null, 2)` or `This checkout is not connected to Team Hub.`. `src/hub/status.test.ts` parses stdout as JSON and requires an empty stderr; `src/hub/session-sync-mode.test.ts:171` requires `connector.status()` not to change with the mode. The sentence of `keryx hub session-sync manual|auto` is at `client-command.ts:59-62`. The web wording is in `apps/hub-web/src/i18n/common.en.ts` and `library.en.ts`; the facts behind it are pinned by `src/hub/data-access-statement.test.ts`.

Shells
- The readline shell has no session picker: `READLINE_AGENT_COMMANDS` (`src/commands/shell.ts:311-353`) leaves out `/resume` and `/sessions`; `/new` goes through `switchNewSession` (2482) and `performSessionSwitch`.
- Full-screen shell: `/resume` and `/sessions` (`src/tui/tui-shell.ts:10243`) call `resumeSessionInteractive(target?)` (8243); rows come from `sessionPickerOptions` (4236), the modal is `pickSessionInTui` (4285) over `mountFilterList` (`src/tui/filter-list.ts`), a flat snapshot list with one tab and no update method.
- `src/shell-source-audits.test.ts` forbids new tests that read `src/commands/shell.ts` or `src/tui/tui-shell.ts` as text.
- The native command coverage inventory pins the sha256 of `src/tui/tui-shell.ts`, `src/commands/agent-commands.ts` and others; after touching them regenerate with `bun --no-env-file scripts/verify-native-coverage.ts --write` and commit `output/hub-remote-sessions/native-command-coverage.json` and `src/session/native-coverage.generated.ts`.

Agent server and desktop
- Extension table `KERYX_ACP_EXTENSION_METHODS` and `acpProfileExtensions` in `src/acp/profile.ts` (33-144); dispatcher table `src/acp/server.ts:3694-3735`; the exact advertised list is pinned in `src/acp/shell-profile.test.ts:491`. P2b's `_keryx/session_sync` (module `src/acp/session-sync-status.ts`) is the model for a small tested module wired into the server.
- Import policy: `src/acp` must not import `src/hub` directly (`BYPASSING_ZONES` in `src/lib/import-policy.live.test.ts:259` has no `acp`); it may import `src/session/sync`. `src/hub` must import nothing from `src/session`.
- Desktop: sidebar `apps/desktop/src/session/SessionSidebar.tsx`, grouping `sessionGroups.ts`, hook `useAcpSession.ts` (`refreshSessions` 308, `loadSession` 1093), capability check by `initialize._meta.keryx.extensions` (model: `session/sessionSync.ts`), tests `bun test src` in `apps/desktop` with happy-dom; fixtures answer `acp_send` in a separate process (`src/test/hub-share.fixture.tsx`). Desktop specification: `docs/requirements/keryx-desktop-client/specification.md` sections 3.9.5c, 3.9.5d, 3.9.6.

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

_(flow-init skill appends here)_
