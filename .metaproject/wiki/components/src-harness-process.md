---
Title: Module src/harness/process
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/process` is the harness module for running commands through a contained process execution boundary. It defines public types for describing a command, observing process activity, and returning a final outcome, and it provides helpers for shell-oriented sandbox and spawn configuration."
---
# Module src/harness/process

## Summary

`src/harness/process` is the harness module for running commands through a contained process execution boundary. It defines public types for describing a command, observing process activity, and returning a final outcome, and it provides helpers for shell-oriented sandbox and spawn configuration.

## Overview

This module owns how the harness runs an approved command as a contained subprocess. Its entry point is `runContainedProcess` in `executor.ts`, a fail-closed core that runs its deny gates, calls an injected `ProcessAdapter` at most once, and classifies the adapter's observation into a typed outcome. It also owns the shell planning in `shell-spawn.ts`, which turns sandbox settings into the `SandboxSpawnPlan` used for `shell_exec`. The sandbox launcher code is in `src/harness/process/sandbox`, and the module is consumed by `src/commands` and `src/harness/tool/builtin`.

## How it works

The module has two halves: a deterministic executor that decides and classifies, and a single adapter that performs the side effect. Shell planning sits beside them.

`runContainedProcess` in `executor.ts` runs three deny gates before any side effect, in this order: `guardAction` on the command, an env allowlist that rejects any key on `command.env` not in `envAllowlist` (only the key name is reported), and `inheritBudget` against the parent's remaining runtime. Only then does it call `adapter.spawn(command)`. Clock and id sources come from `RunContainedProcessDeps`. The returned `ProcessObservation` alone drives the outcome. A `clean-exit` becomes `completed` with the real exit code, unless `outputBytes` exceeds `outputLimitBytes`, which makes it `output-overflow`. `deadline-exceeded` becomes `timeout`. A `cancelled` observation, or `input.cancelled` set by the caller, becomes `cancelled`. `spawn-error` and unknown kinds become `blocked`, with no receipt. Timeout, overflow and cancel receipts are `indeterminate`, not success.

`real-process-adapter.ts` holds `RealProcessAdapter`, the only code here that starts a real process. Its constructor throws unless `allowRealSubprocess` is set or `KERYX_ALLOW_REAL_SUBPROCESS=1`. `spawn` calls `spawnSync` with `timeout`, `killSignal: "SIGKILL"` and `maxBuffer`, then passes the result to `classifyProcessResult`, which is exported so the rules can be tested without spawning. Deadline kills are leader-only, so grandchildren are not reaped. `observedHash` covers the path and argv, not captured output, so output that may contain secrets never reaches evidence.

`shell-spawn.ts` builds the `shell_exec` spawn. `resolveShellSandboxMode` reads `KERYX_DANGEROUSLY_DISABLE_SANDBOX`, then `KERYX_SANDBOX_SHELL` or the saved sandbox defaults, and picks `off`, `workspace` or `strict`. `resolveShellEnv` starts from the process environment, drops credentials keryx saved from its config unless `KERYX_SHELL_PASS_SAVED_KEYS=1`, and sets `KERYX_TOOL_CALL=1`. `resolveShellSpawn` first scopes the environment through `prepareProjectGithubShell`. In `off` mode it returns a plain `/bin/sh -c` spawn. Otherwise it fails if `detectSandboxLauncher` finds no launcher. For a `restricted` profile it starts a proxy with `setupNetworkRun`, then wraps the command with `wrapWithSandbox`. The plan's `netClose` closes both the proxy and the scoped GitHub account.

## Key concepts

- **ContainedCommand** — An approved `path`, `argv`, `env` and `cwd`, passed unchanged to `adapter.spawn`.
- **ProcessAdapter** — The single side-effecting port. Its `spawn` returns one `ProcessObservation`.
- **ProcessObservation / ProcessObservationKind** — What the adapter saw: `clean-exit`, `deadline-exceeded`, `output-overflow`, `cancelled` or `spawn-error`, with exit code, output bytes, termination mode and observed hash.
- **ContainedProcessOutcome** — The typed result: `completed`, `timeout`, `output-overflow`, `cancelled` or `blocked`. Only `completed` confirms an effect. `blocked` carries a reason and no receipt, and it also covers spawn errors, because no effect boundary was crossed.
- **RunContainedProcessInput / RunContainedProcessDeps** — The approval surface (worktree root, env allowlist, policy profile, risk, budget, output limit) plus the injected `idSeq` and `clock`.
- **ShellSandboxMode** — `off`, `workspace` or `strict`. `strict` turns network off unless domains are allowed.
- **SandboxSpawnPlan** — The `spawnArgs`, final `env`, and `netClose` hook for the restricted-network proxy.
- **Resolution helpers** — `resolveShellEnv`, `resolveShellSpawn`, `shellSandboxProfile`, `resolveShellRestrictedMasks` and `extraReadDenyRoots` turn harness and sandbox settings into concrete spawn inputs.

## Main flows

### Run a contained process

The caller passes a `RunContainedProcessInput` and `RunContainedProcessDeps` to `runContainedProcess`. The guard, env allowlist and budget gates run in that order, and any denial returns `blocked` before `adapter.spawn` is called. If all three pass, `adapter.spawn` runs once and its observation is classified. A clean, in-bounds exit returns `completed` with an `EvidenceRecord` and an `evidence:`-prefixed reference. A clean exit over `outputLimitBytes` becomes `output-overflow`. A `deadline-exceeded`, overflow or cancel observation returns `timeout`, `output-overflow` or `cancelled`, each with an `indeterminate` receipt.

### Resolve a shell spawn plan

`resolveShellSpawn(root, command, baseEnv)` first calls `prepareProjectGithubShell` to get a scoped environment, then resolves the plan against it. `resolveShellSandboxMode(process.env)` picks the mode. In `off` mode it returns a plain `/bin/sh -c` spawn. Otherwise `detectSandboxLauncher` must find a launcher, or the call returns an error instead of running unsandboxed. If `shellSandboxProfile` gives a `restricted` network, `resolveShellRestrictedMasks` and `setupNetworkRun` start a proxy and its env additions are merged in. `wrapWithSandbox` then produces the wrapped argv. If wrapping is refused, the proxy and the scoped account are both closed before the error returns.

### Real adapter interaction

Only `RealProcessAdapter` starts a real process. Its constructor throws unless `allowRealSubprocess` (or `KERYX_ALLOW_REAL_SUBPROCESS=1`) is set. `spawn` runs `spawnSync` in `command.cwd` with the approved env, a `SIGKILL` deadline and a `maxBuffer` cap, then passes the result to `classifyProcessResult`. `ETIMEDOUT`, or a signal that fired because the adapter's own deadline killed the child, becomes `deadline-exceeded`. `ENOBUFS` becomes `output-overflow`. Any other signal becomes `spawn-error` naming the signal, never a timeout. A clean result reports the real `exitCode` and captured byte count.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `ContainedCommand`
- `ProcessObservationKind`
- `ProcessObservation`
- `ProcessAdapter`
- `ContainedProcessOutcome`
- `RunContainedProcessInput`
- `RunContainedProcessDeps`
- `runContainedProcess`
- `ShellSandboxMode`
- `SandboxSpawnPlan`
- `resolveShellSandboxMode`
- `extraReadDenyRoots`
- `resolveShellRestrictedMasks`
- `resolveShellEnv`
- `resolveShellSpawn`

### Key files

- `src/harness/process/executor.ts` - imported by 15, imports 7
- `src/harness/process/shell-spawn.ts` - imported by 5, imports 8
- `src/harness/process/executor.test.ts` - imported by 0, imports 6
- `src/harness/process/real-process-adapter.ts` - imported by 4, imports 1
- `src/harness/process/shell-env.test.ts` - imported by 0, imports 4
- `src/harness/process/real-process-adapter.classify.test.ts` - imported by 0, imports 2

### Depends on

- `src/harness/process/sandbox` - 5 import(s)
- `src/harness/mutation` - 2 import(s)
- `src/lib` - 2 import(s)
- `src/harness/child` - 1 import(s)
- `src/harness/evidence` - 1 import(s)
- `src/harness/policy` - 1 import(s)

### Depended on by

- `src/harness/process/sandbox` - 5 import(s)
- `src/commands` - 2 import(s)
- `src/harness/tool/builtin` - 2 import(s)

### Dependency basis

- Production imports only: 17 import(s) from test file(s) (e.g. `src/commands/harness-exec-extension-wave.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 7
- Cross-module imports: 15

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/process/sandbox](src-harness-process-sandbox.md)
- [Module src/harness/mutation](src-harness-mutation.md)
- [Module src/lib](src-lib.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/harness/evidence](src-harness-evidence.md)
- [Module src/harness/policy](src-harness-policy.md)
- [Module src/commands](src-commands.md)
- [Module src/harness/tool/builtin](src-harness-tool-builtin.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.1 - Generated sections regenerated by `keryx wiki collect --force`; prose untouched.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections are drafts for the gdwiki enrich workflow.
