# Implementation Plan

Status: fixed 2026-12-07

## Approach

Three independent slices over the existing web application; no new screens,
no new dependency.

### 1. Static install assets (AC1, AC2, AC3, AC8, AC9)

- Sources in `apps/hub-web/public/`: `manifest.webmanifest`, PNG icons
  (192, 512, a maskable 512, a 180 px touch icon) and the service worker
  template `sw.js`. `index.html` links the manifest and the touch icon and
  sets a theme colour.
- `scripts/build-hub-web.ts` learns two content types (`.webmanifest`,
  `.png`) and, after the Vite build, writes the final `/sw.js` from the
  template: the shell path list is every other embedded asset path, the cache
  name carries a digest of those assets. A changed shell therefore changes the
  script bytes, which is what makes a browser install the new worker.
  Binary assets are embedded base64 with an `encoding` field; text assets keep
  their current shape.
- `src/hub/server.ts`: the one existing static-asset branch decodes a base64
  body. Nothing else in the server or in `src/hub/contracts.ts` changes
  (P1 edits both in parallel). The page CSP already allows a same-origin
  worker and manifest (`default-src 'self'`); every asset keeps `no-store`,
  so the browser always re-fetches `/sw.js`.
- Service worker policy, an allowlist rather than a denylist:
  - install: fetch each shell path with `cache: "no-store"`; store only a
    response that is OK, not redirected, same-origin (`basic`) and of the
    expected content type; otherwise the install fails and is retried by the
    browser later. This keeps a sign-in page of an access proxy out of the
    cache.
  - activate: delete every cache whose name is not the current one; claim
    clients.
  - fetch: answer only a same-origin GET whose path is in the shell list (a
    navigation to `/` with any query counts as `/`). A navigation goes to the
    network first and falls back to the cached page only when the network
    fails; a hashed asset is answered from the cache, else the network.
    Nothing is written to a cache outside install. Every other request is not
    answered at all, so it goes to the network exactly as without a worker.
- Registration in the application entry, production build only, guarded by
  feature detection; a failed registration is swallowed (AC8).

Rejected: a build plugin that generates the worker (adds a dependency and a
second place that knows the asset list); runtime caching of fetched assets
(any runtime write is a path by which private data could reach a cache);
SVG-only icons (an installed phone home screen needs raster icons).

### 2. Mobile layouts of the live remote-session views (AC5, AC7)

Fix what the 375 px browser run reports on the existing views (session list,
session workspace: transcript, composer, stop, approval card; run view where
the approval and stop live). CSS under the existing narrow-width media
queries; touch targets of at least 44 px for the controls on these screens at
narrow width or coarse pointer only, so desktop rendering is untouched.

### 3. Data access statement (AC6)

One component reachable from the workspace chrome on every signed-in screen.
The text is derived from the Hub's authorization code and says only what is
true today for live remote sessions (who can read: which principals of the
project, shared-token holders, Hub administrators, and whoever operates the
server and its storage). EN and RU catalogs. P4b extends it for synced
history.

## State × event matrix

Surfaces: service worker registration; the cached shell; the data access
statement.

| state \ event | page load online | page load offline | new deployment | sign-out |
|---|---|---|---|---|
| no worker support / registration failed | app loads from network, no message (AC8) | browser's own offline page | — | no change |
| worker installing (shell not complete) | app loads from network; nothing answered from a partial cache | browser's own offline page | — | no change |
| worker active, shell cached | page from network, hashed assets from cache; API always network (AC2) | cached shell opens; the app shows its existing connection error; no session data is available (AC2) | new script installs, old caches deleted on activate, next load is the new shell (AC3) | cache holds no private data, nothing to clear |
| install met a redirect or non-OK response | nothing stored, install fails, retried later (AC2) | — | same | — |

| state \ event | open | close | locale switch |
|---|---|---|---|
| data access statement closed | opens, focus moves in | — | no change |
| data access statement open | — | closes, focus returns to its control | text follows the locale (AC6) |

Layout work (slice 2) holds no state: not applicable.

## Verification steps (each is a task)

- Unit: shipped worker evaluated in a simulated worker scope (AC2, AC3),
  static routes (AC1), mutation check of the two sensitive criteria.
- Browser: `apps/hub-web/tests/mobile-pwa.e2e.mjs` on the two-process serve
  fixture: installability through the browser's own check, worker activated,
  the AC5 flows at 375 px, cache contents afterwards (AC4, AC5).
- Regression: `bun run check:hub-web`; the new browser test run at 1366 px
  (AC7). The older browser journey script is stale against the current
  views at the base commit and is not repaired here.

## Risks

- P1 and P7 regenerate `src/hub/web-assets.generated.ts`; whichever lands
  later rebuilds it. Merge the umbrella branch and rebuild before the push.
- The source package allowlist may refuse a new file type; AC9 covers it.
- The browser test needs a locally installed Chromium-family browser and is
  not part of CI; CI proves AC1–AC3, AC6–AC9.
- No physical phone is used; iOS behaviour is not verified.
