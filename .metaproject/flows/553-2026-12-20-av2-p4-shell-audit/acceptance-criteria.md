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

- AC1: The shell audit journal appends start and end lines owner-only, replays them tolerating a torn or foreign line, stores only a redacted, bounded command and output tail with the byte count, and lists records newest first with since/project filters. [verify: exec `bun test src/assistant/shell-audit.test.ts`]
- AC2: In the assistant profile a chat `shell_exec` auto-approved in trust mode and one approved on a Desktop card each produce one record with the right mode, approval (mode / card with the registry record id and where) and result; a project session (shell profile) writes none; a failing journal write never fails the command. [verify: exec `bun test src/acp/assistant-shell-audit.test.ts`]
- AC3: `keryx assistant audit [--since <iso|duration>] [--project <path>] [--json]` prints the records newest first and its help names the command. [verify: exec `bun test src/commands/assistant.test.ts src/cli.test.ts`]
- AC4: `bun test src/acp src/remote src/assistant src/commands`, `bun run scenarios:assistant` and `bunx tsc --noEmit -p .` pass; ADR-0003, CHANGELOG and the CLI reference are updated. [verify: judged]
