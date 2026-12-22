# Pull request context: MrCipherSmith/keryx#1397

Head f8ed34b3c823a92b7bb580b2c6519aa5ec4e14ba, collection round 1, collected 2026-12-08T04:25:12.252Z.

## Intent (round 1)

**feat(hub-web): session library and visibility control (hub session sync P4b)**

## What this is

Phase P4b of `docs/requirements/hub-session-sync/implementation-plan.md`: the session library and visibility control in the Hub web application. Covers AC-31, AC-32 and the rest of AC-26.

A signed-in person opens the **Session library** tab of a project and sees the sessions stored on the Hub that they may see: their own, and those shared with the project. They can open one and read its transcript, and for their own sessions change who can see it or delete it.

The Hub stores sessions and never runs them; the library is read-only, with no composer.

## What changed

- **Web application** — new feature `apps/hub-web/src/features/session-library/` (list, session page, read-only transcript, owner controls), a `library` tab after `sessions`, English and Russian texts.
- **API client** — `ApiError` keeps the error object of a refused reply, so a deleted session is shown from the one `410` reply.
- **Data access panel** — four sentences on who can read synced history, the short form of AC-26.
- **Hub** — no production change. The library reads the P1 routes as they are. One new test file, `src/hub/session-sync/web-library.http.test.ts`, proves the browser path.
- **Bundle** — `src/hub/web-assets.generated.ts` rebuilt. No allowlist change was needed: the packaging script takes the whole `src/hub/session-sync` directory.
- **Documentation** — `apps/hub-web/README.md`, `CONTRACTS.md`, the session sync guide, and the requirements package (specification section 7.2, delivery state of P4b).
- **Flow package** — `.metaproject/flows/532-2026-12-08-hss-p4b-session-library/`.

## Verified

- **Private by default, server-side** — `web-library.http.test.ts` (9 tests): a second person, a shared sign-in and an agent can neither list nor read a private session, its archive or its context; only the owner can change visibility or delete; a stored session stays readable after its live share ends (AC-32).
- **Web tests** — whole suite 65 files, 565 tests pass; lint clean; `bun scripts/build-hub-web.ts --check` passes.
- **Hub tests** — `src/hub/session-sync`, the statement pins, the service worker and the packaging scripts: 645 tests, 0 fail, 1 skip.
- **Browser run** — `apps/hub-web/tests/mobile-pwa.e2e.mjs`, Chrome, against a real Hub process, at 375 px and 320 px (English), 375 px (Russian) and desktop. Steps 1–17 pass in all four cells:
  - list, open, transcript paging, visibility change through the confirmation, delete, another person's session without controls;
  - no horizontal scroll; every control at least 44 px high in the phone cells;
  - no cache entry under `/hub/`, no session data in any browser store;
  - opened offline, the library shows the connection error with Retry, and Retry loads it once online.

## Not verified

- No real phone, no browser other than Chrome, no real identity provider.
- Offline in the browser covers the list only. An open session, a transcript page, a visibility change and a delete while offline are covered by unit tests only.
- A list longer than 50 sessions ("Show more") and a shared-token sign-in were not exercised in the browser.
- The Hub-side statement pins and two of the new Hub tests were not mutation-checked.
- `check:hub-web` typecheck still fails on `src/review/board-badges.ts`, which this change does not touch.

## Decisions taken where the specification was silent

- **Who sees the tab** — every principal with access to the project; the Hub decides which sessions each one gets.
- **Address** — `?project=<id>&view=library&synced=<hubSessionId>`.
- **Paging** — list pages of 50 and archive pages of 200, each with "Show more".
- **Owner controls** — "Only me" / "Project"; sharing and deleting ask for confirmation, making private again does not.
- **Deleted or invisible session** — `410` shows a "deleted" state with the tombstone facts; `404` shows "not found or not shared with you" without saying which.
- **Lost reply to a change** — a `5xx` or a network failure is shown as "result unknown" and the session and list are read again; a `4xx` is a refusal.
- **Offline** — the library's reads are attempted even when the browser reports offline, so they fail visibly. After the connection returns the person presses Retry; the library does not read again by itself.
- **Transcript** — assistant text is Markdown with `http` and `https` links only; other roles are plain text; tool calls and results are folded.
- **Nothing kept in the browser** — no session data in localStorage, sessionStorage, IndexedDB or the Cache API.
- **AC-32** — satisfied by the library reading Hub storage independently of live shares. There is no link from a live shell to its stored copy, because the live shell summary carries no session id.

## Open

- The `keryx hub status` sentence of AC-26 is not delivered here; it lives in `src/commands`, outside this phase's paths.
- Other views of the web application very likely have the same "loading forever" first read when offline. Inferred from the query client defaults, not observed, and not changed here.
- The `syncedStored` sentence names history and context; the stored record also holds title, machine label, project path and git state.


## CI: pending

- standard-pr: passing
- vscode-extension: passing
- opentui native (linux-x64): pending
- client matrix (terminal): pending
- deploy to GitHub Pages: skipped
- client matrix (cancel-resume): pending
- linux sandbox (bubblewrap) live smoke: passing
- opentui native (linux-arm64): pending
- opentui native (darwin-arm64): pending
- AC8 remaining tests: pending
- client matrix (streaming): passing
- opentui native (darwin-x64): pending
- team-hub-distribution: pending
- wiki validate (gate) + freshness (report): passing
- Lint and typecheck: pending
- standard-baseline: passing
- Core tests (2/4, offline): pending
- Core tests (3/4, offline): pending
- Core tests (4/4, offline): pending
- Desktop Metaproject graph and wiki acceptance: passing
- macOS real-host legs — OS sandbox + TUI pty launch: pending
- metrics-contract: passing
- dependency-audit: passing
- client matrix (runtime): pending
- Issues board, Projects and session-to-Flow acceptance: passing
- Core tests (1/4, offline): pending
- mkdocs build --strict: passing

## Backend pins

_The pull request names none._

## Review comments (0, full text)

