# Model profile P0: move the execution plan out of the system prompt

Status: in progress
Source: ADR docs/decisions/model-profiles/ADR-0001-model-capability-profile.md, rollout row P0

## Problem

`runAgentTurnCore` appends the execution-plan snapshot to the system instruction on every round.
Any plan revision therefore changes byte 0 of the request and the server-side prefix cache is lost
for the rest of the history (grok-4.7 session: about 2.3 M history tokens over 31 rounds).

## Expected Outcome

The system instruction no longer carries the plan. The plan travels as a request-only note at the
tail of the messages, is never written into history, and a plan revision leaves the system
instruction and every earlier request message byte-identical.

## Outcome criteria

- Each round's request messages are a prefix of the next round's, across a plan revision.

## Out of Scope

The capability profile (P1..P6), prompt cache key routing, reasoning replay presets, and the image
input work found in the shared checkout.
