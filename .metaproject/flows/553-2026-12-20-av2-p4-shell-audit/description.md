# Assistant v2 P4 slice 1: shell_exec audit journal (AV-4.3)

Status: formalized
Source: assistant v2 PRD P4 (AV-4.3), owner decision Q2 (2026-12-20)

## Problem

The assistant chat (`keryx acp --profile assistant`) keeps an unconfined `shell_exec` in trust and auto mode (owner
decision Q2). Nothing records afterwards which commands the chat ran, in which folder, under which mode, who let each
one run and how it ended, so the owner cannot review the chat's shell use or revisit Q2 with evidence.

## Expected Outcome

Every `shell_exec` the assistant chat runs is written to an append-only, owner-only audit journal under
`<config>/assistant/journal/`: the command (redacted, clipped), cwd and project, permission mode, how it was approved
(by the mode, or answered on a card, with the request registry record id and where it was answered), start and end
time and the result (exit code, killed / timed out, backgrounded task id, a bounded redacted output tail and the byte
count). `keryx assistant audit` lists them newest first, with `--since`, `--project` and `--json`.

## Outcome criteria

- not measured — an audit trail; its use is the owner's Q2 revisit after the P4 typed-tool inventory.

## Out of Scope

- Project sessions' `shell_exec` (only the assistant profile is audited).
- A subagent's `shell_exec` inside the chat (its results go to the child's io; see ADR-0003).
- Capability inventory and approval-by-capability (AV-4.1, AV-4.2), the injection scenario (AV-4.4).
- Journal rotation / compaction.
