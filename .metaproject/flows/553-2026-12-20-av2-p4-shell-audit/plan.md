# Implementation Plan

Status: planned

## Approach

Tap the ACP turn io (`createAcpAgentIo`) for `shell_exec` in the assistant profile only: `onToolCall` notes the call,
`onAutoApproved` / `requestApproval` say how it was approved, `onToolResult` closes it. The server's permission asker
reports the client request id of each card it raised, so the tap finds the request registry record (id, where, decision)
through `ClientRequestBridge.states`. `shell_exec` results carry a structured `shellRun` field (exit code, status, task
id) so nothing parses the output text. The journal is two lines per command (start, end) keyed by an audit id, written
with `appendOwnerOnlyLine`; a write failure is logged and never reaches the command.

## Steps

1. `src/assistant/shell-audit.ts`: record types, file store, redaction/tail, replay and list with filters.
2. `shellRun` on `InteractiveToolResult`, set by `shell_exec`.
3. `src/acp/assistant-shell-audit.ts`: the io tap; wire it in `server.ts` for the assistant profile.
4. `keryx assistant audit` (+ help, cli-registry, cli-reference, native coverage pin).
5. Tests (journal, tap, ACP-level, CLI), ADR-0003, CHANGELOG.

## Risks

- `server.ts` is shared with the P3 lanes: keep the edit to the io construction and the asker's request id report.
- Correlating approval and result by tool name + input (the same per-name FIFO `agent-io.ts` relies on).
