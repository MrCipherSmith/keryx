# Implementation Plan

## Approach

- `model-capability.ts`: field types and stored-value validation.
- `model-capability-curated.ts`: rows (provider glob, model glob, optional id regex, optional base-URL host), gateway vendor map.
- `model-capability-resolve.ts`: pure layered resolver plus a disk-reading loader.
- `model-profile.ts`: `measured` source, stored `capabilities` map, `setModelCapabilityField` on the existing locked writer. `context.window` and `price.*` stay in the existing columns (one window source).

State x event matrix: not applicable — pure resolver and a config store; no UI or event-held state.

## Verification

- Resolver unit tests: precedence, specificity, gateway split, unknown fallback, persistence.
- Curated tests against the mirrored code: exported functions where they exist, adapter request bodies through a fake fetch otherwise.
- Snapshot of the resolved profile per curated family.
- `bun run typecheck`; existing model-profile tests; PR CI.

## Risks

- Stored `capabilities` is dropped if an older keryx rewrites `model-profiles.json`.
- Two cache ratio tables disagree today, so the schema holds both (`readRatio`, `rewriteReadRatio`).
