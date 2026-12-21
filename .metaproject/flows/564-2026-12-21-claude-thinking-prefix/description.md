# Claude: send no thinking block whose earlier conversation changed

Status: formalized
Source: the owner, 2026-12-21: «Да, исправь чистку истории для Claude отдельным PR»

## Problem

Claude Fable 5.1/5.2, Mythos 5.1/5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5 tie each thinking block to everything
before it: `system`, `tools`, every earlier message and the thinking block before it. When any of it changed, the
request can be refused with a 400 that says the block "is bound to a different conversation", and every later
request of the session with it (Anthropic's page "Prefix checks on thinking blocks", read 2026-12-21).

keryx changes it in normal work: it clears and collapses old tool results while it keeps the newest three rounds'
thinking, rewrites the history in working-memory mode, compacts, rebuilds the instructions and tools on a model
switch or a bus join, and asks for the budget wrap-up without tools.

## Expected Outcome

For a model with the check, a request carries only the thinking blocks whose earlier conversation is unchanged.
Requests to other models stay as they were.

## Outcome criteria

- not measured — no live key was used; the 400 is reproduced against an offline endpoint that runs the documented check.

## Out of Scope

- Keeping the thinking valid by sending changes as mid-conversation system messages, `tool_addition` blocks or
  Anthropic's own compaction and context editing.
- Keeping an Opus 5 block on a switch to Opus 5.5, which could read it: a stored block does not say which model wrote it, so it is left out, and thinking resumes with the next round.
- The same second attempt after a 400 for Claude behind OpenRouter.
