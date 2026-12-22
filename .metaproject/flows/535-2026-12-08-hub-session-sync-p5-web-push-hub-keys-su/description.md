# Hub session sync P5: Web Push

## Problem

The Hub web application is installable (P4a) and lists live and stored sessions (P4b), but it
cannot tell a person that a session needs them. Specification section 9.2 and acceptance
criteria AC-21, AC-22 and AC-23 of `docs/requirements/hub-session-sync/specification.md` ask for
Web Push: Hub-owned keys, per-person device subscriptions, three triggers, a payload without
session content, and suppression while the person is active in the session.

## Expected outcome

- The Hub generates one application server key pair, keeps it in its own database and never
  returns or logs the private key.
- A person signed in under their own account subscribes a browser or installed web application
  after an explicit action, lists their devices and revokes one. A subscription the push service
  reports gone is removed.
- The Hub sends one push per trigger: a session starts waiting for an approval or a question, a
  turn finishes, a live share is lost while a turn is running. The payload holds a type and
  identifiers only.
- No push goes to a person who was active in that session inside the presence window.
- The service worker shows a fixed, localized text per type and opens the right view on a click.

## Out of scope

- Hub-side execution of anything; a session-host daemon.
- Notification action buttons (answering an approval from a notification is forbidden by 9.2).
- A link from a live share to its owner or stored session (P6b).
- A new field in the terminal's live-share protocol.
- Delivery to a real phone: an owner trial.
