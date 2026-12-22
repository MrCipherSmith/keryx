# Hub session sync P6b: Telegram links to Hub sessions and the live-share link to the stored session

Phase P6b of `docs/requirements/hub-session-sync/implementation-plan.md`.
Package acceptance criteria covered: AC-25 and AC-32.

## Problem

1. A session mirrored into a Telegram topic and also stored on the Hub has no
   way from the topic to the Hub web application (specification 9.3, AC-25).
2. A live share carries no identifier of the stored copy of the same session, so
   neither the Hub nor the web application can relate a live shell to its stored
   session; P4b therefore could not prove AC-32 (specification 7.2).

## Expected outcome

- A session topic receives a link to the session library address
  `<hub base>/?project=<hubProjectId>&view=library&synced=<hubSessionId>` when
  the session has a stored copy on the Hub. No stored copy, no Hub binding, or a
  deleted copy: no link. The link holds no token or secret; reading still needs
  sign-in and the Hub's visibility rules.
- A live share of a session that also syncs reports the Hub session identifier
  of its stored copy. The Hub returns it on the live shell only to a reader who
  may see that stored session. After the share ends the same session is found
  and readable in the library by an allowed principal; a principal without
  access gets 404.
- The web live shell view offers "Open in library" when the identifier is
  present.
- Plan and specification name P6b as the phase that proves AC-32.

## Out of scope

- Any Hub-side execution or session host.
- A link for a live share with no stored copy (the live view address dies with
  the share; the specification ties the link to a Hub session identifier).
- A run against real Telegram; a real device; the native desktop application UI.
- P6a carried observations: Hub messages always require approvals; the
  "Via Team Hub" mark is lost after a reload. Left as they are.
- Restore (P3) and Web Push (P5).
