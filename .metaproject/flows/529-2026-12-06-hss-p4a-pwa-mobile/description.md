# Hub session sync P4a: installable Hub web app and mobile layouts for live remote sessions

Status: formalized 2026-12-07
Source: program "Hub session sync, shared metaproject and phone client",
`docs/requirements/hub-session-sync/` (specification 9.1, 11; implementation
plan P4 note and V9; decision D-1).

## Problem

The phone client of the program is the existing Hub web application, made
installable and usable on a phone (D-1). Today the Hub serves no web manifest
and no service worker, the live remote-session views have never been held to a
375 px contract with usable touch targets, and nothing in the product states
who can read session data the Hub holds.

Phase P4 is split. P4a (this flow) is the part that does not need the P1
synced-session routes. P4b adds the session library later.

## Expected Outcome

- The Hub serves a web manifest, icons and a service worker for the existing
  web application, and a browser installability check passes.
- The service worker keeps the application shell only. No API response and no
  session content is ever written to a cache; a new deployment replaces the
  cached shell.
- At 375 px the existing live remote-session views complete: session list,
  transcript, send a message, stop, answer an approval (allow once / deny),
  with no horizontal overflow and usable touch targets.
- The web application has a place that states who can read session data held
  by the Hub, including the Hub operator.
- Desktop-width behaviour of live remote sessions, live shell share and the
  context view is unchanged.

## Outcome criteria

- not measured — the outcome is the owner trial on a physical phone (V12),
  which this flow does not run.

## Out of Scope

- Synced-session library, visibility controls, read-only synced transcript
  (P4b, AC-31, AC-32).
- Web Push (P5), desktop live share and Telegram links (P6).
- Anything that needs the P1 routes; any change under `src/session/sync/`.
- New parallel mobile screens: the existing views are fixed, not replaced.
- A trial on a physical phone.
