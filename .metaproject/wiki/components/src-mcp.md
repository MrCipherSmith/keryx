---
Title: Module src/mcp
Version: 1.0.1
Type: component
Status: accepted
Summary: ""
---
```markdown
---
Title: Module src/mcp
Version: 1.0.1
Type: component
Status: accepted
Summary: "Model Context Protocol server layer exposing read-only Metaproject services (code graph, security, flow, memory, health, wiki, validation) as MCP tools and resources to AI editors. Thin protocol adapter delegating to service facades; supports stdio and opt-in HTTP/SSE transport."
---
# Module src/mcp

VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:9cbe5d0cbd59c817e21a866641803a8a96522d3542c1b221f31df60d6a148619

## Summary

`src/mcp` groups 13 file(s). Depends on `src/lib`, `src/gdgraph`, `src/standard`. Exposes 12 public symbol(s).

## Overview

`src/mcp` is the Model Context Protocol server layer for keryx. It exposes read-only Metaproject services — code graph queries, security checks, flow status, memory search, health gate, wiki queries, and standard validation — to AI editors and agents as MCP tools and resources over a stdio transport (with an opt-in HTTP/SSE path). The module is a thin protocol adapter: it owns serialization, visibility filtering, output redaction, and transport wiring, but delegates every domain operation to the respective service facades in other modules. It is depended on by `src/commands` and is the only place in the codebase where the optional `@modelcontextprotocol/sdk` is ever loaded.

## How it works

The module is organized in three concentric layers.

**Configuration and discovery** (`config.ts`, `discovery.ts`, `client-config.ts`). `config.ts` loads `mcp.config.json` from `.metaproject/core/mcp/` via `loadMcpConfig` and deep-merges it (`mergeMcpConfig`) over the `MCP_CONFIG_DEFAULTS` built-in defaults, always producing a well-formed `McpConfig` without ever throwing. `discovery.ts`'s `loadDiscovery`/`buildDiscovery` read `.metaproject/metaproject.json` and turn the `modules.mcp` manifest entry into an `McpDiscovery` snapshot (`mcpEnabled`, `exposeTools`, `exposeResources`, `isModuleExposed`); a missing or malformed manifest resolves to "everything disabled" rather than throwing. `client-config.ts` handles the install/uninstall lifecycle for `keryx integrate`: it writes a managed `keryx serve-mcp` server entry into editor client configs (`CURSOR_RUNTIME` → `.cursor/mcp.json`, `CLAUDE_RUNTIME` → `.mcp.json`, plus `OPENCODE_RUNTIME` and `VSCODE_RUNTIME`), identified by the `_keryxManaged` (`MCP_MANAGED_KEY`) sentinel that guarantees idempotency and prevents clobbering user-authored entries. It also flips `modules.mcp.enabled` in `metaproject.json` via `enableMcpModule` and scaffolds the required on-disk structure via `scaffoldMcpModule`.

**Pure dispatch core** (`tools.ts`, `metaproject-tools.ts`, `dispatch.ts`, `redact-seam.ts`). `tools.ts` defines the hand-written half of the tool registry: `buildToolRegistry()` returns a flat list of `ToolEntry` objects (`sac.*`, `slate.*`, `gdgraph.*`, `security.*`, `flow.status`, `memory.*`, …), each a thin adapter that deserializes JSON-RPC params, calls a single service facade method (e.g. `getAffected`, `createSecurityService`, `createGdWikiService`), and returns a typed result. `metaproject-tools.ts`'s `toMcpTools()` adds the other half: it projects the single-source `METAPROJECT_OPERATIONS` descriptors (owned by `src/harness/tool`) into the same `ToolEntry[]` shape, calling the bound `MetaprojectPort` method directly (via `invokeStructured`) rather than the agent's text-formatting `op.invoke`, so MCP callers get the structured result. No business logic lives in either registry file. `dispatch.ts` layers three concerns over the combined registry without any SDK dependency: it builds an `McpContext` (config + discovery + tools + transport + `harnessIdentity`) via `buildMcpContext`, applies a visibility filter in `visibleTools()`, and routes every tool result through `redact-seam.ts`'s `validateToolOutput`/`validateTextOutput` before it can leave the process. Resource listing and reading (`dispatchListResources`, `dispatchReadResource`) live in the same file and are guarded by the same `mcpEnabled`/`exposeResources` flags.

**Transport binding** (`server.ts`). `server.ts` is the sole file that ever imports `@modelcontextprotocol/sdk`, and only via a lazy `await import()` (`loadSdk`) so the module is never loaded on any command path except `keryx serve-mcp`; an absent SDK throws `McpSdkMissingError` with an install hint. `createMcpServer(ctx)` builds an SDK `Server` whose four request handlers (`ListToolsRequestSchema`, `CallToolRequestSchema`, `ListResourcesRequestSchema`, `ReadResourceRequestSchema`) each delegate directly to the corresponding `dispatch*` function. `serveMcp(options)` is the entry point for `keryx serve-mcp`: it validates an optional `--harness` identity against `isMemoryHarnessId` (throwing `McpUnknownHarnessError` on an unrecognized id), builds the context, and connects the resulting server to either the default stdio transport (`./transport/stdio`) or the opt-in HTTP/SSE transport (`./transport/http-sse`), which additionally requires `ctx.discovery.httpCapabilityEnabled`.

## Key concepts

**ToolEntry** — the central registry unit (`types.ts`). Each entry carries a `name` (e.g. `gdgraph.affected`), a `module` label used for manifest-level filtering, an `inputSchema` (a minimal JSON Schema fragment), an optional `outputSchema`, a `mutating` flag that marks whether the tool writes anything, and an `invoke(cwd, params, context?)` function that performs the actual work.

**McpContext** — the per-request runtime bundle assembled by `buildMcpContext`. It holds the resolved `McpConfig`, the `McpDiscovery` snapshot, the `cwd`, the `transport` kind, the bound `harnessIdentity` (or `null`), and the full tool registry (filtered for `readOnly` mode when set). Everything downstream in the dispatch core operates on this context rather than reading config files again.

**McpConfig** — the structured configuration surface: transport choice (`stdio` | `http`), HTTP host/port/enabled, tool include/exclude filter lists, resource roots, and a `redactToolOutput` boolean. That flag is read by tests but is advisory only — `redact-seam.ts` enforces its output floor unconditionally, so it cannot be used to disable redaction.

**Visibility filter** — `visibleTools()` in `dispatch.ts` first checks `ctx.discovery.mcpEnabled`/`exposeTools` (empty list if either is false), then filters by `ctx.discovery.isModuleExposed(tool.module)` (the manifest's per-module enablement plus an optional `expose.modules` allowlist) and `passesConfigFilter(name, config)` (the config-level tools include/exclude list). A tool that fails any layer is hidden from `tools/list` and is unreachable via `tools/call`.

**Redaction seam** — `dispatchCallTool` passes every tool result through `validateToolOutput` (JSON format) or, on a thrown error, `validateTextOutput`, both defined in `redact-seam.ts` and backed by `security/guard`'s `validateOutputForTransport` — the mandatory deterministic output floor. `redact-seam.ts` also exports `redactToolOutput`, a compatibility wrapper over `validateSerializedOutput` for callers already holding serialized content. This is the only path tool output takes out of the process; it cannot be bypassed for a visible tool.

**McpClientRuntime** — an abstraction for editor-specific install targets (`client-config.ts`). Each runtime knows its settings file path (or `null` for the `generic` clipboard-snippet case), how to merge the managed entry in, how to strip it back out, and how to validate the resulting config. The runtimes are `cursor`, `claude`, `opencode`, `vscode`, and `generic`; `all` expands to cursor + claude + opencode.

**`_keryxManaged` sentinel** (`MCP_MANAGED_KEY`) — a key written into every managed server entry to distinguish it from user-authored entries. It ensures that install is idempotent and that uninstall removes exactly the entry keryx wrote, leaving all other servers intact.

## Main flows

### Flow 1 — `keryx serve-mcp` startup

1. `src/commands` calls `serveMcp({ cwd, harness? })` in `server.ts`
2. `serveMcp` validates `options.harness` against `isMemoryHarnessId` if given, then calls `buildMcpContext(cwd, transport, options)` from `dispatch.ts`
3. `buildMcpContext` concurrently loads config via `loadMcpConfig` (`config.ts`) and the manifest discovery snapshot via `loadDiscovery` (`discovery.ts`), and builds the tool registry via `registryFor`
4. With the context built, `createMcpServer(ctx)` is called
   - Lazily imports the SDK via `loadSdk` (throws `McpSdkMissingError` with an install hint if absent)
   - Constructs an SDK `Server`
   - Registers four request handlers that close over `ctx`
5. `startStdioTransport(server)` from `./transport/stdio` connects the server to stdin/stdout and begins the JSON-RPC message loop (or `startHttpTransport` when `--http` is passed and the manifest capability is enabled)

### Flow 2 — a tool call (`tools/call`)

1. The SDK delivers a `CallToolRequest` to the registered handler in `server.ts`
2. Handler extracts `name` and `arguments`, calls `dispatchCallTool(ctx, name, args)` in `dispatch.ts`
3. `dispatchCallTool` runs `visibleTools(ctx)` to verify the tool is exposed
4. Calls `tool.invoke(ctx.cwd, args, { transport, harnessIdentity })` — for example, for `gdgraph.affected` this calls `getAffected(graph, file)` from `src/gdgraph/query`
5. The raw result is passed through `validateToolOutput` (redact-seam.ts)
6. Wrapped in `{ text, isError, redaction }` and returned to the SDK
7. Any error thrown by `invoke` is caught and returned as `isError: true` (via `validateTextOutput`) rather than propagating across the transport

### Flow 3 — `keryx integrate`

1. `src/commands` calls `installMcpClient(projectRoot, ids, options)` in `client-config.ts`
2. For each resolved runtime (e.g. `cursor`):
   - Reads existing settings file (or starts from empty object)
   - Calls `runtime.merge(settings, projectRoot)` to inject the managed server entry with the `_keryxManaged` sentinel
   - Validates the result and writes the file back (unless `dryRun`)
3. In parallel, `enableMcpModule` updates `metaproject.json` to set `modules.mcp.enabled=true`
4. `scaffoldMcpModule` creates the `core/mcp/` directory tree and default config/manifest files if missing
5. `probeMcpSdk` checks whether the optional SDK is importable and returns an actionable hint if not

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by `--force`. The prose sections above are the agent/human-owned part.

### Public API

| Symbol | Type | Description |
|--------|------|-------------|
| `HandleSlateOpenParams` | interface | Parameters for slate open handler |
| `handleSlateOpen` | function | Handles slate open events |
| `buildToolRegistry` | function | Constructs the tool registry |
| `McpContext` | interface | Per-request runtime bundle |
| `buildMcpContext` | function | Assembles McpContext from config and discovery |
| `visibleTools` | function | Applies three-layer visibility filter |
| `ToolListing` | interface | Tool list response structure |
| `dispatchListTools` | function | Handles tools/list requests |
| `ToolCallResult` | interface | Tool call response structure |
| `dispatchCallTool` | function | Handles tools/call requests |
| `dispatchListResources` | function | Handles resources/list requests |
| `dispatchReadResource` | function | Handles resources/read requests |

### Key files

| File | Imports | Exports to |
|------|---------|------------|
| `src/mcp/tools.ts` | 13 | 5 modules |
| `src/mcp/dispatch.ts` | 6 | 6 modules |
| `src/mcp/metaproject-tools.ts` | 4 | 5 modules |
| `src/mcp/client-config.ts` | 2 | 6 modules |
| `src/mcp/server.ts` | 3 | 3 modules |
| `src/mcp/mcp.test.ts` | 7 | 0 (test file) |

### Module dependencies

**Depends on:**

- `src/harness/tool` — 8 import(s)
- `src/lib` — 6 import(s)
- `src/sac` — 4 import(s)
- `src/gdgraph` — 3 import(s)
- `src/security` — 3 import(s)
- `src/standard` — 2 import(s)

**Depended on by:**

- `src/commands` — 3 import(s)
- `src/harness/tool` — 3 import(s)
- `src/sac` — 3 import(s)
- `src/tui` — 3 import(s)

### Graph signals

- Files: 19
- Cross-module imports: 36

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/lib](src-lib.md)
- [Module src/gdgraph](src-gdgraph.md)
- [Module src/standard](src-standard.md)
- [Module src/security](src-security.md)
- [Module src/mcp/transport](src-mcp-transport.md)
- [Module src/wiki](src-wiki.md)
- [Module src/commands](src-commands.md)

## Changelog

- **1.0.1** — Reference refreshed from the code graph (5886c474)
- **1.0.0** — Prose sections enriched by gdwiki enrich workflow (2026-07-10)
- **0.1.0** — Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z
```
