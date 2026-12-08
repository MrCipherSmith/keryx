# Keryx Team Hub browser application

React + TypeScript, Tailwind CSS, TanStack Query, Zustand and i18next. The RU/EN message catalogs are local build inputs. No runtime CDN or remote font is needed.

## Install and develop

This package has its own lockfile and node_modules. Do not install its dependencies into the repository's shared root node_modules symlink. The frontend toolchain was verified with Node 24 and Bun 1.4.2; the bundled server runtime is verified separately with Bun 1.3.14.

```sh
bun install --cwd apps/hub-web --frozen-lockfile
bun run --cwd apps/hub-web dev
```

For development only, run a local non-SSO Hub with `KERYX_HUB_PUBLIC_ORIGIN=http://127.0.0.1:5173`; the Vite proxy targets `http://127.0.0.1:8787` by default. `HUB_DEV_ORIGIN` can choose another local backend. Preserve the browser Origin through the proxy; do not rewrite it or disable CSRF to make development work. Bootstrap token values belong in the developer's environment, not source control. The Vite dev server binds loopback only. Do not disable the deployed Access policy for development.

## Verify and build

```sh
bun run check:hub-web
bun run build:hub-web
bun scripts/build-hub-web.ts --check
```

When changing production inputs, build before the freshness check. `check:hub-web` runs this package's TypeScript, ESLint and Vitest checks and then checks the embedded artifact. Tests use the `.case.ts` / `.case.tsx` suffix so root Bun tests do not execute them without the app DOM runner.

The build embeds exact generated HTML, hashed JavaScript/CSS chunks, favicon, web manifest, PNG install icons (embedded base64, with an `encoding` field) and the service worker in `src/hub/web-assets.generated.ts`. The worker source is the template `public/sw.js`; the build writes the final `/sw.js` from it last, with the shell (every other embedded path, each with the SHA-256 of the bytes the Hub serves there) and a cache name derived from those pairs, so a changed path or a changed content changes the script and the cache name. The template must hold each of its two placeholders exactly once, and the build refuses an asset under a path prefix the worker never answers (`/hub/`, `/api`, `/mcp`, `/healthz`). At install the worker fetches every shell path without the HTTP cache and stores the answers only when each one is the page's own direct successful answer and its bytes have the digest of this build; any other content, such as the sign-in page of an access proxy or a body rewritten on the way, refuses the whole install and the application keeps working without a worker. A deployment that rewrites the served HTML, scripts or styles in transit therefore gets no installed worker. The worker answers only same-origin GETs of its shell paths, writes a cache only at install and never touches API, MCP, health or WebSocket traffic. Page loads take the network first and fall back to the cached page only when the network fails. It is registered by `src/register-service-worker.ts` in production builds only, after the page has loaded. The page links the manifest with `crossorigin="use-credentials"`, so the browser sends the session of an access proxy when it fetches it. Keep that generated module with its source change. `web.ts` is only a facade. No frontend dependency installation is required to run an extracted server archive, standalone binary or the runtime Docker image. The source package includes frontend inputs and lockfile for regeneration.

`--check` verifies a deterministic source/configuration/lockfile digest and asset content digests. Root build and source packaging refuse stale assets. Runtime assets use exact allowlisted paths; query parameters implement reloadable navigation without a server catch-all route. Production builds contain no source maps or data-URL assets and retain the existing CSP.

## Browser test of the installable application at phone width

`tests/mobile-pwa.e2e.mjs` drives a real browser against the embedded build and the deterministic two-process serve fixture (a Hub and a machine started as their own process). It is a Bun script, not a Vitest case, and `check:hub-web` does not run it.

```sh
bun run build:hub-web
KERYX_PLAYWRIGHT_CHANNEL=chrome bun --no-env-file apps/hub-web/tests/mobile-pwa.e2e.mjs
KERYX_PLAYWRIGHT_CHANNEL=chrome bun --no-env-file apps/hub-web/tests/mobile-pwa.e2e.mjs --cells=en-375,en-320,ru-375,en-desktop --out=<dir>
```

It needs a browser automation library that is not a dependency of this repository: set `KERYX_PLAYWRIGHT_MODULE` to the directory of an installed copy, or leave it unset for the default path named in `tests/browser-support.mjs`. `KERYX_PLAYWRIGHT_CHANNEL` picks an installed browser instead of a bundled one. The test reads the embedded assets, so build after every source change. Nothing else is needed: the fixture uses a deterministic provider and no account.

A cell is `<language>-<size>`: `en` or `ru`, and `320` (320x568, touch), `375` (375x812, touch) or `desktop` (1366x900). The default is `en-375`; `--cells=en-375,en-320,ru-375,en-desktop` runs the four cells this package is checked with. A cell finds controls by the words of its language. Each cell runs the same seventeen steps. The first ten are installability, the session list, the transcript, sending, stopping a running turn, allowing and denying an approval, the data access statement, the cache contents (paths and content digests against the served worker script) and an offline reload, each against Hub records, files and processes of the fixture machine. Every screen is probed for sideways scroll, for controls outside the viewport and for clipped button text. In the phone cells every operated control must measure at least 44 by 44 CSS pixels, and three places are measured on the way to the session list: the project name in the header (at least 60 CSS pixels wide), the section header actions of the project Overview (at least 44 CSS pixels tall), and the Documents reader after scrolling a long document that the cell imports through the Hub API (the first toolbar button is not covered by the back bar). The script prints one JSON line per cell, with those measurements, and exits non-zero on any failed assertion or when a fixture, browser or profile could not be released.

Steps 11 to 17 of a cell are the session library. Only a person can own a synced session and the serve fixture signs in with a shared token, so these steps start a second Hub process, the session-library fixture of `tests/browser-support.mjs`, with per-person sign-in. That process seeds, through the sync routes of [protocol.md](../../docs/requirements/hub-session-sync/protocol.md), three sessions of the signed-in person (a private one of 450 lines that holds every line shape and long unbroken text, a shared one and one to delete) and a shared and a private session of a second person. The Hub accepts per-person sign-in only behind an HTTPS origin and with an assertion signed by its identity provider, so the fixture process holds a signing key, answers the Hub's key request from that key, and runs a TLS edge on loopback that adds the person's assertion to every request; the browser is started with the origin `https://hub.example` mapped to that edge and with the edge's one certificate accepted. This needs `openssl` on `PATH`. The steps cover the list (against the Hub's own list, with the other person's private session absent), an open transcript (every line shape, `Show more lines` through three archive pages, no composer), sharing through the confirmation and back, delete through the confirmation, another person's session without owner controls, what Cache Storage, `localStorage`, `sessionStorage` and IndexedDB hold, and opening the library offline. On each library screen the document must not scroll sideways (`scrollWidth <= clientWidth`), and in the phone cells every button, link, form control and fold summary inside the library must measure at least the touch size that `src/styles.css` sets for `.hub-button` under `(max-width: 767px), (pointer: coarse)`; the script reads that value from the stylesheet. A full-page picture is not taken of a long transcript; those screens save only what the screen shows.

`--out=<dir>` is a directory: it receives `mobile-pwa-evidence.json`, and the screenshots go to `<dir>/shots` unless `--shots=<dir>` names another. Without `--out` the script makes a new temporary directory and prints its path. Nothing printed, and nothing in the evidence file or the screenshots, holds a token, a cookie or an Authorization header; the session cookie exists only in the temporary browser profile of a cell, which is removed when the cell ends.

## State and authentication

- TanStack Query owns server payloads. Keys include authenticated session scope and project/entity identifiers.
- Zustand holds in-memory drafts only. Dirty drafts retain their original base version; query refresh does not rebase them.
- Only non-sensitive RU/EN and appearance preferences are persisted, under `keryx.hub.locale` and `keryx.hub.theme`; private data and credentials are never written to browser storage.
- 401 and revoked-role 403 clear identity, drafts, operation keys and query cache. Ordinary permission denial preserves the valid identity.
- Mutation retries are explicit. An identical uncertain operation retains its idempotency key; capacity fails closed rather than evicting unresolved keys.
- Cloudflare bootstrap occurs once per attempt; failures require explicit retry. SSO-disabled deployments retain token login. Legacy shared-token principals are labeled as shared token access rather than verified personal profiles.

## Session library

The project tab `library` ("Session library", after "Sessions") reads the synced sessions of the open project that the signed-in principal may see: a list, a read-only transcript, and for the owner a visibility control and delete. The page uses the routes of [protocol.md](../../docs/requirements/hub-session-sync/protocol.md) as they are; the Hub gained no route, storage or authorization code for it. The code is `src/features/session-library/`, the texts are `src/i18n/library.en.ts` and `library.ru.ts`, and its own styles carry the `session-library` prefix.

- Address: `?project=<id>&view=library`, and `&synced=<hubSessionId>` for an open session. The separate parameter keeps a live `session` id from ever being read as a stored one; `synced` is read only on the `library` view of a project.
- Every principal that can open the project sees the tab. A shared sign-in lists the sessions shared with the project and is told that its own sessions need a per-person sign-in. The owner is the principal whose id equals `session.ownerId`; only the owner gets the visibility control and delete, and a refusal the Hub still returns is shown as its own message.
- Query keys start with the client scope, so a sign-out drops the data. Nothing of a session is written to `localStorage`, `sessionStorage`, IndexedDB or the Cache API, and no draft holds it. The address carries the session id and nothing else of it.
- The list loads 50 sessions at a time and a transcript 200 lines at a time, each with a "Show more" control. A line of an unknown shape is shown as folded JSON text, never dropped.
- Tests: `tests/session-library.case.tsx` (list, open session, owner controls, failure and race states), `tests/session-library-transcript.case.tsx` (line shapes and paging) and `tests/session-library-storage.case.tsx` (no browser store is touched), with the fake Hub in `tests/session-library-support.tsx`. The Hub side of the same behaviour, through the browser path, is `src/hub/session-sync/web-library.http.test.ts`, and the sentences of the data access panel are pinned in `src/hub/data-access-statement.test.ts`.

Not part of this page: continuing or restoring a session, a link from a live shell to its stored copy (the live-shell summary carries no session identifier), and the `keryx hub status` statement of who can read synced history.

## Workspace presentation

Global Machines and Flows views keep authorized project ownership. Machine cards aggregate paginated session reads; a plus sign marks incomplete session counts. Flow context is the active run association, never an assumed permanent session property. Criterion counts and human acceptance are shown separately; per-criterion evidence coverage is not available in the current API.

Light/dark/system themes share semantic tokens; theme changes do not alter private caches, drafts or authority. Global remote views subscribe to each authorized project, reconcile on connection, and retain scoped invalidation/coalescing. Project Flow views keep list and board layouts.
