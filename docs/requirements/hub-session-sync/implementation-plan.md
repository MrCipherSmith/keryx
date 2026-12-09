# Hub session sync, shared metaproject and phone client — implementation plan
Version: 0.2.4

Status: every phase is merged into the package branch `docs/hub-session-sync`;
nothing is released. Each phase was its own Flow and landed as its own pull
request into the package branch. The table of pull requests and merge commits is
in [README.md](README.md).

Phase P2b (outbox, sender, commands and client reactions) is merged into the
package branch `docs/hub-session-sync` (pull request 1396, merge commit
f6c2e822a); it is not released.

Phase P4b (session library and visibility control in the Hub web application) is
merged into the package branch (pull request 1397); it is not released. Of AC-31 and AC-26 it delivers the library and the web part of AC-26,
the statement in the web application. The `keryx hub status` sentence of AC-26
is not delivered in P4b: it is assigned to P3, which owns the client's Hub
commands. AC-32 is not proven in P4b: the library reads a stored session
independently of live shares, the end-to-end case (a real shell live-sharing
with sync on, then ending) was not run, and the link from a live shell to its
stored session is left to the phase that gives a live share a Hub session
identifier; P6b gave it one and proves AC-32 by tests that run the real sync
and live-share clients against a Hub in the test process, still without an
interactive shell process. See specification sections 7.2 and 9.3.

Phase P6b (Telegram links to the session on the Hub) is merged into the package
branch (pull request 1403); it is not released. It delivers
AC-25 and proves AC-32. A live share reports the Hub session identifier of its
stored copy, and the Hub web application offers "Open in session library" from a
live shell to that session. The local `keryx serve` writes a link to the session in
the Hub web application into the Telegram topic of a session that has a stored
copy. No run against real Telegram was made: the Telegram side is verified
against the in-process fake Bot API only. See specification section 9.3.

Phase P3 (restore) is merged into the package branch `docs/hub-session-sync`
(pull request 1407); it is not released. It delivers restore (AC-8 to AC-12
and AC-30) and the `keryx hub status` sentence of AC-26 that the paragraph above
assigns to P3. What it decided where the specification was silent and what it
did not verify is in specification section 7.3.

Phase P5 (Web Push) is merged into the package branch (pull request 1406); it is
not released. It delivers AC-21, AC-22 and AC-23: the Hub's
own key pair and the subscription routes (`/hub/v1/push`, see protocol.md), the
sender with its endpoint policy, the triggers and the presence hold-back on the
Hub, the notifications page and presence reports in the Hub web application,
and the push and notification-click handlers of the service worker. It adds no
dependency: the Web Push cryptography uses `node:crypto`. The decisions taken
where the specification was silent are in specification section 9.2. What is not
proven: delivery to a real phone and to any real push service, because the tests
call a local push endpoint and never a vendor's service; any browser other than
Chrome; and the limits P4a recorded, which still hold: a proxy that rewrites
assets blocks service worker installation, and the live deployment's edge has no
WebSocket upgrade. The owner trial on a phone (V12) is pending.

## Order and dependencies

| Phase | Delivers | Depends on | Acceptance criteria |
|---|---|---|---|
| P0 | Owner freeze of this package and its decisions in [brainstorm.md](brainstorm.md) — done 2026-12-07 | — | — |
| P1 | Personal tokens; Hub storage, routes, ownership and visibility checks, limits, retention, delete | P0 | AC-6, AC-13, AC-33 |
| P2 | Client upload: turn-completed signal, outbox, sender, redaction on upload, `sessions sync`, client reaction to limits and deletion | P1 | AC-1 – AC-5, AC-7, AC-14, AC-15, AC-27 – AC-29 |
| P3 | Restore: `sessions list --hub`, `sessions pull`, sharing commands, origin note, git comparison, picker group in shell and desktop | P2 | AC-8 – AC-12, AC-30 |
| P4 | Hub web session library and mobile layouts; manifest, service worker | P2 | AC-19, AC-20, AC-26, AC-31 |
| P5 | Web Push: keys, subscriptions, triggers, presence suppression | P4 | AC-21 – AC-23 |
| P6 | Desktop live share to the Hub; Telegram links; link from a live share to its stored session | P4 | AC-24, AC-25, AC-32 |
| P7 | Shared metaproject kinds and import secret scan | P0 | AC-16 – AC-18 |

P1–P3 are the session-sync core and should ship together as the first usable
result. P4–P6 are the phone client. P7 is independent; its owner decisions
are D-8 and D-18 in [brainstorm.md](brainstorm.md), and it is merged (pull request 1384).

Delivery splits, so that work not blocked by P1 starts early:

- P2a — turn-completed signal and upload serializer (no network); P2b — outbox,
  sender, commands and client reactions, after P1.
- P4a — manifest, service worker and mobile layouts of the existing live views
  (AC-19, AC-20, the existing part of AC-26); P4b — session library and
  visibility control (AC-31 and the web part of AC-26; AC-32 is proven in
  P6b), after P2b. The `keryx hub status` sentence of AC-26 belongs to P3.
- P6a — desktop live share (AC-24); P6b — Telegram links (AC-25) and the link
  from a live share to its stored session with the proof of AC-32, after P4b.

## Phase notes

**P1.** Personal tokens are built first; nothing else in the visibility model
can be tested without them. Then start from failing
tests for the authorization matrix: owner, other
project member, non-member, shared token, agent principal, second
installation. The per-user identity requirement is the first thing to prove,
because the rest of the visibility model rests on it. Migration must be
additive and leave existing Hub data untouched; prove it against a copy of real
data before any deployment.

**P2.** The shell checkpoints on every history change, including streamed text,
so the upload trigger is a new turn-completed signal, not the checkpoint. The
signal observes; it does not change what the store writes. Prove with a test that a failing or hanging sender cannot delay a turn.
Build the fixture session for AC-7 here: a credential in a tool result and in
tool-call arguments, reasoning with replay data, a spilled output, a slate.

**P3.** Restore goes through the session store's normal write path so that a
restored session is indistinguishable from a native one to the rest of the
product. AC-9 is run per native provider adapter and records which case of
specification section 5.5 applies; a provider that rejects a tool-bearing
history without replay data gets the plain-text conversion.

P3 status: delivered in a pull request into `docs/hub-session-sync`, not
released. It covers AC-8 to AC-12 and AC-30, and it carries the `keryx hub
status` sentence of AC-26 (the `syncedHistory` key of its JSON document). The
choices made where the specification was silent, and the list of what was not
verified (no live Hub, no real provider endpoint, no native desktop window), are
in specification section 7.3.

**P4.** Reuse the existing session, transcript and live-shell views. New work
is the library list, visibility control, mobile layouts and the two static
assets. The service worker is limited to the application shell so that private
history is never cached on a device.

**P5.** Implement the push protocol with the runtime's own cryptography; add a
dependency only if that proves impractical, and record why. Test against a
local push endpoint; a real device is an owner trial.

**P6.** The desktop share reuses the terminal's share protocol from the
shell-profile agent server; the desktop UI gets only the switch and the state.
P6 is delivered in two parts; the desktop live share (AC-24) is the first.
Part two adds an optional `syncedSessionId` to the live-share update, which a
Hub accepts only after it announced the capability, and a `hubLink` that the
shell reports to `keryx serve` with `register` and `heartbeat`. Both are built
from one helper that reads the stored copy of the session directory. The proof
of AC-32 is a Hub HTTP test of the access cases plus a joined test in which the
real sync client and the real live-share client run against one Hub in the test
process (no interactive shell process was started); the proof of AC-25 is a test of the
local serve over the fake Bot API.

**P7.** Fix the checkout roots per kind from the module manifests first, then
extend import and context sync.

## Verification tasks

- V1 authorization matrix for every synced-session route.
- V2 two installations, two data directories, different checkout paths, one
  real Hub process: sync, restore, further turn.
- V3 failure matrix for upload: Hub down, slow, rejecting, restarted between
  request and receipt; no duplicate lines, no blocked turn.
- V4 rewind and compaction between uploads; generation and context version
  behave as specified.
- V5 fixture session: nothing forbidden reaches Hub storage.
- V6 restore per native provider adapter under a deterministic provider.
- V7 retention and delete, including a client that is offline at deletion time.
- V8 migration on a copy of an existing Hub database; rollback instructions.
- V9 browser: installability, 375 px flows, service worker cache contents.
- V10 push: subscription lifecycle, each trigger, suppression, payload content.
- V11 regressions: existing Hub remote sessions, live shell share, context
  watch, Telegram transport, desktop session load.
- V12 owner trial on two physical machines and one phone; recorded as executed
  or pending.

## Release boundary

Nothing in this plan authorizes a deployment, a change to the running Hub, a
merge or a release. Each needs its own request from the owner.
