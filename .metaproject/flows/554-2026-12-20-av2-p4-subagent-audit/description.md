# Assistant v2 P4 slice 2: audit subagents' shell_exec

Status: formalized
Source: assistant v2 PRD P4 (AV-4.3), ADR-0003 "Next slices" item 1, owner decision 2026-12-20 ("Следующим срезом P4")

## Problem

Slice 1 (flow 553, #1668) writes every `shell_exec` the assistant chat runs to the shell audit journal, but a
`general` subagent the chat spawns runs `shell_exec` under the chat's own gate (same mode, same approver) and none of
its commands are recorded: the child's tool calls and results go to the child's own io, never the chat's. A command the
chat delegated is exactly as unconfined as one it ran itself, so the audit has a hole.

## Expected Outcome

Every `shell_exec` an assistant-chat subagent runs is written to the same journal with the same `start` / `end` lines,
and the record says which subagent ran it (its id, label, mode and folder) and links it to the chat turn that spawned it
(the turn id and the `spawn_subagent` call id the client was shown). Its approval is recorded like the chat's own: by
the chat's mode, or the card the chat's gate raised for it (refused cards kept as `refused`). The chat's own records
carry the turn id too. `keryx assistant audit` shows who ran each command and filters with `--from chat|subagent|<label
or id>`. Project sessions (shell profile) stay out of the audit.

## Outcome criteria

- not measured — an audit trail; its use is the owner's Q2 revisit after the P4 typed-tool inventory.

## Out of Scope

- Project sessions' `shell_exec`, and subagents of a project session.
- External-runtime children (`runtime.kind = "external"`): they run outside keryx's tools.
- A subagent's command refused before a card (policy deny) — the same limit as the chat's own (ADR-0003).
- Capability inventory, approval-by-capability (AV-4.1, AV-4.2), the injection scenario (AV-4.4).
