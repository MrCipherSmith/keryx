# Model capability profile P5: keryx model probe and operator profile fields

Status: formalized
Source: ADR-0001 (`docs/decisions/model-profiles/ADR-0001-model-capability-profile.md`), rollout row P5, dispatched by the coordinator session (origin: agent-proposal)

## Problem

The capability profile (P1, P2) resolves a model's window, effort levels, cache
mode, prices and quirks from curated rows, `/models` and the stored profile. A
model that keryx has no curated row for stays `unknown` in those fields, and
there is no way to fill them without a release:

- no command measures what a provider actually accepts on the wire (effort
  values, unknown body fields, whether the second identical request reads from
  the cache, whether the Responses API answers for a model);
- `keryx routing profile set` writes only tier, prices, context and priority,
  not the new profile fields (owner decision 4 says the operator writes them
  there);
- `/status` does not say that a probe could fill the unknown fields (owner
  decision 3: it only suggests, never runs one).

P6 (grok-4.x on the Responses API) is decided by this probe's measurement.

## Expected Outcome

- `keryx model probe <provider>/<model>` runs only when typed. It sends a small
  set of tool-free requests to an OpenAI-compatible provider and stores what it
  measured in `model-profiles.json` with source `measured` (a `/models` window
  as `reported`). It reports Chat Completions and Responses availability, cache
  reads on a repeated request on each, effort values accepted or refused, and
  whether an unknown body field is refused.
- `keryx model show <provider>/<model>` prints the resolved profile with the
  source of every field.
- `keryx routing profile set` takes the new fields, validated against the
  profile schema, stored with source `operator`.
- `/status` (TUI and readline shell) shows a `Model profile` row and, when a
  probe-measurable field is `unknown`, suggests the probe command. It makes no
  network call for this.

## Outcome criteria

- Источник: ADR-0001 rollout P5, dispatched by the coordinator session
- Эффект (формализация агента): an operator can measure a new OpenAI-compatible model's effort levels, cache behaviour and unknown-field handling with one explicit command, or set any profile field by hand, and keryx then resolves those values with their source instead of `unknown`.
- Как наблюдать (предложение агента): run `keryx model probe grok/<model>` and `keryx model show grok/<model>`; the fields the probe measured show `(measured)`; `/status` on a model with unknown fields shows the probe suggestion.

## Out of Scope

- Effort precedence, the compat engine's request building and moving
  `REASONING_EFFORT_LEVELS` (P3, coordinator session).
- Switching any model to the Responses adapter (P6).
- Probing native adapters (Anthropic Messages, Gemini, Codex subscription,
  native Ollama): the probe refuses them by name.
- Measuring the context window by filling it (too expensive); the probe stores
  a `/models` window only.
- The desktop settings panel.
