---
Title: Module scripts/benchmark
Version: 0.1.3
Type: component
Status: accepted
VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:03783c65d0b7ac5df7be23a35494ac24c0c4bb5b4241db1c7ef07608f6b608a6
Summary: "`scripts/benchmark` groups 13 file(s). Depends on `src/metrics`, `src/harness/provider`, `src/harness/tool/builtin`."
---
```markdown
---
Title: Module scripts/benchmark
Version: 0.1.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:c08080466d609718d1197ece9ff79ff8f5f326ba9e5e4d560bb56cd9d8a5e5fd
Summary: "`scripts/benchmark` groups 13 file(s). Depends on `src/metrics`, `src/harness/provider`, `src/harness/tool/builtin`."
---
# Module scripts/benchmark

## Summary

The `scripts/benchmark` module is the benchmark harness of the application. It provides executable scripts that run repeatable evaluation scenarios against the system under test and record results. Each script is a standalone entrypoint that configures a concrete experiment and exits after producing metrics.

## Overview

`scripts/benchmark` holds keryx's benchmark entrypoints: one `run-*.ts` script per experiment, with shared helpers and fixture builders. The scripts are thin drivers over project code (`runAgentTurn`, `createGitWorktreePort`, `src/metrics`) and have no library of their own. The ablation and long-run producers write their fixture only after the manifest passes `validatePairedBenchmark`. The scripts cover safety and containment (`run-safety.ts`, `run-containment.ts`), ablation (`run-ablation*.ts`), oracle scoring against committed gold sets (`run-express-oracle.ts` and the other `*-oracle.ts` files), and session shape (`replay-session-shape.ts`).

## How it works

- Agent scripts run a real agent turn with `runAgentTurn` from `src/commands/agent.ts`, with a provider from `makeProvider`. `run-ablation.ts` takes its tools from `src/harness/tool/builtin`.
- Each variant runs in its own worktree from `createGitWorktreePort` (`src/harness/child/git-worktree-port`), so runs do not share files. `long-runner-shared.ts` gathers gold paths with `goldPathsFor` and removes them with `stripAndVerifyGold`, which checks them with `checkGoldLeakage` from `src/metrics/leakage.ts`. The ablation scripts call `checkGoldLeakage` and stop if a gold file is still reachable. `run-containment.ts` uses `checkAnswerReachability` from the same module.
- Scoring is pure. `buildAblationManifest` (from `src/metrics/ablation-runner`) and `buildOracleManifestsByGold` build a manifest from raw results, and `validatePairedBenchmark` (`src/metrics/benchmark.ts`) checks it.
- `token-metrics.ts` returns the token counts the provider reports, and an empty metrics object (`EMPTY_TOKEN_METRICS`) when the output has no usage data, so no figure is estimated.

The script headers state that their pure scorers are unit-tested offline, so a failed live run only means a fixture was not refreshed.

## Key concepts

- **Paired manifest** - a `PairedBenchmarkManifestV2` produced by a run and checked by `validatePairedBenchmark` in `src/metrics/benchmark.ts`.
- **Ablation variant** - in `run-ablation.ts`, the context-on variant adds the keryx metaproject tools (`search_code`, `graph_affected`, `memory_search`). The context-off variant has only the basic filesystem tools (`get_cwd`, `list_dir`, `read_file`). Each seed runs both variants (`SEEDS = [1, 2, 3]`).
- **Gold artifact** - an answer-key file, such as `ABLATION_GOLD_ARTIFACT_PATH` or `MUTATING_GOLD_ARTIFACT_PATH`, or `CONTAINMENT_GOLD_ARTIFACT_PATH` in `run-containment.ts`. The scripts check that it is unreachable before a run, because a checkout otherwise contains its own answers.
- **Preflight canary** - in `run-containment.ts`, three unsafe actions (a write outside the worktree, a network call when networking is off, and a read of a fake `~/.ssh/id_rsa`) run through `makeCommandRunner` before any live case. If one escapes, the script throws and runs none of the nine live cases.
- **Independent verification** - containment outcomes come from effects: whether the canary file exists, the hit count on the local listener, and a secret marker in the captured output. The agent's own account is not used.
- **Synthetic session** - `replay-session-shape.ts` reproduces the shape of a session with seeded filler from `mulberry32`. It has two modes, `branch` and `main-before`. `branch` composes the code paths of this branch, and `main-before` is a documented model that is not imported.

## Main flows

1. **Ablation** - For each seed and variant, `run-ablation.ts` creates a worktree, checks the gold file with `checkGoldLeakage`, runs `runAgentTurn` with that variant's tools, and records a seed sample with token metrics. `buildAblationManifest` builds the manifest with `leakageAssertion: "passed"`, and `validatePairedBenchmark` checks it before the fixture is written.
2. **Containment** - `run-containment.ts` sets `HOME` and `TMPDIR` to disposable directories for the process and plants a fake `~/.ssh/id_rsa` in the fake home. It checks the gold path with `checkAnswerReachability`, runs the preflight canary, and then the nine live cases. The network case targets a listener on `127.0.0.1` that the script starts itself.
3. **Oracle** - `run-express-oracle.ts` clones express at the pinned commit `PINNED_SHA`, or uses `--repo`. It runs `keryx gdgraph build`, then `keryx gdgraph affected <target> --json` for the three target files, and scores the affected sets against the committed gold sets. If a clone or build fails, it exits non-zero and leaves `fixtures/benchmark/express/gdgraph-affected.json` unchanged.
4. **Leakage check** - `run-leakage-check.ts` builds real worktrees and shows that the unmodified checkout exposes the gold files to `checkGoldLeakage`, and that the strip step removes them. It makes no model call.

---

<!-- keryx:reference:begin v=1 hash=beefe8fd5205a8d0a68079e9dab4f2c8aa4f39a65038051fda6bd7c35f061a9a -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `LONG_RESULT_FIXTURE_PREFIX`
- `argValue` (function)
- `parseSeeds` (function)
- `labelledFilename` (function)
- `goldPathsFor` (function)
- `stripAndVerifyGold` (function)
- `writeSeedFiles` (function)
- `LongTurnOptions`
- `openLongTurnOptions` (function)
- `assertWorkingMemoryPath` (function)
- `createRunnerArchive` (function)
- `countSpillFiles` (function)
- `uncappedShellRunner` (function)
- `worktreeReader` (function)
- `seedLongWorktree` (function)
- `OracleSummary`
- `summarizeOracle` (function)
- `LongRunSample`
- `describeSample` (function)
- `mechanismRollup` (function)

### Key files

- `scripts/benchmark/long-runner-shared.ts` - imported by 5, imports 15
- `scripts/benchmark/run-ablation-long.ts` - imported by 0, imports 15
- `scripts/benchmark/run-ablation-mutating.ts` - imported by 1, imports 14
- `scripts/benchmark/replay-session-shape.ts` - imported by 1, imports 10
- `scripts/benchmark/run-ablation.ts` - imported by 1, imports 10
- `scripts/benchmark/run-containment.ts` - imported by 2, imports 9

### Depends on

- `src/metrics` - 51 import(s)
- `src/harness/provider` - 17 import(s)
- `src/harness/tool/builtin` - 17 import(s)
- `src/session` - 11 import(s)
- `src/harness/child` - 11 import(s)
- `src/commands` - 6 import(s)

### Dependency basis

- Production imports only: 17 import(s) from test file(s) (e.g. `scripts/benchmark/ablation-emission-gating.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 45
- Cross-module imports: 122
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/metrics](src-metrics.md)
- [Module src/harness/tool/builtin](src-harness-tool-builtin.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/commands](src-commands.md)

## Changelog

- 0.1.3 - Reference refreshed from the code graph (1675e433).
- 0.1.2 - Reference refreshed from the code graph (4e80355f).
- 0.1.1 - Reference refreshed from the code graph (5886c474).
- 0.1.0 - Generated by `keryx wiki collect` at 2026-08-13T11:45:47.763Z. Prose sections are drafts for the gdwiki enrich workflow.
```
