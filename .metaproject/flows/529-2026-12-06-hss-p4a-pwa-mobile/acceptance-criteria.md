# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- Every criterion ends with [verify: exec `<command>`],
  [verify: invariant `<command>`], [verify: judged] or
  [verify: none — <reason>].
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.
- Completion requires every ACn to be confirmed via
  `keryx flow ac confirm <id> <ACn>`.

## Criteria

- AC1: The Hub serves, as exact static GET routes with the existing security headers, a web manifest (name, start URL, standalone display, 192 px and 512 px icons), the icons with their exact bytes and image content type, and a service worker script; the application page links the manifest; an unknown path is still refused with 404 and no non-GET method reaches a static asset. [verify: exec `bun test src/hub/web.sso.test.ts src/hub/web-pwa.test.ts`]
- AC2: The shipped service worker writes to a cache only at install and only the application shell paths it was built with: for a request under `/hub/`, `/api`, `/mcp` or `/healthz`, for a WebSocket upgrade request, for any non-GET request, for a cross-origin request and for any path outside the shell list it never answers and never writes a cache entry; a redirected, non-OK or wrong-type response is not stored at install. · sensitive: mutation [verify: exec `bun test src/hub/web-pwa.test.ts`]
- AC3: A new deployment replaces the cached shell: a build whose shell differs produces a different service worker script and cache name, activation of the new worker deletes every cache of an earlier build, and an online page load takes the page from the network rather than from the cache. · sensitive: mutation [verify: exec `bun test src/hub/web-pwa.test.ts`]
- AC4: In a real browser against a running Hub the application passes the browser's installability check with no installability error, the service worker reaches the activated state, and after the live remote-session flows of AC5 have run every cache entry is a shell path with no entry under `/hub/` and no entry whose body contains session text of the run. [verify: exec `KERYX_PLAYWRIGHT_CHANNEL=chrome bun --no-env-file apps/hub-web/tests/mobile-pwa.e2e.mjs`]
- AC5: At a 375 px wide viewport a browser test completes on the existing live remote-session views: session list, transcript, send a message, stop a running turn, allow an approval once and deny an approval, each checked against Hub records; on every one of those screens the document does not scroll horizontally, no control or label leaves the viewport, and every control the test operates is at least 44 by 44 CSS pixels. [verify: exec `KERYX_PLAYWRIGHT_CHANNEL=chrome bun --no-env-file apps/hub-web/tests/mobile-pwa.e2e.mjs`]
- AC6: The web application has a place, reachable from every signed-in screen at 375 px and at desktop width, that states in English and Russian who can read session data held by the Hub and names the person or organisation operating the Hub server among them; every statement in it matches the Hub's authorization code. [verify: exec `bun run --cwd apps/hub-web test`]
- AC7: Desktop-width behaviour is unchanged: the existing web application test suite passes without a changed expectation for live remote sessions, live shell share or the context view, and the browser test of AC5 completes the same flows at a 1366 px wide viewport. [verify: exec `bun run check:hub-web && KERYX_PLAYWRIGHT_CHANNEL=chrome bun --no-env-file apps/hub-web/tests/mobile-pwa.e2e.mjs --cells=en-desktop`]
- AC8: When the browser has no service worker support, or registration fails, the application loads and works as before and reports no error to the person using it. [verify: exec `bun run --cwd apps/hub-web test`]
- AC9: The embedded web assets are regenerated from the sources of this change and the source package still builds with the new static files. [verify: exec `bun scripts/build-hub-web.ts --check && bun test scripts/build-hub-web.test.ts scripts/package-team-hub.test.ts`]
