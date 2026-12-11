# Hub session sync P1: personal tokens, synced-session storage, routes and wire contract

## Problem

The Hub is to become the store for restorable agent-session history
(`docs/requirements/hub-session-sync/`). Nothing on the Hub can hold a synced
session today, and a command-line client cannot prove which person it acts for:
the only bearer credentials are the shared bootstrap tokens and agent tokens.

## Expected outcome

The Hub server side of session sync exists and is proven by tests:

1. A person signed in to the Hub web application under a per-person sign-in
   creates, names, lists and revokes personal tokens, in the API and on a small
   page of the web application. A token resolves to that person's principal.
2. The Hub stores synced sessions, archive entries and context generations in
   new tables added by an additive migration, and serves create, append,
   replace, context upload, list, download, visibility change and delete, with
   idempotency, stale-expectation rejection, a rolling prefix digest, size
   limits, retention and an administrator switch.
3. Ownership and visibility are enforced on every route.
4. The wire contract is one module client code can import without the server,
   described in `docs/requirements/hub-session-sync/protocol.md`.

## Out of scope

- The client: turn-completed signal, outbox, sender, serializer, restore,
  commands, pickers (`src/session`, `src/commands`, `src/tui`, `src/acp`).
- The Hub web session library, the installable web application, push.
- Document kinds and import (`src/hub/connector.ts`, kinds in
  `src/hub/contracts.ts`).
- Any deployment, merge or release.
