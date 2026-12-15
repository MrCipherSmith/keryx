# Module src/acp

Version: 1.0.0
Type: component
Status: accepted

## Summary

`src/acp` is keryx's Agent Client Protocol (ACP v1) adapter: it lets an editor drive keryx as an agent over newline-delimited JSON-RPC on stdio. It groups 42 file(s) and depends on `src/harness/tool/builtin`, `src/commands` and `src/mcp-servers`.

## Overview

`src/acp` lets an editor such as Zed run keryx as an ACP agent: one stdio connection per `keryx acp` process, carrying initialization, sessions, prompt turns, cancellation and permission questions. It owns the ACP v1 wire surface (protocol version, method names, advertised capabilities), the JSON-RPC envelopes and newline framing, and the bridge from those requests into keryx's sessions, turn loop, tool roster and approval gate. The four wire files (`protocol.ts`, `jsonrpc.ts`, `framing.ts`, `permission.ts`) import no harness module, and `server.ts` is where they meet keryx.

## How it works

The module is layered by how much each part knows about ACP. `jsonrpc.ts` holds the JSON-RPC error codes (`JSON_RPC_ERROR_CODES`) and `classifyJsonRpcMessage`, which sorts incoming messages. `framing.ts` provides `AcpLineFramer`, which turns stdio chunks into whole lines, plus `encodeAcpMessage` and `decodeAcpLine`.

`protocol.ts` holds `ACP_PROTOCOL_VERSION` (`1`), the method tables and wire types, and `KERYX_AGENT_CAPABILITIES` and `KERYX_AUTH_METHODS`, which state what keryx advertises in `initialize`. `negotiateProtocolVersion` returns `exact` for a version keryx serves, `offer` with keryx's own version when the client asks for a newer one, and `refuse` for an invalid or older one.

`permission.ts` maps ACP's `session/request_permission` outcomes onto keryx's approval response. `allow_once` maps to `true`. `allow_always` maps to a fingerprinted approval when the call has a fingerprint, and to `true` otherwise. Both reject options, a `cancelled` outcome and an `optionId` keryx never offered all map to `false`.

`server.ts` holds `runAcpServer`, which runs one connection. Its state lives in closures: the `AcpSessionRegistry` from `session.ts`, the `activeTurns` map, and the `SharedMcpSet` entries. `roster.ts` (`buildAcpSessionTools`) builds the tool list for a session turn. It offers the read-only tools bound to the project root, keryx's project tools, `shell_exec` and `apply_patch`, and `search_tool` and `use_tool` only when the client sent MCP servers. `web_fetch`, `web_search` and keryx's own MCP servers are deliberately not offered.

## Key concepts

- **ACP protocol version**: a `uint16` integer, not a semver string, checked by `negotiateProtocolVersion`. Non-breaking additions arrive as capabilities.
- **Capability advertisement**: `KERYX_AGENT_CAPABILITIES` and `KERYX_AUTH_METHODS`. Each `false` or omission is a promise to clients, so a client that calls an unadvertised method has a bug. keryx advertises `loadSession` and a `list` session capability, and refuses `session/close` and `session/delete`.
- **Session** (`AcpSessionState`, `AcpSessionRegistry`): a durable, project-rooted conversation. Because keryx does not offer close or delete, a session has no end in ACP. `session/load` replays one.
- **Turn** (`AcpActiveTurn`): one in-flight `session/prompt` per session. It holds an `AbortController`, a `cancelled` flag and the set of its open permission request ids. `refuseIfBusy` refuses a second prompt while a turn runs, with a `session-busy` condition, rather than queueing it.
- **Permission request**: `session/request_permission` carries a full `ToolCallUpdate`, so a `tool_call` announcement must go out before the ask. `clientAnswersPermissions` latches false after the client refuses the method, and every later gated call is then denied without asking again.
- **Session config options**: built by `configOptionsFor` and returned by `session/new` and `session/load`. The model choice is one of them.
- **Profile** (`AcpProfile`): `editor` or `shell`. The shell profile adds its own slash commands and session handling.
- **Slash command**: text beginning with `/` that keryx answers itself, without a model call. The command set is defined in `commands.ts`.
- **Shared client MCP set** (`SharedMcpSet`): an entry in `server.ts` that holds one `AcpSessionMcp` under a `key`, and the set of session ids using it. Sessions that send the same client server list share one set.
- **Stop reason** (`AcpStopReason`): `finishReasonToStopReason` maps keryx's `budget` finish to `max_tokens`, `tool-call-budget` to `max_turn_requests`, and `interrupted` to `cancelled`. Every other finish, including none, maps to `end_turn`.

## Main flows

1. **Handshake and session creation.** `negotiateProtocolVersion` (`protocol.ts:249`) compares the client's requested version with `ACP_PROTOCOL_VERSION` and returns `exact`, `offer` or `refuse`. `handleSessionNew` (`server.ts:2156`) creates the session and hands off to `ensureShellHooksAndFireStart` (`server.ts:1315`), `bindSessionMcp` (`server.ts:2014`) and `announceCommands` (`server.ts:1943`). The model options come from `configOptionsFor` (`server.ts:1811`), with the model-list wait capped by `DEFAULT_MODEL_LIST_TIMEOUT_MS` (8 s, `server.ts:425`).

2. **A prompt turn.** `handleSessionPrompt` (`server.ts:2963`) validates the `session/prompt` params, then starts the turn. `refuseIfBusy` (`server.ts:1372`) refuses it while the session already has an entry in `activeTurns`, or while a child-agent wake is in progress. The turn's finish reason is mapped to an ACP stop reason by `finishReasonToStopReason` (`server.ts:427`). A turn cancelled by `session/cancel` reports `cancelled`.

3. **A permission question.** `askPermissionFor` (`server.ts:1409`) returns a function that asks the client through `session/request_permission`. It asks nothing when the turn is already cancelled or the client has refused the method before. The client's answer is read by `approvalFromPermissionResponse` (`permission.ts:222`): `allow_once` becomes `true`, `allow_always` becomes a fingerprinted approval when the call has one, and any other answer is a denial.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Key files

- `src/acp/protocol.ts` - imported by 32, imports 1
- `src/acp/server.ts` - imported by 2, imports 19
- `src/acp/jsonrpc.ts` - imported by 15, imports 0
- `src/acp/permission.ts` - imported by 9, imports 2
- `src/acp/roster.ts` - imported by 3, imports 8
- `src/acp/framing.ts` - imported by 8, imports 1

### Depends on

- `src/harness/tool/builtin` - 7 import(s)
- `src/commands` - 6 import(s)
- `src/mcp-servers` - 6 import(s)
- `src/harness/provider` - 4 import(s)
- `src/harness/tool` - 2 import(s)
- `src/session` - 2 import(s)

### Depended on by

- `src/harness/external` - 10 import(s)
- `src/commands` - 3 import(s)

### Dependency basis

- Production imports only: 28 import(s) from test file(s) (e.g. `src/acp/cancel-list-load.process.test.ts`) excluded from the two sections above in both directions.

### Entry points

- `src/acp/index.ts`

### Graph signals

- Files: 42
- Cross-module imports: 28

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module src/harness/tool/builtin](src-harness-tool-builtin.md)
- [Module src/commands](src-commands.md)
- [Module src/mcp-servers](src-mcp-servers.md)
- [Module src/harness/provider](src-harness-provider.md)
- [Module src/harness/tool](src-harness-tool.md)
- [Module src/session](src-session.md)
- [Module src/harness/external](src-harness-external.md)

## Changelog

- 1.0.0 — Prose enriched from Key files by the gdwiki skill.
- 0.1.0 - Generated by `keryx wiki collect` at 2026-10-19T10:13:19.815Z. Prose sections are drafts for the gdwiki enrich workflow.
