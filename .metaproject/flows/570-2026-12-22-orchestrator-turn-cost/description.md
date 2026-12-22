# Orchestrator turn cost: measure every step and move mechanical turns into code

Status: draft, waiting for the owner to accept the criteria
Source: owner request (origin: human-request)

## Problem

`review-orchestrator` and `flow-orchestrator` are the most used skills, and nobody can say which of their steps cost what. A probe over the local transcripts of the last 21 days (this repository, 2026-12-22; see `context.md`) shows where the spend goes:

- About 80% of an orchestrator session's spend is re-reading its own context: the median context is 400k+ tokens, and every turn pays for it again. One turn costs about 54–57k input-token equivalents, whatever it does.
- 80–83% of orchestrator turns make at most one tool call. So the price of a step is the number of turns it takes, not the size of its output.
- Their subagents cost about as much as the main sessions together. A reviewer starts at about 59k tokens (33% of its spend), and 67% of the source tokens reviewers read are a file another reviewer of the same session already read.

Shortening skill text alone will not fix this: reading `review-orchestrator/SKILL*.md` is under 1% of the spend.

## Expected Outcome

- `keryx skills cost <skill>` reads finished runs of a skill and prints each step with its turns, its share of spend and a verdict: `code` (mechanical, no judgment), `batch` (belongs in the same turn as its neighbour), `ai` (judgment).
- The verdicts come from code, not from a model. The command only reads.
- For each of the two orchestrators, the mechanical steps the owner approves become one command or one batched turn, and a second measurement shows the effect.
- The same report for the subagent skills is delivered as the input of the next flow.

## Outcome criteria

- Источник: owner, Claude session in keryx, 2026-12-22: «И я бы использовал подход для review-orchestrator и flow-orchestrator поскольу это самые частые скилы, и далее их скилы сабагентов»
- Эффект (формализация агента): a review round and a flow run take fewer orchestrator turns for the same work, with no loss of findings or gates.
- Как наблюдать (предложение агента): `keryx skills cost` before and after, on comparable runs: turns per round and spend per round.

## Out of Scope

- Changing the subagent skills (reviewers, `task-implementer`): the next flow, from this flow's report.
- Whole-wave reviewer dispatch: flow 567 does it. This flow measures it and builds on it.
- Head-moved passes (flow 566) and the reviewer context pack (flow 443).
- Any automatic edit of a skill: a person approves each change.
- Transcripts of hosts other than Claude Code. The reader has a seam for them; keryx shell sessions are the next adapter.
