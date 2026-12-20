# Assistant v2 P2 slice 5: Desktop catch-up from the registry and the Allowed/Denied label

Status: formalized
Source: parent session task (assistant v2 program, ADR-0001 request registry)

## Problem

1. A Desktop card closes only on the live `_keryx/request` update. A view that was not attached when its record
   settled (the assistant chat handed to another view, a snapshot of pending requests replayed after the close) keeps
   a card for a request that is no longer open.
2. A permission allowed in Desktop reads "Answered in Keryx Desktop" on the Telegram card (live test 2026-12-20), and
   a Telegram press that wins the broker after the session settled the record with a deny still reads "Allowed".

## Expected Outcome

- Desktop asks keryx (`_keryx/requests`) for the state of the requests behind its open cards after an attach or a
  load, and drops the settled ones the way a live `_keryx/request` drops them.
- A permission record carries the decision (allow / deny); the Telegram card reads "Allowed in …" / "Denied in …".
- A late Telegram win whose record was settled elsewhere is corrected to the record's words.
- `raceProjectedApproval` records the Desktop outcome after its claim, so an unused Desktop answer is not recorded
  as answered.

## Outcome criteria

- not measured — behavior is verified by unit and scenario tests; a live Desktop/Telegram run is not available here.

## Out of Scope

- Rendering the card queue from `_keryx/request` (ADR next slice), cross-process events (P3), removing v1 paths.
