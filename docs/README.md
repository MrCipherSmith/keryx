# Documentation

This directory separates documentation by purpose so current behavior, product
intent, implementation plans, and release evidence do not get mixed together.

## Current behavior

The user documentation lives in [`docs/docs/`](docs/index.md) and is published
as a site. It is grouped by what a reader works with: Desktop, the metaproject,
the shell, the CLI, and the Team Hub, plus guides that cross them.

- [Documentation index](docs/index.md) — every page, by section.
- [Install and first run](docs/onboarding.md) — from nothing to a working project.
- [How the parts fit together](docs/concepts.md) — the terms the other pages use.
- [Notes for editors](docs/README.md) — where a page goes and how to check it.

## Product intent

- [Requirements roadmap](requirements/roadmap.md) — requirements packages and
  their verified implementation state.
- [Managed Review Feedback Loop](requirements/managed-review-feedback-loop/README.md)
  — requirements and contracts for managed review packages.
- [Keryx Memory Reliability](requirements/keryx-memory-reliability/README.md)
  — corrective requirements and implementation tracking for side-effect-free
  recall, accepted-only agent influence, durable lifecycle, and generated data.

## Plans and reports

- [Shared Agent Context Improvements Program](requirements/shared-agent-context-improvements-program/README.md)
  — dependency-ordered implementation waves for twelve SAC improvement
  packages, with copy-ready phase prompts, evidence gates, rollback, and a
  live progress/statistics dashboard.
- [Keryx Improvements 1 — SAC, memory, and orchestration analysis](analysis/keryx-improvements-1/2026-08-14/report/en/report.md)
  — integrated audit of Shared Agent Context and its Context Operations, Flow,
  Harness/session, MCP, Security, knowledge-owner, worktree, and policy seams;
  includes twelve independently deliverable future requirement packages.
- [Implementation plans](plans/) — bounded plans that may become cleanup
  candidates after their acceptance criteria are implemented and verified.
- [Release readiness — 2026-07-10](report/release-readiness-2026-07-10/release-readiness.md)
  — verification results, release blockers, and the prioritized cleanup plan.
- [Implementation spec](report/release-readiness-2026-07-10/implementation-spec.md)
  — approved scope and acceptance criteria for this documentation pass.

## Documentation policy

- Repository documentation is English-only.
- `docs/docs/` describes current behavior and must be verified against source or
  live CLI help.
- `docs/requirements/` describes intended behavior and must label implementation
  status explicitly.
- Generated `.metaproject` artifacts are refreshed through the project CLI; raw
  and reproducible outputs remain ignored according to the managed `.gitignore`
  policy.
