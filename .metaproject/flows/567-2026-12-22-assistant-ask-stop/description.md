# Assistant: project_session_ask and project_session_stop

Status: formalized
Source: assistant v2 program, owner decisions 2026-12-22 (relayed by the parent session)

## Problem

The assistant chat reaches a project session only through `project_session_send`. When that session is mid-turn the
text only waits in its queue, so the assistant cannot ask what the session is doing, and cannot stop a runaway turn.
Desktop already has a human-only Side path (`_keryx/side_question`) and a Stop / Send now control, but the assistant
has no tool for either.

## Expected Outcome

- `project_session_ask` { project, question } answers through the project session's Side path (also when it is idle),
  synchronously, with the session's status (busy, turn age, last tool, queue length/paused, pending cards). It never
  starts a turn and never enqueues anything.
- `project_session_stop` { project, sessionId?, thenSend? } stops the running turn like Stop (queue paused) or, with
  thenSend, like Send now; always behind the operator's confirmation card, so Telegram cards work too.
- `project_session_send` points the model at ask/stop when the session is busy.
- Keryx Desktop carries both through the existing `send_to_project` delivery path, to an already open project view only.

## Outcome criteria

- not measured — tool surface; verified by tests and a live check when the owner runs Desktop.

## Out of Scope

- Auto-routing inside `project_session_send` (owner decision: separate tools).
- Opening a closed project for an ask or a stop.
