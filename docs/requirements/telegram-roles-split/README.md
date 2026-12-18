# Telegram Roles Split: Assistant and Remote Hub

Version: 0.1.0

## Status

**proposed — owner decision 2026-12-19; nothing implemented, no flow, no frozen criteria.**

Keryx has two Telegram integrations whose features overlap. On 2026-12-19 the owner decided to split their roles
instead of merging them. This package specifies that split as five phases (P0–P4), each shippable on its own. P0
(live verification of the remote hub against real Telegram) gates P2, because P2 makes the hub the primary
per-session surface.

## Purpose

Give each Telegram integration one job, so the operator always knows where to write and where an answer goes:

| Integration | Role after the split | Entry points |
|---|---|---|
| **Assistant** | The operator of all of Keryx Desktop: projects and sessions overview, flow status, starting sessions and switching their model, answering project sessions' question and approval cards, external agents, allowlisted read-only `keryx_query`, operator cards. One general topic per machine (`<host> assistant`) with a pinned "Write to the assistant here". Short notifications, not a session mirror. | `keryx assistant run`, `src/assistant/`, `src/acp/assistant-*.ts`, Desktop Assistant screen |
| **Remote hub** | Direct work inside one project session: one topic = one session. Text typed in the topic goes into the session; progress, tool calls and approvals are mirrored. | `keryx serve` + `/remote-control <name>` in `keryx shell`, `/channels`, `/history`, `src/remote/`; Desktop "share session to Telegram" behind `KERYX_DESKTOP_TELEGRAM_PREVIEW=1` |

## Reading order

1. [brd.md](brd.md) — why split, stakeholders, objectives, constraints, risks, decision.
2. [prd.md](prd.md) — user stories and numbered, testable acceptance criteria.
3. [specification.md](specification.md) — components, data and state, flows, migration, guards, phases P0–P4, verification plan with the live Telegram run.
4. [open-questions.md](open-questions.md) — what the owner still has to decide.

## Scope

- P0: a live verification run of the remote hub with a throwaway bot and group.
- P1: a guard that refuses the same bot for both integrations, and distinct topic naming and storage for the
  assistant's general topic (today it lives in the hub's `remote/service-topics.json`).
- P2: per-session topics move to the hub; the assistant links to a remote-controlled session's hub topic and keeps
  short notifications in its general topic for the others; migration of existing assistant session topics; topic
  cleanup with sessions assigned to the hub.
- P3: one card, one answer across surfaces: an answer anywhere resolves the request everywhere, and the other
  surfaces say where it was answered.
- P4: docs and Desktop settings state the two roles.

## Non-goals

- Merging the two bots into one process or one token.
- Moving the hub into the assistant process, or the assistant's operator tools into the hub.
- Changing the assistant's rights model, its never-auto floor or the A2 (automatic answers) decision.
- Fixing `com.keryx.hub-forward` (observed exiting 255 on 2026-12-18/19; noted, out of scope).
- Multi-machine assistants (A4 of the operator-assistant package).

## Related packages, code and docs

- [keryx-operator-assistant](../keryx-operator-assistant/README.md) — the assistant's own requirements (R1–R26).
- [keryx-desktop-telegram](../keryx-desktop-telegram/README.md) — Desktop sharing of a session to Telegram.
- [keryx-remote-entry](../keryx-remote-entry/README.md) — `keryx serve` and the remote protocol.
- [keryx-topic-history](../keryx-topic-history/prd.md), [keryx-telegram-permissions](../keryx-telegram-permissions/prd.md) — hub topic history and approval rules.
- Wiki: [remote-control](../../../.metaproject/wiki/architecture/remote-control.md), [operator-assistant](../../../.metaproject/wiki/architecture/operator-assistant.md).
- Docs: [desktop-telegram-module](../../docs/desktop-telegram-module.md), [drive-keryx-remotely](../../docs/guides/drive-keryx-remotely.md), [assistant-chat](../../docs/guides/assistant-chat.md), [desktop-telegram](../../docs/guides/desktop-telegram.md), [limitations](../../docs/limitations.md).
