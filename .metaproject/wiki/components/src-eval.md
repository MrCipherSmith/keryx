---
Title: Module src/eval
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/eval` runs a detector over a labeled fixture corpus (`cases.json`) and reports false-negative rate, precision and recall. `gateCorpus` fails a report whose false-negative rate exceeds a configured maximum."
---

# Module src/eval

## Overview

`src/eval` is a small, detector-agnostic acceptance harness that checks a detector against labeled fixture data instead of prose claims. A block names a corpus directory holding `cases.json` and supplies a `DetectorFn`. `runCorpus` scores the detector and returns a `CorpusReport`, and `gateCorpus` turns that report into a pass or fail against a maximum false-negative rate. No per-block code lives here, so the same two files serve every detector.

**Primary consumer:** `src/security/detect`

**Collaborators:** `src/testing`, `fixtures/churn-complexity`, `src/health/metrics`

---

## How it works

The module has three layers over one data contract. The contract is a `cases.json` file in the corpus directory, either a bare array or `{ cases: [...] }`. Each entry has a string `id`, a string `input`, and `expected` set to `"positive"` or `"negative"`.

The loader, `loadCorpusCases` in `corpus.ts`, is the only code that validates this contract. It returns `[]` when the file is missing or cannot be parsed, drops malformed entries without a warning, and sorts the rest by `id` so every run visits cases in the same order.

The runner, `runCorpus` in the same file, calls the detector on each case's `input`, coerces the result to a boolean, and tallies the four confusion counts. A rate whose denominator is zero is reported as 0.

The gate, `gateCorpus` in `gate.ts`, is an `async` function with no side effects. It reads only `fnRate` from the report and `maxFnRate` from its options.

## Key concepts

- **CorpusCase**: one labeled item with `id`, `input` and `expected`.
- **DetectorFn**: `(input: string) => Promise<boolean> | boolean`. The detector receives only the input text, so it cannot see the case id or its label.
- **CorpusReport**: `corpus` (the directory basename), `total`, the confusion counts `truePos`, `falseNeg`, `falsePos` and `trueNeg`, and the rates `fnRate` (false negatives over all positives), `precision` (true positives over all flagged cases) and `recall` (true positives over all positives).
- **GateOptions and GateResult**: the option is `maxFnRate`. The result is `status` (`"pass"` or `"fail"`) plus a list of `reasons`.

## Main flows

1. **Scoring a corpus.** A caller invokes `runCorpus(dir, detect)` with a directory, not an array of cases. `loadCorpusCases` reads `dir/cases.json`, normalizes and sorts it. For each case the runner awaits `detect(input)`. A flagged positive is a true positive and an unflagged one a false negative. A flagged negative is a false positive and an unflagged one a true negative. The report is deterministic, so re-running the same corpus with the same detector gives an identical report.

2. **Gating a report.** `gateCorpus(report, { maxFnRate })` fails when `report.fnRate > maxFnRate`. The single reason string names the corpus, the rate, the maximum, and the false negatives out of all positives. Otherwise the result is `pass` with no reasons. Precision and recall are reported but not gated.

3. **Empty or missing corpus.** If `cases.json` is missing, unparsable or has no valid entries, `runCorpus` returns `total` 0 with every rate at 0. Because `fnRate` is then 0, the gate passes, so it does not catch an empty corpus on its own.

---

## Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `CorpusCase` | interface | A single evaluation item |
| `DetectorFn` | interface | A detector callable that can be evaluated against corpus cases |
| `CorpusReport` | interface | The outcome of a corpus evaluation run |
| `loadCorpusCases` | function | Prepares corpus cases for execution |
| `runCorpus` | function | Applies a detector to loaded cases and returns a report |

---

## Usage

### Evaluate a corpus

```typescript
import { loadCorpusCases, runCorpus, DetectorFn } from './eval';

// 1. Load corpus cases
const cases = await loadCorpusCases('path/to/fixtures');

// 2. Provide a detector implementation
const myDetector: DetectorFn = async (case) => {
  // detection logic
};

// 3. Execute the corpus
const report = await runCorpus(myDetector, cases);
```

### Run in tests

Test files in `src/eval/` use `src/testing` and fixture data to verify evaluation behavior:

- `src/eval/corpus.test.ts`
- `src/eval/block-d-corpora.test.ts`

---

## Key files

| File | Role |
|------|------|
| `src/eval/corpus.ts` | Core corpus loading and execution logic |
| `src/eval/gate.ts` | Reusable evaluation helper surface |
| `src/eval/corpus.test.ts` | Tests for corpus functionality |
| `src/eval/block-d-corpora.test.ts` | Tests using fixture-backed corpus data |

---

## Dependencies

- `src/testing` — 2 imports
- `fixtures/churn-complexity` — 1 import
- `src/health/metrics` — 1 import
- `src/health` — 1 import
- `src/lib` — 1 import

---

## Dependents

- `src/security/detect` — 2 imports (primary consumer)

---

## Related Pages

- [Wiki Index](../index.md)
- [Module src/testing](src-testing.md)
- [Module src/health/metrics](src-health-metrics.md)
- [Module src/health](src-health.md)
- [Module src/lib](src-lib.md)
- [Module src/security/detect](src-security-detect.md)

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `CorpusCase`
- `DetectorFn`
- `CorpusReport`
- `loadCorpusCases`
- `runCorpus`

### Key files

- `src/eval/block-d-corpora.test.ts` - imported by 0, imports 7
- `src/eval/corpus.ts` - imported by 4, imports 1
- `src/eval/gate.ts` - imported by 3, imports 1
- `src/eval/corpus.test.ts` - imported by 0, imports 2

### Depends on

- `src/lib` - 1 import(s)

### Dependency basis

- Production imports only: 7 import(s) from test file(s) (e.g. `src/eval/block-d-corpora.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 4
- Cross-module imports: 1

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose enriched and accepted.
