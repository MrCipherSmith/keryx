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

- AC1: A shell audit record can name the subagent that ran it (id, label, mode, spawn call id) and the chat turn; replay keeps both, the list filters by chat / any subagent / one subagent's label or id, and the text names the subagent. [verify: exec `bun test src/assistant/shell-audit.test.ts`]
- AC2: A `general` subagent's child io reports its tool calls and results to `parentGate.observeTool` with its identity, and names itself on the approvals it asks through the parent's gate; a child without the parent's gate reports nothing. [verify: exec `bun test src/harness/tool/builtin/spawn-subagent-audit.test.ts`]
- AC3: In the assistant profile a subagent's `shell_exec` auto-approved by the chat's mode and one answered on a card (allowed, refused) each produce one record with the subagent, the turn id and the right approval and result; the chat's own records carry the turn id; a project session's subagent writes none. [verify: exec `bun test src/acp/assistant-shell-audit.test.ts`]
- AC4: `keryx assistant audit --from <chat|subagent|label>` filters and its help names the flag. [verify: exec `bun test src/commands/assistant.test.ts src/cli.test.ts`]
- AC5: The targeted suites (`src/acp src/assistant src/commands/assistant.test.ts src/harness/tool`), `bun run scenarios:assistant` and `bunx tsc --noEmit -p .` pass; ADR-0003, CHANGELOG and the CLI reference are updated. [verify: judged]
