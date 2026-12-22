# Plan

## Approach

Four independent slices, one worker each, disjoint files; docs and changelog last.

- T5 (item 1, whole-wave dispatch): a shared core `src/review/dispatch-wave.ts` that takes the package dir and an injected `spawnOne(input) -> reply text` function. It builds each reviewer's `reviewer-input` from the driver and manifest, validates it against `reviewer-input.schema.json`, writes `<package>/inputs/<reviewer>-w<wave>.json`, fills the model from the `review tier` resolver, runs the wave through `planWaves`/`executeWaves` (`src/harness/parallel/scheduler`) bounded by `maxParallel`, classifies each reply ok|empty|rate_limited|failed, retries empty/rate_limited once after backoff, saves replies to the driver's `result`, then calls `reviewNext` and returns `{results, notRun, next}`. Two front ends: a `review_dispatch` builtin agent tool (spawner = the session's subagent spawn path) and `keryx review next --run` (spawner = the CLI's headless child runner). Skill text: review-orchestrator SKILL.md "One batch"/Step 8 and SKILL.detail.md, plus the SKILL.md:80 "paused" wording.
- T6 (item 2, gate before final reply): in `runAgentTurnCore`, when a round has no tool calls and a managed review package is open, run `holdReviewGate` before `onAssistantText`/`assistant_final`; if it holds, the reply is not emitted as final and the nudge is pushed. `planHasBlocker` does not disable follow-through while the package is open.
- T7 (item 3, bounded waits): wall-clock cap on Desktop permission requests (deny on expiry); absolute cap on paused time in `reviewerDeadline` and the spawn backstop.
- T8 (item 4, publish record): Desktop publish calls `recordPublication` for the linked `review.json` (idempotent by round + headSha); align `receiptPublished` with `desk-run-store.ts` on url-less receipts.
- T9: CHANGELOG `[Unreleased]` lines and guide updates (`docs/docs/guides/review-with-a-record.md`, `docs/docs/cli-reference.md`).

Trade-off: the dispatch core uses `planWaves`/`executeWaves` directly rather than `runConcurrentSpawnBatch`, which is private to the agent loop and takes model tool-call records; the wave scheduler is the same one.

Verification is CI (project rule: no local suite runs).

State × event matrix: not applicable — no UI or store; the changes are agent-loop control flow, CLI/tool output and file records, each covered by its own criterion.
