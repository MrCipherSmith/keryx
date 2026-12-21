# Implementation Plan

Status: planned

## Approach

`spawn_subagent` already gives a `general` child the parent's gate (`InteractiveToolContext.parentGate`). The gate gets
one more optional member, `observeTool`: the child's io reports every tool call and result to it, with who the child is
(worker id, label, mode, folder, and the host's `spawn_subagent` call id). The child also names itself on the approvals it
asks through the parent's gate (`ApprovalMeta.subagentId`, and the same on `onAutoApproved`'s meta). In the ACP server
(assistant profile only) the turn's `spawn_subagent` is wrapped to hand the turn's audit tap in as `observeTool`, the
same way `withHostToolCallId` hands in the call id. The tap keeps the subagents' calls apart from the chat's own, pairs
each approval with the child that asked (by id and argument string, oldest first) and writes the same two lines with a
`subagent` field. Every record gets the chat turn's id (`hubTurnId`).

## Steps

1. Journal: `turnId` and `subagent` on `ShellAuditStart`; replay keeps them; list filter `from`; text names the subagent.
2. `parentGate.observeTool` + `subagentId` on the child's approval meta (spawn-subagent-tool.ts, interactive-tools.ts,
   agent.ts types).
3. Tap: subagent calls; server.ts wrap of `spawn_subagent` for the assistant profile; turn id.
4. `keryx assistant audit --from` (+ help, cli-registry, cli-reference).
5. Tests (journal, child observer, ACP-level with a real `general` subagent), ADR-0003, CHANGELOG.

## Risks

- `spawn-subagent-tool.ts` is a security-critical file: the change only adds an observer call and an id on the meta; the
  child's gate, tools and refusals are untouched.
- Two children running the identical command at once: approvals are paired by the child's id, so they cannot swap.
- The P3 files (`assistant-service.ts`, `service-state.ts`, `assistant-host.ts`) are not touched.
