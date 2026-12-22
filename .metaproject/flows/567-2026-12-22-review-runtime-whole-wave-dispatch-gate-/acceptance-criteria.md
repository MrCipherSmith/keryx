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

- AC1: `review_dispatch` and `keryx review next --run` build every reviewer input from the driver and manifest, validate it against `reviewer-input.schema.json`, write it under `<package>/inputs/` (never `drivers/`), fill the driver model from the review tier resolver, run the whole wave concurrently up to `maxParallel`, save each reply to the driver's `result`, run `reviewNext` and return `{results:[{reviewer,status}], notRun, next}`; covered by tests in CI. [verify: exec `bun test src/review/dispatch-wave.test.ts`]
- AC2: Failure scenario: an empty or rate-limited reviewer gets exactly one backoff retry and then appears in `notRun`; a reviewer whose spawn fails is reported `failed` while its siblings still complete; covered by tests in CI. [verify: exec `bun test src/review/dispatch-wave.test.ts`]
- AC3: The review-orchestrator skill (SKILL.md "One batch"/Step 8 and SKILL.detail.md) tells the model on keryx shell to call `review_dispatch` once per wave, with no hand-written payloads or payload-helper subagents, and its "paused" line says paused is a state keryx writes, not a stop the model chooses. [verify: judged]
- AC4: While a managed review package is open, a toolless reply that the review gate refuses is not emitted as a final reply (`onAssistantText`/`assistant_final` do not fire for it) and the nudge is pushed; a `blocked` plan item does not disable follow-through while the package is open; covered by agent-loop tests in CI. [verify: exec `bun test src/commands/agent.test.ts`]
- AC5: Failure scenario: a Desktop permission request that gets no answer within its wall-clock cap is denied, and the tool call returns a denial instead of waiting; covered by tests in CI. [verify: exec `bun test src/acp`]
- AC6: Failure scenario: the reviewer deadline pause and the spawn backstop stop a child whose total paused time exceeds an absolute cap, whatever pauses it reported; covered by tests in CI. [verify: exec `bun test src/harness/tool/builtin`]
- AC7: The Desktop publish path records the publication in the linked `review.json` (`publications` gains one entry keyed by round and headSha; a repeated publish adds none), and `receiptPublished` agrees with `desk-run-store.ts` on a url-less receipt; covered by tests in CI. [verify: exec `bun test src/review/desk-publication.test.ts`]
- AC8: The PR carries a CHANGELOG `[Unreleased]` line for the behaviour changes, and the review guide and CLI reference describe `review_dispatch` and `keryx review next --run`. [verify: judged]
- AC9: CI is green on the draft PR's final head. [verify: judged]
