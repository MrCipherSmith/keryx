# Hub session sync P4b: session library and visibility control in the Hub web application

Status: formalized
Source: phase P4b of `docs/requirements/hub-session-sync/implementation-plan.md` (specification 0.3.1, sections 6, 7, 9.1; criteria AC-26, AC-31, AC-32)

## Problem

Phase P1 gave the Hub storage and routes for synced sessions, and P2 uploads them, but the Hub web
application has no page that shows them. A person on a phone or in a browser cannot see which of
their sessions the Hub stores, read one, share it with the project, take it back, or delete it. The
product also does not yet say in the web application who can read synced history.

## Expected Outcome

- A signed-in principal sees, per project, the synced sessions the Hub lets them see: their own and
  the `project`-visible ones.
- Opening one shows its read-only transcript from the Hub archive. There is no composer and no
  control that changes history.
- Only the owner sees and can use the visibility control (`private` / `project`) and delete. The Hub
  refuses everyone else; the page does not rely on hiding controls.
- A session that was shared live stays readable here after the live share ended, because the
  library reads Hub storage and not the live list.
- The web application states who can read synced history, including whoever runs the Hub, and that
  it is stored without application-level encryption.
- Everything works at 375 px and 320 px with the touch sizing P4a introduced. Offline, the page
  shows a connection error with a retry and nothing of a session is kept on the device.

## Outcome criteria

- not measured — a storage reader for a feature whose upload side (P2b) is merged into the package branch but not released; there is
  no usage to observe before the owner trial (V12).

## Out of Scope

- Restore (`sessions pull`), the "From Hub" picker and the sharing commands of the CLI (P3).
- Web Push (P5), Telegram links (P6b).
- Any Hub route, storage or authorization change. The P1 routes are used as they are.
- `keryx hub status` text (specification section 6, last item): it lives in `src/commands`, outside
  this phase's paths. It is assigned to phase P3 (decision of the program session, 2026-12-08).
- A link from a live shell to its stored copy: the live-shell summary carries no session identifier
  to match on (`src/remote-control/live-shell.ts` `LiveShellSummary`).
- The carried `apps/hub-web` items: the `src/review/board-badges.ts` typecheck failure and the stale
  `browser-journeys.e2e.mjs`.
