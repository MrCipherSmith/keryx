# Assistant @project mentions in the chat (address book slice 2)

Status: accepted
Source: parent session brief (owner decisions 2026-12-20, ADR-0005)

## Problem

The address book (flow 557) gives every keryx project on the machine a short `@handle`, but the assistant chat does
not understand one: an `@alpha` in the owner's message is plain text the model has to guess about, the project tools
do not take a handle, projects only the book knows cannot be addressed, and nothing stops the chat from opening a new
project session on its own.

## Expected Outcome

With `KERYX_ASSISTANT_ADDRESS_BOOK=1`, keryx resolves the `@handles` in the owner's own message in code and puts one
note before the line: the project, its live sessions, and what the chat may do (ADR-0005 decision 4: a live session
takes the send; without one, read-only questions go to `keryx_query` and anything else to a card "Open a new session
in <project> and send this?"); an ambiguous handle makes the chat ask; an unknown one may be a person. The project
tools accept `@handle` and list book-only projects. With the flag off nothing changes.

## Outcome criteria

- not measured — behind an off-by-default flag; the slice is judged by its scenario and the owner's live trial.

## Out of Scope

- The Desktop `@` popup (slice 3) and Desktop autostart (flow 559).
- Sends while Desktop is closed (ADR-0002 decision 4).
