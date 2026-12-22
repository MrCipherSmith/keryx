# Implementation Plan

Status: ready for freeze. Full contracts: [specification](../../../docs/requirements/keryx-flow-operator-closure/specification.md); task breakdown mirrors its [implementation plan](../../../docs/requirements/keryx-flow-operator-closure/implementation-plan.md).

## Approach

Two independent parts sharing one PR:

1. **Local package storage.** `readPackageStorage(cwd)` reads `flow.package_storage` from `.metaproject/tasks.config.json`. `flow init` stamps `gates.folderCommitted: false` in local mode. `folderCommittedGate` gains a fixed decision order (flag absent → skipped; false → skipped; not git → skipped; in HEAD → pass; local + `git check-ignore` → skipped; ignored but not local → fail with setting/close hint; else current fail). `untracked` warnings are suppressed in local mode.
2. **Operator closure.** New terminal status `closed` with a `FlowClosure` record (kind, reason, identity, confirmation channel, fromStatus/fromPreviousStatus, head, PR state, gate and transition snapshot) and `closureHistory`. `close()`/`reopen()` set status directly under the flow lock, like `unblock`; `canTransition`/`assertTransition` also refuse `blocked` from `closed`. Confirmation reuses the exceptions path, factored into `confirmOperatorAction` (terminal, host question, `flow_close`/`flow_reopen` cards). Agent and unattended floors list both verbs and both cards.

Rejected alternatives (from the session analysis):
- Widen `--accept-gate` to `folder-committed`/`owner`: keeps `done` ambiguous and does not reach `blocked` flows.
- Treat `.gitignore` alone as local mode: a one-line edit would silently drop the gate.
- Commit the package to an unpushed local branch: passes only while HEAD stays on that branch.

## Steps

See tasks T5–T12 in `tasks.md`: tests first for each part (T5, T7), then implementation (T6, T8–T10), docs and agent rules (T11), verification (T12). Scaffold T1–T4 are superseded by these and closed as skipped.

## Risks

- T9 touches Desktop Rust (`apps/desktop/src-tauri/src/flows/{parse,actions}.rs`), which only CI can build: no local Rust toolchain.
- T10 refactors the shared exception-confirmation path; `src/commands/flow-completion-confirm.test.ts` and `flow-completion-question.test.ts` must stay green unchanged.
- Older keryx binaries read a `closed` package as active and allow `block`; CHANGELOG must say so.
- Local tests: only the named files; full suites run in CI.
