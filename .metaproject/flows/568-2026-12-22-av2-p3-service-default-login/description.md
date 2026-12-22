# Assistant service on by default, start-at-login switch in Desktop (assistant v2 P3 rest)

Status: active
Source: assistant v2 program, P3 (docs/requirements/assistant-v2/prd.md on origin/docs/assistant-v2)

## Problem

The assistant service (background process that hosts the chat) is behind `switches.service`, off by default, and Keryx Desktop's own "start the assistant when the app opens" switch is off by default. The login unit (`keryx assistant autostart on`) exists only in the CLI.

## Expected Outcome

`switches.service` defaults to on (still switchable off). Desktop's launch switch defaults to on (a stored off stays off). Settings → Assistant → Launch has a "Start the assistant when you log in" switch that installs or removes the login unit through the bundled CLI and shows what the system holds.

## Outcome criteria

- not measured: a real login and a systemd host are not available to this lane; reported as unverified.

## Out of Scope

Roles split part 2 (needs the hub bot), the 24 h soak, touching this machine's real assistant config or launchd.
