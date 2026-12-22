# Context

## Requirements

- `docs/requirements/hub-session-sync/specification.md` §9.1, §11 (AC-19,
  AC-20, AC-26); `implementation-plan.md` P4 note, V9, V11; `brainstorm.md` D-1.
- Base branch: `docs/hub-session-sync` (umbrella). Phase sessions never merge.

## Code map

- Static serving: `src/hub/server.ts`, the single branch `if
  (!url.pathname.startsWith("/hub/v1/"))` — GET only, exact key lookup in
  `webAssets`, `Cache-Control: no-store`, CSP `default-src 'self' …`. Routes
  under `/hub/work/v1`, `/hub/v2`, `/mcp`, `/healthz` are matched earlier.
- Embedded assets: `scripts/build-hub-web.ts` → tracked
  `src/hub/web-assets.generated.ts` (`webInputDigest`, `webAssetDigests`,
  `webAssets`), facade `src/hub/web.ts`. The script accepts only html, js, css
  and svg and reads every file as UTF-8. Inputs digested: `apps/hub-web/src`,
  `apps/hub-web/public`, `index.html`, config files, the script itself.
- Tests of the embedded distribution: `src/hub/web.sso.test.ts` (iterates
  every asset and compares `text()` with `body`), `scripts/build-hub-web.test.ts`.
- Source package allowlist: `scripts/package-team-hub.ts` (`includeTree` of
  `apps/hub-web/public`), test `scripts/package-team-hub.test.ts`.
- Web app: `apps/hub-web/index.html`, entry `src/main.tsx`, chrome and
  preferences in `src/app/App.tsx` (`InterfacePreferences`, sidebar, mobile
  navigation toggle), global CSS `src/styles.css`.
- Live remote-session views: `src/features/remote/sessions.tsx` (list,
  detail), `session-workspace.tsx` + `.css` (transcript, composer, approval
  dock, stop dock), `chat-composer.tsx`, `session-transcript.tsx`, `work.tsx`
  (composer, queue, approvals), `runs.tsx`, `live-shells.tsx`.
- i18n: `src/i18n/*.en.ts`, `*.ru.ts`; `tests/localization.case.ts` checks the
  catalogs.
- Browser tooling already in the repo: `apps/hub-web/tests/browser-journeys.e2e.mjs`
  — Bun script, Playwright library from the local machine
  (`KERYX_PLAYWRIGHT_MODULE`), the two-process serve fixture
  `src/lib/hub-machine/trial.test-support.ts`, cells `en-375`, `ru-375`,
  `en-desktop`, `ru-desktop`, a `fit()` overflow probe. Not run in CI.
  STALE: written before the workspace redesign; at the base commit every
  journey of the `en-375` cell fails on selectors that no longer exist
  (machine panel heading, session `Details` button). Its fixture start,
  login and `fit()` probe still work and are the parts to reuse. The cached
  test browser is absent on this machine; an installed browser is selected
  with Playwright `channel: "chrome"`.
- Component tests: Vitest + jsdom, `apps/hub-web/tests/*.case.ts(x)`.

## Constraints

- Public repository: no secrets, no personal data, no external product names
  in docs, code or branch names.
- `src/hub/contracts.ts` and the Hub server: additive, static asset route
  only (P1 edits them in parallel). `src/session/sync/` is not touched.
- `src/hub` must not import the security module (allowlisted source archive).
- After any `apps/hub-web` change: `bun run build:hub-web`, commit the
  generated module.
- About 36 local failures under `src/rewind` are environmental.

## Sibling lanes

- P1 (flow 527): `src/hub/contracts.ts`, `src/hub/server*`, hub-web tokens page.
- P7 (flow 528, PR 1384): `apps/hub-web/src/features/context.tsx`, regenerates
  the embedded assets.

## Baseline

Browser baseline at b38420000 (2026-12-07, `en-375`, installed Chrome):
fixture started and the page loaded, but journeys 1–7 and 10 failed on stale
selectors, so the old script gives no before/after comparison. The new
browser test is written against the current views and carries its own
desktop cell.
