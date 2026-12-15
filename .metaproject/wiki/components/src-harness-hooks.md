# Module src/harness/hooks

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/harness/hooks` is the lifecycle hook runtime for `keryx shell`. It loads hook registrations from the built-in set and from user and project `hooks.json` files, selects and runs the ones that match an event, and folds their decisions and context into one result. It groups 21 file(s) and depends on `src/lib`, `src/harness/policy` and `src/harness/process/sandbox`.

## Overview

`src/harness/hooks` is the lifecycle hook runtime for `keryx shell`. It loads hook registrations from the built-in set and from user and project `hooks.json` files, runs the ones that match an event, and folds their decisions and context into one result. The result can only tighten the policy decision, never loosen it. It defines the ten lifecycle events from `SessionStart` to `SessionEnd`.

## How it works

The module has four layers and a few supporting files.

- **Types** (`types.ts`) declare `HookEventName`, the four `HookClass` values (`gate`, `gate-advisory`, `observe`, `context`), `HookRegistration`, the per-event payload shapes and `HookInvocationRecord`. `GATE_CAPABLE_EVENTS` (`PreToolUse`, `UserPromptSubmit`, `Stop`, `SubagentStart`) are the events whose decisions count. `PER_TOOL_EVENTS` are the events whose `matcher` is a regex over the tool name.
- **Config** (`config.ts`) builds the registration list. `loadHookConfig` reads `~/.keryx/hooks.json` (user scope) and `<project>/.metaproject/hooks.json` (project scope), validates each with `validateHookConfigDocument`, and merges both over `BUILTIN_HOOK_REGISTRATIONS` with `resolveHookRegistrations`. Any diagnostic makes the whole load return `ok: false`. An override (`isDisableOverride`) can only disable a hook. A project file cannot disable a protected built-in gate (`isProtectedBuiltinClass`), and a user-scope disable needs the `GATE_DISABLE_ACKNOWLEDGEMENT` value. Project registrations are digested by `digestProjectHooks` in `trust.ts` and compared with the stored trust state. Project hooks in the `untrusted` or `changed` state are removed from `registrations`, not just disabled. A `KERYX_HOME` or trust store inside the project is ignored, with a warning.
- **Runtime** (`runtime.ts`). `createHookRuntime` returns a `HookRuntime`. Its `fire(event, payload, ctx)` selects candidates by event, profile and matcher (`selectCandidates`). Gate and gate-advisory hooks run one at a time, and the first `deny` ends that group. Observe and context hooks run together through `Promise.all`, each raced against its own timeout. `runOneHook` catches throws, and failures become outcomes through `failureEffect` in `semantics.ts`. Command hooks go through `runCommandHook`, which builds stdin with `buildHookStdin`, env with `buildHookEnv` and argv with `resolveKeryxArgv`, then calls an injected `HookProcessRunner`. The process result is parsed by `parseHookResult` in `codec.ts`.
- **Built-in handlers** (`builtins.ts`). There are five built-in ids. `keryx.ctx-guard`, `keryx.security-check-input` and `keryx.security-check-output` are command handlers that run the Keryx binary itself. `keryx.learning-observer` and `keryx.impact-evidence` are builtin handlers, dispatched by name in `runBuiltinHook`. `resolveBuiltinCommandRunsIn` runs the three command built-ins `unsandboxed` unless the active profile requires isolation (`isIsolationRequired`).
- **Process execution** (`runner.ts`). `createRealHookRunner` spawns the command. It refuses `unsandboxed` runs when isolation is required, wraps the command with `wrapWithSandbox` when the sandbox launcher from `detectSandboxLauncher` is available, and fails closed as `sandbox-unavailable` otherwise. It caps output and sends SIGKILL to the process group on timeout. `buildHookEnv` passes through only `PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL` and `TERM` from the process environment, plus the `KERYX_*` identity fields, `CLAUDE_PROJECT_DIR` and the handler's own `env`.

`notices.ts` turns a load result into the lines `formatHookLoadNotices` returns for display at session start. `compose.ts` holds `tightenOutcome`, which folds gate decisions into one outcome for `UserPromptSubmit`, `Stop` and `SubagentStart`. For `PreToolUse`, `composeDecision` applies the same rule against the policy engine's own decision, and it runs outside `fire()`.

`forChild` derives a runtime for a spawned child agent. It keeps only enabled registrations with `appliesToChildAgents !== false`, hard-sets `interactive` to `false`, and starts with fresh per-child state, so a child never has an interactive approver.

## Key concepts

- **Hook class** sets how a hook's output and failures are treated. `gate` fails closed and honours its decision on a gate-capable event. `gate-advisory` honours its decision too, but its failure handling depends on the profile (`failureEffect`). `observe` only has side effects, its decision is never honoured, and it fails open. `context` may add `additionalContext` but never a decision, and it also fails open.
- **Registration** (`HookRegistration`) is a hook after merge. Its `scope` (`builtin`, `user` or `project`), `order` and `id` determine the run order.
- **Handler** is either a `command` (an argv that is never shell-interpolated) or a `builtin` (a name dispatched in-process).
- **Gate-capable events** are `PreToolUse`, `UserPromptSubmit`, `Stop` and `SubagentStart`. The per-tool events `PreToolUse`, `PostToolUse` and `PostToolUseFailure` match their `matcher` against the tool name.
- **Trust state** (`ProjectHooksTrustState`) of a project file is `none` when it has no full registrations to trust, `untrusted` when it has them but no entry is recorded, `changed` when the recorded digest no longer matches, or `trusted` when it does. The digest is `digestProjectHooks`'s `sha256:`-prefixed hash of the executable fields of each project registration (event, id, matcher, class, argv, cwd, env, timeout, runsIn, network, appliesToChildAgents, profiles, enabled), so the raw file bytes do not affect it.
- **HookFireResult** carries `decisions`, the optional `tightened` outcome and `denyReason`, the collected `additionalContext`, the invocation `records`, plus `warnings` and `anomalies`. Anomaly names include `hook-timeout`, `hook-crashed`, `hook-malformed-output` and `hook-sandbox-unavailable`.
- **Impact-evidence acknowledgement**: after an operator approves an impact-evidence `ask`, `acknowledgeImpactEvidence` records the files, and the next request for them carries `acknowledgement: "operator-approved"`. The acknowledgement is sent only when every file in the call has been approved.

## Main flows

1. **Config load.** `loadHookConfig` reads both files through an injectable `readFile`, runs `validateHookConfigDocument` on each, and passes them to `resolveHookRegistrations`. That merges them over the built-ins and applies disable-only overrides. It then digests the project registrations with `digestProjectHooks` and drops any project hook whose trust state is `untrusted` or `changed`.
2. **A PreToolUse gate.** A caller invokes `fire("PreToolUse", payload, { toolName })`. `selectCandidates` filters by event, profile and matcher, and the gate group runs in order through `runOneHook`. For a command hook, `runCommandHook` builds the stdin, environment and argv, then calls `runner.run`. The result goes through `parseHookResult`. A failure becomes a `buildFailureOutcome`, whose effect comes from `failureEffect`. The first `deny` ends the gate group. `fire()` returns the decisions, and the caller composes them with the policy decision through `composeDecision`.
3. **The impact-evidence built-in.** `runBuiltinHook` collects the target files of the call through `extractFilePathsFromToolInput`. It skips the call when every file has already been cleared for the session in `editedFiles`. Otherwise it calls the evidence provider under `runWithTimeout`, sends the acknowledgement if every file was operator-approved, and marks files clean only when the provider resolves without escalating. A timeout, crash or failed service leaves them unmarked, so a retry asks again.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Key files

- `src/harness/hooks/index.ts` - imported by 16, imports 10
- `src/harness/hooks/runtime.ts` - imported by 9, imports 9
- `src/harness/hooks/guard.test.ts` - imported by 0, imports 17
- `src/harness/hooks/types.ts` - imported by 14, imports 1
- `src/harness/hooks/config.ts` - imported by 5, imports 8
- `src/harness/hooks/failure-matrix.test.ts` - imported by 0, imports 13

### Depends on

- `src/lib` - 8 import(s)
- `src/harness/policy` - 8 import(s)
- `src/harness/process/sandbox` - 3 import(s)
- `src/harness/context` - 1 import(s)
- `src/contracts` - 1 import(s)

### Depended on by

- `src/commands` - 6 import(s)
- `src/harness/run` - 2 import(s)
- `src/lib` - 2 import(s)
- `src/harness/child` - 1 import(s)
- `src/harness/tool/builtin` - 1 import(s)

### Dependency basis

- Production imports only: 44 import(s) from test file(s) (e.g. `src/commands/agent-hooks.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/harness/hooks/index.ts`

### Graph signals

- Files: 21
- Cross-module imports: 21

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/harness/policy](src-harness-policy.md)
- [Module src/harness/process/sandbox](src-harness-process-sandbox.md)
- [Module src/harness/context](src-harness-context.md)
- [Module src/contracts](src-contracts.md)
- [Module src/commands](src-commands.md)
- [Module src/harness/run](src-harness-run.md)
- [Module src/harness/child](src-harness-child.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
