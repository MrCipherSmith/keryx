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

- AC1: A resume refused because another session holds the checkout frees the slot and says the cause, and the same session resumes after the other one closes. [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.resume-refusal.network.test.ts`]
- AC2: With more than 100 items ever queued, a queued message runs, a queued configuration change is admitted and a suspended item is reauthorized. [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.queue-lookup.network.test.ts`]
- AC3: After a lost refusal, or a delivered command the machine never got, the session accepts a change again once the machine is back, the operation reads as not applied, and the command never runs. [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.lost-answer.network.test.ts`]
- AC4: After an applied command whose answers were lost, the session accepts a change again, the operation reads as applied, and the effect happened once. [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.lost-answer.network.test.ts`]
- AC5: A command whose effect cannot be known keeps the slot until one documented recovery step, which frees the session, reports the effect as not known and leaves the machine online. [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.lost-answer.network.test.ts`]
- AC6: A run left `unknown` by a start or workspace command that the machine then refuses ends as rejected, and the session can close. [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.lost-answer.network.test.ts`]
- AC7: `release-expired-idle` refuses, with no effect, while the Hub holds an operation or an open run of the session; the machine stays online. [verify: exec `GIT_TEMPLATE_DIR=$(mktemp -d) bun test ./src/lib/hub-machine/bridge.expired-idle-refusal.network.test.ts`]
- AC8: The recovery runbook and the guides describe the changed steps. [verify: judged]
- AC9: The review has no open blocker or major finding. [verify: judged]
