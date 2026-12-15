---
Title: Module src/health
Version: 1.0.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:b89ab1952b66f31bc9e9ca68e8f50c799fd599a5a301cb71c248f3aab323fe69
Summary: `src/health` groups 22 file(s). Depends on `src/lib`, `src/health/metrics`, `src/health/sources`. Exposes 5 public symbol(s).
---

## Overview

`src/health` is the code-health engine. It runs finding sources (linters, the type checker, tests, dependency audit, SonarQube) plus built-in coverage and complexity measurement, scores the result per scope, and turns it into a pass, warn, incomplete or fail gate. It writes a `HealthReport` under `.metaproject/data/health/`. The point is a verdict that stays truthful: a source that did not run is recorded as such and never reads as a clean result. The engine is reached through `runHealth` and the `CodeHealthService` object from `createCodeHealthService`.

## How it works

The module is a pipeline of small files that `runHealth` in `run.ts` strings together.

- **Config.** `loadHealthConfig` in `config.ts` merges `.metaproject/health.config.json` over `DEFAULT_HEALTH_CONFIG`. A config file that exists but is not a JSON object makes every source required, forces the strictest gate and sets `configUnreadable`, so a damaged file cannot loosen the gate.
- **Discovery and analysis.** `listSourceFilesWithReasons` in `util.ts` walks the tree for `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs` and `.cjs` files, skipping ignored and hidden directories and recording any directory it cannot read. `analyzeSourceFiles` in `source-analysis.ts` then reads each file once for its line count and per-function complexity from `computeComplexity`.
- **Sources.** Each adapter in `FINDING_ADAPTERS` is driven by `runAdapter`, which turns it into a `SourceRunInfo` and a list of `Finding` objects. Coverage and complexity are handled inline in `runHealth`. `loadSkillOwnership` in `skills.ts` then tags each finding with the owning project skill.
- **Scoring.** `computeMetrics` in `scopes.ts` builds a `ScopeMetrics` record for the project, each module, each component directory, each file with findings, and each skill. It uses the penalty functions in `scoring.ts` and compares against the stored baseline.
- **Gate.** `computeGate` in `gate.ts` folds findings, project metrics and source statuses into a `GateResult`.
- **Persistence and reading.** `writeOutputs` writes the report. `baseline.ts` stores accepted scores, `history.ts` reads past snapshots for trends, and `report.ts` renders the markdown. `service.ts` exposes read-only operations over the saved artifact.

## Key concepts

- **`SourceAdapter`:** a finding source with `detect`, `run`, `import`, `parse` and an optional `validate`. An adapter may declare `capability: "lint"`, which lets the gate treat linters as one family.
- **Source mode:** `auto`, `run`, `import` or `disabled`, set per source. In `auto`, `runAdapter` tries `import` and falls back to `run` only on `NoImportError`. The `tests` adapter is never run in that fallback.
- **`SourceRunInfo`:** the per-source record of status, mode, command, tool version, finding count, and whether execution and parsing completed. `didNotProduceResult` in `gate.ts` is the single test for a source that gave no result.
- **`Finding`:** a normalized issue with severity, priority P0 to P3, file, line and a `scope` that can carry a skill.
- **`ScopeMetrics`:** health score, risk score, coverage, churn, complexity, hotspot aggregate, trend and regression score for one scope.
- **Health score:** 100 minus the combined risk, coverage, complexity and hotspot penalties, normalized by lines of code (`normalizePerLoc`), rounded and clamped to 0..100.
- **Baseline:** a file of per-scope scores, plus the set of sources that were measured when it was taken. A source missing from that set is a "new source", and its findings are left out of the regression comparison.
- **`GateStatus`:** `pass`, `warn`, `incomplete` or `fail`. The gate result also carries a coverage verdict of `complete`, `partial` or `incomplete`.

## Main flows

### Full run

1. `runHealth` loads the config, lists source files and analyzes them. It resolves changed files only for a `changed` scope selector.
2. `runAdapter` runs every adapter in parallel. It writes raw output with `writeRaw`, calls `parse` and `validate`, and marks a source `configured-but-failed` when execution, parsing or validation fails. `getCoverage` and `getComplexityFindings` add the two built-in sources.
3. Findings are tagged by skill. `getChurn` loads churn and `loadBaseline` loads the stored scores.
4. `computeMetrics`, `computeGate` and `rankHotspots` produce the scores, the gate and the hotspot list. `readWikiFreshnessMetric` adds the last wiki freshness figure.
5. `writeOutputs` writes `latest.md`, `latest.json` and a history snapshot. When the input carries a `runId`, it writes an immutable `runs/<runId>.json` record and makes `latest.json` a pointer to it. If no baseline existed, `writeBaseline` records the current scores.

### Gate check

`CodeHealthService.gate` reads the stored report through `readLatest`, which rejects a missing, malformed or stale-pointer artifact. With no usable report it returns `fail` and asks for `keryx health run`. Otherwise `gateExitCode` maps the stored status to an exit code: `fail`, `incomplete` and unknown values exit 1, `warn` exits 1 only with `strictWarn`, and `pass` exits 0.

### Baseline update

`CodeHealthService.updateBaseline` takes the latest report, or runs health when there is none. It refuses a report from a `--sources` run. A module or file re-baseline is refused when the report measured sources the baseline has not recorded. Otherwise `writeBaseline` stores the scores and, for a project or changed scope, the measured source set.


---

## Reference

### Public API

- `Severity`
- `Priority`
- `SourceId`
- `SourceMode`
- `SourceStatus`
- `SourceConfig`
- `HealthConfig`
- `FileHotspot`
- `FindingScope`
- `Finding`
- `RawSourceResult`
- `ScopeKind`
- `ScopeMetrics`
- `GateStatus`
- `GateResult`
- `SourceRunInfo`
- `HealthReport`
- `ScopeSelector`
- `HealthContext`
- `SourceAdapter` (interface)

### Key Files

| File | Metrics | Dependencies |
|------|---------|--------------|
| `src/health/types.ts` | 26 imports, 0 internal imports | — |
| `src/health/run.ts` | 3 imports, 16 internal imports | — |
| `src/health/service.ts` | 5 imports, 10 internal imports | — |
| `src/health/config.ts` | 11 imports, 3 internal imports | — |
| `src/health/scopes.ts` | 4 imports, 8 internal imports | — |
| `src/health/util.ts` | 11 imports, 1 internal import | — |

### Dependencies

- `src/lib` — 11 import(s)
- `src/health/metrics` — 9 import(s)
- `src/health/sources` — 5 import(s)
- `src/metrics` — 3 import(s)
- `src/gdskills` — 1 import(s)

### Dependents

- `src/health/metrics` — 14 import(s)
- `src/health/sources` — 13 import(s)
- `src/commands` — 9 import(s)
- `src/harness/tool` — 2 import(s)
- `src/eval` — 1 import(s)
- `src/mcp` — 1 import(s)

### Graph Signals

- Files: 24
- Cross-module imports: 29

---

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/health/metrics](src-health-metrics.md)
- [Module src/health/sources](src-health-sources.md)
- [Module src/gdskills](src-gdskills.md)
- [Module src/commands](src-commands.md)
- [Module src/harness](src-harness.md)
- [Module src/mcp](src-mcp.md)
- [Module src/testing](src-testing.md)

## Changelog

- **1.0.1** — Reference refreshed from the code graph (5886c474)
- **0.1.0** — Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
