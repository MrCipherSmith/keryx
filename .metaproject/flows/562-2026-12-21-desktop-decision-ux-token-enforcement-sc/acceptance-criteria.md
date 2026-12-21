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

- AC1: (A) A toast can carry one action and its own lifetime; an undo toast lasts 10 s of time it is neither hovered nor focused (the timer pauses on hover/focus), at most one undo toast is shown (a new one replaces the old, whose decision stands), and moving an issue on the Issues board offers Undo that restores the previous status through the same move request — an Undo that cannot run is reported, never dropped silently. [verify: exec `cd apps/desktop && bun test src/components src/issues`]
- AC2: (B) `stateActions` marks exactly one enabled action as primary, chosen by the same rule as `nextStepHint`, or none when nothing is pending; FlowDetail renders only that one as a filled button. [verify: exec `cd apps/desktop && bun test src/flows`]
- AC3: (B) The Blocked badge on a flow card is a button; it opens a popover that shows the block reason and one Unblock action wired to the existing unblock command. [verify: exec `cd apps/desktop && bun test src/flows`]
- AC4: (C) A test fails when a Desktop CSS or TSX file outside the token allowlist contains a raw colour literal (hex, rgb/rgba, hsl/hsla, oklch), when a used `var(--x)` is not defined, or when the light and dark token sets define different keys; it passes on the branch after the stray literals are moved to tokens. · sensitive: mutation [verify: exec `cd apps/desktop && bun test src/styles`]
- AC5: (D) A reversible ask-user question shows an option pre-selected only when the recommendation journal's arm marks it preselected (arm A); in the other arms nothing is checked or highlighted on open, in the Desktop and in the TUI, so one Enter sends no answer; what the screen shows matches the journal's preselected flag; irreversible questions behave as before. [verify: exec `bun test src/tui/composer-choice.test.ts src/tui/ask-user-bridge.test.ts && cd apps/desktop && bun test src/session`]
- AC6: (E) The turn guard reports a new deterministic contradiction when the final message claims an action (created, wrote, ran, pushed, deleted, …) that no tool call in the turn performed; negated or future phrasing ("I did not…", "I will…") raises nothing; it stays advisory. · sensitive: mutation [verify: exec `bun test src/review/turn-guard`]
- AC7: (F) An `agent-task` schedule may name a gate command; the gate is part of the confirmed/signed schedule hash, so editing it after confirmation refuses the run; it runs with a timeout and an output cap; empty output records a "skipped, no work" outcome and starts no model turn; item lines are passed to the turn. [verify: exec `bun test src/trigger src/commands/trigger`]
- AC8: (F) Gate failures are classified: exit code, timeout and output-pattern failures fall back to a full run at most once per configured interval; network/credential failures (401/403/ECONN-like) are recorded as `unreachable` and start no full run. Failure scenario: a gate that times out twice in a row starts at most one full run. [verify: exec `bun test src/trigger`]
- AC9: (G) The Desktop shows one plain-words line of what waits for the user across flows, reviews and sessions; each clause navigates to its filtered view; a failed source is omitted, never shown as 0; FlowsBoard shows a "Needs you" list. [verify: exec `cd apps/desktop && bun test src/shell src/flows`]
- AC10: (H) Every agent-task turn is asked to end with a run report {did_work, summary, blocked, block_reason?, notify?}, parsed and stored in the trigger record including the sanitised, capped summary (a missing or malformed report is recorded as absent and never changes the outcome); a notification is produced once per distinct block, a block that clears (a later report not blocked) resets its key so the same block recurring notifies again; notifications are redacted, capped and rate-limited, queued for the keryx serve ticker when a delivery target is configured, never recorded as queued unless the enqueue succeeded, and recorded as undelivered when no delivery target exists. [verify: exec `bun test src/trigger src/scheduler src/commands/trigger`]
- AC11: (I) `.metaproject/rules/stacks/desktop-ui.mdc` states the Desktop UI rules (tokens only, one primary action per view, reduced motion respected) and points to `apps/desktop/src/design/canon.md`; each canon snippet has a DOM test that renders it from the real components. [verify: exec `cd apps/desktop && bun test src/design`]
- AC12: Every lane PR that changes user-visible behaviour carries its `CHANGELOG.md` `[Unreleased]` line and guide update, or says in its body why none is needed. [verify: judged]
- AC13: CI is green on the final head of the PR into `main`. [verify: judged]
