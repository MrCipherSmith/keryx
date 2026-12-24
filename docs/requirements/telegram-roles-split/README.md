# Telegram Roles Split: Assistant and Remote Hub

Version: 0.1.0

## Status

**P1, P2 and P3 are on `main`, not released yet. P0 and P4 are partly done.** P1, P3 and P4 were compared with the code on 2026-12-24 (`fff9a1003`). The other files of this package are the plan as written on 2026-12-19; this table is the current state.

| Phase | State | What is there, what is missing |
| --- | --- | --- |
| P0 live hub check | partly | [live-verification-2026-12-23.md](live-verification-2026-12-23.md): Desktop sessions in a topic were checked on real Telegram, including Allow, Deny, options and a service restart. A terminal session shared with `/remote-control` and a second poller on the same machine were checked on 2026-12-24. Not run on real Telegram: a poller on another machine (409), a stranger's message, disconnect, detach. The first three are covered by automated tests, and the owner accepted that before P2 was merged (AC1.4 asked for the live checks before its start). |
| P1 distinct bots and topics | done | Each side refuses the other's bot, at setup and at start (`src/remote/bot-identity.ts`). The assistant keeps its topic id in its own store, the old record is moved over once, and the hub refuses names of the assistant's form (`src/remote/naming.ts`). |
| P2 session topics belong to the hub | done | Merged on 2026-12-24 (#1808) and [checked on real Telegram](live-verification-2026-12-23.md#third-run-2026-12-24-p2). The assistant opens no topic but its own. A card about a session with a live hub topic has a link button (`hubSessionTopicUrl`, `src/remote/hub-topics.ts`); without one the card is the same, with no link. The old session and project topics are closed once with " (moved)" (`src/assistant/topic-migration.ts`). Archiving or trashing a session in Desktop closes its hub topic, when that Desktop holds the session. |
| P3 one card, one answer | done, in other words than planned | The first answer wins and the other copies close (request registry, ADR-0001). A Desktop session's topic says "Answered in Keryx Desktop", "Answered through the assistant" or "Answered in Team Hub" (`src/remote/http-surface.ts`), without the time that AC5.3 asked for. |
| P4 docs and Desktop | partly | Both settings screens name the other bot and show a conflict. The guides for the assistant and for Desktop sessions state the split. The pinned text no longer promises a topic per session (AC6.3, with P2). Open: the role table in the opening section of every page AC6.1 lists. |

The owner answered Q1, Q2, Q3 and Q5 on 2026-12-24; see [open-questions.md](open-questions.md).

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
5. [live-verification-2026-12-23.md](live-verification-2026-12-23.md) — what was checked on real Telegram.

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
