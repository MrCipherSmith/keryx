# Flow Journal

- 2026-12-08T06:41:03.874Z - flow created
- 2026-12-08T06:50:11.315Z - task-done: T1: Collect remaining context
- 2026-12-08T06:50:11.620Z - task-done: T2: Implement per plan
- 2026-12-08T06:50:11.969Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-08T06:50:12.284Z - task-done: T4: Self-review and prepare draft PR
- 2026-12-08T06:50:12.579Z - task-added: T5: Hub push core: contract, Web Push crypto, keys, subscriptions, routes, sender, endpoint policy, config, packaging (AC1-AC5, AC14), tests first
- 2026-12-08T06:50:12.872Z - task-added: T6: Hub triggers and presence: live shells, Hub-started sessions, recipients, suppression (AC6-AC8), tests first
- 2026-12-08T06:50:13.176Z - task-added: T7: Service worker push and notification-click handlers (AC9), tests first
- 2026-12-08T06:50:13.470Z - task-added: T8: Web notifications page, presence reporting, catalogs, data access statement (AC10-AC12), tests first
- 2026-12-08T06:50:13.766Z - task-added: T9: Browser journey at 320 and 375 px in both languages; push delivered to the real worker (AC13)
- 2026-12-08T06:50:14.066Z - task-added: T10: Protocol, specification status, implementation plan and deployment document for P5
- 2026-12-08T06:50:14.398Z - task-added: T11: Whole-project typecheck, lint, hub-web suite, bundle check, packaging test
- 2026-12-08T06:50:14.709Z - task-added: T12: Review round on the pull request, fix round, independent delta review
- 2026-12-08T06:50:15.322Z - frozen: 14 criteria; checksum recorded
- 2026-12-08T06:50:15.612Z - started
- 2026-12-08T06:50:26.425Z - task-attempt: T5: started (attempt 1) — 535-T5
- 2026-12-08T06:50:26.737Z - task-attempt: T7: started (attempt 1) — 535-T7
- 2026-12-08T06:50:27.091Z - task-attempt: T8: started (attempt 1) — 535-T8
- 2026-12-08T06:54:32.401Z - task-done: T7: Service worker push and notification-click handlers (AC9), tests first

## 2026-12-08 T7 accepted (DONE)

Service worker handlers on the template; 44 tests. Left for the web task: an open window is
navigated with `client.navigate`, which reloads the page and drops unsent input; consider a
message to the page instead. The embedded bundle is rebuilt after T8.

## 2026-12-08 T8 accepted (DONE_WITH_CONCERNS)

Concerns recorded, none dropped:
- Red run failed on missing modules; backed by 21 single-line mutations, all killed.
- The worker installed node_modules in the worktree (ignored by git).
- Nothing checked in a real browser: T9.
- hub-web typecheck showed two errors in T5's unfinished files: re-check after T5.
- Each presence report carries a fresh Idempotency-Key: T6 confirms the Hub stores nothing per key.
Worker's two questions answered from the plan (no operator in this run): a failed silent
re-registration keeps the browser subscription on a lost reply and removes it on a refusal;
Revoke and Disable have no confirmation step (a device can be enabled again). Both go into
"Decisions taken where the specification was silent" of the pull request.
- 2026-12-08T07:08:41.215Z - task-done: T8: Web notifications page, presence reporting, catalogs, data access statement (AC10-AC12), tests first

## 2026-12-08 T5 accepted (DONE_WITH_CONCERNS)

Concerns recorded:
- The packaging test failed in the shared checkout only because the embedded bundle was stale; after the bundle rebuild the push, packaging, migration and worker tests give 172 pass, 1 skip, 0 fail, and whole-project typecheck passes.
- The machine-request clause of AC2 is proven at the sender only; T6 proves it on the trigger path.
- The 10 s timeout is simulated by a rejected fetch, not waited for.
- The no-public-origin state is asserted on the push instance, not over HTTP.
- The per-person gate is a second copy of the one in personal-tokens-http.ts.
- Deploy tooling beyond the four named files was not checked for the new variables: T10.
Decisions of the worker beyond the plan (1-14 of its report) go into the pull request text.
- 2026-12-08T07:11:14.027Z - task-done: T5: Hub push core: contract, Web Push crypto, keys, subscriptions, routes, sender, endpoint policy, config, packaging (AC1-AC5, AC14), tests first
- 2026-12-08T07:11:14.670Z - task-attempt: T6: started (attempt 1) — 535-T6

## 2026-12-08 T10 accepted (DONE_WITH_CONCERNS)

Documents written from the code and the plan. Presence and triggers were documented from the plan before T6 landed and are marked as not verified: re-read them against the T6 code and the browser run before the pull request. Version lines of the package documents were bumped; a parallel phase may bump the same lines.
- 2026-12-08T07:16:21.414Z - task-done: T10: Protocol, specification status, implementation plan and deployment document for P5

## 2026-12-08 T6 accepted (DONE_WITH_CONCERNS)

Concerns and the answers taken (no operator in this run; each goes into the pull request under decisions):
- AC6 clause "a person of another project scope" cannot be exercised through the Hub: a per-person sign-in never carries a project list. The rule is implemented and proven on the notifier alone. AC6 is rewritten through the CLI to say so.
- waiting-input means "waiting for the person at the machine": a question, or an approval not shared with the Hub. The question-waiting text is reworded to cover both (fix task T13/T9).
- A Hub stop during a pending approval was read as terminal activity and silenced the shell for one window: fix task T13 makes an applied Hub stop count as a Hub answer.
- resolveRun (lost) has no test; the maintenance-timer path of expire is driven through a read with the injected clock.
- The machine peer is duplicated in the new test helper; stale comments in delivery.http.test.ts: T13.
- 2026-12-08T07:33:31.658Z - task-done: T6: Hub triggers and presence: live shells, Hub-started sessions, recipients, suppression (AC6-AC8), tests first
- 2026-12-08T07:33:32.014Z - ac-updated: AC6: "For a live shell each trigger of specification section 9.2 — starts waiting for an approval, starts waiting for a question, a turn finishes, the share is lost by heartbeat expiry while a turn is running — produces exactly one push per subscribed device of every person who may control the session, and none for a reviewer, a person removed from the roles file or a person of another project scope; an unchanged repeated update, a shell the terminal removes itself and an idle shell that expires produce none; the decrypted payload has exactly the keys `v`, `type`, `kind`, `projectId`, `id`, `lang` and contains neither the session title nor any message, preview, approval or machine text of the fixture (specification AC-22). [verify: exec `bun test src/hub/push/live-shell-triggers.http.test.ts`]" -> "For a live shell each trigger of specification section 9.2 — starts waiting for an approval, starts waiting for a question, a turn finishes, the share is lost by heartbeat expiry while a turn is running — produces exactly one push per subscribed device of every person who may control the session, and none for a reviewer or a person removed from the roles file; a person whose principal carries a project list without the project gets none, proven on the recipient rule alone because a per-person sign-in in this Hub never carries a project list; an unchanged repeated update, a shell the terminal removes itself and an idle shell that expires produce none; the decrypted payload has exactly the keys `v`, `type`, `kind`, `projectId`, `id`, `lang` and contains neither the session title nor any message, preview, approval or machine text of the fixture (specification AC-22). [verify: exec `bun test src/hub/push/live-shell-triggers.http.test.ts src/hub/push/notifier.test.ts`]" (A per-person sign-in cannot be narrowed to a project list in this Hub, so the project-scope clause has no end-to-end path; it is proven on the recipient rule)
- 2026-12-08T07:33:32.443Z - task-added: T13: Fix: an applied Hub stop counts as a Hub answer for local-activity inference; stale test comments
- 2026-12-08T07:36:34.832Z - task-done: T13: Fix: an applied Hub stop counts as a Hub answer for local-activity inference; stale test comments

## 2026-12-08 T13 accepted (DONE), T9 accepted (DONE_WITH_CONCERNS)

T9 browser run, Chrome headless, five cells (en-375, en-320, ru-375, ru-320, en-desktop): all 23 steps passed; a real subscription at the browser vendor push service succeeded in every cell; four message types and two malformed messages delivered to the real worker through the debugging protocol showed the expected notifications.
Concerns recorded:
- One CSS line fixed outside the push page (session workbench tabs clipped at 320 px in Russian): named in the pull request.
- Step 20 needs the push service of the browser vendor reachable; the fallback branch has never run.
- Three cells were not re-run after a lint-only script edit.
- Not proven in a browser: a real click on a system notification (synthetic click is untrusted and focus is refused), presence stopping while hidden (headless stays visible), presence from a Hub-started session view under a per-person sign-in.
- Defect seen and sent to a fix task (T14): after a successful navigate, a throwing focus is retried and the handler rejects without opening a window.
- Left open: presence is accepted for a shell the Hub does not hold, and the view keeps reporting for an ended shell.
- 2026-12-08T07:58:28.309Z - task-done: T9: Browser journey at 320 and 375 px in both languages; push delivered to the real worker (AC13)
- 2026-12-08T07:58:28.629Z - task-added: T14: Fix: notification click opens a window when the open one cannot be focused
- 2026-12-08T07:59:53.594Z - task-attempt: T14: started (attempt 1)
- 2026-12-08T08:00:40.761Z - task-done: T14: Fix: notification click opens a window when the open one cannot be focused

## 2026-12-08 T14 done

Two tests added first (red: 2 fail), then the handler: a navigated window that refuses focus, and a window without navigate that refuses focus, both end with the target opened in a new window; focus is attempted once. Bundle rebuilt.
- 2026-12-08T08:12:08.319Z - task-done: T11: Whole-project typecheck, lint, hub-web suite, bundle check, packaging test

## 2026-12-08 T11 verification

Whole-project typecheck and lint: clean. bun test src/hub scripts/package-team-hub.test.ts: 1576 pass, 0 fail. Guard tests: 177 pass. hub-web lint clean, 652 of 652 tests pass, bundle check verified. hub-web typecheck stops on src/review/board-badges.ts(62,5), a file this branch does not touch. bun test src/lib: 65 failures, all from fixture commits refused by the local git template hook (author email), none in files of this branch.
- 2026-12-08T09:50:12.650Z - task-done: T12: Review round on the pull request, fix round, independent delta review
