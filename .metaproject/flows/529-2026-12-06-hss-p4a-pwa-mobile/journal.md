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
- Decision (dispatched run, no operator to ask): the 44 px minimum is a global `.hub-button` rule, not one of the session views only. Corrected on 2026-12-07 after the review: as first written the rule sat in the `components` layer under `max-width: 767px`, so it did not apply to every `.hub-button` below 768 px. Unlayered feature rules that set a smaller size won over it (the section header actions of the project Overview stayed 24 px tall; two composer controls stayed 40 px wide between 481 and 767 px), and a touch device wider than 767 px got nothing. What is true now is in the review entry of 2026-12-07 below.
- Decision: the test creates its session through the Hub API; the create-session form is not exercised at 375 px. Listed as not verified.
- Denied approval: the Hub records decision `deny` with status `applied`; "no effect" is asserted by comparing the checkout files before and after.
- Follow-ups outside this flow: sign-in screen buttons without a gap; the existing `auth.recovery` text names an external vendor.
- 2026-12-07T00:12:57.110Z - task-done: T7: Mobile layouts of the live remote-session views and the 375 px browser test with installability and cache checks (AC4 AC5)
- 2026-12-07T00:13:49.876Z - task-done: T8: Mutation check of the service worker criteria (AC2 AC3)

## 2026-12-07 — review round 1: findings and fixes

What the review found (17 reviewer reports, raw texts under `.metaproject/reviews/2026-12-07-review-flow-origin-docs-hub-session-sync/raw/`):

- Behind an access proxy the browser fetched the manifest without credentials and would get the sign-in page of the proxy.
- The worker decided what to store by content type, with a second copy of the type table; a wrong body of the right type would be stored. A shell path under a private prefix was only not answered, not refused. The offline navigation error replaced the error of the network.
- The registration ran during the first load; its test waited a fixed 10 ms.
- Several tests could not fail or did not observe what they named: the worker tests evaluated a script the test assembled, not the served one; `cache: "no-store"` and skipWaiting were not observed; one assertion compared two strings the test built; the "project screen" case rendered no project.
- The statement panel stayed open when focus left it; Escape worked only with the focus inside; the wording did not use the words of the interface and left out the queue, operation and command records, machine credentials and agent credentials.
- Browser script: a failed acquisition or release leaked the fixture, the browser or the profile; a fixed, shared output directory; only English and 375 px.
- Touch targets: see the corrected sentence in the T7 entry above. The Documents reader toolbar slid under the taller back bar; the header left about 26 px for the project name at 320 px.

What changed:

- Manifest link carries `crossorigin="use-credentials"`.
- Worker: the shell is a list of [path, SHA-256 of the served bytes]; install hashes each body and refuses the whole install on any mismatch, in addition to ok / not redirected / basic; it refuses a shell that names a private prefix before any request; the navigation fallback rethrows the network error. The build emits the pairs, derives the cache name from them, and fails for an asset under a private prefix. The type table is gone.
- Registration after the window `load` event, at once when the page has already loaded.
- Statement: closes when focus leaves it and on Escape from anywhere, with focus back on its control; eight sentences in both languages, each checked against the code; a tripwire test, `src/hub/data-access-statement.test.ts`, pins the roles, the fixed identity of the shared tokens and the person-only session reads.
- Touch targets: one condition, `@media (max-width: 767px), (pointer: coarse)`. Under it every `.hub-button`, `.nav-item` and `.mobile-menu` is at least 44 px by the global rule (`components` layer), and the unlayered feature rules that set a smaller size repeat the condition next to them: the section header actions of the project Overview, the session back control, the session tabs, the consent line of the composer, the composer command actions and the chat header menu. Not covered: controls that are none of these, for example the Projects crumb of the header and links inside text. A fine pointer above 767 px renders as before.
- The reader toolbar sticks 52 px from the top under that condition, below the back bar.
- Decided differently from the suggestion of the review: below 400 px the "Projects /" prefix of a selected project is not removed but reduced to its icon. At phone width that crumb is the only control that leads to the list of projects (the project selector is hidden below 768 px), so removing it would leave no way back.
- Browser script: cells `en-320` and `ru-375`, three measured checks in the phone cells, independent release of fixture, profile and browser, a fresh temporary output directory.

Consequence to know: a deployment that rewrites served HTML, scripts or styles in transit (injected scripts, minification by a proxy) fails the content check, so the worker is not installed there. The application works without it; it is not installable or available offline on such a deployment.

Measured in a real browser (Chrome channel, embedded build, fixture): project name in the header 68 px at 320 px and 123 px at 375 px in both languages (before the prefix gave way to the icon: 26 px at 320 px, 81 px en and 76 px ru at 375 px); section header actions 44 px tall in every phone cell; reader after scrolling: back bar bottom 52 px, first toolbar button top 58 px, no overlap.

Not verified: a real access proxy in front of the Hub; a real phone or a browser other than Chrome; a screen reader; a coarse pointer on a window wider than 767 px (the rule is read, not rendered); what a machine holds locally of the sessions it hosts (the statement speaks only of what its credential can read from the Hub).
- 2026-12-07T01:11:19.021Z - task-done: T9: Desktop regression: check:hub-web and desktop browser journeys against the baseline (AC7)

## 2026-12-07 — delta review of the fix commit, final verification

- Delta review of a7351cbf2 by one independent reviewer (not the full roster): both round-1 majors confirmed fixed; no blocker, no major; five minor findings. All five were closed in c9f826f50: the agent sentence of the statement claimed that only a signed-in person is answered, which the machine sentence contradicted (cut); the reader sentence now precedes the shell sentence; the panel closes when focus arrives outside it also after focus had gone to the page; the Projects crumb below 400 px is a 44 by 44 target and the browser test asserts it; the comments of the tripwire test say which facts it pins and which were only read.
- Verification at c9f826f50: 436 web application tests, 70 Hub asset tests (four files), lint, root typecheck and the asset freshness check pass. The real-browser test passes ten of ten steps in en-375, en-320, ru-375 and en-desktop (T9, desktop regression, rests on the en-desktop cell and the unit suite).
- Known and not ours: the web application typecheck fails on src/review/board-badges.ts at the base commit, so `bun run check:hub-web` stops there; its lint, tests and freshness steps pass when run separately.
- Review bookkeeping: 49 dispositions recorded in the local review package; the package is not committed (69 MB with local paths) and `keryx review complete` was not run: its last gate names scripts/smoke/serve-candidate.ts, a file this change does not touch.
- Not verified: a real phone, a browser other than Chrome, a real access proxy in front of the Hub, a coarse pointer on a wide screen, a screen reader, Russian at 320 px, red-on-parent per test.
