# Module src/gdskills/governance

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/gdskills/governance` is the set of quality gates for skills in the catalog: `scout` (dedupe before a skill is created), `eval` (trigger accuracy and behavior scenarios), `stocktake` (periodic keep/improve/update/retire/merge verdicts) and `authoring-lint`, all scored against one shared catalog loader. It groups 16 file(s), depends on `src/gdskills`, `src/lib` and `src/bundle`, and exposes 20 public symbol(s).

## Overview

`src/gdskills/governance` decides whether a skill in the catalog is fit to ship, reuse or keep. It holds four gates: `scout.ts` for dedupe before a skill is created, `eval.ts` for trigger and behavior compliance, `stocktake.ts` for periodic verdicts, and `authoring-lint.ts` for the authoring standard. All four read skills through the loader in `catalog-index.ts`, so they agree on what the catalog contains. Trigger scoring is deterministic. Behavior scenarios run only when a caller injects a runner, and judge grading only when a judge is injected.

## How it works

The module has four layers. At the bottom, `catalog-index.ts` (`loadSkillCatalogWithDiagnostics`) reads `SKILL.md` files into `CatalogEntry` values. Scope `"bundled"` walks the bundled skill tree. Scope `"all"` also walks the project's `.metaproject/skills/gdskills/**` and `.metaproject/project-skills/**`. Each entry carries its body, a `sha256` and `metadata.origin`. The list is sorted by id, and unreadable files come back as diagnostics instead of stopping the walk.

The scoring core is in `scout.ts`. `rankCatalog` scores query coverage: each query token an entry contains adds to its score, and the entry's length does not dilute it. `stripExclusionClauses` removes "NOT for X" text so a disclaimer is not counted as evidence. `checkSkillSelected` and `checkSkillSelectedLeaveOneOut` are the shared trigger grader, and both `eval.ts` and `stocktake.ts` call them, so the two gates agree on what "this prompt selects this skill" means.

The gates sit on that core. `evalSkill` in `eval.ts` scores each trigger prompt once, deterministically, and runs behavior scenarios through `runBehaviorTrials`, one runner call per trial. `runStocktake` in `stocktake.ts` applies a fixed verdict order. `judge.ts` has no provider code. It builds the judge prompt, wraps the task prompt and the answer in boundary tags derived from their own sha256, parses the judge's reply with `parseJudgeVerdict`, and grades answers in `gradeScenarioAnswer`.

## Key concepts

- **Catalog entry (`CatalogEntry`)**: one `SKILL.md`, identified by `${category}/${name}`. Its `sha256` is the content identity that caches and digests key on.
- **Selection**: `checkSkillSelected` treats a prompt as selecting a skill when that skill's coverage score is at least `SCOUT_FORK_THRESHOLD` (0.3) and no entry from a different category scores strictly higher. A synthesized positive, checked leave-one-out, must also reach `DESCRIPTION_SUPPORT_THRESHOLD` (0.12) on the skill's own name and description.
- **Scout decision**: `scoutSkill` returns `use`, `fork` or `create`, from the top match's score against `SCOUT_USE_THRESHOLD` (0.55) and the fork threshold.
- **Evidence and verdict**: an `EvalReport` has `evidence` of `authored` or `synthesized` and a verdict of `pass`, `fail` or `incomplete`. A synthesized-only report cannot carry `pass`, and `validateEvalReport` rejects one that does.
- **Strictness**: `high` needs at least three trials. `evalSkill` throws `EvalContractError` otherwise.
- **Judge expectation**: a behavior scenario may carry a judge expectation, graded by `gradeScenarioAnswer`. `antiGamingAnswers` produces probe answers for the same scenario, for checking the judge.
- **Stocktake verdict**: `keep`, `improve`, `update`, `retire` or `merge`. Each reason starts with the skill's own id, and `tagDuplicateReasons` tags reasons that would otherwise collide.

## Main flows

1. **Scout a candidate skill.** `scoutSkill(query, catalog, { excludeIds })` drops the excluded ids, ranks the rest, keeps the top five matches and returns a `use`, `fork` or `create` decision. `scoutImports` runs the same scorer over recorded external imports, using the verifier's per-entry status. `scoutVetCandidate(candidateDir)` reads the candidate's files into memory with `collectSkillDirectorySnapshot`, and `auditSkillSnapshot` stages those bytes and runs `runHarnessAudit` and `auditGate` over them.

2. **Evaluate a skill.** `evalSkill(skillId, catalog, options)` reads the skill's `evals.json` with `readSkillEvalSpec` and scores its trigger scenarios with `scoreTriggerScenarios`. A behavior scenario is `not-run` when no runner is supplied. Otherwise each trial goes through `runBehaviorTrials`, graded by `gradeScenarioAnswer` for a judge-graded scenario and by `gradeDeterministic` otherwise. `validateEvalReport` checks the finished report.

3. **Run a stocktake.** `runStocktake(root, options)` loads the catalog with diagnostics and, for each entry, checks its cache row. A row is reused only when its `sha256`, the catalog fingerprint, the verification report hash and the hash of its `references/` directory all still match. On a miss, `evaluateEntry` runs lint, scouts the entry against the other skills and checks its stale and retired markers. A full (non-quick) run also checks trigger accuracy. The report is written to `.metaproject/data/skills/stocktake/<date>.json`, and the cache to `.metaproject/data/skills/stocktake/cache.json`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `Strictness`
- `Grader`
- `ExpectedBehavior`
- `EvalScenarioSpec`
- `EvalSpecFile`
- `RunnerOutput`
- `RUNNER_SYSTEM_NOTE`
- `RUNNER_PROMPT_VERSION`
- `Runner`
- `ModelGrader`
- `TrialRecord`
- `EvalScenarioResult`
- `EvalTriggerAccuracy`
- `EvalEvidence`
- `EvalReport`
- `EvalOptions`
- `EvalContractError`
- `EvalSpecError`
- `readSkillEvalSpec`
- `gradeDeterministic`

### Key files

- `src/gdskills/governance/eval.ts` - imported by 12, imports 5
- `src/gdskills/governance/catalog-index.ts` - imported by 14, imports 2
- `src/gdskills/governance/scout.ts` - imported by 8, imports 5
- `src/gdskills/governance/judge.ts` - imported by 12, imports 0
- `src/gdskills/governance/stocktake.ts` - imported by 2, imports 5
- `src/gdskills/governance/authoring-lint.ts` - imported by 4, imports 2

### Depends on

- `src/gdskills` - 6 import(s)
- `src/lib` - 4 import(s)
- `src/bundle` - 1 import(s)
- `src/security/audit-harness` - 1 import(s)

### Depended on by

- `src/commands` - 9 import(s)
- `src/gdskills/governance/__fixtures__` - 3 import(s)
- `src/bundle` - 2 import(s)
- `src/agents` - 1 import(s)

### Dependency basis

- Production imports only: 25 import(s) from test file(s) (e.g. `src/agents/verify.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 16
- Cross-module imports: 12

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/gdskills](src-gdskills.md)
- [Module src/lib](src-lib.md)
- [Module src/bundle](src-bundle.md)
- [Module src/security/audit-harness](src-security-audit-harness.md)
- [Module src/commands](src-commands.md)
- [Module src/agents](src-agents.md)
- `src/gdskills/governance/__fixtures__` (no wiki page)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
