# Hub session sync P2a: client groundwork (turn signal, upload serializer, prefix digest, sync state)

Status: formalized
Source: program phase P2a of `docs/requirements/hub-session-sync/` (specification sections 2, 3.2, 4, 5.1, 5.2)

## Problem

The session store has no turn boundary: `persistHistory` runs on every history change, including
streamed assistant text, so a later Hub uploader has nothing safe to subscribe to. There is also no
code that produces the subset of a session that specification 5.1 allows to leave the machine, no
timestamp-independent line form to decide "append vs replace", and no client-side sync state.

## Expected Outcome

Client-side building blocks with no network code, all under `src/session/sync/`:

1. a turn-completed / session-finalized notification emitted by the readline shell, the full-screen
   shell and the shell-profile agent server, observing only;
2. an upload serializer for one session directory, following specification 5.1;
3. a canonical per-line form without the write timestamp and a rolling prefix digest;
4. the per-session sync state file and the per-installation identifier (helpers only);
5. a reusable fixture session builder for AC-7 of the specification.

## Outcome criteria

- not measured — groundwork phase; the user-visible outcome arrives with the uploader (P2b).

## Out of Scope

`src/hub/**`, any network code, the outbox sender, commands, pickers, UI, any change to session file
formats or to the store's write path.
