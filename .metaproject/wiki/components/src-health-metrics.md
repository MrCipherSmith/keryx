---
Title: Module src/health/metrics
Version: 1.0.0
Type: component
Status: accepted
VerifiedAt: 7d38dba02fad6f8f81d8f244f76b08d0b2f59682
VerifiedScope: sha256:a76be4d64e521e3aad00ce7ab4c21ec463c8fac6b32040f634963ac0b56c16db
Summary: `src/health/metrics` groups 8 file(s). Depends on `src/health`, `fixtures/churn-complexity`, `src/health/sources`. Exposes 3 public symbol(s).
---

## Overview

`src/health/metrics` holds the measurements that the health run computes itself rather than importing from an external tool: git churn, token-based cyclomatic complexity, hotspot ranking and the complexity findings built from them. It also reads coverage reports (`coverage.ts`) and projects the last wiki freshness report into a health metric (`wiki-freshness.ts`). The parent `src/health` module feeds these results into scoring and the gate.

## How it works

Most files are pure functions over data the caller has already loaded. Only `churn.ts` and `coverage.ts` touch the outside world.

- `complexity.ts` has `computeComplexity`, which strips strings and comments, finds function bodies by brace matching, masks nested bodies, and counts decision points in each body. It returns a `FileComplexity` with one number per function.
- `churn.ts` has `getChurn`, which runs `git log --numstat` over a day window and sums added and deleted lines per source file. It returns an empty map when git is missing or the command fails.
- `hotspot.ts` has `rankHotspots`, which combines a churn map with the per-file analysis from `src/health/source-analysis`.
- `complexity-findings.ts` has `getComplexityFindings`, which turns per-function complexity into findings through `makeFinding` from `src/health/sources`.
- `coverage.ts` has `getCoverage`, which reads `coverage/coverage-summary.json` or `coverage/coverage-final.json` and returns line percentages.
- `wiki-freshness.ts` has `readWikiFreshnessMetric`, which reads the last freshness report and never computes one.

## Key concepts

- **Token-based complexity:** each function starts at 1 and gains one for each `if`, `for`, `while`, `case`, `catch`, `&&`, `||`, `??` and ternary `?`. No AST is built, and nested function bodies are counted on their own.
- **Churn:** added plus deleted lines per source file in the window. Binary entries count as 0, and non-source files are skipped.
- **`FileHotspot`:** `file`, `churn`, `complexity` and `score`. The score is churn times the sum of the file's per-function complexities (`hotspotScore`, `fileComplexity`). Ranking is by score descending, then path ascending, so output is reproducible.
- **Complexity finding:** one P2 warning per file with `ruleKey` `complexity-threshold` when at least one function exceeds `complexityThreshold`. The message gives the count and the maximum.
- **`CoverageData`:** a status, a total percentage and a per-file map. A missing report gives `missing`, and an unparseable one gives `configured-but-failed`.
- **`WikiFreshnessMetric`:** a status of `measured`, `no-report`, `unreadable-report` or `stale-evidence`, with a ratio of fresh pages to scorable pages. Undecidable pages are excluded from the ratio and counted separately. An absent report never yields a number. The staleness limit defaults to `DEFAULT_STALE_EVIDENCE_DAYS` (7).

## Main flows

### Hotspot ranking

1. `runHealth` calls `getChurn` with the configured window and `analyzeSourceFiles` for the file analysis.
2. `rankHotspots` scores each file as churn times total complexity. Files unknown to git count as churn 0.
3. `computeMetrics` calls it again for each scope's files, and `runHealth` calls it for the project-level list.

### Complexity findings

1. `getComplexityFindings` uses the supplied analysis, or runs `analyzeSourceFiles` when none is passed.
2. For each file it counts functions above `config.metrics.complexityThreshold` and records the maximum.
3. Each file with at least one such function gets one finding, which `runHealth` filters by the ignore patterns and adds to the report.

### Complexity computation

1. `computeComplexity` calls `stripStringsAndComments`, then `extractFunctionBodyRanges` to locate arrow bodies and named function or method bodies.
2. For each body, `maskNestedFunctionBodies` blanks out inner bodies so they are not counted twice.
3. `countDecisions` counts decision points in the remaining text, and the function value is 1 plus that count.


---

## Code Graph

### Public API

- `getComplexityFindings` (function)
- `identity` (function)
- `f` (function)

### Key files

| File | Imported by | Imports |
|------|-------------|---------|
| `src/health/metrics/hotspot.test.ts` | 0 | 9 |
| `src/health/metrics/complexity-findings.ts` | 2 | 2 |
| `src/health/metrics/hotspot.ts` | 4 | 0 |
| `src/health/metrics/churn.ts` | 2 | 1 |
| `src/health/metrics/complexity-findings.test.ts` | 0 | 3 |
| `src/health/metrics/complexity.ts` | 2 | 0 |

### Dependencies (incoming)

- `src/health` — 9 import(s)
- `fixtures/churn-complexity` — 2 import(s)
- `src/health/sources` — 1 import(s)

### Dependents (outgoing)

- `src/health` — 7 import(s)
- `src/harness` — 1 import(s)

### Graph signals

- Files: 8
- Cross-module imports: 12

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/health](src-health.md)
- [Module src/health/sources](src-health-sources.md)
- [Module src/harness](src-harness.md)

## Changelog

- **1.0.0** — Prose enriched by gdwiki enrich workflow: Overview, How it works, Key concepts, Main flows filled from code reads of all four module core files.
- **0.1.0** — Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
