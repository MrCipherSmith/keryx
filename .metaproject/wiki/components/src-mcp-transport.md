---
Title: Module src/mcp/transport
Version: 1.0.2
Type: component
Status: accepted
VerifiedAt: 4e80355f1b9fa8576742d151d54397abbd527b38
VerifiedScope: sha256:6843520d73082e770d8e4300e68eb7d44bb69a8109424c810ed70af261f1a74c
Summary: `src/mcp/transport` groups 2 file(s). Exposes 3 public symbol(s).
---
```markdown
---
Title: Module src/mcp/transport
Version: 1.0.1
Type: component
Status: accepted
VerifiedAt: 5886c474beb774901805417efb1cc4d1a03935df
VerifiedScope: sha256:5cfa1814d066a8ed07ff0c4966a39ac39dd07436d88f1a78366539b019c29bca
Summary: `src/mcp/transport` groups 2 file(s). Exposes 3 public symbol(s).
---

# Module src/mcp/transport

## Overview

`src/mcp/transport` holds the two transport adapters the keryx MCP server can run on: stdio, the default, and an opt-in HTTP/SSE endpoint bound to loopback only. Each adapter connects the MCP SDK transport to the I/O channel the server was started with. The two stay separate, so neither affects the other's startup, and the HTTP path checks its bind address and each request instead of assuming they are local.

## How it works

`stdio.ts` and `http-sse.ts` each export one async start function. `loopback-host.ts` holds the bind-address check that the HTTP path uses. All three load the SDK transport class with a dynamic `import()` inside the function, so the module has no top-level SDK import. Both start functions take a local `ConnectableServer` type (`connect(transport)`) instead of the SDK's `Server` type.

- **`stdio.ts`**: `startStdioTransport(server)` imports `StdioServerTransport` from `@modelcontextprotocol/sdk/server/stdio.js`, creates it and calls `server.connect`. JSON-RPC then runs over stdin and stdout, and no socket is opened.
- **`loopback-host.ts`**: `resolveMcpLoopbackHost(host)` runs before anything listens. It rejects an empty, untrimmed or over-253-character host. A literal address must pass `isLoopbackAddress` from `../../lib/serve-config`. A hostname is resolved with `lookup` from `node:dns/promises`, under a 3-second timeout, and every answer must be loopback and unique. Failures throw `McpHttpConfigError` with a code such as `MCP_HTTP_LOOPBACK_REQUIRED`, `MCP_HTTP_RESOLUTION_FAILED` or `MCP_HTTP_AMBIGUOUS_HOST`. The function returns the numeric address, so the server binds the address that was checked.
- **`http-sse.ts`**: `startHttpTransport(server, { host, port })` checks the port (`MCP_HTTP_INVALID_PORT` otherwise) and calls `resolveMcpLoopbackHost` before it imports the SDK or opens a socket. It creates a `StreamableHTTPServerTransport` with `sessionIdGenerator: undefined`, which is stateless mode, and wraps it in a `node:http` server. Each request must pass `isTrustedMcpHttpRequest`. The Host header must match the verified address or `localhost` plus the listening port, `sec-fetch-site: cross-site` is refused, and any `Origin` must match the Host. A failed request gets a 403 and never reaches the transport. Beyond that origin check the endpoint has no authentication. The file header describes it as a developer-local bridge.

The file header says `http-sse.ts` is imported only from the `--http` branch of `server.ts`.

## Key concepts

- **Transport**: the MCP SDK abstraction that carries JSON-RPC between a `Server` and an I/O channel. This module supplies two implementations.
- **Stdio transport**: JSON-RPC over stdin and stdout. No socket, and the default path.
- **Streamable HTTP, stateless**: the SDK's `StreamableHTTPServerTransport` with `sessionIdGenerator: undefined`. Each request is handled alone, so the server keeps no session state.
- **Loopback verification**: two checks. `resolveMcpLoopbackHost` resolves a hostname and binds only the verified numeric address. `isTrustedMcpHttpRequest` runs on every request, because a loopback socket alone does not stop a browser page on another origin from reaching it.
- **`ConnectableServer`**: the structural type both start functions accept, so the files need no compile-time SDK type import.
- **`McpHttpConfigError`**: the error class for every rejected bind or port, carrying a `code`.

## Main flows

1. **Default stdio startup.** The MCP server calls `startStdioTransport(server)`. The transport reads requests from stdin and writes responses to stdout. No port is opened.
2. **Opt-in HTTP startup.** With `--http`, the server calls `startHttpTransport(server, { host, port })`. The port is checked, then the host is resolved by `resolveMcpLoopbackHost`. The SDK transport is created in stateless mode and connected, and the `node:http` server listens on the verified address. Listen completes through its callback. A bind error closes the transport and is rethrown.
3. **Rejected bind and rejected request.** A non-loopback host, whether a literal or a name that resolves elsewhere, throws `McpHttpConfigError` before the SDK is imported. A request whose Host, origin or `sec-fetch-site` fails the check gets a 403. The tests for this path are in `http-sse.loopback.test.ts`.
4. **Transport isolation.** `stdio.ts` has no imports. `http-sse.ts` imports only `loopback-host.ts` and Node modules. Removing `http-sse.ts` and `loopback-host.ts` leaves the stdio path unchanged.

---

<!-- keryx:reference:begin v=1 hash=ad69eb0a470d768e77e41fad2451ad453cec22eaa780cb4de8afbb2da5137f76 -->
## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `HttpTransportOptions` (interface)
- `isTrustedMcpHttpRequest` (function)
- `startHttpTransport` (function)
- `resolveMcpLoopbackHost` (function)
- `McpHttpConfigError` (class)

### Key files

- `src/mcp/transport/http-sse.ts` - imported by 2, imports 1
- `src/mcp/transport/loopback-host.ts` - imported by 1, imports 1
- `src/mcp/transport/http-sse.loopback.test.ts` - imported by 0, imports 1
- `src/mcp/transport/stdio.ts` - imported by 1, imports 0

### Depends on

- `src/lib` - 1 import(s)

### Depended on by

- `src/mcp` - 2 import(s)

### Graph signals

- Files: 4
- Cross-module imports: 1
<!-- keryx:reference:end -->

## Related Wiki

Graph-derived — regenerated by `keryx wiki collect --force`. Only pages that exist are linked; when enriching, add new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/mcp](src-mcp.md)

## Changelog

- 1.0.2 - Reference refreshed from the code graph (4e80355f).
- 1.0.1 - Reference refreshed from the code graph (5886c474).
- 1.0.0 — Prose enriched by gdwiki enrich workflow: Overview, How it works, Key concepts, Main flows filled from direct code reads of `src/mcp/transport/stdio.ts` and `src/mcp/transport/http-sse.ts`. Status set to accepted.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-07-10T08:14:04.890Z. Prose sections are drafts for the gdwiki enrich workflow.
```
