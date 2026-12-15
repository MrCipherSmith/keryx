---
Title: Module src/harness/tool
Version: 0.1.3
Type: component
Status: accepted
VerifiedAt: 1675e43360b9d786d2916a9518ebe46bb3b7747c
VerifiedScope: sha256:5027c12126fa3ce470c0fe21bce73e15416061ed3e9039223e44509dee4b4fe5
Summary: "`src/harness/tool` groups 13 file(s). Depends on `src/gdgraph`, `src/memory`, `src/contracts`. Exposes 17 public symbol(s)."
---

# Module src/harness/tool

## Summary

`src/harness/tool` defines the harness-facing vocabulary and boundaries for working with tools. It models tool definitions, calls, execution state, and results, and provides interfaces for registering tools and requesting their execution.

The module also adapts metaproject operations for use in the harness. Its primary dependencies are `src/gdgraph`, `src/memory`, and `src/contracts`; it also has supporting dependencies on `src/mcp`, `src/flow`, and `src/wiki`.

## Overview

This module is the tool boundary of the harness. It defines how a tool is described, called, executed and recorded, and it is the only route by which the model reaches a tool: a call runs only after it passes the registry gate. Metaproject operations (graph, memory, wiki, skills) are exposed as tools through an adapter in the same module.

## How it works

Five files carry the contract and the gate. `types.ts` holds the shapes, mirroring `tool-definition.schema.json` and `harness-tool-call.schema.json`, plus a few in-memory-only fields such as `classification`. `registry.ts` (`ToolRegistry`) keeps definitions keyed by `toolId` and builds `ToolRegistrySnapshot`s. `tool-port.ts` (`validateToolCall`) is the gate: envelope, registration and input checks, with all their errors combined. `fake-tool.ts` (`FakeToolExecutor`, the read-only `fake.read` tool) implements `ToolExecutorPort` on top of that gate. `output-spill.ts` bounds large results. The metaproject layer is `metaproject-port.ts` (the `MetaprojectPort` interface), `metaproject-operations.ts` (the operation table and its projections) and `metaproject-adapter.ts` (`createMetaprojectAdapter`, which implements the port).

## Key concepts

- **`ToolDefinition`** describes one tool: `toolId`, `version`, `inputSchema`, `outputSchema`, `risk` (`ToolRisk`), `capabilities`, `limits` (`ToolLimits`), `replay` (`ToolReplay`) and the in-memory `classification` (`ToolClassification`).
- **`ToolProvenance`** ties an invocation to its project root, worktree, session, turn and tool-call id.
- **`ToolCall` and `ToolInvocation`** are the call envelope (`toolName`, `input`, `runId`, `sessionId`) and the value passed to the port: the call, its provenance, an optional budget and an `AbortSignal`.
- **`CausalIds`** holds `runId`, `sessionId` and `correlationId`, the identifiers that trace an execution back to its run.
- **`ToolExecutionState` and `ToolExecutionStateValue`** record the write-ahead state of an execution: `prepared`, `executing`, `succeeded`, `failed`, `cancelled`, `outcome-unknown` or `reconciled`.
- **`ToolResult`** is the persisted outcome, carrying `status`, `outputHash` and `redaction`.
- **`ToolExecutorPort`** has one method, `invoke(invocation)`. It exposes no filesystem or shell handle.
- **`ToolRegistrySnapshot`** is an immutable view of the registry. Its wire form is `ToolWireRecord`.
- **`MetaprojectPort`, `MetaprojectAdapterDeps` and `createMetaprojectAdapter`** are the port the adapter implements, its injectable dependencies, and the factory that builds it.

## Architecture

The module's shared types describe the contracts used by its registry, executor boundary, and metaproject adapter.

### Core files

| File | Purpose |
|------|---------|
| `types.ts` | Defines the main public interfaces and types for tool definitions, calls, results, execution state, provenance, and executor ports. |
| `registry.ts` | Provides the registry abstraction, including `ToolRegistrySnapshot`. |
| `metaproject-port.ts` | Defines the port for metaproject operations. |
| `metaproject-adapter.ts` | Implements the metaproject adapter using `MetaprojectAdapterDeps`. |
| `metaproject-operations.ts` | Defines concrete operations used by the adapter. |
| `fake-tool.ts` | Provides a lightweight fake tool for tests and harness flows. |

### Dependencies

The primary dependencies are:

- **`src/gdgraph`** — graph operations used in tool execution context.
- **`src/memory`** — memory-layer integration.
- **`src/contracts`** — contract-layer integration.

The module also has supporting dependencies on `src/mcp`, `src/flow`, and `src/wiki`.

## Main flows

### Registering and inspecting tools

`ToolRegistry.register` (`registry.ts`) stores a definition under its `toolId`, replacing any earlier one with that id. `ToolRegistry.snapshot` returns a `ToolRegistrySnapshot`. Its `registryHash` is a sha256 over the sorted `{toolId, version, definitionHash}` records, so it depends only on the registered tools, not on registration order or on `snapshotId`.

### Executing a call

`FakeToolExecutor.invoke` (`fake-tool.ts`) calls `validateToolCall(call, registry, schemaDir)` from `tool-port.ts` before anything else. The gate runs three stages: the envelope against `harness-tool-call.schema.json`; the registration check (`registry.get(call.toolName)`); and `call.input` against the definition's `inputSchema`. Any failure makes `invoke` throw, so no `ToolResult` is built for a rejected call. A valid call returns `status: "succeeded"` with an `outputHash` taken from `recordedOutputHash(call.input)`. The fake performs no I/O.

Large results are handled separately. `spillToolOutput` (`output-spill.ts`) returns the text unchanged when it is under 2 000 lines and 50 KiB, or when there is no session directory. Otherwise it writes the full text to a new file under `<sessionDir>/tool-output/` (directory mode 0700, file mode 0600) and returns a preview of 16 KiB, head and tail, with a marker that names the file. `resolveSpillReadable` is the one path outside the project root that `read_file` and `search_code` may open. If the write fails, the original text is returned.

### Exposing metaproject operations

`METAPROJECT_OPERATIONS` (`metaproject-operations.ts`) is a table of descriptors, each with a name, a risk, schemas and an `invoke(port, input)` function. `toToolDefinitions` projects them into registry definitions with `toolId` `metaproject:<name>`, read-only capabilities and a 10 s, 64 KiB budget. `toInteractiveTools(ops, port)` binds them to a port. `createMetaprojectAdapter(cwd, overrides)` (`metaproject-adapter.ts`) builds the `MetaprojectPort` from `DEFAULT_DEPS` merged with the overrides. Its `searchCode` runs ripgrep with a fixed argument list and the pattern after `--`. Graph staleness is cached for `STALENESS_TTL_MS` (3 s) and recomputed when the graph files change.

## Consumers

The module is consumed by:

- **`src/commands`** — 14 imports
- **`src/harness/run`** — 12 imports
- **`src/mcp`** — 8 imports
- **`src/harness/replay`** — 6 imports
- **`src/harness/mutation`** — 5 imports
- **`src/harness/policy`** — 4 imports

---

<!-- keryx:reference:begin v=1 hash=4f30910793a999b1bc639f49f526caa4ed11b0134f4bb9699e8595e0936ee2e0 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `MetaprojectAdapterDeps` (interface)
- `SEARCH_CODE_RG_MISSING`
- `createMetaprojectAdapter` (function)
- `ToolLimits` (interface)
- `ToolClassification` (interface)
- `ToolRisk`
- `ToolReplay` (interface)
- `ToolDefinition` (interface)
- `ToolProvenance` (interface)
- `ToolCall` (interface)
- `CausalIds` (interface)
- `ToolExecutionStateValue`
- `ToolExecutionState` (interface)
- `ToolResult` (interface)
- `ToolInvocation` (interface)
- `ToolExecutorPort` (interface)
- `ToolWireRecord` (interface)
- `ToolRegistrySnapshot` (interface)

### Key files

- `src/harness/tool/metaproject-adapter.ts` - imported by 25, imports 35
- `src/harness/tool/types.ts` - imported by 37, imports 0
- `src/harness/tool/metaproject-port.ts` - imported by 26, imports 3
- `src/harness/tool/metaproject-operations.ts` - imported by 16, imports 6
- `src/harness/tool/registry.ts` - imported by 20, imports 1
- `src/harness/tool/fake-tool.ts` - imported by 10, imports 3

### Depends on

- `src/wiki` - 10 import(s)
- `src/gdgraph` - 9 import(s)
- `src/lib` - 5 import(s)
- `src/memory` - 4 import(s)
- `src/flow` - 2 import(s)
- `src/health` - 2 import(s)

### Depended on by

- `src/commands` - 8 import(s)
- `src/harness/tool/builtin` - 5 import(s)
- `src/lib` - 5 import(s)
- `src/mcp` - 4 import(s)
- `src/harness/run` - 3 import(s)
- `src/wiki` - 3 import(s)

### Dependency basis

- Production imports only: 100 import(s) from test file(s) (e.g. `src/acp/roster.test.ts`) excluded from the two sections above in both directions.

### Graph signals

- Files: 23
- Cross-module imports: 42
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived and regenerated by `keryx wiki collect --force`. Only pages that exist are linked; add links only after verifying the target page.

- [Wiki Index](../index.md)
- [Module src/commands](src-commands.md)

## Changelog

- 0.1.3 - Reference refreshed from the code graph (1675e433).
- 0.1.2 - Reference refreshed from the code graph (4e80355f).
- 0.1.1 - Reference refreshed from the code graph (5886c474).
- 0.1.0 - Generated by `keryx wiki collect` at 2026-08-19T12:51:02.609Z. Prose sections are drafts for the gdwiki enrich workflow.
