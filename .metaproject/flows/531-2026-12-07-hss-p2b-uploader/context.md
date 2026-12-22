# Context

Compact findings for flow 531 (hub-session-sync P2b). Requirements:
`docs/requirements/hub-session-sync/{specification,protocol,implementation-plan,brainstorm}.md`.

## What exists

- Hub side (P1): `src/hub/session-sync/contract.ts` (types, error codes, limits, route builders, digests; imports only
  `node:crypto`), `http.ts`, `storage.ts`, `requests.ts`, `authorization.ts`, personal tokens. Test harness with per-person
  sign-in and personal tokens: `src/hub/session-sync/hub-harness.test-support.ts` (`createSyncHarness`, `bearer`,
  `createValue`, `reopen`, `databaseBytes`, `advance`).
- Client side (P2a): `src/session/sync/` — `signal.ts` (`subscribeSessionSync`, synchronous dispatch, `runKind`),
  `upload-serializer.ts` (`serializeSessionForUpload`), `canonical.ts` (`decideArchiveUpload`, prefix digests),
  `git-state.ts`, `state.ts` (`sync-state.json`, installation id under `<dataDir>/sync/installation.json`),
  `fixture.test-support.ts` (`buildSyncFixtureSession`, its `forbidden` strings).
- No production subscriber of the signal exists. Emit points: `src/commands/shell.ts:2679` (readline),
  `src/tui/tui-shell.ts:8086,8184,11540`, `src/acp/server.ts:1121,3078`.

## Defect found while planning

`canonical.ts` seeds both digests with `sha256("")`; the Hub uses `sha256("keryx-synced-session-archive-v1")` for the
archive and `sha256("keryx-synced-session-context-v1")` for the context, drops `undefined` properties and keeps an own
`__proto__` key (contract.ts:368-409, protocol.md "Digests"). Uploads would be refused with `stale-expectation` /
`digest-mismatch`. Fixed in T5.

## Constraints from the codebase

- Import policy (`src/lib/import-zones.ts`, `import-policy.live.test.ts`): `hub` is a core zone with no facade;
  `session` and `commands` may import `src/hub/*`; nothing under `src/hub` may import `src/session`, `src/commands`,
  `src/tui` or `src/acp`. Security code is reached only through `src/security/service`.
- Team Hub archive (`scripts/package-team-hub.ts`): every production `.ts` in `src/hub`, `src/hub/session-sync`,
  `src/hub/remote-v2`, `src/hub/work` ships; `*.test.ts` and `*.test-support.ts` do not; the closure test fails when a
  shipped file imports something outside the archive at runtime.
- Config-dir guards (`src/lib/config-dir.scan.ts`): a non-test file under `src/` that names a path resolver
  (`keryxDataDir(`, `sessionDir(`, `projectSessionsDir(` …) must not also contain a raw fs read or write call; use
  `readConfigFile`, `writeOwnerOnlyFileAtomic`, `ensureKeryxSubdir`, `createOwnerOnlyFileExclusive` from
  `src/lib/config-dir.ts`. `*.test-support.ts` files are scanned too.
- Binding: `HubBinding` in `src/hub/connector.ts:10`; trusted copy under the user config dir keyed by the resolved cwd;
  `binding()` does not validate; `status()` returns only `url`, `projectId`, `checkoutId` (pinned by
  `src/hub/status.test.ts`); `connect()` rebuilds the binding from scratch. Hub command flags are a closed table in
  `src/hub/client-command.ts:41-45`; help text is edited by string replace in `src/commands/hub.ts:4` and
  `src/hub/client-main.ts:4`.
- CLI reference test (`src/cli-reference-coverage.test.ts`): a `sub === "x"` dispatch in `src/commands/sessions.ts`
  needs the literal `x` in the `## sessions` section of `docs/docs/cli-reference.md`.
- Native coverage inventory (`scripts/verify-native-coverage.ts --write`): stale after any edit of a pinned file, among
  them `src/tui/tui-shell.ts` and `src/commands/agent-commands.ts`; `src/commands/shell.ts`, `sessions.ts`, `acp.ts` and
  `src/acp/server.ts` are not pinned. Commit `output/hub-remote-sessions/native-command-coverage.json` and
  `src/session/native-coverage.generated.ts` together.
- Exit points with an awaited slot: readline `makeSignalShutdown` (`shell.ts:3978`) and the `finally` blocks at
  `shell.ts:4638` and `:5177`; full-screen `tui-shell.ts:12144`; agent server `src/acp/server.ts:3874-3900`
  (`hubShares.closeAll()` is the precedent for a bounded Hub call at connection end).
- Desktop state push precedent: `_keryx/hub_share` (`src/acp/protocol.ts:913`, `profile.ts:140`, `server.ts:620,3620`,
  `apps/desktop/src/session/hubShare.ts`, `reducer.ts:558`, `HubShareControl.tsx`).
- Local environment: about 36 `src/rewind` tests fail because of a git template hook; unrelated.

## Memory entries applied

- Dispatches pin the absolute worktree path; no `git stash`; no `git add -A`; `.metaproject/data/gdgraph/*` is rewritten
  by the post-commit hook and stays uncommitted.
- With a pull request open, only targeted tests run locally; CI runs the matrix.
