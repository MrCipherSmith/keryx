# Implementation Plan

Status: ready

## Approach

Resolve inside the agent loop, not in each host: a small module `src/harness/routing/session-capability.ts` loads the profile for `deps.providerId` / `deps.modelId` with the host's live window as the `reported` layer, cached per deps object and keyed by provider, model and live window. `agentContextWindow` returns the resolved window, so every host (TUI, readline, ACP, trigger, subagent, review agents) gets the same source with a small `agent.ts` edit. Rejected: resolving in each host's setup (easy to miss a host, and more `agent.ts`-adjacent edits while PR 1656 is open).

`cachedPriceRatio(profile)` stays pure in `rewrite-gate.ts` (`rewriteGateReadRatio(profile) ?? 0.5`). `estimateTaskCostUsd` takes the capability profile.

## Steps

1. Cost estimate and its callers (independent of 2).
2. Context window, compaction point, prune thresholds, rewrite gate, `/status` row.
3. Curated test updates and curated rows for the verified facts (after 1 and 2).
4. Review, merge origin/main, PR.

## State x event matrix

| state \ event | request built | live probe resolves | model switch |
|---|---|---|---|
| window known only from the profile | compaction and prune use the profile window | live figure replaces a curated or stored reported one; operator and measured still win | resolved again for the new model |
| operator window set | operator figure used | unchanged | resolved again |
| live probe pending, no profile window | unknown: no compaction, default prune thresholds | live figure used from the next request | new probe |
| unknown everywhere | as today: no compaction, default prune thresholds | stays unknown when the probe reports none | no change |
| profile store unreadable | live figure and 0.85 | same | same |

## Risks

- A curated window now arms compaction for models that never compacted (Anthropic, OpenAI, Gemini curated ids): intended by the ADR, listed in the PR.
- PR 1656 edits `agent.ts`; keep edits local and merge origin/main before the PR.
