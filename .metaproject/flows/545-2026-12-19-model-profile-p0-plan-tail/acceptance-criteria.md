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

- AC1: With an execution plan, no request's system instruction contains the plan snapshot, and the system instruction is byte-identical across rounds including a plan revision. [verify: exec `bun test src/commands/agent-plan-notes.test.ts`]
- AC2: Each round's request messages are an element-for-element prefix of the next round's across a plan revision; history holds the plan only as hidden harness plan notes without the control marker. [verify: exec `bun test src/commands/agent-plan-notes.test.ts`]
- AC3: The current plan is at the tail of the request when it changes, and is appended again after the message that carried it was removed. [verify: exec `bun test src/session/plan-notes.test.ts`]
- AC4: Anthropic and Gemini fold the note into the preceding user turn; OpenAI Responses and the compat engine send it after the tool results as a valid user message. [verify: exec `bun test src/harness/provider/request-note.test.ts`]
- AC5: The token estimate of the messages counts the plan note, including one not yet recorded. [verify: exec `bun test src/session/plan-notes.test.ts`]
- AC6: Without a plan the request messages equal the history, as before. [verify: exec `bun test src/session/plan-notes.test.ts`]
- AC7: The existing plan and agent tests pass with the new placement. [verify: exec `bun test src/commands/agent.test.ts src/commands/agent-plan-staleness.test.ts src/acp/plan-staleness.test.ts`]
- AC8: PR CI is green. [verify: judged]
- AC9: A plan note survives a copy of the history, a save and reload and a compaction, and is not shown by transcript replay or uploaded to the Team Hub. [verify: judged]
