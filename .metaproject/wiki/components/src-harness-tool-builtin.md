---
Title: Module src/harness/tool/builtin
Version: 0.1.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:8ebb184f114016df927b275971fda6ad6baae256123281773549fa2055470943
Summary: "`src/harness/tool/builtin` groups 18 file(s). Depends on `src/harness/provider`, `src/harness/process/sandbox`, and `src/harness/web`, and exposes 9 public symbol(s)."
---

# Module src/harness/tool/builtin

## Summary

`src/harness/tool/builtin` groups 18 file(s). It depends on `src/harness/provider`, `src/harness/process/sandbox`, and `src/harness/web`, and exposes 9 public symbol(s).

## Overview

This module holds the tools a keryx agent can call. Each tool is an `InteractiveTool` that takes the model's input and returns an `InteractiveToolResult` the model can read. The set covers file reads and patches, shell commands and their background tasks, web fetch and search, metaproject and Slate access, workspace lifecycle, and subagent spawning. The files are adapters: the sandboxed web transport, process spawning and child-agent orchestration live in other modules.

## How it works

Each group wraps one capability and leaves the heavy work to infrastructure modules:

- **Read-only tools.** `builtinReadOnlyTools` in `interactive-tools.ts` (line 367) returns the tools with risk `read`. `confineToRoot` (line 283) returns `null` for a path that escapes the project root or runs through a dangling symlink, so such a call is refused. A result whose `output` was shortened can carry the full text in `spill`.
- **Shell.** `shellExecTool` in `shell-exec-tool.ts` (line 442) is the command tool, with risk `shell`. It takes the spawn plan from `src/harness/process/shell-spawn`. The OS sandbox is opt-in through `KERYX_SANDBOX_SHELL`. Stopping a command signals its whole process group with `process.kill(-pid, …)`. `CommandRunner` (line 64) is the seam tests use to replace the runner.
- **Background tasks.** `background-job-registry.ts` tracks each shell command as a task. When the caller's wait ends while the task is still running, `promote(jobId)` (line 322) moves it to the background; the task is not killed. Promotion is refused past twice the output cap. Stopping a task signals its process group (line 547).
- **Metaproject.** `metaproject-tools.ts` builds its tools from `METAPROJECT_OPERATIONS` in `metaproject-operations.ts` when given a port (`toInteractiveTools`). Without a port it runs fixed keryx read-only subcommands with argument arrays, never a shell string. `search_code` also uses the subprocess when the port has no in-process backing. `normalizeSearchResult` rewrites a missing-ripgrep failure into an actionable message.
- **Web.** `web-fetch-tool.ts` (`webFetchTool`) refuses a URL that holds outbound secret-shaped content before any connection. It asks the active provider's `pageFetcher` first. When no fetcher is connected, or the provider did not answer, `SandboxedWebTransport` from `src/harness/web` retrieves the page. Content from the provider path goes through `sanitizeWebContent`. `web-search-tool.ts` (`webSearchTool`) is the search counterpart.
- **Slate and workspaces.** `slate-tool.ts` exports `slateReadTool` (`slate_read`) and `slateWriteSeedTool` (`slate_write_seed`). `workspace-lifecycle-tool.ts` exports `workspaceCreateTool`, `workspaceListTool`, `workspaceShowTool` and `workspaceProposeTool`. Their risk is `read`, and the file's comment says they bypass the destructive-approval gate on purpose.
- **Subagents.** `spawn-subagent-tool.ts`, tool `spawn_subagent`, has risk `delegate`. It reserves budget through `RemainingBudgetLedger` (`src/harness/child/ledger`), runs the child through `spawnSubagent` and `src/harness/child/orchestrate`, and passes the child's result through `foldChildSummary` before the parent sees it. The child's capability set includes `builtinReadOnlyTools` (line 1642).

## Key concepts

### Interactive tool

An `InteractiveTool` (`interactive-tools.ts`, line 96) has a `definition` with a name, a description, a JSON `inputSchema` and a `risk`, and an `invoke(input, ctx)` that returns an `InteractiveToolResult`.

### Interactive tool result

`InteractiveToolResult` carries `output` and `isError`. `untrusted` (line 26) marks external content. `spill` (line 33) holds the full text when `output` was shortened.

### Risk class

`ToolRisk` (`src/harness/tool/types.ts`, line 45) is a closed set: `read`, `write`, `shell`, `network`, `credential`, `delegate` and `destructive`. The tools here use `read`, `shell` and `delegate`. Whether a call needs approval is decided by the agent driver, not by this module.

### Task phases

A shell task reports phase `foreground` (the caller waits for it) or `background` (the model polls it with `shell_job_output`). Task ids have the form `task-<n>-<pid>` (`background-job-registry.ts`, line 887).

### Subagent tooling

`SubagentMode` (`spawn-subagent-tool.ts`, line 109) is `read_only` or `general`. `resolveSubagentTimeoutMs` (line 586) reads the child's timeout, and `ENV_SUBAGENT_TIMEOUT_MS` names the environment variable `KERYX_SUBAGENT_TIMEOUT_MS` that overrides it.

## Main flows

### Shell command

1. The model proposes `shell_exec`, which `shellExecTool` (`shell-exec-tool.ts`, line 442) builds. Its risk is `shell`, so the agent driver gates it before this code runs.
2. The command starts through the task registry, and the tool waits for `yieldMs` (line 544). The spawn itself comes from `src/harness/process/shell-spawn`.
3. If the command is still running when the wait ends, the tool calls `jobRegistry.promote(taskId)` (line 576). The call then returns with the task still running, and the model reads output later with `shell_job_output`. A promotion that is refused leaves the task in the foreground.

### Subagent spawn

1. The model proposes a child through `spawn_subagent` (`spawn-subagent-tool.ts`, risk `delegate`).
2. The tool reserves budget in a `RemainingBudgetLedger`, then calls `spawnSubagent` from `src/harness/child/orchestrate`. A refusal goes back to the model as the tool result.
3. The child runs with the capabilities the tool gives it, which include `builtinReadOnlyTools`.
4. The child's result, including a partial one on a deadline, goes through `foldChildSummary` before the parent sees it.

### Web lookup

1. The agent calls `web_fetch` (`webFetchTool`, `web-fetch-tool.ts`, line 59) or `web_search`.
2. For fetch, a URL with outbound secret-shaped content is refused before any connection. The active provider's `pageFetcher` runs first. If none is connected, or the provider did not answer, `SandboxedWebTransport` retrieves the page.
3. The provider's content goes through `sanitizeWebContent` before it is returned. A refused secret is recorded when the tool has a `cwd`.

---

## Public API

### Interfaces
- `InteractiveToolResult`
- `InteractiveTool`
- `StructuredSubagentResult`
- `SpawnSubagentTool`
- `SpawnSubagentToolDeps`

### Functions
- `confineToRoot` — constrain command scope to a root directory
- `builtinReadOnlyTools` — collect read-only tool set
- `resolveSubagentTimeoutMs` — resolve timeout from config or environment

### Constants and types
- `SubagentMode`
- `SpawnSubagentFleetEvent`
- `SubagentCompletionStatus`
- `DEFAULT_SUBAGENT_LEDGER_RUNTIME_MS`
- `DEFAULT_SUBAGENT_MAX_ROUNDS`
- `MAX_SUBAGENT_MAX_ROUNDS`
- `ENV_SUBAGENT_TIMEOUT_MS`

## Key files

| File | Imported by | Imports |
|------|-------------|---------|
| `interactive-tools.ts` | 32 | 1 |
| `spawn-subagent-tool.ts` | 13 | 15 |
| `background-job-registry.ts` | 16 | 2 |
| `shell-exec-tool.ts` | 11 | 4 |
| `metaproject-tools.ts` | 7 | 3 |
| `workspace-lifecycle-tool.ts` | 5 | 5 |

## Dependencies

### Depends on
- `src/session` — 12 imports
- `src/harness/provider` — 9 imports
- `src/harness/web` — 5 imports
- `src/harness/tool` — 4 imports
- `src/lib` — 3 imports
- `src/security` — 3 imports

### Depended on by
- `src/commands` — 29 imports
- `src/tui` — 14 imports
- `scripts/benchmark` — 9 imports
- `scripts/stress` — 4 imports
- `src/security` — 3 imports
- `src/sac` — 2 imports

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/commands](src-commands.md)
- [Module scripts/benchmark](scripts-benchmark.md)

## Changelog

- **0.1.1** — Reference refreshed from the code graph (5886c474)
- **0.1.0** — Generated by `keryx wiki collect` at 2026-08-13T11:45:47.763Z
