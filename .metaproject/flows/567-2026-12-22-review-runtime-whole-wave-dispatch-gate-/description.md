# Review runtime: whole-wave dispatch, gate before final reply, bounded waits, Desktop publish record

## Problem

An audit of 19 Keryx Desktop review sessions (2026-12-22) measured four runtime defects:

1. Reviewers are dispatched one at a time although `keryx review next` hands out 12–23 at once. In one session 36 of 52 spawns were single, 78 minutes went into spawns, and 16 helper subagents only built reviewer payloads.
2. `holdReviewGate` (`src/commands/agent.ts`) runs only after the model has emitted a toolless "paused" summary as its final reply; the operator sees "paused" and then the nudge (about 10 times). A `blocked` plan item also disables plan follow-through while a review package is open.
3. Waits are unbounded: a Desktop permission request (`clientRequests.request`, `src/acp/server.ts`) waited 20.9 h; a verifier spawn under a 360 s timeout ran 130 min because the `reviewerDeadline` pause and the spawn backstop have no absolute cap on paused time.
4. The Desktop publish path shows the card as published while the linked `review.json` has `publications: []`; `receiptPublished` (`publication-guard.ts`) and `desk-run-store.ts` disagree on a url-less receipt.

## Expected outcome

- A `review_dispatch` agent tool and `keryx review next --run` build every reviewer input from the driver and manifest (validated against `reviewer-input.schema.json`, written to `<package>/inputs/`), fill the driver model from the review tier resolver, spawn the whole wave concurrently up to `maxParallel`, save each reply to the driver's `result`, run `reviewNext`, and return `{results, notRun, next}`; one backoff retry for empty/rate-limited, failures never abort siblings. The review-orchestrator skill tells the model to call it once per wave.
- While a managed review package is open, a toolless reply is checked by the gate before it is accepted as final; a blocked plan item does not disable follow-through then; the skill says "paused" is a state keryx writes.
- Desktop permission requests and paused reviewer deadlines have absolute wall-clock caps.
- Desktop publish records the publication in `review.json` idempotently by round and headSha; url-less receipts are judged the same in both places.

## Out of scope

- Fixes already in other PRs: MrCipherSmith/keryx#1729 (oversized body), MrCipherSmith/keryx#1730 (transient provider retry), branch `fix/review-claims-dispatch`, branch `feat/review-round-continuation`.
- The auto-mode waiver policy (operator decision).
