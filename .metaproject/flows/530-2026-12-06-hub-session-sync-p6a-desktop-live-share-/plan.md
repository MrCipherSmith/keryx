# Implementation Plan

Status: ready

## Approach

The transport is already host-agnostic: `LiveShellShare` talks to a `LiveShellHost`. The terminal
builds its host inline in `src/tui/tui-shell.ts`. The agent server gets its own host; pieces the
terminal computes inline and the agent server also needs are moved next to the transport and used
by both, not copied.

1. Shared pieces (`src/lib/hub-machine/live-shell-share.ts`, additive):
   - `hubApprovalAnswerable(summary, flags)`: the exact-summary eligibility rule now inline in
     `tui-shell.ts` (`hubControls`, the `canAnswer` expression). The terminal calls it; behaviour
     unchanged.
   - Observable state: `LiveShellHost.onState?(state)` with `connecting | shared | lost | off`,
     fired on first success, on a failed poll, on recovery and on close. Terminal notices unchanged.
   - `LiveShellHost.title?()` (default stays `Keryx shell · <id8>`), and an optional config
     directory for `LiveShellShare.open` so the agent server's `shellConfigDir` test seam reaches
     enrollment lookup.
2. Agent server (`src/acp/hub-share.ts`, new; wired in `src/acp/server.ts`):
   - One share per session id, created only by the command. Host: history = the session's
     `history`; busy = `activeTurns.has`; turn id = a UUID minted per `AcpActiveTurn`; preview =
     assistant text of the running turn only (never thought chunks); submit = the same entry a
     Telegram line uses (`handleSessionPrompt` with an origin), refused while busy, opening,
     stopping or without the lease; stop = `cancelTurn`; inspect = phase and the pending approval.
   - State changes go to the client as a session update `_keryx/hub_share`; a turn started from the
     Hub is announced to the client the way a Telegram turn is, so the desktop transcript shows it.
   - Closed on `/remote-control hub off`, session release/teardown, lease loss and server stop.
3. Approval race: generalize `ProjectedDecision` / the race helper to a third source `hub`. In
   `askPermissionFor`, when the session's share is active and the ask is eligible, the pending
   `session/request_permission` is projected to the Hub as an approval with `canAnswer`. A Hub
   `allow` claims the `allow_once` option, `deny` the `reject_once` option; no other option can be
   claimed remotely. The first valid claim settles; a desktop answer closes the Hub projection, a
   Hub answer cancels the desktop request ("settled elsewhere"). An ask that is not eligible is
   shown as local-only (`canAnswer: false`).
4. Command: the `remote-control` runner in `src/acp/shell-command-runners.ts` handles
   `hub on|off|status` through the command host; other arguments keep today's text.
5. Desktop (`apps/desktop/src/session/`): reducer state from `_keryx/hub_share`, one switch and one
   state label in the session header, sending `/remote-control hub on|off` via `_keryx/command`.
6. Tests: see tasks. Integration uses the Hub fixture of `src/hub/remote-v2/*.network.test.ts`
   (a real Hub HTTP server) with a real enrollment in a temporary config directory.

No Hub-side change is planned. `src/hub/**` and `src/session/sync/**` stay untouched.

## State × event matrix (desktop indicator and server share)

| state \ event | switch on | switch off | Hub poll fails | Hub poll succeeds | session released / lease lost | another session selected |
|---|---|---|---|---|---|---|
| off | connecting; error text if the checkout is not enrolled, state stays off | no change | — | — | no change | indicator shows that session's own state |
| connecting | no change (status text) | off | lost | shared | off | same |
| shared | no change | off; Hub advertisement deleted | lost; turn keeps running | no change | off | same |
| lost | no change | off | no change; retried on the poll interval | shared | off | same |

A pending approval while shared: desktop answer first → Hub card closes, a later Hub answer is
rejected; Hub answer first → desktop request is cancelled as settled elsewhere, a later desktop
answer is ignored. Turn cancelled → both close, the call is denied.

## Risks

- `src/acp/server.ts` is large and other phases touch it lightly; keep the wiring small and the
  logic in the new module.
- The approval summary must be the exact action the desktop shows; if the agent server cannot
  produce an exact, bounded, secret-free summary for an ask, that ask is local-only.
- The native desktop app cannot be clicked through here; desktop behaviour is covered by DOM tests.
