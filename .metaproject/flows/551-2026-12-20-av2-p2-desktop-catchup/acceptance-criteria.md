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

- AC1: A permission answered in Desktop, Telegram, the Hub or through the assistant is recorded with its decision (allow / deny), and the Telegram card reads "Allowed in <place>" / "Denied in <place>". [verify: exec `bun test src/assistant/registry-closure.test.ts src/acp/project-request-registry.test.ts`]
- AC2: A Telegram press that wins the broker after its record was settled elsewhere ends with the record's words, never "Allowed" over a deny. [verify: exec `bun test src/assistant/telegram-callbacks.test.ts`]
- AC3: `raceProjectedApproval` records a Desktop answer it could not use as withdrawn, not answered. [verify: exec `bun test src/acp/telegram-approval.test.ts src/acp/project-request-registry.test.ts`]
- AC4: `_keryx/requests` answers the registry state of a session's named client requests (this process's records only), and Desktop drops the cards of settled ones after an attach or a load, in both views. [verify: exec `bun run scenarios:assistant`]
- AC5: `bun test src/acp src/remote src/assistant`, the Desktop tests of touched files and `bunx tsc --noEmit -p .` pass; ADR-0001 and CHANGELOG are updated. [verify: judged]
