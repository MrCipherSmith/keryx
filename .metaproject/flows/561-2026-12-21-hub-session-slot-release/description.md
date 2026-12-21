# Hub releases a held session slot and run

Status: formalized
Source: agent finding, flow 550 review round 8 (verifier reports with rerunnable probes); the owner decided to start the work.

## Problem

The Hub keeps one pending slot per session. While an accepted operation waits for the machine's answer, every other change
gets 409 session-busy. Four proved cases leave that slot, or a run, held for good:

1. The machine's refusal receipt is lost, or a delivered command never reached the machine. Reconnects and restarts do not help.
2. A start-turn or workspace command refused after its deadline leaves its run `unknown`: it blocks the session's close.
3. A refused resume (another session holds the checkout) keeps the slot, also after the other session closes.
4. The machine looks a queued item up only in the first 100 items ever queued, so item 101 never runs and holds the slot.

Also `release-expired-idle` answers success on such a session and then the reconnect ends in a replay gap: the machine goes offline.

## Expected Outcome

After each sequence the session is usable again without unpairing the machine, and the operator reads the truth: applied,
not applied, or not known. The Hub never frees the slot and never sends work again while the first command may still take effect.

## Outcome criteria

- Effect: no proved sequence leaves a session blocked for good; an uncertain effect is said to be uncertain.
- How to observe: the network tests of this flow drive the real Hub, bridge and native host through each sequence.

## Out of Scope

- The Hub refusing an event it cannot apply and the machine's offline state after it (parallel work on `hub-event-wedge`).
- What happens to a queue item after a refused admission (the parent branch owns it).
