# Flow Journal

- 2026-12-20T07:53:41.263Z - flow created
- 2026-12-20T07:55:25.794Z - frozen: 5 criteria; checksum recorded
- 2026-12-20T07:55:26.135Z - started

## Decisions

- Owner approved a separate PR for the OpenAI rows (relayed by the coordinating session, 2026-12-20); #1660 was already merged.
- Figures read 2026-12-20 from https://developers.openai.com/api/docs/pricing(.md) and each model's page under /api/docs/models/. Standard short-context prices.
- Picker order: gpt-6.2-sol first, so it is the `openai` default model (the models page calls it the everyday choice). Was gpt-5.6.
- Codex's 500k window for gpt-6.1-sol fits the schema as a curated capability row. The page states it for that model only.
- Cache ratios are recorded for `openai` only; `openai-codex` is a subscription.

## Follow-ups

- The price tier above 272,000 input tokens (input and cache x2, output x1.5, whole request) is not modelled: one price per model. Needs a schema change. Cost estimates are low above 272k.
- `GATEWAY_VENDOR_FAMILIES.openai.models` is `/^(o\d|gpt-5)/i`, so OpenRouter `openai/gpt-6.x` inherits no OpenAI reasoning facts.
- Not added: `gpt-5.6-sol` as its own id, `gpt-6-sol`, `gpt-6-astra`, `gpt-6.2-astra` (seen on the pricing page only; model pages not read).
- The single-turn default for `openai` is still `gpt-5.6-luna` ($0.20 input); `gpt-6-luna` is $0.10.
- No live API call was made with the new ids.
- 2026-12-20T08:25:40.831Z - implemented: draft PR: https://github.com/MrCipherSmith/keryx/pull/1661 (warning: PR is not a draft)
- 2026-12-20T08:25:47.175Z - ac-confirmed: AC1 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-20T08:25:47.489Z - ac-confirmed: AC2 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-20T08:25:47.808Z - ac-confirmed: AC3 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-20T08:25:48.129Z - ac-confirmed: AC4 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-20T08:25:48.448Z - ac-confirmed: AC5 (signed: 200531777+MrCipherSmith@users.noreply.github.com [derived])
- 2026-12-20T08:25:53.224Z - task-done: T1: Collect remaining context
- 2026-12-20T08:25:53.527Z - task-done: T2: Implement per plan
- 2026-12-20T08:25:53.854Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-20T08:25:54.224Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-20T09:14:25.035Z - owner-set: not set -> MrCipherSmith (owner named by the operator in chat 2026-12-20)
- 2026-12-20T10:29:08.068Z - completing
- 2026-12-20T10:31:30.274Z - completion-attempt-recorded: attempt 1: passed
- 2026-12-20T10:31:30.276Z - done: completed with exceptions: review:ingested-round: no managed review package exists under `.metaproject/flows/548-2026-12-20-openai-model-facts/reviews/`. A flow with no recorded review has not been reviewed cleanly; it has not been reviewed.; reason: Review ran outside managed review (focused multi-reviewer pass, findings fixed and recorded in the flow journal); no managed round was recorded; the operator accepted this exception on 2026-12-20.; operator: yes | review:terminal-dispositions: no ingested round to read findings from; reason: Review ran outside managed review (focused multi-reviewer pass, findings fixed and recorded in the flow journal); no managed round was recorded; the operator accepted this exception on 2026-12-20.; operator: yes | review:head-commit: no ingested round to compare against the PR head; reason: Review ran outside managed review (focused multi-reviewer pass, findings fixed and recorded in the flow journal); no managed round was recorded; the operator accepted this exception on 2026-12-20.; operator: yes | review:verifier-stats: no ingested round to read verification stats from; reason: Review ran outside managed review (focused multi-reviewer pass, findings fixed and recorded in the flow journal); no managed round was recorded; the operator accepted this exception on 2026-12-20.; operator: yes
