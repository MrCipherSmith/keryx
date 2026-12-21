# Implementation Plan

Status: approved by the brief

## Approach

- Refused resume: the host names the cause of every resume refusal decided before the session was reopened; the Hub already settles
  a refusal with a cause. A failure after the reopen keeps the fence.
- Queue lookup: one host read of a queue item by identity replaces the search of the first page.
- Lost answer: after a (re)connect the Hub asks the machine again about delivered commands that expired without an answer, with the same
  immutable frame. The machine answers from its ledger, or refuses it as expired before any effect. Nothing is executed again.
- Run left unknown: an exact refusal of the command that started the run ends the run.
- `release-expired-idle`: refuses while the Hub would not accept the release.

## State x event matrix (the session slot)

| state \ event | machine answers | connection lost, then back | deadline passes |
|---|---|---|---|
| pending, not delivered | n/a | delivered again | not applied, slot free (as today) |
| pending, delivered | settled by the answer | delivered again; the ledger answers or the first copy is claimed | effect not known, slot held |
| expired, delivered | settled by the answer | asked again; slot free on a refusal, applied on a receipt | slot held |
| answered "effect not known" | n/a | slot held | slot held until the documented recovery step |

## Risks

- Asking again must never start work: the machine's deadline check, the Hub's authorization check and the serial pump each prevent it.
- The parent branch edits `queue-retry.ts`, `queue.ts`, the start-turn receipt and card handling: changes there stay small.
