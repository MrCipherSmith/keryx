# Plan

## Approach

A new Hub module `src/hub/push/` implements Web Push with the runtime's own cryptography
(`node:crypto`): application server identification (RFC 8292, ES256 token) and message
encryption (RFC 8291, `aes128gcm`). No dependency is added. The module owns the key pair, the
subscription table, the HTTP routes, the sender, the endpoint policy and the presence registry.
Live shells and run ingestion report transitions to a small notifier port; the notifier picks
recipients, applies presence suppression and hands messages to the sender. Sending never runs
inside a machine request or a store transaction: it is queued and settles on its own.

Rejected: a push library (a dependency tree for about 150 lines of protocol); answering the
live-shell poll with a presence header (a hidden tab keeps polling, and Hub-started sessions are
not polled); a new field in the terminal's live-share protocol for local activity (another
phase's files; inferred on the Hub instead).

## Wire contract (fixed; Hub and web workers build against it)

Changed after this plan, during the review round: the presence window accepts 0 or an integer from 30 to 3600, and `GET /push/config` also answers `receives: boolean` (whether the signed-in person's role receives notifications). The contract of record is `docs/requirements/hub-session-sync/protocol.md`, section "Push notifications".

Contract module: `src/hub/push/contract.ts` (types, limits and path builders, with no runtime import;
the web app imports its types only).

Routes, all under `/hub/v1/push`, all only for a per-person browser session (else 403
`individual-account-required`), mutations pass the existing origin check:

| Route | Body | Reply |
|---|---|---|
| `GET /push/config` | — | `{ available: boolean, reason?: "disabled" \| "no-public-origin", publicKey?: string }`; `publicKey` is the base64url uncompressed P-256 point |
| `GET /push/subscriptions` | — | `{ subscriptions: PushDevice[] }`, newest first |
| `POST /push/subscriptions` | `{ endpoint, keys: { p256dh, auth }, deviceName, locale }` | 201 `{ subscription: PushDevice }` |
| `DELETE /push/subscriptions/<id>` | — | `{ subscription: PushDevice }`; 404 `not-found` for an id that is not the caller's |
| `POST /push/presence` | `{ projectId, kind: "shell" \| "session", id }` | `{ ok: true }` |

`PushDevice = { id, deviceName, endpointDigest, locale, createdAt, lastDeliveredAt? }`.
`endpointDigest` is the SHA-256 hex of the endpoint URL; the endpoint and the keys are never
returned. `locale` is `"en"` or `"ru"`. `deviceName` is 1 to 100 code points after trimming.
Body limit 8 KiB (413 `quota-exceeded`). Unknown fields are 400 `invalid-request`.

Create rules: `endpoint` passes the endpoint policy, else 400 `push-endpoint-refused`; `p256dh`
decodes to a 65-byte uncompressed point on the curve and `auth` to 16 bytes, else 400
`invalid-request`; push not available is 409 `push-unavailable`; a person holds at most 20
devices, else 409 `subscription-limit-reached`. Creating with an endpoint that already exists
replaces that row: same person keeps the id and updates keys, name and locale; another person
takes the endpoint over and the previous owner's row is gone (one browser profile, one owner).

Presence: the caller must be able to open the project (else 404 `not-found`); the Hub records
`(person, kind, id) -> now` in memory.

Push message body (JSON, encrypted):
`{ v: 1, type, kind, projectId, id, lang }` with `type` one of `approval-waiting`,
`question-waiting`, `turn-finished`, `share-lost`; `kind` `shell` or `session`; `id` the live
shell id or the Hub session id; `lang` the device's locale. Nothing else.

Request to the push service: `POST <endpoint>`, headers `Authorization: vapid t=<token>, k=<public key>`,
`Content-Encoding: aes128gcm`, `Content-Type: application/octet-stream`, `TTL: 3600`,
`Urgency: high` for the two waiting types and `normal` otherwise. Token claims: `aud` the
endpoint origin, `exp` now + 12 h, `sub` the Hub public origin. `redirect: "error"`, 10 s
timeout, the response body is not read.

Outcome: 2xx delivered (stamp `lastDeliveredAt`); 404 or 410 remove the subscription; anything
else (other status, network error, timeout) keeps it and is counted, with no retry.

Notification click targets: `shell` -> `/?project=<projectId>&view=sessions&shell=<id>`;
`session` -> `/?project=<projectId>&view=sessions&session=<id>`; `share-lost` ->
`/?project=<projectId>&view=sessions`.

Configuration (`HubServerConfig.push`, env):

| Field | Env | Default |
|---|---|---|
| `enabled` | `KERYX_HUB_PUSH_ENABLED` (`true` / `false`) | `true` |
| `presenceSeconds` | `KERYX_HUB_PUSH_PRESENCE_SECONDS` (integer 0..3600) | `60` |
| `endpointHosts` | `KERYX_HUB_PUSH_ENDPOINT_HOSTS` (comma-separated host names or `*.suffix`) | none; added to the built-in list |

Push is available when it is enabled and `publicOrigin` is an `https:` origin. Test seam:
`HubServerConfig.pushDependencies = { fetch?, randomBytes? }`; the clock is the server's `now`.

## Decisions taken where the specification was silent

1. **Recipients.** A live shell has no owner in the Hub. A push goes to every subscribed person
   whose role, re-read from the roles file at send time, is operator and who can open the
   project: "a session the principal may control" (9.2). A reviewer, a person removed from the
   roles file, shared tokens and agents receive nothing. Narrowing to the session's owner needs
   the link P6b builds.
2. **Endpoint policy.** The endpoint comes from the browser, so it is an address the Hub is
   asked to call. Accepted: `https:`, default port, no user info, host equal to or under one of
   `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `notify.windows.com`,
   `push.apple.com`, plus what the administrator adds. Everything else is refused at subscribe
   time and again at send time. Redirects are not followed.
3. **Local activity.** The live-share protocol carries no input time. The Hub infers it: a turn
   that starts with no Hub-delivered message waiting to start it, and an approval that
   disappears with no Hub-delivered answer, were done at the terminal. Either marks the shell
   locally active at that moment, and suppresses pushes for that shell for everyone inside the
   window (the Hub cannot tell who sat at the terminal). Hub-started sessions have no terminal.
4. **Presence in a page.** The page reports presence only while the session view is mounted and
   the document is visible: at once, then every 20 s, and again when it becomes visible.
5. **Window.** 60 s by default; `0` turns suppression off.
6. **One push per trigger** means one per subscribed device of each recipient. A repeated,
   unchanged machine update sends nothing. An approval is identified by its id; a shell whose
   first update already carries an approval counts as started waiting.
7. **Approval and question together.** If one update starts both, the approval push is sent.
8. **Share lost.** A busy shell removed by heartbeat expiry. A shell the terminal removes itself
   is an unshare, not a loss. Shells held in memory when the Hub restarts are gone without a push.
9. **Hub-started sessions.** `approval-request` applied with status waiting ->
   `approval-waiting`; a run reaching `succeeded`, `failed` or `cancelled` through a machine
   event -> `turn-finished`. Replayed events and Hub-decided endings send nothing.
10. **Failure handling.** No retry and no queue on disk: a push is a hint, the application shows
    the state. At most 256 messages wait in memory; beyond that the oldest is dropped.
11. **Key storage.** The key pair is a row in the Hub database, like the existing generated
    secret, so a Hub backup holds it. It is generated on first need inside a transaction.
12. **Notification text.** Fixed per type, English or Russian by the device's locale recorded at
    subscribe time; no title, no machine name, no project name.
13. **Sign-out.** An explicit sign-out revokes this device's subscription first (best effort).
    An expired sign-in does not: the phone would stop notifying every 12 hours.
14. **Subscription rotation.** No `pushsubscriptionchange` handler; when the page opens with
    permission granted and a browser subscription the Hub does not list, it registers it again.

## State x event matrix (notifications page)

| state \ event | open page | press Enable | press Disable / Revoke | reply fails | permission changes outside |
|---|---|---|---|---|---|
| shared sign-in | explanation only, no request | — | — | — | — |
| browser lacks push | explanation, list of other devices still shown | — | revoke works for other devices | error inline, list kept | — |
| push not available on Hub | reason shown, no Enable | — | revoke works | error inline | — |
| permission denied | how-to text, no Enable | — | revoke works | error inline | shown on next open |
| off (permission default or granted, no subscription) | Enable shown | ask permission, subscribe, register; busy state; focus moves to status | — | browser subscription removed again, error inline, still off | — |
| on (this device listed) | device marked "this device" | — | Hub row removed, browser unsubscribed, becomes off | error inline, state unchanged, list re-read | page re-registers if the browser still holds a subscription |
| list loading / failed | skeleton / error with retry | — | — | — | — |

Unmount during a request: no state write after unmount. Hub cells are covered by AC1–AC7.

## Verification

Each criterion has its own test; the browser journey covers the page at 320 and 375 px in both
languages and delivers a push to the real worker where the browser allows it. Whole-project
typecheck, lint, the hub-web suite and `bun scripts/build-hub-web.ts --check` run before push.
