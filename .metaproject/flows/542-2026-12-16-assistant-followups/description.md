# Assistant follow-ups

Fix the review findings that flow 541 deferred, now that PR #1542 is merged.

The work starts from 92 minors that were deferred in two review rounds, plus 18 follow-up questions left open in the round-1 ledger. A triage at main 765bf4236 sorted them as follows:

- **Still valid:** 72 items, to fix here.
  - 33 Desktop.
  - 38 keryx core.
  - 1 ledger follow-up: `project_session_send` is shown as a command approval.
- **Owner decisions:** 8 items: r1 F-003, F-024, F-034, F-052, F-082 and r2 F-014, F-044, F-048. The owner decided all of them on 2026-12-16 (see AC2). The approval kind of `project_session_send` (ledger follow-up `review-ui-ux-w1:fu1`) is a ledger defect, not an owner decision.
- **Not fixed here:** fixed already, duplicates, not defects, and answered questions.

## What the tests show

Most fixes carry a regression test that was run red at 765bf4236 and green at the head, but not all. The task results record these exceptions:

- r1 F-059 has no test of its own.
- r1 F-062 was red only as a missing export, not as a behavioural failure at the old code.
- r1 F-050 and F-058 were red only as a missing-export load error.
- r1 F-039 and F-040: the red was reasoned from the old source, not run.
- r2 F-007 is a refactor; its test passes before and after.
- r1 F-075: not verified that the old assertions pass under a broken reload.
- The Rust wiring in `assistant_acp_start` and `answer_keryx` is covered by compile, clippy and review, not by a test.

## Left open

- r2 F-008 case (b): when the owner view is showing the chat, the text still goes to the project session behind it; only case (a), a hidden owner view, is brought forward. Whether to switch the view to the session is a UX call nobody has decided. F-008 is therefore only half fixed.
- The review of this flow (2026-12-16) left open: the rights editor still reads the Desktop catalog once more when the app hands its list down (architecture-w3 F-001); `src/session/organize.ts` keeps a 2 s lock stale time; the chat-model save still blocks the event loop for a bounded wait; `cargo fmt --check` was not run (rustfmt is not installed here).

Triage files: scratchpad triage-ui.json, triage-core.json and triage-fu.json, copied into this folder as triage/*.json.
