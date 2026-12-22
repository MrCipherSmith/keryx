---
Title: Module src/metrics
Version: 0.1.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:7a792faff1a226408e4bf3f1faf8c4e0cc15f1bb05b15a37193bef22b6af9169
Summary: "`src/metrics` groups 22 file(s). Depends on `scripts/benchmark`, `src/lib`, `src/security`, and `src/standard`."
---
```markdown
---
Title: Module src/metrics
Version: 0.1.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:7a792faff1a226408e4bf3f1faf8c4e0cc15f1bb05b15a37193bef22b6af9169
Summary: "`src/metrics` groups 27 file(s). Depends on `scripts/benchmark`, `src/lib`, `src/security`, and `src/standard`."
---

# Module src/metrics

## Summary

`src/metrics` is a core component that groups 27 files. It provides metric type definitions, benchmarking utilities, oracle-running capabilities, and lifecycle management. The module depends on `scripts/benchmark`, `src/lib`, `src/security`, and `src/standard`, and is consumed by command, health, and testing paths across the codebase.

## Overview

`src/metrics` holds the metric vocabulary and measurement helpers keryx uses to record runs and score benchmarks. It defines the execution-run record and a rate type that refuses to report a number without trials. It also contains the scorers that turn benchmark outputs into paired-benchmark manifests. By the code graph, `scripts/benchmark` is its largest importer; `src/commands`, `src/health` and `src/testing` import it as well.

## How it works

`index.ts` re-exports ten modules: `benchmark`, `compare`, `collector`, `events`, `lifecycle`, `lightweight`, `provenance`, `record`, `schema` and `types`. The scorers (`oracle-runner`, `safety-runner`, `ablation-runner`, `comparative`, `leakage`, `gold`, `ir`, `preflight`, `inventory`, `pair-store`) are not re-exported and are imported by path.

`types.ts` has no imports. It declares the reliability levels (`exact`, `estimated`, `unknown`), run modes, retry records, and the `ExecutionRunRecord` and `ExecutionEvent` shapes.

`benchmark.ts` declares the paired-benchmark manifest types, their validators (`validatePairedBenchmark` and `validatePairedBenchmarkV2`), the rate types, and the judge-panel types. Its `wilsonInterval` and `deriveRate` compute 95% Wilson intervals and return an unmeasured rate when there are no trials.

Scoring is split by ladder. `oracle-runner.ts` is a pure scorer: it computes IR metrics through `ir.ts` and builds a `paired-3-5-v2` manifest. It never runs git or gdgraph; the producer `scripts/benchmark/run-express-oracle.ts` does that. `gold.ts` derives gold affected sets from co-change and import-graph data, and `leakage.ts` checks gold artifacts and answer reachability inside an agent's tree.

`lifecycle.ts` writes a run's JSON and Markdown into `runs/` and updates `latest.json`, then reads that pointer back with a freshness status. `collector.ts`, `record.ts`, `schema.ts`, `events.ts`, `compare.ts` and `lightweight.ts` build, validate, render, aggregate and compare execution-run records.

`safety-runner.ts` and `ablation-runner.ts` build safety and ablation manifests. `comparative.ts` builds and validates a two-leg report. `preflight.ts` runs a fixed set of checks against budget and protocol evidence. `inventory.ts` collects graph and wiki inventories and compares them before and after. `pair-store.ts` keeps pair records and quarantine entries.

## Key concepts

- **Reliability** – `exact`, `estimated` or `unknown`, attached to metric values, provenance sources and retries so a consumer can tell a measurement from an estimate.
- **Rate with interval** – `RateWithCI` is a `MeasuredRate` with a 95% Wilson interval, or an `UnmeasuredRate` whose `rate` and `ci95` are `null` and whose `incomplete` marker is `no-trials`. Zero trials never read as 0%.
- **Execution run record** – `ExecutionRunRecord`, which ties a run to its provenance, metrics, retries, final status and artifact paths.
- **Paired benchmark** – the manifest shape checked by `validatePairedBenchmark` and `validatePairedBenchmarkV2`, with ladders `metastore`, `harness` and `comparative`. The minimum run counts are `STOCHASTIC_MIN_RUNS` (3) and `DETERMINISTIC_MIN_RUNS` (1).
- **Judge panel** – three judges score 0 to 2. `strict` means all three give 2; `lenient` means at least two do.
- **Immutable run and latest pointer** – `writeRunArtifacts` refuses to overwrite an existing run record and updates `latest.json`. `readLatestPointer` checks that pointer against the record and the requested provenance.

## Main flows

- **Recording a run**: `createExecutionRunRecord` in `collector.ts` builds an `ExecutionRunRecord`. `writeRunArtifacts` passes the record through the security guard when given a `cwd`, runs `validateRunRecord`, and then writes `runs/<run_id>.json`, `runs/<run_id>.md` and `latest.json`. It throws if the run JSON already exists.
- **Reading the latest run**: `readLatestPointer` returns `missing`; `stale` for an invalid pointer, a missing or escaping record, or a `run_id` that does not match; `mismatch` when commit, branch or worktree differ from the request or from the record; otherwise `fresh`.
- **Scoring a benchmark**: a producer such as `scripts/benchmark/run-express-oracle.ts` supplies system output and gold ids. `oracle-runner.ts` computes the IR metrics and builds the manifest, which must pass `validatePairedBenchmark`.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by `--force`. The prose sections above are the agent/human-owned part.

### Key files

- `src/metrics/benchmark.ts` - imported by 28, imports 1
- `src/metrics/ablation-runner.ts` - imported by 10, imports 2
- `src/metrics/index.ts` - imported by 1, imports 10
- `src/metrics/types.ts` - imported by 11, imports 0
- `src/metrics/oracle-runner.ts` - imported by 7, imports 3
- `src/metrics/leakage.ts` - imported by 8, imports 1

### Depends on

- `scripts/benchmark` - 1 import(s)
- `src/lib` - 1 import(s)
- `src/security` - 1 import(s)
- `src/standard` - 1 import(s)

### Depended on by

- `scripts/benchmark` - 42 import(s)
- `src/commands` - 6 import(s)
- `src/health` - 3 import(s)
- `src/testing` - 2 import(s)

### Entry points

- `src/metrics/index.ts`

### Graph signals

- Files: 27
- Cross-module imports: 4

---

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module scripts/benchmark](scripts-benchmark.md)
- [Module src/commands](src-commands.md)

## Changelog

- 0.1.1 - Reference refreshed from the code graph (5886c474).
- 0.1.0 - Generated by `keryx wiki collect` at 2026-08-13T11:45:47.763Z. Prose sections are drafts for the gdwiki enrich workflow.
```
