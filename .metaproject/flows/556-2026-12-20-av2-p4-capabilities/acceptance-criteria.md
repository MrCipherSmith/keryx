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

- AC1: Every operator tool the assistant chat is offered and every keryx verb `keryx_query` may run has a declared capability (`read`, `change-with-card` or `never`) consistent with its risk, the verbs left out are listed as `never`, every request class has one, and a test fails when one is missing. [verify: exec `bun test src/assistant/capabilities.test.ts src/acp/assistant-capabilities.test.ts`]
- AC2: With `KERYX_ASSISTANT_CAPABILITIES=1` the assistant's answer to a project session's request is decided by capability (a shell command or an edit goes to the operator's card, a read in the project is answered, the floor classes and the rights file still refuse) and `shellAnswerable` is not consulted; with the flag unset the decision is unchanged. [verify: exec `bun test src/assistant/request-answer.test.ts src/assistant/request-answer-capabilities.test.ts`]
- AC3: `keryx assistant capabilities [--json]` prints the inventory and its help names the command. [verify: exec `bun test src/commands/assistant.test.ts src/cli.test.ts`]
- AC4: The targeted suites (`src/acp src/assistant src/commands/assistant.test.ts`), `bun run scenarios:assistant`, `bunx tsc --noEmit -p .` and the native coverage check pass; a new ADR next to ADR-0003, the CHANGELOG (Unreleased) and the CLI reference are updated; package versions and the Live check block are untouched. [verify: judged]
