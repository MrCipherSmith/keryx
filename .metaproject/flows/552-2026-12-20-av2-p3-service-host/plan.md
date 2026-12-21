# Implementation Plan

Status: approved by the parent session (B′ picked by the owner)

## Approach

B′ from `docs/requirements/assistant-v2/spike-b-daemon-session.md`: the daemon spawns the unchanged ACP server as a
child and speaks ACP over its stdio. The daemon module gets an injected `chatHost` seam, so it imports no ACP code.

## Steps

1. `src/assistant/service-state.ts`: the flag, `service.json` (the service and its child), `service-chat.json`
   (session id, queue, running turn), and the guard a Desktop-spawned chat consults.
2. `src/acp/assistant-service.ts`: the supervisor (spawn, handshake with `session/load` of the kept id, at-most-once
   drain, restart with backoff, waiting while a Desktop chat listener is live, stop).
3. `server.ts`: a capability-gated `unwatched` mark so service turns use the existing unwatched permission wait.
4. `callbacks.ts`: with the service on, a Telegram message while the child is down is queued, not refused.
5. `commands/assistant.ts` / `commands/acp.ts`: wire the flag; refuse Desktop-spawned chats while the service runs.
6. Unit tests, real-child scenarios, ADR-0002, CHANGELOG.

## Risks

- A turn cut by a restart is not re-run (at-most-once); the owner is told.
- A `--dir` not named `keryx` cannot be handed to the child; the service stays off there.
