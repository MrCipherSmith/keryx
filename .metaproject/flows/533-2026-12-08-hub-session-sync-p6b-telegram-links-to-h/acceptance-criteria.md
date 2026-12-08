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

- AC1: (package AC-25) For a session whose sync state names a stored Hub copy, a real remote client registered on a real serve listener makes the session's Telegram topic (fake Bot API) receive a message whose link target is exactly `<hub base>/?project=<hubProjectId>&view=library&synced=<hubSessionId>`; the status notes written afterwards for that topic, the archive note included, carry the same link; the same link is not announced twice, also across a serve restart. · sensitive: revert [verify: exec `bun test src/remote/hub-link.http.test.ts`]
- AC2: With no sync state, with a copy the Hub deleted, or with a reported `null`, no message in the topic contains a Hub address and the topic's messages are the same as before this change; a link reported earlier is no longer attached after `null`. [verify: exec `bun test src/remote/hub-link.http.test.ts`]
- AC3: The link holds nothing but the Hub base address and the keys `project`, `view`, `synced`: the builder returns none for a base with user info, a query, a fragment or a scheme other than http(s), and the serve drops a reported value with user info, a fragment, any other query key, another scheme or over the length bound, sending nothing for it. [verify: exec `bun test src/session/sync/hub-link.test.ts src/remote/hub-link.http.test.ts`]
- AC4: The address the Telegram message carries is one the Hub web application opens as the library view of that session, and the link exposes nothing by itself: the Hub answers the library read of that session with 401 without sign-in and 404 to a signed-in principal who may not see it. [verify: exec `bun test src/hub/session-sync/live-share-library.http.test.ts && bun run --cwd apps/hub-web test navigation`]
- AC5: A live share reports the stored copy's Hub session identifier on a poll only after the Hub announced the capability and only when the stored copy belongs to the same Hub address and project as the share; a Hub that did not announce it never receives the field; the identifier that appears after the share opened is reported on a later poll. · sensitive: revert [verify: exec `bun test src/lib/hub-machine/live-shell-share.test.ts src/session/sync/stored-copy.test.ts`]
- AC6: The Hub returns `syncedSessionId` on a live shell (list and detail) to a reader who may read that stored session and omits it for every other reader, for an identifier of another project, for an unknown identifier and for a deleted session. [verify: exec `bun test src/hub/session-sync/live-share-library.http.test.ts`]
- AC7: (package AC-32) In one Hub over HTTP: a session syncs, is shared live with its stored identifier, the share ends, and the owner still finds the session in the library list and reads its transcript lines through the library routes; with `project` visibility another member reads it too; a principal without access gets 404 on the session and its archive before and after the share ends. · sensitive: revert [verify: exec `bun test src/hub/session-sync/live-share-library.http.test.ts`]
- AC8: The web live shell view shows "Open in library" only when the live shell carries `syncedSessionId`, and using it opens `?project=<id>&view=library&synced=<hubSessionId>`; the embedded web bundle is current. [verify: exec `bun run --cwd apps/hub-web test live-shells && bun scripts/build-hub-web.ts --check`]
- AC9: The terminal share, the desktop share and both Telegram clients (terminal bridge, desktop binding) take the stored copy from the live session's directory through one helper, proven by behaviour tests of the helper and of the desktop wiring, with no test that reads a shell god-file as text. [verify: exec `bun test src/session/sync/stored-copy.test.ts src/acp/hub-share.test.ts src/acp/telegram-session.test.ts src/shell-source-audits.test.ts`]
- AC10: Plan, specification and the remote-control wiki page state that P6b delivers AC-25 and proves AC-32, what the link is, which messages carry it, and that no run against real Telegram was made. [verify: judged]
