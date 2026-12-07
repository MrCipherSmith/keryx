# Flow Journal

- 2026-12-06T23:32:13.793Z - flow created
- 2026-12-06T23:35:42.087Z - task-added: T5: Static install assets: manifest, icons, service worker, build embedding, static route, registration, unit tests (AC1 AC2 AC3 AC8 AC9)
- 2026-12-06T23:35:42.398Z - task-added: T6: Data access statement in the workspace chrome, EN and RU, component tests (AC6)
- 2026-12-06T23:35:42.728Z - task-added: T7: Mobile layouts of the live remote-session views and the 375 px browser test with installability and cache checks (AC4 AC5)
- 2026-12-06T23:35:43.057Z - task-added: T8: Mutation check of the service worker criteria (AC2 AC3)
- 2026-12-06T23:35:43.363Z - task-added: T9: Desktop regression: check:hub-web and desktop browser journeys against the baseline (AC7)
- 2026-12-06T23:35:43.691Z - task-done: T2: Implement per plan
- 2026-12-06T23:35:44.024Z - task-done: T3: Add/adjust tests and make them pass
- 2026-12-06T23:36:07.493Z - task-done: T1: Collect remaining context
- 2026-12-06T23:36:07.837Z - frozen: 9 criteria; checksum recorded
- 2026-12-06T23:36:08.182Z - started
- 2026-12-06T23:37:30.170Z - task-attempt: T5: started (attempt 1) — 529-T5
- 2026-12-06T23:37:30.512Z - task-attempt: T6: started (attempt 1) — 529-T6

## 2026-12-07 — T6 accepted (DONE_WITH_CONCERNS)

- Data access statement: icon button in the workspace header opens a non-modal dialog; statements are an ordered key list in `apps/hub-web/src/app/data-access.tsx` with EN and RU catalogs.
- Facts behind the text: human read of `/hub/v2` needs a cookie session of a human principal (`src/hub/server.ts` human(), `src/hub/remote-v2/index.ts` humanRead) scoped by project (`remote-v2/guards.ts` scoped); shared operator/reviewer tokens map to one fixed identity each (`server.ts`); stored tables in `remote-v2/storage.ts`; the database is a plain file in the data directory (`store.ts`).
- Left out, not proven by the worker: what agent and machine credentials can read; encryption at rest; retention.
- Concern 1: `bun run --cwd apps/hub-web typecheck` fails on `src/review/board-badges.ts(62,5) TS2698`, a file this flow does not touch. To be confirmed against the base before the push.
- Concern 2: lint errors in `apps/hub-web/public/sw.js` (worker globals) belong to T5.
- Not verified by the worker: browser rendering at 375 px (T7 covers it), screen reader.
- 2026-12-06T23:41:54.219Z - task-done: T6: Data access statement in the workspace chrome, EN and RU, component tests (AC6)

## 2026-12-07 — T5 accepted (DONE_WITH_CONCERNS)

- New exact GET routes through the existing static branch, headers unchanged: `/manifest.webmanifest`, `/sw.js`, `/icon-192.png`, `/icon-512.png`, `/icon-maskable-512.png`, `/apple-touch-icon.png`. `src/hub/server.ts` changed in that one branch only (base64 decode). `src/hub/contracts.ts` untouched.
- Worker template `apps/hub-web/public/sw.js` with two quoted placeholders; `scripts/build-hub-web.ts` skips the copied template and emits `/sw.js` last. Shell = every other embedded path; cache name = `keryx-hub-shell-` + 16 hex of the sha256 over the sorted [path, digest] pairs.
- Policy as planned: writes only at install after every fetch passed the storable check; activate deletes other caches and claims; fetch answers only same-origin GET shell paths, navigation network-first with cache fallback on a network failure only. The install calls skipWaiting (worker decision, kept: the page takes navigations from the network, so an early takeover cannot serve a stale page).
- Registration: `apps/hub-web/src/register-service-worker.ts`, production build only, swallows a missing API, a rejection and a synchronous throw.
- Worker-reported mutation run: 9 of 9 killed after one added test (shell list naming a never-path).
- Concern carried: hub-web typecheck error in `src/review/board-badges.ts` (not touched here).
- Not verified by the worker: a real browser install; icons other than the maskable one were not looked at.
- 2026-12-06T23:44:52.863Z - task-done: T5: Static install assets: manifest, icons, service worker, build embedding, static route, registration, unit tests (AC1 AC2 AC3 AC8 AC9)
- 2026-12-06T23:45:36.949Z - task-attempt: T7: started (attempt 1) — 529-T7

## 2026-12-07 — T7 accepted (DONE_WITH_CONCERNS)

- Browser test `apps/hub-web/tests/mobile-pwa.e2e.mjs` (helpers in `browser-support.mjs`), cells en-375 and en-desktop; worker run: both exit 0, ten steps each, 126 assertions at 375 px, 29 cache entries equal to the shell list, smallest operated target 44x44.
- Real defect found by the browser run and fixed: the worker install never finished because 29 unread response bodies exhausted the per-origin connection pool; each body is now read through a clone before the rest is awaited. Regression case added to `src/hub/web-pwa.test.ts`.
- Layout: only undersized touch targets were found at 375 px; fixed with CSS in the narrow-width queries of `styles.css` and `session-workspace.css`. No markup change.
- Decision (dispatched run, no operator to ask): the 44 px minimum applies to every `.hub-button` below 768 px, not only on the session views. Kept: it is narrow-width only and the alternative needs a markup hook. Listed in the PR as an open point.
- Decision: the test creates its session through the Hub API; the create-session form is not exercised at 375 px. Listed as not verified.
- Denied approval: the Hub records decision `deny` with status `applied`; "no effect" is asserted by comparing the checkout files before and after.
- Follow-ups outside this flow: sign-in screen buttons without a gap; the existing `auth.recovery` text names an external vendor.
- 2026-12-07T00:12:57.110Z - task-done: T7: Mobile layouts of the live remote-session views and the 375 px browser test with installability and cache checks (AC4 AC5)
- 2026-12-07T00:13:49.876Z - task-done: T8: Mutation check of the service worker criteria (AC2 AC3)
