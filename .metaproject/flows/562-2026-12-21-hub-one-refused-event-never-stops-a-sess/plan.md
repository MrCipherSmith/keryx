# Plan

## Rule

| Event | Answer |
|---|---|
| not owned by the machine, a real gap, a replay with changed content | error, no acknowledgement (unchanged) |
| already stored with the same content | acknowledgement (unchanged) |
| applied | acknowledgement |
| owned, next in order, but refused by a rule of its kind | rolled back, stored, listed with its reason, error **and** acknowledgement |
| an internal fault or a busy database | error, no acknowledgement (it can succeed later) |

## What a refused event leaves

| Refused event | Hub record |
|---|---|
| `session-state` | session `recovery-required` with the reason until the machine's next accepted state |
| `closed` while a run is genuinely unresolved | same, and the session becomes closed when the run is resolved |
| any other session event | the reason is listed, the session is `recovery-required` until the next accepted state (a closed one stays closed), its operation fails `recovery-required`, a run it names gets an incident |
| run `state` | run `unknown` with an incident; a terminal run keeps its state and gets the incident |
| run log, approval | event kept without effect, incident |

## Known harmless: accepted

| Event | Why |
|---|---|
| `command-outcome` of `confirmation`, `rejected` | the machine says the answer changed nothing: the confirm operation is rejected and the slot freed |
| `closed` while runs only wait on their card | the host is closed, so the card can never be allowed: the Hub ends the run `rejected` |
| run `cancelling` before the run started | the run still waits; `cancelRequested` already says it |
| run events after a delivery that expired unanswered (`unknown`, no event seen) | the machine's own events are the missing evidence |
| a card or an approval that arrives after its deadline | kept, already expired, never answerable |
| local release after a reconnect | same ledger, directly after `closed`; the connection number proves nothing |

## Machine and host

- `withdrawExecutions` before every `closed`, on a controller change, on a plan or mode change, and on a cancel of a waiting run.
- The `apply` wrapper emits no `confirmation` outcome; the receipt carries a known refusal code.
- On connect the bridge frees the slot of a run the Hub shows rejected and this computer never started.

## Order

Failing tests, Hub, host and bridge, the audit of the remaining events, review, PR.
