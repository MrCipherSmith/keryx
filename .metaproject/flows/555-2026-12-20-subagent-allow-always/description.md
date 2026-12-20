# Subagent allow-always runs the command like the chat's own

Status: formalized
Source: owner decision 2026-12-20 ("Исправить отдельным PR"), found in assistant v2 P4 slice 2 (flow 554, #1669)

## Problem

A `general` subagent asks its mutating calls through the parent's gate (`spawn_subagent`'s `childApprove`). The
wrapper lets the call run only when the parent's answer is exactly `true`. An "allow always" answer is the object
`{approved: true, fingerprint}` (ACP `allow_always`, and every approver that echoes the fingerprint), so the child
treats it as a refusal: the owner allowed the command and it did not run, and the shell audit journal records it as
`refused`.

## Expected Outcome

"Allow always" on a subagent's card behaves as it does on the chat's own card: the command runs, the answer reaches
the child's own `isApprovalFor` check (which accepts it only if it echoes this call's fingerprint), and whatever the
approver remembers for "always" is remembered as for the chat. The journal records it as allowed. An approval asked or
answered after the child was abandoned stays refused.

## Outcome criteria

- not measured — a correctness fix; the journal shows allowed subagent commands that ran.

## Out of Scope

- Offering "always" on calls that never get it (a linked project's `foreignRoot`, escalated calls): unchanged.
- The MCP session-trust grant (`trustMcpTool`) for a child's MCP calls: a child has no MCP grant store of its own.
