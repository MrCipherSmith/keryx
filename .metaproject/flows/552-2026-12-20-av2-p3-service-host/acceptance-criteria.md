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

- AC1: With KERYX_ASSISTANT_SERVICE=1 the daemon hosts `keryx acp --profile assistant` as a child and a Telegram message is answered with no Desktop [verify: exec `bun test test/scenarios/assistant/service.scenario.test.ts`]
- AC2: A child crash is restarted with backoff, the interrupted turn is dropped and the owner told, Telegram keeps taking messages meanwhile, and the same session continues [verify: exec `bun test test/scenarios/assistant/service.scenario.test.ts src/acp/assistant-service.test.ts`]
- AC3: The turn queue and session id live on disk; history and model survive a daemon restart [verify: exec `bun test src/acp/assistant-service.test.ts test/scenarios/assistant/service.scenario.test.ts`]
- AC4: Chat questions and approvals reach Telegram with no Desktop, and an unanswered one expires at the existing wait [verify: exec `bun test test/scenarios/assistant/service.scenario.test.ts src/acp/server-service-turn.test.ts`]
- AC5: With the flag off the daemon and chat behave as before, and a Desktop-spawned chat is refused while the service runs [verify: exec `bun test src/commands/assistant-service-host.test.ts src/acp/assistant-service-guard.process.test.ts src/assistant/service-state.test.ts`]
- AC6: The touched suites, the assistant scenarios and the type check are green [verify: exec `bunx tsc --noEmit -p .`]
- AC7: ADR-0002 records the provisional decisions and slice 2; CHANGELOG [Unreleased] describes the flag [verify: judged]
