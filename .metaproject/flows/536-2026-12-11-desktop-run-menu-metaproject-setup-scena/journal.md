# Flow Journal

- 2026-12-11T21:03:58.259Z - flow created
- 2026-12-11T21:09:19.538Z - task-done: T1: Collect remaining context
- 2026-12-11T21:09:19.822Z - task-done: T2: Implement per plan
- 2026-12-11T21:09:20.093Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-11T21:09:20.363Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-11T21:09:20.641Z - task-added: T5: Red tests: setupRun steps/argv/script and a /bin/sh run with a fake keryx (pass, stop on failure, diagnostic continue, Init guard); ProjectMenu DOM; projectCommands entries
- 2026-12-11T21:09:20.911Z - task-added: T6: Implement: setup-scenarios.ts split with diagnostic flag; desktop setupRun.ts; runner argv path; menu Setup/Project/Check sections; desktop-check paths; docs section
- 2026-12-11T21:09:21.173Z - task-added: T7: Quick check: bunx tsc --noEmit in apps/desktop
- 2026-12-11T21:09:21.429Z - task-added: T8: CI green on the PR: Desktop Check and CI
- 2026-12-11T21:09:21.687Z - task-added: T9: review-orchestrator rounds on the PR until clean
- 2026-12-11T21:09:21.962Z - task-added: T10: Operator check in Keryx Desktop: Run -> Refresh to the end, Run -> Init refuses (AC12)
- 2026-12-11T21:09:39.567Z - origin-set: unknown -> human-request; quote: "найди сессию или фло где мы работали над кнопкой run в которую хотели занести команды cli для настройки metaproject"; source: claude-code desktop session local_da95c797, 2026-12-11 (operator asked to continue the Desktop Run menu work and chose the scope and a flow on 2026-12-11)

### Phase 1 decisions (2026-12-11)

- Operator choices in the session's question card:
  - scope: «Сценарии + частые команды (Recommended)»: Setup entries Init/Refresh/Repair running the required steps in one tab, plus Graph build, Sync, Doctor, Standard doctor, Status;
  - process: «Через flow».
- Routing: `keryx flow list` shows many in-progress flows, and none matches this request. Flow 468 is the shell TUI `/setup`; flow 523 is the Run button on agent-proposed shell blocks. A new flow was created, and no resume question was asked.
- Diagnostic steps continue on a non-zero exit, because `keryx standard doctor` exits 1 exactly when Repair is needed (context.md). Every other step stops the run, as the generated agent prompt does.
- Every criterion parsed to a kind (`keryx flow ac kinds 536`), so no kinds question was asked.
- Execution metrics: not collected for this run.
- Tests: no local suites, by operator rule (memory `ci-over-local-tests`). CI is the signal. `bunx tsc --noEmit` is the quick local check.
- 2026-12-11T21:12:22.643Z - frozen: 12 criteria; checksum recorded
- 2026-12-11T21:12:22.876Z - started
- 2026-12-11T21:12:42.618Z - task-attempt: T5: started (attempt 1) — 536-T5

### T5 result (DONE_WITH_CONCERNS)

- Files:
  - `apps/desktop/src/project/setupRun.test.ts` (new, 18 tests);
  - `apps/desktop/src/project/ProjectMenu.dom.test.tsx` (new, 9 tests);
  - `apps/desktop/src/project/projectCommands.test.ts`: the coverage test is replaced by 4 AC8 tests; the other 9 are kept.
- `keryx skills contracts validate results/T5.json --schema tests-creator-output --resolved resolved/T5.test.json` is valid, and every `must_read` entry is cited.
- Not run locally (operator rule). Red is shown only by the type-check: the modules and exports are missing.
- Worker choices:
  - `isTauri()` is driven through `window.__TAURI_INTERNALS__`, not a module mock of `../platform/backend`. A bun module mock lasts the whole run and would replace `invoke`/`listen` for every other test file.
  - `spawnSync` from `node:child_process` replaces `Bun.spawnSync`, because the desktop tsconfig has no Bun types.
  - The fake keryx sits in a folder whose name has a space and an apostrophe, and a decoy keryx on PATH exits 97, so the test catches a script that calls keryx by name.
- Concerns, journaled and carried into T6:
  - This worktree has no `node_modules`, so `cd apps/desktop && bunx tsc --noEmit` stops at "Cannot find type definition file for 'vite/client'". The worker type-checked through a scratch tsconfig that resolves packages from the main checkout's `node_modules`. T7 needs installed dependencies or the same workaround.
  - T6 must wire `runSetup` in `App.tsx`; it is already in the T6 dispatch.
