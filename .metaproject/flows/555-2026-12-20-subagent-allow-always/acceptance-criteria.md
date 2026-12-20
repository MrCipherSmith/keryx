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

- AC1: A general child under the parent's gate runs a call the parent answered with `{approved: true, fingerprint}` for that call, refuses one whose fingerprint is another call's, and still refuses an answer that arrives after the child was abandoned. [verify: exec `bun test src/harness/tool/builtin/spawn-subagent-linked.test.ts src/harness/tool/builtin/spawn-subagent-audit.test.ts`]
- AC2: In the assistant profile, `allow_always` on a subagent's shell_exec card runs the command and the shell audit journal records it as allowed on the card. [verify: exec `bun test src/acp/assistant-shell-audit.test.ts`]
- AC3: The targeted suites (`src/acp src/assistant src/harness/tool`), `bun run scenarios:assistant` and `bunx tsc --noEmit -p .` pass; CHANGELOG and ADR-0003 are updated. [verify: judged]
