# Flow Journal

- 2026-12-19T18:45:15.561Z - flow created
- Dispatched run (started by a coordinating session): no execution-metrics question, no first-green question (standard review), completion = open a PR against main, never merge.
- T2 was implemented by the orchestrating session itself, not by a `task-implementer` worker as the skill and the brief ask. Inventory (haiku) and both test files (sonnet, in parallel) were delegated.

## Decisions beyond the ADR

1. `cache.rewriteReadRatio` added. `cachedPriceRatio` says 0.25 for OpenAI and Gemini, `turn-cost.ts` bills OpenAI 0.5 and Gemini at full price; one `readRatio` cannot reproduce both. `rewriteGateReadRatio()` reads it: an operator, measured, reported or session `readRatio` wins over the curated gate assumption. P2 may merge the two.
2. `reasoning.clamp` added. Gemini 3 raises `medium` to `high`, so `levels` alone cannot say what is sent.
3. Fallbacks are not curated values: `cachedPriceRatio`'s 0.5 and `turn-cost`'s multiplier 1 stay `unknown`. P2 consumers must keep applying them on `unknown`.
4. Resolved values use a `session` source for session overrides; curated and family-default rows both report `curated` and name the row in `pattern`.
5. An operator `context.window` / `price.*` goes in the existing profile column. Measured and reported figures of the same fields, and every other new field, live in a new stored `capabilities` map. An older keryx rejects a whole profile with an unknown column source, so this writer never puts `measured` in a column.
6. `setModelCapabilityField` is the writer for the new fields; inside `capabilities` a lower-ranked source never replaces a higher one. A refresh writes the columns as before; a measured figure still outranks them at read time. CLI flags stay in P5.
7. Gateway = `openrouter` only (the ADR's example). A vendor's ids outside the family (`gemma`, `gpt-oss`, `gpt-4*`) inherit nothing. Anthropic ids are rewritten `4.5` -> `4-5` for family matching. Family inheritance reads curated rows only, not stored values of the vendor's model.
8. Ollama's `api` is `chat-completions`: today it runs on the compat engine's `/v1` path.
9. A provider's custom (llm-providers.json) entry has no curated `api` row, so it stays `unknown`.
10. `effectiveReasoningEffort(profile, level)` added: `levels` and `clamp` resolve independently, so a consumer must not read `clamp` alone.
11. `quirks` merge key by key across layers.
12. Provider ids match case-sensitively (as `makeProvider` and the cost estimate do), except the rewrite-gate rows, whose mirrored code lowercases.

## Follow-ups for P2-P4

- P3: an OpenRouter model inherits the vendor adapter's wire kind (`budget`, `adaptive`, `field reasoning.effort`), which the Chat Completions engine cannot send as is.
- P4: replay rows are host-matched; the caller must pass the effective `baseUrl` (env override, custom provider), and a provider's explicit `reasoning` config must still win.
- A keryx older than this change drops `capabilities` when it rewrites `model-profiles.json`.
- P4: a gateway model inherits the vendor's `reasoning.wire` and `reasoning.replay`, which are bound to the vendor API (owner decision 2 keeps the inheritance); the consumer must check them against `api`.
- P2: `REASONING_EFFORT_LEVELS` lives in `src/commands/agent.ts`; the profile has its own `CAPABILITY_EFFORT_LEVELS`. Move the vocabulary to a `src/lib` leaf once the parallel P0 edit of that file has landed.
- P2: Anthropic adaptive `max_tokens` room is not expressible in the profile; the adapter keeps it.

## Review

Focused review of the diff by four reviewers (logic, architecture, regression, testing practices); findings fixed or listed above. Not a completed managed round: no verifier, premise or verdict step, and the degradation, highload, performance and security lenses did not run.
- 2026-12-19T18:56:59.378Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-19T19:16:00.427Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-19T19:16:14.224Z - ac-confirmed: AC1: model-capability-resolve.test.ts passes locally at bdc3ff488 (bun test src/harness/routing: 548 pass, 0 fail) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-19T19:16:14.582Z - ac-confirmed: AC2: model-capability-resolve.test.ts passes locally at bdc3ff488 (bun test src/harness/routing: 548 pass, 0 fail) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-19T19:16:14.900Z - ac-confirmed: AC3: model-capability-curated.test.ts and its 30 snapshots pass locally at bdc3ff488 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-19T19:16:15.228Z - ac-confirmed: AC4: model-capability-curated.test.ts and its 30 snapshots pass locally at bdc3ff488 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-19T19:16:15.550Z - ac-confirmed: AC5: model-capability-resolve.test.ts passes locally at bdc3ff488 (bun test src/harness/routing: 548 pass, 0 fail) (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-19T19:16:15.877Z - ac-confirmed: AC6: git diff --name-only origin/main...HEAD lists only 7 files under src/harness/routing (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-19T19:16:16.219Z - ac-confirmed: AC7: bun run check:static (eslint, tsc, tsc scripts) passes at bdc3ff488 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-20T09:14:23.944Z - owner-set: not set -> MrCipherSmith (owner named by the operator in chat 2026-12-20)
- 2026-12-20T10:14:06.943Z - completing: merged commit: d15ca33d3
- 2026-12-20T10:17:25.649Z - completion-attempt-recorded: attempt 1: passed
- 2026-12-20T10:17:25.654Z - done: completed with exceptions: review:ingested-round: no managed review package exists under `.metaproject/flows/544-2026-12-19-model-capability-profile-p1/reviews/`. A flow with no recorded review has not been reviewed cleanly; it has not been reviewed.; reason: Review ran outside managed review (focused multi-reviewer pass, findings fixed and recorded in the flow journal); no managed round was recorded; the operator accepted this exception on 2026-12-20.; operator: yes | review:terminal-dispositions: no ingested round to read findings from; reason: Review ran outside managed review (focused multi-reviewer pass, findings fixed and recorded in the flow journal); no managed round was recorded; the operator accepted this exception on 2026-12-20.; operator: yes | review:head-commit: no ingested round to compare against the PR head; reason: Review ran outside managed review (focused multi-reviewer pass, findings fixed and recorded in the flow journal); no managed round was recorded; the operator accepted this exception on 2026-12-20.; operator: yes | review:verifier-stats: no ingested round to read verification stats from; reason: Review ran outside managed review (focused multi-reviewer pass, findings fixed and recorded in the flow journal); no managed round was recorded; the operator accepted this exception on 2026-12-20.; operator: yes
