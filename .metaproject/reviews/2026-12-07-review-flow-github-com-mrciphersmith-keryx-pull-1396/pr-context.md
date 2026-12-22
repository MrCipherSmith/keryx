# Pull request context: MrCipherSmith/keryx#1396

Head 9870d1f3f4e46dc2bacd802eaacacc708a390aa5, collection round 1, collected 2026-12-07T21:08:57.653Z.

## Intent (round 1)

**feat(session-sync): P2b — session uploader (outbox, sender, sessions sync, modes)**

Phase P2b of hub session sync: the client that uploads local sessions to the Team Hub. Built on the Hub wire contract (P1, `src/hub/session-sync/`) and the client groundwork (P2a, `src/session/sync/`). Targets the package branch, not `main`.

## What changed

- **Mode on the Hub binding** — `keryx hub session-sync [off|manual|auto]`, stored in the checkout's binding, `off` by default and for any unrecognised value (`src/hub/connector.ts`, `src/hub/client-command.ts`).
- **Digests** — the client's archive and context digests now follow the Hub contract; one fixture (`src/hub/session-sync/digest-vectors.fixture.json`) is read by a test on each side.
- **Outbox** — one owner-only file per session under `<data dir>/sync/outbox/`: identifiers, retry bookkeeping, last error, never a history line. Backoff 5 s doubling to 15 min; `failing` after 5 attempts (`src/session/sync/outbox.ts`).
- **Uploader and Hub client** — create, append, replace, chunked upload, convergence on `stale-expectation`, limits, deletion, refusals (`uploader.ts`, `upload-plan.ts`, `hub-client.ts`).
- **Sender** — one per process in `keryx shell` and `keryx acp`; a turn only writes the outbox entry and returns; drain in the background, bounded flush on exit (`sender.ts`).
- **`keryx sessions sync [<id>] [--json]`** and a `SYNC` column / `sync` field in `keryx sessions list`.
- **Status indicator** — shell notices, a `_keryx/session_sync` update on the shell profile, a title-bar label in the desktop client.
- **Docs** — user guide `docs/docs/guides/team-hub-session-sync.md`, CLI reference, implementation notes in specification 7.1.

The personal token is read at send time from the environment variable the binding names. It is not written to the outbox, the sync state, a log, an error message or command output.

## Acceptance criteria (specification section 11)

| Criterion | Test |
|---|---|
| AC-1 | `sender.test.ts`, `sessions.sync.test.ts` |
| AC-2 | `sync-integration.test.ts` |
| AC-3 | `sender.test.ts`, `sync-integration.test.ts` |
| AC-4, AC-5 | `uploader.test.ts` (and the rewind case of `sync-integration.test.ts`) |
| AC-7 | `sync-integration.test.ts` (Hub database bytes) |
| AC-14 | `uploader.test.ts`, `sender.test.ts`, `sync-integration.test.ts` |
| AC-15 | `uploader.test.ts`, `upload-plan.test.ts` |
| AC-27 | `sender.test.ts`, `uploader.test.ts`, `sessions.sync.test.ts` |
| AC-28 | `sender.test.ts`, `sessions.sync.test.ts` |
| AC-29 | `sync-integration.test.ts` |

The integration test runs three installations with separate data directories against the real in-process Hub; faults are injected only around the transport.

## Choices made here that the specification leaves open

Listed in full in specification 7.1. The ones a reader should know first:

- `manual` records turns in the outbox and sends only on `keryx sessions sync`.
- Disabled sync and token problems are `blocked` (the entry stays); deletion and size limits are `stopped` (recorded in `sync-state.json`). A deletion stop is permanent; a limit stop is retried only by `keryx sessions sync <id>`.
- The machine label sent to the Hub is the host name. Metadata is clipped to protocol bounds; history lines never are.
- The binding is looked up at the checkout root.
- `KERYX_SESSION_SYNC=off` makes the sender inert; the test preload sets it.
- Notices name the token variable generically, because an upload outcome does not carry the binding.

## Not in this change

Restore (P3), the Hub web session library (P4b), Web Push (P5), Telegram links (P6b). No slash command for sync; the unencrypted-storage note in `keryx hub status` and the web application belongs to AC-26.

## Not verified

- No run against a deployed Hub; the Hub in tests is the in-process application.
- The native desktop window and the full-screen shell were not opened; the subscription inside the full-screen shell and the `keryx acp` outcome wiring are typechecked only.
- `mkdocs build --strict` was not run locally.


## CI: pending

- standard-pr: passing
- Core tests (3/4, offline): pending
- deploy to GitHub Pages: skipped
- client matrix (runtime): pending
- client matrix (terminal): pending
- client matrix (cancel-resume): pending
- Core tests (1/4, offline): pending
- opentui native (darwin-x64): pending
- opentui native (linux-arm64): pending
- Desktop Metaproject graph and wiki acceptance: passing
- Issues board, Projects and session-to-Flow acceptance: passing
- Lint and typecheck: pending
- AC8 remaining tests: pending
- Core tests (2/4, offline): pending
- mkdocs build --strict: passing
- Core tests (4/4, offline): pending
- standard-baseline: passing
- dependency-audit: passing
- metrics-contract: passing
- team-hub-distribution: pending
- linux sandbox (bubblewrap) live smoke: pending
- opentui native (linux-x64): pending
- client matrix (streaming): passing
- vscode-extension: passing
- wiki validate (gate) + freshness (report): passing
- opentui native (darwin-arm64): pending
- macOS real-host legs — OS sandbox + TUI pty launch: pending
- desktop check: pending

## Backend pins

_The pull request names none._

## Review comments (0, full text)

