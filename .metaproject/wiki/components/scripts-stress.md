---
Title: Module scripts/stress
Version: 1.0.0
Type: component
Status: accepted
Summary: "`scripts/stress` holds executable stress and boundary probes for the agent shell, sub-agent and concurrent test paths. The shell probes drive production agent code with a scripted provider, and the concurrent harness runs parallel `bun test` suites; both report findings rather than runtime behaviour."
---
# Module scripts/stress

## Summary

`scripts/stress` holds executable stress and boundary probes for the agent shell, sub-agent and concurrent test paths. `keryx-shell-stress.ts` runs the real agent turn loop with a scripted model and records findings per probe. `concurrent-suite-stress.ts` runs several `bun test` suites at once and reports which tests fail under contention.

## Overview

The directory holds two standalone scripts and a test that checks one of them. `keryx-shell-stress.ts` runs the agent's turn loop, approval gate and sub-agent spawn tool against a scripted model, and records one verdict per probe. `concurrent-suite-stress.ts` runs several `bun test` processes in parallel and reports which tests fail under contention. Runtime code does not import anything from this directory; the scripts are run by hand or through `keryx-shell-stress.test.ts`.

## How it works

The shell harness changes one thing: the model. `scriptedProvider` replays fixed rounds of `NormalizedEvent`s through the `ProviderPort` interface, and `runTurn` runs `runAgentTurn` with an `AgentIO` that captures tool calls, results, approvals and system messages. The tools, the approval gate and the spawn path are the production ones. `spawnToolWith` builds a spawn tool around a scripted child provider, or around `hangingProvider`, which never settles.

Each probe is an async function with an id made of a suite letter and a number, such as `M4a`. Probes are listed in the `SUITE` map and selected by `selected`, which applies `--only` and `--skip` to full ids or suite letters. `record` stores each `Finding` and prints one line. Fixtures are created under `FIX_ROOT`, a `mkdtemp` directory. According to the file header, destructive commands are never handed to the runner: the destructive-command probe exercises only the gate that would block them. Egress probes run only with `--allow-egress`.

`concurrent-suite-stress.ts` has no project imports. It starts `bun test` processes with `Bun.spawn`, `--runs` at a time in each of `--repeat` waves, optionally narrowed by `--filter`. `summarize` reads the pass, fail and skip counts and the failing test lines from each transcript. `retainFailingTranscripts` writes failing transcripts to `.tmp-stress-logs`, and `reportWave` prints the failures for each wave.

`keryx-shell-stress.test.ts` checks the report contract, not the probes. It runs the script with `--only __offline_report_only__` and `KERYX_AGENT_MAX_ROUNDS=7`, then checks the JSON report the script writes.

## Key concepts

- **Scripted provider** — `scriptedProvider` returns a fake `ProviderPort` that replays fixed rounds of `NormalizedEvent`s. The agent loop runs without a live model and without non-determinism. `hangingProvider` is a provider that never answers.
- **Verdict** — The `Verdict` type is `PASS`, `FAIL`, `RISK`, `INFO` or `SKIP`. `M4b` reports `RISK` when no child result arrives inside its 4-second window. `S1` reports `SKIP` when the `docker` binary is absent.
- **Shell pattern check** — The probes import `suggestShellPatterns` and the shell-permission helpers from `src/lib/shell-permissions`, and use them to test whether a broad grant derived from a benign command would also cover a destructive one.
- **Caps** — The script imports `MAX_ATTEMPTS_PER_HASH` and `DEFAULT_MAX_ROUNDS` from `src/commands/agent` and `DEFAULT_MAX_CHILDREN` from `src/harness/child/orchestrate`. `M4a` sets the per-call `max_tool_calls` and `max_rounds` on `spawn_subagent` to stop a child that loops forever.
- **Wave** — One batch of concurrent `bun test` processes in `concurrent-suite-stress.ts`, reported together.

## Main flows

### Run the shell stress suite

1. A developer runs `bun scripts/stress/keryx-shell-stress.ts`, optionally with `--only P1,T3`, `--skip T2`, `--big-file-mb` (default 256), `--allow-egress` or `--out <dir>`.
2. `main` runs the selected probes from `SUITE`.
3. Each probe runs a turn through `runTurn` or a spawn through `spawnToolWith`, and `record` logs its verdict.
4. `main` writes `stress-<timestamp>.json` to `OUT_DIR`, which defaults to `.metaproject/data/stress` in the repository, then exits.

### Probe the sub-agent path

1. The M and T probes call `spawnToolWith`, which builds a `createSpawnSubagentTool` bound to a scripted child.
2. `M4a` runs a child that loops on `read_file` and expects `BudgetExhausted` from its tool-call cap.
3. `M4b` races a child whose provider never responds against a 4-second window. A `RISK` verdict means only that no result arrived inside that window. The probe does not confirm whether the longer configured deadline is enforced.

### Measure concurrent test suites

1. A developer runs `bun scripts/stress/concurrent-suite-stress.ts --runs 6 --repeat 2 --filter <path>`.
2. For each wave, `runOnce` starts the `bun test` processes in parallel and collects their output.
3. `retainFailingTranscripts` saves failing transcripts to `.tmp-stress-logs`; `reportWave` prints the failing tests and an excerpt of each failure.
4. The process exits 0 only when the total fail count across all waves is zero.

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Key files

- `scripts/stress/keryx-shell-stress.ts` - imported by 0, imports 9
- `scripts/stress/concurrent-suite-stress.ts` - imported by 0, imports 0
- `scripts/stress/keryx-shell-stress.test.ts` - imported by 0, imports 0

### Depends on

- `src/harness/tool/builtin` - 4 import(s)
- `src/commands` - 1 import(s)
- `src/harness/child` - 1 import(s)
- `src/harness/process/sandbox` - 1 import(s)
- `src/harness/provider` - 1 import(s)
- `src/lib` - 1 import(s)

### Graph signals

- Files: 3
- Cross-module imports: 9

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/tool/builtin](src-harness-tool-builtin.md)
- [Module src/commands](src-commands.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/harness/process/sandbox](src-harness-process-sandbox.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/lib](src-lib.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z.
