# Model capability profile P3: reasoning effort through the profile

ADR: `docs/decisions/model-profiles/ADR-0001-model-capability-profile.md`, Rollout row P3 and owner decision 1.

## Problem

`/reasoning high` on grok, DeepSeek, Z.AI, MiniMax, Moonshot, Groq, Cerebras or OpenRouter is a silent no-op: the OpenAI-compatible engine (`src/harness/provider/compat/openai-compat-provider.ts`) sends no effort at all, and `/reasoning` still reports success. The effort level is one global value (session `/reasoning` > `KERYX_REASONING_EFFORT` > `ShellConfig.reasoningEffort` > off) with no default per model, so switching models keeps a value that may not fit the new one.

## Expected outcome

- Effort precedence follows owner decision 1: session `/reasoning` > the model's own default (`reasoning.defaultEffort` in its resolved profile) > `KERYX_REASONING_EFFORT` > `ShellConfig.reasoningEffort` > off. It is resolved per round inside the agent loop, from the profile the loop already resolves (P2), so every host (shell, TUI, ACP, trigger, schedule, subagent) gets it.
- The compat engine sends the effort where the profile's `reasoning.wire` says (`field` kind, dotted path), at the level `effectiveReasoningEffort()` picks from `reasoning.levels` and `reasoning.clamp`.
- Curated effort rows for the compat providers whose official docs state the field and values on Chat Completions (checked 2026-12-20).
- `/reasoning` says what the current model actually gets: the level sent, the clamp, or that nothing is sent.
- `REASONING_EFFORT_LEVELS` moves out of `src/commands/agent.ts` into a `src/lib` leaf.

## Out of scope

- Native adapters (Anthropic, OpenAI Responses, Gemini) keep their own clamps; curated rows already mirror them, so requests are unchanged. Moving their clamp source to the profile is deferred (see plan).
- grok: xAI documents effort on the Responses API, not on HTTP Chat Completions; no wire until P6 moves grok to Responses.
- Reasoning replay and cache-key routing (P4); `keryx model probe` and new `routing profile set` flags (P5, parallel session).
- No curated `reasoning.defaultEffort`: declaring a provider's own default would add a field to requests that send none today.
