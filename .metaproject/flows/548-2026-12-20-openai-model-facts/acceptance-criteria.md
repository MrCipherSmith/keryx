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

- AC1: For `openai`, gpt-6.3-astra ($8/$40), gpt-6.2-sol and gpt-6.1-sol ($2/$10), gpt-6.1-terra ($1/$5), gpt-6-luna ($0.10/$0.50), gpt-5.6 ($5/$30), gpt-5.6-terra ($2/$12) and gpt-5.6-luna ($0.20/$1.20) resolve to a 1,050,000 window and those prices per million tokens. [verify: exec `bun test src/harness/routing`]
- AC2: The same ids resolve to cache read and rewrite ratios of 0.05 (6.3-astra, 6.2-sol, 6.1-sol, 6.1-terra) or 0.1 (6-luna and 5.6) and a cache write ratio of 1.25; `openai-codex` gpt-6.1-sol resolves to a 500,000 window, and a live figure still wins. [verify: exec `bun test src/harness/routing`]
- AC3: The OpenAI picker lists all eight ids with gpt-6.2-sol first, and automatic routing over that list assigns no denied model. [verify: exec `bun test src/harness/routing`]
- AC4: Each new or changed row names its OpenAI URL and the date 2026-12-20; no Anthropic, Gemini, grok, DeepSeek or Z.AI figure changes. [verify: judged]
- AC5: Lint and type checks pass. [verify: exec `bun run check:static`]
