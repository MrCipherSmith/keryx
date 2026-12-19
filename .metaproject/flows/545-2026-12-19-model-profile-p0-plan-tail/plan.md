# Implementation Plan

## Approach

Append-only, request-only plan notes (`src/session/plan-notes.ts`), held in memory per history array
and anchored to the message that was last when the note was first sent:

- a note is added at the tail only when the newest note that survives in the history differs from the
  current snapshot (new revision, stale note, or the carrying message was pruned or compacted away);
- once added, it is re-sent at the same place, so earlier messages stay byte-identical;
- history is never changed and nothing is persisted;
- anchor is a user message: the note is merged into a copy of it; any other anchor: a separate user
  message flagged `requestNote`, which the Anthropic and Gemini adapters fold into the preceding
  user turn.

## Rejected

Re-attaching the plan to the tail of every request and removing it on the next (the literal brief and
the prior slice): breaks Anthropic preserved thinking and drops OpenAI in-loop reasoning. See
context.md.

## Known limits

The notes live in memory. After a process restart an earlier note is not re-sent; the current plan is
appended at the tail again.

## State x event matrix

Not applicable: request building, no UI or store state.
