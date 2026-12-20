# Context

## Code

- `src/commands/agent.ts`: `runAgentTurnCore` builds `roundSystemInstruction` from the plan snapshot;
  `requestMessages()` is the single place a stored history becomes request messages (round loop and
  both wrap-up rounds).
- `src/session/execution-plan.ts`: `renderExecutionPlanSnapshot`, `EXECUTION_PLAN_STALE_NOTE`.
- `src/harness/provider/context-guard.ts`: `estimateRequestTokens`, `estimateWithUsageAnchor`
  (anchor validity is message object identity).
- Adapters: anthropic (`toAnthropicMessages`, `withCacheBreakpoints`), gemini (`toGeminiContents`),
  openai Responses (`toResponsesInput`, also codex), compat engine (also ollama).
- Existing tests asserting the old placement: `src/commands/agent.test.ts`,
  `src/commands/agent-plan-staleness.test.ts`, `src/acp/plan-staleness.test.ts`.
- Prior art: an uncommitted `messagesForProvider` / `estimateSystemWithPlan` slice in the shared
  checkout (read-only). It re-attaches the plan to the tail of every request and removes it again on
  the next one.

## Finding that changes the placement design

A note that is sent once and then removed is a change to an earlier message:

- Anthropic models with preserved thinking bind each thinking block to everything before it. The
  adapter replays thinking blocks, and adaptive-family models think by default, so a removed tail
  fails the prefix check (the docs list a 400 error for Fable 5.2 and a possible 400 for 5.5).
  Source: platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks
- OpenAI Responses scopes reasoning items to "since the previous user message"
  (developers.openai.com/api/docs/guides/reasoning-best-practices), so a new user message after
  every tool result discards the in-loop reasoning.
