---
Title: Module src/harness/external
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/external` groups 21 file(s). Depends on `src/harness/external/codec`, `src/mcp-client`, `src/harness/monitor`. Exposes 13 public symbol(s)."
---
```markdown
---
Title: Module src/harness/external
Version: 1.0.0
Type: component
Status: accepted
Summary: "`src/harness/external` groups 21 file(s). Depends on `src/harness/external/codec`, `src/mcp-client`, `src/harness/monitor`. Exposes 13 public symbol(s)."
---

# Module src/harness/external

## Overview

`src/harness/external` runs external agent CLIs (such as `claude` and `codex`) and ACP agents as supervised child runs. Its entry point, `runExternalChild`, takes a dispatch's `runtime` block and returns an `ExternalChildOutcome` with a named `ExternalCompletionStatus`, so callers do not handle process spawning, vendor event formats or MCP-client details. The module graph lists `src/tui`, `src/harness`, `src/commands` and `scripts/smoke` as consumers.

## How it works

The module has four cooperating layers. Process spawning and git worktrees are injected ports, and `runtime.ts` also writes the staged result schema to a temp directory:

- **Contract**: `types.ts` holds the vocabulary: `ExternalAgentEntry` (one CLI described as data), `ExternalRunInput`, the canonical `ExternalEvent` union, and `ExternalAgentCodec`. A codec is three pure functions (`buildArgv`, `parseLine`/`parseEvents`, `classifyFailure`), with optional streaming (`buildStreamingArgv`, `encodeStdinMessage`) and resume (`buildResumeArgv`) members, so each vendor adapter can be tested offline against recorded transcripts. The adapters live under `src/harness/external/codec`.
- **Registry and validation**: `registry.ts` is a static `EXTERNAL_AGENTS` table of metadata (binary, detect argv, known version range, sandbox modes, transport), with lookup helpers such as `getExternalAgent` and `resolveAvailability`. It spawns nothing and never reports a login state; availability is `available`, `binary-missing`, or `not-probed`, and an out-of-range version is only a warning (`judgeVersion`). `dispatch.ts` `validateRuntimeBlock` fails closed in a fixed order: the agent must exist, a sandbox must be given, the agent's own CLI must support it, the release gate must implement it, and `read-only` must not contradict `allowed_actions`. Its refusal codes (`unknown-agent`, `agent-cannot`, `not-implemented`, `inconsistent-actions`, `missing-field`) separate "this agent cannot" from "keryx does not do that yet".
- **Orchestration**: `runtime.ts` `runExternalChild` runs one fixed sequence: capability gate, nesting depth, validation, codec or ACP transport resolution, optional version detection, the write-mode version check, staged result schema, prompt assembly, disposable worktree creation, execution, structured-result validation, and worktree removal in a `finally`. Every failure returns a named `ExternalCompletionStatus` and stops; it never falls back to another agent.
- **Supervision**: `supervise.ts` `superviseExternalRun` is the impure line-stream path. It spawns through an injected `ExternalSpawnPort` with stdin set to `"ignore"` or `"pipe"` only, parses stdout through the codec, counts unparseable lines as `skippedLines` rather than failing, and races stream drain against the wall-clock timeout and a settle timer that starts after a terminal event. Partial output is kept on every exit path. `supervise-mcp.ts` `superviseCodexMcpRun` is a separate path for `codex mcp-server`: it answers each elicitation through `src/mcp-client`, always runs `resolveApprovalDecision`, and denies when no approver is wired. `gatedSuperviseCodexMcpRun` applies the capability gate first. No production module calls either function; only tests and the live smoke test do, so `dispatch.ts` does not reach this path.

## Key concepts

- **External agent entry**: `ExternalAgentEntry` describes one agent CLI. `transportOf` returns its `transport`: `"line-stream"` (the default) or `"acp"`.
- **Run input**: `ExternalRunInput` is what a codec needs to build argv (prompt, cwd, sandbox, model, schema). `RunExternalChildInput` is the caller-facing input: the `runtime` block, `allowedActions`, task fields, `timeoutMs`, `parentEnv` and `depth`.
- **Sandbox**: `ExternalSandbox` is `"read-only"` or `"worktree-write"`. The registry's `sandboxModes` record what a CLI supports, and `dispatch.ts` records what keryx implements. The two are deliberately separate.
- **External events**: `ExternalEvent` is the canonical event set that vendor streams fold onto. `retry` is non-terminal. `child_finished` and `child_failed` are terminal, as `TERMINAL_EVENT_KINDS` and `isTerminalEvent` define.
- **Outcomes and status**: `ProcessOutcome` is what `classifyFailure` reads. `ExternalChildOutcome` carries `status`, `output`, `partial`, `sessionRef`, `argv`, `worktreePath`, `costUnits` and, for ACP runs, `acp`. A missing cost stays absent and is never zero. `runtime.ts` itself produces `Completed`, `Timeout`, `Denied` and `Error`.
- **Structured result**: a `Completed` run's output must validate against the `subagent-result` schema. A violation becomes `Error`, with the original text moved to `partial`.
- **Dependency injection**: `RunExternalChildDeps` supplies the spawn port, worktree port, capability gate, optional `detect`, the nesting ceiling and callbacks, which keeps the module independent of concrete process implementations.

## Main flows

### Run an external child

1. A caller builds a `RunExternalChildInput` whose `runtime` block names the agent, sandbox and limits.
2. `runExternalChild` calls `deps.capability()` and `canNestExternalChild`, then `validateRuntimeBlock` resolves the registry entry.
3. For a line-stream agent, `getExternalCodec` returns the codec. For `transport: "acp"` the run goes to `runAcpBranch`, which calls `runAcpInWorktree` and, when `projectRoot` is set, `persistAcpRun`.
4. On the codec branch, the `subagent-result` schema is staged, the prompt is assembled, and a worktree is created. The codec's `buildArgv` (or `buildStreamingArgv` for a steerable run) feeds `superviseExternalRun`.
5. `buildOutcome` maps the run onto a status. A run stopped for size reports its named `overflow` first, then the codec's `classifyFailure` decides: a timeout is `Timeout`, a cause matching the denied markers is `Denied`, and anything else is `Error`. `validateStructuredResult` runs on `Completed` output, and the worktree is removed in the `finally`.

### Observe a line-stream run

1. `superviseExternalRun` spawns the child and pumps each stdout line through `codec.parseEvents` (or `parseLine`). A blank line is ignored; an unparseable line increments `skippedLines` unless `isRecognisedLine` accepts it.
2. Each parsed event is checked against the output budget, added to the transcript, and passed to `onEvent` as it arrives. Output or stderr past its budget stops the run with a named `overflow`.
3. A terminal event starts a settle timer (`terminalSettleMs`). If the streams do not close in time, the child is killed and the run is treated as ended, not timed out (`timedOut` stays false).
4. On the wall-clock timeout the child is killed, and the outcome is built from the transcript collected so far with `timedOut: true`. The kill and the exit signal are raced, so a wrapper process cannot hold the run past its ceiling.

### Supervise a codex MCP run

1. `superviseCodexMcpRun` connects through `deps.client.connect` to the `codex mcp-server` child and records a `child_started` event.
2. Each `elicitation/create` request is correlated with a sibling `codex/event` by `call_id` (`correlateElicitation`) and classified for risk (`classifyElicitationRisk`).
3. `resolveApprovalDecision` runs for every elicitation. An `auto` decision approves. Otherwise `deps.requestApproval` is raced against `elicitationTimeoutMs` (default 45 seconds, `DEFAULT_ELICITATION_TIMEOUT_MS`), and a timeout counts as a deny. With no approver wired, the request is denied at once.
4. Each answer is recorded in the returned `elicitations` array and never added to `events`.
5. The `tools/call` result becomes `child_finished`, or `child_failed` on an error or timeout. The connection is then closed, and a failed close is ignored.

---

## Reference

### Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `ExternalSandbox` | type | Execution boundary or isolation concept |
| `ExternalAgentEntry` | interface | Describable external agent or integration |
| `ExternalRunInput` | interface | Parameters to start an external run |
| `ExternalEvent` | type | Observable activity during an external run |
| `TERMINAL_EVENT_KINDS` | constant | Event kinds that mark completion |
| `isTerminalEvent` | function | Predicate to identify terminal events |
| `ProcessOutcome` | interface | Typed result for completed processes |
| `ExternalAgentCodec` | interface | Translation between harness and external representations |
| `ExternalCompletionStatus` | type | Normalized completion state |
| `ExternalChildOutcome` | interface | Result of an external child run |
| `RunExternalChildInput` | interface | Input for starting an external child |
| `RunExternalChildDeps` | interface | Injectable runtime dependencies |
| `runExternalChild` | function | Main execution entry point |

### File Inventory

| File | Imports | Reused By |
|------|---------|-----------|
| `types.ts` | 0 | 26 |
| `runtime.ts` | 10 | 4 |
| `supervise.ts` | 2 | 11 |
| `registry.ts` | 1 | 10 |
| `supervise-mcp.ts` | 9 | 2 |
| `dispatch.ts` | 2 | 4 |

### Module Dependencies

- [src/harness/external/codec](src-harness-external-codec.md) — codec boundary (6 imports)
- [src/mcp-client](src-mcp-client.md) — MCP client integration (5 imports)
- [src/harness/monitor](src-harness-monitor.md) — lifecycle observation (2 imports)
- [src/harness/child](src-harness-child.md) — child process abstractions (2 imports)
- [src/capability](src-capability.md) — capability definitions (2 imports)
- [src/commands](src-commands.md) — command layer (2 imports)

### Module Consumers

- [src/tui](src-tui.md) — 14 imports
- [src/harness](src-harness.md) — 11 imports
- [src/harness/external/codec](src-harness-external-codec.md) — 5 imports
- [src/commands](src-commands.md) — 4 imports
- `scripts/smoke` — 3 imports
- [src/mcp-servers](src-mcp-servers.md) — 2 imports

---

## Related Pages

- [Wiki Index](../index.md)
- [Module src/harness/external/codec](src-harness-external-codec.md)
- [Module src/mcp-client](src-mcp-client.md)
- [Module src/harness/monitor](src-harness-monitor.md)
- [Module src/harness/child](src-harness-child.md)
- [Module src/capability](src-capability.md)
- [Module src/commands](src-commands.md)
- [Module src/tui](src-tui.md)
- [Module src/harness](src-harness.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections are drafts for the gdwiki enrich workflow.
```
