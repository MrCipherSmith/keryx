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

- AC1: Handles are found in the operator's text (not in e-mail addresses or paths), resolved exact, by unique suffix, ambiguous or unknown, and the note covers a live session, no session, an unsendable client and sanitized names. [verify: exec `bun test src/assistant/mentions.test.ts`]
- AC2: The tools' rows take the book's handles and gain book-only projects; tools accept `@handle`; with the flag on a `newSession: true` send needs the operator's card and sends only the confirmed text, once; with the flag off there is no card. [verify: exec `bun test src/acp/assistant-address-book.test.ts src/acp/assistant-tools.test.ts`]
- AC3: Over the wire the note is injected right before the operator's line in the assistant profile with the flag on, never names a session, and is absent with the flag off, without a mention, or in the shell profile. [verify: exec `bun test src/acp/assistant-mentions.server.test.ts`]
- AC4: The `project-mention` assistant scenario passes: the card shows even in trust mode, a confirmed send carries the exact text, a declined one sends nothing. [verify: exec `bun test test/scenarios/assistant/project-mention.scenario.test.ts`]
- AC5: `bunx tsc --noEmit -p .` is clean, `bun run scenarios:assistant` passes, and ADR-0005, the scenario README and CHANGELOG `[Unreleased]` describe the slice. [verify: judged]
