# Hub session sync P6a: desktop live share to the Hub

Status: formalized
Source: phase P6 of `docs/requirements/hub-session-sync/` (specification 9.1, 9.3, AC-24; implementation plan P6 note, V11)

## Problem

A session of the terminal shell can be shared live to the Team Hub by an explicit opt-in
(`/remote-control hub on`): it appears in the Hub live list and accepts a message, stop and an
approval answer from the Hub web application. A desktop session, served by the shell-profile agent
server (`keryx acp --profile shell`), has no such share, so it cannot be followed or answered from
the phone client the program builds.

## Expected Outcome

The shell-profile agent server offers the same opt-in live share, through the terminal's own
transport and protocol (`src/lib/hub-machine/live-shell-share.ts`, `src/remote-control/live-shell.ts`).
Off by default, switched per session by `/remote-control hub on|off|status` through `_keryx/command`,
ended with the session. A remote approval answer settles the same pending permission request the
desktop shows, as allow-once or deny only; whichever side answers first wins and the other is closed.
The desktop client shows a switch and a state (off / connecting / shared / lost). A lost Hub
connection never blocks or fails a turn.

## Outcome criteria

- A desktop session shared with the Hub is listed by a real Hub process, takes a message and an
  approval answer from the Hub's human routes, and the terminal share and desktop session load
  behave as before.

## Out of Scope

Telegram links, Web Push, session sync upload, anything under `src/session/sync/`, a new Hub
command for answering questions (the terminal share has none: a question is answered locally and the
Hub shows "waiting for input"), model selection and command invocation from the Hub for desktop
sessions unless they fall out of the shared host for free.
