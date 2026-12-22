# Implementation Plan

## Approach

Append-only plan notes stored in history (`src/session/plan-notes.ts`).

- before a request, and after every rewrite of the history (prune, compaction), the plan is appended
  when the newest plan note in history does not show it: a new revision, or the note was cut away;
- a stale plan also gets the catch-up reminder, at most once per turn;
- a note is a harness message (`planNote`, `provenance: "harness"`, `injected: true`): not shown by
  transcript replay, not counted as an operator turn, not uploaded to the Team Hub;
- the stored `content` has no control marker. The marker is added when a request is built, so it never
  reaches disk and the marker scrub of a session switch leaves notes unchanged;
- in a request, a note after a user message is merged into a copy of it; any other note is a separate
  user message flagged `requestNote`, which the Anthropic and Gemini adapters fold into the preceding
  user turn;
- a native runtime session now keeps one control marker for its lifetime.

## Decision: stored notes, not notes held beside the history

The first version remembered notes in memory per history array. Review showed that a `/compact` with
nothing to compact and an in-process `/resume` both dropped them. Matching reloaded messages by
timestamp and content was considered and rejected: saving redacts content, a session switch scrubs the
marker out of it, and a message without `ts` gains one on save, so a match is not guaranteed. A stored
message needs no matching. The brief's "never persist into history" constraint was relaxed by the
parent session for this.

## Rejected

Re-attaching the plan to the tail of every request and removing it on the next (the literal brief and
the prior slice): breaks Anthropic preserved thinking and drops OpenAI in-loop reasoning. See
context.md.

## Known limits

- A session restored from the Team Hub has no plan notes; the current plan is appended again.
- After a process restart the control marker is new, so the system instruction and the sent form of
  the notes change. That predates this change.

## State x event matrix

Not applicable: request building, no UI or store state.
