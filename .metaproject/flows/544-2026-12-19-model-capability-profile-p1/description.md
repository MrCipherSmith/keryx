# Model capability profile P1: schema, measured source, family patterns, layered resolver, curated rows mirroring today's tables (ADR-0001 model profiles)

Status: formalized
Source: rollout row P1 of docs/decisions/model-profiles/ADR-0001-model-capability-profile.md (merged to main as 331cce0f3)

## Problem

Per-model knowledge is hardcoded in about a dozen places, each choosing by provider id, host or substring. None can be read or overridden in one place.

## Expected Outcome

One `ModelCapabilityProfile`, resolved per field through session -> operator -> measured -> reported -> curated -> family default -> unknown, with a source on every field. Curated rows reproduce today's behaviour. No consumer changes; requests stay byte-identical.

## Outcome criteria

- P2-P4 can replace each hardcoded table with a read of the profile without changing a request or a cost figure for any provider the code knows today.

## Out of Scope

Changing any consumer (adapters, rewrite gate, context guard, cost estimate, `/status`); new CLI flags on `keryx routing profile set` and `keryx model probe` (P5); researching values the code does not already hold.
