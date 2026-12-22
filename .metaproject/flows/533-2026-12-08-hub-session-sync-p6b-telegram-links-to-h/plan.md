# Plan

## Part A — live share carries the stored session identifier (AC-32)

1. Contract (`src/remote-control/live-shell.ts`): `LiveShellUpdate` and
   `LiveShellSummary` gain optional `syncedSessionId`; a third capability
   header announces that the Hub accepts it.
2. Client transport: `LiveShellHost` gains an optional reader of the stored copy
   (`hubUrl`, project id, session id). On every poll the transport sends the
   identifier only when the Hub has announced the capability and the stored
   copy's Hub address and project equal the share's own registration (trailing
   slash ignored). Never sent to a Hub that did not announce it.
3. One helper in `src/session/sync` answers "the stored copy of this session
   directory" (absent state, or a copy the Hub deleted: none). The terminal and
   the desktop share both call it; the god-file edit is the one host member.
4. Hub: `parseUpdate` accepts the field (identifier pattern), the shell record
   keeps it, and a human read returns it only when that reader could read the
   stored session through the library (same project, not deleted, owner or
   `project` visibility). Otherwise the field is absent, so the live list never
   reveals that a private stored session exists.
5. Web: the live shell view shows "Open in library" when the field is present.
6. End-to-end Hub HTTP test for AC-32, new name, in
   `src/hub/session-sync/`.

Rejected: putting the identifier into the summary unfiltered (leaks existence
of private sessions); a Hub-side lookup by origin key (the share names no
person or installation, so the Hub cannot derive it); persisting live shares
(the Hub stays a store of sessions, not of live state).

## Part B — Telegram link (AC-25)

1. A pure builder in `src/session/sync` turns a stored copy into the library
   address. It refuses a base that is not http(s), has user info, a query or a
   fragment; the result has exactly the keys `project`, `view`, `synced`.
2. `RemoteClientOptions` gains an optional reader of the current link; the
   client sends `hubLink` (a string, or `null` for "none") with `register` and
   every `heartbeat`. An absent key means "not stated" (an older shell) and
   changes nothing.
3. The serve validates the reported value again (it does not trust the shell:
   http(s), no user info, no fragment, only the three query keys, bounded
   length) and keeps it on the session record. An invalid value is dropped and
   treated as none.
4. Messages. The serve appends one line, `[Open on the Hub](<address>)`, to the
   status notes it writes for that session's topic (remote control on,
   attached, available again, unavailable, archived), and sends one note when
   the link first appears or changes ("Session history on the Hub: …").
   Replies, approval cards, prompts and reminders are unchanged.
5. Terminal and desktop wiring pass the reader built from the live session's
   directory.

Why not on every reply: the reply text is the agent's answer and many
contracts pin it byte for byte; a link under each answer is noise on a phone.
The archive note is the last message of a closed topic, which is where a
reader goes from Telegram to the library. Reversible: one function decides
which notes carry the line.

## State × event matrix (serve record `hubLink`)

| state \ event | heartbeat/register with a valid link | with `null` | key absent | invalid value |
|---|---|---|---|---|
| none | store; one "Session history on the Hub" note | no change | no change | no change, nothing sent |
| link L | same L: nothing; other L2: store, one note with L2 | clear; later notes carry no link | keep L | clear, nothing sent |

Serve restart: the record is persisted with its link, so the same link is not
announced twice. Session switch with the topic kept: the shell reports the new
session's link (or `null`), handled by the row above.

Web live shell view: `syncedSessionId` present → button shown; absent → not
rendered; the value follows each list/detail read, nothing is cached apart.

## Decisions taken where the specification was silent

- D-a: which messages carry the link (above).
- D-b: no link for a live share without a stored copy.
- D-c: a copy the Hub deleted gives no link and no identifier on the share.
- D-d: the identifier on a live shell is filtered per reader.
- D-e: the link is a text link in the message, not a URL button (the keyboard
  types and every keyboard lookup in the tests assume callback buttons).

## Verification

Tests first per criterion; each must fail without the implementation. Whole
project `bun run typecheck`, `bun run lint`, related tests, web build check.
