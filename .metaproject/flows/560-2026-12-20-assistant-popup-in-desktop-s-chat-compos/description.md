# Assistant @ popup in Desktop's chat composer (address book slice 3)

Status: accepted
Source: parent session brief (owner decisions 2026-12-20, ADR-0005)

## Problem

The address book (flow 557) and `@project` mentions (flow 558) work, but the owner has to remember and type every handle.
Desktop's assistant chat gives no list of the projects, the requests waiting for an answer, or the running sessions.

## Expected Outcome

With `KERYX_ASSISTANT_ADDRESS_BOOK=1`, typing `@` in the assistant chat's composer opens a popup above the input with
three sections: Projects (filtered by the text after `@`), "Waiting on you" (open requests) and "Running" (live
sessions, each shown with its project's handle). Up/Down moves, Enter or Tab picks, Esc closes, a click picks. A project
or a session inserts `@handle `; a request opens its detail. With the flag off the popup never opens and the chat
behaves as before.

## Outcome criteria

- not measured: behind an off-by-default flag; the slice is judged by its tests and the owner's live trial.

## Out of Scope

- Mentions in project session views (they keep their `@file` popup).
- Desktop autostart (flow 559).
