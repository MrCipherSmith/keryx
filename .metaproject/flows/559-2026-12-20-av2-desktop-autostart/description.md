# Desktop starts the assistant at launch (ADR-0005 decision 7)

Status: formalized
Source: owner decision 2026-12-20, ADR-0005 decision 7 (PR #1673)

## Problem

The assistant daemon runs only after someone presses Start in Settings -> Assistant or types `keryx assistant start`. With the assistant service, Telegram answers depend on that daemon, so a user who opens Keryx Desktop expects it to be up without a manual step.

## Expected Outcome

A Desktop setting "Start the assistant when Keryx Desktop opens", off by default and shown in Settings -> Assistant. When on, launching Desktop runs the bundled `keryx assistant start` once, through the existing assistant start path; keryx does nothing when the assistant already runs. The launch never blocks or fails Desktop's start-up; a failure goes to stderr.

## Outcome criteria

- not measured — a switch and a launch gate, verified by tests and not by a metric.

## Out of Scope

`keryx assistant start` itself, the `KERYX_ASSISTANT_SERVICE` flag, anything under `src/assistant/` or `src/acp/`, ADR-0005.
