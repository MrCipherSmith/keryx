# Context

## Sources

- ADR-0001 model profiles (Decision 1–6, Rollout P3, owner decision 1): `docs/decisions/model-profiles/ADR-0001-model-capability-profile.md`.
- P1 journal (decisions 2, 3, 10; follow-ups for P3): `.metaproject/flows/544-2026-12-19-model-capability-profile-p1/journal.md`.
- P2 journal (profile resolved inside the agent loop): `.metaproject/flows/546-2026-12-19-model-capability-profile-p2-consumers-re/journal.md`.
- Provider facts re-checked 2026-12-20: `/Users/Goodea/goodea/keryx-handoffs/Model capability profile/provider-capability-sources-2026-12-19.md`, section "Effort on Chat Completions, re-checked 2026-12-20" (committed by this flow as `docs/decisions/model-profiles/provider-capability-sources-2026-12-19.md`).

## Code

- Effort vocabulary and resolution: `src/commands/agent.ts` — `REASONING_EFFORT_LEVELS` (~1418), `resolveReasoningEffort` / `describeReasoningEffortSource` (~1451–1510), `buildRequestOptions` (~1530) used at ~4270, ~5890, ~5990; `AgentDeps.reasoningEffort` doc (~686).
- Callers that set the effort: `src/commands/shell.ts` (`/reasoning` ~3398, `resolveReasoningEffort` ~4643, ~5246, `reasoningSessionOverride`), `src/tui/tui-shell.ts` (`/reasoning` ~9539), `src/tui/settings-state.ts` (~42), `src/acp/server.ts` (`reasoningFor` ~2662, `reasoningOverrides`), `src/commands/acp.ts` (~504).
- Profile: `src/harness/routing/model-capability.ts` (`CAPABILITY_EFFORT_LEVELS` mirrors the vocabulary; type import from `commands/agent`), `model-capability-curated.ts` (rows; `GATEWAY_VENDOR_FAMILIES`), `model-capability-resolve.ts` (`effectiveReasoningEffort`, `loadModelCapabilityProfile`), `session-capability.ts` (`resolveSessionCapability`, cached per owner).
- Compat engine payload: `src/harness/provider/compat/openai-compat-provider.ts` ~748–795 (`max_tokens`, `requestParams` merged after base fields). Built by `src/harness/provider/make-provider.ts` ~198–247 (knows provider name, type, resolved base URL, config dir).
- Native clamps (unchanged here): `anthropic-provider.ts` `buildThinkingParams`, `openai-provider.ts` `clampOpenAiReasoningEffort`, `gemini-provider.ts` `buildThinkingConfig`.

## Facts that shape the design

- The resolver already layers `reasoning.defaultEffort`: session > operator > measured > reported > curated > `globalEffort`. Not passing `globalEffort` yields only the model's own default.
- No curated row sets `reasoning.defaultEffort` today, so with no operator value the precedence change leaves every request as it is.
- A gateway (OpenRouter) model inherits `reasoning.*` from its vendor family; own rows are consulted before family rows, so an `openrouter/*` wire row wins over the vendor's wire while levels still come from the family (P1 follow-up: the vendor wire cannot be sent on Chat Completions as is).
