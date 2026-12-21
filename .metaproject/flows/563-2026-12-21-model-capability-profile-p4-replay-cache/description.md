# Model capability profile P4: reasoning replay and cache routing

Status: draft (flow-init skill formalizes this)
Source: user description (origin: human-request)

## Problem

On the Chat Completions engine, whether a model gets its earlier reasoning back is decided by a base-URL host check (`resolveCompatReasoningPreset`) that knows MiniMax and DeepSeek only. Kimi K3, GLM-5.4, Cerebras and OpenRouter document that the client must send the reasoning back; keryx drops it, so the model thinks again and the cached prefix breaks. No compatible provider gets a cache key, although Kimi, OpenRouter, Cerebras and xAI document one. The native adapters still clamp effort with local constants, so an operator's `reasoning.levels` for a new Claude, Gemini or GPT model changes nothing.

## Expected Outcome

Reasoning replay, the cache key and the effort levels of every adapter come from the resolved model capability profile (ADR-0001, step P4). A model whose profile matches today's behaviour sends the same bytes as before.

## Outcome criteria

- Запрос (дословно): «Не выпускай, мне нужно что бы ты доделал все по плану!» (source: chat 2026-12-21)
- Эффект (формализация агента): возврат рассуждений, ключ кеша и уровни рассуждений берутся из профиля модели; новую модель можно настроить через `keryx routing profile set` без правки кода.
- Как наблюдать (предложение агента): тело запроса к Kimi K3, GLM-5.4, Cerebras и OpenRouter содержит прежние рассуждения и ключ сессии; `keryx routing profile set <provider>/<model> --capability reasoning.replay=none` убирает их.

## Out of Scope

- The Responses API for grok (P6, its own flow).
- Changing `clear_thinking`, `thinking.keep` or any other provider switch: keryx sends the reasoning back and leaves the provider's own default.
- OpenAI-compatible hosts the profile does not know: unchanged.
