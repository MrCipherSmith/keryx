# Assistant follow-ups

Fix the review findings that flow 541 deferred, now that PR #1542 is merged.

The work starts from 92 minors that were deferred in two review rounds, plus 18 follow-up questions left open in the round-1 ledger. A triage at main 765bf4236 sorted them as follows:

- **Still valid:** 72 items, to fix here.
  - 33 Desktop.
  - 38 keryx core.
  - 1 ledger follow-up: `project_session_send` is shown as a command approval.
- **Owner decisions:** 8 items. The owner decided all of them on 2026-12-16 (see AC2).
- **Not fixed here:** fixed already, duplicates, not defects, and answered questions.

Triage files: scratchpad triage-ui.json, triage-core.json and triage-fu.json, copied into this folder as triage/*.json.
