# Hub session sync P2b: session uploader (outbox, sender, sessions sync, modes, personal token, limits and deletion reactions)

Status: formalized
Source: phase P2b of `docs/requirements/hub-session-sync/implementation-plan.md` (owner decision D-17: each phase is its own pull request into `docs/hub-session-sync`)

## Problem

The Hub can store synced sessions (P1, `src/hub/session-sync/`) and the client can
state turn boundaries and serialize a session for upload (P2a, `src/session/sync/`),
but nothing connects them: no local session reaches the Hub. A person who works in
`keryx shell` or the desktop app has no copy of the conversation outside the machine.

## Expected Outcome

- A checkout bound to a Hub project carries a session-sync mode `off` (default),
  `manual` or `auto`.
- In `auto`, every completed turn and every session finalization of an interactive
  session records the session in a per-installation outbox and returns; a background
  sender drains the outbox against the P1 routes with append / replace / context
  uploads, idempotent operation ids, backoff, and resume after a restart.
- `keryx sessions sync [<id>]` sends pending history now and prints a per-session result.
- The person's identity is a personal token read from the environment variable the
  binding names; it is never written to disk, logs or output. A missing, shared,
  revoked or under-scoped token is a visible reason, not a silent stop.
- Hub limits, Hub- or project-disabled sync and deletion of the Hub copy each stop
  syncing for that session with a visible reason; nothing is truncated, and a deleted
  session is never recreated.
- `keryx sessions list` shows the sync state of each session, and the shell and the
  desktop app state it where the specification asks for an indicator.
- The client and the Hub compute identical digests for the same lines, proven by one
  fixture set consumed by both sides.

## Outcome criteria

- After a turn in a checkout with mode `auto`, the Hub holds every archive line and
  the current context of the session; after a Hub outage the missed history arrives
  without duplicates (specification AC-2, AC-3).

## Out of Scope

- Restore from the Hub, `sessions list --hub`, `sessions pull`, `sessions share`,
  `sessions forget`, the "From Hub" picker group (P3).
- The Hub web session library (P4b), Web Push (P5), Telegram links (P6b).
- Any change to the Hub storage or routes beyond what a defect found by the shared
  digest vectors requires.
- A session-host daemon or Hub-side execution (owner decision D-1).
