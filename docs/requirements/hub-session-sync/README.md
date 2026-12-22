# Hub session sync, shared metaproject and phone client
Version: 0.3.4

Status: all owner decisions settled (D-1 to D-18 on 2026-12-07, four more on 2026-12-09). Every phase is merged into the package branch `docs/hub-session-sync`, and so is the first round of review fixes. Nothing is released and nothing is merged into `main`. Each phase was its own Flow.

| Phase | Pull request | Merge commit |
|---|---|---|
| P2a client groundwork | 1383 | b38420000 |
| P7 metaproject document kinds | 1384 | f9ddc2c38 |
| P1 Hub storage, personal tokens, routes | 1385 | 35420b185 |
| P4a installable Hub web application | 1386 | 3e3f08b17 |
| P6a desktop live share | 1387 | 9f6f352d7 |
| P2b outbox, sender, commands | 1396 | f6c2e822a |
| P4b Hub web session library | 1397 | effb7f634 |
| P6b Telegram links | 1403 | 8b59cdda0 |
| P5 Web Push | 1406 | 05f6b6386 |
| P3 restore | 1407 | 9fbea44d6 |
| Review round 1 fixes | 1417 to 1423 | — |

Every phase was proven by tests inside one process and by CI. Some criteria also rest on a real-browser script run by hand on one machine (Chrome only); no workflow runs it. Nothing was run against a deployed Hub, a second machine, a real phone, a real push service or real Telegram.

Phase P3 (restore: `keryx sessions list --hub`, `pull`, `share` and `forget`, the "From Hub" group of the session pickers and of the desktop sidebar, the origin note, and the `keryx hub status` sentence): notes and known limits are in specification section 7.3.
Phase P4b (the session library of the Hub web application: list, read-only transcript, visibility control and delete for the owner, and the statement of who can read synced history in the web application) does not deliver the `keryx hub status` sentence (assigned to P3) or a link from a live shell to its stored copy, and AC-32 is not proven in it; see specification section 7.2.
Phase P5 (Web Push: the Hub's key pair, device subscriptions, the sender with its endpoint policy, the triggers with the presence hold-back, and the notifications page of the Hub web application): delivery to a real phone or a real push service and any browser other than Chrome are not proven; see specification section 9.2 and the implementation plan.
Phase P6b (Telegram links to the session on the Hub, and the link from a live share to its stored session) delivers AC-25 and proves AC-32 by tests inside one process (the real sync and live-share clients against a Hub in the test process; no interactive shell process and no deployed Hub). The link is `<hub base>/?project=<id>&view=library&synced=<id>`; it carries no secret, and reading the session still needs sign-in on the Hub. The local `keryx serve` writes it into the status notes of the session's topic and sends one note when it appears or changes, unless a status note written at that moment already carries it. No run against real Telegram was made; see specification section 9.3.

## Purpose

Make an always-on Team Hub the place where Keryx clients keep a restorable copy
of their sessions and of the project's shared metaproject knowledge, and give
the operator a simple phone client for sessions that run in `keryx shell` and
the desktop app.

The Hub stores and shares. It does not execute agents, and it does not become
the owner of a running session: the local session store stays the only writer.
A session copied to the Hub can be opened on any other client as a new local
session that carries the conversation context.

## Documents

- [Product requirements](prd.md)
- [Specification and acceptance criteria](specification.md)
- [Implementation plan](implementation-plan.md)
- [Wire protocol](protocol.md)
- [Decisions and evidence](brainstorm.md)

## Scope

- Session sync: a client uploads the history of an interactive session to the
  Hub when a turn completes; another client downloads it and continues in a new local session.
- Ownership and visibility of synced sessions: private to the author by
  default, shared with the project by an explicit action.
- Shared metaproject: more `.metaproject` document kinds travel through the
  existing Hub import and context sync.
- Phone client: the Hub web application installable as a PWA with Web Push,
  and links from the existing Telegram messages into it.

## Non-goals

- Running agents on the Hub, or a Hub-side queue of work for an offline machine.
- Two machines writing to one session, live co-editing, or merge of histories.
- Transfer of uncommitted workspace changes, rewind snapshots, slate, or any
  reasoning — neither its visible text nor the provider's opaque replay data.
- A native or store-distributed mobile application, or a terminal emulator on
  the phone.
- End-to-end encryption of synced sessions. The Hub operator can read stored
  history; the package states this instead of hiding it.

## Related modules

- [Full headless remote sessions](../hub-remote-sessions/README.md) — the
  machine channel, live shell sharing and the Hub web session views this
  package builds on.
- [Hub context watch](../hub-context-watch/README.md) — incremental context
  sync reused for the new document kinds.
- [Keryx Remote Entry](../keryx-remote-entry/prd.md) — `keryx serve` and the
  Telegram transport.
- [Slate](../slate/README.md) — the rule that a fork never carries slate.
- [Keryx Desktop App](../keryx-desktop-app/README.md) and
  [Desktop Client](../keryx-desktop-client/README.md).
