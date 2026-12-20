# Implementation Plan

Status: approved by dispatch (coordinator session brief, 2026-12-20)

## Approach

A pure probe module with an injected `fetch` measures; a thin command resolves
the provider (endpoint, key, egress rules) and writes the results through the
existing `setModelCapabilityField`. The probe uses raw HTTP, not the compat
engine: the engine sends no effort today (P3) and hides the status codes the
probe has to read.

## Steps

1. `src/harness/routing/model-probe.ts`: the request plan, the measurements
   and the decision which values are conclusive enough to store.
2. `src/commands/model.ts`: `keryx model probe` and `keryx model show`;
   registry, help, descriptors, docs.
3. `keryx routing profile set`: named flags for the new fields plus a generic
   `--capability <path>=<json>`, validated with `isValidCapabilityValue`.
4. `/status`: a `Model profile` row and the probe suggestion, built from the
   stored profile only.
5. Tests for each; native inventory; CHANGELOG; PR.

## Risks

- A measured `reasoning.levels` or `reasoning.wire` changes what P3 sends.
  Mitigation: levels and wire are stored only when the server refuses a bogus
  effort value (it validates the field), so an ignored field never reads as
  accepted.
- Writing `api` would switch adapters once P6 reads it; the probe reports API
  availability but never stores `api`.
