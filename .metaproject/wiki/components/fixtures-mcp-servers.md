---
Title: Module fixtures/mcp-servers
Version: 1.0.0
Type: component
Status: accepted
Summary: "`fixtures/mcp-servers` groups 2 file(s). Exposes 4 public symbol(s)."
---
```markdown
---
Title: Module fixtures/mcp-servers
Version: 1.0.0
Type: component
Status: accepted
Summary: "`fixtures/mcp-servers` groups 2 file(s). Exposes 4 public symbol(s)."
---

# Module fixtures/mcp-servers

## Summary

`fixtures/mcp-servers` supplies stand-ins for MCP servers so tests can exercise real transports without live third-party services. It has two parts: a loopback streamable-HTTP server that records every request it receives, and a stdio echo server that runs as a child process. It exposes 4 public symbols and groups 2 files.

## Overview

This module holds the local MCP server stand-ins used by tests. `http-server.ts` runs an HTTP MCP endpoint on a loopback port and records each request for the test to inspect, and `echo-server.ts` is the stdio counterpart, a script that a client launches as a child process.

## How it works

`http-server.ts` is built on `Bun.serve` with `port: 0`, so the OS picks a free loopback port. `startMockHttpMcpServer` returns a `MockHttpMcpServer` whose `url` is `http://127.0.0.1:<port>/mcp`. Each request is recorded as a `RecordedRequest` (method, path, lowercased headers, parsed body), so a test can inspect what arrived.

The fetch handler records the request first, then applies the per-instance `MockOptions` in a fixed order: `delayMs`, `requireAuth` (401), `redirectTo` and `redirectSseTo` (307), `failWith`, and `notMcp` (an HTML page). Notifications get a 202 with no body. The JSON-RPC answer comes last. `tools/list` advertises `search` and `create_ticket` unless `MockOptions.tools` replaces them. `tools/call` treats `big` (a 40,000-character payload) and `boom` (an error result) as special tool names, and `sse` wraps every reply in a single `text/event-stream` event.

`echo-server.ts` is a Bun script that serves MCP over stdin and stdout. Its tools are `echo`, `write_note`, `big` (a payload large enough to exceed the truncation cap), `boom` (an MCP error result), and `hold`, which appears only when `ECHO_SERVER_HOLD_TOOL=1`. Other behaviour is switched on by `ECHO_SERVER_*` environment variables, listed under Key concepts.

### Public API

| Symbol | Description |
|--------|-------------|
| `startMockHttpMcpServer` | Starts a mock HTTP MCP server. |
| `MockOptions` | Configuration options for the mock server. |
| `MockHttpMcpServer` | Represents the running mock server instance. |
| `RecordedRequest` | Captured request data from the mock server. |

Callers pass `MockOptions` to select behaviour per instance: `failWith` and `notMcp` for HTTP errors and non-MCP pages, `requireAuth` for a 401 unless the Authorization header matches, `delayMs` to exercise a handshake timeout, `sse` for event-stream responses, and `redirectTo` or `redirectSseTo` for a 307 on every request or on the SSE GET only. The returned `MockHttpMcpServer` is used as a local endpoint, and tests read `requests()` to assert on what the client sent.

## Key concepts

- **MCP fixture** — A test resource that stands in for an MCP server, so the code under test runs its real transport against something controllable.

- **Mock HTTP MCP server** — the instance returned by `startMockHttpMcpServer`, a `Bun.serve` listener on 127.0.0.1. `stop()` calls `server.stop(true)`, which closes it without waiting for in-flight requests.

- **Mock options** — `MockOptions`, the per-instance switches: `tools`, `failWith`, `notMcp`, `delayMs`, `requireAuth`, `sse`, `redirectTo` and `redirectSseTo`.

- **Recorded request** — `RecordedRequest`, the captured method, path, lowercased headers and parsed body.

- **Stdio echo server** — `echo-server.ts`, a standalone script that a client starts as a child process by path, not by import. Its header comments document the `ECHO_SERVER_*` switches.

- **Fixture environment hooks** — the `ECHO_SERVER_*` variables: `ECHO_SERVER_PID_FILE` writes the pid and a hashed probe, `ECHO_SERVER_PROBE` supplies that probe, `ECHO_SERVER_REPORT_VAR` records whether a named variable is present, `ECHO_SERVER_LEAK_PROBE` makes `echo` include the probe, `ECHO_SERVER_IGNORE_EOF` keeps the process alive after stdin closes, `ECHO_SERVER_FAIL_ONCE_MARKER` uses a marker-file path, and `ECHO_SERVER_HOLD_TOOL` enables `hold`.

## Main flows

### Starting and stopping the HTTP mock

1. A test calls `startMockHttpMcpServer(options)`, which starts `Bun.serve` on port 0 and returns the `url`.
2. The client under test connects to that URL.
3. `stop()` calls `server.stop(true)`, which closes without waiting for in-flight requests.

### Serving one request

The fetch handler records the request, applies the `MockOptions` in the order given under How it works, and then answers `initialize`, `tools/list` or `tools/call`. `tools/call` returns the `big` payload or a `boom` error result for those tool names.

### Driving the stdio echo server

The client starts `echo-server.ts` as a child process and writes newline-delimited JSON-RPC requests to its stdin. Requests are handled one at a time, so a running `hold` call blocks everything behind it. The `hold` tool is defined only when `ECHO_SERVER_HOLD_TOOL=1`. Its `hold(args)` function (`echo-server.ts:123`) writes the `started` path, then waits for the `release` path to exist. Closing stdin ends the process unless `ECHO_SERVER_IGNORE_EOF=1` is set.

### Use from `src/mcp-servers` tests

Four test files in `src/mcp-servers` import `startMockHttpMcpServer` from `http-server.ts`. Tests in `src/mcp-servers`, `src/acp` and `src/commands` launch `echo-server.ts` by path, computed from the repository root, and do not import it.

---

## Reference

_Extracted by `keryx wiki collect`; regenerated by `--force`._

### Public API

- `RecordedRequest`
- `MockHttpMcpServer`
- `MockOptions`
- `startMockHttpMcpServer`

### Key files

| File | Importers | Imports |
|------|-----------|---------|
| `fixtures/mcp-servers/http-server.ts` | 4 | 0 |
| `fixtures/mcp-servers/echo-server.ts` | 0 | 0 |

### Depended on by

- `src/mcp-servers` (4 imports)

### Graph signals

- Files: 2
- Cross-module imports: 0

## Related Wiki

- [Wiki Index](../index.md)
- [Module src/mcp-servers](src-mcp-servers.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 — Generated by `keryx wiki collect` at 2026-09-16T16:24:12.891Z. Prose sections enriched by the gdwiki workflow.
```
