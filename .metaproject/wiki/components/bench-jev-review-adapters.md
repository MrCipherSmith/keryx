# Module bench/jev-review/adapters

Version: 1.0.0
Type: component
Status: accepted

## Summary

`bench/jev-review/adapters` groups 7 file(s). Depends on `bench/jev-review`. Exposes 3 public symbol(s).

## Overview

`bench/jev-review/adapters` holds one adapter per component that the jev-review benchmark runs. Two real adapters cover CI triage and review conformance. Each reports a `without-jev` baseline arm and a `with-jev` arm that runs the real CLI. Three placeholders report themselves unavailable for components that have not landed. The registry sets the order of components in the report.

## How it works

The module is flat: `registry.ts`, `ci-triage.ts`, `review-conform.ts` and `not-available.ts`. Tests are `registry.test.ts`, `ci-triage.test.ts` and `review-conform.test.ts`. All adapters implement the `ComponentAdapter` interface imported from `../types`. Each has an `id`, an `available` flag and a `run(arm, ctx)` method that returns a `ComponentResult`.

`registry.ts` exports `registerAdapters()`, which returns five adapters in report display order: `ciTriageAdapter()` and `reviewConformAdapter()` first, then the three placeholders. `run.ts` imports this function.

`ci-triage.ts` and `review-conform.ts` are the two real adapters. They differ in how they reach Jev:

- `ci-triage.ts` (`ciTriageAdapter`) uses a synthetic `without-jev` comparator. It flags every case in the eval manifest as a real regression, the conservative escalate-everything default, and scores that against the truth labels in the manifest (`CI_TRIAGE_EVAL_MANIFEST`). The `with-jev` arm spawns `bun` against the CLI in the current worktree, running `review ci-triage --eval` with `--json` and, only when live, `--live`. Offline runs replay committed fixtures, and they inject a placeholder `OPENROUTER_API_KEY` so they never depend on the ambient credential.
- `review-conform.ts` (`reviewConformAdapter`) runs `review conform` against committed fixtures in both arms, because the command has no `--live` flag. It runs from `bench/jev-review/fixtures/conform-project`, a separate project that enables the conformance flag, so the flag is not enabled for the whole repository. The `without-jev` arm sets `flagged: false` on every clause, and its note records that the clauses are `not-evaluated` by construction. The `with-jev` arm flags `likely-violated` clauses and records their count as a note.

`not-available.ts` builds placeholder adapters through a shared `notAvailableAdapter` factory. It covers flow 328 (`flowCheckAcAdapter`, `keryx flow check-ac`), flow 330 (`reviewJevRulesAdapter`, `keryx review jev-rules`) and the later severity-calibration work (`severityCalibrationAdapter`). Each reports `available: false` with a reason for both arms and never invokes a CLI, so the module has no code dependency on those flows.

## Key concepts

- **ComponentAdapter**: the unit the benchmark runs. It has `id`, `available`, an optional `unavailableReason`, and `run(arm, ctx)`.
- **Arm**: `without-jev` is the baseline and `with-jev` is the run through the Jev CLI. Both arms produce a result for the same component, so they can be compared.
- **ComponentResult**: either a `ComponentArmResult` or a `ComponentNotAvailable` with `component`, `arm`, `available: false` and `reason`. Placeholder adapters return the second form.
- **ComponentPrediction**: one scored item, with `id`, `flagged` and `correct`. `correct` is `null` when there is no truth label (conformance).
- **Usage**: `jevCalls`, `inputTokens`, `cost` and `wallClockMs` for an arm. The `ci-triage` adapter counts two Jev calls per case, a conservative figure for the cost-cap check.
- **addedTruePositives**: a hand-labelled count. Both real adapters set it to `null`, because an unattended run cannot label findings. Conformance candidates appear only as a note.
- **AdapterRunContext**: `root`, `dataset`, `live`, `bunPath` and `cliPath`. `live` selects real `gh` and Jev calls over the offline fixtures. The adapters in this module do not read `dataset`.
- **Eval manifest and fixtures**: committed under `src/commands/fixtures/` (`ci-triage-eval` and `conform`). The offline benchmark is hermetic because it replays these files.

## Main flows

1. **Registry to report.** `registerAdapters()` in `registry.ts` returns the five adapters listed above. `run.ts` calls `run(arm, ctx)` on each available adapter for each arm. For the three placeholders, `runComponent` in `run.ts` builds the unavailable result itself and does not call `run`.

2. **CI triage, `with-jev` arm.** `ciTriageAdapter().run` calls `withJev`, which calls `runEval`. That spawns `bun` with `review ci-triage --eval <manifest> --json`, adding `--live` only when the context is live. The JSON result is mapped to predictions with `flagged: true` and `correct` taken from `correctAfter`. `cost` comes from `after.costUsd`. The `without-jev` arm skips the subprocess and runs `naiveBaseline`, which reads the same manifest.

3. **Review conformance, both arms.** `reviewConformAdapter().run` calls `runConform` on every invocation, so each arm spawns `review conform --ref <fixtures>/invented-ref.md --pr 999 --fixtures <fixtures> --json` from `bench/jev-review/fixtures/conform-project`, with `<fixtures>` being `src/commands/fixtures/conform`. It then calls `toResult` for the requested arm. The `without-jev` arm marks each clause `flagged: false`. The `with-jev` arm marks each `likely-violated` clause `flagged: true`, and records the count as a note with `addedTruePositives` left `null`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `registerAdapters`
- `CI_TRIAGE_EVAL_MANIFEST`
- `ciTriageAdapter`

### Key files

- `bench/jev-review/adapters/registry.ts` - imported by 2, imports 4
- `bench/jev-review/adapters/ci-triage.ts` - imported by 2, imports 1
- `bench/jev-review/adapters/not-available.ts` - imported by 2, imports 1
- `bench/jev-review/adapters/registry.test.ts` - imported by 0, imports 3
- `bench/jev-review/adapters/review-conform.ts` - imported by 2, imports 1
- `bench/jev-review/adapters/ci-triage.test.ts` - imported by 0, imports 2

### Depends on

- `bench/jev-review` - 4 import(s)

### Depended on by

- `bench/jev-review` - 1 import(s)

### Dependency basis

- Production imports only: 3 import(s) from test file(s) (e.g. `bench/jev-review/adapters/ci-triage.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 7
- Cross-module imports: 4

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module bench/jev-review](bench-jev-review.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
