---
Title: Module src/harness/run
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/run` is the offline, deterministic run loop of the harness: `runOffline` assembles startup, provider streaming, policy, tool execution, redaction and the completion gate into one run."
---
```markdown
---
Title: Module src/harness/run
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/run` is the offline, deterministic run loop of the harness: `runOffline` assembles startup, provider streaming, policy, tool execution, redaction and the completion gate into one run."
---
# Module src/harness/run

## Overview

`src/harness/run` owns one offline, deterministic harness turn. Its entry point, `runOffline` in `src/harness/run/run.ts`, wires startup, the provider stream, policy decisions, hooks, the tool executor, redaction, the append-only session and the completion gate into one run, and returns a `RunResult` whose `output` is a `HarnessRunOutput`.

The module also exports the types a caller passes in or reads back: `RunDeps`, `CompletionRequirements`, `RunResult`, `HarnessRunOutput`, `HarnessRunOutputMetrics` and `UnresolvedRisk`. `cli.ts` adds `runViaCli`, a thin transport that calls `runOffline` unchanged.

## How it works

- **Startup gate first.** `runOffline` calls `startRun` (from `src/harness/startup`) before anything else. Any outcome other than `started` goes to `earlyTermination`, which returns a `failed` output with `blocker:startup` and never opens a provider stream.
- **Stream loop.** The run reads the events of `deps.provider.stream(...)`. `tool_call_start` only records the tool name for a call id. Each `tool_call_end` is one call to decide and, if allowed, execute. `model_end` marks the final message and fires the `Stop` hook when hooks are set.
- **Per-call decision pipeline.** `decide()` from `src/harness/policy/engine` runs first. If both `metaprojectPort` and a positive `blastRadiusThreshold` are set, `escalateForBlastRadius` can tighten an `allow` to `ask`. The `PreToolUse` hook then fires with the decide outcome, and `composeDecision` (from `src/harness/hooks/compose`) folds its decisions in. If an `approver` is set, it is consulted for an `ask`, and it can only turn that into `allow` when its returned fingerprint equals this call's action fingerprint. Only an `allow` reaches execution.
- **Guards before execution.** Before invoking a call, the run checks a tool-call budget (`budget_exceeded`) and a loop guard that trips when one action fingerprint reaches `LOOP_THRESHOLD` (3). Each trip records an `UnresolvedRisk` and a blocker, then stops the loop.
- **Execution and persistence.** `deps.toolExecutor.invoke` runs the call. A thrown error becomes `blocker:tool-rejected:<id>`, and a result whose status is not `succeeded` becomes a `blocker:tool-<errorCode or failed>:<id>`. The result passes through `redactForPersistence` (from `src/harness/evidence/redaction`) with the injected `scan`, then is appended to an `AppendOnlySession` as a `tool_result` reference.
- **Completion.** `evaluateCompletion` (from `src/harness/completion/gate`) checks the required gates, the required evidence ids, the undisposed blockers and the final-message flag. `resolveStatus` then maps the outcome: any unresolved risk gives `blocked`, a gate `pass` gives `completed`, a gate `blocked` gives `blocked`, and anything else gives `failed`.
- **Hooks are optional.** Without `deps.hooks` no hook fires, and `RunResult` omits `hookInvocations` and `hookWarnings`. With hooks, a `deny` or `ask` from `UserPromptSubmit` ends the run `blocked` before the stream opens.
- **Determinism.** The run takes time and ids only from `deps.clock` and `deps.idSeq`. The `runId`, `sessionId` and `requestId` values derive from the context manifest hash.

## Key concepts

- **RunDeps**: the injected bundle. Required fields are `provider`, `toolRegistry`, `toolExecutor`, `policyProfile`, `clock`, `idSeq` and `interactive`. Optional fields are `metaprojectPort`, `blastRadiusThreshold`, `scan`, `completionRequirements`, `hooks` and `approver`. The run creates its own `AppendOnlySession`, so the session is not part of `RunDeps`.
- **CompletionRequirements**: `requiredGates` (gates that must report `pass`) and `requiredEvidenceRefs` (evidence ids that must appear among those the run records). Both default to empty.
- **HarnessRunOutput**: the terminal document. It carries `status`, `gate`, `artifacts`, `unresolvedBlockerIds` and, when there is a stop reason, `unresolvedRisks`.
- **HarnessRunOutputMetrics**: `toolCalls`, `modelRequests` and `retries`. In this module `retries` is always `0`, the token and wall-time fields are `null`, and `reliability` is `"unknown"`.
- **UnresolvedRisk**: a string-literal union, `"budget_exceeded" | "loop_detected"`, not an interface. Any entry forces the run to `blocked`.
- **Blockers**: undisposed blockers are plain strings such as `blocker:tool-rejected:<id>`, `blocker:redaction-failed:<id>` and `blocker:hook-denied:UserPromptSubmit`. They are passed to the completion gate as undisposed blocker ids.
- **RunResult**: `output` plus the ordered `events`, `decisions` and `sessionEntries`, and the hashes `sessionManifestHash`, `eventLogHash`, `toolRegistryHash`, `transcriptHash` and `expectedStateHash`.

## Main flows

### 1. Offline run through `runOffline`

1. The caller passes a `HarnessRunInput`, a `HarnessConfig` and a `RunDeps` bundle. `startRun` decides whether the run may start.
2. If `UserPromptSubmit` is denied or asked, the run ends `blocked` before the provider stream opens.
3. The loop reads provider events. For each complete tool call it runs the decision pipeline, the budget and loop guards, then `toolExecutor.invoke`, then the optional `PostToolUse` or `PostToolUseFailure` hook.
4. Each result is redacted and appended to the session as a `tool_result` reference. A `model_end` event sets the final-message flag.
5. `evaluateCompletion` and `resolveStatus` set the terminal status, and `runOffline` returns a `RunResult` whose `output` is a `HarnessRunOutput`.

### 2. Headless call that is not allowed

1. `runOffline` sets `policyContext.interactive` to `askable`, which is `deps.interactive || deps.approver !== undefined`, and calls `decide()` from `src/harness/policy/engine`.
2. The decision is pushed to `decisions` and appended to the session as a `policy_decision` entry.
3. A call whose composed decision is not `allow` is skipped with `continue`. It never reaches `toolExecutor`, and no tool result is recorded.

### 3. CLI invocation and replay

1. `runViaCli` in `src/harness/run/cli.ts` passes its arguments to `runOffline` and returns the `RunResult` unchanged.
2. The CLI adds no policy of its own, so it cannot change a decision made in-process.
3. The `RunResult` hashes are the state a replay fixture binds to, as `run.ts` documents (the comment points to `src/harness/replay/replay.ts`).

---

## Reference

### Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `runOffline` | function | Primary entry point for starting a run with a `RunDeps` bundle |
| `RunResult` | interface | Top-level outcome shape combining output, metrics, and risk |
| `HarnessRunOutput` | interface | Qualitative result artifacts produced by a run |
| `HarnessRunOutputMetrics` | interface | Quantitative measures capturing run performance or quality |
| `CompletionRequirements` | interface | Declared conditions that must be satisfied for a run to complete |
| `RunDeps` | interface | Dependency bundle supplying tools, providers, policies, and sessions |
| `UnresolvedRisk` | interface | Records remaining uncertainty or unmet requirements from a run |

### Key files

| File | Purpose |
|------|---------|
| `src/harness/run/run.ts` | Main implementation (imported by 15 modules, imports 14 modules) |
| `src/harness/run/cli.ts` | Command-line entry point (imported by 1 module, imports 3 modules) |
| `src/harness/run/run.test.ts` | General behavior tests (imports 10 modules) |
| `src/harness/run/run.metaproject.test.ts` | Metaproject-level expectation tests (imports 10 modules) |
| `src/harness/run/run.completion-requirements.test.ts` | Completion requirement tests (imports 8 modules) |

### Dependencies

- [Module src/harness/tool](src-harness-tool.md) — 12 imports
- [Module src/harness](src-harness.md) — 11 imports
- [Module src/harness/provider](src-harness-provider.md) — 7 imports
- [Module src/harness/policy](src-harness-policy.md) — 6 imports
- [Module src/harness/session](src-harness-session.md) — 2 imports
- [Module src/contracts](src-contracts.md) — 1 import

### Dependents

- [Module src/harness](src-harness.md) — 3 imports
- [Module src/lib](src-lib.md) — 3 imports
- [Module src/commands](src-commands.md) — 2 imports
- [Module src/harness/replay](src-harness-replay.md) — 2 imports
- [Module src/harness/resume](src-harness-resume.md) — 2 imports

### Module metrics

- **Files**: 5
- **Cross-module imports**: 41

## Related pages

- [Wiki Index](../index.md)
- [Module src/harness/tool](src-harness-tool.md)
- [Module src/harness](src-harness.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/harness/policy](src-harness-policy.md)
- [Module src/harness/session](src-harness-session.md)
- [Module src/contracts](src-contracts.md)
- [Module src/lib](src-lib.md)
- [Module src/commands](src-commands.md)
- [Module src/harness/replay](src-harness-replay.md)
- [Module src/harness/resume](src-harness-resume.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- **0.1.0** — Initial draft generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections are drafts for the gdwiki enrich workflow.
```
