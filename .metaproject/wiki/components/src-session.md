---
Title: Module src/session
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/session` owns per-project session storage: paths, discovery, persistence with redaction, fork, compaction, export, the single-holder lease, and the session-local Slate lifecycle. Depends on `src/lib`, `src/harness/provider`, `src/security`, and, through `src/session/sync` (Team Hub upload, restore, library and picker), on the wire contract in `src/hub/session-sync`. `summary.json` may carry `restoredFrom` for a session restored from the Hub."
---

# Module src/session

## Summary

`src/session` owns per-project session storage: it resolves where a project's sessions live, persists their context, archive and summary files with secrets redacted, forks, compacts and exports them, lets only one live shell hold a session through a lease, and drives the session-local Slate's open and close lifecycle.

## Overview

`src/session` owns per-project session storage. It resolves where a project's sessions live, reads and writes their context, archive and summary files with secrets redacted, forks, compacts and exports them, and lets only one live shell hold a session through a lease. Each session belongs to one project root, so listing, `continue` and `resume` never return a session from another project. Callers such as `src/commands` and `src/tui` use its exports instead of handling the files directly.

## How it works

A session is a directory at `<dataDir>/sessions/<project-key>/<session-id>/`. `context.jsonl` is the model window the agent resumes with. `archive.jsonl` is the full history, which keeps what compaction removed from the context. `summary.json` holds the metadata: title, counts, provider, model, remote-control intervals and, for a restored session, `restoredFrom`. `transcript.jsonl` is also written as a copy of the context; `loadContext` reads it only when there is no `context.jsonl` (older single-file sessions).

`paths.ts` maps a working directory to that location. `resolveProjectRoot` walks up to the nearest `.git` (directory or file) and falls back to the absolute cwd. `projectKeyFromPath` URL-encodes the absolute path, and switches to a name-length-hash form when the encoded path is longer than 200 characters.

The module is split into layers:

- `store.ts`: session records. `listSessions` returns the project's sessions, newest first, and only those whose `projectPath` matches. `findSession` matches an exact id, an id prefix, a short id or a title; an ambiguous prefix returns `undefined`. `createSession`, `openSession`, `forkSession`, `renameSession`, `persistHistory`, `persistCompacted` and `exportSessionMarkdown` live here too.
- `preservation.ts`: `commitHistoryCheckpoint` commits the history files of one checkpoint. `persistHistory` passes it the context, archive, transcript and summary bodies.
- Redaction: `persistHistory` redacts message content, tool-call arguments and reasoning text before it writes anything.
- Reads: `loadContext` returns the model window. `loadArchive` returns the archive and falls back to the context when the archive is missing, empty or unreadable, reporting an unreadable archive through `onDegraded`. `loadTranscript` is deprecated and calls `loadContext`. An unreadable file throws `TranscriptUnreadableError`; it is never read as an empty history.
- `compact.ts`: `compactMessages`, `indexOfKeepFrom` and `compactSession`.
- `lease.ts`: the single-holder lease, described below.
- `slate.ts`: lock-protected storage for `slate.json`. Closing a slate moves it into `slate-archive/`.
- `slate-lifecycle.ts`: recomputes Anchors on every open, from the project root and the branch that `git rev-parse --abbrev-ref HEAD` reports, and drives open and close through a `SlateSessionRef`.
- `paths.ts`: the data root and project key, as above.

The lease lives at `<sessionDir>/active.lease/`, a directory with an `owner.json` record. The holder refreshes its heartbeat every 5 seconds (`SESSION_LEASE_HEARTBEAT_MS`). A holder silent for 15 seconds (`SESSION_LEASE_STALE_MS`) is stale. `openLeasedSession` takes the lease before it reads the session. `takeOver` reclaims only a stale holder. When another instance takes the lease, `watchLeaseLoss` and `canPersist` stop this shell's saves.

`index.ts` re-exports the public surface that dependent modules use.

## Key concepts

- **Session**: a directory under the project's sessions folder, named by a UUID. `shortSessionId` gives the short display form.

- **Project root and project key**: `resolveProjectRoot` gives the nearest `.git` ancestor, or the absolute cwd. `projectKeyFromPath` turns that path into the directory name under `sessions/`.

- **Context**: the model window. `loadContext` returns it, and `context.jsonl` stores it.

- **Archive**: the full history in `archive.jsonl`, including what compaction removed from the context. Loading falls back to the context when the archive cannot be read.

- **Compaction**: shrinking the context with `compactMessages` or `compactSession`. `persistCompacted` writes the result and increments `compactCount`.

- **Fork**: a new session created by `forkSession`, with `parentSessionId` set to the source and a copy of its context and archive.

- **Lease**: the single-holder claim on a session, stored as `active.lease/` with an `owner.json` record. A process that already holds the lease gets its own handle back instead of being refused.

- **Remote intervals**: the remote-control periods recorded in the session summary by `recordRemoteOn` and `recordRemoteOff`, capped at `MAX_REMOTE_INTERVALS`.

- **SlateSessionRef**: the per-process handle through which a shell opens, closes and writes the session's `slate.json`. A detached ref writes nothing.

## Main flows

### Create or resume a session

1. A consumer calls `openLeasedSession` (`lease.ts`). With a `resumeId`, it looks the session up with `findSession` and takes the lease with `leaseSession` before anything is read; a live holder makes it throw `SessionLeasedError`, and a session that matches nothing reaches `openSession` (`store.ts`), which throws a plain `Error`. Without a `resumeId`, `continueLast` picks the newest session no other instance holds (`latestUnleasedSession`), and `openSession` otherwise calls `createSession`, which writes the new directory and its files.
2. The opened history comes from `loadContext`, which reads `context.jsonl`, and from `loadArchive`, which reads `archive.jsonl` and falls back to the context. An archive that cannot be read is reported through `archiveDegraded`.
3. When another instance takes the lease, `watchLeaseLoss` notifies the shell, and `canPersist` stops its saves.

### Load transcript or context

1. A consumer identifies a session through `listSessions` or `findSession`.
2. `loadContext` reads `context.jsonl`, and `loadArchive` reads `archive.jsonl`, falling back to the context.
3. If the context cannot be read, `TranscriptUnreadableError` is thrown. `forkSession` throws `UnknownSessionError` when its source id matches nothing in the project, and otherwise copies the source context and archive into a new session.

### Compact or export a session

1. A maintenance flow selects an existing session.
2. `compactMessages` and `indexOfKeepFrom` compute the reduced context. `persistCompacted` persists the context and the archive, then increments `compactCount` in the session summary.
3. If a human-readable artifact is needed, `exportSessionMarkdown` renders the archive as Markdown. It marks the export as incomplete when the archive could not be read.

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `keryxDataDir`
- `projectKeyFromPath`
- `projectSessionsDir`
- `resolveProjectRoot`
- `sessionDir`
- `compactMessages`
- `compactSession`
- `indexOfKeepFrom`
- `MAX_REMOTE_INTERVALS`
- `REMOTE_MARK`
- `SESSION_SCHEMA_VERSION`
- `TranscriptUnreadableError`
- `UnknownSessionError`
- `createSession`
- `describeRemote`
- `exportSessionMarkdown`
- `findSession`
- `forkSession`
- `isExternalRunSession`
- `latestSession`

### Key files

- `src/session/slate.ts` - imported by 55, imports 5
- `src/session/store.ts` - imported by 33, imports 6
- `src/session/lease.ts` - imported by 24, imports 3
- `src/session/slate-lifecycle.ts` - imported by 23, imports 3
- `src/session/index.ts` - imported by 21, imports 3
- `src/session/paths.ts` - imported by 16, imports 0

### Depends on

- `src/harness/provider` - 13 import(s)
- `src/lib` - 7 import(s)
- `src/security` - 4 import(s)
- `src/gdgraph` - 3 import(s)
- `src/harness/tool` - 2 import(s)
- `src/sac` - 1 import(s)

### Depended on by

- `src/commands` - 28 import(s)
- `src/sac` - 17 import(s)
- `src/tui` - 16 import(s)
- `scripts/benchmark` - 11 import(s)
- `src/harness/tool/builtin` - 8 import(s)
- `src/harness/external` - 5 import(s)

### Dependency basis

- Production imports only: 111 import(s) from test file(s) (e.g. `scripts/benchmark/long-runner-turn.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/session/index.ts`

### Graph signals

- Files: 46
- Cross-module imports: 32

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/lib](src-lib.md)
- [Module src/security](src-security.md)
- [Module src/gdgraph](src-gdgraph.md)
- [Module src/harness/tool](src-harness-tool.md)
- [Module src/sac](src-sac.md)
- [Module src/commands](src-commands.md)
- [Module src/tui](src-tui.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections are drafts for the gdwiki enrich workflow.
