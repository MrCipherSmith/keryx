# Implementation Plan

Status: final

## Approach

Two lanes in separate worktrees, then one integration.

**Lane A, compat engine** (T5): replay modes, cache key transport, quirks, token count, curated rows, `describe`'s tool-replay flag. Files: `src/harness/provider/compat/**`, `src/commands/providers.ts`, `src/harness/provider/make-provider.ts`, `src/harness/routing/model-capability*.ts`, the callers of `requiresToolReplay`.

**Lane B, native adapters** (T6): Anthropic, OpenAI/Codex and Gemini clamp from the profile. Files: `src/harness/provider/{anthropic,openai,openai-codex,gemini}/**` and the native branches of `make-provider.ts`.

Integration (T7): merge B into A's branch, run the suites, one live check, docs, PR.

## Decisions

- Two new replay modes beyond the ADR schema: `reasoning` (Cerebras echoes `message.reasoning`) and `reasoning-details` (OpenRouter echoes the `reasoning_details` array). An older keryx drops an unknown stored value and keeps the rest of the profile.
- The MiniMax preset stays `split` with `reasoning_split: true`: it was verified live on 2026-09-17, although the current pages describe `reasoning_content` instead.
- The 400 DeepSeek returns without the replayed reasoning becomes a quirk of the model (`requiresToolReplay`), so a mode shared with Kimi and GLM does not turn their restored tool rounds into text.
- OpenRouter's own row sets its replay mode, so it does not inherit the vendor's native one.
- grok on Chat Completions gets its cache key only if the P6 measurement shows a gain.

## Risks

- A reasoning block replayed to another model than the one that made it is refused by some gateways, so items carry the producing model.
- Byte identity: existing provider tests must pass unchanged.
