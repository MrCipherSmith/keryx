# Module src/bus

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/bus` is the surface-independent client and storage for the agent bus, which lets keryx shells running in one clone discover each other and exchange messages. It writes an append-only event log, per-instance presence records and pause leases under the git common directory, and exposes `joinBus` as the single join/heartbeat/poll/leave entry point.

## Overview

`src/bus` lets keryx shells running in the same git clone see each other and exchange messages, with no server process. It owns the on-disk bus under the git common directory (the event log, presence files, pause-lease files and `head.json`), the record contracts that readers and writers validate against, and `joinBus`, the client a shell uses to join, heartbeat, poll and leave. The readline shell (`src/commands/shell.ts`) and the TUI (`src/tui/tui-shell.ts`) both call `joinBus`.

## How it works

The layers run from storage up to the client, and each lower layer is independent of the one above it.

`paths.ts` picks the bus directory. `busRootFor` is pure: inside a git clone the root is `<common-dir>/keryx/bus/<projectKey>`, so linked worktrees share it; outside git it is under the data directory. `resolveBusRoot` runs the git lookups. `isBusId` and `assertBusId` check UUID-shaped ids before any path is joined.

`schema.ts` holds the contracts for `BusEvent`, `PresenceRecord` and `PauseLease`, with parsers (`parseBusEvent`, `parsePresence`, `parsePauseLease`). It defines `RESERVED_BUS_NAMES` (`all`, `cli`, `system`), `MAX_BODY_BYTES` (2048) and `MAX_ACTIVITY_CHARS` (120).

`log.ts` is the append-only event log. `appendEvent` writes one sequenced line, and a segment rotates once it passes `MAX_SEGMENT_BYTES` (1 MiB). `readEvents` reads from a `BusCursor`, and `cursorAtEnd` positions a new reader at the end of the log. `pruneRotatedSegments` keeps `KEEP_ROTATED_SEGMENTS` (2) rotated segments, none older than `ROTATED_SEGMENT_MAX_AGE_MS` (seven days).

`presence.ts` writes one presence file per instance (`writePresence`, `listPresence`). `classifyPresence` labels each record live, stale or gone, and a heartbeat older than `BUS_PRESENCE_STALE_MS` (15 seconds) is stale. `allocateName` picks a name that no live peer holds.

`leases.ts` reads pause leases (`isLeaseActive`, `listActiveLeases`). `pause.ts` creates, resumes and overrides them (`createPauseLease`, `resumePauseLease`, `overridePauseLease`) and exposes a cached view through `createLeaseView`. A lease is active while its file exists, has not expired, and its holder is not gone; a lease whose holder origin is `cli` skips the holder check.

`send.ts` (`sendMessage`) resolves recipients and applies per-minute rate limits by origin (`CLI_RATE_LIMIT_PER_MINUTE` and `OPERATOR_RATE_LIMIT_PER_MINUTE`, both 30). Refusals are thrown as `BusRefusal` from `errors.ts`.

`client.ts` ties the layers together. `joinBus` returns a `BusClient`, or `{ disabled }` when `busEnabled` (`enabled.ts`) turns the bus off. The client runs a heartbeat timer at `DEFAULT_HEARTBEAT_MS` (5000 ms) and a poll timer at `busPollMs` (1500 ms by default, clamped to 250–10000 ms by `KERYX_BUS_POLL_MS`). Clock, timers and liveness checks come in through `JoinBusOptions`. `inbox.ts` bounds the pending queue at `MAX_PENDING_BUS_EVENTS` (200), `display.ts` makes text terminal-safe, `agent-tools.ts` builds the `bus_*` tools (`buildBusTools`), and `prune.ts` (`pruneBus`) removes stale records.

## Key concepts

- **Bus root and project key**: the directory holding one project's bus. The `projectKey` is the project path inside the repository, slugified by `slugifyProjectPath`, or `root` at the top level.
- **Instance and name**: one joined shell, identified by its instance id. Names must match `BUS_NAME_PATTERN` (`^[a-z0-9][a-z0-9-]{0,31}$`), and `all`, `cli` and `system` are reserved.
- **Event (`BusEvent`)**: one log line with a `seq`, a sender (`from`: instance, name and origin), recipients and a `kind`. Kinds are `notice`, `question`, `reply`, `handoff`, `pause-request`, `resume`, `override`, `ack` and `lease-expired`. Only `SENDABLE_KINDS` (`notice`, `question`, `handoff`, `reply`) can be sent. Origins include `external`, which `display.ts` marks as unverified.
- **Rendered event (`RenderedBusEvent`)**: what a shell shows after a poll. `ack`, `override` and `lease-expired` are not renderable (`RenderableBusEventKind`).
- **Presence record (`PresenceRecord`)**: a heartbeat from one instance, with its pid, host, checkout, branch, surface, status and an activity string capped at `MAX_ACTIVITY_CHARS` (120).
- **Pause lease (`PauseLease`)**: a request to pause, with a scope and targets. Its TTL is between `MIN_LEASE_TTL_MS` (one minute) and `MAX_LEASE_TTL_MS` (four hours), and defaults to `DEFAULT_LEASE_TTL_MS` (30 minutes). Removing its file releases it.
- **Switch and poll interval**: `KERYX_BUS=off` disables the bus (`busEnabled`), and `KERYX_BUS_POLL_MS` sets the poll interval, limited to 250–10000 ms.

Events are addressed to instance ids, presence says which instances are alive, and leases constrain the targets they name.

## Main flows

1. **Join.** `joinBus` (`src/bus/client.ts:363`) returns `{ disabled }` when `busEnabled` says so. Otherwise it resolves the root with `resolveBusRoot` (`paths.ts:72`), reads presence, and calls `allocateName` (`presence.ts:143`). It registers the process `exit` hook before the first write, then `writeCurrentPresence` calls `writePresence` (`presence.ts:78`), sets the cursor with `cursorAtEnd` (`log.ts:511`), and refreshes the lease view. If anything after the presence write throws, it calls `leave()` and rethrows.
2. **Receive.** `pollTick` (`client.ts:665`) runs `doPoll` (`client.ts:622`). `doPoll` calls `readEvents` (`log.ts:447`) from the cursor and keeps the events addressed to this instance. Each renderable event is passed to `onEvent` inside its own try/catch, and the cursor advances only after the whole batch. The poll then refreshes peers through `listPresence` and refreshes the lease view.
3. **Leave.** `leave` (`client.ts:479`) clears both timers, then `syncResumeOwnLeases` (`client.ts:434`) deletes the lease files this instance holds and appends a best-effort `resume` event. It then removes the presence file with `removePresenceSync` (`client.ts:384`). A SIGKILL skips this, and peers see the record go stale through `classifyPresence`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `DEFAULT_HEARTBEAT_MS`
- `RenderableBusEventKind`
- `RenderedBusEvent`
- `ResolvedBusRef`
- `BusPeer`
- `BusClientSessionLease`
- `BusSessionLeaseGetter`
- `BusErrorWhere`
- `BusTimers`
- `JoinBusOptions`
- `BusClient`
- `joinBus`
- `BusRootKind`
- `BusRoot`
- `BusRootInput`
- `slugifyProjectPath`
- `busRootFor`
- `resolveBusRoot`
- `BUS_UUID_PATTERN`
- `isBusId`

### Key files

- `src/bus/client.ts` - imported by 26, imports 14
- `src/bus/paths.ts` - imported by 24, imports 3
- `src/bus/schema.ts` - imported by 26, imports 1
- `src/bus/presence.ts` - imported by 19, imports 6
- `src/bus/log.ts` - imported by 17, imports 6
- `src/bus/errors.ts` - imported by 17, imports 0

### Depends on

- `src/lib` - 7 import(s)
- `src/session` - 3 import(s)
- `src/harness/child` - 2 import(s)
- `src/security` - 2 import(s)
- `src/harness/tool/builtin` - 1 import(s)
- `src/capability` - 1 import(s)

### Depended on by

- `src/commands` - 24 import(s)
- `src/tui` - 15 import(s)

### Dependency basis

- Production imports only: 46 import(s) from test file(s) (e.g. `src/acp/roster.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 35
- Cross-module imports: 17

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/session](src-session.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/security](src-security.md)
- [Module src/harness/tool/builtin](src-harness-tool-builtin.md)
- [Module src/capability](src-capability.md)
- [Module src/commands](src-commands.md)
- [Module src/tui](src-tui.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
