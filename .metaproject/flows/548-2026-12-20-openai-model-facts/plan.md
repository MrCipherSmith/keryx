# Implementation Plan

Status: ready

## Approach

Data change in two places the resolver already reads: `CURATED_SEED` (window, price, tier) and curated capability rows (cache ratios; the Codex window). No schema or resolver change.

## Steps

1. Seed rows: add gpt-6.3-astra, gpt-6.2-sol, gpt-6.1-sol, gpt-6.1-terra, gpt-6-luna; correct gpt-5.6, -terra, -luna.
2. Capability rows: cache read, rewrite read and write ratios for the `openai` ids; 500k window for `openai-codex` `gpt-6.1-sol`.
3. Picker list: newest first, gpt-6.2-sol as the first entry (the provider's default).
4. Tests that pin the figures and the denylist behaviour; CHANGELOG; native inventory if it goes stale.

## Risks

- The first picker entry is the default model for the OpenAI API provider, so the default changes.
- Cheaper input prices move automatic model priority.
- No live API call verifies the new ids.
