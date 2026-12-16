# Implementation Plan

Status: done (tasks T5-T21)

## Approach

The deferred items were triaged at main 765bf4236 (triage/*.json). Each still-valid item went to one task, grouped by the files it touches. Tasks that share no files ran in parallel in this one worktree, and every task ended in a boundary commit of its own named files. Each code fix carries a regression test that fails before the fix. Each test-only item carries a test with a shown control. The owner's eight decisions of 2026-12-16 are AC2.

## Steps

1. Core, in parallel:
   - T5: rights and config writers;
   - T6: workspace and server wiring;
   - T7: callbacks and relay.
2. Desktop, in parallel with step 1:
   - T8: Rust chat host;
   - T9: rights editor;
   - T13: chat hook and New chat;
   - T14: settings UI;
   - T15: dev bridge.
3. Further tasks with free files, in parallel:
   - T10: assistant tools, approval kind and provenance;
   - T11: ACP wiring;
   - T12: registry, roadmap and gitignore;
   - T19: missing Desktop tests.
4. Once their files were free:
   - T16: contract mirrors (after T9, T10 and T13);
   - T17: Rust follow-ups (after T8);
   - T20: a test-order regression found in T8's full run.
5. T21, docs, as one task, so that parallel lanes did not edit the same docs.
6. T18: send_to_project delivery bound, last, because it touches keryx, the Desktop page and Rust.
7. Merge main, run all checks, review the fixes, then a PR.

## Risks

- Parallel lanes share one checkout. Boundary commits staged named files only, and some shared files carry two tasks' hunks (see journal).
- Behaviour that needs the operator's eye: the 30 s open bound gives keryx an 80 s wait, and a late note is posted for every late answer.
