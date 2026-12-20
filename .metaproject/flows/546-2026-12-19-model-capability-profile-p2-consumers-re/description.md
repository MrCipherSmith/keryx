# Model capability profile P2: consumers read the resolved profile

Status: ready
Source: ADR-0001 model profiles (`docs/decisions/model-profiles/ADR-0001-model-capability-profile.md`), Decision section 4 and Rollout row P2.

## Problem

P1 (flow 544) added a layered capability resolver, but no consumer reads it. The rewrite gate, the cost estimate and the agent loop still use their own tables, and the context window has two sources: the live `/models` figure the loop reads and the `model-profiles.json` column that `keryx routing profile set --context` writes and only routing reads.

## Expected Outcome

- The rewrite gate, the cost estimate, the compaction guard, the prune thresholds and the bounded request read the resolved profile.
- One context window source; a live `/models` figure is a `reported` layer of it.
- The old tables are gone.
- Curated rows exist for the verified grok-4.7, DeepSeek and Z.AI GLM-5.3 facts.

## Outcome criteria

- On a later grok, DeepSeek or Z.AI session, the footer cost (where a price is known) shows a cache discount and the rewrite gate uses the curated ratio.

## Out of Scope

- Effort on the wire and per-model default effort (P3), replay and cache routing (P4), probe and `/status` sources (P5), Responses API for grok (P6).
- Moving `REASONING_EFFORT_LEVELS` (waits for P0, PR 1656).
- Modelling the grok 200k price tier or DeepSeek peak pricing.
