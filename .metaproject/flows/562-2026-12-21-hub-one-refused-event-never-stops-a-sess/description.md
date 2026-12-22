# Hub: one refused event never stops a session's stream or the machine

## Intent

An event of a session or a run that the Hub cannot apply stops nothing else: the machine stays online, other sessions keep
working, and the one session or run that lost something says so with a reason an operator can read.

## Problem

The Hub answered an event it could not apply with an error frame and no acknowledgement. The machine keeps every event until it
is acknowledged, so the event was sent again after every reconnect and refused again. Events after it were refused as a gap.
After a dropped connection the bridge waits until every stream is empty before it takes work, so one refused event kept the whole
machine offline, its other sessions included. Neither a Hub restart nor a daemon restart ended it.

Two ordinary operations produced such an event:

1. A card answer the host refuses (the session moved on, the lease or the card ran out) is recorded as the outcome of a command
   called `confirmation`, which no catalogue has.
2. `/new`, `/clear`, `/sessions resume` and closing a session while a workspace command waits on its card close the source session
   without ending the command's run. The Hub refuses the closed state because that run looks unresolved.

## Goal

- The Hub applies what it can, keeps a record of what it cannot, and acknowledges both. A gap and a replay with changed content
  stay refused without an acknowledgement.
- A machine that is already stuck comes back once the Hub is updated, with no edit of its ledger.
- The host no longer records the two events above, and frees the waiting command's run and its slot.
- Every other event a host or a bridge can send is checked for the same shape.

## Out of scope

The 100-item queue page, a refused resume that keeps the session's slot, receipts lost past the 60 s deadline, model profiles.
