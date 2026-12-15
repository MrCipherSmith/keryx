---
Title: Module src/testing
Version: 1.0.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:f0e6a671ae331af8e8ea63dbe69d878091b0a8d7f4db58f5bd73737bc2399326
Summary: `src/testing` groups 11 file(s). Depends on `src/lib`, `src/security`, and `src/health`. Exposes 18 public symbol(s).
---

# Module src/testing

## Summary

`src/testing` is the testing intelligence layer of the project. It owns:

- Project analysis (framework and test-file discovery)
- Test selection for changed files and full-project scopes
- Coverage-map ingestion and line-level impact analysis
- Run orchestration
- Artifact persistence under `.metaproject/data/testing/`

The module integrates with `src/security` to gate raw log and coverage output before writing to disk. It exposes its capabilities through a feature-flag seam so that all advanced behaviours degrade gracefully to a byte-identical static fallback when not configured.

## Overview

`src/testing` owns everything `keryx test` knows about a project's tests: which frameworks and test files exist, which tests relate to a changed file, how to run them, and the report each run leaves behind. It runs the project's own test command and never ships a runner. All persisted output lives under `.metaproject/data/testing/`, and anything that comes from a test tool passes through the `src/security` guard before it is written. Coverage-based selection is opt-in, so a project without it keeps the plain naming and import heuristics.

## How it works

The module is one large orchestrator with small helpers around it.

- **`service.ts`** is the orchestrator. `computeTestingContext` builds a `TestingContext` without writing anything. `analyzeTestingProject` calls it and persists the result. `runTesting` selects tests, resolves the command, runs it and writes the report. `selectChangedTests` holds the changed-file selection logic.
- **`coverage-map.ts`** parses coverage output (`parseLcov`, `parseV8Json`), normalizes it into a `CoverageMap`, and answers which tests cover a changed file (`selectByCoverageMap`, `coveredFilesInMap`). `buildCoverageMap` writes the map to the configured artifact path.
- **`capability.ts`** exposes `isTestingCapabilityEnabled`. It reads `.metaproject/metaproject.json` and accepts both a bare string and an `{ id, enabled }` object in `modules.testing.capabilities`. A missing manifest returns false.
- **`selection.ts`** holds the pure heuristics: `TEST_FILE_RE`, `relatedByNamingAndDirectory`, `staticChangedSelection` and `resolveSmokeSet`.
- **`related-report.ts`** builds the `RelatedTestsReport` behind `keryx test related --json` from `computeTestingContext` and `relatedTestsInContext`. `service.ts` re-exports it so clients import one facade.
- **`templates.ts`** renders the files `keryx test init` installs, such as `renderTestingConfig` and the post-commit and pre-push hooks.
- **`types.ts`** defines the shared shapes.

## Key concepts

- **TestingContext.** A snapshot of the project's testing setup: frameworks, matching `package.json` scripts, config, test and CI files, instruction files, extracted conventions and recommendations. It has a `status` of `complete` or `incomplete`, with `incompleteReasons` when part of the tree could not be read.
- **TestingConfig.** The per-project policy loaded by `loadTestingConfig`. It covers the runner, `changedSelection` (including `fallbackWhenEmpty`), the `coverageMap` settings, `smoke` selectors, hook switches and artifact retention.
- **TestingReport.** The result of one `runTesting` call: status (`pass`, `fail`, `error` or `skipped`), counts, the selection that was used, `failures`, and `rawLogPath`. It is written to `artifacts/latest.json` and `artifacts/latest.md`, and a copy goes to `history/`.
- **CoverageMap.** A mapping from test file to the files it covers, with optional line numbers. A missing or unreadable map sends selection back to the static path.
- **Changed-file selection.** It combines `relatedByNamingAndDirectory`, import-based matching (`findTestsByImportedTargets`), the coverage map when enabled, and the smoke tier from `resolveSmokeSet`. `fallbackWhenEmpty` decides what happens when nothing matches: `full` runs every known test file.
- **Security write seam.** `guardOutput` and `prepareOutputForPersistence` decide whether raw output may be persisted. `redactRaw` produces the copy used for failures and counts, so a secret in test output cannot reach the report.

## Main flows

1. **Project analysis.** A caller invokes `analyzeTestingProject(cwd)`. `computeTestingContext` lists project files, reads `package.json`, sorts files by `TEST_FILE_RE`, `CONFIG_FILE_RE`, `CI_FILE_RE` and `INSTRUCTION_FILE_RE`, then runs `detectFrameworks`, `extractConventions` and `buildRecommendations`. The context is written to `context.json`, `context.md` and `recommendations.md` under `.metaproject/data/testing/`.
2. **Changed-scope run.** `runTesting` loads the config and refreshes the context through `ensureContext`, which re-analyzes rather than trusting the cached file. With `changed` set it calls `selectChangedTests`. That collects changed files with `git diff --name-only` plus untracked files, and uses the coverage map only when `isTestingCapabilityEnabled(cwd, "coverageMap")` is true and a map loads. Changed files absent from the map fall back to the naming heuristic. Otherwise it takes the static path. The smoke tests are unioned in, `resolveTestCommand` picks the command, and `runCommand` runs it. The raw output is guarded before `writeRawLog`, and `parseFailures` and `parseCounts` read the redacted copy. Under `strict`, a missing related-test selection or an `incomplete` context turns the status into `fail`. `writeReport` then writes the artifacts.
3. **Coverage map build.** `buildCoverageMap(cwd, cfg)` reads the file at `cfg.coverageMap.path` when `source` is `import` or `auto`. It parses the file as V8 JSON if the path ends in `.json` and as lcov otherwise. All covered files are attributed to one synthetic `<suite>` entry, because an import has no per-test data. The raw text goes through `guardOutput` before it is logged. `normalizeCoverageMap` and `serializeCoverageMap` produce the sorted map that is written to the artifact path.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by `--force`. The prose sections above are the agent/human-owned part.

### Public API

- `testingDataRoot` (function)
- `analyzeTestingProject` (function)
- `runTesting` (function)
- `loadTestingContext` (function)
- `loadTestingReport` (function)
- `loadCompatibleTestingReport` (function)
- `findRelatedTests` (function)
- `loadTestingConfig` (function)
- `selectChangedTests` (function)
- `coverageMapPath` (function)
- `loadCoverageMap` (function)
- `normalizeCoverageMap` (function)
- `serializeCoverageMap` (function)
- `parseLcov` (function)
- `parseV8Json` (function)
- `selectByCoverageMap` (function)
- `coveredFilesInMap` (function)
- `buildCoverageMap` (function)

### Key files

- `src/testing/service.ts` — imported by 9, imports 8
- `src/testing/coverage-map.ts` — imported by 4, imports 3
- `src/testing/coverage-map.test.ts` — imported by 0, imports 6
- `src/testing/selection.ts` — imported by 5, imports 0
- `src/testing/types.ts` — imported by 5, imports 0
- `src/testing/capability.ts` — imported by 2, imports 2

### Depends on

- `src/lib` — 8 import(s)
- `src/security` — 3 import(s)
- `src/metrics` — 2 import(s)
- `src/health` — 1 import(s)
- `fixtures/change-impacted-test` — 1 import(s)

### Depended on by

- `src/commands` — 7 import(s)
- `src/eval` — 2 import(s)
- `src/health/sources` — 2 import(s)
- `src/harness/tool` — 1 import(s)
- `src/lib` — 1 import(s)
- `src/review` — 1 import(s)

### Graph signals

- Files: 11
- Cross-module imports: 15

---

## Related Wiki

Graph-derived — regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/security](src-security.md)
- [Module src/health](src-health.md)
- [Module src/commands](src-commands.md)
- [Module src/harness](src-harness.md)
- [Module src/health/sources](src-health-sources.md)

## Changelog

- **1.0.1** — Reference refreshed from the code graph (5886c474)
- **1.0.0** — Prose sections enriched by gdwiki enrich workflow (2026-07-10). Status set to accepted
- **0.1.0** — Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow
