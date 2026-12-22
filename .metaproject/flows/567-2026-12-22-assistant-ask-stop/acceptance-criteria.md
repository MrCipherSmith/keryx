# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: `project_session_ask` returns the Side answer marked untrusted plus the session status, never starts a turn or enqueues, and `_keryx/side_question` answers an idle held session [verify: exec `bun test src/acp/assistant-session-control.test.ts`]
- AC2: `project_session_stop` is refused without the operator's card confirmation in every mode and, once confirmed, stops the turn (Stop semantics, or Send now with thenSend) and reports the queue state [verify: exec `bun test src/acp/assistant-session-control.test.ts`]
- AC3: Keryx Desktop carries ask and stop to an already open project view and returns the view's result unchanged to keryx [verify: exec `cd apps/desktop && bun test src/assistant/sessionControl.test.ts src/assistant/sendToProject.test.ts && cargo test --locked --manifest-path src-tauri/Cargo.toml assistant_`]
- AC4: `project_session_send`'s description and its queued result point the model at project_session_ask / project_session_stop; CHANGELOG and assistant docs describe both tools [verify: judged]
